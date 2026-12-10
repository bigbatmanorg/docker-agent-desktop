// @vitest-environment jsdom
// Roadmap 0.4 milestone 2: real typing and keys in the approval panel (review U1, U13) and
// crash containment in the timeline (U4).
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { PendingApproval } from '../src/client/reducer.ts';
import { useConversations } from '../src/stores/conversations.ts';
import { ApprovalPanel } from '../src/ui/chat/ApprovalPanel.tsx';
import { ToolArgs } from '../src/ui/chat/TimelineItems.tsx';
import { RowErrorBoundary } from '../src/ui/ErrorBoundary.tsx';

const initial = useConversations.getState();
const approve = vi.fn(async () => {});
beforeEach(() => {
  approve.mockClear();
  useConversations.setState({ ...initial, approve });
});
afterEach(cleanup);

const approval = (id: string, sessionId = 's1') =>
  ({ toolName: 'write_file', toolCallId: id, sessionId, args: { path: `${id}.txt` }, argsText: `{"path":"${id}.txt"}`, agent: 'root' }) as unknown as PendingApproval;

describe('approval panel with real typing', () => {
  test('typing a reject reason keeps every character (U1)', async () => {
    const user = userEvent.setup();
    render(<ApprovalPanel sessionId="s1" approval={approval('c1')} />);
    await user.click(screen.getByText(/^Reject/));
    const box = screen.getByLabelText('Rejection reason') as HTMLInputElement;
    await user.type(box, 'not now, please');
    expect(box.value).toBe('not now, please');
    await user.click(screen.getByRole('button', { name: 'Reject' }));
    await waitFor(() => expect(approve).toHaveBeenCalledWith('s1', 'reject', { reason: 'not now, please', sessionId: 's1' }));
  });

  test('a re-render does not pull the focus out of the message box (U1)', async () => {
    const user = userEvent.setup();
    const view = render(<><textarea aria-label="Message" /><ApprovalPanel sessionId="s1" approval={approval('c1')} /></>);
    await user.click(screen.getByLabelText('Message'));
    await user.type(screen.getByLabelText('Message'), 'abc');
    view.rerender(<><textarea aria-label="Message" /><ApprovalPanel sessionId="s1" approval={{ ...approval('c1') }} /></>);
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Message');
    expect((screen.getByLabelText('Message') as HTMLTextAreaElement).value).toBe('abc');
  });

  test('one Alt+Y with two pending approvals approves one (U13)', async () => {
    const user = userEvent.setup();
    render(
      <>
        <ApprovalPanel sessionId="s1" approval={approval('c1', 's1')} />
        <ApprovalPanel sessionId="s1" approval={approval('c2', 'sub')} />
      </>,
    );
    await user.keyboard('{Alt>}y{/Alt}');
    await waitFor(() => expect(approve).toHaveBeenCalledTimes(1));
    await new Promise((r) => setTimeout(r, 50));
    expect(approve).toHaveBeenCalledTimes(1);
    expect(approve).toHaveBeenCalledWith('s1', 'approve', { sessionId: 's1' });
  });

  test('Alt+Y goes to the panel that has the focus (U13)', async () => {
    render(
      <>
        <ApprovalPanel sessionId="s1" approval={approval('c1', 's1')} />
        <ApprovalPanel sessionId="s1" approval={approval('c2', 'sub')} />
      </>,
    );
    const panels = screen.getAllByRole('alertdialog');
    (panels[1] as HTMLElement).focus();
    fireEvent.keyDown(window, { key: 'y', altKey: true });
    await waitFor(() => expect(approve).toHaveBeenCalledTimes(1));
    expect(approve).toHaveBeenCalledWith('s1', 'approve', { sessionId: 'sub' });
  });
});

describe('malformed tool arguments and thrown rows (U4)', () => {
  test('edit_file with edits:[null] and newText: 1 renders without throwing', () => {
    const args = { path: 'a.txt', edits: [null, { oldText: 'x', newText: 1 }, 'str', { old_text: ['y'], new_text: 'z' }] };
    expect(() => render(<ToolArgs item={{ name: 'edit_file', args, argsText: JSON.stringify(args), argsValid: true }} />)).not.toThrow();
    expect(screen.getByText('a.txt')).toBeTruthy();
  });

  test('write_file and shell with wrong types render without throwing', () => {
    for (const args of [{ path: 5, content: {} }, { cmd: ['ls'], cwd: 3 }, null, 'text']) {
      for (const name of ['write_file', 'shell', 'edit_file']) {
        expect(() => render(<ToolArgs item={{ name, args: args as never, argsText: '', argsValid: true }} />)).not.toThrow();
        cleanup();
      }
    }
  });

  test('a row that throws shows the row fallback, the rest stays', () => {
    const Boom = () => {
      throw new Error('bad row');
    };
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    render(
      <div>
        <RowErrorBoundary><Boom /></RowErrorBoundary>
        <RowErrorBoundary><p>fine row</p></RowErrorBoundary>
      </div>,
    );
    spy.mockRestore();
    expect(screen.getByText(/could not be shown/i)).toBeTruthy();
    expect(screen.getByText('fine row')).toBeTruthy();
  });
});
