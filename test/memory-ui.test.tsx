// @vitest-environment jsdom
// Roadmap 0.5 milestone 4: memory calls in the timeline ("Remembered: …"), the delete_memory
// approval card, and the memory list on the Agents screen.
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
vi.mock('@neutralinojs/lib', () => {
  const fail = new Proxy({}, { get: () => async () => { throw new Error('no native host in tests'); } });
  return { filesystem: fail, os: fail, app: fail, events: fail, init: () => {}, window: fail, computer: fail, clipboard: fail };
});
import type { PendingApproval, TimelineItem } from '../src/client/reducer.ts';
import { memorySummary, useMemory, type MemoryEntry, type MemoryRequest } from '../src/runtime/memory.ts';
import { MemoryNavItem, MemoryPanel } from '../src/ui/agents/MemoryPanel.tsx';
import { ApprovalPanel } from '../src/ui/chat/ApprovalPanel.tsx';
import { TimelineRow } from '../src/ui/chat/TimelineItems.tsx';
import { ConfirmHost } from '../src/ui/kit/confirm.tsx';
import { TooltipProvider } from '../src/ui/kit/menu.tsx';

let store: MemoryEntry[];
const runner = vi.fn(async (req: MemoryRequest): Promise<MemoryEntry[]> => {
  if (req.op === 'delete') {
    if (!store.some((e) => e.id === req.id)) throw new Error(`no memory with the id "${req.id}"`);
    store = store.filter((e) => e.id !== req.id);
    return [];
  }
  return [...store];
});

beforeEach(() => {
  store = [
    { id: 'm2', createdAt: '2026-12-03T10:00:00Z', memory: 'uses Debian', category: 'environment' },
    { id: 'm1', createdAt: '2026-12-01T10:00:00Z', memory: 'favourite editor is Helix', category: 'preference' },
  ];
  runner.mockClear();
  useMemory.setState({ db: '/home/memory/memory.db', runner, entries: null, error: null, loading: false });
});
afterEach(cleanup);

describe('memorySummary', () => {
  test('every memory tool; others are not memory', () => {
    expect(memorySummary('add_memory', { memory: 'likes tea', category: 'preference' })).toBe('Remembered: likes tea (preference)');
    expect(memorySummary('add_memory', { memory: 'likes tea' })).toBe('Remembered: likes tea');
    expect(memorySummary('update_memory', { id: 'x', memory: 'likes coffee' })).toBe('Updated memory: likes coffee');
    expect(memorySummary('search_memories', { query: 'editor' })).toBe('Searched memory: editor');
    expect(memorySummary('get_memories', {})).toBe('Read all memories');
    expect(memorySummary('delete_memory', { id: 'm1' }, store)).toBe('Forget memory: favourite editor is Helix (preference)');
    expect(memorySummary('delete_memory', { id: 'zz' }, store)).toBe('Forget memory zz');
    expect(memorySummary('read_file', { path: 'x' })).toBeNull();
  });
});

const toolItem = (p: Partial<Extract<TimelineItem, { kind: 'tool' }>>): TimelineItem => ({
  id: 't1', sessionId: 's1', attribution: 'main' as never, agent: 'root', receivedAt: 0, kind: 'tool', toolCallId: 'c1', name: 'add_memory', category: null,
  definition: null, argsText: '', args: { memory: 'favourite editor is Helix', category: 'preference' }, argsValid: true, output: '', outputTruncated: false,
  response: 'Memory added', result: null, isError: false, status: 'done', confirmationMetadata: null, blockedMessage: null, ...p,
});

describe('timeline', () => {
  test('a saved memory shows as one compact "Remembered: …" line', () => {
    render(<TooltipProvider><TimelineRow item={toolItem({})} sessionId="s1" /></TooltipProvider>);
    expect(screen.getByText('Remembered: favourite editor is Helix (preference)')).toBeTruthy();
    expect(screen.queryByText('add_memory')).toBeNull();
  });
  test('the delete_memory approval card shows the entry that would be deleted', async () => {
    const approval = { toolName: 'delete_memory', sessionId: 's1', args: { id: 'm1' }, argsText: '{"id":"m1"}', argsValid: true, agent: 'root' } as unknown as PendingApproval;
    render(<ApprovalPanel sessionId="s1" approval={approval} />);
    expect(await screen.findByText('Forget memory: favourite editor is Helix (preference)')).toBeTruthy();
    expect(runner).toHaveBeenCalledWith({ db: '/home/memory/memory.db', op: 'list' });
  });
});

describe('memory on the Agents screen', () => {
  test('"Memory (N entries)" and the entries newest first; Delete asks and deletes through the helper', async () => {
    render(<><MemoryNavItem active={false} onClick={() => {}} /><MemoryPanel /><ConfirmHost /></>);
    expect((await screen.findAllByText('Memory (2 entries)')).length).toBe(2);
    const items = await screen.findAllByRole('listitem');
    expect(items.map((li) => li.getAttribute('aria-label'))).toEqual(['Memory uses Debian', 'Memory favourite editor is Helix']);
    fireEvent.click(screen.getByLabelText('Delete memory favourite editor is Helix'));
    fireEvent.click(await screen.findByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(runner).toHaveBeenCalledWith({ db: '/home/memory/memory.db', op: 'delete', id: 'm1' }));
    await waitFor(() => expect(screen.queryByText('favourite editor is Helix')).toBeNull());
    expect(screen.getAllByText('Memory (1 entry)').length).toBe(2);
  });
  test('an error from the helper is shown', async () => {
    runner.mockRejectedValueOnce(new Error('the memory file is in use by a running agent; try again in a moment'));
    render(<MemoryPanel />);
    expect((await screen.findByRole('alert')).textContent).toMatch(/in use by a running agent/);
  });
});
