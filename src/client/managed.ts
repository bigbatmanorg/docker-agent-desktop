// The managed (background) service's run API, docs/COMPLETION.md P1. ManagedApi is the ordinary API
// client with one difference: run() submits the turn to the service (POST /desktop/v1/runs) and
// follows its journal, instead of holding docker-agent's run stream itself. The service owns the
// run: closing the window, or this stream, does not stop it; cancel() asks the service to stop it.
// Everything else (history, approvals, steering, follow-ups, models) goes to docker-agent through
// the service's proxy unchanged, so TurnController and the reducer are reused as they are.
import { DockerAgentApi, type RunHandle, type RunOptions } from './api.ts';
import { AgentClientError } from './errors/index.ts';

export type ManagedRunState = 'running' | 'waiting' | 'cancelling' | 'completed' | 'failed' | 'cancelled' | 'interrupted';

/** The service's record of one run (bridge/managed/runs.go Record). */
export interface ManagedRun {
  id: string;
  sessionId: string;
  agentId: string;
  agentName?: string;
  clientKey?: string;
  state: ManagedRunState;
  created: string;
  updated: string;
  ended?: string;
  error?: string;
  /** The session's stored message count before the run: history up to here, the journal after it. */
  baseMessages: number;
  bytes: number;
  /** What a "waiting" run waits for: tool_call_confirmation, elicitation_request or max_iterations_reached. */
  waiting?: string;
  title?: string;
}

export interface ServiceInfo {
  pid: number;
  runtimePid: number;
  started: string;
  version: string;
  sessionDb: string;
  workingDir?: string;
  activeRuns: number;
}

export const isActiveRun = (r: Pick<ManagedRun, 'state'>): boolean => r.state === 'running' || r.state === 'waiting' || r.state === 'cancelling';

const RUNS = '/desktop/v1/runs';
const enc = encodeURIComponent;

export const newClientKey = (): string =>
  (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`).replace(/[^a-zA-Z0-9_.-]/g, '');

export class ManagedApi extends DockerAgentApi {
  readonly managed = true as const;

  /**
   * Submits the turn and follows it. The submission carries a client key: when the answer is lost,
   * submitting again with the same key returns the same run instead of starting a second one. The
   * signal is not used to abort the submission (an aborted request may still have started the run);
   * TurnController cancels through the returned handle instead.
   */
  override async run(sessionId: string, opts: RunOptions & { clientKey?: string }): Promise<RunHandle> {
    const clientKey = opts.clientKey ?? newClientKey();
    const body = { sessionId, agentId: opts.agentId, ...(opts.agentName ? { agentName: opts.agentName } : {}), messages: opts.messages, ...(opts.model ? { model: opts.model } : {}), clientKey };
    let run: ManagedRun;
    try {
      run = await this.submit(body);
    } catch (e) {
      // A lost answer (connection dropped after the request was sent): ask once more with the same
      // key. The service answers with the run the first request created, or creates it now.
      if (e instanceof AgentClientError && (e.category === 'unavailable' || e.category === 'timeout')) run = await this.submit(body);
      else throw e;
    }
    return this.follow(run);
  }

  async submit(body: Record<string, unknown>): Promise<ManagedRun> {
    return (await this.call<ManagedRun>('submitRun', 'POST', RUNS, body, { expect: [200, 202] })).data;
  }

  async listRuns(sessionId?: string): Promise<ManagedRun[]> {
    return (await this.call<ManagedRun[]>('listRuns', 'GET', `${RUNS}${sessionId ? `?session=${enc(sessionId)}` : ''}`)).data ?? [];
  }

  async getRun(id: string): Promise<ManagedRun> {
    return (await this.call<ManagedRun>('getRun', 'GET', `${RUNS}/${enc(id)}`)).data;
  }

  /** Asks the service to stop a run (409: it already ended). The record says when docker-agent is idle. */
  async cancelRun(id: string): Promise<ManagedRun> {
    return (await this.call<ManagedRun>('cancelRun', 'POST', `${RUNS}/${enc(id)}/cancel`, undefined, { expect: [202, 409] })).data;
  }

  async serviceInfo(): Promise<ServiceInfo> {
    return (await this.call<ServiceInfo>('serviceInfo', 'GET', '/desktop/v1/service', undefined, { timeoutMs: 5000 })).data;
  }

  /** The fields of a serve config that differ from the one the service runs with (window-only fields are ignored). */
  async configDiffers(config: Record<string, unknown>): Promise<{ differs: string[]; activeRuns: number }> {
    return (await this.call<{ differs: string[]; activeRuns: number }>('serviceConfig', 'POST', '/desktop/v1/service/config', config, { timeoutMs: 5000 })).data;
  }

  /** Stops the service. Without force the service refuses (409) while runs are open. */
  async shutdownService(force: boolean): Promise<{ state: string; activeRuns?: number; message?: string }> {
    return (await this.call<{ state: string; activeRuns?: number; message?: string }>('shutdownService', 'POST', '/desktop/v1/service/shutdown', { force }, { expect: [202, 409], timeoutMs: 10_000 })).data;
  }

  /**
   * Follows a run's journal from its first byte: every event the run produced, once, then live
   * until the run ends. Cancelling the handle stops the run (the service is asked); closing the
   * window only drops this stream.
   */
  async follow(run: Pick<ManagedRun, 'id' | 'sessionId'>, signal?: AbortSignal): Promise<RunHandle> {
    const h = await this.openStream('followRun', 'GET', `${RUNS}/${enc(run.id)}/events?follow=1`, undefined, run.sessionId, signal);
    let seen = 0;
    const events = (async function* () {
      for await (const ev of h.events) {
        seen++;
        yield ev;
      }
    })();
    // docker-agent refused the run (no model, an agent that does not load): the journal is empty and
    // the record holds docker-agent's answer. The chat shows that answer, not a dropped stream.
    const done = h.done.then(async (d) => {
      if (seen > 0 || d.end.kind !== 'eof') return d;
      const rec = await this.getRun(run.id).catch(() => null);
      if (rec?.state !== 'failed' || !rec.error) return d;
      return { ...d, end: { kind: 'transport-error' as const, code: null, message: rec.error } };
    });
    return {
      sessionId: h.sessionId,
      events,
      done,
      cancel: async () => {
        await this.cancelRun(run.id);
      },
    };
  }
}

export const isManagedApi = (api: unknown): api is ManagedApi => !!api && (api as { managed?: unknown }).managed === true;
