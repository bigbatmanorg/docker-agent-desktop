// @vitest-environment jsdom
// Roadmap 0.5 milestone 3: a model for each agent — the run-model rule, the Agents screen's Model
// menu, "Use for <agent> by default", and the "+" picker.
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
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
import { agentModel, effectiveModel, newChatModel, parseAgentModels } from '../src/runtime/models.ts';
import { useAgents } from '../src/stores/agents.ts';
import { useConversations, type ConversationEntry } from '../src/stores/conversations.ts';
import { useRuntime } from '../src/stores/runtime.ts';
import { DEFAULT_SETTINGS, parseSettings, useSettings, type Settings } from '../src/stores/settings.ts';
import { useWorkspace, type WorkspaceActions } from '../src/stores/workspace.ts';
import { AgentModelMenu, ModelMenu, TeamRoleModels } from '../src/ui/chat/ChatMenus.tsx';
import { NewChatPage } from '../src/ui/chat/NewChatPage.tsx';

const P = {
  providers: [
    { id: 'local', kind: 'custom' as const, label: 'Local', baseUrl: 'http://h/v1', keyVar: null },
    { id: 'anthropic', kind: 'catalog' as const, keyVar: 'ANTHROPIC_API_KEY' },
  ],
  defaultModel: 'local/brain',
};

describe('the run-model rule', () => {
  const s = { ...P, agentModels: { coder: 'anthropic/claude-x', gone: 'removed/m' } };
  test('new chat: picked model, else the agent\'s, else the default (null)', () => {
    expect(newChatModel('local/evil', 'coder', s)).toBe('local/evil');
    expect(newChatModel(null, 'coder', s)).toBeNull();
    expect(newChatModel(undefined, 'coder', s)).toBe('anthropic/claude-x');
    expect(newChatModel(undefined, 'assistant', s)).toBeNull();
  });
  test("a run: the chat's own choice, else the agent's model, else the default", () => {
    expect(effectiveModel('local/evil', 'coder', s)).toBe('local/evil');
    expect(effectiveModel(null, 'coder', s)).toBe('anthropic/claude-x');
    expect(effectiveModel(null, 'assistant', s)).toBe('local/brain');
    expect(effectiveModel(null, 'assistant', { ...s, providers: [{ id: 'environment', kind: 'environment' }], defaultModel: null })).toBeNull();
  });
  test('an agent model whose provider was removed falls back to the default', () => {
    expect(agentModel('gone', s)).toBeNull();
    expect(newChatModel(undefined, 'gone', s)).toBeNull();
    expect(effectiveModel(null, 'gone', s)).toBe('local/brain');
  });
  test('settings: agentModels kept when valid', () => {
    expect(parseAgentModels({ a: 'local/x', b: 'no-slash', '': 'local/y', c: 3 })).toEqual({ a: 'local/x' });
    expect(parseSettings(JSON.stringify({ ...P, agentModels: { team: 'local/m' } })).agentModels).toEqual({ team: 'local/m' });
    expect(parseSettings(null).agentModels).toEqual({});
  });
});

const F = '/f';
const runs: { model?: string }[] = [];
let created = 0;
const api = {
  async getSessionModels() { throw new Error('404'); },
  async createSession() { return { id: `new${++created}` }; },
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
const entry = (id: string): ConversationEntry => ({
  sessionId: id, folder: F, history: [], historyLoaded: true, historyError: null, session: null, turn: null,
  pastStates: [], version: 0, lastError: null, pending: [], resetModel: null,
});
// The real settings store, without a disk.
const update = vi.fn(async (patch: Partial<Settings> | ((c: Settings) => Partial<Settings>)) => {
  const cur = useSettings.getState().settings;
  const next = { ...cur, ...(typeof patch === 'function' ? patch(cur) : patch) };
  useSettings.setState({ settings: next });
  return next;
});

beforeEach(() => {
  runs.length = 0;
  useEndpointModels.setState({ lists: {}, runner: async () => ['brain', 'evil'] });
  useAgents.setState({ app: { home: '/home', bridge: '/b', runtime: '/r' } });
  useSettings.setState({ settings: { ...DEFAULT_SETTINGS, ...P, agentModels: {}, roleModels: {}, workspace: { folders: [F], collapsed: [] } }, update });
  useRuntime.setState({ folder: F, projects: { [F]: { state: 'running', api, agents: [
    { name: 'assistant', description: 'agent assistant', source: 'built-in', path: '/agents/assistant.yaml' },
    { name: 'team', description: 'agent team', source: 'built-in', path: '/agents/team.yaml' },
  ], projectDir: '/p', stopped: null } } });
  useConversations.setState({ ...initial, open: {}, selected: null, folders: { [F]: { sessions: [], sessionsError: null, chats: { old: { agent: 'team', model: null } }, changes: null } } });
  useWorkspace.setState({ actions: { ensureStarted: vi.fn(async () => {}) } as unknown as WorkspaceActions });
});
afterEach(cleanup);

describe("an agent's model", () => {
  test('set on the Agents screen: a new chat with that agent sends it in its first run; an existing chat is unchanged', async () => {
    const old = await useConversations.getState().createSession(F, 'team');
    expect(useConversations.getState().folders[F]?.chats[old!]?.model).toBeNull();
    render(<AgentModelMenu agent="team" team />);
    expect(screen.getByText(/sub-agents keep/)).toBeTruthy();
    fireEvent.click(screen.getByLabelText('Model for team'));
    fireEvent.click(await screen.findByText('local/evil'));
    await waitFor(() => expect(useSettings.getState().settings.agentModels).toEqual({ team: 'local/evil' }));
    expect(screen.getByLabelText('Model for team').textContent).toContain('evil');
    const id = await useConversations.getState().createSession(F, 'team');
    expect(useConversations.getState().folders[F]?.chats[id!]?.model).toBe('local/evil');
    await useConversations.getState().send(id!, 'hello');
    await waitFor(() => expect(runs).toEqual([{ model: 'local/evil' }]));
    // The chat that existed before keeps Default.
    expect(useConversations.getState().folders[F]?.chats[old!]?.model).toBeNull();
    // Back to Default for the agent.
    fireEvent.click(screen.getByLabelText('Model for team'));
    fireEvent.click(await screen.findByText(/^Default \(/));
    await waitFor(() => expect(useSettings.getState().settings.agentModels).toEqual({}));
  });
  test('a removed provider is noted on the Agents screen', () => {
    useSettings.setState({ settings: { ...useSettings.getState().settings, agentModels: { assistant: 'gone/m' } } });
    render(<AgentModelMenu agent="assistant" team={false} />);
    expect(screen.getByText(/The provider of gone\/m was removed/)).toBeTruthy();
    expect(screen.getByLabelText('Model for assistant').textContent).toContain('Default (brain)');
  });
  test('"Use for <agent> by default" in the chat model menu', async () => {
    useConversations.setState({ folders: { [F]: { sessions: [], sessionsError: null, chats: { c1: { agent: 'assistant', model: 'anthropic/claude-x' } }, changes: null } } as never });
    render(<ModelMenu entry={entry('c1')} />);
    fireEvent.click(screen.getByLabelText('Model'));
    fireEvent.click(await screen.findByText('Use for assistant by default'));
    await waitFor(() => expect(useSettings.getState().settings.agentModels).toEqual({ assistant: 'anthropic/claude-x' }));
  });
  test('the New chat page shows each agent\'s model and creates the chat on it', async () => {
    useSettings.setState({ settings: { ...useSettings.getState().settings, agentModels: { team: 'anthropic/claude-x' } } });
    const startChat = vi.fn(async () => ({ id: 'n' }));
    useConversations.setState({ startChat });
    render(<NewChatPage />);
    expect(screen.getByLabelText('Model of team').textContent).toBe('anthropic · claude-x');
    expect(screen.getByLabelText('Model of assistant').textContent).toBe('Default (brain)');
    fireEvent.click(screen.getByText('agent team'));
    fireEvent.change(screen.getByLabelText('First message'), { target: { value: 'go' } });
    fireEvent.click(screen.getByLabelText('Send'));
    await waitFor(() => expect(startChat).toHaveBeenCalledWith(F, 'team', undefined, 'go', []));
  });
});

describe("the built-in team's members' models (1.1 M4)", () => {
  test('a member\'s model is saved in roleModels; Reload agents is offered; Default clears it', async () => {
    const reload = vi.fn();
    render(<><AgentModelMenu agent="team" team members /><TeamRoleModels onReload={reload} /></>);
    expect(screen.getByText(/members' models are under Models/)).toBeTruthy();
    const models = screen.getByRole('region', { name: 'Models' });
    for (const r of ['coder', 'reviewer', 'researcher']) expect(within(models).getByLabelText(`Model for ${r}`).textContent).toContain('Default (brain)');
    expect(screen.queryByRole('status')).toBeNull();
    fireEvent.click(within(models).getByLabelText('Model for coder'));
    fireEvent.click(await within(models).findByText('local/evil'));
    await waitFor(() => expect(useSettings.getState().settings.roleModels).toEqual({ team: { coder: 'local/evil' } }));
    expect(within(models).getByLabelText('Model for coder').textContent).toContain('evil');
    // The lead's own model is untouched.
    expect(useSettings.getState().settings.agentModels).toEqual({});
    const note = await screen.findByRole('status');
    expect(note.textContent).toContain('Applies when this folder\'s agents are reloaded');
    fireEvent.click(within(note).getByText('Reload agents'));
    expect(reload).toHaveBeenCalledTimes(1);
    fireEvent.click(within(models).getByLabelText('Model for coder'));
    fireEvent.click(await within(await screen.findByRole('group', { name: 'Choose the model for coder' })).findByText(/^Default \(/));
    await waitFor(() => expect(useSettings.getState().settings.roleModels).toEqual({}));
  });
  test('a member on a removed provider shows why it is on the default model', () => {
    useSettings.setState({ settings: { ...useSettings.getState().settings, roleModels: { team: { reviewer: 'gone/m' } } } });
    render(<TeamRoleModels onReload={null} />);
    expect(screen.getByText(/The provider of gone\/m was removed; reviewer uses the default model/)).toBeTruthy();
    expect(screen.getByLabelText('Model for reviewer').textContent).toContain('Default (brain)');
  });
});
