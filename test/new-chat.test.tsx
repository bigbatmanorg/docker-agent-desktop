// @vitest-environment jsdom
// 1.1 M1 and M2: the main panel's pages and the New chat page — preselection rules, the store's
// startChat, the page's folder, send and failure paths, and the sidebar's page buttons.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

vi.mock('@neutralinojs/lib', () => {
  const fail = new Proxy({}, { get: () => async () => { throw new Error('no native host in tests'); } });
  return { filesystem: fail, os: fail, app: fail, events: fail, init: () => {}, window: fail, computer: fail, clipboard: fail };
});
vi.mock('../src/runtime/chats.ts', async (orig) => {
  const real = await orig<typeof import('../src/runtime/chats.ts')>();
  return { ...real, loadChats: async () => ({}), updateChat: async () => ({}), updateChats: async () => ({}) };
});
// ChatScreen's heavy children are stand-ins here; each page has its own tests.
vi.mock('../src/ui/chat/ConversationView.tsx', () => ({ ConversationView: ({ sessionId }: { sessionId: string }) => <div>chat {sessionId}</div> }));
vi.mock('../src/ui/agents/AgentsScreen.tsx', () => ({ AgentsScreen: () => <div>agents page</div> }));
vi.mock('../src/ui/RunsScreen.tsx', () => ({ RunsScreen: () => <div>runs page</div> }));
vi.mock('../src/ui/AboutPage.tsx', () => ({ AboutPage: () => <div>about page</div> }));
vi.mock('../src/ui/SettingsPage.tsx', () => ({ SettingsPage: () => <div>settings page</div> }));

import { preselectAgent, preselectFolder } from '../src/runtime/new-chat.ts';
import { togglePage, useAgents } from '../src/stores/agents.ts';
import { useConversations } from '../src/stores/conversations.ts';
import { useRuntime } from '../src/stores/runtime.ts';
import { DEFAULT_SETTINGS, useSettings } from '../src/stores/settings.ts';
import { useWorkspace, type WorkspaceActions } from '../src/stores/workspace.ts';
import { ChatScreen, type ChatScreenProps } from '../src/ui/chat/ChatScreen.tsx';
import { NewChatPage } from '../src/ui/chat/NewChatPage.tsx';

const F = '/w/f';
const G = '/w/g';
const agents = (names: string[]) => names.map((name) => ({ name, description: `agent ${name}`, source: 'built-in' as const, path: `/agents/${name}.yaml` }));
const initialConversations = useConversations.getState();
const initialAgents = useAgents.getState();
let acts: Record<string, ReturnType<typeof vi.fn>>;

beforeEach(() => {
  acts = { ensureStarted: vi.fn(async () => {}), addFolder: vi.fn(async (p: string | null) => p), reloadAgents: vi.fn(async () => {}), showAgents: vi.fn(async () => {}) };
  useWorkspace.setState({ actions: acts as unknown as WorkspaceActions });
  useSettings.setState({ settings: { ...DEFAULT_SETTINGS, workspace: { folders: [F, G], collapsed: [] } }, update: vi.fn(async () => useSettings.getState().settings) });
  useRuntime.setState({
    folder: F,
    projects: {
      [F]: { state: 'running', api: null, agents: agents(['assistant', 'team']), projectDir: '/p/f', stopped: null },
      [G]: { state: 'running', api: null, agents: agents(['assistant', 'other']), projectDir: '/p/g', stopped: null },
    },
  });
  useConversations.setState({ ...initialConversations, folders: {}, open: {}, selected: null });
  useAgents.setState({ ...initialAgents, view: 'chat', newChatFolder: null, folderDefaults: {} });
});
afterEach(cleanup);

describe('preselection', () => {
  const none = { folder: null, agent: null };
  test('folder: requested, else the last one used, else the focused one, else the first; only folders of the window', () => {
    expect(preselectFolder([F, G], G, { folder: F, agent: null }, F)).toBe(G);
    expect(preselectFolder([F, G], null, { folder: G, agent: null }, F)).toBe(G);
    expect(preselectFolder([F, G], null, { folder: '/gone', agent: null }, G)).toBe(G);
    expect(preselectFolder([F, G], '/gone', none, null)).toBe(F);
    expect(preselectFolder([], null, { folder: F, agent: null }, F)).toBeNull();
  });
  test('agent: the last one used if the folder has it, else the folder default, else the global default', () => {
    expect(preselectAgent(['assistant', 'team'], { folder: G, agent: 'team' }, null, 'assistant')).toBe('team');
    expect(preselectAgent(['assistant', 'other'], { folder: F, agent: 'team' }, 'other', 'assistant')).toBe('other');
    expect(preselectAgent(['assistant', 'other'], { folder: F, agent: 'team' }, null, 'assistant')).toBe('assistant');
    expect(preselectAgent(['x', 'y'], none, null, 'assistant')).toBe('x');
    expect(preselectAgent([], { folder: F, agent: 'team' }, null, 'assistant')).toBeNull();
  });
  test('togglePage: a page button opens its page; pressed again it goes back to the chat or New chat', () => {
    expect(togglePage('chat', 'runs', true)).toBe('runs');
    expect(togglePage('runs', 'runs', true)).toBe('chat');
    expect(togglePage('runs', 'runs', false)).toBe('new-chat');
    expect(togglePage('settings', 'about', true)).toBe('about');
  });
});

describe('startChat', () => {
  test('creates exactly one chat, records the folder and agent, then sends the first message on it', async () => {
    const createSession = vi.fn(async () => 'c1');
    const send = vi.fn(async () => {});
    useConversations.setState({ createSession, send });
    const r = await useConversations.getState().startChat(F, 'team', 'endpoint/m', 'hello', []);
    expect(r).toEqual({ id: 'c1' });
    expect(createSession).toHaveBeenCalledTimes(1);
    expect(createSession).toHaveBeenCalledWith(F, 'team', 'endpoint/m');
    expect(useSettings.getState().update).toHaveBeenCalledWith({ newChat: { folder: F, agent: 'team' } });
    expect(send).toHaveBeenCalledWith('c1', 'hello', { mode: 'run', parts: [] });
  });
  test('a failed create returns the reason, sends nothing and leaves no error in the sidebar', async () => {
    const createSession = vi.fn(async () => {
      useConversations.setState({ createError: 'runtime refused' });
      return null;
    });
    const send = vi.fn(async () => {});
    useConversations.setState({ createSession, send });
    expect(await useConversations.getState().startChat(F, 'team', undefined, 'hello', [])).toEqual({ error: 'runtime refused' });
    expect(send).not.toHaveBeenCalled();
    expect(useSettings.getState().update).not.toHaveBeenCalled();
    expect(useConversations.getState().createError).toBeNull();
  });
});

describe('New chat page', () => {
  test('preselects the last folder and agent; Send opens the new chat', async () => {
    useSettings.setState({ settings: { ...useSettings.getState().settings, newChat: { folder: G, agent: 'other' } } });
    const startChat = vi.fn(async () => {
      useConversations.setState({ selected: { folder: G, sessionId: 'c9' } });
      return { id: 'c9' };
    });
    useConversations.setState({ startChat });
    useAgents.setState({ view: 'new-chat' });
    render(<NewChatPage />);
    expect(screen.getByRole('button', { name: 'g' }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole('button', { name: /^other/ }).getAttribute('aria-pressed')).toBe('true');
    expect(acts.ensureStarted).toHaveBeenCalledWith(G);
    fireEvent.change(screen.getByLabelText('First message'), { target: { value: '  first message ' } });
    fireEvent.keyDown(screen.getByLabelText('First message'), { key: 'Enter' });
    await waitFor(() => expect(startChat).toHaveBeenCalledWith(G, 'other', undefined, 'first message', []));
    expect(startChat).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(useAgents.getState().view).toBe('chat'));
    expect(useRuntime.getState().folder).toBe(G);
  });
  test('a folder without the last agent falls back to its default; switching folders resets the agent', () => {
    useSettings.setState({ settings: { ...useSettings.getState().settings, newChat: { folder: G, agent: 'other' } } });
    useAgents.setState({ newChatFolder: F, folderDefaults: { [F]: 'team' } });
    render(<NewChatPage />);
    expect(screen.getByRole('button', { name: 'f' }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole('button', { name: /^team/ }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: 'g' }));
    expect(screen.getByRole('button', { name: /^other/ }).getAttribute('aria-pressed')).toBe('true');
  });
  test('"New chat here" is a one-shot request: the same folder can be asked for again after choosing another (review finding)', () => {
    useAgents.setState({ newChatFolder: F });
    render(<NewChatPage />);
    expect(screen.getByRole('button', { name: 'f' }).getAttribute('aria-pressed')).toBe('true');
    expect(useAgents.getState().newChatFolder).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'g' }));
    expect(screen.getByRole('button', { name: 'g' }).getAttribute('aria-pressed')).toBe('true');
    act(() => useAgents.getState().showNewChat(F));
    expect(screen.getByRole('button', { name: 'f' }).getAttribute('aria-pressed')).toBe('true');
  });
  test('a failed create keeps the typed text and shows the error on the page', async () => {
    useConversations.setState({ startChat: vi.fn(async () => ({ error: 'no model configured' })) });
    render(<NewChatPage />);
    fireEvent.change(screen.getByLabelText('First message'), { target: { value: 'keep me' } });
    fireEvent.click(screen.getByLabelText('Send'));
    expect((await screen.findByRole('alert')).textContent).toContain('no model configured');
    expect((screen.getByLabelText('First message') as HTMLTextAreaElement).value).toBe('keep me');
    expect(useAgents.getState().view).toBe('chat'); // unchanged: the page was rendered directly
  });
  test('a recent folder is added from the page and chosen; "Choose a folder…" opens the dialog', async () => {
    useSettings.setState({ settings: { ...useSettings.getState().settings, recentFolders: ['/w/old', F] } });
    render(<NewChatPage />);
    const recent = screen.getByRole('group', { name: 'Recent folders' });
    expect(within(recent).queryByText('f')).toBeNull(); // folders of the window are not repeated
    // The window gets the folder (main.tsx adds it to the workspace).
    acts.addFolder!.mockImplementation(async (p: string | null) => {
      useSettings.setState({ settings: { ...useSettings.getState().settings, workspace: { folders: [F, G, '/w/old'], collapsed: [] } } });
      return p;
    });
    fireEvent.click(within(recent).getByLabelText('Add recent folder old'));
    await waitFor(() => expect(screen.getByRole('button', { name: 'old' }).getAttribute('aria-pressed')).toBe('true'));
    expect(acts.addFolder).toHaveBeenCalledWith('/w/old');
    fireEvent.click(screen.getByText('Choose a folder…'));
    expect(acts.addFolder).toHaveBeenLastCalledWith(null);
  });
  test('while the runtime starts, its state is shown and Send is disabled; a failed runtime offers Restart', () => {
    useRuntime.getState().setProject(F, { state: 'starting', agents: [] });
    const { unmount } = render(<NewChatPage />);
    expect(screen.getByRole('status').textContent).toContain('Starting the runtime');
    fireEvent.change(screen.getByLabelText('First message'), { target: { value: 'x' } });
    expect((screen.getByLabelText('Send') as HTMLButtonElement).disabled).toBe(true);
    unmount();
    useRuntime.getState().setProject(F, { state: 'failed', stopped: 'exit 1' });
    render(<NewChatPage />);
    expect(screen.getByRole('status').textContent).toContain('did not start');
    fireEvent.click(screen.getByText('Restart'));
    expect(acts.reloadAgents).toHaveBeenCalledWith(F);
  });
});

describe('ChatScreen pages (M1)', () => {
  const props = { onSaveProviders: vi.fn(), onSaveAppearance: vi.fn(), onSaveSearchUrl: vi.fn(), cliConfig: { info: vi.fn(), onSave: vi.fn() }, onOpenSettings: vi.fn(() => useAgents.getState().setView('settings')) } as unknown as ChatScreenProps;
  test('the left panel: New chat, search, folders and the bottom page buttons; no Add folder, no "+"', () => {
    render(<ChatScreen {...props} />);
    expect(screen.getByRole('button', { name: /New chat/ })).toBeTruthy();
    expect(screen.getByLabelText('Search chats')).toBeTruthy();
    expect(screen.queryByText(/Add folder/)).toBeNull();
    expect(screen.queryByLabelText(/^New chat in/)).toBeNull();
    const bar = screen.getByRole('toolbar', { name: 'Pages' });
    expect(within(bar).getAllByRole('button').map((b) => b.getAttribute('aria-label'))).toEqual(['Agents', 'Settings', 'Runs', 'About Docker Agent']);
    // No chat open: the main panel is the New chat page.
    expect(screen.getByLabelText('First message')).toBeTruthy();
  });
  test('page buttons switch pages and show the active one; pressed again they go back to the open chat', () => {
    useConversations.setState({ selected: { folder: F, sessionId: 's1' } });
    render(<ChatScreen {...props} />);
    expect(screen.getByText('chat s1')).toBeTruthy();
    const bar = screen.getByRole('toolbar', { name: 'Pages' });
    fireEvent.click(within(bar).getByLabelText('Runs'));
    expect(screen.getByText('runs page')).toBeTruthy();
    expect(within(bar).getByLabelText('Runs').getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(within(bar).getByLabelText('About Docker Agent'));
    expect(screen.getByText('about page')).toBeTruthy();
    expect(within(bar).getByLabelText('Runs').getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(within(bar).getByLabelText('Settings'));
    expect(screen.getByText('settings page')).toBeTruthy();
    fireEvent.click(within(bar).getByLabelText('Agents'));
    expect(acts.showAgents).toHaveBeenCalledWith(F);
    act(() => useAgents.getState().setView('agents'));
    fireEvent.click(within(bar).getByLabelText('Agents'));
    // The open chat was kept through the pages.
    expect(screen.getByText('chat s1')).toBeTruthy();
    expect(useConversations.getState().selected).toEqual({ folder: F, sessionId: 's1' });
    fireEvent.click(screen.getByRole('button', { name: /New chat/ }));
    expect(screen.getByLabelText('First message')).toBeTruthy();
    expect(screen.getByRole('button', { name: /New chat/ }).getAttribute('aria-pressed')).toBe('true');
  });
  test('GUI check findings: the open chat is marked only while it is shown; New chat is marked when no chat is open', () => {
    useSettings.setState({ settings: { ...useSettings.getState().settings, workspace: { folders: [F], collapsed: [] } } });
    useConversations.setState({ folders: { [F]: { sessions: [], sessionsError: null, changes: null, chats: { s1: { agent: 'team', model: null, title: 'Open chat', updated: '2026-12-01T10:00:00Z' } } } } as never });
    const { unmount } = render(<ChatScreen {...props} />);
    // No chat open: the New chat page shows and its button is marked.
    expect(screen.getByRole('button', { name: /New chat/ }).getAttribute('aria-pressed')).toBe('true');
    unmount();
    useConversations.setState({ selected: { folder: F, sessionId: 's1' } });
    render(<ChatScreen {...props} />);
    const row = () => screen.getByText('Open chat').closest('button')!;
    expect(row().getAttribute('aria-current')).toBe('page');
    expect(screen.getByRole('button', { name: /New chat/ }).getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(within(screen.getByRole('toolbar', { name: 'Pages' })).getByLabelText('About Docker Agent'));
    expect(row().getAttribute('aria-current')).toBeNull();
  });
});
