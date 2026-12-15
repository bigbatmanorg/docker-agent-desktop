// Two sub-agents of one batch that wait for an approval at the same time.
// docker-agent (v1.168.1, v1.171.0) sends their tool_call_confirmation events without session_id,
// and POST /resume names no call: the runtime hands an answer to whichever prompt waits first on
// its one resume channel (buffer 1; a second answer sent before the first is taken is dropped;
// a new prompt discards a buffered answer). FakeEngine below models exactly that
// (pkg/runtime/runtime.go Resume/armResume, pkg/runtime/toolexec/dispatcher.go askUser).
import { describe, expect, it } from 'vitest';
import type { DockerAgentApi, RunHandle } from '../src/client/api.ts';
import { EventDecoder } from '../src/client/decode.ts';
import { RunState, STEP_LIMIT_KEY } from '../src/client/reducer.ts';
import { TurnController } from '../src/client/turn.ts';

const dec = new EventDecoder();
const ev = (o: Record<string, unknown>) => dec.decode({ event: 'message', data: JSON.stringify({ timestamp: 't', ...o }), id: null, hasOwnId: false, retry: null });
const R = 'root';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (pred: () => boolean, ms = 2000) => {
  const end = Date.now() + ms;
  while (!pred()) {
    if (Date.now() > end) throw new Error('timed out');
    await sleep(5);
  }
};

const confirmation = (id: string, agent: string, path: string) => ({
  type: 'tool_call_confirmation',
  tool_call: { id, type: 'function', function: { name: 'write_file', arguments: JSON.stringify({ path, content: agent }) } },
  tool_definition: { name: 'write_file', category: 'filesystem' },
  agent_name: agent,
});

type Resume = { confirmation: string; reason?: string; toolName?: string };

class FakeEngine {
  private queue: Record<string, unknown>[] = [];
  private wake: (() => void) | null = null;
  private ended = false;
  /** Prompts parked on the resume channel, oldest first (Go's channel receive queue is FIFO). */
  parked: { id: string; agent: string }[] = [];
  buffered: Resume | null = null;
  /** What each tool call actually got. */
  outcome = new Map<string, Resume>();
  resumes: Resume[] = [];
  /** Calls the runtime has acted on, in order, and how many it had acted on when each resume arrived. */
  acted: string[] = [];
  actedAtResume: number[] = [];
  dropped = 0;
  /** Delay before the runtime emits the events of an answered prompt. */
  actDelayMs = 0;
  /** Called after an answered prompt's events: lets a test make an agent ask again. */
  afterAnswer: (id: string, r: Resume) => void = () => undefined;

  emit(e: Record<string, unknown>): void {
    this.queue.push(e);
    this.wake?.();
  }
  /** A sub-agent asks: arm (drop a buffered answer) then publish and park. */
  ask(id: string, agent: string, path = `${agent}.txt`): void {
    this.buffered = null;
    this.emit(confirmation(id, agent, path));
    this.parked.push({ id, agent });
  }
  end(): void {
    this.emit({ type: 'stream_stopped', session_id: R, agent_name: 'root' });
    this.ended = true;
    this.wake?.();
  }
  private deliver(r: Resume): void {
    const w = this.parked.shift()!;
    this.outcome.set(w.id, r);
    const go = () => {
      this.acted.push(w.id);
      if (r.confirmation === 'reject') {
        this.emit({ type: 'tool_call_response', tool_call_id: w.id, tool_definition: { name: 'write_file' }, response: `The user rejected the tool call.${r.reason ? ` Reason: ${r.reason}` : ''}`, result: { output: 'rejected', isError: true }, agent_name: w.agent });
      } else {
        this.emit({ type: 'tool_call', tool_call: { id: w.id, type: 'function', function: { name: 'write_file', arguments: '{}' } }, agent_name: w.agent });
        this.emit({ type: 'tool_call_response', tool_call_id: w.id, tool_definition: { name: 'write_file' }, response: 'written', result: { output: 'written', isError: false }, agent_name: w.agent });
      }
      this.afterAnswer(w.id, r);
    };
    if (this.actDelayMs) setTimeout(go, this.actDelayMs);
    else go();
  }
  api(): DockerAgentApi {
    const self = this;
    return {
      async run(): Promise<RunHandle> {
        let settle!: (v: Awaited<RunHandle['done']>) => void;
        const done = new Promise<Awaited<RunHandle['done']>>((r) => (settle = r));
        const events = (async function* () {
          for (;;) {
            while (self.queue.length) yield ev(self.queue.shift()!);
            if (self.ended) break;
            await new Promise<void>((r) => (self.wake = r));
          }
          settle({ end: { kind: 'eof' }, truncatedEvent: false, oversizeEvents: 0 });
        })();
        return { sessionId: R, events, async cancel() {}, done };
      },
      async resume(_sid: string, confirmation: string, opts: { reason?: string; toolName?: string } = {}) {
        const r: Resume = { confirmation, ...opts };
        self.resumes.push(r);
        self.actedAtResume.push(self.acted.length);
        if (self.parked.length && !self.buffered) self.deliver(r);
        else if (!self.buffered) self.buffered = r;
        else self.dropped++;
      },
      async getStatus() {
        return { streaming: !self.ended } as never;
      },
    } as unknown as DockerAgentApi;
  }
}

/** A lead whose transfer_task batch started two delegates; both ask for write_file. */
async function twoWaiting(engine = new FakeEngine()) {
  const t = new TurnController(engine.api(), R, () => undefined, undefined, { pollMs: 5, answerTakenMs: 500 });
  await t.start({ agentId: 'root', messages: [{ role: 'user', content: 'go' }] });
  engine.emit({ type: 'stream_started', session_id: R, agent_name: 'root' });
  engine.emit({ type: 'stream_started', session_id: 'sub-a', agent_name: 'alpha' });
  engine.emit({ type: 'stream_started', session_id: 'sub-b', agent_name: 'beta' });
  engine.ask('call-a', 'alpha');
  engine.ask('call-b', 'beta');
  await until(() => t.state.approvals.size === 2);
  return { t, engine };
}

describe('two parallel delegates waiting for an approval', () => {
  it('the reducer keeps both confirmations (the second does not replace the first)', async () => {
    const { t, engine } = await twoWaiting();
    expect([...t.state.approvals.keys()]).toEqual(['call-a', 'call-b']);
    expect([...t.state.approvals.values()].map((a) => a.agent)).toEqual(['alpha', 'beta']);
    expect(t.state.waitingKeys()).toEqual(['call-a', 'call-b']);
    expect(t.state.status).toBe('waiting-approval');
    engine.end();
    await t.finished;
  });

  it('a decision for one call alone is refused; nothing is sent', async () => {
    const { t, engine } = await twoWaiting();
    await expect(t.approve('approve')).rejects.toMatchObject({ category: 'conflict' });
    await expect(t.approve('approve', { shown: ['call-b'] })).rejects.toMatchObject({ category: 'conflict' });
    await expect(t.approve('reject', { shown: ['call-a'] })).rejects.toMatchObject({ category: 'conflict' });
    await expect(t.approve('approve-tool', { shown: ['call-a', 'call-b'], toolName: 'write_file' })).rejects.toMatchObject({ category: 'validation' });
    expect(engine.resumes).toEqual([]);
    expect(t.state.approvals.size).toBe(2);
    engine.end();
    await t.finished;
  });

  it('approve all shown: one resume per call, each sent after the previous was taken; both run', async () => {
    const engine = new FakeEngine();
    engine.actDelayMs = 30; // the runtime acts on an answer a little later
    const { t } = await twoWaiting(engine);
    await t.approve('approve', { shown: ['call-a', 'call-b'] });
    await until(() => engine.outcome.size === 2);
    expect(engine.dropped).toBe(0);
    expect(engine.actedAtResume).toEqual([0, 1]); // the second answer only after the first was acted on
    expect(engine.outcome.get('call-a')?.confirmation).toBe('approve');
    expect(engine.outcome.get('call-b')?.confirmation).toBe('approve');
    await until(() => t.state.items.filter((i) => i.kind === 'tool' && i.status === 'done').length === 2);
    expect(t.state.approvals.size).toBe(0);
    expect(t.state.items.some((i) => i.kind === 'notice' && i.level === 'warning')).toBe(false);
    engine.end();
    await t.finished;
  });

  it('reject all shown: both are rejected with the reason; neither runs', async () => {
    const { t, engine } = await twoWaiting();
    await t.approve('reject', { shown: ['call-b', 'call-a'], reason: 'not now' });
    await until(() => engine.outcome.size === 2);
    for (const id of ['call-a', 'call-b']) expect(engine.outcome.get(id)).toEqual({ confirmation: 'reject', reason: 'not now' });
    await until(() => t.state.items.filter((i) => i.kind === 'tool' && i.status === 'rejected').length === 2);
    expect(t.state.items.some((i) => i.kind === 'tool' && (i.status === 'running' || i.status === 'done'))).toBe(false);
    engine.end();
    await t.finished;
  });

  it.each(['approve', 'reject'] as const)('%s all shown when the runtime gives the first answer to the other call: both are settled, no warning', async (verb) => {
    const engine = new FakeEngine();
    engine.actDelayMs = 20;
    const { t } = await twoWaiting(engine);
    engine.parked.reverse(); // parked in another order than the events arrived
    await t.approve(verb, { shown: ['call-a', 'call-b'] });
    await until(() => engine.acted.length === 2);
    expect(engine.acted).toEqual(['call-b', 'call-a']);
    expect(engine.actedAtResume).toEqual([0, 1]);
    expect([...engine.outcome.values()].map((r) => r.confirmation)).toEqual([verb, verb]);
    const status = verb === 'approve' ? 'done' : 'rejected';
    await until(() => t.state.items.filter((i) => i.kind === 'tool' && i.status === status).length === 2);
    expect(t.state.waitingKeys()).toEqual([]);
    expect(t.state.items.some((i) => i.kind === 'notice' && i.level === 'warning')).toBe(false);
    engine.end();
    await t.finished;
  });

  it('an answer taken by a request that was not shown stops the batch with a warning', async () => {
    const engine = new FakeEngine();
    engine.actDelayMs = 20;
    const { t } = await twoWaiting(engine);
    engine.parked.unshift({ id: 'call-c', agent: 'gamma' }); // waits already, its event comes late
    const answered = t.approve('approve', { shown: ['call-a', 'call-b'] });
    engine.emit(confirmation('call-c', 'gamma', 'c.txt'));
    await expect(answered).rejects.toMatchObject({ category: 'conflict' });
    expect(engine.resumes).toHaveLength(1);
    expect(t.state.waitingKeys().sort()).toEqual(['call-a', 'call-b']);
    expect(t.state.items.some((i) => i.kind === 'notice' && i.eventType === 'desktop_answer_misrouted')).toBe(true);
    engine.end();
    await t.finished;
  });

  it('a third request that arrived after display: the shown set is refused, nothing is sent', async () => {
    const { t, engine } = await twoWaiting();
    const shown = t.state.waitingKeys();
    engine.ask('call-c', 'gamma');
    await until(() => t.state.approvals.size === 3);
    await expect(t.approve('approve', { shown })).rejects.toMatchObject({ category: 'conflict' });
    expect(engine.resumes).toEqual([]);
    expect(t.state.waitingKeys()).toEqual(['call-a', 'call-b', 'call-c']);
    engine.end();
    await t.finished;
  });

  it('a request that arrives while answering stops the batch; the rest wait for a new decision', async () => {
    const engine = new FakeEngine();
    // alpha asks again as soon as its first call ran (before the answer for beta is sent).
    engine.afterAnswer = (id) => {
      if (id === 'call-a') engine.ask('call-a2', 'alpha', 'again.txt');
    };
    const { t } = await twoWaiting(engine);
    await expect(t.approve('approve', { shown: ['call-a', 'call-b'] })).rejects.toMatchObject({ category: 'conflict' });
    expect(engine.resumes).toHaveLength(1);
    expect(engine.outcome.get('call-a')?.confirmation).toBe('approve');
    expect(engine.outcome.has('call-a2')).toBe(false);
    expect(t.state.waitingKeys()).toEqual(['call-b', 'call-a2']);
    // The new pair is answered together again.
    await t.approve('reject', { shown: ['call-b', 'call-a2'] });
    await until(() => engine.outcome.size === 3);
    expect(engine.outcome.get('call-b')?.confirmation).toBe('reject');
    expect(engine.outcome.get('call-a2')?.confirmation).toBe('reject');
    engine.end();
    await t.finished;
  });

  it('an answer the runtime gave to another call is shown, and the call it was meant for waits again', () => {
    const s = new RunState(R);
    s.apply(ev({ type: 'stream_started', session_id: R, agent_name: 'root' }));
    s.apply(ev(confirmation('call-a', 'alpha', 'a.txt')));
    s.noteApprovalDecision('call-a', 'approve');
    // call-b's prompt was published before call-a's answer arrived, and got that answer.
    s.apply(ev(confirmation('call-b', 'beta', 'b.txt')));
    s.apply(ev({ type: 'tool_call', tool_call: { id: 'call-b', type: 'function', function: { name: 'write_file', arguments: '{}' } }, agent_name: 'beta' }));
    expect(s.items.find((i) => i.kind === 'notice' && i.level === 'warning')).toMatchObject({ text: expect.stringContaining('given for write_file to write_file of beta') });
    expect(s.waitingKeys()).toEqual(['call-a']);
    expect(s.items.find((i) => i.kind === 'tool' && i.toolCallId === 'call-a')).toMatchObject({ status: 'awaiting-approval' });
  });

  it('an approval and the step limit at once are answered together; the step limit last', async () => {
    const engine = new FakeEngine();
    const t = new TurnController(engine.api(), R, () => undefined, undefined, { pollMs: 5, answerTakenMs: 500 });
    await t.start({ agentId: 'root', messages: [{ role: 'user', content: 'go' }] });
    engine.emit({ type: 'stream_started', session_id: R, agent_name: 'root' });
    engine.ask('call-a', 'alpha');
    engine.emit({ type: 'max_iterations_reached', max_iterations: 5, agent_name: 'root' });
    await until(() => t.state.waitingKeys().length === 2);
    expect(t.state.waitingKeys()).toEqual(['call-a', STEP_LIMIT_KEY]);
    await expect(t.answerIterationLimit('continue')).rejects.toMatchObject({ category: 'conflict' });
    await expect(t.approve('approve', { shown: ['call-a'] })).rejects.toMatchObject({ category: 'conflict' });
    await t.approve('reject', { shown: [STEP_LIMIT_KEY, 'call-a'] });
    expect(engine.resumes.map((r) => r.confirmation)).toEqual(['reject', 'reject']);
    expect(t.state.waitingKeys()).toEqual([]);
    engine.end();
    await t.finished;
  });

  it('one waiting request keeps every verb, including always-allow', async () => {
    const engine = new FakeEngine();
    const t = new TurnController(engine.api(), R, () => undefined, undefined, { pollMs: 5 });
    await t.start({ agentId: 'root', messages: [{ role: 'user', content: 'go' }] });
    engine.ask('call-a', 'root');
    await until(() => t.state.approvals.size === 1);
    await t.approve('approve-tool', { shown: ['call-a'], toolName: 'write_file' });
    expect(engine.outcome.get('call-a')).toEqual({ confirmation: 'approve-tool', toolName: 'write_file' });
    engine.end();
    await t.finished;
  });
});
