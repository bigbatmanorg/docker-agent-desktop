// @vitest-environment jsdom
// Roadmap 0.5 milestone 10: the Files and Changes tabs of the file browser.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const tree: Record<string, { name: string; dir?: boolean; bytes?: Uint8Array }[]> = {};
const enc = (s: string) => new TextEncoder().encode(s);
vi.mock('../src/platform/fs.ts', async (orig) => {
  const real = await orig<typeof import('../src/platform/fs.ts')>();
  const find = (p: string) => {
    const i = p.lastIndexOf('/');
    return tree[p.slice(0, i)]?.find((e) => e.name === p.slice(i + 1));
  };
  return {
    ...real,
    list: async (dir: string) => (tree[dir] ?? []).map((e) => ({ name: e.name, path: `${dir}/${e.name}`, isFile: !e.dir, isDirectory: !!e.dir })),
    fileSize: async (p: string) => find(p)?.bytes?.length ?? 0,
    readBytes: async (p: string) => find(p)?.bytes ?? new Uint8Array(),
  };
});
const opened: [string, string][] = [];
const diffs: Record<string, unknown>[] = [];
vi.mock('../src/runtime/agent-ops.ts', async (orig) => {
  const real = await orig<typeof import('../src/runtime/agent-ops.ts')>();
  return {
    ...real,
    gitIgnored: async () => ['node_modules/', 'run.log'],
    gitDiff: async (_b: string, _d: string, f: Record<string, unknown>) => {
      diffs.push(f);
      if (f.path === 'pic.bin') return { diff: 'diff --git a/pic.bin b/pic.bin\nBinary files a/pic.bin and b/pic.bin differ\n', truncated: false };
      return { diff: 'diff --git a/a.txt b/a.txt\n--- a/a.txt\n+++ b/a.txt\n@@ -1,2 +1,2 @@\n one\r\n-two\r\n+TWO\r\n', truncated: true };
    },
    openInFolder: async (_b: string, path: string, root: string) => void opened.push([path, root]),
  };
});
vi.mock('@neutralinojs/lib', () => {
  const fail = new Proxy({}, { get: () => async () => { throw new Error('no native host in tests'); } });
  return { filesystem: fail, os: fail, app: fail, events: fail, init: () => {}, window: fail, computer: fail, clipboard: fail };
});

import { useAgents } from '../src/stores/agents.ts';
import { useConversations } from '../src/stores/conversations.ts';
import { FilesDialog, openFiles } from '../src/ui/FilesDialog.tsx';
import { ConfirmHost } from '../src/ui/kit/confirm.tsx';

const F = '/work/my folder';
beforeEach(() => {
  Object.assign(window, { NL_OS: 'Linux' });
  for (const k of Object.keys(tree)) delete tree[k];
  tree[F] = [
    { name: '.git', dir: true },
    { name: 'node_modules', dir: true },
    { name: 'src', dir: true },
    { name: 'README.md', bytes: enc('# Title\n\nSome *text*.\n') },
    { name: 'run.log', bytes: enc('x') },
    { name: 'pic.bin', bytes: new Uint8Array([0, 1, 2]) },
  ];
  tree[`${F}/src`] = [{ name: 'main.go', bytes: enc('package main\r\n\r\nfunc main() {}\r\n') }];
  opened.length = 0;
  diffs.length = 0;
  useAgents.setState({ app: { home: '/h', bridge: '/b', runtime: '/r' } } as never);
  useConversations.setState({
    folders: { [F]: { sessions: [], sessionsError: null, chats: {}, changes: [{ path: 'a.txt', status: 'M', added: 1, removed: 1 }, { path: 'pic.bin', status: 'M', added: null, removed: null }, { path: 'new.txt', status: 'R', oldPath: 'old.txt', added: 0, removed: 0 }] } },
    refreshChanges: async () => {},
  } as never);
});
afterEach(cleanup);

const names = () => screen.getAllByRole('treeitem').map((e) => e.getAttribute('aria-label'));

describe('Files', () => {
  test('dot and ignored entries are hidden until asked for; folders open lazily', async () => {
    render(<FilesDialog />);
    act(() => openFiles(F));
    await waitFor(() => expect(names()).toEqual(['src', 'pic.bin', 'README.md']));
    fireEvent.click(screen.getByLabelText('Show hidden and ignored'));
    await waitFor(() => expect(names()).toEqual(['.git', 'node_modules', 'src', 'pic.bin', 'README.md', 'run.log']));
    fireEvent.click(screen.getByRole('treeitem', { name: 'src' }));
    await waitFor(() => expect(names()).toContain('main.go'));
  });
  test('previews: text with CRLF, Markdown rendered, binary not shown; Open in editor asks and passes the folder', async () => {
    render(<><FilesDialog /><ConfirmHost /></>);
    act(() => openFiles(F));
    fireEvent.click(await screen.findByRole('treeitem', { name: 'src' }));
    fireEvent.click(await screen.findByRole('treeitem', { name: 'main.go' }));
    await waitFor(() => expect(screen.getByLabelText('File content').textContent).toContain('func main() {}'));
    expect(screen.getByLabelText('Preview of src/main.go').textContent).toContain('CRLF');
    fireEvent.click(screen.getByRole('treeitem', { name: 'README.md' }));
    await waitFor(() => expect(within(screen.getByLabelText('File content')).getByRole('heading', { name: 'Title' })).toBeTruthy());
    fireEvent.click(screen.getByRole('treeitem', { name: 'pic.bin' }));
    await waitFor(() => expect(screen.getByLabelText('File content').textContent).toMatch(/binary file/));
    fireEvent.click(screen.getByRole('button', { name: /Open in editor/ }));
    await act(async () => fireEvent.click(await screen.findByRole('button', { name: 'Open' })));
    expect(opened).toEqual([[`${F}/pic.bin`, F]]);
    fireEvent.click(screen.getByRole('button', { name: /Reveal/ }));
    await waitFor(() => expect(opened[1]).toEqual([F, F]));
  });
});

describe('Changes', () => {
  test('opened on one file: its diff with line numbers, CRLF and the 1 MB note; binary; a rename sends both paths', async () => {
    render(<FilesDialog />);
    act(() => openFiles(F, { change: 'a.txt' }));
    await waitFor(() => expect(screen.getByLabelText('Diff').textContent).toContain('TWO'));
    const rows = within(screen.getByLabelText('Diff')).getAllByRole('row').map((r) => r.textContent);
    expect(rows).toEqual(['@@ -1,2 +1,2 @@', '11one', '2-two', '2+TWO']);
    expect(screen.getByText(/cut at 1 MB/)).toBeTruthy();
    expect(screen.getByText(/modified · CRLF/)).toBeTruthy();
    fireEvent.click(screen.getByRole('option', { name: 'Diff of pic.bin' }));
    await waitFor(() => expect(screen.getByLabelText('Diff').textContent).toMatch(/binary file/));
    fireEvent.click(screen.getByRole('option', { name: 'Diff of new.txt' }));
    await waitFor(() => expect(diffs.at(-1)).toEqual({ path: 'new.txt', oldPath: 'old.txt', untracked: false }));
  });
});
