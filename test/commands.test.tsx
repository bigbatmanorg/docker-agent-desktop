// @vitest-environment jsdom
// Roadmap 0.5 milestone 6: agent slash commands — resolution and the composer palette.
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
const openLink = vi.fn(async (_url: string) => {});
vi.mock('../src/ui/links.tsx', () => ({ openLink: (u: string) => openLink(u) }));
import { agentCommands, matchCommands, resolveSlashCommand, tokenize, type AgentCommand } from '../src/client/commands.ts';
import { useConversations, type ConversationEntry } from '../src/stores/conversations.ts';
import { useRuntime } from '../src/stores/runtime.ts';
import { Composer } from '../src/ui/chat/Composer.tsx';

// GET /api/agents/:id of test/integration/fixtures/command-agents/cmd.yaml, as docker-agent v1.168.1 returned it.
const CONFIG = {
  agents: [
    {
      Name: 'root',
      commands: {
        all: { instruction: "Summarise ${args.join(' + ')}." },
        'ask-helper': { description: 'Ask the helper', agent: 'helper' },
        docs: { description: 'Open the docs', url: 'https://example.com/docs?s={{session_id}}' },
        fix: { description: 'Fix an issue', instruction: 'Fix issue ${args[0]} in ${args[1]}.' },
        greet: { instruction: 'Say hello to the user.' },
        js: { instruction: 'Today is ${new Date().getDay()}.' },
        review: { description: 'Review with the helper', instruction: '[[hello]] Review this:', agent: 'helper' },
        tool: { instruction: 'Files: !list_directory(path=.)' },
      },
    },
    { Name: 'helper', commands: { 'only-helper': { instruction: 'Helper command.' } } },
  ],
};
const cmds = agentCommands(CONFIG, null);
const res = (t: string, c: readonly AgentCommand[] = cmds) => resolveSlashCommand(t, c, 'sess 1');

describe('agentCommands', () => {
  test('root by default, by name otherwise; plain strings are instructions; sorted', () => {
    expect(cmds.map((c) => c.name)).toEqual(['all', 'ask-helper', 'docs', 'fix', 'greet', 'js', 'review', 'tool']);
    expect(agentCommands(CONFIG, 'helper')).toEqual([{ name: 'only-helper', description: '', instruction: 'Helper command.', agent: '', url: '' }]);
    expect(agentCommands({ agents: [{ Name: 'x', commands: { a: 'Do A' } }] }, null)[0]!.instruction).toBe('Do A');
    expect(agentCommands(null, null)).toEqual([]);
    expect(agentCommands(CONFIG, 'nobody')).toEqual([]);
  });
});

describe('resolveSlashCommand', () => {
  test('plain: arguments appended with a space', () => {
    expect(res('/greet')).toMatchObject({ kind: 'prompt', text: 'Say hello to the user.' });
    expect(res('/greet extra words')).toMatchObject({ kind: 'prompt', text: 'Say hello to the user. extra words' });
  });
  test('${args…} placeholders get the arguments (JavaScript semantics), nothing appended', () => {
    expect(res('/fix 12 main.go')).toMatchObject({ kind: 'prompt', text: 'Fix issue 12 in main.go.' });
    expect(res('/fix "issue 12" "src/a b.go"')).toMatchObject({ kind: 'prompt', text: 'Fix issue issue 12 in src/a b.go.' });
    expect(res('/fix 12')).toMatchObject({ kind: 'prompt', text: 'Fix issue 12 in undefined.' });
    expect(res('/all a b c')).toMatchObject({ kind: 'prompt', text: 'Summarise a + b + c.' });
    const c = (instruction: string): AgentCommand[] => [{ name: 'c', description: '', instruction, agent: '', url: '' }];
    expect(res('/c a b', c('${args}'))).toMatchObject({ text: 'a,b' });
    expect(res('/c a b', c('${args.length} args'))).toMatchObject({ text: '2 args' });
    expect(res('/c a b', c('${args.join("-")}'))).toMatchObject({ text: 'a-b' });
    // Upstream's "uses args" check needs `${args` without a space, so it appends them here too.
    expect(res('/c a b', c('${ args.join("-") }'))).toMatchObject({ text: 'a-b a b' });
  });
  test('agent switch: sent as typed, the runtime resolves it', () => {
    expect(res('/ask-helper please')).toEqual({ kind: 'server', command: cmds[1], text: '/ask-helper please', targetAgent: 'helper' });
    expect(res('/review the diff')).toMatchObject({ kind: 'server', targetAgent: 'helper' });
  });
  test('url: opened, session id escaped; only http(s)', () => {
    expect(res('/docs')).toMatchObject({ kind: 'url', url: 'https://example.com/docs?s=sess%201' });
    expect(res('/x', [{ name: 'x', description: '', instruction: '', agent: '', url: 'file:///etc/passwd' }]).kind).toBe('unsupported');
  });
  test('other ${…} JavaScript and !tool() are not supported', () => {
    expect(res('/js').kind).toBe('unsupported');
    expect(res('/tool').kind).toBe('unsupported');
    expect(res('/e', [{ name: 'e', description: '', instruction: '', agent: '', url: '' }]).kind).toBe('unsupported');
  });
  test('not a command: sent as typed', () => {
    expect(res('/nope x')).toEqual({ kind: 'none' });
    expect(res('hello /greet')).toEqual({ kind: 'none' });
    expect(res('/only-helper')).toEqual({ kind: 'none' }); // a command of another agent
  });
  test('tokenize as upstream', () => {
    expect(tokenize(`a  "b c" 'd e' f`)).toEqual(['a', 'b c', 'd e', 'f']);
    expect(tokenize('')).toEqual([]);
  });
  test('palette matches by prefix, only before a space', () => {
    expect(matchCommands('/', cmds)).toHaveLength(8);
    expect(matchCommands('/f', cmds).map((c) => c.name)).toEqual(['fix']);
    expect(matchCommands('/fix 1', cmds)).toEqual([]);
    expect(matchCommands('fix', cmds)).toEqual([]);
  });
});

// ---- composer palette ----------------------------------------------------------------------

const F = '/f';
const initial = useConversations.getState();
const send = vi.fn(async () => {});
const getAgentConfig = vi.fn(async () => CONFIG);
function entry(items: { sessionId: string; agent: string | null }[] = []): ConversationEntry {
  return {
    sessionId: 's1', folder: F, history: items as never, historyLoaded: true, historyError: null, session: null,
    turn: null, pastStates: [], version: 0, lastError: null, pending: [], resetModel: null,
  };
}
beforeEach(() => {
  send.mockClear();
  openLink.mockClear();
  useConversations.setState({ ...initial, send, open: {}, selected: null, folders: { [F]: { sessions: [], sessionsError: null, chats: { s1: { agent: 'cmd' } }, changes: null } } as never });
  useRuntime.setState({ folder: F, projects: { [F]: { state: 'running', api: { getAgentConfig } as never, agents: [{ name: 'cmd' }] as never, projectDir: '/p', stopped: null } } });
});
afterEach(cleanup);

async function typed(value: string, e = entry()) {
  render(<Composer entry={e} />);
  await waitFor(() => expect(getAgentConfig).toHaveBeenCalledWith('cmd'));
  const box = screen.getByLabelText('Message') as HTMLTextAreaElement;
  fireEvent.change(box, { target: { value } });
  return box;
}

describe('command palette', () => {
  test('"/" lists the agent\'s commands; arrows move, Enter runs the selected one resolved', async () => {
    const box = await typed('/');
    expect((await screen.findAllByRole('option')).map((o) => o.getAttribute('aria-label'))).toEqual(['/all', '/ask-helper', '/docs', '/fix', '/greet', '/js', '/review', '/tool']);
    fireEvent.change(box, { target: { value: '/g' } });
    expect(screen.getAllByRole('option').map((o) => o.getAttribute('aria-label'))).toEqual(['/greet']);
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(send).toHaveBeenCalledWith('s1', 'Say hello to the user.', { mode: 'run', parts: [] });
  });
  test('ArrowDown then Enter picks the second match', async () => {
    const box = await typed('/a');
    await screen.findAllByRole('option');
    fireEvent.keyDown(box, { key: 'ArrowDown' });
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(send).toHaveBeenCalledWith('s1', '/ask-helper', { mode: 'run', parts: [] });
  });
  test('Tab completes for arguments; the arguments go into ${args}', async () => {
    const box = await typed('/fi');
    await screen.findAllByRole('option');
    fireEvent.keyDown(box, { key: 'Tab' });
    expect(box.value).toBe('/fix ');
    expect(screen.queryByRole('listbox')).toBeNull();
    fireEvent.change(box, { target: { value: '/fix 7 a.go' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(send).toHaveBeenCalledWith('s1', 'Fix issue 7 in a.go.', { mode: 'run', parts: [] });
  });
  test('Esc closes the palette; Enter then sends what was typed', async () => {
    const box = await typed('/zz');
    expect(screen.queryByRole('listbox')).toBeNull();
    fireEvent.change(box, { target: { value: '/gr' } });
    await screen.findAllByRole('option');
    fireEvent.keyDown(box, { key: 'Escape' });
    expect(screen.queryByRole('listbox')).toBeNull();
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(send).toHaveBeenCalledWith('s1', '/gr', { mode: 'run', parts: [] });
  });
  test('an unsupported command is not sent and says why', async () => {
    const box = await typed('/js ');
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(send).not.toHaveBeenCalled();
    expect(screen.getByRole('alert').textContent).toMatch(/^\/js: .*terminal UI/);
  });
  test('a url command opens the link and sends nothing', async () => {
    const box = await typed('/docs ');
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(openLink).toHaveBeenCalledWith('https://example.com/docs?s=s1');
    expect(send).not.toHaveBeenCalled();
    expect(box.value).toBe('');
  });
  test('after an agent switch the palette shows the new agent\'s commands, until the runtime restarts', async () => {
    const e = entry();
    const box = await typed('/review x', e);
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(send).toHaveBeenCalledWith('s1', '/review x', { mode: 'run', parts: [] });
    fireEvent.change(box, { target: { value: '/' } });
    await waitFor(() => expect(screen.getAllByRole('option').map((o) => o.getAttribute('aria-label'))).toEqual(['/only-helper']));
    // A restart of the folder's runtime gives a new api object: the chat is on the root agent again.
    useRuntime.getState().setProject(F, { api: { getAgentConfig } as never });
    await waitFor(() => expect(screen.getAllByRole('option')).toHaveLength(8));
  });
});
