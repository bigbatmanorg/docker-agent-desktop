// @vitest-environment jsdom
// 1.2 M2: a toolset change on the Agents screen is checked with docker-agent, written only over
// the text it was made from, and put back when the restart is cancelled or rejects the file.
import { readFileSync } from 'node:fs';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const PATH = '/h/agents/mine.yaml';
const TEXT = 'agents:\n  root:\n    model: auto\n    toolsets:\n      - type: shell\n';
const files = new Map<string, string>();
const writes: string[] = [];
let checkResult: string | null = null;
vi.mock('../src/runtime/agent-ops.ts', () => ({
  checkAgentText: async () => checkResult,
  listToolsetTypes: async () => readFileSync('test/fixtures/toolset-types-v1.168.1.json', 'utf8'),
  engineRun: async () => ({ runtime: '/r', configDir: '/c', dataDir: '/d', cacheDir: '/k', envFile: '', env: {}, dir: '/f' }),
  listToolsets: async () => 'null',
  openWithSystem: async () => {},
  saveFolderDefault: async () => {},
  saveProjectAgents: async () => {},
}));
vi.mock('../src/platform/fs.ts', () => ({
  exists: async (p: string) => files.has(p),
  readText: async (p: string) => {
    const t = files.get(p);
    if (t === undefined) throw new Error(`no ${p}`);
    return t;
  },
  writeText: async (p: string, t: string) => {
    writes.push(t);
    files.set(p, t);
  },
  remove: async () => {}, withLock: async (_p: string, fn: () => Promise<unknown>) => fn(), isDirectory: async () => false, list: async () => [], mkdirp: async () => {}, copyFile: async () => {}, move: async () => {}, readBytes: async () => new Uint8Array(),
}));
vi.mock('../src/log.ts', () => ({ log: async () => {} }));

import { useAgents } from '../src/stores/agents.ts';
import { useRuntime } from '../src/stores/runtime.ts';
import { AgentsScreen } from '../src/ui/agents/AgentsScreen.tsx';
import { clearToolsetTypes } from '../src/ui/agents/ToolsetEdit.tsx';
import { stagedPath } from '../src/ui/agents/engine.ts';
import { ConfirmHost } from '../src/ui/kit/confirm.tsx';
import { TooltipProvider } from '../src/ui/kit/menu.tsx';

const ADDED = 'agents:\n  root:\n    model: auto\n    toolsets:\n      - type: shell\n      - type: todo\n';
let restart: ReturnType<typeof vi.fn>;

beforeEach(() => {
  files.clear();
  files.set(PATH, TEXT);
  writes.length = 0;
  checkResult = null;
  clearToolsetTypes();
  restart = vi.fn(async () => null);
  Object.assign(window, { NL_PID: '7', NL_OS: 'Linux' });
  const config = { agents: [{ Name: 'root', model: 'auto', toolsets: [{ type: 'shell' }] }] };
  useRuntime.setState({ folder: '/f', projects: { '/f': { state: 'running', api: { getAgentConfig: async () => config } as never, agents: [{ name: 'mine', source: 'global' as const, path: PATH, description: '' }], projectDir: '/p', stopped: null } } });
  const control = { home: '/h', folder: '/f', projectDir: '/p', bridge: 'b', runtime: 'r', restart };
  useAgents.setState({ folder: '/f', selected: 'mine', controls: { '/f': control as never }, projectAgents: {} });
  // The runtime loaded the same text (staging copies agent files as they are).
  files.set(stagedPath(control as never, 'mine'), TEXT);
});
afterEach(cleanup);

async function addTodo() {
  render(<TooltipProvider><AgentsScreen /><ConfirmHost /></TooltipProvider>);
  fireEvent.click(await screen.findByRole('button', { name: 'Add a toolset to root' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Add todo' }));
  const dialog = await screen.findByRole('dialog');
  await act(async () => fireEvent.click(within(dialog).getByRole('button', { name: /Apply/ })));
  return dialog;
}

describe('applying a toolset change', () => {
  test('checked, written, runtime restarted', async () => {
    await addTodo();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(writes).toEqual([ADDED]);
    expect(restart).toHaveBeenCalledWith('Added a todo toolset to “mine”.');
  });
  test('docker-agent refuses the text: nothing is written', async () => {
    checkResult = 'toolset todo: invalid';
    const dialog = await addTodo();
    expect((await within(dialog).findByRole('alert')).textContent).toMatch(/does not accept the changed file; nothing was written[\s\S]*toolset todo: invalid/);
    expect(writes).toEqual([]);
    expect(restart).not.toHaveBeenCalled();
  });
  test('the file changed after it was read: nothing is written', async () => {
    render(<TooltipProvider><AgentsScreen /><ConfirmHost /></TooltipProvider>);
    fireEvent.click(await screen.findByRole('button', { name: 'Add a toolset to root' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Add todo' }));
    const dialog = await screen.findByRole('dialog');
    files.set(PATH, TEXT + '# edited elsewhere\n');
    await act(async () => fireEvent.click(within(dialog).getByRole('button', { name: /Apply/ })));
    expect((await within(dialog).findByRole('alert')).textContent).toContain('The file changed since it was read; nothing was written');
    expect(writes).toEqual([]);
  });
  test('the runtime loaded an older version of the file: nothing is written (review finding 1)', async () => {
    // Two MCP servers swapped in an editor: the card indices come from what the runtime loaded.
    files.set(stagedPath(useAgents.getState().controls['/f']!, 'mine'), 'agents:\n  root:\n    model: auto\n    toolsets:\n      - type: todo\n');
    const dialog = await addTodo();
    expect((await within(dialog).findByRole('alert')).textContent).toContain('The runtime still uses an older version of this file');
    expect(writes).toEqual([]);
    expect(restart).not.toHaveBeenCalled();
  });
  test('the runtime is starting (busy): put back, not reported as rejected (review finding 2)', async () => {
    restart.mockImplementation(async () => 'busy');
    const dialog = await addTodo();
    const alert = (await within(dialog).findByRole('alert')).textContent ?? '';
    expect(alert).toContain('the runtime was starting, so nothing was restarted and the previous file was put back');
    expect(alert).not.toContain('rejected');
    expect(writes).toEqual([ADDED, TEXT]);
    expect(restart).toHaveBeenCalledTimes(1);
  });
  test('restart cancelled (a turn is running): the previous file is put back', async () => {
    restart.mockImplementation(async () => 'cancelled');
    const dialog = await addTodo();
    expect((await within(dialog).findByRole('alert')).textContent).toContain('restart was cancelled, so the previous file was put back');
    expect(writes).toEqual([ADDED, TEXT]);
    expect(files.get(PATH)).toBe(TEXT);
  });
  test('a late failure from the runtime before a restart does not blank the Tools section', async () => {
    let failOld!: (e: Error) => void;
    const oldApi = { getAgentConfig: () => new Promise((_r, reject) => { failOld = reject; }) };
    const config = { agents: [{ Name: 'root', model: 'auto', toolsets: [{ type: 'shell' }] }] };
    const project = useRuntime.getState().projects['/f']!;
    useRuntime.setState({ projects: { '/f': { ...project, api: oldApi as never } } });
    render(<TooltipProvider><AgentsScreen /><ConfirmHost /></TooltipProvider>);
    await act(async () => useRuntime.setState({ projects: { '/f': { ...project, api: { getAgentConfig: async () => config } as never } } }));
    expect(await screen.findByRole('group', { name: 'Toolset shell' })).toBeTruthy();
    await act(async () => failOld(new Error('connection refused')));
    expect(screen.getByRole('group', { name: 'Toolset shell' })).toBeTruthy();
  });
  test('the restarted runtime rejects the file: put back and restarted again', async () => {
    restart.mockImplementationOnce(async () => `${PATH}: bad toolset`).mockImplementation(async () => null);
    const dialog = await addTodo();
    expect((await within(dialog).findByRole('alert')).textContent).toContain('previous version is back in place');
    expect(writes).toEqual([ADDED, TEXT]);
    expect(restart).toHaveBeenCalledTimes(2);
  });
});
