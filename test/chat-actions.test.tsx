// @vitest-environment jsdom
// Roadmap 0.5 milestone 7: chat actions — store actions with a fake runtime API, the sidebar search
// with favourites and #tags, and the buttons of the header, the user message, the composer and
// the sidebar with the store actions replaced by spies.
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const chatsOnDisk: { value: Record<string, unknown> } = { value: {} };
vi.mock('../src/runtime/chats.ts', async (orig) => {
  const real = await orig<typeof import('../src/runtime/chats.ts')>();
  return {
    ...real,
    loadChats: async () => chatsOnDisk.value,
    updateChat: async (_dir: string, id: string, p: Record<string, unknown> | null) => {
      const next = { ...chatsOnDisk.value };
      if (p === null) delete next[id];
      else next[id] = { ...(next[id] as object), ...p };
      return (chatsOnDisk.value = next);
    },
    updateChats: async (_dir: string, fn: (c: Record<string, unknown>) => Record<string, unknown>) => (chatsOnDisk.value = fn(chatsOnDisk.value)),
  };
});
const titleCalls: Record<string, unknown>[] = [];
vi.mock('../src/runtime/agent-ops.ts', async (orig) => {
  const real = await orig<typeof import('../src/runtime/agent-ops.ts')>();
  return { ...real, generateTitle: async (_bridge: string, req: Record<string, unknown>) => (titleCalls.push(req), 'A fresh title') };
});
vi.mock('@neutralinojs/lib', () => {
  const fail = new Proxy({}, { get: () => async () => { throw new Error('no native host in tests'); } });
  return { filesystem: fail, os: fail, app: fail, events: fail, init: () => {}, window: fail, computer: fail, clipboard: fail };
});

import { cleanTags, parseTagInput } from '../src/runtime/chats.ts';
import type { DockerAgentApi } from '../src/client/api.ts';
import type { SessionsResponse } from '../src/sdk/index.ts';
import { useAgents } from '../src/stores/agents.ts';
import { useConversations, type ConversationEntry } from '../src/stores/conversations.ts';
import { useRuntime } from '../src/stores/runtime.ts';
import { DEFAULT_SETTINGS, useSettings } from '../src/stores/settings.ts';
import { useWorkspace, type WorkspaceActions } from '../src/stores/workspace.ts';
import { chatMatches, parseTreeQuery, ProjectTree, type ChatItem } from '../src/ui/chat/ProjectTree.tsx';
import { Composer } from '../src/ui/chat/Composer.tsx';
import { ConversationView } from '../src/ui/chat/ConversationView.tsx';
import { TimelineRow } from '../src/ui/chat/TimelineItems.tsx';
import { ConfirmHost } from '../src/ui/kit/confirm.tsx';
import { TooltipProvider } from '../src/ui/kit/menu.tsx';
import type { ReactNode } from 'react';

const T = ({ children }: { children: ReactNode }) => <TooltipProvider>{children}</TooltipProvider>;

const F = '/f';
const initial = useConversations.getState();
const entry = (p: Partial<ConversationEntry> = {}): ConversationEntry => ({
  sessionId: 's1', folder: F, history: [], historyLoaded: true, historyError: null, session: null, turn: null,
  pastStates: [], version: 0, lastError: null, pending: [], resetModel: null, ...p,
});
const running = (id = 's1') => ({ active: true, state: { status: 'running', items: [], approvals: new Map(), usageSummary: () => ({ root: null, children: [], costKnown: true }) }, dispose() {} }) as unknown as ConversationEntry['turn'] & { sessionId?: string };
const userMsg = (text: string, id = 'u1') => ({ kind: 'user', id, sessionId: 's1', text, parts: undefined, userOrdinal: 0, messageId: null, time: null }) as never;

function fakeApi() {
  const calls: { addMessage: unknown[]; batchDelete: string[][]; getSession: number } = { addMessage: [], batchDelete: [], getSession: 0 };
  const api = {
    async addMessage(id: string, m: unknown) {
      calls.addMessage.push([id, m]);
      return {};
    },
    async batchDelete(ids: string[]) {
      calls.batchDelete.push(ids);
      const failed = ids.filter((i) => i === 'refused');
      return { deleted_count: ids.length - failed.length, failed_count: failed.length, failed_ids: failed };
    },
    async getSession(id: string) {
      calls.getSession++;
      return { id, messages: [] };
    },
    async listSessions() {
      return [];
    },
    async getStatus() {
      return { streaming: false };
    },
  };
  return { api: api as unknown as DockerAgentApi, calls };
}

function setup(api: DockerAgentApi | null, open: Record<string, ConversationEntry> = { s1: entry() }) {
  chatsOnDisk.value = { s1: { agent: 'a', model: 'endpoint/m2' } };
  useRuntime.setState({ folder: F, projects: { [F]: { state: 'running', api, agents: [{ name: 'a', description: '', source: 'built-in', path: '/agents/a.yaml' }], projectDir: '/p', stopped: null } } });
  useConversations.setState({ ...initial, open, selected: { folder: F, sessionId: 's1' }, folders: { [F]: { sessions: [], sessionsError: null, chats: { s1: { agent: 'a', model: 'endpoint/m2' } }, changes: null } } as never });
}
beforeEach(() => {
  titleCalls.length = 0;
  useConversations.setState({ ...initial });
});
afterEach(() => {
  cleanup();
  useRuntime.setState({ folder: null, projects: {} });
});

describe('tags and the sidebar search', () => {
  test('cleanTags and parseTagInput: trimmed, no #, no spaces or commas, unique, at most 40 characters', () => {
    expect(cleanTags(['  #Rust ', 'rust', 'two words', 'a,b', '', 5, 'x'.repeat(50)])).toEqual(['Rust', 'two-words', 'a-b', 'x'.repeat(40)]);
    expect(parseTagInput('#bug, ui  later,#bug')).toEqual(['bug', 'ui', 'later']);
    expect(cleanTags(Array.from({ length: 30 }, (_, i) => `t${i}`))).toHaveLength(20);
  });
  test('#words filter by tag, other words by title, the star by favourite', () => {
    const q = parseTreeQuery('  fix #Bug  #ui ');
    expect(q).toEqual({ text: 'fix', tags: ['bug', 'ui'] });
    const c: ChatItem = { id: '1', title: 'Fix the parser', date: null, agent: 'a', favourite: false, tags: ['bug', 'UI'] };
    expect(chatMatches(c, q, false, false)).toBe(true);
    expect(chatMatches(c, q, true, false)).toBe(false);
    expect(chatMatches({ ...c, tags: ['bug'] }, q, false, false)).toBe(false);
    expect(chatMatches({ ...c, title: 'Other' }, q, false, false)).toBe(false);
    expect(chatMatches({ ...c, title: 'Other' }, q, false, true)).toBe(true); // message text matched
    expect(chatMatches(c, parseTreeQuery('#'), false, false)).toBe(false); // a lone # is a word
    expect(chatMatches({ ...c, favourite: true }, parseTreeQuery(''), true, false)).toBe(true);
  });
});

describe('store actions', () => {
  test('appendMessage stores a user message and reloads the history; refused while a turn runs', async () => {
    const { api, calls } = fakeApi();
    setup(api);
    expect(await useConversations.getState().appendMessage('s1', '  note  ')).toBe(true);
    expect(calls.addMessage).toEqual([['s1', { agent_name: '', message: { role: 'user', content: 'note' } }]]);
    expect(calls.getSession).toBeGreaterThan(0);
    expect(await useConversations.getState().appendMessage('s1', '   ')).toBe(false);
    useConversations.setState({ open: { s1: entry({ turn: running() }) } });
    expect(await useConversations.getState().appendMessage('s1', 'x')).toBe(false);
    expect(calls.addMessage).toHaveLength(1);
    expect(useConversations.getState().open.s1!.lastError).toMatch(/turn is running/);
  });
  test('removeMany deletes idle chats at once, skips chats with a running turn and reports refused ones', async () => {
    const { api, calls } = fakeApi();
    setup(api, { s1: entry(), s2: entry({ sessionId: 's2', turn: running('s2') }) });
    chatsOnDisk.value = { s1: { agent: 'a', model: null }, s2: { agent: 'a', model: null }, s3: { agent: 'a', model: null }, refused: { agent: 'a', model: null } };
    const r = await useConversations.getState().removeMany(F, ['s1', 's2', 's3', 'refused']);
    expect(calls.batchDelete).toEqual([['s1', 's3', 'refused']]);
    expect(r).toEqual({ deleted: 2, skipped: ['s2'], failed: ['refused'] });
    expect(Object.keys(chatsOnDisk.value).sort()).toEqual(['refused', 's2']);
    expect(useConversations.getState().open.s1).toBeUndefined();
    expect(useConversations.getState().open.s2).toBeDefined();
    expect(useConversations.getState().selected).toBeNull();
  });
  test('clear makes a new chat with the same agent, model and permission mode', async () => {
    const { api } = fakeApi();
    setup(api, { s1: entry({ session: { safety_policy: 'auto' } as never }) });
    const createSession = vi.fn(async () => 'new');
    const setPolicy = vi.fn(async () => {});
    useConversations.setState({ createSession, setPolicy });
    expect(await useConversations.getState().clear('s1')).toBe('new');
    expect(createSession).toHaveBeenCalledWith(F, 'a', 'endpoint/m2');
    expect(setPolicy).toHaveBeenCalledWith('new', 'auto');
  });
  test('editAndRun branches with the edited text to send; empty text does nothing', async () => {
    setup(fakeApi().api);
    const branch = vi.fn(async () => {});
    useConversations.setState({ branch });
    const item = { id: 'u1', text: 'old', userOrdinal: 1 };
    await useConversations.getState().editAndRun('s1', item, '  new text ');
    await useConversations.getState().editAndRun('s1', item, '   ');
    expect(branch).toHaveBeenCalledTimes(1);
    expect(branch).toHaveBeenCalledWith('s1', item, 'new text');
  });
  test('regenerateTitle gives the latest user messages, the agent file and the chat model to the helper, then renames', async () => {
    setup(fakeApi().api, { s1: entry({ history: [], pastStates: [] }) });
    useAgents.setState({ app: { home: '/h', bridge: '/h/docker-agent-desktop-bridge', runtime: '/h/rt/docker-agent' } } as never);
    useSettings.setState({ settings: { ...DEFAULT_SETTINGS } });
    const rename = vi.fn(async () => {});
    useConversations.setState({ rename });
    // History: four user messages; only the last three go to the title model.
    useConversations.setState({
      open: { s1: entry({ history: ['one', 'two', 'three', 'four'].map((t, i) => ({ kind: 'user', id: `u${i}`, sessionId: 's1', text: t, userOrdinal: i })) as never }) },
    });
    await useConversations.getState().regenerateTitle('s1');
    expect(titleCalls).toHaveLength(1);
    const req = titleCalls[0]!;
    expect(req.text).toBe('two\nthree\nfour');
    expect(req.model).toBe('endpoint/m2');
    expect(req.runtime).toBe('/h/rt/docker-agent');
    expect(String(req.file)).toMatch(/a\.yaml$/);
    expect(req.envFile).toBe(''); // no .env in this home
    expect(rename).toHaveBeenCalledWith('s1', 'A fresh title');
    // Not while a turn runs.
    useConversations.setState({ open: { s1: entry({ turn: running() }) } });
    await useConversations.getState().regenerateTitle('s1');
    expect(titleCalls).toHaveLength(1);
  });
  test('favourite and tags are written to chats.json', async () => {
    setup(fakeApi().api);
    await useConversations.getState().setFavourite('s1', true);
    await useConversations.getState().setTags('s1', ['#a', 'a', 'b c']);
    expect(chatsOnDisk.value.s1).toMatchObject({ favourite: true, tags: ['a', 'b-c'] });
    expect(useConversations.getState().folders[F]!.chats.s1).toMatchObject({ favourite: true, tags: ['a', 'b-c'] });
  });
});

describe('buttons', () => {
  test('a user message: Edit opens the text, Enter runs it through editAndRun, Escape cancels', () => {
    setup(null);
    const editAndRun = vi.fn(async () => {});
    useConversations.setState({ editAndRun });
    render(<T><TimelineRow item={userMsg('first try')} sessionId="s1" groups={new Map()} /></T>);
    fireEvent.click(screen.getByLabelText('Edit and run again'));
    const box = screen.getByLabelText('Edited message') as HTMLTextAreaElement;
    expect(box.value).toBe('first try');
    fireEvent.keyDown(box, { key: 'Escape' });
    expect(screen.queryByLabelText('Edited message')).toBeNull();
    fireEvent.click(screen.getByLabelText('Edit and run again'));
    fireEvent.change(screen.getByLabelText('Edited message'), { target: { value: 'second try' } });
    fireEvent.keyDown(screen.getByLabelText('Edited message'), { key: 'Enter' });
    expect(editAndRun).toHaveBeenCalledWith('s1', expect.objectContaining({ id: 'u1' }), 'second try');
  });
  test('Edit is disabled while a turn runs', () => {
    setup(null, { s1: entry({ turn: running() }) });
    render(<T><TimelineRow item={userMsg('x')} sessionId="s1" groups={new Map()} /></T>);
    expect((screen.getByLabelText('Edit and run again') as HTMLButtonElement).disabled).toBe(true);
  });
  test('composer: "Add without running" only for plain text; it calls appendMessage and clears the box', async () => {
    setup(null);
    const appendMessage = vi.fn(async () => true);
    const send = vi.fn(async () => {});
    useConversations.setState({ appendMessage, send });
    render(<Composer entry={entry()} />);
    expect(screen.queryByLabelText('Add without running')).toBeNull();
    const box = screen.getByLabelText('Message') as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: '/cmd' } });
    expect(screen.queryByLabelText('Add without running')).toBeNull();
    fireEvent.change(box, { target: { value: 'context for later' } });
    await act(async () => fireEvent.click(screen.getByLabelText('Add without running')));
    expect(appendMessage).toHaveBeenCalledWith('s1', 'context for later');
    expect(send).not.toHaveBeenCalled();
    expect(box.value).toBe('');
  });
  test('composer: the text comes back when adding failed', async () => {
    setup(null);
    useConversations.setState({ appendMessage: vi.fn(async () => false) });
    render(<Composer entry={entry()} />);
    const box = screen.getByLabelText('Message') as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: 'keep me' } });
    await act(async () => fireEvent.click(screen.getByLabelText('Add without running')));
    await waitFor(() => expect(box.value).toBe('keep me'));
  });
  test('header: Regenerate title and Clear call the store; Regenerate is disabled while a turn runs', () => {
    setup(null, { s1: entry({ history: [{ kind: 'user', id: 'u', sessionId: 's1', text: 'hi', userOrdinal: 0 }] as never }) });
    const regenerateTitle = vi.fn(async () => {});
    const clear = vi.fn(async () => 'n');
    useConversations.setState({ regenerateTitle, clear });
    const { unmount } = render(<T><ConversationView sessionId="s1" /></T>);
    fireEvent.click(screen.getByLabelText('Regenerate title'));
    fireEvent.click(screen.getByLabelText('Clear'));
    expect(regenerateTitle).toHaveBeenCalledWith('s1');
    expect(clear).toHaveBeenCalledWith('s1');
    unmount();
    useConversations.setState({ open: { s1: entry({ history: [{ kind: 'user', id: 'u', sessionId: 's1', text: 'hi', userOrdinal: 0 }] as never, turn: running() }) } });
    render(<T><ConversationView sessionId="s1" /></T>);
    expect((screen.getByLabelText('Regenerate title') as HTMLButtonElement).disabled).toBe(true);
  });
});

describe('sidebar: favourites, tags, several chats', () => {
  const sessions = [
    { id: 'a', title: 'Parser work', created_at: '2026-12-01T10:00:00Z', num_messages: 2 },
    { id: 'b', title: 'Release notes', created_at: '2026-12-02T10:00:00Z', num_messages: 2 },
    { id: 'c', title: 'Busy chat', created_at: '2026-12-03T10:00:00Z', num_messages: 2 },
  ] as unknown as SessionsResponse[];
  let spy: Record<string, ReturnType<typeof vi.fn>>;
  beforeEach(() => {
    useWorkspace.setState({ actions: { openChat: vi.fn(async () => {}), ensureStarted: vi.fn(async () => {}) } as unknown as WorkspaceActions });
    useSettings.setState({ settings: { ...DEFAULT_SETTINGS, workspace: { folders: [F], collapsed: [] } } });
    setup(null);
    spy = {
      setFavourite: vi.fn(async () => {}),
      setTags: vi.fn(async () => {}),
      removeMany: vi.fn(async () => ({ deleted: 1, skipped: ['c'], failed: [] })),
    };
    useConversations.setState({
      ...spy,
      folders: { [F]: { sessions, sessionsError: null, changes: null, chats: { a: { agent: 'x', model: null, favourite: true, tags: ['bug'] }, b: { agent: 'x', model: null }, c: { agent: 'x', model: null } } } } as never,
    });
  });

  test('a favourite is marked; the star toggles it; the star filter shows only favourites', () => {
    render(<ProjectTree />);
    expect(screen.getAllByLabelText('favourite')).toHaveLength(1);
    fireEvent.click(screen.getByLabelText('Add Release notes to favourites'));
    expect(spy.setFavourite).toHaveBeenCalledWith('b', true);
    fireEvent.click(screen.getByLabelText('Remove Parser work from favourites'));
    expect(spy.setFavourite).toHaveBeenCalledWith('a', false);
    fireEvent.click(screen.getByLabelText('Only favourites'));
    expect(screen.queryByText('Release notes')).toBeNull();
    expect(screen.getByText('Parser work')).toBeTruthy();
  });
  test('tags: shown, edited, and searched with #tag', () => {
    render(<ProjectTree />);
    expect(screen.getByLabelText('tags bug')).toBeTruthy();
    fireEvent.click(screen.getByLabelText('Tags of Release notes'));
    fireEvent.change(screen.getByLabelText('Chat tags'), { target: { value: 'docs, #later' } });
    fireEvent.submit(screen.getByLabelText('Chat tags').closest('form')!);
    expect(spy.setTags).toHaveBeenCalledWith('b', ['docs', 'later']);
    fireEvent.change(screen.getByLabelText('Search chats'), { target: { value: '#BUG' } });
    expect(screen.queryByText('Release notes')).toBeNull();
    expect(screen.getByText('Parser work')).toBeTruthy();
    expect(screen.getByRole('status').textContent).toBe('1 of 3 chats');
  });
  test('select several chats, one confirmation, and the skipped chats are named', async () => {
    render(<><ProjectTree /><ConfirmHost /></>);
    fireEvent.click(screen.getByLabelText('Select chats'));
    fireEvent.click(screen.getByLabelText('Select Parser work'));
    fireEvent.click(screen.getByLabelText('Select Busy chat'));
    fireEvent.click(screen.getByRole('button', { name: /Delete 2 chats/ }));
    await screen.findByText('Delete 2 chats?');
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Delete' })));
    await waitFor(() => expect(spy.removeMany).toHaveBeenCalledWith(F, ['a', 'c']));
    const { useToasts } = await import('../src/stores/toasts.ts');
    await waitFor(() => expect(useToasts.getState().toasts.at(-1)).toMatchObject({ level: 'warning', title: 'Deleted 1 chat' }));
    expect(useToasts.getState().toasts.at(-1)!.body).toContain('Busy chat');
    expect(screen.queryByLabelText('Select Parser work')).toBeNull(); // selection mode ends
  });
});
