// Ported from packages/agent-client/src/api/client.ts (old project, MIT).
// Typed client for `docker-agent serve api` (v1.168.1). Method names are ours
// (spec 03); every method binds to an exact route from
// contracts/upstream/v1.168.1/routes.json — no invented endpoints. Wire types
// come from the official SDK. Unknown response fields are preserved.

import type {
  APIMessage,
  Agent,
  FollowUpResponse,
  SafetyPolicy,
  SessionModelsResponse,
  HealthResponse,
  Session,
  SessionResponse,
  SessionStatusResponse,
  SessionsResponse,
  UpdateSessionTitleResponse,
  BatchDeleteSessionsResponse,
  SessionMessage,
} from '../sdk/index.ts';
import type { HttpMethod, HttpStream, Transport } from './transport.ts';
import { AgentClientError, errorFromResponse, fromPlatformError } from './errors/index.ts';
import { EventDecoder, type DecodedEvent } from './decode.ts';
import { SseParser } from './sse.ts';

/** A toolset of an agent file (upstream latest.Toolset; only what Docker Agent reads). */
export interface ToolsetConfig {
  type?: string;
  name?: string;
  command?: string;
  args?: string[];
  ref?: string;
  tools?: string[];
  env?: Record<string, string>;
  remote?: { url?: string; transport_type?: string; headers?: Record<string, string>; oauth?: unknown };
}

/** The parts of GET /api/agents/:id Docker Agent shows (upstream config.Config; `Name` has no JSON tag). */
export interface AgentFileConfig {
  agents?: { Name?: string; name?: string; model?: string; description?: string; sub_agents?: string[]; toolsets?: ToolsetConfig[];
    /** false, true (local skills) or a list of sources, name filters and inline skills. */
    skills?: boolean | (string | { name?: string; description?: string; context?: string })[] }[];
  models?: Record<string, { provider?: string; model?: string }>;
}

export type ResumeConfirmation = 'approve' | 'approve-tool' | 'reject';
export type ElicitationAction = 'accept' | 'decline' | 'cancel';

export interface RunOptions {
  /** Agent source id from GET /api/agents (`name`). */
  agentId: string;
  /** Optional team member to run (route /agent/:agent/:agent_name). */
  agentName?: string;
  messages: APIMessage[];
  /** Model override for this run (RunAgentRequest.model, e.g. "endpoint/evilbrain"). It stays on the session. */
  model?: string;
  signal?: AbortSignal;
}

/** A live run: decoded events in arrival order plus explicit cancellation. */
export interface RunHandle {
  readonly sessionId: string;
  readonly events: AsyncIterable<DecodedEvent>;
  /** Closes the stream; the runtime cancels the run (verified v1.168.1). */
  cancel(): Promise<void>;
  /** How the transport ended, and whether the SSE stream ended mid-event. */
  readonly done: Promise<{ end: Awaited<HttpStream['done']>; truncatedEvent: boolean; oversizeEvents: number }>;
}

const enc = encodeURIComponent;
const MAX_JSON_BYTES = 64 * 1024 * 1024;

export class DockerAgentApi {
  protected readonly transport: Transport;
  private readonly timeoutMs: number;

  constructor(transport: Transport, opts: { timeoutMs?: number } = {}) {
    this.transport = transport;
    this.timeoutMs = opts.timeoutMs ?? 60_000;
  }

  // ---- low level -------------------------------------------------------

  protected async call<T>(operation: string, method: HttpMethod, path: string, body?: unknown, opts: { headers?: Record<string, string>; timeoutMs?: number; signal?: AbortSignal; expect?: number[] } = {}): Promise<{ status: number; data: T }> {
    const attempts = method === 'GET' ? 3 : 1; // never retry mutations
    let lastErr: unknown;
    for (let attempt = 0; attempt < attempts; attempt++) {
      try {
        const res = await this.transport.request({
          method,
          path,
          headers: { Accept: 'application/json', ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(opts.headers ?? {}) },
          ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
          timeoutMs: opts.timeoutMs ?? this.timeoutMs,
          maxBytes: MAX_JSON_BYTES,
          ...(opts.signal ? { signal: opts.signal } : {}),
        });
        const text = new TextDecoder().decode(res.body);
        const ok = opts.expect ? opts.expect.includes(res.status) : res.status >= 200 && res.status < 300;
        if (!ok) throw errorFromResponse(operation, res.status, text, res.headers);
        if (!text.trim()) return { status: res.status, data: null as T };
        try {
          return { status: res.status, data: JSON.parse(text) as T };
        } catch (e) {
          throw new AgentClientError({ category: 'protocol', domain: 'runtime', message: `invalid JSON from ${method} ${path}: ${(e as Error).message}`, operation, status: res.status, detail: { preview: text.slice(0, 500) } });
        }
      } catch (e) {
        const err = e instanceof AgentClientError ? e : fromPlatformError(operation, e);
        lastErr = err;
        if (!(err.retryable && method === 'GET' && attempt + 1 < attempts) || opts.signal?.aborted) throw err;
        await new Promise((r) => setTimeout(r, 150 * 2 ** attempt + Math.random() * 100));
      }
    }
    throw lastErr;
  }

  // ---- health ------------------------------------------------------------

  /** GET /health */
  health(): Promise<HealthResponse> {
    return this.call<HealthResponse>('health', 'GET', '/health', undefined, { timeoutMs: 5000 }).then((r) => r.data);
  }

  // ---- agents ------------------------------------------------------------

  /** GET /api/agents */
  listAgents(): Promise<Agent[]> {
    return this.call<Agent[] | null>('listAgents', 'GET', '/api/agents').then((r) => r.data ?? []);
  }

  /** GET /api/agents/:id: the loaded agent file as JSON (agents[].Name, model, description, sub_agents, …). */
  getAgentConfig(name: string): Promise<AgentFileConfig> {
    return this.call<AgentFileConfig>('getAgentConfig', 'GET', `/api/agents/${enc(name)}`).then((r) => r.data);
  }

  // ---- sessions ----------------------------------------------------------

  /** GET /api/sessions */
  listSessions(): Promise<SessionsResponse[]> {
    return this.call<SessionsResponse[] | null>('listSessions', 'GET', '/api/sessions').then((r) => r.data ?? []);
  }
  /** GET /api/sessions/:id */
  getSession(id: string): Promise<SessionResponse> {
    return this.call<SessionResponse>('getSession', 'GET', `/api/sessions/${enc(id)}`).then((r) => r.data);
  }
  /** GET /api/sessions/:id/status[?wait=] */
  getStatus(id: string, opts: { wait?: string } = {}): Promise<SessionStatusResponse> {
    const q = opts.wait ? `?wait=${enc(opts.wait)}` : '';
    return this.call<SessionStatusResponse>('getStatus', 'GET', `/api/sessions/${enc(id)}/status${q}`, undefined, { timeoutMs: opts.wait ? 6 * 60_000 : this.timeoutMs }).then((r) => r.data);
  }
  /** POST /api/sessions — body is a session.Session template (working_dir, permissions, ...). */
  createSession(template: Partial<Session> & Record<string, unknown> = {}): Promise<Session> {
    return this.call<Session>('createSession', 'POST', '/api/sessions', template).then((r) => r.data);
  }
  /** POST /api/sessions/:id/messages: stores a message without running (409 while a turn runs). */
  async addMessage(id: string, message: SessionMessage): Promise<void> {
    await this.call('addMessage', 'POST', `/api/sessions/${enc(id)}/messages`, { message });
  }
  /** POST /api/sessions/batch/delete → counts and the ids that could not be deleted. */
  batchDelete(ids: string[]): Promise<BatchDeleteSessionsResponse> {
    return this.call<BatchDeleteSessionsResponse>('batchDelete', 'POST', '/api/sessions/batch/delete', { session_ids: ids }).then((r) => r.data);
  }
  /** DELETE /api/sessions/:id[?wait=true&timeout=] → 200 or 202 (stop still in progress). */
  async deleteSession(id: string, opts: { wait?: boolean; timeout?: string } = {}): Promise<{ stopped: boolean; message: string }> {
    const q = new URLSearchParams();
    if (opts.wait) q.set('wait', 'true');
    if (opts.timeout) q.set('timeout', opts.timeout);
    const qs = q.toString() ? `?${q.toString()}` : '';
    const r = await this.call<{ message: string }>('deleteSession', 'DELETE', `/api/sessions/${enc(id)}${qs}`, undefined, { expect: [200, 202] });
    return { stopped: r.status === 200, message: r.data?.message ?? '' };
  }
  /** PATCH /api/sessions/:id/title */
  updateTitle(id: string, title: string): Promise<UpdateSessionTitleResponse> {
    return this.call<UpdateSessionTitleResponse>('updateTitle', 'PATCH', `/api/sessions/${enc(id)}/title`, { title }).then((r) => r.data);
  }
  /** POST /api/sessions/:id/tools/toggle — flips tools_approved (auto-approve all). */
  async toggleToolsApproved(id: string): Promise<void> {
    await this.call('toggleToolsApproved', 'POST', `/api/sessions/${enc(id)}/tools/toggle`);
  }

  // ---- run control -------------------------------------------------------

  /** POST /api/sessions/:id/resume */
  async resume(id: string, confirmation: ResumeConfirmation, opts: { reason?: string; toolName?: string } = {}): Promise<void> {
    if (confirmation === 'approve-tool' && !opts.toolName) throw new AgentClientError({ category: 'validation', domain: 'application', message: 'approve-tool requires a tool name pattern', operation: 'resume' });
    await this.call('resume', 'POST', `/api/sessions/${enc(id)}/resume`, { confirmation, ...(opts.reason ? { reason: opts.reason } : {}), ...(opts.toolName ? { tool_name: opts.toolName } : {}) });
  }
  /** POST /api/sessions/:id/elicitation */
  async respondElicitation(id: string, action: ElicitationAction, content: Record<string, unknown> | null, elicitationId?: string | null): Promise<void> {
    await this.call('respondElicitation', 'POST', `/api/sessions/${enc(id)}/elicitation`, { action, content, ...(elicitationId ? { elicitation_id: elicitationId } : {}) });
  }

  /** POST /api/sessions/:id/agent/:agent[/:agent_name] — SSE run stream. */
  async run(sessionId: string, opts: RunOptions): Promise<RunHandle> {
    const path = `/api/sessions/${enc(sessionId)}/agent/${enc(opts.agentId)}${opts.agentName ? `/${enc(opts.agentName)}` : ''}`;
    return this.openStream('run', 'POST', path, { messages: opts.messages, ...(opts.model ? { model: opts.model } : {}) }, sessionId, opts.signal);
  }

  /**
   * POST /api/sessions/:id/fork: a new session with the stored history before the user message
   * with that 0-based ordinal (counting every stored user message, sub-sessions included).
   */
  async forkSession(id: string, userMessageIndex: number): Promise<SessionResponse> {
    return (await this.call<SessionResponse>('forkSession', 'POST', `/api/sessions/${enc(id)}/fork`, { user_message_index: userMessageIndex })).data;
  }

  /** GET /api/sessions/:id/models: 404 until the session has run on this server; 422 when switching is unsupported. */
  async getSessionModels(id: string): Promise<SessionModelsResponse> {
    return (await this.call<SessionModelsResponse>('getSessionModels', 'GET', `/api/sessions/${enc(id)}/models`)).data;
  }

  /** PATCH /api/sessions/:id/safety-policy */
  async updateSafetyPolicy(id: string, policy: SafetyPolicy): Promise<void> {
    await this.call('updateSafetyPolicy', 'PATCH', `/api/sessions/${enc(id)}/safety-policy`, { safety_policy: policy });
  }

  /** POST /api/sessions/:id/steer: 202; read by the agent at its next step of the running turn. */
  async steer(id: string, messages: APIMessage[]): Promise<void> {
    await this.call('steer', 'POST', `/api/sessions/${enc(id)}/steer`, { messages }, { expect: [202] });
  }

  /** POST /api/sessions/:id/followup: 202; runs after the current turn. */
  async followUp(id: string, messages: APIMessage[], idempotencyKey?: string): Promise<FollowUpResponse> {
    return (await this.call<FollowUpResponse>('followUp', 'POST', `/api/sessions/${enc(id)}/followup`, { messages }, { expect: [202], ...(idempotencyKey ? { headers: { 'Idempotency-Key': idempotencyKey } } : {}) })).data;
  }


  protected async openStream(operation: string, method: HttpMethod, path: string, body: unknown, sessionId: string, signal?: AbortSignal): Promise<RunHandle> {
    let stream: HttpStream;
    try {
      stream = await this.transport.stream({
        method,
        path,
        headers: body !== undefined ? { 'Content-Type': 'application/json' } : {},
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        ...(signal ? { signal } : {}),
      });
    } catch (e) {
      throw fromPlatformError(operation, e);
    }
    if (stream.status !== 200 || !(stream.headers['content-type'] ?? '').startsWith('text/event-stream')) {
      let text = '';
      const dec = new TextDecoder();
      for await (const b of stream.body) {
        text += dec.decode(b, { stream: true });
        if (text.length > 64 * 1024) break;
      }
      await stream.cancel();
      throw errorFromResponse(operation, stream.status, text, stream.headers);
    }
    const parser = new SseParser();
    const decoder = new EventDecoder();
    let truncatedEvent = false;
    const events = (async function* () {
      for await (const chunk of stream.body) {
        for (const item of parser.push(chunk)) if (item.kind === 'message') yield decoder.decode(item.message);
      }
      const tail = parser.end();
      truncatedEvent = tail.truncated;
      for (const item of tail.items) if (item.kind === 'message') yield decoder.decode(item.message);
    })();
    return {
      sessionId,
      events,
      cancel: () => stream.cancel(),
      done: stream.done.then((end) => ({ end, truncatedEvent, oversizeEvents: parser.oversizeEvents })),
    };
  }
}
