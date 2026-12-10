// @vitest-environment jsdom
// Roadmap 0.5 milestone 13: the compact activity view's components (docs/ACTIVITY-VIEW.md). The
// numbers are the cases of the roadmap's "Done when" list.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

vi.mock('@neutralinojs/lib', () => {
  const fail = new Proxy({}, { get: () => async () => { throw new Error('no native host in tests'); } });
  return { filesystem: fail, os: fail, app: fail, events: fail, init: () => {}, window: fail, computer: fail, clipboard: fail };
});

import { foldTurns, projectActivity, type Row } from '../src/client/activity.ts';
import type { TimelineItem, ToolStatus } from '../src/client/reducer.ts';
import { useActivityView } from '../src/stores/activity-view.ts';
import { useConversations } from '../src/stores/conversations.ts';
import { useSettings } from '../src/stores/settings.ts';
import { ActivityProvider, COLLAPSE_MS, CompactRow, HOLD_MS, ViewMenu } from '../src/ui/chat/ActivityView.tsx';
import { TooltipProvider } from '../src/ui/kit/menu.tsx';

let seq = 0;
const base = () => ({ id: `r1-${++seq}`, sessionId: 's', attribution: 'explicit' as const, agent: 'root', receivedAt: 1000 * seq });
const user = (): TimelineItem => ({ ...base(), kind: 'user', text: 'go', parts: null, messageId: null, position: null }) as TimelineItem;
const tool = (name: string, path: string, status: ToolStatus = 'done', extra: Record<string, unknown> = {}): TimelineItem =>
  ({ ...base(), kind: 'tool', toolCallId: `c${seq}`, name, category: null, definition: null, argsText: '{}', args: { path }, argsValid: true, output: '', outputTruncated: false, response: 'ok', result: undefined, isError: status === 'error', status, confirmationMetadata: null, blockedMessage: null, ...extra }) as TimelineItem;
const say = (text: string): TimelineItem => ({ ...base(), kind: 'assistant', messageId: `m${seq}`, text, reasoning: '', done: true }) as TimelineItem;

function View({ rows, chat = 'chat1', active = false, collapse = true }: { rows: Row[]; chat?: string; active?: boolean; collapse?: boolean }) {
  return (
    <TooltipProvider>
      <ActivityProvider value={{ chatId: chat, groups: new Map(), active, collapse }}>
        {rows.map((r) => <CompactRow key={r.key} row={r} />)}
      </ActivityProvider>
    </TooltipProvider>
  );
}

const ITEMS = () => {
  const u = user();
  const r1 = tool('read_file', 'a');
  const r2 = tool('read_file', 'b');
  const sh = tool('shell', 'x', 'running');
  return { u, r1, r2, sh };
};

beforeEach(() => {
  useActivityView.setState({ expanded: {} });
  useConversations.setState({ open: {} });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('compact activity view', () => {
  test('(14) settle → hold the last label → collapse; a new member during the hold cancels it', () => {
    vi.useFakeTimers();
    const { u, r1, r2, sh } = ITEMS();
    const live = projectActivity([u, r1, r2, sh], { active: true });
    const { rerender } = render(<View rows={live} active />);
    expect(screen.getByRole('button', { name: /Running a command…/ })).toBeTruthy();
    const done = { ...sh, status: 'done' } as TimelineItem;
    rerender(<View rows={projectActivity([u, r1, r2, done], { active: true })} active />);
    // Hold: the finished subgroup's label.
    expect(screen.getByRole('button', { name: 'Ran 1 command' })).toBeTruthy();
    act(() => void vi.advanceTimersByTime(HOLD_MS - 100));
    // A new member arrives during the hold: live again, no collapse.
    const sh2 = tool('shell', 'y', 'running');
    rerender(<View rows={projectActivity([u, r1, r2, done, sh2], { active: true })} active />);
    act(() => void vi.advanceTimersByTime(500));
    expect(screen.getByRole('button', { name: /Running a command…/ })).toBeTruthy();
    const done2 = { ...sh2, status: 'done' } as TimelineItem;
    rerender(<View rows={projectActivity([u, r1, r2, done, done2], { active: true })} active />);
    act(() => void vi.advanceTimersByTime(HOLD_MS + COLLAPSE_MS + 10));
    const header = screen.getByRole('button', { name: '4 tools used' });
    expect(header.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByRole('button', { name: /shell/ })).toBeNull();
  });

  test('(15) manual open stays open while members change; manual close stays closed', () => {
    const { u, r1, r2, sh } = ITEMS();
    const { rerender } = render(<View rows={projectActivity([u, r1, r2, sh], { active: true })} active />);
    fireEvent.click(screen.getByRole('button', { name: /Running a command…/ }));
    rerender(<View rows={projectActivity([u, r1, r2, { ...sh, status: 'done' } as TimelineItem, tool('read_file', 'c', 'running')], { active: true })} active />);
    const header = screen.getAllByRole('button').find((b) => b.getAttribute('aria-expanded') === 'true')!;
    expect(header).toBeTruthy();
    // Open a member: its subgroup and group are stored as open too.
    fireEvent.click(screen.getByRole('button', { name: /^shell x/ }));
    expect(Object.values(useActivityView.getState().expanded.chat1!).filter(Boolean).length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText('Arguments')).toBeTruthy();
    // Close the group: it stays closed when everything settles.
    fireEvent.click(header);
    rerender(<View rows={projectActivity([u, r1, r2, { ...sh, status: 'done' } as TimelineItem, tool('read_file', 'c')], { active: false })} />);
    expect(screen.getAllByRole('button')[0]!.getAttribute('aria-expanded')).toBe('false');
  });

  test('(16) open state survives unmount and remount and is separate per chat', () => {
    const { u, r1, r2 } = ITEMS();
    const rows = projectActivity([u, r1, r2, tool('shell', 'z')], { active: false });
    const first = render(<View rows={rows} />);
    fireEvent.click(screen.getByRole('button', { name: '3 tools used' }));
    first.unmount();
    render(<View rows={rows} />);
    expect(screen.getByRole('button', { name: '3 tools used' }).getAttribute('aria-expanded')).toBe('true');
    cleanup();
    render(<View rows={rows} chat="chat2" />);
    expect(screen.getByRole('button', { name: '3 tools used' }).getAttribute('aria-expanded')).toBe('false');
  });

  test('(20) a chat that leaves the window loses its state; others keep theirs', () => {
    useConversations.setState({ open: { chat1: {} as never, chat2: {} as never } });
    useActivityView.getState().set('chat1', ['g:x'], true);
    useActivityView.getState().set('chat2', ['g:y'], true);
    useConversations.setState({ open: { chat2: {} as never } });
    expect(useActivityView.getState().expanded).toEqual({ chat2: { 'g:y': true } });
  });

  test('(21) the View menu saves chatView only; chat data is untouched', async () => {
    const update = vi.fn(async (p: unknown) => {
      const patch = typeof p === 'function' ? (p as (c: unknown) => object)(useSettings.getState().settings) : p;
      return { ...useSettings.getState().settings, ...(patch as object) };
    });
    useSettings.setState({ update } as never);
    const before = useConversations.getState().open;
    render(<ViewMenu />);
    fireEvent.pointerDown(screen.getByRole('button', { name: 'View' }), { button: 0, ctrlKey: false });
    fireEvent.click(await screen.findByRole('menuitemradio', { name: /Detailed/ }));
    expect(update).toHaveBeenCalledTimes(1);
    const patch = (update.mock.calls[0]![0] as (c: unknown) => object)(useSettings.getState().settings);
    expect(patch).toEqual({ chatView: { mode: 'detailed', collapse: true, foldTurns: false } });
    expect(useConversations.getState().open).toBe(before);
  });

  test('(22) fold on: the finished turn is one line that opens; the final text stays', () => {
    const items = [user(), tool('read_file', 'a'), tool('shell', 'b'), say('Middle.'), tool('read_file', 'c'), say('Final.')];
    const rows = foldTurns(projectActivity(items, { active: false }), { active: false });
    render(<View rows={rows} />);
    const fold = screen.getByRole('button', { name: /^Worked for / });
    expect(fold.getAttribute('aria-expanded')).toBe('false');
    expect(screen.getByText('Final.')).toBeTruthy();
    expect(screen.queryByText('Middle.')).toBeNull();
    fireEvent.click(fold);
    expect(screen.getByText('Middle.')).toBeTruthy();
  });

  test('(28) disclosures are buttons with aria-expanded and the full label; icons hidden; failures and approvals shown when collapsed', () => {
    const u = user();
    const rows = projectActivity([u, tool('read_file', 'a'), tool('shell', 'x', 'done', { response: 'Error executing command: exit status 3' }), tool('write_file', 'w', 'awaiting-approval')], { active: true });
    const { container } = render(<View rows={rows} active />);
    const header = screen.getByRole('button', { name: /Creating 1 file…/ });
    expect(header.tagName).toBe('BUTTON');
    expect(header.getAttribute('aria-expanded')).toBe('false');
    expect(screen.getByText('Waiting for approval')).toBeTruthy();
    expect(container.querySelectorAll('svg:not([aria-hidden])').length).toBe(0);
    expect(container.innerHTML).toContain('motion-reduce:');
    cleanup();
    const settled = projectActivity([u, tool('read_file', 'a'), tool('shell', 'x', 'done', { response: 'Error executing command: exit status 3' })], { active: false });
    render(<View rows={settled} />);
    expect(screen.getByRole('button', { name: '2 tools used · 1 failed' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '2 tools used · 1 failed' }));
    // The failed call is pre-opened.
    expect(screen.getByText('Error executing command: exit status 3')).toBeTruthy();
    // Its own line says failed too, not the stored "done".
    expect(screen.getByRole('button', { name: 'shell x, failed' })).toBeTruthy();
  });

  test('one call is its own line; one subgroup has no outer header', () => {
    render(<View rows={projectActivity([user(), tool('read_file', 'only')], { active: false })} />);
    expect(screen.getByRole('button', { name: /^read_file only/ })).toBeTruthy();
    cleanup();
    render(<View rows={projectActivity([user(), tool('read_file', 'a'), tool('read_file', 'b')], { active: false })} />);
    const buttons = screen.getAllByRole('button');
    expect(buttons.map((b) => b.getAttribute('aria-label'))).toEqual(['Read 2 files']);
  });
});
