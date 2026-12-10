// @vitest-environment jsdom
// 1.2 M1: the Tools section of the Agents screen.
import { readFileSync } from 'node:fs';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const FIXTURE = readFileSync('test/fixtures/debug-toolsets-v1.168.1.json', 'utf8');
const calls: string[] = [];
let fileText: string | null = 'agents: v1\n';
let answer: () => Promise<string> = async () => FIXTURE;
vi.mock('../src/platform/fs.ts', async (orig) => ({
  ...(await orig<typeof import('../src/platform/fs.ts')>()),
  exists: async () => fileText !== null,
  readText: async (p: string) => {
    if (fileText === null) throw new Error(`no ${p}`);
    return fileText;
  },
}));
vi.mock('../src/runtime/agent-ops.ts', async (orig) => ({
  ...(await orig<typeof import('../src/runtime/agent-ops.ts')>()),
  engineRun: async () => ({ runtime: '/r', configDir: '/c', dataDir: '/d', cacheDir: '/k', envFile: '', env: {}, dir: '/f' }),
  listToolsets: async (_b: string, req: { file: string }) => {
    calls.push(req.file);
    return answer();
  },
  listToolsetTypes: async () => {
    calls.push('toolset-types');
    return readFileSync('test/fixtures/toolset-types-v1.168.1.json', 'utf8');
  },
}));
vi.mock('@neutralinojs/lib', () => {
  const fail = new Proxy({}, { get: () => async () => { throw new Error('no native host in tests'); } });
  return { filesystem: fail, os: fail, app: fail, events: fail, init: () => {}, window: fail, computer: fail, clipboard: fail };
});

import { useToolDiscovery } from '../src/stores/tool-discovery.ts';
import { ToolsPanel } from '../src/ui/agents/ToolsPanel.tsx';
import { clearToolsetTypes } from '../src/ui/agents/ToolsetEdit.tsx';

const config = { agents: [
  { Name: 'root', sub_agents: ['helper'], toolsets: [{ type: 'filesystem', tools: ['read_file'] }, { type: 'think' }, { type: 'shell' }] },
  { Name: 'helper', toolsets: [{ type: 'todo' }, { type: 'mcp', name: 'gh', remote: { url: 'https://x.example.test/mcp', headers: { Authorization: 'Bearer abc-secret' } } }] },
] };
const control = { home: '/h', folder: '/f', projectDir: '/p', bridge: '/b', runtime: '/r', restart: async () => null };

beforeEach(() => {
  calls.length = 0;
  fileText = 'agents: v1\n';
  answer = async () => FIXTURE;
  useToolDiscovery.setState({ byFile: {}, running: {} });
  Object.assign(window, { NL_PID: '7', NL_OS: 'Linux' });
});
afterEach(cleanup);

const discover = async () => {
  await waitFor(() => expect((screen.getByRole('button', { name: /Discover tools/ }) as HTMLButtonElement).disabled).toBe(false));
  await act(async () => fireEvent.click(screen.getByRole('button', { name: /Discover tools/ })));
};

describe('Tools section', () => {
  test('configured toolsets of every member without starting anything; discovery on request', async () => {
    render(<ToolsPanel agent="team" config={config} control={control} />);
    const root = screen.getByRole('region', { name: 'Tools of member root' });
    expect(within(root).getByRole('group', { name: 'Toolset filesystem' }).textContent).toContain('read_file');
    expect(screen.getByRole('group', { name: 'Toolset gh' }).textContent).toContain('https://x.example.test/mcp');
    expect(document.body.textContent).not.toContain('abc-secret');
    await act(async () => {});
    expect(calls).toEqual([]);
    await discover();
    await waitFor(() => expect(screen.getByRole('list', { name: 'Tools of think' }).textContent).toContain('think'));
    expect(calls).toEqual(['/p/agents-7/team.yaml']);
    expect(screen.getByRole('list', { name: 'Other tools of root' }).textContent).toContain('transfer_task');
    expect(screen.getByRole('group', { name: 'Toolset todo' }).textContent).toContain('4 tools');
    // GUI check finding: docker-agent drops an MCP server that fails to start without a message.
    expect(screen.getByRole('group', { name: 'Toolset gh' }).textContent).toContain('No tools: the server did not start, needs a sign-in, or offers none');
    expect(screen.getByRole('group', { name: 'Toolset shell' }).textContent).toContain('No tools from this toolset');
    expect(screen.getByText(/Discovered at .* 7 tools\./)).toBeTruthy();
  });

  test('a tool opens to its description and parameters', async () => {
    render(<ToolsPanel agent="team" config={config} control={control} />);
    await discover();
    const details = await screen.findByRole('generic', { name: 'Details of read_file' });
    expect(details.textContent).toContain('File to read');
    expect(within(details).getByRole('table', { name: 'Parameters of read_file' }).textContent).toMatch(/path.*string/);
    expect(details.textContent).toContain('read-only');
  });

  test('search keeps only matching tools and toolsets', async () => {
    render(<ToolsPanel agent="team" config={config} control={control} />);
    await discover();
    fireEvent.change(await screen.findByRole('textbox', { name: 'Search tools' }), { target: { value: 'todo' } });
    expect(screen.queryByRole('group', { name: 'Toolset filesystem' })).toBeNull();
    expect(screen.getByRole('group', { name: 'Toolset todo' })).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Tools of member root' })).toBeNull();
    fireEvent.change(screen.getByRole('textbox', { name: 'Search tools' }), { target: { value: 'nothing-like-this' } });
    expect(screen.getByText(/No tool matches/)).toBeTruthy();
  });

  test('failure and time-out are shown as such, never as an empty list', async () => {
    answer = async () => { throw new Error('mcp server gh: connection refused'); };
    render(<ToolsPanel agent="team" config={config} control={control} />);
    await discover();
    expect((await screen.findByRole('alert')).textContent).toContain('connection refused');
    expect(screen.getByText(/failed\./)).toBeTruthy();
    expect(screen.queryByRole('list', { name: /Tools of/ })).toBeNull();
    answer = async () => { throw Object.assign(new Error('did not finish within 90 s'), { timedOut: true }); };
    await act(async () => fireEvent.click(screen.getByRole('button', { name: /Discover again/ })));
    await waitFor(() => expect(screen.getByText(/took too long/)).toBeTruthy());
  });

  test('a kept result is shown again for the same file, and dropped when the file changed', async () => {
    const first = render(<ToolsPanel agent="team" config={config} control={control} />);
    await discover();
    await screen.findByRole('list', { name: 'Tools of think' });
    first.unmount();
    render(<ToolsPanel agent="team" config={config} control={control} />);
    await screen.findByRole('list', { name: 'Tools of think' });
    cleanup();
    fileText = 'agents: v2\n';
    render(<ToolsPanel agent="team" config={{ ...config }} control={control} />);
    await act(async () => {});
    expect(screen.queryByRole('list', { name: 'Tools of think' })).toBeNull();
    expect(calls).toHaveLength(1);
  });

  test('a native configuration is discovered in place, not as a staged copy (GUI check finding)', async () => {
    render(<ToolsPanel agent="docker-agent" config={config} control={control} file="/f/docker-agent.yaml" />);
    const button = await screen.findByRole('button', { name: /Discover tools/ });
    await waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(false));
    await act(async () => fireEvent.click(button));
    expect(calls).toEqual(['/f/docker-agent.yaml']);
  });

  test('without a staged file the button is off and says why', async () => {
    fileText = null;
    render(<ToolsPanel agent="team" config={config} control={control} />);
    await waitFor(() => expect(screen.getByText(/not staged for this folder yet/)).toBeTruthy());
    expect((screen.getByRole('button', { name: /Discover tools/ }) as HTMLButtonElement).disabled).toBe(true);
  });
});

// 1.2 M2: adding and removing toolsets of the app's own agent files.
const TEXT = [
  'agents:',
  '  root:',
  '    model: auto',
  '    sub_agents: [helper]',
  '    toolsets:',
  '      - type: filesystem',
  '        tools: [read_file]',
  '      - type: think',
  '      - type: shell',
  '  helper:',
  '    model: auto',
  '    toolsets:',
  '      - type: todo',
  '      - type: mcp',
  '        name: gh',
  '        remote:',
  '          url: https://x.example.test/mcp',
  '',
].join('\n');

describe('changing toolsets', () => {
  beforeEach(() => clearToolsetTypes());
  const editorWith = (apply: (after: string, reason: string) => Promise<void>) => ({ text: TEXT, apply: vi.fn(apply) });

  test('add: the picker lists one-click types the member lacks; the review shows the diff; Apply hands over the new text', async () => {
    const editor = editorWith(async () => {});
    render(<ToolsPanel agent="team" config={config} control={control} editor={editor} />);
    expect(calls).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: 'Add a toolset to root' }));
    const list = await screen.findByRole('list', { name: 'Toolsets you can add' });
    expect(calls).toEqual(['toolset-types']);
    expect(within(list).queryByRole('button', { name: 'Add shell' })).toBeNull();
    expect(within(list).queryByRole('button', { name: 'Add mcp' })).toBeNull();
    expect(screen.getByRole('list', { name: 'Toolsets that need settings' }).textContent).toContain('openapi');
    fireEvent.click(within(list).getByRole('button', { name: 'Add memory' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('heading').textContent).toBe('Add a memory toolset to root?');
    expect(within(dialog).getByLabelText('Changes').textContent).toContain('+       - type: memory');
    await act(async () => fireEvent.click(within(dialog).getByRole('button', { name: /Apply/ })));
    expect(editor.apply).toHaveBeenCalledWith(TEXT.replace('      - type: shell\n', '      - type: shell\n      - type: memory\n'), 'Added a memory toolset to “team”.');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  test('remove: exactly the chosen toolset; a failed Apply keeps the dialog with the reason', async () => {
    const editor = editorWith(async () => { throw new Error('docker-agent rejected the file; the previous version is back in place.'); });
    render(<ToolsPanel agent="team" config={config} control={control} editor={editor} />);
    fireEvent.click(screen.getByRole('button', { name: 'Remove toolset gh' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByLabelText('Changes').textContent).toMatch(/- {7}- type: mcp/);
    await act(async () => fireEvent.click(within(dialog).getByRole('button', { name: /Remove/ })));
    expect(editor.apply.mock.calls[0]![0]).toBe(TEXT.replace('      - type: mcp\n        name: gh\n        remote:\n          url: https://x.example.test/mcp\n', ''));
    expect((await within(dialog).findByRole('alert')).textContent).toContain('previous version is back');
    expect(screen.getByRole('dialog')).toBeTruthy();
  });

  test('a change the file cannot take safely is refused before any review', async () => {
    const editor = { text: 'agents:\n  root:\n    toolsets: [{type: filesystem}, {type: think}, {type: shell}]\n', apply: vi.fn(async () => {}) };
    render(<ToolsPanel agent="team" config={config} control={control} editor={editor} />);
    fireEvent.click(screen.getByRole('button', { name: 'Remove toolset think' }));
    expect(screen.getByRole('alert', { name: 'Toolset change refused' }).textContent).toMatch(/flow style.*Edit/);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(editor.apply).not.toHaveBeenCalled();
  });

  test('built-in and native agents get no edit controls, only where to change them', () => {
    render(<ToolsPanel agent="team" config={config} control={control} editNote="A built-in agent: to change its toolsets, save a copy with Edit YAML or use Change with builder." />);
    expect(screen.queryByRole('button', { name: /Remove toolset/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Add a toolset/ })).toBeNull();
    expect(screen.getByText(/save a copy with Edit YAML/)).toBeTruthy();
  });
});
