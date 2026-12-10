// @vitest-environment jsdom
// Reopening a chat with an open background run (KDE check 2026-12-09): two history loads of the same
// chat at once (start-up and selecting it) followed the run twice in one window. One follow only.
import { expect, test, vi } from 'vitest';

vi.mock('@neutralinojs/lib', () => {
  const fail = new Proxy({}, { get: () => async () => { throw new Error('no native host in tests'); } });
  return { filesystem: fail, os: fail, app: fail, events: fail, init: () => {}, window: fail, computer: fail, clipboard: fail };
});
vi.mock('../src/log.ts', () => ({ log: async () => {} }));

const { useConversations } = await import('../src/stores/conversations.ts');
const { useRuntime } = await import('../src/stores/runtime.ts');

const F = '/w';
const ID = 'sess-1';
const RUN = { id: 'r'.repeat(32), sessionId: ID, agentId: 'assistant', state: 'running', created: 'c', updated: 'u', baseMessages: 1, bytes: 10 };

test('two concurrent history loads attach to an open run once', async () => {
  let release!: () => void;
  const listed = new Promise<void>((r) => (release = r));
  let stop!: () => void;
  const ended = new Promise<void>((r) => (stop = r));
  const follow = vi.fn(async () => ({
    sessionId: ID,
    events: (async function* () {
      await ended;
    })(),
    done: ended.then(() => ({ end: { kind: 'eof' as const }, truncatedEvent: false, oversizeEvents: 0 })),
    cancel: async () => stop(),
  }));
  const api = {
    managed: true,
    getSession: async () => ({ id: ID, messages: [{ message: { role: 'user', content: 'earlier' } }, { message: { role: 'user', content: 'in the run' } }] }),
    listRuns: vi.fn(async () => {
      await listed;
      return [RUN];
    }),
    follow,
    getStatus: async () => ({ streaming: false }),
  };
  useRuntime.setState({ projects: { [F]: { api, state: 'running', agents: [] } } as never });
  useConversations.setState({ folders: { [F]: { chats: {}, sessions: [{ id: ID }] } } as never, open: {} });

  const a = useConversations.getState().loadHistory(ID);
  const b = useConversations.getState().loadHistory(ID);
  release();
  await vi.waitFor(() => expect(follow).toHaveBeenCalled());
  await new Promise((r) => setTimeout(r, 20));
  expect(follow).toHaveBeenCalledTimes(1);
  const entry = useConversations.getState().open[ID]!;
  expect(entry.turn?.active).toBe(true);
  expect(entry.history.length).toBe(1); // the stored history up to the run; the run itself comes from its journal
  stop();
  await Promise.all([a, b]);
});
