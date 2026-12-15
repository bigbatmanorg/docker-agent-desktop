// Ported from packages/agent-client/src/events/reducer.ts (old project, MIT).
// Run/session event reducer (spec 03 "SSE parser and reducer").
//
// Semantics verified against docker-agent v1.168.1 (docs/evidence/phase-0.md):
//  * token_usage.usage is a SESSION-TOTAL snapshot (runtime.SessionUsage):
//    keep the latest per session_id; never sum snapshots; the parent's cost
//    already includes embedded sub-session cost, so children are shown
//    separately and never added to the parent total.
//  * Tool confirmations are keyed by tool_call.id. Upstream allows one waiting
//    confirmation per dispatcher, but parallel sub-agents (several transfer_task
//    calls in one batch) each have their own, and their confirmations carry no
//    session_id while POST /resume names no call: the runtime hands an answer to
//    whichever prompt waits on its one resume channel. Every waiting request stays
//    visible here; TurnController only answers several of them together.
//  * Delegated sub-agents emit stream_started/stream_stopped with their own
//    session_id; tool/partial events often carry no session_id. Such events are
//    attributed to the innermost open stream ('inferred') when the agent name
//    matches, otherwise they are kept 'uncorrelated' — never guessed.
//  * Transport loss is not completion: without stream_stopped the run is
//    'disconnected' until reconciled from status/snapshot.
//
// Mutable state with a version counter: items are replaced (new object) when
// they change, so React can memoise per item while appends stay O(1).

import type { AgentStreamingEvent, TokenUsage, Tool, ToolCall } from '../sdk/index.ts';
import type { DecodedEvent } from './decode.ts';

export type RunStatus =
  | 'idle'
  | 'starting'
  | 'running'
  | 'waiting-approval'
  | 'waiting-input'
  | 'cancelling'
  | 'cancelled'
  | 'finished'
  | 'failed'
  | 'disconnected'
  | 'unknown';

export type TransportHealth = 'idle' | 'connecting' | 'open' | 'closed' | 'error';
export type Attribution = 'explicit' | 'inferred' | 'uncorrelated';

interface ItemBase {
  /** Stable local id (never reused). */
  id: string;
  sessionId: string | null;
  attribution: Attribution;
  agent: string | null;
  /** Local arrival time of the first event of this item (labelled local). */
  receivedAt: number;
}

export type ToolStatus = 'streaming-args' | 'awaiting-approval' | 'approved' | 'rejected' | 'running' | 'done' | 'error' | 'retracted' | 'blocked';

export type TimelineItem =
  | (ItemBase & {
      kind: 'user';
      text: string;
      parts: unknown[] | null;
      messageId: string | null;
      position: number | null;
      /**
       * 0-based ordinal among ALL stored user messages (implicit ones and
       * sub-session messages included), as POST /fork expects
       * (pkg/server/session_manager.go userMessageOrdinalToItemIndex). Only
       * known for history-backed items; live events do not carry it.
       */
      userOrdinal?: number | null;
    })
  | (ItemBase & {
      kind: 'assistant';
      messageId: string | null;
      text: string;
      reasoning: string;
      done: boolean;
      /** Stored multi_content of the assistant message (history only; e.g. generated-media references). */
      parts?: unknown[] | null;
    })
  | (ItemBase & {
      kind: 'tool';
      toolCallId: string;
      name: string;
      category: string | null;
      definition: Tool | null;
      argsText: string;
      args: unknown;
      argsValid: boolean;
      output: string;
      outputTruncated: boolean;
      response: string | null;
      result: unknown;
      isError: boolean;
      status: ToolStatus;
      confirmationMetadata: Record<string, string> | null;
      blockedMessage: string | null;
    })
  | (ItemBase & {
      kind: 'elicitation';
      elicitationId: string | null;
      message: string;
      mode: string | null;
      schema: unknown;
      url: string | null;
      meta: Record<string, unknown> | null;
      status: 'pending' | 'answered' | 'closed';
      answer: string | null;
    })
  | (ItemBase & { kind: 'delegation'; childSessionId: string; childAgent: string; status: 'running' | 'completed' })
  | (ItemBase & { kind: 'notice'; level: 'info' | 'warning' | 'error'; eventType: string; text: string; raw: Record<string, unknown> })
  | (ItemBase & { kind: 'shell'; commandId: string | null; command: string; output: string; error: string | null; done: boolean })
  | (ItemBase & { kind: 'unknown'; eventType: string; raw: unknown; reason: string })
  | (ItemBase & { kind: 'gap'; text: string });

export interface PendingApproval {
  sessionId: string;
  toolCallId: string;
  toolName: string;
  args: unknown;
  argsText: string;
  definition: Tool | null;
  metadata: Record<string, string> | null;
  agent: string | null;
  itemId: string;
}

/** waitingKeys() key of the step limit (max_iterations_reached), which is answered through the same POST /resume. */
export const STEP_LIMIT_KEY = 'step-limit';

export interface PendingElicitation {
  sessionId: string;
  elicitationId: string | null;
  message: string;
  mode: string | null;
  schema: unknown;
  url: string | null;
  meta: Record<string, unknown> | null;
  itemId: string;
}

export interface SessionNode {
  sessionId: string;
  parentSessionId: string | null;
  agent: string | null;
  streaming: boolean;
  usage: TokenUsage | null;
  title: string | null;
}

export const MAX_TOOL_OUTPUT_CHARS = 2_000_000;

let runStateInstances = 0;

export class RunState {
  readonly rootSessionId: string;
  status: RunStatus = 'idle';
  transport: TransportHealth = 'idle';
  version = 0;
  items: TimelineItem[] = [];
  sessions = new Map<string, SessionNode>();
  /** Keyed by tool call id, in arrival order (several can wait at once: parallel sub-agents). */
  approvals = new Map<string, PendingApproval>();
  /** Set by max_iterations_reached until the user answers (POST /resume approve = continue, reject = stop). */
  iterationLimit: { max: number; sessionId: string } | null = null;
  elicitations = new Map<string, PendingElicitation>();
  title: string | null = null;
  currentAgent: string | null = null;
  team: unknown[] | null = null;
  /**
   * The model each agent reported, by agent name (1.2 M3): from `team_info` (every member) and
   * `agent_info` (the agent that runs now, which wins).
   */
  agentModels = new Map<string, string>();
  /** How many `plan_changed` events the turn had (1.2 M4: the Plans page reads the list again). */
  planChanges = 0;
  /** Every `model_fallback` of the turn, in order (1.2 M3). */
  fallbacks: { agent: string | null; failed: string; fallback: string; reason: string; attempt: number; maxAttempts: number }[] = [];
  toolsetInfo: { availableTools: number; loading: boolean } | null = null;
  budgets: unknown = null;
  /**
   * Per-model attribution from per-response deltas (token_usage.usage.last_message),
   * excluding snapshot_only refreshes: each response counted once (MET-006).
   */
  perModel = new Map<string, { model: string; agents: Set<string>; input: number; output: number; cachedInput: number; reasoning: number; cost: number; responses: number }>();
  lastError: string | null = null;
  stopReason: string | null = null;
  finishReason: string | null = null;
  counts = { events: 0, unknown: 0, malformed: 0, uncorrelated: 0 };
  /** Full ordered event log for the raw inspector (bounded). */
  readonly log: DecodedEvent[] = [];
  /** Drops the raw event log once the turn has ended (it can hold large tool output). */
  releaseLog(): void {
    this.log.length = 0;
  }
  readonly maxLog: number;
  droppedLogEvents = 0;

  private seq = 0;
  private stack: { sessionId: string; agent: string | null }[] = [];
  private byMessage = new Map<string, number>();
  private byTool = new Map<string, number>();
  private byElicitation = new Map<string, number>();
  private byShell = new Map<string, number>();
  private byRag = new Map<string, number>();
  private delegations = new Map<string, number>();
  /** Item indexes of transfer_task calls already matched to the sub-session they started. */
  private claimedTransfers = new Set<number>();
  private sawStop = false;
  /** User decisions sent for tool calls (recorded before the HTTP call to avoid races with runtime events). */
  private decisions = new Map<string, 'approve' | 'reject'>();
  /** Decided tool calls the runtime has not acted on yet (no tool_call or tool_call_response since the decision). */
  private inFlight = new Set<string>();
  /** The requests being answered with one decision (TurnController.approve): an answer that swaps between them is no misroute. */
  answeringTogether: ReadonlySet<string> | null = null;

  constructor(rootSessionId: string, opts: { maxLog?: number } = {}) {
    this.rootSessionId = rootSessionId;
    this.maxLog = opts.maxLog ?? 2_000;
    this.sessions.set(rootSessionId, { sessionId: rootSessionId, parentSessionId: null, agent: null, streaming: false, usage: null, title: null });
  }

  /** Client-side lifecycle signals (not upstream events). */
  markStarting(): void {
    this.status = 'starting';
    this.transport = 'connecting';
    this.sawStop = false;
    this.bump();
  }
  markTransportOpen(): void {
    this.transport = 'open';
    this.bump();
  }
  markCancelling(): void {
    if (this.status !== 'finished' && this.status !== 'failed') this.status = 'cancelling';
    this.bump();
  }
  /** Called when the transport ends. `cancelled` = the client closed it deliberately. */
  markTransportEnded(how: 'eof' | 'cancelled' | 'error', message?: string): void {
    this.transport = how === 'error' ? 'error' : 'closed';
    if (!this.sawStop) {
      // No terminal event from the runtime: do not claim completion. Nothing can be answered
      // without the stream, so approvals, the step limit and questions are closed (review U2).
      this.status = how === 'cancelled' ? 'cancelling' : 'disconnected';
      this.closeWaiting(how === 'cancelled' ? 'The turn was stopped before an answer.' : 'The connection ended before an answer.');
      if (how !== 'cancelled') this.push({ kind: 'gap', text: message ? `Stream ended without stream_stopped: ${message}` : 'Stream ended without stream_stopped; state will be reconciled from the runtime.' }, this.rootSessionId, 'explicit', null, Date.now());
    }
    for (const s of this.sessions.values()) s.streaming = false;
    this.stack = [];
    this.bump();
  }
  /** The run could not start (the request failed). */
  markFailed(message: string): void {
    this.status = 'failed';
    this.lastError = message;
    this.transport = 'error';
    this.closeWaiting('The turn failed before an answer.');
    this.bump();
  }
  /** The runtime is gone (helper stopped): nothing to ask. */
  markDisconnected(): void {
    this.status = 'disconnected';
    this.closeWaiting('The runtime stopped before an answer.');
    this.bump();
  }
  /** The runtime could not tell whether the turn still runs (it keeps being checked). */
  markUnknown(): void {
    this.status = 'unknown';
    this.closeWaiting('The turn state is unknown.');
    this.bump();
  }
  /** The runtime is idle after a Stop. */
  markCancelled(): void {
    if (this.status !== 'finished' && this.status !== 'failed') this.status = 'cancelled';
    this.closeWaiting('The turn was stopped before an answer.');
    this.bump();
  }
  /** Closes everything that waits for the user: no panel may stay without a running turn. */
  private closeWaiting(why: string): void {
    for (const a of this.approvals.values()) {
      const idx = this.byTool.get(a.toolCallId);
      const it = idx !== undefined ? this.items[idx] : undefined;
      if (idx !== undefined && it && it.kind === 'tool' && it.status === 'awaiting-approval') this.patchTool(idx, { status: 'error', blockedMessage: why });
    }
    this.approvals.clear();
    this.inFlight.clear();
    this.iterationLimit = null;
    for (const el of this.elicitations.values()) this.setElicitationItem(el.itemId, { status: 'closed', answer: null });
    this.elicitations.clear();
  }
  /** Apply authoritative status from GET /status or /snapshot after a transport loss or cancel. */
  reconcile(streaming: boolean): void {
    if (streaming) this.status = this.status === 'cancelling' ? 'cancelling' : 'running';
    else if (this.status === 'cancelling') this.status = 'cancelled';
    else if (this.status === 'disconnected' || this.status === 'unknown') {
      if (this.sawStop) this.status = 'finished';
      else {
        // Upstream cancels a run whose stream disconnects; the persisted history is authoritative.
        this.status = 'disconnected';
        this.push({ kind: 'gap', text: 'The runtime is no longer running this turn after the connection dropped. Partial output that was not persisted is lost; the session history below is authoritative.' }, this.rootSessionId, 'explicit', null, Date.now());
      }
    }
    this.bump();
  }
  /**
   * Record the user's decision BEFORE sending it: the runtime may emit the
   * resulting tool events before the HTTP call returns.
   */
  noteApprovalDecision(toolCallId: string, decision: 'approve' | 'reject'): PendingApproval | null {
    const a = this.approvals.get(toolCallId);
    if (!a) return null;
    this.decisions.set(a.toolCallId, decision);
    this.inFlight.add(a.toolCallId);
    this.approvals.delete(toolCallId);
    const idx = this.byTool.get(a.toolCallId);
    const it = idx !== undefined ? this.items[idx] : undefined;
    if (idx !== undefined && it && it.kind === 'tool' && it.status === 'awaiting-approval') this.patchTool(idx, { status: decision === 'approve' ? 'approved' : 'rejected' });
    this.recomputeWaiting();
    this.bump();
    return a;
  }
  /** Undo a recorded decision when sending it failed (the approval is pending again). */
  revertApprovalDecision(a: PendingApproval): void {
    this.decisions.delete(a.toolCallId);
    this.inFlight.delete(a.toolCallId);
    this.approvals.set(a.toolCallId, a);
    const idx = this.byTool.get(a.toolCallId);
    if (idx !== undefined) this.patchTool(idx, { status: 'awaiting-approval' });
    this.recomputeWaiting();
    this.bump();
  }
  /**
   * Every request that waits for an answer through POST /resume, in arrival order: the tool
   * approvals by tool call id, then STEP_LIMIT_KEY. The runtime cannot tell them apart when an
   * answer arrives, so while there are several, none may be answered on its own.
   */
  waitingKeys(): string[] {
    const keys = [...this.approvals.keys()];
    if (this.iterationLimit) keys.push(STEP_LIMIT_KEY);
    return keys;
  }
  /** Whether the runtime has acted on the decision recorded for this tool call. */
  decisionTaken(toolCallId: string): boolean {
    return this.decisions.has(toolCallId) && !this.inFlight.has(toolCallId);
  }
  /** Whether this tool call waits for an answer again (its decision was given to another request). */
  isWaiting(toolCallId: string): boolean {
    return this.approvals.has(toolCallId);
  }
  /**
   * The runtime acted on a tool call: a decision sent from here has arrived. If the call was still
   * waiting without one, the runtime applied an answer given for another call to it (shared resume
   * channel); that other call then waits again and is shown again.
   */
  private settleApproval(toolCallId: string, at: number): void {
    if (this.decisions.has(toolCallId)) {
      this.inFlight.delete(toolCallId);
      return;
    }
    const a = this.approvals.get(toolCallId);
    if (!a) return;
    this.approvals.delete(toolCallId);
    const owner = [...this.inFlight][0];
    if (owner === undefined) return; // answered elsewhere (another window), not misrouted from here
    const decision = this.decisions.get(owner)!;
    this.decisions.set(toolCallId, decision);
    this.inFlight.delete(owner);
    const ownerIdx = this.byTool.get(owner);
    const ownerItem = ownerIdx !== undefined ? this.items[ownerIdx] : undefined;
    const ownerName = ownerItem && ownerItem.kind === 'tool' ? ownerItem.name : 'another call';
    if (!this.answeringTogether?.has(toolCallId)) this.push(
      { kind: 'notice', level: 'warning', eventType: 'desktop_answer_misrouted', text: `Docker Agent applied the answer (${decision}) given for ${ownerName} to ${a.toolName} of ${a.agent ?? 'the agent'}. ${ownerName} waits for an answer again.`, raw: { toolCallId, answeredFor: owner, decision } },
      a.sessionId,
      'inferred',
      a.agent,
      at,
    );
    if (ownerItem && ownerItem.kind === 'tool') {
      this.decisions.delete(owner);
      this.patchTool(ownerIdx!, { status: 'awaiting-approval' });
      const back: PendingApproval = { sessionId: ownerItem.sessionId ?? this.rootSessionId, toolCallId: owner, toolName: ownerItem.name, args: ownerItem.args, argsText: ownerItem.argsText, definition: ownerItem.definition, metadata: ownerItem.confirmationMetadata, agent: ownerItem.agent, itemId: ownerItem.id };
      this.approvals.set(owner, back);
    }
  }
  /** Records the answer to the step limit before it is sent; returns the pending limit or null. */
  noteIterationDecision(): { max: number; sessionId: string } | null {
    const p = this.iterationLimit;
    if (!p) return null;
    this.iterationLimit = null;
    this.recomputeWaiting();
    this.bump();
    return p;
  }
  revertIterationDecision(p: { max: number; sessionId: string }): void {
    this.iterationLimit = p;
    this.recomputeWaiting();
    this.bump();
  }
  noteElicitationAnswer(key: string, action: string): PendingElicitation | null {
    const e = this.elicitations.get(key);
    if (!e) return null;
    this.elicitations.delete(key);
    this.setElicitationItem(e.itemId, { status: 'answered', answer: action });
    this.recomputeWaiting();
    this.bump();
    return e;
  }
  /** Undo a recorded answer when sending it failed. */
  revertElicitationAnswer(key: string, e: PendingElicitation): void {
    this.elicitations.set(key, e);
    this.setElicitationItem(e.itemId, { status: 'pending', answer: null });
    this.recomputeWaiting();
    this.bump();
  }
  private setElicitationItem(itemId: string, patch: { status: 'pending' | 'answered' | 'closed'; answer: string | null }): void {
    const idx = this.items.findIndex((i) => i.id === itemId);
    const item = this.items[idx];
    if (item && item.kind === 'elicitation') this.items[idx] = { ...item, ...patch };
  }

  apply(d: DecodedEvent): void {
    this.counts.events++;
    if (this.log.length >= this.maxLog) {
      this.log.shift();
      this.droppedLogEvents++;
    }
    this.log.push(d);
    if (d.kind === 'malformed') {
      this.counts.malformed++;
      this.push({ kind: 'unknown', eventType: '(malformed)', raw: d.data, reason: d.error }, null, 'uncorrelated', null, d.receivedAt);
      this.bump();
      return;
    }
    if (d.kind === 'unknown') {
      this.counts.unknown++;
      const sid = typeof d.raw.session_id === 'string' ? d.raw.session_id : null;
      this.push({ kind: 'unknown', eventType: d.type, raw: d.raw, reason: d.note }, sid, sid ? 'explicit' : 'uncorrelated', typeof d.raw.agent_name === 'string' ? d.raw.agent_name : null, d.receivedAt);
      this.bump();
      return;
    }
    if (d.kind === 'control') {
      if (d.type === 'gap') this.push({ kind: 'gap', text: 'Event buffer gap: some events were evicted before this client connected. Re-snapshot required.' }, this.rootSessionId, 'explicit', null, d.receivedAt);
      else {
        this.sawStop = true;
        this.status = 'finished';
        this.push({ kind: 'notice', level: 'info', eventType: 'session_exited', text: 'Session exited', raw: d.raw }, this.rootSessionId, 'explicit', null, d.receivedAt);
      }
      this.bump();
      return;
    }
    this.applyKnown(d.event, d.raw, d.receivedAt);
    this.bump();
  }

  private bump(): void {
    this.version++;
  }

  /** Prefix makes item ids unique across RunStates shown in one timeline. */
  private readonly idPrefix = `r${(runStateInstances++).toString(36)}`;
  private nextId(): string {
    return `${this.idPrefix}i${++this.seq}`;
  }

  private push(partial: DistributiveOmit<TimelineItem, keyof ItemBase>, sessionId: string | null, attribution: Attribution, agent: string | null, at: number): number {
    if (attribution === 'uncorrelated') this.counts.uncorrelated++;
    this.items.push({ ...(partial as object), id: this.nextId(), sessionId, attribution, agent, receivedAt: at } as TimelineItem);
    return this.items.length - 1;
  }

  /** Resolve which session an event belongs to. */
  private attribute(raw: Record<string, unknown>): { sessionId: string | null; attribution: Attribution; agent: string | null } {
    const agent = typeof raw.agent_name === 'string' && raw.agent_name ? raw.agent_name : null;
    if (typeof raw.session_id === 'string' && raw.session_id) return { sessionId: raw.session_id, attribution: 'explicit', agent };
    const top = this.stack[this.stack.length - 1];
    if (top && (agent === null || top.agent === null || top.agent === agent)) return { sessionId: top.sessionId, attribution: 'inferred', agent: agent ?? top.agent };
    if (!top && agent === null) return { sessionId: this.rootSessionId, attribution: 'inferred', agent };
    if (!top && (this.currentAgent === null || this.currentAgent === agent)) return { sessionId: this.rootSessionId, attribution: 'inferred', agent };
    return { sessionId: null, attribution: 'uncorrelated', agent };
  }

  private node(sessionId: string): SessionNode {
    let n = this.sessions.get(sessionId);
    if (!n) {
      const parent = this.stack[this.stack.length - 1]?.sessionId ?? this.rootSessionId;
      n = { sessionId, parentSessionId: sessionId === this.rootSessionId ? null : parent, agent: null, streaming: false, usage: null, title: null };
      this.sessions.set(sessionId, n);
    }
    return n;
  }

  private patchTool(idx: number, patch: Partial<Extract<TimelineItem, { kind: 'tool' }>>): void {
    const it = this.items[idx];
    if (it && it.kind === 'tool') this.items[idx] = { ...it, ...patch };
  }

  private ensureTool(call: ToolCall | null, toolCallId: string, def: Tool | null | undefined, ctx: ReturnType<RunState['attribute']>, at: number): number {
    const existing = this.byTool.get(toolCallId);
    if (existing !== undefined) {
      if (def) {
        const it = this.items[existing];
        if (it && it.kind === 'tool' && !it.definition) this.patchTool(existing, { definition: def, category: def.category ?? null });
      }
      return existing;
    }
    const idx = this.push(
      {
        kind: 'tool',
        toolCallId,
        name: call?.function?.name ?? def?.name ?? '(unknown tool)',
        category: def?.category ?? null,
        definition: def ?? null,
        argsText: '',
        args: undefined,
        argsValid: false,
        output: '',
        outputTruncated: false,
        response: null,
        result: undefined,
        isError: false,
        status: 'streaming-args',
        confirmationMetadata: null,
        blockedMessage: null,
      },
      ctx.sessionId,
      ctx.attribution,
      ctx.agent,
      at,
    );
    this.byTool.set(toolCallId, idx);
    return idx;
  }

  private setArgs(idx: number, argsText: string): void {
    let args: unknown;
    let valid = false;
    try {
      args = JSON.parse(argsText);
      valid = true;
    } catch {
      args = undefined;
    }
    this.patchTool(idx, { argsText, args, argsValid: valid });
  }

  private recomputeWaiting(): void {
    if (['finished', 'failed', 'cancelled', 'cancelling', 'disconnected'].includes(this.status)) return;
    if (this.approvals.size > 0) this.status = 'waiting-approval';
    else if (this.elicitations.size > 0 || this.iterationLimit) this.status = 'waiting-input';
    else if (this.status === 'waiting-approval' || this.status === 'waiting-input') this.status = 'running';
  }

  private applyKnown(e: AgentStreamingEvent, raw: Record<string, unknown>, at: number): void {
    const ctx = this.attribute(raw);
    switch (e.type) {
      case 'stream_started': {
        const sid = e.session_id ?? ctx.sessionId ?? this.rootSessionId;
        const fresh = !this.sessions.has(sid);
        const n = this.node(sid);
        // A sub-session belongs to the session whose running transfer_task names its agent: two
        // transfers of one batch run side by side (milestone 26 finding G1); the stack is the fallback.
        if (fresh && sid !== this.rootSessionId && ctx.agent) {
          const by = this.items.find((it, i) => it.kind === 'tool' && it.name === 'transfer_task' && it.status === 'running' && !this.claimedTransfers.has(i)
            && typeof it.args === 'object' && it.args !== null && (it.args as { agent?: unknown }).agent === ctx.agent && it.sessionId !== sid);
          if (by) {
            this.claimedTransfers.add(this.items.indexOf(by));
            if (by.sessionId) n.parentSessionId = by.sessionId;
          }
        }
        n.streaming = true;
        n.agent = ctx.agent ?? n.agent;
        this.stack.push({ sessionId: sid, agent: ctx.agent });
        if (sid === this.rootSessionId) {
          // A new root turn (a follow-up in the same stream) starts without the last turn's error (U12).
          this.status = 'running';
          this.lastError = null;
        }
        else if (!this.delegations.has(sid)) {
          const idx = this.push({ kind: 'delegation', childSessionId: sid, childAgent: ctx.agent ?? '?', status: 'running' }, n.parentSessionId, 'explicit', null, at);
          this.delegations.set(sid, idx);
        }
        break;
      }
      case 'stream_stopped': {
        const sid = e.session_id ?? ctx.sessionId ?? this.rootSessionId;
        const n = this.node(sid);
        n.streaming = false;
        const i = this.stack.findLastIndex((s) => s.sessionId === sid);
        if (i >= 0) this.stack.splice(i, 1);
        if (sid === this.rootSessionId) {
          this.sawStop = true;
          this.stopReason = e.reason ?? null;
          this.finishReason = e.finish_reason ?? null;
          this.approvals.clear();
          this.inFlight.clear();
          this.iterationLimit = null;
          for (const [k, v] of this.elicitations) {
            this.elicitations.delete(k);
            this.setElicitationItem(v.itemId, { status: 'closed', answer: null });
          }
          this.status = this.lastError ? 'failed' : 'finished';
          for (const it of this.items) if (it.kind === 'assistant' && !it.done && it.sessionId === sid) Object.assign(it, { done: true });
        }
        break;
      }
      case 'user_message': {
        this.push({ kind: 'user', text: e.message, parts: e.multi_content ?? null, messageId: e.message_id ?? null, position: e.session_position ?? null }, e.session_id ?? ctx.sessionId, 'explicit', ctx.agent, at);
        break;
      }
      case 'agent_choice':
      case 'agent_choice_reasoning': {
        const key = e.message_id ? `${ctx.sessionId}|${e.message_id}` : null;
        let idx = key ? this.byMessage.get(key) : undefined;
        if (idx === undefined) {
          const last = this.items[this.items.length - 1];
          if (!key && last && last.kind === 'assistant' && !last.done && last.sessionId === ctx.sessionId && last.agent === ctx.agent) idx = this.items.length - 1;
        }
        if (idx === undefined) {
          idx = this.push({ kind: 'assistant', messageId: e.message_id ?? null, text: '', reasoning: '', done: false }, ctx.sessionId, ctx.attribution, ctx.agent, at);
          if (key) this.byMessage.set(key, idx);
        }
        const it = this.items[idx]!;
        if (it.kind === 'assistant') {
          this.items[idx] = e.type === 'agent_choice' ? { ...it, text: it.text + e.content } : { ...it, reasoning: it.reasoning + e.content };
        }
        break;
      }
      case 'agent_choice_reasoning_reset': {
        const idx = this.byMessage.get(`${e.session_id}|${e.message_id}`);
        const it = idx !== undefined ? this.items[idx] : undefined;
        if (idx !== undefined && it && it.kind === 'assistant') this.items[idx] = { ...it, reasoning: '' };
        break;
      }
      case 'message_added': {
        for (let i = this.items.length - 1; i >= 0; i--) {
          const it = this.items[i]!;
          if (it.kind === 'assistant' && it.sessionId === (e.session_id ?? ctx.sessionId) && !it.done) {
            this.items[i] = { ...it, done: true };
            break;
          }
        }
        break;
      }
      case 'partial_tool_call': {
        const id = e.tool_call.id ?? `anon-${this.seq}`;
        const idx = this.ensureTool(e.tool_call, id, e.tool_definition, ctx, at);
        const it = this.items[idx];
        // Partial events carry the accumulated or incremental fragment; upstream sends the
        // fragment in function.arguments — append and re-validate.
        if (it && it.kind === 'tool' && e.tool_call.function?.arguments) this.setArgs(idx, it.argsText + e.tool_call.function.arguments);
        if (e.tool_call.function?.name && it && it.kind === 'tool' && it.name === '(unknown tool)') this.patchTool(idx, { name: e.tool_call.function.name });
        break;
      }
      case 'tool_call_confirmation': {
        const id = e.tool_call.id ?? `anon-${this.seq}`;
        const idx = this.ensureTool(e.tool_call, id, e.tool_definition, ctx, at);
        this.setArgs(idx, e.tool_call.function.arguments ?? '');
        this.patchTool(idx, { status: 'awaiting-approval', confirmationMetadata: e.metadata ?? null, ...(e.tool_call.function.name ? { name: e.tool_call.function.name } : {}) });
        const sid = ctx.sessionId ?? this.rootSessionId;
        const it = this.items[idx] as Extract<TimelineItem, { kind: 'tool' }>;
        this.decisions.delete(id);
        this.inFlight.delete(id);
        this.approvals.set(id, { sessionId: sid, toolCallId: id, toolName: e.tool_call.function.name ?? "", args: it.args, argsText: it.argsText, definition: e.tool_definition ?? null, metadata: e.metadata ?? null, agent: ctx.agent, itemId: it.id });
        this.status = 'waiting-approval';
        break;
      }
      case 'tool_call': {
        const id = e.tool_call.id ?? `anon-${this.seq}`;
        const idx = this.ensureTool(e.tool_call, id, e.tool_definition, ctx, at);
        this.setArgs(idx, e.tool_call.function.arguments ?? '');
        this.patchTool(idx, { status: 'running', ...(e.tool_call.function.name ? { name: e.tool_call.function.name } : {}) });
        this.settleApproval(id, at);
        this.recomputeWaiting();
        break;
      }
      case 'tool_call_output': {
        const idx = this.ensureTool(null, e.tool_call_id, e.tool_definition, ctx, at);
        const it = this.items[idx];
        if (it && it.kind === 'tool') {
          const next = it.output + e.output;
          this.patchTool(idx, next.length > MAX_TOOL_OUTPUT_CHARS ? { output: next.slice(-MAX_TOOL_OUTPUT_CHARS), outputTruncated: true } : { output: next });
        }
        break;
      }
      case 'tool_call_response': {
        const idx = this.ensureTool(null, e.tool_call_id, e.tool_definition, ctx, at);
        this.settleApproval(e.tool_call_id, at);
        const isError = Boolean(e.result?.isError);
        const rejected = this.decisions.get(e.tool_call_id) === 'reject';
        this.patchTool(idx, { response: e.response, result: e.result, isError, status: rejected ? 'rejected' : isError ? 'error' : 'done' });
        this.recomputeWaiting();
        break;
      }
      case 'tool_calls_retracted': {
        for (const id of e.tool_call_ids ?? []) {
          const idx = this.byTool.get(id);
          if (idx !== undefined) this.patchTool(idx, { status: 'retracted' });
        }
        break;
      }
      case 'hook_blocked': {
        const id = e.tool_call.id ?? `anon-${this.seq}`;
        const idx = this.ensureTool(e.tool_call, id, e.tool_definition, ctx, at);
        this.patchTool(idx, { status: 'blocked', blockedMessage: e.message });
        break;
      }
      case 'elicitation_request': {
        const sid = e.session_id ?? ctx.sessionId ?? this.rootSessionId;
        const key = e.elicitation_id ?? `${sid}|pending`;
        if (this.byElicitation.has(key)) break; // duplicate delivery (run stream + event log mirror)
        const idx = this.push({ kind: 'elicitation', elicitationId: e.elicitation_id ?? null, message: e.message, mode: e.mode ?? null, schema: e.schema ?? null, url: e.url ?? null, meta: e.meta ?? null, status: 'pending', answer: null }, sid, e.session_id ? 'explicit' : ctx.attribution, ctx.agent, at);
        this.byElicitation.set(key, idx);
        this.elicitations.set(key, { sessionId: sid, elicitationId: e.elicitation_id ?? null, message: e.message, mode: e.mode ?? null, schema: e.schema ?? null, url: e.url ?? null, meta: e.meta ?? null, itemId: this.items[idx]!.id });
        this.status = 'waiting-input';
        break;
      }
      case 'elicitation_closed': {
        const idx = this.byElicitation.get(e.elicitation_id);
        const it = idx !== undefined ? this.items[idx] : undefined;
        if (idx !== undefined && it && it.kind === 'elicitation') this.items[idx] = { ...it, status: it.status === 'answered' ? 'answered' : 'closed' };
        this.elicitations.delete(e.elicitation_id);
        this.recomputeWaiting();
        break;
      }
      case 'token_usage': {
        const sid = e.session_id || ctx.sessionId || this.rootSessionId;
        if (e.usage) this.node(sid).usage = e.usage; // snapshot replace, never sum
        const lm = e.usage?.last_message;
        if (lm && !e.usage?.snapshot_only) {
          const key = lm.Model || '(unknown model)';
          const cur = this.perModel.get(key) ?? { model: key, agents: new Set<string>(), input: 0, output: 0, cachedInput: 0, reasoning: 0, cost: 0, responses: 0 };
          cur.input += lm.input_tokens;
          cur.output += lm.output_tokens;
          cur.cachedInput += lm.cached_input_tokens ?? 0;
          cur.reasoning += lm.reasoning_tokens ?? 0;
          cur.cost += lm.Cost ?? 0;
          cur.responses++;
          if (ctx.agent) cur.agents.add(ctx.agent);
          this.perModel.set(key, cur);
        }
        break;
      }
      case 'session_title': {
        this.node(e.session_id).title = e.title;
        if (e.session_id === this.rootSessionId) this.title = e.title;
        break;
      }
      case 'team_info':
        this.team = e.available_agents ?? null;
        this.currentAgent = e.current_agent || this.currentAgent;
        for (const a of e.available_agents ?? []) {
          // An agent_info already received for this agent is newer than the team list.
          if (a?.name && a.model && !this.agentModels.has(a.name)) this.agentModels.set(a.name, a.provider && !a.model.includes('/') ? `${a.provider}/${a.model}` : a.model);
        }
        break;
      case 'agent_info':
        if (e.agent_name && e.model) this.agentModels.set(e.agent_name, e.model);
        this.currentAgent = e.agent_name;
        if (e.session_id) this.node(e.session_id).agent = e.agent_name;
        break;
      case 'agent_switching': {
        // Emitted in the delegating (parent) context but tagged with the target agent's
        // name and no session_id: attribute to the innermost open stream.
        if (e.to_agent) this.currentAgent = e.to_agent;
        const parent = this.stack[this.stack.length - 1]?.sessionId ?? this.rootSessionId;
        this.push({ kind: 'notice', level: 'info', eventType: e.type, text: e.switching ? `Switching agent ${e.from_agent ?? '?'} → ${e.to_agent ?? '?'}` : `Returned to ${e.to_agent ?? e.from_agent ?? '?'}`, raw }, typeof raw.session_id === 'string' ? raw.session_id : parent, typeof raw.session_id === 'string' ? 'explicit' : 'inferred', ctx.agent, at);
        break;
      }
      case 'sub_session_completed': {
        const sub = e.sub_session as { id?: string } | null;
        const childId = sub?.id;
        const idx = childId ? this.delegations.get(childId) : undefined;
        const it = idx !== undefined ? this.items[idx] : undefined;
        if (idx !== undefined && it && it.kind === 'delegation') this.items[idx] = { ...it, status: 'completed' };
        break;
      }
      case 'toolset_info':
        this.toolsetInfo = { availableTools: e.available_tools, loading: e.loading };
        break;
      case 'shell': {
        const key = e.command_id ?? null;
        const existing = key ? this.byShell.get(key) : undefined;
        if (existing !== undefined) {
          const it = this.items[existing];
          if (it && it.kind === 'shell') this.items[existing] = { ...it, output: it.output + (e.output ?? ''), error: e.error ?? it.error, done: e.done ?? it.done };
        } else {
          const idx = this.push({ kind: 'shell', commandId: key, command: e.command ?? '', output: e.output ?? '', error: e.error ?? null, done: e.done ?? false }, ctx.sessionId, ctx.attribution, ctx.agent, at);
          if (key) this.byShell.set(key, idx);
        }
        break;
      }
      case 'error':
        this.lastError = e.error;
        this.push({ kind: 'notice', level: 'error', eventType: e.type, text: e.code ? `${e.error} (${e.code})` : e.error, raw }, ctx.sessionId, ctx.attribution, ctx.agent, at);
        break;
      case 'warning':
        this.push({ kind: 'notice', level: 'warning', eventType: e.type, text: e.message, raw }, ctx.sessionId, ctx.attribution, ctx.agent, at);
        break;
      case 'budget_usage':
        this.budgets = e.budgets ?? null;
        break;
      case 'budget_exceeded':
        this.push({ kind: 'notice', level: 'error', eventType: e.type, text: e.message || `Budget ${e.budget} exceeded (${e.used}/${e.limit})`, raw }, ctx.sessionId, ctx.attribution, ctx.agent, at);
        break;
      case 'max_iterations_reached':
        this.push({ kind: 'notice', level: 'warning', eventType: e.type, text: `Maximum iterations reached (${e.max_iterations})`, raw }, ctx.sessionId, ctx.attribution, ctx.agent, at);
        this.iterationLimit = { max: e.max_iterations ?? 0, sessionId: ctx.sessionId ?? this.rootSessionId };
        this.recomputeWaiting();
        break;
      case 'model_fallback':
        this.fallbacks.push({ agent: e.agent_name || ctx.agent || null, failed: e.failed_model, fallback: e.fallback_model, reason: e.reason, attempt: e.attempt, maxAttempts: e.max_attempts });
        this.push({ kind: 'notice', level: 'warning', eventType: e.type, text: `Model ${e.failed_model} failed (${e.reason}); falling back to ${e.fallback_model} (attempt ${e.attempt}/${e.max_attempts})`, raw }, ctx.sessionId, ctx.attribution, ctx.agent, at);
        break;
      case 'session_compaction':
        this.push({ kind: 'notice', level: 'info', eventType: e.type, text: `Compaction ${e.status}${e.outcome ? `: ${e.outcome}` : ''}`, raw }, e.session_id, 'explicit', ctx.agent, at);
        break;
      case 'session_summary':
        this.push({ kind: 'notice', level: 'info', eventType: e.type, text: `Session summarised${e.model ? ` by ${e.model}` : ''}`, raw }, e.session_id, 'explicit', ctx.agent, at);
        break;
      case 'runtime_paused':
        this.push({ kind: 'notice', level: 'info', eventType: e.type, text: 'Runtime paused', raw }, ctx.sessionId, ctx.attribution, ctx.agent, at);
        break;
      case 'authorization_event':
        this.push({ kind: 'notice', level: 'info', eventType: e.type, text: `Authorization ${e.confirmation}`, raw }, ctx.sessionId, ctx.attribution, ctx.agent, at);
        break;
      case 'background_agent_status':
        this.push({ kind: 'notice', level: 'info', eventType: e.type, text: e.running ? 'Background agents running' : 'Background agents idle', raw }, e.session_id, 'explicit', ctx.agent, at);
        break;
      case 'plan_changed':
        this.planChanges++;
        this.push({ kind: 'notice', level: 'info', eventType: e.type, text: `Plan ${e.name} ${e.action}${e.version !== undefined ? ` (v${e.version})` : ''}`, raw }, ctx.sessionId, ctx.attribution, ctx.agent, at);
        break;
      case 'session_recovered': {
        // Upstream (pkg/runtime/event.go SessionRecoveredEvent): "an authoritative idle
        // boundary after snapshot recovery. Reset stream depth and transient interactions
        // without running stop-triggered actions." v1.168.1's HTTP server never emits it;
        // upstream's own remote client synthesises it after reconciling from
        // GET /snapshot (pkg/runtime/remote/remote_runtime.go reconcileIdleSnapshot).
        this.stack = [];
        for (const s of this.sessions.values()) s.streaming = false;
        const cleared = this.approvals.size + this.elicitations.size;
        for (const a of this.approvals.values()) {
          const idx = this.byTool.get(a.toolCallId);
          const it = idx !== undefined ? this.items[idx] : undefined;
          if (idx !== undefined && it && it.kind === 'tool' && it.status === 'awaiting-approval') this.patchTool(idx, { status: 'error', blockedMessage: 'Approval request ended by session recovery.' });
        }
        this.approvals.clear();
        this.inFlight.clear();
        for (const el of this.elicitations.values()) this.setElicitationItem(el.itemId, { status: 'closed', answer: null });
        this.elicitations.clear();
        for (let i = 0; i < this.items.length; i++) {
          const it = this.items[i]!;
          if (it.kind === 'assistant' && !it.done) this.items[i] = { ...it, done: true };
        }
        this.sawStop = true;
        if (this.status !== 'failed' && this.status !== 'cancelled') this.status = 'finished';
        this.push(
          { kind: 'notice', level: 'info', eventType: e.type, text: `Session state recovered from a runtime snapshot; the session is idle${cleared ? ` (${cleared} pending request${cleared === 1 ? '' : 's'} closed)` : ''}.`, raw },
          e.session_id || ctx.sessionId,
          'explicit',
          ctx.agent,
          at,
        );
        break;
      }
      // Purely informational lifecycle events: kept in the raw log only (inspector).
      case 'mcp_init_started':
      case 'mcp_init_finished':
      case 'hook_started':
      case 'hook_finished':
        break;
      case 'rag_indexing_started':
      case 'rag_indexing_progress':
      case 'rag_indexing_completed': {
        // One notice per knowledge base/strategy, updated in place (progress events can be frequent).
        const key = `${e.rag_name}|${e.strategy_name}`;
        const text = e.type === 'rag_indexing_progress' ? `Indexing ${e.rag_name} (${e.strategy_name}): ${e.current}/${e.total}` : e.type === 'rag_indexing_completed' ? `Indexed ${e.rag_name} (${e.strategy_name})` : `Indexing ${e.rag_name} (${e.strategy_name}) started`;
        const idx = this.byRag.get(key);
        const it = idx !== undefined ? this.items[idx] : undefined;
        if (idx !== undefined && it && it.kind === 'notice') this.items[idx] = { ...it, text, raw };
        else this.byRag.set(key, this.push({ kind: 'notice', level: 'info', eventType: e.type, text, raw }, ctx.sessionId, ctx.attribution, ctx.agent, at));
        break;
      }
      case 'routing_decision':
      case 'agent_route':
      case 'evaluation_usage':
        break;
      default: {
        // Exhaustiveness: a new SDK variant must be handled (compile error) or shown generically.
        const _never: never = e;
        void _never;
      }
    }
  }

  /** Session usage view: root snapshot plus children shown separately (never summed into root). */
  usageSummary(): { root: TokenUsage | null; children: { sessionId: string; agent: string | null; usage: TokenUsage }[]; costKnown: boolean } {
    const root = this.sessions.get(this.rootSessionId)?.usage ?? null;
    const children = [...this.sessions.values()].filter((s) => s.sessionId !== this.rootSessionId && s.usage).map((s) => ({ sessionId: s.sessionId, agent: s.agent, usage: s.usage! }));
    // Upstream records $0 (with a warning) for models missing from its pricing catalogue,
    // so a zero cost with non-zero tokens is "unknown", not "free".
    const costKnown = !!root && (root.cost > 0 || root.input_tokens + root.output_tokens === 0);
    return { root, children, costKnown };
  }
}

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
