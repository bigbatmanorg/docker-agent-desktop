// @vitest-environment jsdom
// Roadmap milestone 14 step 8: the security boundary of OpenUI blocks (docs/GENERATIVE-UI.md
// section 13). Numbers are the roadmap's acceptance list.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

vi.mock('@neutralinojs/lib', () => {
  const fail = new Proxy({}, { get: () => async () => { throw new Error('no native host in tests'); } });
  return { filesystem: fail, os: fail, app: fail, events: fail, init: () => {}, window: fail, computer: fail, clipboard: fail };
});
const opened = vi.hoisted(() => [] as string[]);
vi.mock('../src/ui/links.tsx', async (orig) => ({ ...(await orig<object>()), openLink: async (url: string) => void opened.push(url) }));

import type { TimelineItem } from '../src/client/reducer.ts';
import { ReplyContext } from '../src/openui/Renderer.tsx';
import { checkLink } from '../src/runtime/links.ts';
import { useConversations } from '../src/stores/conversations.ts';
import { useOpenUIState } from '../src/stores/openui-state.ts';
import { TooltipProvider } from '../src/ui/kit/menu.tsx';
import { ResponseText } from '../src/ui/chat/ResponseText.tsx';

const F = '```';
const fixture = (name: string) => readFileSync(join(__dirname, 'fixtures', 'openui', `${name}.openui`), 'utf8');
type Assistant = Extract<TimelineItem, { kind: 'assistant' }>;
const reply = (text: string, done = true): Assistant => ({ id: 'a1', sessionId: 'chat1', attribution: 'explicit', agent: 'root', receivedAt: 1, kind: 'assistant', messageId: 'msg1', text, reasoning: '', done }) as Assistant;
const block = (src: string) => `Before.\n${F}openui-lang\n${src}\n${F}\nAfter.`;
function show(text: string, done = true) {
  return render(
    <TooltipProvider>
      <ReplyContext.Provider value={{ chatId: 'chat1', latestReply: 'm:msg1', turnActive: false }}>
        <ResponseText item={reply(text, done)} plain={false} />
      </ReplyContext.Provider>
    </TooltipProvider>,
  );
}

beforeEach(() => {
  useOpenUIState.setState({ forms: {}, sent: {}, live: {} });
  opened.length = 0;
  delete (window as { __pwned?: unknown }).__pwned;
});
afterEach(cleanup);

/** Every attribute of every element: no event handlers, no script URLs, nothing that loads. */
function checkDom(root: HTMLElement) {
  expect(root.querySelectorAll('script, iframe, object, embed, img, link, style, video, audio, source, image').length).toBe(0);
  for (const el of root.querySelectorAll('*')) {
    for (const a of el.attributes) {
      expect(a.name.startsWith('on'), `${el.tagName} ${a.name}`).toBe(false);
      if (/^(href|src|xlink:href|action|formaction|srcset|poster|data)$/i.test(a.name)) expect(a.value, `${el.tagName} ${a.name}`).not.toMatch(/^\s*(javascript|file|data|vbscript):/i);
      if (a.name === 'src' || a.name === 'srcset') throw new Error(`${el.tagName} loads ${a.value}`);
    }
  }
  expect((window as { __pwned?: unknown }).__pwned).toBeUndefined();
}

describe('(29) hostile content renders as text', () => {
  test('script, img onerror, javascript: and file: links, HTML in strings stay text and run nothing', () => {
    const { container } = show(block(fixture('xss')));
    checkDom(container);
    expect(container.textContent).toContain('<script>a</script>');
    expect(container.textContent).toContain('<script>alert(1)</script><img src=x onerror=alert(2)>');
    expect(screen.getByRole('columnheader').textContent).toBe('<img src=x onerror=alert(1)>');
    expect(screen.getByText('Before.')).toBeTruthy();
    expect(screen.getByText('After.')).toBeTruthy();
  });

  test('links and buttons go only to the link helper, which refuses javascript: and file:', () => {
    const { container } = show(block(fixture('xss')));
    for (const a of container.querySelectorAll('a')) fireEvent.click(a);
    fireEvent.click(screen.getByRole('button', { name: 'Passwords' }));
    fireEvent.click(screen.getByRole('button', { name: '<img src=x onerror=alert(1)>' }));
    const unsafe = opened.filter((u) => !/^https?:/i.test(u));
    // The two @OpenUrl buttons; the Markdown links lose their javascript: and file: targets before rendering.
    expect(unsafe.sort()).toEqual(["file:///etc/passwd", "javascript:alert(1)"]);
    for (const u of unsafe) expect(checkLink(u).ok, u).toBe(false);
    // http(s) links (here a bare URL that GFM turned into a link) go through the same check.
    for (const u of opened.filter((x) => /^https?:/i.test(x))) expect(checkLink(u).ok, u).toBe(true);
    checkDom(container);
  });

  test('very long strings render as text without breaking the block', () => {
    const long = 'x'.repeat(45_000);
    const { container } = show(block(`root = Stack([t, tbl])\nt = TextContent("${long}")\ntbl = Table([Col("c", ["${long}"])])`));
    expect(container.textContent!.length).toBeGreaterThan(90_000);
    checkDom(container);
  });
});

describe('(28) no request leaves the page while blocks render', () => {
  test('fetch, XMLHttpRequest, images, beacons: none for every fixture', () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => { throw new Error('no network'); });
    const xhrSpy = vi.spyOn(XMLHttpRequest.prototype, 'open');
    const beacon = vi.fn();
    Object.defineProperty(navigator, 'sendBeacon', { value: beacon, configurable: true });
    const created: string[] = [];
    const orig = document.createElement.bind(document);
    const spy = vi.spyOn(document, 'createElement').mockImplementation(((tag: string, o?: ElementCreationOptions) => {
      created.push(tag.toLowerCase());
      return orig(tag, o);
    }) as typeof document.createElement);
    try {
      for (const f of ['table', 'status', 'charts', 'form', 'layout', 'xss']) {
        const { container } = show(block(fixture(f)));
        checkDom(container);
        cleanup();
      }
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(xhrSpy).not.toHaveBeenCalled();
      expect(beacon).not.toHaveBeenCalled();
      expect(created.filter((t) => ['img', 'script', 'iframe', 'link'].includes(t))).toEqual([]);
    } finally {
      fetchSpy.mockRestore();
      xhrSpy.mockRestore();
      spy.mockRestore();
    }
  });
});

describe('(32) limits and fuzz: under 1 s each, the rest of the reply stays', () => {
  const timed = (text: string, done = true) => {
    const t0 = performance.now();
    const r = show(text, done);
    const ms = performance.now() - t0;
    expect(screen.getByText('Before.')).toBeTruthy();
    return { ...r, ms };
  };

  test('a 5 MB block, 100 000 elements, depth 1 000: "too large" or "could not be shown"', () => {
    const cases = {
      '5 MB': `root = Stack([t])\nt = TextContent("${'y'.repeat(5_000_000)}")`,
      '100 000 elements': `root = Stack([${Array.from({ length: 100_000 }, () => 'Tag("a")').join(', ')}])`,
      'depth 1 000': `root = ${'Stack(['.repeat(1000)}TextContent("leaf")${'])'.repeat(1000)}`,
    };
    for (const [name, src] of Object.entries(cases)) {
      const { ms } = timed(block(src));
      expect(document.body.textContent, name).toMatch(/This interface is too large to show|This interface could not be shown/);
      expect(ms, name).toBeLessThan(1000);
      cleanup();
    }
  });

  test('random input and fixtures cut at random places, streaming and done', () => {
    let seed = 42;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
    const alphabet = 'Stack([TextContent("ab")]),=@ToAssistant{}:null 0.5\n"\\#$Form Table Col';
    const sources: string[] = [];
    for (let i = 0; i < 40; i++) sources.push(Array.from({ length: 200 + Math.floor(rnd() * 3000) }, () => alphabet[Math.floor(rnd() * alphabet.length)]).join(''));
    for (const f of ['table', 'status', 'charts', 'form', 'layout', 'xss']) {
      const src = fixture(f);
      for (let i = 0; i < 5; i++) sources.push(src.slice(0, Math.floor(rnd() * src.length)));
    }
    let worst = 0;
    for (const src of sources) {
      for (const [closed, done] of [[true, true], [false, false], [false, true]] as const) {
        const text = `Before.\n${F}openui-lang\n${src}${closed ? `\n${F}` : ''}`;
        const { ms, container } = timed(text, done);
        worst = Math.max(worst, ms);
        expect(ms).toBeLessThan(1000);
        checkDom(container);
        cleanup();
      }
    }
    expect(worst).toBeLessThan(1000);
    // 210 renders: the limit that matters is each render's (above), not vitest's 5 s default for
    // the whole test, which a loaded machine exceeded (0.7.2).
  }, 60_000);
});

describe('static checks', () => {
  test('(30) src/openui imports no platform module but the clipboard, never Neutralino, no eval or raw HTML', () => {
    const dir = resolve('src/openui');
    for (const f of readdirSync(dir)) {
      const text = readFileSync(join(dir, f), 'utf8');
      for (const m of text.matchAll(/from '([^']+)'/g)) {
        const spec = m[1]!;
        if (spec.includes('platform/')) expect(spec, f).toBe('../platform/clipboard.ts');
        expect(spec, f).not.toMatch(/neutralino/i);
      }
      expect(text, f).not.toMatch(/\bNeutralino\b|dangerouslySetInnerHTML|\beval\(|new Function\(|\bfetch\(|XMLHttpRequest|sendBeacon|innerHTML/);
    }
  });

  test('the Content-Security-Policy of resources/index.html is unchanged', () => {
    const html = readFileSync(resolve('resources/index.html'), 'utf8');
    const csp = /http-equiv="Content-Security-Policy" content="([^"]+)"/.exec(html)?.[1];
    expect(csp).toBe("default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self' http://127.0.0.1:* ws://127.0.0.1:* http://localhost:* ws://localhost:*; object-src 'none'; base-uri 'none'; form-action 'none'");
  });

  test('an action outside the allowlist (@Run, @Set) sends and opens nothing', () => {
    const send = vi.fn();
    useConversations.setState({ open: { chat1: { sessionId: 'chat1', folder: '/f', turn: null } }, send, setDraft: send } as never);
    const src = 'root = Stack([b])\nb = Buttons([Button("Run", @Run("q")), Button("Set", @Set($x, 1))])';
    const { container } = show(block(src), false);
    for (const b of container.querySelectorAll('button')) if (/^(Run|Set)$/.test(b.textContent ?? '')) fireEvent.click(b);
    expect(send).not.toHaveBeenCalled();
    expect(opened).toEqual([]);
    expect(screen.getByText('Before.')).toBeTruthy();
  });
});
