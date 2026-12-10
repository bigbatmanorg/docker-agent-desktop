// @vitest-environment jsdom
// Roadmap milestone 14 step 4: ResponseText and the OpenUI block (docs/GENERATIVE-UI.md section 7).
// Numbers are the roadmap's acceptance list.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

vi.mock('@neutralinojs/lib', () => {
  const fail = new Proxy({}, { get: () => async () => { throw new Error('no native host in tests'); } });
  return { filesystem: fail, os: fail, app: fail, events: fail, init: () => {}, window: fail, computer: fail, clipboard: fail };
});

import type { TimelineItem } from '../src/client/reducer.ts';
import { appLibrary } from '../src/openui/components.tsx';
import { ReplyContext } from '../src/openui/Renderer.tsx';
import { useOpenUIState } from '../src/stores/openui-state.ts';
import { DEFAULT_SETTINGS, useSettings } from '../src/stores/settings.ts';
import { TooltipProvider } from '../src/ui/kit/menu.tsx';
import { Markdown } from '../src/ui/Markdown.tsx';
import { ResponseText } from '../src/ui/chat/ResponseText.tsx';

const fixture = (name: string) => readFileSync(join(__dirname, 'fixtures', 'openui', `${name}.openui`), 'utf8');
const F = '```';
type Assistant = Extract<TimelineItem, { kind: 'assistant' }>;
const reply = (text: string, done = true, messageId = 'msg1'): Assistant => ({ id: 'a1', sessionId: 'chat1', attribution: 'explicit', agent: 'root', receivedAt: 1, kind: 'assistant', messageId, text, reasoning: '', done }) as Assistant;

function Show({ item, plain }: { item: Assistant; plain?: boolean }) {
  return (
    <TooltipProvider>
      <ReplyContext.Provider value={{ chatId: 'chat1', latestReply: 'm:msg1', turnActive: false }}>
        <ResponseText item={item} plain={plain} />
      </ReplyContext.Provider>
    </TooltipProvider>
  );
}

beforeEach(() => useOpenUIState.setState({ forms: {}, sent: {}, live: {} }));
afterEach(cleanup);

describe('ResponseText', () => {
  test('(1) plain text and (2) Markdown render exactly as the Markdown component', () => {
    for (const text of ['Just text.', '# Title\n\nSome **bold** and a [link](https://example.com).\n\n| a | b |\n|---|---|\n| 1 | 2 |\n', `Code:\n${F}ts\nx = y()\n${F}`, `${F}openui-example\nroot = Stack([])\n${F}`]) {
      const a = render(<Show item={reply(text)} />).container.innerHTML;
      cleanup();
      const b = render(<TooltipProvider><Markdown text={text} onLink={() => {}} /></TooltipProvider>).container.innerHTML;
      cleanup();
      expect(a).toBe(b);
    }
  });

  test('(5) Markdown around a block renders, the block renders its components', () => {
    render(<Show item={reply(`Before **this**.\n${F}openui-lang\n${fixture('status')}\n${F}\nAfter.`)} />);
    expect(screen.getByText('this').tagName).toBe('STRONG');
    expect(screen.getByText('Server db1')).toBeTruthy();
    expect(screen.getByText('After.')).toBeTruthy();
    expect(screen.getByRole('button', { name: /Source/ }).getAttribute('aria-expanded')).toBe('false');
  });

  test('(9) malformed syntax after done: "could not be shown" with the source; the text around stays', () => {
    render(<Show item={reply(`Intro.\n${F}openui-lang\n%%% nonsense ###\n${F}\nOutro.`)} />);
    expect(screen.getByText('This interface could not be shown')).toBeTruthy();
    expect(screen.getByText('Intro.')).toBeTruthy();
    expect(screen.getByText('Outro.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Source/ }));
    expect(screen.getByRole('button', { name: /Source/ }).getAttribute('aria-expanded')).toBe('true');
    expect(document.querySelector('pre code')?.textContent).toContain('%%% nonsense ###');
  });

  test('(10) an unknown component and invalid props: the rest renders with a note listing the errors', async () => {
    const src = 'root = Stack([t, x, m])\nt = TextContent("Visible part")\nx = Sparkline([1, 2])\nm = Metric(42)';
    render(<Show item={reply(`${F}openui-lang\n${src}\n${F}`)} />);
    expect(screen.getByText('Visible part')).toBeTruthy();
    const note = await screen.findByRole('button', { name: /parts? could not be shown/ });
    fireEvent.click(note);
    expect(document.body.textContent).toMatch(/unknown-component/);
  });

  test('(11) a component that throws stays inside its block; Markdown around and other blocks render', () => {
    const orig = appLibrary.components.Metric!.component;
    (appLibrary.components.Metric as { component: unknown }).component = () => {
      throw new Error('boom');
    };
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      render(<Show item={reply(`One.\n${F}openui-lang\nroot = Stack([Metric("a", "1")])\n${F}\nTwo.\n${F}openui-lang\nroot = Stack([TextContent("Second block")])\n${F}`)} />);
      expect(screen.getByText('One.')).toBeTruthy();
      expect(screen.getByText('Two.')).toBeTruthy();
      expect(screen.getByText('Second block')).toBeTruthy();
    } finally {
      (appLibrary.components.Metric as { component: unknown }).component = orig;
      spy.mockRestore();
    }
  });

  test('(7) a block growing over 20 states keeps its finished elements (a filled-in field is not remounted)', () => {
    const lines = ['root = Stack([form, more])', 'form = Form("f", btns, [c1])', 'c1 = FormControl("Name", Input("name"))', 'btns = Buttons([Button("Go", @ToAssistant("go"), "primary")])', 'more = Stack([t0, t1, t2, t3, t4, t5, t6, t7, t8, t9, t10, t11, t12, t13, t14, t15])'];
    for (let i = 0; i < 16; i++) lines.push(`t${i} = TextContent("line ${i}")`);
    const states = lines.map((_, n) => `Text\n${F}openui-lang\n${lines.slice(0, n + 1).join('\n')}`);
    expect(states.length).toBeGreaterThanOrEqual(20);
    const { rerender } = render(<Show item={reply(states[0]!, false)} />);
    let input: HTMLElement | null = null;
    for (let n = 1; n < states.length; n++) {
      rerender(<Show item={reply(states[n]!, false)} />);
      if (!input && screen.queryByLabelText('Name')) {
        input = screen.getByLabelText('Name');
      }
      if (input) expect(screen.getByLabelText('Name')).toBe(input);
    }
    expect(input).toBeTruthy();
    expect(screen.getByText('line 15')).toBeTruthy();
  });

  test('an unterminated block after done is marked incomplete and renders what parses', () => {
    render(<Show item={reply(`${F}openui-lang\nroot = Stack([t, u])\nt = TextContent("Shown part")\nu = TextContent("cut`)} />);
    expect(screen.getByText('Incomplete interface')).toBeTruthy();
    expect(screen.getByText('Shown part')).toBeTruthy();
  });

  test('limits: too long a source, too many elements, too deep, too many blocks: a notice and the source, quickly', () => {
    const big = `root = Stack([t])\nt = TextContent("${'x'.repeat(100_001)}")`;
    const many = `root = Stack([${Array.from({ length: 2100 }, (_, i) => `TextContent("${i}")`).join(', ')}])`;
    let deep = 'TextContent("leaf")';
    for (let i = 0; i < 30; i++) deep = `Stack([${deep}])`;
    for (const src of [big, many, `root = ${deep}`]) {
      const t0 = performance.now();
      render(<Show item={reply(`${F}openui-lang\n${src}\n${F}`)} />);
      expect(screen.getByText('This interface is too large to show')).toBeTruthy();
      expect(performance.now() - t0).toBeLessThan(1000);
      cleanup();
    }
    const blocks = Array.from({ length: 21 }, (_, i) => `${F}openui-lang\nroot = Stack([TextContent("b${i}")])\n${F}`).join('\n');
    render(<Show item={reply(blocks)} />);
    expect(screen.getByText('b19')).toBeTruthy();
    expect(screen.queryByText('b20')).toBeNull();
    expect(screen.getAllByText('This interface is too large to show')).toHaveLength(1);
  });

  test('plain mode shows the projection and the source toggle, no components', () => {
    render(<Show item={reply(`${F}openui-lang\n${fixture('table')}\n${F}`)} plain />);
    expect(screen.queryByRole('table')).toBeNull();
    expect(document.body.textContent).toContain('Python | 15.7 | stable');
    expect(screen.getByRole('button', { name: /Source/ })).toBeTruthy();
  });

  test('without a plain prop the setting decides (View menu "Interfaces: Plain")', () => {
    useSettings.setState({ settings: { ...DEFAULT_SETTINGS, genUi: { render: 'plain', instructions: true } } } as never);
    try {
      render(<Show item={reply(`${F}openui-lang\n${fixture('table')}\n${F}`)} />);
      expect(screen.queryByRole('table')).toBeNull();
      expect(document.body.textContent).toContain('Python | 15.7 | stable');
    } finally {
      useSettings.setState({ settings: DEFAULT_SETTINGS } as never);
    }
    cleanup();
    render(<Show item={reply(`${F}openui-lang\n${fixture('table')}\n${F}`)} />);
    expect(screen.getByRole('table')).toBeTruthy();
  });

  test('(36) interactive parts are reachable with Tab; accordion and Source are buttons with aria-expanded', async () => {
    render(<Show item={reply(`${F}openui-lang\n${fixture('form')}\n${F}\n${F}openui-lang\n${fixture('layout')}\n${F}`)} />);
    const focusable = [...document.querySelectorAll<HTMLElement>('input, textarea, button, [role="combobox"], [role="tab"]')].filter((e) => !e.hasAttribute('disabled'));
    expect(focusable.length).toBeGreaterThan(10);
    for (const e of focusable.filter((x) => x.getAttribute('role') !== 'tab')) expect(e.tabIndex, e.outerHTML.slice(0, 160)).toBeGreaterThanOrEqual(0);
    // Radix tabs are one roving tab stop: the tab list takes focus and hands it to the selected tab.
    const list = screen.getByRole('tablist');
    expect(list.tabIndex >= 0 || [...list.querySelectorAll<HTMLElement>('[role="tab"]')].some((t) => t.tabIndex >= 0)).toBe(true);
    const acc = screen.getByRole('button', { name: 'More details' });
    fireEvent.click(acc);
    expect(acc.getAttribute('aria-expanded')).toBe('true');
    // Arrow keys move between tabs (Radix), Space toggles a checkbox natively.
    const tab = screen.getByRole('tab', { name: 'Overview' });
    act(() => tab.focus());
    fireEvent.keyDown(tab, { key: 'ArrowRight' });
    // Radix moves focus in a timeout.
    await act(() => new Promise((r) => setTimeout(r, 0)));
    expect(document.activeElement?.textContent).toBe('Details');
  });
});
