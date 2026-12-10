import { describe, expect, it } from 'vitest';
import type { DockerAgentApi, RunHandle, RunOptions } from '../src/client/api.ts';
import { EventDecoder } from '../src/client/decode.ts';
import { AgentClientError } from '../src/client/errors/index.ts';
import { TurnController } from '../src/client/turn.ts';

const dec = new EventDecoder();
const ev = (o: Record<string, unknown>) => dec.decode({ event: 'message', data: JSON.stringify({ timestamp: 't', ...o }), id: null, hasOwnId: false, retry: null });
const S = 'root';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A fake API whose run() streams the given events, optionally slowly, and honours cancel/abort. */
function fakeApi(opts: { openDelayMs?: number; events?: Record<string, unknown>[]; eventDelayMs?: number; holdMs?: number }) {
  let streaming = false;
  const calls = { run: 0, status: 0 };
  const api = {
    async run(_sid: string, o: RunOptions): Promise<RunHandle> {
      calls.run++;
      await new Promise<void>((resolve, reject) => {
        const t = setTimeout(resolve, opts.openDelayMs ?? 0);
        o.signal?.addEventListener('abort', () => {
          clearTimeout(t);
          reject(new AgentClientError({ category: 'cancelled', domain: 'transport', message: 'aborted', operation: 'run' }));
        });
      });
      streaming = true;
      let cancelled = false;
      let settle!: (v: Awaited<RunHandle['done']>) => void;
      const done = new Promise<Awaited<RunHandle['done']>>((r) => (settle = r));
      const events = (async function* () {
        for (const e of opts.events ?? []) {
          if (cancelled) break;
          if (opts.eventDelayMs) await sleep(opts.eventDelayMs);
          if (cancelled) break;
          yield ev(e);
        }
        for (let waited = 0; waited < (opts.holdMs ?? 0) && !cancelled; waited += 10) await sleep(10);
        streaming = false;
        settle({ end: cancelled ? { kind: 'cancelled' } : { kind: 'eof' }, truncatedEvent: false, oversizeEvents: 0 });
      })();
      return {
        sessionId: S,
        events,
        async cancel() {
          cancelled = true;
          streaming = false;
        },
        done,
      };
    },
    async getStatus() {
      calls.status++;
      return { streaming } as never;
    },
  };
  return { api: api as unknown as DockerAgentApi, calls };
}

const textEvents = [
  { type: 'stream_started', session_id: S, agent_name: 'a' },
  { type: 'agent_choice', content: 'Hel', session_id: S, message_id: 'm1', agent_name: 'a' },
  { type: 'agent_choice', content: 'lo', session_id: S, message_id: 'm1', agent_name: 'a' },
  { type: 'stream_stopped', session_id: S, agent_name: 'a' },
];

describe('TurnController', () => {
  it('normal completion', async () => {
    const { api } = fakeApi({ events: textEvents });
    const t = new TurnController(api, S);
    await t.start({ agentId: 'a', messages: [{ role: 'user', content: 'hi' }] });
    expect(t.active).toBe(true);
    await t.finished;
    expect(t.active).toBe(false);
    expect(t.state.status).toBe('finished');
    expect(t.state.items.find((i) => i.kind === 'assistant')).toMatchObject({ text: 'Hello' });
  });

  it('cancel before the stream opens ends cancelled, not failed, and does not hang', async () => {
    const { api, calls } = fakeApi({ openDelayMs: 2000, events: textEvents });
    const t = new TurnController(api, S);
    const started = t.start({ agentId: 'a', messages: [{ role: 'user', content: 'hi' }] });
    expect(t.active).toBe(true);
    await sleep(20);
    await t.cancel();
    await started; // resolves, does not throw
    expect(t.state.status).toBe('cancelled');
    expect(t.active).toBe(false);
    expect(calls.status).toBeGreaterThan(0);
  }, 5000);

  it('cancel during streaming ends cancelled', async () => {
    const many = [{ type: 'stream_started', session_id: S, agent_name: 'a' }, ...Array.from({ length: 50 }, (_, i) => ({ type: 'agent_choice', content: `t${i} `, session_id: S, message_id: 'm1', agent_name: 'a' }))];
    const { api } = fakeApi({ events: many, eventDelayMs: 20 });
    const t = new TurnController(api, S);
    await t.start({ agentId: 'a', messages: [{ role: 'user', content: 'hi' }] });
    await sleep(100);
    await t.cancel();
    expect(t.state.status).toBe('cancelled');
    expect(t.active).toBe(false);
  }, 5000);

  it('a second start while active is refused', async () => {
    const { api } = fakeApi({ events: textEvents, eventDelayMs: 50 });
    const t = new TurnController(api, S);
    await t.start({ agentId: 'a', messages: [{ role: 'user', content: 'hi' }] });
    await expect(t.start({ agentId: 'a', messages: [{ role: 'user', content: 'again' }] })).rejects.toMatchObject({ category: 'conflict' });
    await t.finished;
  });
});

describe('step limit', () => {
  it('max_iterations_reached waits for an answer; continue sends approve, stop sends reject', async () => {
    const resumes: string[] = [];
    const { api } = fakeApi({
      events: [
        { type: 'stream_started', session_id: S, agent_name: 'a' },
        { type: 'max_iterations_reached', max_iterations: 3, session_id: S, agent_name: 'a' },
      ],
      holdMs: 300,
    });
    (api as unknown as { resume: (id: string, c: string) => Promise<void> }).resume = async (_id, c) => {
      resumes.push(c);
    };
    const t = new TurnController(api, S);
    await t.start({ agentId: 'a', messages: [{ role: 'user', content: 'go' }] });
    await sleep(30);
    expect(t.state.iterationLimit).toEqual({ max: 3, sessionId: S });
    expect(t.state.status).toBe('waiting-input');
    await t.answerIterationLimit('continue');
    expect(t.state.iterationLimit).toBeNull();
    await expect(t.answerIterationLimit('stop')).rejects.toMatchObject({ category: 'conflict' });
    expect(resumes).toEqual(['approve']);
    await t.finished;
  });
});
