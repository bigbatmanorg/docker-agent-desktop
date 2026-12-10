// @vitest-environment jsdom
// Roadmap 0.8 milestone 24: Settings, Instructions lists every source by layer with its state,
// switches and Open/Edit; the Apply card shows a staged rule with its file and lets the user move it
// to another layer before Apply, which appends it (shared files with the Docker Agent mark).
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const files = new Map<string, string>();
vi.mock('../src/platform/fs.ts', async (orig) => ({
  ...(await orig<typeof import('../src/platform/fs.ts')>()),
  exists: async (p: string) => files.has(p) || [...files.keys()].some((k) => k.startsWith(`${p}/`)),
  readText: async (p: string) => files.get(p) ?? '',
  writeText: async (p: string, t: string) => void files.set(p, t),
  mkdirp: async () => {},
  remove: async (p: string) => {
    for (const k of [...files.keys()]) if (k === p || k.startsWith(`${p}/`)) files.delete(k);
  },
  isDirectory: async () => false,
  list: async () => [],
}));
vi.mock('../src/log.ts', () => ({ log: async () => {} }));
vi.mock('@neutralinojs/lib', () => {
  const fail = new Proxy({}, { get: () => async () => { throw new Error('no native host in tests'); } });
  return { filesystem: fail, os: fail, app: fail, events: fail, init: () => {}, window: fail, computer: fail, clipboard: fail };
});

import { findCandidates, resolveStack, targetFor, LAYERS, type InstructionFs, type LoadedRecord } from '../src/runtime/instructions.ts';
import { useBuilder } from '../src/stores/builder.ts';
import { useInstructions, type InstructionsDeps } from '../src/stores/instructions.ts';
import { useSettings, DEFAULT_SETTINGS } from '../src/stores/settings.ts';
import { ApplyCard } from '../src/ui/chat/ApplyCard.tsx';
import { Instructions } from '../src/ui/setup/Instructions.tsx';

const g = globalThis as { NL_OS?: string };
const places = { userHome: '/u', appHome: '/u/.docker-agent-desktop', folder: '/u/code/app' };
const fsFor: InstructionFs = { size: async (p) => (files.has(p) ? files.get(p)!.length : null), readText: async (p) => files.get(p)! };

let record: LoadedRecord | null;
const opened: string[] = [];
const writes: string[] = [];
const switchSaves: Record<string, boolean>[] = [];

function deps(): InstructionsDeps {
  return {
    load: async (folder) => ({ stack: await resolveStack(await findCandidates({ ...places, folder }, fsFor, false), useSettings.getState().settings.instructionSources, fsFor, false), record }),
    open: async (p) => void opened.push(p),
    read: async (p) => files.get(p) ?? '',
    write: async (p, t) => (files.set(p, t), writes.push(p), 'done'),
    setSwitches: async (next) => {
      switchSaves.push(next);
      useSettings.setState({ settings: { ...useSettings.getState().settings, instructionSources: next } });
      return 'done';
    },
  };
}

beforeEach(() => {
  g.NL_OS = 'Linux';
  files.clear();
  opened.length = 0;
  writes.length = 0;
  switchSaves.length = 0;
  files.set('/u/.claude/CLAUDE.md', '- Use tabs.\n');
  files.set('/u/code/app/AGENTS.md', '- Use tabs.\n'); // a copy: left out
  files.set('/u/code/app/GEMINI.md', 'Gemini only.\n');
  record = { at: '2026-12-04T10:00:00Z', loaded: [{ id: 'claude', path: '/u/.claude/CLAUDE.md' }], skipped: [] };
  useSettings.setState({ settings: { ...DEFAULT_SETTINGS, instructionSources: { codex: false } } });
  useInstructions.setState({ stack: [], record: null, error: null, folder: null });
  useInstructions.getState().setDeps(deps());
});
afterEach(() => {
  cleanup();
  delete g.NL_OS;
});

const row = (path: string) => screen.getByRole('listitem', { name: path });

describe('Settings, Instructions', () => {
  test('lists the layers in order with each file\'s state', async () => {
    render(<Instructions folder="/u/code/app" />);
    await screen.findByRole('listitem', { name: '/u/.claude/CLAUDE.md' });
    expect(screen.getAllByRole('group').map((g) => g.getAttribute('aria-label'))).toEqual(LAYERS.map((l) => l.label));
    expect(within(row('/u/.claude/CLAUDE.md')).getByText('loaded')).toBeTruthy();
    expect(within(row('/u/code/app/AGENTS.md')).getByText('left out')).toBeTruthy();
    expect(within(row('/u/code/app/AGENTS.md')).getByText('same text as /u/.claude/CLAUDE.md')).toBeTruthy();
    // Loaded at the last start, but the hook did not load it on the last turn.
    expect(within(row('/u/code/app/GEMINI.md')).getByText('not loaded on the last turn')).toBeTruthy();
    expect(within(row('/u/.codex/AGENTS.md')).getByText('off')).toBeTruthy();
    expect(within(row('/u/.docker-agent-desktop/AGENTS.md')).getByText('no file')).toBeTruthy();
    // The state is said once (no note repeating it).
    expect(within(row('/u/.docker-agent-desktop/AGENTS.md')).getAllByText('no file')).toHaveLength(1);
    expect(screen.getByLabelText('Last turn').textContent).toContain('1 file loaded');
  });

  test('without a folder only the first two layers show', async () => {
    render(<Instructions folder={null} />);
    await screen.findByRole('listitem', { name: '/u/.claude/CLAUDE.md' });
    expect(screen.getAllByRole('group').map((g) => g.getAttribute('aria-label'))).toEqual(['Everywhere', 'Docker Agent everywhere']);
    expect(screen.getByText(/Open a chat to see the files of its folder/)).toBeTruthy();
  });

  test('a switch turns a source off and on; Open opens an existing file', async () => {
    render(<Instructions folder="/u/code/app" />);
    const sw = await screen.findByRole('switch', { name: 'Use /u/.claude/CLAUDE.md' });
    expect((sw as HTMLInputElement).checked).toBe(true);
    await act(async () => fireEvent.click(sw));
    expect(switchSaves.at(-1)).toEqual({ codex: false, claude: false });
    await waitFor(() => expect(within(row('/u/.claude/CLAUDE.md')).getByText('off')).toBeTruthy());
    await act(async () => fireEvent.click(screen.getByRole('switch', { name: 'Use /u/.codex/AGENTS.md' })));
    expect(switchSaves.at(-1)).toEqual({ claude: false });
    fireEvent.click(screen.getByRole('button', { name: 'Open /u/code/app/GEMINI.md' }));
    expect(opened).toEqual(['/u/code/app/GEMINI.md']);
    // A missing file that is on has no switch and no Open.
    expect(screen.queryByRole('switch', { name: 'Use /u/.gemini/GEMINI.md' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Open /u/.gemini/GEMINI.md' })).toBeNull();
  });

  test('Docker Agent\'s own files are created and edited here; shared files have no Edit', async () => {
    render(<Instructions folder="/u/code/app" />);
    const create = await screen.findByRole('button', { name: 'Edit /u/code/app/.docker-agent-desktop/AGENTS.md' });
    expect(create.textContent).toBe('Create');
    expect(screen.queryByRole('button', { name: 'Edit /u/.claude/CLAUDE.md' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Edit /u/code/app/AGENTS.md' })).toBeNull();
    fireEvent.click(create);
    const area = await screen.findByRole('textbox', { name: 'Text of /u/code/app/.docker-agent-desktop/AGENTS.md' });
    expect((area as HTMLTextAreaElement).value).toBe('');
    fireEvent.change(area, { target: { value: '- Answer in English.\n' } });
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Save' })));
    expect(writes).toEqual(['/u/code/app/.docker-agent-desktop/AGENTS.md']);
    expect(files.get('/u/code/app/.docker-agent-desktop/AGENTS.md')).toBe('- Answer in English.\n');
    // In the stack now; the hook loads it from the next turn on.
    await waitFor(() => expect(within(row('/u/code/app/.docker-agent-desktop/AGENTS.md')).getByText('not loaded on the last turn')).toBeTruthy());
    expect(screen.getByRole('button', { name: 'Edit /u/code/app/.docker-agent-desktop/AGENTS.md' }).textContent).toBe('Edit');
  });
});

describe('the Apply card with a staged rule', () => {
  const P = '/p/builder-1/pending';
  beforeEach(async () => {
    files.set(`${P}/files/instruction-rule-0a1b2c3d.txt`, 'Answer in English.\n');
    files.set(`${P}/manifest.json`, JSON.stringify({ changes: [{ kind: 'instruction', name: 'rule-0a1b2c3d', layer: 'desktop-project', file: 'instruction-rule-0a1b2c3d.txt', summary: 'You asked for English' }], secrets: [] }));
    const stack = await resolveStack(await findCandidates(places, fsFor, false), {}, fsFor, false);
    useBuilder.setState({ pending: {}, busy: {} });
    useBuilder.getState().setDeps({
      where: async () => ({
        pendingDir: P,
        places: { home: '/u/.docker-agent-desktop', folder: '/u/code/app', userHome: '/u', staged: [], instructionTargets: Object.fromEntries(LAYERS.map((l) => [l.id, targetFor(l.id, stack, places)])) },
      }),
      saveKeys: async () => {},
      restart: async () => null,
    });
  });

  test('shows the rule with its file; moving it to "This project" appends to the shared file with the mark on Apply', async () => {
    await act(async () => useBuilder.getState().refresh('/f'));
    render(<ApplyCard folder="/f" />);
    expect(screen.getByText('1 staged change')).toBeTruthy();
    expect(screen.getByText('Rule')).toBeTruthy();
    expect(screen.getByText('· /u/code/app/.docker-agent-desktop/AGENTS.md')).toBeTruthy();
    expect(screen.getByText('— You asked for English')).toBeTruthy();
    const where = screen.getByRole('combobox', { name: 'Where to save rule-0a1b2c3d' }) as HTMLSelectElement;
    expect(where.value).toBe('desktop-project');
    await act(async () => fireEvent.change(where, { target: { value: 'project' } }));
    await waitFor(() => expect(screen.getByText('· /u/code/app/AGENTS.md')).toBeTruthy());
    expect(JSON.parse(files.get(`${P}/manifest.json`)!).changes[0].layer).toBe('project');
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Apply' })));
    expect(files.get('/u/code/app/AGENTS.md')).toBe('- Use tabs.\n\n<!-- added by Docker Agent -->\nAnswer in English.\n');
    expect(files.has('/u/code/app/.docker-agent-desktop/AGENTS.md')).toBe(false);
  });

  test('Discard writes nothing', async () => {
    await act(async () => useBuilder.getState().refresh('/f'));
    render(<ApplyCard folder="/f" />);
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Discard' })));
    expect(files.has('/u/code/app/.docker-agent-desktop/AGENTS.md')).toBe(false);
    expect(files.get('/u/code/app/AGENTS.md')).toBe('- Use tabs.\n');
    expect(screen.queryByText('1 staged change')).toBeNull();
  });
});

describe('GUI findings', () => {
  test('F2: Save of a new file stays off while its text is empty', async () => {
    render(<Instructions folder="/u/code/app" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Edit /u/.docker-agent-desktop/AGENTS.md' }));
    const area = await screen.findByRole('textbox', { name: 'Text of /u/.docker-agent-desktop/AGENTS.md' });
    expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(area, { target: { value: '  \n' } });
    expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(area, { target: { value: 'Be brief.' } });
    expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(false);
  });

  test('F1: the Apply card keeps a rule\'s long path on one line (the full path in its title)', async () => {
    const P = '/p/builder-1/pending';
    const long = '/u/code/a very long folder name that would wrap the card/and deeper still/.docker-agent-desktop/AGENTS.md';
    files.set(`${P}/files/r.txt`, 'x\n');
    files.set(`${P}/manifest.json`, JSON.stringify({ changes: [{ kind: 'instruction', name: 'rule-0a1b2c3d', layer: 'desktop-project', file: 'r.txt' }], secrets: [] }));
    useBuilder.setState({ pending: {}, busy: {} });
    useBuilder.getState().setDeps({
      where: async () => ({ pendingDir: P, places: { home: '/h', folder: '/f', userHome: '/u', staged: [], instructionTargets: { 'desktop-project': long } } }),
      saveKeys: async () => {}, restart: async () => null,
    });
    await act(async () => useBuilder.getState().refresh('/f'));
    render(<ApplyCard folder="/f" />);
    const where = screen.getByTitle(long);
    expect(where.className).toContain('truncate');
  });
});
