// Ported from packages/agent-client/src/controller/turn.ts (old project, MIT).
// One conversation turn against a session: streams events into a RunState,
// handles approvals/elicitations, cancellation and post-transport
// reconciliation. UI-agnostic; the desktop wraps it in a store.

import type { APIMessage } from '../sdk/index.ts';
import type { DockerAgentApi, ElicitationAction, ResumeConfirmation, RunHandle } from './api.ts';
import { AgentClientError } from './errors/index.ts';
import { RunState, STEP_LIMIT_KEY } from './reducer.ts';

export interface TurnOptions {
  agentId: string;
  agentName?: string;
  messages: APIMessage[];
  model?: string;
}

export interface TurnTimings {
  /** How long reconcile() waits for the runtime to go idle after a Stop or a lost stream. */
  reconcileMs?: number;
  /** Poll interval within reconcile(). */
  pollMs?: number;
  /** After that, how often the runtime is asked again while the state is unknown (review U5). */
  watchMs?: number;
  /** And for how long. */
  watchForMs?: number;
  /**
   * While answering several waiting requests together: how long to wait for the runtime to act on
   * one answer before the next is sent.
   */
  answerTakenMs?: number;
}

/** Options of TurnController.approve. */
export interface ApproveOptions {
  reason?: string;
  toolName?: string;
  /**
   * The waiting requests the user saw when deciding (RunState.waitingKeys() at that time). Must be
   * exactly the requests that wait now; may be left out only while exactly one request waits.
   */
  shown?: readonly string[];
}

const conflict = (message: string, operation: string) => new AgentClientError({ category: 'conflict', domain: 'application', message, operation });

export class TurnController {
  readonly state: RunState;
  private readonly api: DockerAgentApi;
  private handle: RunHandle | null = null;
  private onChange: () => void;
  private cancelRequested = false;
  private running = false;
  private abort: AbortController | null = null;
  private readonly timings: Required<TurnTimings>;
  private watching: ReturnType<typeof setTimeout> | null = null;
  private answering = false;
  /** Resolves when the turn has fully ended and been reconciled. */
  finished: Promise<void> = Promise.resolve();

  constructor(api: DockerAgentApi, sessionId: string, onChange: () => void = () => undefined, state?: RunState, timings: TurnTimings = {}) {
    this.api = api;
    this.state = state ?? new RunState(sessionId);
    this.onChange = onChange;
    this.timings = { reconcileMs: 5000, pollMs: 150, watchMs: 2000, watchForMs: 10 * 60_000, answerTakenMs: 10_000, ...timings };
  }

  get sessionId(): string {
    return this.state.rootSessionId;
  }

  setOnChange(fn: () => void): void {
    this.onChange = fn;
  }

  /**
   * Starts the turn. Resolves once the stream is open (events keep flowing into `state`), or when
   * the turn was cancelled before the stream opened. `active` is true from this call until the
   * turn has ended and been reconciled.
   */
  async start(opts: TurnOptions): Promise<void> {
    if (this.running) throw new AgentClientError({ category: 'conflict', domain: 'application', message: 'a turn is already active for this controller', operation: 'turn.start' });
    this.running = true;
    this.cancelRequested = false;
    const ctl = new AbortController();
    this.abort = ctl;
    let finish!: () => void;
    this.finished = new Promise<void>((r) => (finish = r));
    const end = () => {
      this.running = false;
      this.abort = null;
      this.onChange();
      finish();
    };
    this.state.markStarting();
    this.onChange();
    let handle: RunHandle;
    try {
      handle = await this.api.run(this.sessionId, { agentId: opts.agentId, messages: opts.messages, ...(opts.agentName ? { agentName: opts.agentName } : {}), ...(opts.model ? { model: opts.model } : {}), signal: ctl.signal });
    } catch (e) {
      if (this.cancelRequested) {
        // Cancelled before the stream opened: ask the server whether a run is still going.
        this.state.markTransportEnded('cancelled');
        await this.reconcile();
        end();
        return;
      }
      this.state.markFailed(e instanceof Error ? e.message : String(e));
      end();
      throw e;
    }
    this.consume(handle, end);
  }

  /**
   * Attaches to a run that is already going (started by an earlier window, through the managed
   * service): `open` returns its event stream from the first event, which is replayed into this
   * fresh state once and then followed live. Nothing is submitted. Resolves once the stream is open.
   */
  async attach(open: () => Promise<RunHandle>): Promise<void> {
    if (this.running) throw new AgentClientError({ category: 'conflict', domain: 'application', message: 'a turn is already active for this controller', operation: 'turn.attach' });
    this.running = true;
    this.cancelRequested = false;
    this.abort = null;
    let finish!: () => void;
    this.finished = new Promise<void>((r) => (finish = r));
    const end = () => {
      this.running = false;
      this.onChange();
      finish();
    };
    this.state.markStarting();
    this.onChange();
    let handle: RunHandle;
    try {
      handle = await open();
    } catch (e) {
      this.state.markTransportEnded('error', e instanceof Error ? e.message : String(e));
      await this.reconcile();
      end();
      throw e;
    }
    this.consume(handle, end);
  }

  private consume(handle: RunHandle, end: () => void): void {
    this.handle = handle;
    this.state.markTransportOpen();
    this.onChange();
    if (this.cancelRequested) void handle.cancel();
    void (async () => {
      try {
        for await (const ev of handle.events) {
          this.state.apply(ev);
          this.onChange();
        }
      } catch (e) {
        if (!this.cancelRequested) this.state.markTransportEnded('error', e instanceof Error ? e.message : String(e));
      }
      const { end: how } = await handle.done;
      if (this.state.transport !== 'error') {
        this.state.markTransportEnded(this.cancelRequested ? 'cancelled' : how.kind === 'transport-error' ? 'error' : 'eof', how.kind === 'transport-error' ? how.message : undefined);
      }
      this.handle = null;
      this.onChange();
      if (this.state.status === 'cancelling' || this.state.status === 'disconnected') await this.reconcile();
      end();
    })();
  }

  /**
   * Server-verified reconciliation after cancel or transport loss (never replays the prompt). When
   * the runtime still runs the turn after `reconcileMs`, the state becomes `unknown` and the runtime
   * keeps being asked in the background until it is idle (review U5): a turn never stays
   * "stopping" or "running" after it has ended here.
   */
  async reconcile(maxWaitMs = this.timings.reconcileMs): Promise<void> {
    const deadline = Date.now() + maxWaitMs;
    for (;;) {
      const r = await this.askStatus();
      if (r !== 'streaming' && r !== 'error') return;
      if (Date.now() > deadline) {
        this.state.markUnknown();
        this.onChange();
        this.watchUntilIdle();
        return;
      }
      await new Promise((res) => setTimeout(res, this.timings.pollMs));
    }
  }

  /** One status question; applies a final answer to the state. */
  private async askStatus(): Promise<'idle' | 'streaming' | 'gone' | 'error'> {
    try {
      const st = await this.api.getStatus(this.sessionId);
      if (st.streaming) return 'streaming';
      this.settleIdle();
      return 'idle';
    } catch (e) {
      // 404: the session never ran on this server (for example cancelled before the request
      // arrived), so nothing is streaming.
      if (e instanceof AgentClientError && e.category === 'not_found') {
        this.settleIdle();
        return 'idle';
      }
      // The runtime is gone (helper stopped): the turn is disconnected; nothing to ask.
      if (e instanceof AgentClientError && e.category === 'unavailable') {
        this.state.markDisconnected();
        this.onChange();
        return 'gone';
      }
      return 'error';
    }
  }

  private settleIdle(): void {
    if (this.cancelRequested) this.state.markCancelled();
    else this.state.reconcile(false);
    this.onChange();
  }

  private watchUntilIdle(): void {
    this.dispose();
    const until = Date.now() + this.timings.watchForMs;
    const tick = async () => {
      this.watching = null;
      const r = await this.askStatus();
      if ((r === 'streaming' || r === 'error') && Date.now() < until && this.state.status === 'unknown') {
        this.watching = setTimeout(() => void tick(), this.timings.watchMs);
      }
    };
    this.watching = setTimeout(() => void tick(), this.timings.watchMs);
  }

  /** "Check again" for a turn whose state is unknown. */
  async recheck(): Promise<void> {
    if (this.running) return;
    await this.askStatus();
  }

  /** Stops background status checks (the chat was closed or the runtime restarted). */
  dispose(): void {
    if (this.watching) clearTimeout(this.watching);
    this.watching = null;
  }

  /**
   * Close the run stream; the runtime cancels the run (verified upstream semantics). Works while
   * the turn is still starting: the pending request is aborted and the turn ends `cancelled`.
   */
  async cancel(): Promise<void> {
    if (!this.running) return;
    if (!this.cancelRequested) {
      this.cancelRequested = true;
      this.state.markCancelling();
      this.onChange();
      this.abort?.abort();
      if (this.handle) await this.handle.cancel();
    }
    await this.finished;
  }

  /**
   * Answers the requests that wait for POST /resume: tool approvals and the step limit.
   *
   * docker-agent's resume request names no call and the runtime hands it to whichever prompt waits
   * on its one resume channel (buffer 1; a second answer sent before the first is taken is dropped).
   * Parallel sub-agents can each wait at once. So:
   *  - `shown` must be exactly the requests waiting now; anything that arrived since is refused;
   *  - one request: every verb; several: only approve or reject, applied to all of them;
   *  - several are answered one at a time: each next answer is sent only once the runtime has acted
   *    on the previous one and nothing new waits, otherwise the rest stay waiting and this throws.
   *    An answer that another request of the same list took counts for that request.
   */
  async approve(confirmation: ResumeConfirmation, opts: ApproveOptions = {}): Promise<void> {
    const op = 'turn.approve';
    const waiting = this.state.waitingKeys();
    if (waiting.length === 0) throw conflict('no pending approval (stale or already answered)', op);
    const shown = opts.shown ? [...opts.shown] : waiting.length === 1 ? waiting : null;
    if (!shown) throw conflict(`${waiting.length} requests wait for an answer; they can only be answered together`, op);
    if (shown.length !== waiting.length || !shown.every((k) => waiting.includes(k))) throw conflict('the waiting requests changed since they were shown; review them again', op);
    if (shown.length > 1 && confirmation !== 'approve' && confirmation !== 'reject') {
      throw new AgentClientError({ category: 'validation', domain: 'application', message: `${confirmation} cannot answer several requests together; only approve or reject can`, operation: op });
    }
    if (shown.length === 1 && shown[0] === STEP_LIMIT_KEY) throw conflict('the agent waits at its step limit, not for an approval', op);
    if (this.answering) throw conflict('an answer is still being sent', op);
    this.answering = true;
    try {
      // Approvals in arrival order, the step limit last (its answer cannot be observed).
      const order = [...waiting.filter((k) => k !== STEP_LIMIT_KEY), ...waiting.filter((k) => k === STEP_LIMIT_KEY)];
      const decision = confirmation === 'reject' ? 'reject' : 'approve';
      const body = { ...(opts.reason ? { reason: opts.reason } : {}), ...(opts.toolName ? { toolName: opts.toolName } : {}) };
      if (order.length > 1) this.state.answeringTogether = new Set(order);
      let rest = order;
      while (rest.length) {
        const key = rest[0]!;
        if (rest.length < order.length) {
          const now = this.state.waitingKeys();
          if (now.some((k) => !rest.includes(k))) throw conflict(`another request arrived while answering; it and the ${rest.length} not answered yet wait for a decision — review them again`, op);
          if (!rest.every((k) => now.includes(k))) throw conflict('the waiting requests changed while answering; review them again', op);
        }
        if (key === STEP_LIMIT_KEY) {
          const p = this.state.noteIterationDecision();
          this.onChange();
          try {
            await this.api.resume(this.sessionId, confirmation === 'reject' ? 'reject' : 'approve');
          } catch (e) {
            if (p) this.state.revertIterationDecision(p);
            this.onChange();
            throw e;
          }
          rest = rest.slice(1);
          continue;
        }
        const pending = this.state.noteApprovalDecision(key, decision);
        if (!pending) throw conflict('no pending approval for this call (stale or already answered)', op);
        this.onChange();
        try {
          // Resume is addressed to the ROOT session route; the runtime hands it to a waiting prompt.
          await this.api.resume(this.sessionId, confirmation, body);
        } catch (e) {
          this.state.revertApprovalDecision(pending);
          this.onChange();
          throw e;
        }
        if (rest.length === 1) break;
        // The runtime may hand the answer to another request of this list. It got the decision the user
        // gave for it, so only that one is settled and this one is answered next.
        const taken = await this.untilTaken(rest, op);
        rest = rest.filter((k) => k !== taken);
      }
    } finally {
      this.state.answeringTogether = null;
      this.answering = false;
    }
  }

  /**
   * Waits until the runtime has acted on the answer sent for `rest[0]` (it ran or ended a call) and
   * returns the request of `rest` that took it. An answer taken by a request outside `rest` throws.
   */
  private async untilTaken(rest: readonly string[], op: string): Promise<string> {
    const toolCallId = rest[0]!;
    const until = Date.now() + this.timings.answerTakenMs;
    for (;;) {
      const taken = rest.find((k) => this.state.decisionTaken(k));
      if (taken !== undefined) return taken;
      if (this.state.isWaiting(toolCallId)) throw conflict('Docker Agent gave the answer to another request; the remaining requests wait — review them again', op);
      if (!this.running) throw conflict('the turn ended while answering', op);
      if (Date.now() >= until) throw conflict('Docker Agent did not act on the answer in time; the remaining requests still wait', op);
      await new Promise((r) => setTimeout(r, Math.min(25, this.timings.pollMs)));
    }
  }

  /** Answers max_iterations_reached: continue (approve, 10 more iterations) or stop (reject). */
  async answerIterationLimit(decision: 'continue' | 'stop'): Promise<void> {
    if (this.state.iterationLimit && this.state.approvals.size > 0) throw conflict('tool approvals wait as well; the step limit can only be answered together with them', 'turn.answerIterationLimit');
    const pending = this.state.noteIterationDecision();
    if (!pending) throw conflict('the agent is not waiting at its step limit', 'turn.answerIterationLimit');
    this.onChange();
    try {
      await this.api.resume(this.sessionId, decision === 'continue' ? 'approve' : 'reject');
    } catch (e) {
      this.state.revertIterationDecision(pending);
      this.onChange();
      throw e;
    }
  }

  async answerElicitation(key: string, action: ElicitationAction, content: Record<string, unknown> | null): Promise<void> {
    const pending = this.state.noteElicitationAnswer(key, action);
    if (!pending) throw new AgentClientError({ category: 'conflict', domain: 'application', message: 'no pending elicitation with this id (already answered or closed)', operation: 'turn.answerElicitation' });
    this.onChange();
    try {
      await this.api.respondElicitation(this.sessionId, action, action === 'accept' ? content : null, pending.elicitationId);
    } catch (e) {
      this.state.revertElicitationAnswer(key, pending);
      this.onChange();
      throw e;
    }
  }

  get active(): boolean {
    return this.running;
  }
}
