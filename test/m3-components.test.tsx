// @vitest-environment jsdom
// Roadmap 0.4 milestone 3: drafts per chat (U7), confirmations (U15); 0.8 milestone 16: the Agents overview.
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, test, vi } from 'vitest';

vi.mock('../src/runtime/agent-ops.ts', () => ({
  checkAgentText: async () => {
    throw new Error('the helper could not be started');
  },
  openWithSystem: async () => {},
  saveFolderDefault: async () => {},
  saveProjectAgents: async () => {},
}));
vi.mock('../src/platform/fs.ts', () => ({ exists: async () => false, readText: async () => '', remove: async () => {}, writeText: async () => {}, withLock: async (_p: string, fn: () => Promise<unknown>) => fn(), isDirectory: async () => false, list: async () => [], mkdirp: async () => {}, copyFile: async () => {}, move: async () => {}, readBytes: async () => new Uint8Array() }));
vi.mock('../src/log.ts', () => ({ log: async () => {} }));

import { useConversations, type ConversationEntry } from '../src/stores/conversations.ts';
import { useAgents } from '../src/stores/agents.ts';
import { useRuntime } from '../src/stores/runtime.ts';
import { useToasts } from '../src/stores/toasts.ts';
import { AgentsScreen } from '../src/ui/agents/AgentsScreen.tsx';
import { Composer } from '../src/ui/chat/Composer.tsx';
import { confirmAction, ConfirmHost } from '../src/ui/kit/confirm.tsx';
import { TooltipProvider } from '../src/ui/kit/menu.tsx';

afterEach(cleanup);
const entry = (id: string): ConversationEntry => ({ sessionId: id, folder: '/f', history: [], historyLoaded: true, historyError: null, session: null, turn: null, pastStates: [], version: 0, lastError: null, pending: [], resetModel: null });

describe('drafts per chat (U7)', () => {
  test('unsent text survives a switch to another chat and back', async () => {
    const user = userEvent.setup();
    const view = render(<Composer key="a" entry={entry('a')} />);
    await user.type(screen.getByLabelText('Message'), 'half a thought');
    view.rerender(<Composer key="b" entry={entry('b')} />);
    expect((screen.getByLabelText('Message') as HTMLTextAreaElement).value).toBe('');
    view.rerender(<Composer key="a" entry={entry('a')} />);
    expect((screen.getByLabelText('Message') as HTMLTextAreaElement).value).toBe('half a thought');
  });
});

describe('Agents overview (0.8 milestone 16)', () => {
  test('team tree with tool chips, Edit YAML asks where a built-in goes, New agent opens a builder chat', async () => {
    const user = userEvent.setup();
    vi.stubGlobal('fetch', async () => new Response('agents:\n  root:\n    model: auto\n'));
    const config = { agents: [
      { Name: 'root', description: 'Leads the team', model: 'auto', sub_agents: ['coder'], toolsets: [{ type: 'todo' }] },
      { Name: 'coder', description: 'Writes code', toolsets: [{ type: 'filesystem' }, { type: 'shell' }, { type: 'mcp', command: 'x' }] },
    ] };
    const agents = [
      { name: 'team', source: 'built-in' as const, path: 'agents/team.yaml', description: 'A team' },
      { name: 'builder', source: 'built-in' as const, path: 'agents/builder.yaml', description: 'Builds agents' },
    ];
    useRuntime.setState({ folder: '/f', projects: { '/f': { state: 'running', api: { getAgentConfig: async () => config } as never, agents, projectDir: '/p', stopped: null } } });
    useAgents.setState({ folder: '/f', selected: 'team', controls: { '/f': { home: '/h', folder: '/f', projectDir: '/p', bridge: 'b', runtime: 'r', restart: async () => null } }, projectAgents: {} });
    const createSession = vi.fn(async () => 's9');
    useConversations.setState({ createSession, open: { s9: entry('s9') }, drafts: {} } as never);
    render(<TooltipProvider><AgentsScreen /><ConfirmHost /></TooltipProvider>);
    const team = await screen.findByRole('region', { name: 'Team' });
    await waitFor(() => expect(team.textContent).toContain('coder'));
    expect(screen.getByLabelText('Member root').textContent).toContain('todo');
    expect(screen.getByLabelText('Member coder').textContent).toMatch(/filesystem.*shell.*1 MCP/);
    expect(screen.queryByText(/Customize/)).toBeNull();
    await user.click(screen.getByRole('button', { name: /Edit YAML/ }));
    expect(screen.getByRole('group', { name: 'Where to save' }).textContent).toContain('In all folders');
    await user.click(screen.getByRole('button', { name: 'In all folders' }));
    expect((screen.getByLabelText('Agent YAML') as HTMLTextAreaElement).value).toContain('model: auto');
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    await user.click(screen.getByRole('button', { name: /New agent/ }));
    await waitFor(() => expect(createSession).toHaveBeenCalledWith('/f', 'builder'));
    expect(useConversations.getState().drafts.s9?.text).toBe('Create a new agent: ');
    expect(await screen.findByRole('complementary', { name: 'Builder chat' })).toBeTruthy();
    vi.unstubAllGlobals();
  });
});

describe('confirmations (U15)', () => {
  test('a second confirmation settles the first as cancelled', async () => {
    render(<ConfirmHost />);
    let first: Promise<boolean>;
    await act(async () => {
      first = confirmAction({ title: 'One', body: '', confirmLabel: 'OK' });
    });
    await act(async () => {
      void confirmAction({ title: 'Two', body: '', confirmLabel: 'OK' });
    });
    await expect(first!).resolves.toBe(false);
    await waitFor(() => expect(screen.getByText('Two')).toBeTruthy());
  });
});
