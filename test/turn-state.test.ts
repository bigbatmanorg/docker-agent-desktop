// Roadmap 0.4 milestone 2: turn and approval state (review U2, U5, U12).
import { describe, expect, it } from 'vitest';
import type { DockerAgentApi, RunHandle, RunOptions } from '../src/client/api.ts';
import { EventDecoder } from '../src/client/decode.ts';
import { AgentClientError } from '../src/client/errors/index.ts';
import { RunState } from '../src/client/reducer.ts';
import { TurnController } from '../src/client/turn.ts';

const dec = new EventDecoder();
const ev = (o: Record<string, unknown>) => dec.decode({ event: 'message', data: JSON.stringify({ timestamp: 't', ...o }), id: null, hasOwnId: false, retry: null });
const S = 'root';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * A fake API: run() streams `events`, then holds the stream open for `holdMs`. After a cancel the
 * server keeps reporting `streaming` for `cancelLagMs` (a long shell tool that stops slowly).
 */
function fakeApi(opts: { events: Record<string, unknown>[]; holdMs?: number; cancelLagMs?: number; endWithoutStop?: boolean }) {
  let streaming = false;
  let idleAt = 0;
  const api = {
    async run(_sid: string, o: RunOptions): Promise<RunHandle> {
      streaming = true;
      let cancelled = false;
      let settle!: (v: Awaited<RunHandle['done']>) => void;
      const done = new Promise<Awaited<RunHandle['done']>>((r) => (settle = r));
      void o;
      const events = (async function* () {
        for (const e of opts.events) {
          if (cancelled) break;
          yield ev(e);
        }
        for (let waited = 0; waited < (opts.holdMs ?? 0) && !cancelled; waited += 10) await sleep(10);
        if (!cancelled) streaming = false;
        settle({ end: cancelled ? { kind: 'cancelled' } : { kind: 'eof' }, truncatedEvent: false, oversizeEvents: 0 });
      })();
      return {
        sessionId: S,
        events,
        async cancel() {
          cancelled = true;
          idleAt = Date.now() + (opts.cancelLagMs ?? 0);
        },
        done,
      };
    },
    async getStatus() {
      if (streaming && idleAt && Date.now() >= idleAt) streaming = false;
      return { streaming } as never;
    },
    async resume() {},
  };
  return api as unknown as DockerAgentApi;
}

const confirmation = [
  { type: 'stream_started', session_id: S, agent_name: 'a' },
  { type: 'tool_call_confirmation', session_id: S, agent_name: 'a', tool_call: { id: 'c1', type: 'function', function: { name: 'write_file', arguments: '{"path":"a.txt"}' } } },
];

describe('Stop and lost connections clear what waits for an answer (U2)', () => {
  it('Stop during a pending approval leaves no approval', async () => {
    const t = new TurnController(fakeApi({ events: confirmation, holdMs: 5000 }), S);
    await t.start({ agentId: 'a', messages: [{ role: 'user', content: 'go' }] });
    await sleep(30);
    expect(t.state.approvals.size).toBe(1);
    await t.cancel();
    expect(t.active).toBe(false);
    expect(t.state.status).toBe('cancelled');
    expect(t.state.approvals.size).toBe(0);
    const tool = t.state.items.find((i) => i.kind === 'tool');
    expect(tool && tool.kind === 'tool' ? tool.status : null).not.toBe('awaiting-approval');
  }, 5000);

  it('a transport that ends without stream_stopped clears approvals, the step limit and questions', () => {
    const st = new RunState(S);
    for (const e of [
      ...confirmation,
      { type: 'max_iterations_reached', max_iterations: 3, session_id: S, agent_name: 'a' },
      { type: 'elicitation_request', session_id: S, agent_name: 'a', elicitation_id: 'e1', message: 'Which?', mode: 'form', schema: {} },
    ]) st.apply(ev(e));
    expect(st.approvals.size).toBe(1);
    expect(st.iterationLimit).not.toBeNull();
    expect(st.elicitations.size).toBe(1);
    st.markTransportEnded('error', 'connection reset');
    expect(st.approvals.size).toBe(0);
    expect(st.iterationLimit).toBeNull();
    expect(st.elicitations.size).toBe(0);
    expect(st.status).toBe('disconnected');
  });
});

describe('a slow cancel never leaves the turn "stopping" (U5)', () => {
  it('ends cancelled or unknown, and turns cancelled once the runtime is idle', async () => {
    const many = [{ type: 'stream_started', session_id: S, agent_name: 'a' }];
    const t = new TurnController(fakeApi({ events: many, holdMs: 5000, cancelLagMs: 400 }), S, () => {}, undefined, { reconcileMs: 100, pollMs: 50, watchMs: 50 });
    await t.start({ agentId: 'a', messages: [{ role: 'user', content: 'go' }] });
    await sleep(20);
    await t.cancel();
    expect(t.active).toBe(false);
    expect(['cancelled', 'unknown']).toContain(t.state.status);
    await sleep(800);
    expect(t.state.status).toBe('cancelled');
  }, 5000);

  it('a status error after the deadline gives unknown, not cancelling', async () => {
    const api = fakeApi({ events: [{ type: 'stream_started', session_id: S, agent_name: 'a' }], holdMs: 5000, cancelLagMs: 60_000 });
    (api as unknown as { getStatus: () => Promise<never> }).getStatus = async () => {
      throw new AgentClientError({ category: 'timeout', domain: 'transport', message: 'slow', operation: 'status' });
    };
    const t = new TurnController(api, S, () => {}, undefined, { reconcileMs: 100, pollMs: 50, watchMs: 50 });
    await t.start({ agentId: 'a', messages: [{ role: 'user', content: 'go' }] });
    await sleep(20);
    await t.cancel();
    expect(t.state.status).toBe('unknown');
    t.dispose();
  }, 5000);
});

describe('an earlier error does not fail a later turn in the same stream (U12)', () => {
  it('a follow-up after an error ends finished', () => {
    const st = new RunState(S);
    for (const e of [
      { type: 'stream_started', session_id: S, agent_name: 'a' },
      { type: 'error', session_id: S, agent_name: 'a', error: 'model said no' },
      { type: 'stream_stopped', session_id: S, agent_name: 'a' },
    ]) st.apply(ev(e));
    expect(st.status).toBe('failed');
    for (const e of [
      { type: 'stream_started', session_id: S, agent_name: 'a' },
      { type: 'agent_choice', content: 'done', session_id: S, message_id: 'm2', agent_name: 'a' },
      { type: 'stream_stopped', session_id: S, agent_name: 'a' },
    ]) st.apply(ev(e));
    expect(st.status).toBe('finished');
  });
});

describe('status changes go through RunState methods', () => {
  it('turn.ts assigns no status directly', async () => {
    const { readFileSync } = await import('node:fs');
    const src = readFileSync('src/client/turn.ts', 'utf8');
    expect(src).not.toMatch(/state\.status\s*=[^=]/);
    expect(src).not.toMatch(/state\.lastError\s*=[^=]/);
  });
});
