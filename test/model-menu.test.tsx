// @vitest-environment jsdom
// Roadmap 0.5 milestone 1: the model menu lists the endpoint's models in a chat that has not run,
// and the next run request carries the chosen model.
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

vi.mock('../src/runtime/chats.ts', async (orig) => {
  const real = await orig<typeof import('../src/runtime/chats.ts')>();
  const chats: Record<string, { agent: string; model: string | null }> = {};
  return {
    ...real,
    loadChats: async () => ({ ...chats }),
    updateChat: async (_dir: string, id: string, p: Record<string, unknown> | null) => {
      chats[id] = { ...(chats[id] ?? { agent: 'a', model: null }), ...p } as never;
      return { ...chats };
    },
  };
});
vi.mock('@neutralinojs/lib', () => {
  const fail = new Proxy({}, { get: () => async () => { throw new Error('no native host in tests'); } });
  return { filesystem: fail, os: fail, app: fail, events: fail, init: () => {}, window: fail, computer: fail, clipboard: fail };
});
import type { DockerAgentApi, RunHandle } from '../src/client/api.ts';
import { useEndpointModels } from '../src/runtime/endpoint-models.ts';
import { useAgents } from '../src/stores/agents.ts';
import { useConversations, type ConversationEntry } from '../src/stores/conversations.ts';
import { useRuntime } from '../src/stores/runtime.ts';
import { DEFAULT_SETTINGS, useSettings } from '../src/stores/settings.ts';
import { ModelMenu } from '../src/ui/chat/ChatMenus.tsx';
import { NewChatPage } from '../src/ui/chat/NewChatPage.tsx';
import { useWorkspace, type WorkspaceActions } from '../src/stores/workspace.ts';

const F = '/f';
const runs: { model?: string }[] = [];
const api = {
  async getSessionModels() { throw new Error('404 session not found'); },
  async createSession() { return { id: 'new1' }; },
  async listSessions() { return []; },
  async getSession(id: string) { return { id, messages: [] }; },
  async getStatus() { return { streaming: false }; },
  async run(sid: string, o: { model?: string }): Promise<RunHandle> {
    runs.push(o.model ? { model: o.model } : {});
    const done = Promise.resolve({ end: { kind: 'eof' }, truncatedEvent: false, oversizeEvents: 0 }) as RunHandle['done'];
    return { sessionId: sid, events: (async function* () {})(), async cancel() {}, done };
  },
} as unknown as DockerAgentApi;

const initial = useConversations.getState();
const entry = (id = 's1'): ConversationEntry => ({
  sessionId: id, folder: F, history: [], historyLoaded: true, historyError: null, session: null, turn: null,
  pastStates: [], version: 0, lastError: null, pending: [], resetModel: null,
});
const runner = vi.fn(async (_req: { baseUrl: string }) => ['brain', 'evilbrain']);

beforeEach(() => {
  runs.length = 0;
  runner.mockClear();
  useEndpointModels.setState({ lists: {}, runner });
  useAgents.setState({ app: { home: '/home', bridge: '/b', runtime: '/r' } });
  useSettings.setState({ settings: { ...DEFAULT_SETTINGS, providers: [{ id: 'endpoint', kind: 'custom', label: 'Local', baseUrl: 'http://h/v1', keyVar: 'DOCKER_AGENT_DESKTOP_ENDPOINT_KEY' }], defaultModel: 'endpoint/brain' } });
  useRuntime.setState({ folder: F, projects: { [F]: { state: 'running', api, agents: [{ name: 'a', description: 'agent a', source: 'built-in', path: '/agents/a.yaml' }], projectDir: '/p', stopped: null } } });
  useConversations.setState({ ...initial, open: { s1: entry() }, selected: { folder: F, sessionId: 's1' }, folders: { [F]: { sessions: [], sessionsError: null, chats: { s1: { agent: 'a', model: null } }, changes: null } } });
});
afterEach(cleanup);

describe('model menu with a custom endpoint', () => {
  test('lists the endpoint models before the first run; the chosen one is sent with the next run', async () => {
    render(<ModelMenu entry={entry()} />);
    fireEvent.click(screen.getByLabelText('Model'));
    await screen.findByText('endpoint/evilbrain');
    expect(runner).toHaveBeenCalledWith({ baseUrl: 'http://h/v1', keyVar: 'DOCKER_AGENT_DESKTOP_ENDPOINT_KEY', envFile: expect.stringMatching(/home[\\/]\.env$/) });
    expect(screen.getAllByText('Default (brain)').length).toBe(2);
    // The catalog note is not shown for an endpoint, which lists its own models.
    expect(screen.queryByText(/lists models after the first message/)).toBeNull();
    fireEvent.click(screen.getByText('endpoint/evilbrain'));
    await waitFor(() => expect(useConversations.getState().folders[F]?.chats.s1?.model).toBe('endpoint/evilbrain'));
    await useConversations.getState().send('s1', 'hello');
    await waitFor(() => expect(runs).toEqual([{ model: 'endpoint/evilbrain' }]));
  });
  test('search filters the list; the current model is marked; refresh lists again', async () => {
    useConversations.setState({ folders: { [F]: { sessions: [], sessionsError: null, chats: { s1: { agent: 'a', model: 'endpoint/brain' } }, changes: null } } as never });
    render(<ModelMenu entry={entry()} />);
    fireEvent.click(screen.getByLabelText('Model'));
    await screen.findByText('endpoint/evilbrain');
    expect(screen.getByText('endpoint/brain').closest('button')?.getAttribute('aria-current')).toBe('true');
    fireEvent.change(screen.getByLabelText('Search or type a model'), { target: { value: 'evil' } });
    expect(screen.queryByText('endpoint/brain')).toBeNull();
    expect(screen.getByText('endpoint/evilbrain')).toBeTruthy();
    fireEvent.click(screen.getByLabelText('Refresh models'));
    await waitFor(() => expect(runner).toHaveBeenCalledTimes(2));
  });
  test('a failed listing shows the error and typing a model keeps working', async () => {
    runner.mockRejectedValueOnce(new Error('could not reach http://h/v1/models: connection refused'));
    render(<ModelMenu entry={entry()} />);
    fireEvent.click(screen.getByLabelText('Model'));
    await screen.findByText(/Couldn't list models: could not reach/);
    fireEvent.change(screen.getByLabelText('Search or type a model'), { target: { value: 'other' } });
    fireEvent.click(screen.getByText('Use endpoint/other'));
    await waitFor(() => expect(useConversations.getState().folders[F]?.chats.s1?.model).toBe('endpoint/other'));
  });
  test('docker-agent models of the chat follow the endpoint models, without duplicates', async () => {
    const withModels = { ...api, getSessionModels: async () => ({ models: [{ name: 'endpoint/brain', ref: 'endpoint/brain' }, { name: 'endpoint/typed', ref: 'endpoint/typed' }] }) } as unknown as DockerAgentApi;
    useRuntime.getState().setProject(F, { api: withModels });
    render(<ModelMenu entry={entry()} />);
    fireEvent.click(screen.getByLabelText('Model'));
    await screen.findByText('endpoint/typed');
    const items = [...screen.getByRole('group', { name: 'Choose the model' }).querySelectorAll('button span.break-all')].map((x) => x.textContent);
    expect(items).toEqual(['endpoint/brain', 'endpoint/evilbrain', 'endpoint/typed']);
  });
});

describe('New chat page model', () => {
  test('a new chat can start on a listed model', async () => {
    const startChat = vi.fn(async () => ({ id: 'new1' }));
    useConversations.setState({ startChat });
    useWorkspace.setState({ actions: { ensureStarted: vi.fn(async () => {}) } as unknown as WorkspaceActions });
    useSettings.setState({ settings: { ...DEFAULT_SETTINGS, providers: [{ id: 'endpoint', kind: 'custom', label: 'Local', baseUrl: 'http://h/v1', keyVar: null }], defaultModel: 'endpoint/brain', workspace: { folders: [F], collapsed: [] } } });
    render(<NewChatPage />);
    expect(screen.getByLabelText('Model for the new chat').textContent).toContain("Each agent's own");
    fireEvent.click(screen.getByLabelText('Model for the new chat'));
    fireEvent.click(await screen.findByText('endpoint/evilbrain'));
    expect(screen.getByLabelText('Model for the new chat').textContent).toContain('evilbrain');
    fireEvent.click(screen.getByText('agent a'));
    fireEvent.change(screen.getByLabelText('First message'), { target: { value: 'go' } });
    fireEvent.click(screen.getByLabelText('Send'));
    await waitFor(() => expect(startChat).toHaveBeenCalledWith(F, 'a', 'endpoint/evilbrain', 'go', []));
  });
});

describe('several providers (0.5 milestone 2)', () => {
  const two = {
    providers: [
      { id: 'local-a', kind: 'custom' as const, label: 'Local A', baseUrl: 'http://a/v1', keyVar: null },
      { id: 'local-b', kind: 'custom' as const, label: 'Local B', baseUrl: 'http://b/v1', keyVar: 'DOCKER_AGENT_DESKTOP_KEY_LOCAL_B' },
      { id: 'anthropic', kind: 'catalog' as const, keyVar: 'ANTHROPIC_API_KEY' },
    ],
    defaultModel: 'local-a/m1',
  };
  test('groups models by provider and lists every endpoint', async () => {
    runner.mockImplementation(async (req: { baseUrl: string; api?: string }) => (req.api === 'anthropic' ? ['claude-x', 'claude-sonnet-5'] : req.baseUrl.includes('//a/') ? ['m1'] : ['m2', 'm3']));
    useSettings.setState({ settings: { ...DEFAULT_SETTINGS, ...two } });
    render(<ModelMenu entry={entry()} />);
    fireEvent.click(screen.getByLabelText('Model'));
    await screen.findByText('local-b/m3');
    const group = (name: string) => [...screen.getByRole('group', { name }).querySelectorAll('button span.break-all')].map((x) => x.textContent);
    expect(group('Local A')).toEqual(['local-a/m1']);
    expect(group('Local B')).toEqual(['local-b/m2', 'local-b/m3']);
    // Milestone 23: a catalog provider lists its models too, the catalog default first.
    await screen.findByText('anthropic/claude-x');
    expect(group('anthropic')).toEqual(['anthropic/claude-sonnet-5', 'anthropic/claude-x']);
    expect(runner).toHaveBeenCalledTimes(3);
    fireEvent.click(screen.getByText('local-b/m2'));
    await waitFor(() => expect(useConversations.getState().folders[F]?.chats.s1?.model).toBe('local-b/m2'));
  });
  test("the trigger names the provider when it is not the default's; a removed provider is marked", async () => {
    runner.mockImplementation(async () => []);
    useSettings.setState({ settings: { ...DEFAULT_SETTINGS, ...two } });
    useConversations.setState({ folders: { [F]: { sessions: [], sessionsError: null, chats: { s1: { agent: 'a', model: 'local-b/m2' }, s2: { agent: 'a', model: 'local-a/x' }, s3: { agent: 'a', model: 'gone/m9' } }, changes: null } } as never });
    render(<><ModelMenu entry={entry('s1')} /><ModelMenu entry={entry('s2')} /><ModelMenu entry={entry('s3')} /></>);
    const triggers = screen.getAllByLabelText('Model').map((b) => b.textContent);
    expect(triggers).toEqual(['Local B · m2', 'x', 'm9 (provider removed)']);
    fireEvent.click(screen.getAllByLabelText('Model')[2]!);
    expect(await screen.findByText('(provider removed)')).toBeTruthy();
  });
});
