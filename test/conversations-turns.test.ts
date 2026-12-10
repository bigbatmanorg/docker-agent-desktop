// @vitest-environment jsdom
// Roadmap 0.4 milestone 2: turns in the conversations store (review U10, U11).
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

// chats.json without a disk: every chat uses agent "a".
vi.mock('../src/runtime/chats.ts', async (orig) => {
  const real = await orig<typeof import('../src/runtime/chats.ts')>();
  const chats = { s1: { agent: 'a', model: null } };
  return { ...real, loadChats: async () => chats, updateChat: async () => chats };
});

// No native host in tests: every Neutralino call fails at once instead of waiting forever.
vi.mock('@neutralinojs/lib', () => {
  const fail = new Proxy({}, { get: () => async () => { throw new Error('no native host in tests'); } });
  return { filesystem: fail, os: fail, app: fail, events: fail, init: () => {}, window: fail, computer: fail, clipboard: fail };
});
import type { DockerAgentApi, RunHandle } from '../src/client/api.ts';
import { EventDecoder } from '../src/client/decode.ts';
import { AgentClientError } from '../src/client/errors/index.ts';
import { useConversations, type ConversationEntry } from '../src/stores/conversations.ts';
import { useRuntime } from '../src/stores/runtime.ts';

const dec = new EventDecoder();
const ev = (o: Record<string, unknown>) => dec.decode({ event: 'message', data: JSON.stringify({ timestamp: 't', ...o }), id: null, hasOwnId: false, retry: null });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function fakeApi(opts: { holdMs?: number; failRun?: boolean } = {}) {
  const runs: { model?: string }[] = [];
  const api = {
    async run(sid: string, o: { model?: string }): Promise<RunHandle> {
      runs.push({ ...(o.model ? { model: o.model } : {}) });
      if (opts.failRun) throw new AgentClientError({ category: 'unavailable', domain: 'transport', message: 'connection refused', operation: 'run' });
      let settle!: (v: Awaited<RunHandle['done']>) => void;
      const done = new Promise<Awaited<RunHandle['done']>>((r) => (settle = r));
      const events = (async function* () {
        yield ev({ type: 'stream_started', session_id: sid, agent_name: 'a' });
        await sleep(opts.holdMs ?? 0);
        yield ev({ type: 'stream_stopped', session_id: sid, agent_name: 'a' });
        settle({ end: { kind: 'eof' }, truncatedEvent: false, oversizeEvents: 0 });
      })();
      return { sessionId: sid, events, async cancel() {}, done };
    },
    async getStatus() {
      return { streaming: false };
    },
    async listSessions() {
      return [];
    },
    async getSession(id: string) {
      return { id, messages: [] };
    },
  };
  return { api: api as unknown as DockerAgentApi, runs };
}

const initial = useConversations.getState();
const entry = (p: Partial<ConversationEntry> = {}): ConversationEntry => ({
  sessionId: 's1', folder: '/f', history: [], historyLoaded: true, historyError: null, session: null, turn: null,
  pastStates: [], version: 0, lastError: null, pending: [], resetModel: null, ...p,
});

function setup(api: DockerAgentApi, e: ConversationEntry = entry()) {
  useRuntime.setState({ folder: '/f', projects: { '/f': { state: 'running', api, agents: [{ name: 'a', description: '', source: 'built-in', path: '/agents/a.yaml' }], projectDir: '/p', stopped: null } } });
  useConversations.setState({ ...initial, open: { s1: e }, selected: { folder: '/f', sessionId: 's1' }, folders: { '/f': { sessions: [], sessionsError: null, chats: { s1: { agent: 'a', model: null } }, changes: null } } });
}
beforeEach(() => useConversations.setState({ ...initial }));
afterEach(() => useRuntime.setState({ folder: null, projects: {} }));

describe('a turn from before reset() cannot come back (U10)', () => {
  test('the chat entry stays gone after the old turn ends', async () => {
    const { api } = fakeApi({ holdMs: 150 });
    setup(api);
    await useConversations.getState().send('s1', 'go');
    expect(useConversations.getState().open.s1?.turn?.active).toBe(true);
    useConversations.getState().reset('/f');
    await sleep(400);
    expect(useConversations.getState().open.s1).toBeUndefined();
  });
});

describe('the Default model reset is kept until a run opens (U11)', () => {
  test('a failed run keeps resetModel; the next run sends it', async () => {
    const failing = fakeApi({ failRun: true });
    setup(failing.api, entry({ resetModel: 'endpoint/brain' }));
    await useConversations.getState().send('s1', 'one');
    expect(useConversations.getState().open.s1?.lastError).toMatch(/connection refused/);
    expect(useConversations.getState().open.s1?.resetModel).toBe('endpoint/brain');

    const ok = fakeApi();
    useRuntime.getState().setProject('/f', { api: ok.api });
    useConversations.setState({ open: { s1: { ...useConversations.getState().open.s1!, turn: null } } });
    await useConversations.getState().send('s1', 'two');
    expect(ok.runs[0]?.model).toBe('endpoint/brain');
    expect(useConversations.getState().open.s1?.resetModel).toBeNull();
    await useConversations.getState().open.s1?.turn?.finished;
  });
});

describe('a follow-up queued while idle stays visible (U6)', () => {
  test('queued_idle is kept after the turn and marked for the next message', async () => {
    const { api } = fakeApi({ holdMs: 100 });
    (api as unknown as { followUp: () => Promise<{ status: string }> }).followUp = async () => ({ status: 'queued_idle' });
    setup(api);
    await useConversations.getState().send('s1', 'go');
    await useConversations.getState().send('s1', 'after', { mode: 'queue' });
    await useConversations.getState().open.s1!.turn!.finished;
    await sleep(50);
    const pending = useConversations.getState().open.s1!.pending;
    expect(pending.map((p) => [p.text, p.idle])).toEqual([['after', true]]);
    // The next message takes it along: it is no longer "idle" once that turn runs.
    await useConversations.getState().send('s1', 'next');
    expect(useConversations.getState().open.s1!.pending.map((p) => p.idle)).toEqual([false]);
    await useConversations.getState().open.s1!.turn!.finished;
  });
});

describe('branching matches the message, not its text (U8)', () => {
  test('the first of two "continue" messages branches at the first', async () => {
    const { RunState } = await import('../src/client/reducer.ts');
    const forks: number[] = [];
    const { api } = fakeApi();
    Object.assign(api, {
      async getSession(id: string) {
        return { id, messages: [
          { message: { role: 'user', content: 'continue' } },
          { message: { role: 'assistant', content: 'one' } },
          { message: { role: 'user', content: 'continue' } },
          { message: { role: 'assistant', content: 'two' } },
        ] };
      },
      async forkSession(_id: string, ordinal: number) {
        forks.push(ordinal);
        return { id: 'forked' };
      },
    });
    const st = new RunState('s1');
    st.apply(ev({ type: 'user_message', message: 'continue', session_id: 's1' }));
    const st2 = new RunState('s1');
    st2.apply(ev({ type: 'user_message', message: 'continue', session_id: 's1' }));
    setup(api, entry({ pastStates: [st, st2] }));
    const first = st.items.find((i) => i.kind === 'user')!;
    await useConversations.getState().branch('s1', first as never);
    expect(forks).toEqual([0]);
  });
});

describe('memory over a long day (U16)', () => {
  test('only the latest turn keeps its raw event log (activity panel, 0.5 milestone 8)', async () => {
    const { api } = fakeApi({ holdMs: 10 });
    setup(api);
    await useConversations.getState().send('s1', 'go');
    const t = useConversations.getState().open.s1!.turn!;
    await t.finished;
    await sleep(5);
    expect(t.state.log.length).toBeGreaterThan(0);
    await useConversations.getState().send('s1', 'again');
    const t2 = useConversations.getState().open.s1!.turn!;
    expect(t.state.log.length).toBe(0);
    await t2.finished;
    expect(t2.state.log.length).toBeGreaterThan(0);
  });
  test('after many turns the timeline is reloaded from the runtime instead of keeping every turn', async () => {
    const { api } = fakeApi();
    setup(api);
    for (let i = 0; i < 14; i++) {
      await useConversations.getState().send('s1', `turn ${i}`);
      await useConversations.getState().open.s1!.turn!.finished;
      await sleep(5);
    }
    expect(useConversations.getState().open.s1!.pastStates.length).toBeLessThanOrEqual(10);
  });
  test('chats not opened for a while are evicted; the selected and running ones stay', async () => {
    const { api } = fakeApi();
    setup(api);
    const old = Date.now() - 60 * 60_000;
    const open: Record<string, ConversationEntry> = {};
    for (const id of ['a', 'b', 'c']) open[id] = { ...entry({ sessionId: id }), lastViewed: old };
    useConversations.setState({ open: { ...useConversations.getState().open, ...open }, selected: { folder: '/f', sessionId: 's1' } });
    useConversations.getState().select({ folder: '/f', sessionId: 'b' });
    const keys = Object.keys(useConversations.getState().open).sort();
    expect(keys).toEqual(['b', 's1']);
  });
});
