// @vitest-environment jsdom
// Roadmap 0.8 milestones 16 and 17: the Apply card shows the builder's staged changes with their
// diff and the keys they need; Apply writes the files, saves the keys and restarts; a rejected agent
// file puts everything back; Discard empties the staged changes.
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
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

import { useBuilder } from '../src/stores/builder.ts';
import { ApplyCard } from '../src/ui/chat/ApplyCard.tsx';

const P = '/p/builder-1/pending';
const AGENT = '/h/agents/notes.yaml';
let restartResult: string | null = null;
const restarts: string[] = [];
const saved: { name: string; value: string }[][] = [];

beforeEach(() => {
  files.clear();
  restarts.length = 0;
  saved.length = 0;
  restartResult = null;
  files.set(AGENT, 'agents:\n  root:\n    description: old\n');
  files.set(`${P}/files/agent-notes.txt`, 'agents:\n  root:\n    description: new\n');
  files.set(`${P}/files/skill-howto.txt`, '---\nname: howto\ndescription: d\n---\n');
  files.set(`${P}/manifest.json`, JSON.stringify({
    changes: [
      { kind: 'agent', name: 'notes', layer: 'global', file: 'agent-notes.txt', summary: 'Better description' },
      { kind: 'skill', name: 'howto', layer: 'folder', file: 'skill-howto.txt' },
    ],
    secrets: [{ name: 'NOTES_KEY', purpose: 'Notes service' }],
  }));
  useBuilder.setState({ pending: {}, busy: {} });
  useBuilder.getState().setDeps({
    where: async () => ({ pendingDir: P, places: { home: '/h', folder: '/f', userHome: '/u', staged: [] } }),
    saveKeys: async (k) => void saved.push(k),
    restart: async (_f, reason) => (restarts.push(reason), restartResult),
  });
});
afterEach(cleanup);

async function show() {
  await act(() => useBuilder.getState().refresh('/f'));
  render(<ApplyCard folder="/f" />);
}

describe('ApplyCard', () => {
  test('lists the changes with a diff and asks for the key', async () => {
    await show();
    expect(screen.getByText('2 staged changes')).toBeTruthy();
    expect(screen.getByText('Agent notes')).toBeTruthy();
    expect(screen.getByText('change')).toBeTruthy();
    expect(screen.getByText('new')).toBeTruthy();
    fireEvent.click(screen.getByText('Agent notes'));
    const diff = screen.getByLabelText('Changes of notes').textContent!;
    expect(diff).toContain('-     description: old');
    expect(diff).toContain('+     description: new');
    expect(screen.getByLabelText('NOTES_KEY').getAttribute('type')).toBe('password');
  });

  test('Apply needs the key, then writes, saves the key and restarts', async () => {
    await show();
    fireEvent.click(screen.getByText('Apply'));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Type NOTES_KEY first'));
    expect(files.get(AGENT)).toContain('old');
    fireEvent.change(screen.getByLabelText('NOTES_KEY'), { target: { value: 'k-123' } });
    fireEvent.click(screen.getByText('Apply'));
    await waitFor(() => expect(screen.queryByLabelText('Staged changes')).toBeNull());
    expect(files.get(AGENT)).toContain('new');
    expect(files.get('/f/.agents/skills/howto/SKILL.md')).toContain('howto');
    expect(saved).toEqual([[{ name: 'NOTES_KEY', value: 'k-123' }]]);
    expect(restarts).toHaveLength(1);
    expect(files.has(`${P}/manifest.json`)).toBe(false);
  });

  test('a rejected agent file puts every change back', async () => {
    restartResult = 'The agent file notes.yaml is invalid';
    await show();
    fireEvent.change(screen.getByLabelText('NOTES_KEY'), { target: { value: 'k' } });
    fireEvent.click(screen.getByText('Apply'));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('taken back'));
    expect(files.get(AGENT)).toContain('old');
    expect(files.has('/f/.agents/skills/howto/SKILL.md')).toBe(false);
    expect(restarts).toHaveLength(2);
    expect(files.has(`${P}/manifest.json`)).toBe(true);
  });

  test('Discard empties the staged changes', async () => {
    await show();
    fireEvent.click(screen.getByText('Discard'));
    await waitFor(() => expect(screen.queryByLabelText('Staged changes')).toBeNull());
    expect(files.has(`${P}/manifest.json`)).toBe(false);
    expect(files.get(AGENT)).toContain('old');
  });
});

describe('a staged skill folder (1.1 M5)', () => {
  test('the card names it, where it goes, and lists its files with SKILL.md', () => {
    useBuilder.setState({ pending: { '/f': { problems: [], secrets: [], items: [{
      change: { kind: 'skill-folder', name: 'pdf-tools', layer: 'user', file: 'skilldir-pdf-tools', summary: 'adds PDF tools' },
      target: '/u/.agents/skills/pdf-tools', before: null, after: '---\ndescription: PDFs\n---\n',
      tree: { dir: `${P}/files/skilldir-pdf-tools`, files: ['SKILL.md', 'references/guide.md', 'scripts/extract.py'] },
    }] } } });
    render(<ApplyCard folder="/f" />);
    expect(screen.getByText('Skill folder pdf-tools')).toBeTruthy();
    expect(screen.getByText('· all folders')).toBeTruthy();
    expect(screen.getByText('new')).toBeTruthy();
    fireEvent.click(screen.getByText('Skill folder pdf-tools'));
    const list = screen.getByLabelText('Files of pdf-tools');
    expect([...list.querySelectorAll('li')].map((l) => l.textContent)).toEqual(['SKILL.md', 'references/guide.md', 'scripts/extract.py']);
    expect(screen.getByText(/3 files into \/u\/\.agents\/skills\/pdf-tools; nothing in them is run/)).toBeTruthy();
    expect(screen.getByLabelText('Changes of pdf-tools').textContent).toContain('description: PDFs');
  });
});
