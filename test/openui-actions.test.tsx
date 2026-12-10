// @vitest-environment jsdom
// Roadmap milestone 14 step 6: actions and form state of OpenUI blocks (docs/GENERATIVE-UI.md
// section 10). Numbers are the roadmap's acceptance list.
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

vi.mock('@neutralinojs/lib', () => {
  const fail = new Proxy({}, { get: () => async () => { throw new Error('no native host in tests'); } });
  return { filesystem: fail, os: fail, app: fail, events: fail, init: () => {}, window: fail, computer: fail, clipboard: fail };
});

const opened = vi.hoisted(() => [] as string[]);
vi.mock('../src/ui/links.tsx', async (orig) => ({ ...(await orig<object>()), openLink: async (url: string) => void opened.push(url) }));

import type { TimelineItem } from '../src/client/reducer.ts';
import { actionMessage, ReplyContext } from '../src/openui/Renderer.tsx';
import { parseBlock } from '../src/client/openui-text.ts';
import { useConversations } from '../src/stores/conversations.ts';
import { useOpenUIState } from '../src/stores/openui-state.ts';
import { useToasts } from '../src/stores/toasts.ts';
import { TooltipProvider } from '../src/ui/kit/menu.tsx';
import { ResponseText } from '../src/ui/chat/ResponseText.tsx';

const F = '```';
type Assistant = Extract<TimelineItem, { kind: 'assistant' }>;
const FORM = `root = Stack([form])
form = Form("job", btns, [fName, fFreq, fWhat])
fName = FormControl("Job name", Input("name", "nightly", "text", {required: true}))
fFreq = FormControl("Frequency", Select("freq", [SelectItem("daily", "Daily"), SelectItem("weekly", "Weekly")]))
fWhat = FormControl("What", CheckBoxGroup("what", [CheckBoxItem("Database", "All tables", "db", true), CheckBoxItem("Files", "Uploads", "files")]))
btns = Buttons([Button("Create job", @ToAssistant("Create the backup job"), "primary"), Button("Later", @ToAssistant("Not now"), "secondary")])`;
const text = (after = '') => `Fill this in:\n${F}openui-lang\n${FORM}\n${F}\n${after}`;
const reply = (chat: string, body: string, done: boolean, messageId = 'msg1'): Assistant =>
  ({ id: `a-${chat}`, sessionId: chat, attribution: 'explicit', agent: 'root', receivedAt: 1, kind: 'assistant', messageId, text: body, reasoning: '', done }) as Assistant;

function Chat({ chat, body, done = true, latest = 'm:msg1', turnActive = false, messageId = 'msg1', plain = false, item }: { chat: string; body: string; done?: boolean; latest?: string | null; turnActive?: boolean; messageId?: string; plain?: boolean; item?: Assistant }) {
  return (
    <ReplyContext.Provider value={{ chatId: chat, latestReply: latest, turnActive }}>
      <section aria-label={chat}>
        <ResponseText item={item ?? reply(chat, body, done, messageId)} plain={plain} />
      </section>
    </ReplyContext.Provider>
  );
}
const wrap = (node: React.ReactNode) => <TooltipProvider>{node}</TooltipProvider>;

let send: ReturnType<typeof vi.fn>;
let setDraft: ReturnType<typeof vi.fn>;
const entry = (active = false) => ({ sessionId: 'x', folder: '/f', turn: active ? { active: true } : null }) as never;

beforeEach(() => {
  useOpenUIState.setState({ forms: {}, sent: {}, live: {} });
  useToasts.setState({ toasts: [] } as never);
  send = vi.fn(async () => {});
  setDraft = vi.fn();
  useConversations.setState({ open: { chat1: entry(), chat2: entry() }, send, setDraft } as never);
});
afterEach(cleanup);

/** Renders a reply that streamed in this app run (done=false first), then completes it. */
function streamed(chat = 'chat1', after = '') {
  const r = render(wrap(<Chat chat={chat} body={text(after)} done={false} />));
  r.rerender(wrap(<Chat chat={chat} body={text(after)} done />));
  return r;
}
const name = (root: HTMLElement = document.body) => within(root).getByLabelText('Job name') as HTMLInputElement;

describe('OpenUI actions', () => {
  test('(14) @ToAssistant sends one user message with the action text and the form values, labels not names', () => {
    streamed();
    fireEvent.change(name(), { target: { value: 'nightly-db' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create job' }));
    expect(send).toHaveBeenCalledTimes(1);
    const [chat, msg] = send.mock.calls[0]!;
    expect(chat).toBe('chat1');
    expect(msg).toMatch(/^Create the backup job\n/);
    expect(msg).toContain('- Job name: nightly-db');
    expect(msg).toContain('- What: Database');
  });

  test('actionMessage shows option labels and skips empty values', () => {
    const root = parseBlock(FORM).root;
    const msg = actionMessage('Go', { job: { name: { value: 'a' }, freq: { value: 'weekly' }, what: { value: { db: true, files: true } }, empty: { value: '' } } }, 'job', root);
    expect(msg).toBe('Go\n- Job name: a\n- Frequency: Weekly\n- What: Database, Files');
  });

  test('(15) a double click sends once; the block shows "Sent" and its buttons are disabled', () => {
    streamed();
    fireEvent.change(name(), { target: { value: 'x1' } });
    const btn = screen.getByRole('button', { name: 'Create job' });
    // Both clicks before React re-renders (the button is still enabled for the second one).
    act(() => {
      btn.click();
      btn.click();
    });
    expect(send).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Sent')).toBeTruthy();
    expect((screen.getByRole('button', { name: /Create job/ }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Later' }) as HTMLButtonElement).disabled).toBe(true);
  });

  test('(16) two chats at once: an action reaches only its own chat', () => {
    const one = render(wrap(<><Chat chat="chat1" body={text()} done={false} /><Chat chat="chat2" body={text()} done={false} /></>));
    one.rerender(wrap(<><Chat chat="chat1" body={text()} /><Chat chat="chat2" body={text()} /></>));
    const second = screen.getByRole('region', { name: 'chat2' });
    fireEvent.change(name(second), { target: { value: 'second' } });
    fireEvent.click(within(second).getByRole('button', { name: 'Create job' }));
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0]![0]).toBe('chat2');
    expect(send.mock.calls[0]![1]).toContain('- Job name: second');
    // chat1's block is untouched: not sent, its field empty.
    const first = screen.getByRole('region', { name: 'chat1' });
    expect(within(first).queryByText('Sent')).toBeNull();
    expect(name(first).value).toBe('');
  });

  test('(16) while a turn runs the buttons are disabled with a hint, and nothing is sent', () => {
    render(wrap(<Chat chat="chat1" body={text()} done={false} />)).rerender(wrap(<Chat chat="chat1" body={text()} turnActive />));
    useConversations.setState({ open: { chat1: entry(true) } } as never);
    const btn = screen.getByRole('button', { name: 'Create job' }) as HTMLButtonElement;
    expect(btn.disabled).toBe(true);
    expect(btn.title).toBe('The agent is working');
    fireEvent.click(btn);
    expect(send).not.toHaveBeenCalled();
  });

  test('(16) an older reply puts the text into the composer instead of sending', () => {
    render(wrap(<Chat chat="chat1" body={text()} done={false} latest="m:newer" />)).rerender(wrap(<Chat chat="chat1" body={text()} latest="m:newer" />));
    fireEvent.change(name(), { target: { value: 'old' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create job' }));
    expect(send).not.toHaveBeenCalled();
    expect(setDraft).toHaveBeenCalledWith('chat1', { text: expect.stringContaining('- Job name: old'), files: [] });
    expect(useToasts.getState().toasts.at(-1)?.title).toBe('Put in the message box');
  });

  test('(16) a reply loaded from history (not streamed in this run) goes to the composer too', () => {
    render(wrap(<Chat chat="chat1" body={text()} done />));
    fireEvent.change(name(), { target: { value: 'h' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create job' }));
    expect(send).not.toHaveBeenCalled();
    expect(setDraft).toHaveBeenCalledTimes(1);
  });

  test('(16) a chat that is no longer open: an error, nothing sent', () => {
    streamed();
    useConversations.setState({ open: { chat2: entry() } } as never);
    fireEvent.change(name(), { target: { value: 'gone' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create job' }));
    expect(send).not.toHaveBeenCalled();
    expect(setDraft).not.toHaveBeenCalled();
    expect(useToasts.getState().toasts.at(-1)).toMatchObject({ level: 'error', title: 'Not sent' });
  });

  test('(16) an invalid form shows the field errors and sends nothing', () => {
    streamed();
    fireEvent.click(screen.getByRole('button', { name: 'Create job' }));
    expect(send).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toBeTruthy();
    expect(screen.queryByText('Sent')).toBeNull();
  });

  test('(17) form values survive re-renders and streaming of later text', () => {
    const r = render(wrap(<Chat chat="chat1" body={text()} done={false} />));
    fireEvent.change(name(), { target: { value: 'kept' } });
    for (const more of ['More', 'More text', 'More text after the form.']) r.rerender(wrap(<Chat chat="chat1" body={text(more)} done={false} />));
    expect(name().value).toBe('kept');
    r.rerender(wrap(<Chat chat="chat1" body={text('More text after the form.')} />));
    expect(name().value).toBe('kept');
  });

  test('(18) form values survive unmount and remount of the row', () => {
    const r = streamed();
    fireEvent.change(name(), { target: { value: 'remounted' } });
    r.unmount();
    act(() => {});
    render(wrap(<Chat chat="chat1" body={text()} />));
    expect(name().value).toBe('remounted');
    // A closed chat loses its state.
    act(() => useConversations.setState({ open: { chat2: entry() } } as never));
    expect(useOpenUIState.getState().forms.chat1).toBeUndefined();
  });

  test('(18) form values survive Plain and back to Rich, and a reload with a new item object', () => {
    const r = streamed();
    fireEvent.change(name(), { target: { value: 'kept-plain' } });
    // The same tree with only `plain` changing (the View menu): the block stays mounted, its renderer does not.
    r.rerender(wrap(<Chat chat="chat1" body={text()} plain />));
    expect(screen.queryByLabelText('Job name')).toBeNull();
    r.rerender(wrap(<Chat chat="chat1" body={text()} />));
    expect(name().value).toBe('kept-plain');
    // Reload history: a new item object with the same message id, received later.
    r.rerender(wrap(<Chat chat="chat1" body={text()} item={{ ...reply('chat1', text(), true), id: 'other', receivedAt: 99 }} />));
    expect(name().value).toBe('kept-plain');
  });

  test('@OpenUrl opens through the link helper; nothing is sent', () => {
    const src = `root = Stack([b])\nb = Buttons([Button("Docs", @OpenUrl("https://example.com/docs"))])`;
    render(wrap(<Chat chat="chat1" body={`${F}openui-lang\n${src}\n${F}`} done={false} />)).rerender(wrap(<Chat chat="chat1" body={`${F}openui-lang\n${src}\n${F}`} />));
    fireEvent.click(screen.getByRole('button', { name: 'Docs' }));
    expect(opened).toEqual(['https://example.com/docs']);
    expect(send).not.toHaveBeenCalled();
  });
});
