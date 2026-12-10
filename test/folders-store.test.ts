// @vitest-environment jsdom
// Roadmap 0.4 milestone 4: the stores keep each folder apart.
import { describe, expect, test, vi } from 'vitest';
import type { DockerAgentApi, RunHandle } from '../src/client/api.ts';
import { EventDecoder } from '../src/client/decode.ts';

const files: Record<string, string> = {};
vi.mock('../src/runtime/chats.ts', async (orig) => {
  const real = await orig<typeof import('../src/runtime/chats.ts')>();
  const chats = (dir: string) => real.parseChats(files[dir] ?? null);
  return {
    ...real,
    loadChats: async (dir: string) => chats(dir),
    updateChat: async (dir: string, id: string, p: never) => {
      const next = real.patchChats(chats(dir), id, p);
      files[dir] = JSON.stringify(next);
      return next;
    },
    updateChats: async (dir: string, f: (c: never) => never) => {
      const next = f(chats(dir) as never);
      files[dir] = JSON.stringify(next);
      return next;
    },
  };
});
vi.mock('@neutralinojs/lib', () => {
  const fail = new Proxy({}, { get: () => async () => { throw new Error('no native host in tests'); } });
  return { filesystem: fail, os: fail, app: fail, events: fail, init: () => {}, window: fail, computer: fail, clipboard: fail };
});

import { anyTurnRunning, useConversations } from '../src/stores/conversations.ts';
import { useRuntime } from '../src/stores/runtime.ts';
import { cachedChatList, parseChats } from '../src/runtime/chats.ts';

const dec = new EventDecoder();
const ev = (o: Record<string, unknown>) => dec.decode({ event: 'message', data: JSON.stringify({ timestamp: 't', ...o }), id: null, hasOwnId: false, retry: null });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function fakeApi(sessionIds: string[], holdMs = 0) {
  return {
    async listSessions() {
      return sessionIds.map((id) => ({ id, title: `title of ${id}`, created_at: '2026-12-03T10:00:00Z', num_messages: 1 }));
    },
    async createSession() {
      return { id: `new-${sessionIds.length}` };
    },
    async getSession(id: string) {
      return { id, messages: [] };
    },
    async getStatus() {
      return { streaming: false };
    },
    async run(sid: string): Promise<RunHandle> {
      let settle!: (v: Awaited<RunHandle['done']>) => void;
      const done = new Promise<Awaited<RunHandle['done']>>((r) => (settle = r));
      const events = (async function* () {
        yield ev({ type: 'stream_started', session_id: sid, agent_name: 'a' });
        await sleep(holdMs);
        yield ev({ type: 'stream_stopped', session_id: sid, agent_name: 'a' });
        settle({ end: { kind: 'eof' }, truncatedEvent: false, oversizeEvents: 0 });
      })();
      return { sessionId: sid, events, async cancel() {}, done };
    },
  } as unknown as DockerAgentApi;
}

const agents = [{ name: 'a', description: '', source: 'built-in' as const, path: '/agents/a.yaml' }];

describe('two folders in one window', () => {
  test('each folder lists only its own sessions; reset(a) keeps folder b and its running turn', async () => {
    files['/pa'] = JSON.stringify({ a1: { agent: 'a', model: null } });
    files['/pb'] = JSON.stringify({ b1: { agent: 'a', model: null } });
    useRuntime.setState({
      folder: '/a',
      projects: {
        '/a': { state: 'running', api: fakeApi(['a1']), agents, projectDir: '/pa', stopped: null },
        '/b': { state: 'running', api: fakeApi(['b1'], 300), agents, projectDir: '/pb', stopped: null },
      },
    });
    const c = useConversations.getState();
    await c.refreshSessions('/a');
    await c.refreshSessions('/b');
    const st = () => useConversations.getState();
    expect(st().folders['/a']!.sessions.map((s) => s.id)).toEqual(['a1']);
    expect(st().folders['/b']!.sessions.map((s) => s.id)).toEqual(['b1']);
    // Titles from the runtime were written into each folder's chats.json.
    expect(parseChats(files['/pa']!).a1!.title).toBe('title of a1');
    expect(parseChats(files['/pb']!).a1).toBeUndefined();

    st().select({ folder: '/a', sessionId: 'a1' });
    st().select({ folder: '/b', sessionId: 'b1' });
    await sleep(10);
    await st().send('b1', 'go');
    expect(st().open.b1!.folder).toBe('/b');
    expect(anyTurnRunning('/b')).toBe(true);
    expect(anyTurnRunning('/a')).toBe(false);

    st().reset('/a');
    expect(st().open.a1).toBeUndefined();
    expect(st().open.b1?.turn?.active).toBe(true);
    expect(st().folders['/a']!.sessions).toEqual([]);
    expect(st().folders['/a']!.chats.a1?.agent).toBe('a'); // chats.json stays known
    expect(st().folders['/b']!.sessions.map((s) => s.id)).toEqual(['b1']);
    expect(st().selected).toEqual({ folder: '/b', sessionId: 'b1' });
    await st().open.b1!.turn!.finished;
    await sleep(20);
    expect(st().open.b1?.turn?.state.status).toBe('finished');
    // The finished turn recorded its time in folder b's chats.json.
    expect(parseChats(files['/pb']!).b1!.updated).toMatch(/^\d{4}-/);
  });

  test('a stopped folder lists its chats from chats.json', async () => {
    files['/pc'] = JSON.stringify({ c1: { agent: 'a', model: null, title: 'Older', updated: '2026-12-01T10:00:00.000Z' }, c2: { agent: 'a', model: null, title: 'Newer', updated: '2026-12-02T10:00:00.000Z' } });
    useRuntime.setState({ projects: { ...useRuntime.getState().projects, '/c': { state: 'stopped', api: null, agents: [], projectDir: '/pc', stopped: null } } });
    await useConversations.getState().refreshSessions('/c');
    const f = useConversations.getState().folders['/c']!;
    expect(f.sessions).toEqual([]);
    expect(cachedChatList(f.chats).map((x) => x.title)).toEqual(['Newer', 'Older']);
  });
});

describe('chats.json shapes', () => {
  test('0.2 strings, 0.3 {agent, model} and 0.4 {agent, model, title, updated} are all read', () => {
    const c = parseChats(JSON.stringify({
      v2: 'assistant',
      v3: { agent: 'team', model: 'endpoint/x' },
      v4: { agent: 'assistant', model: null, title: 'Fix the build', updated: '2026-12-03T10:00:00.000Z' },
      bad: { agent: 'assistant', model: null, title: 3, updated: 'not a date' },
    }));
    expect(c.v2).toEqual({ agent: 'assistant', model: null });
    expect(c.v3).toEqual({ agent: 'team', model: 'endpoint/x' });
    expect(c.v4).toEqual({ agent: 'assistant', model: null, title: 'Fix the build', updated: '2026-12-03T10:00:00.000Z' });
    expect(c.bad).toEqual({ agent: 'assistant', model: null });
    expect(cachedChatList(c).map((x) => x.id)[0]).toBe('v4');
  });
});
