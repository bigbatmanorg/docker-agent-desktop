// @vitest-environment jsdom
// Roadmap 0.4 milestone 2: real typing and keys in the approval panel (review U1, U13) and
// crash containment in the timeline (U4).
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { PendingApproval } from '../src/client/reducer.ts';
import { useConversations } from '../src/stores/conversations.ts';
import { ApprovalPanel, JOINT_SETTLE_MS, JointApprovalPanel } from '../src/ui/chat/ApprovalPanel.tsx';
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
    await waitFor(() => expect(approve).toHaveBeenCalledWith('s1', 'reject', { reason: 'not now, please', shown: ['c1'] }));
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
    expect(approve).toHaveBeenCalledWith('s1', 'approve', { shown: ['c1'] });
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
    expect(approve).toHaveBeenCalledWith('s1', 'approve', { shown: ['c2'] });
  });
});

describe('several requests at once (parallel sub-agents)', () => {
  const two = [approval('c1', 'sub-a'), approval('c2', 'sub-b')];
  test('every request is listed; only approve all and reject all are offered', async () => {
    render(<JointApprovalPanel sessionId="s1" approvals={two} limit={null} keys={['c1', 'c2']} />);
    expect(screen.getByText('c1.txt')).toBeTruthy();
    expect(screen.getByText('c2.txt')).toBeTruthy();
    expect(screen.queryByText(/Approve once/)).toBeNull();
    expect(screen.queryByText(/Always allow/)).toBeNull();
    const all = screen.getByRole('button', { name: 'Approve all 2' }) as HTMLButtonElement;
    expect(all.disabled).toBe(true); // settles first: a click aimed at an earlier panel does not land here
    await waitFor(() => expect(all.disabled).toBe(false), { timeout: JOINT_SETTLE_MS + 500 });
    fireEvent.click(all);
    await waitFor(() => expect(approve).toHaveBeenCalledWith('s1', 'approve', { shown: ['c1', 'c2'] }));
  });

  test('reject all sends the shown keys and the reason; Alt+Y approves nothing', async () => {
    const user = userEvent.setup();
    render(<JointApprovalPanel sessionId="s1" approvals={two} limit={{ max: 5 }} keys={['c1', 'c2', 'step-limit']} />);
    expect(screen.getByLabelText('Step limit reached')).toBeTruthy();
    await new Promise((r) => setTimeout(r, JOINT_SETTLE_MS + 50));
    await user.keyboard('{Alt>}y{/Alt}');
    expect(approve).not.toHaveBeenCalled();
    await user.click(screen.getByText(/^Reject all 3/));
    await user.type(screen.getByLabelText('Rejection reason'), 'no');
    await user.click(screen.getByRole('button', { name: 'Reject all 3' }));
    await waitFor(() => expect(approve).toHaveBeenCalledWith('s1', 'reject', { reason: 'no', shown: ['c1', 'c2', 'step-limit'] }));
  });

  test('a list that changes turns the buttons off again for a moment', async () => {
    const view = render(<JointApprovalPanel sessionId="s1" approvals={two} limit={null} keys={['c1', 'c2']} />);
    const all = () => screen.getByRole('button', { name: /Approve all/ }) as HTMLButtonElement;
    await waitFor(() => expect(all().disabled).toBe(false), { timeout: JOINT_SETTLE_MS + 500 });
    view.rerender(<JointApprovalPanel sessionId="s1" approvals={[...two, approval('c3', 'sub-c')]} limit={null} keys={['c1', 'c2', 'c3']} />);
    expect(all().disabled).toBe(true);
    expect(all().textContent).toContain('3');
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
