// Roadmap milestone 14 step 2: the response splitter (docs/GENERATIVE-UI.md section 5) and the
// text projection of a block (section 11). Numbers are the roadmap's acceptance list.
import { describe, expect, test } from 'vitest';
import { splitResponse, type Segment } from '../src/client/openui-split.ts';
import { openuiText } from '../src/client/openui-text.ts';

const F = '```';
const block = (src: string) => `${F}openui-lang\n${src}\n${F}`;
const kinds = (s: Segment[]) => s.map((x) => (x.kind === 'markdown' ? `md:${x.text}` : `ui${x.index}:${x.closed ? 'closed' : 'open'}:${x.source}`));

describe('splitResponse', () => {
  test('(1) plain text and (2) Markdown are one unchanged Markdown segment', () => {
    for (const t of ['', 'Hello there.', '# Title\n\n- a\n- b\n\n| x | y |\n|---|---|\n| 1 | 2 |\n', `Code:\n${F}ts\nconst x = 1\n${F}\n`, 'mentions openui-lang in prose']) {
      expect(splitResponse(t)).toEqual([{ kind: 'markdown', text: t }]);
    }
  });

  test('(3) one block', () => {
    expect(kinds(splitResponse(block('root = Stack([])')))).toEqual(['ui0:closed:root = Stack([])']);
  });

  test('(4) several blocks and (5) text before, between and after', () => {
    const t = `Before.\n${block('root = A()')}\nBetween.\n${block('root = B()')}\nAfter.`;
    expect(kinds(splitResponse(t))).toEqual(['md:Before.', 'ui0:closed:root = A()', 'md:Between.', 'ui1:closed:root = B()', 'md:After.']);
    // The Markdown text is kept as written, line ends included.
    const md = splitResponse(t).filter((s) => s.kind === 'markdown').map((s) => (s as { text: string }).text);
    expect(md.join('|')).toBe('Before.|Between.|After.');
  });

  test('(6) examples, other languages, nested and indented fences and prose are never blocks', () => {
    const cases = [
      `${F}openui-example\nroot = Stack([])\n${F}`,
      `${F}ts\nx = y()\n${F}`,
      `${F}${F[0]}md\n${block('root = Stack([])')}\n${F}${F[0]}`,
      `~~~\n${block('root = Stack([])')}\n~~~`,
      `   ${F}openui-lang\nroot = Stack([])\n   ${F}`,
      `- item\n  ${F}openui-lang\n  root = Stack([])\n  ${F}`,
      `> ${F}openui-lang\n> root = Stack([])\n> ${F}`,
      'The result is root = Stack([a, b]) in prose openui-lang.',
      `${F}openui-lang extra\nroot = Stack([])\n${F}`,
      `${F}\n${F}openui-lang\n${F}`,
    ];
    for (const t of cases) expect(splitResponse(t).every((s) => s.kind === 'markdown'), t).toBe(true);
  });

  test('a fence after a closed code block is a block again', () => {
    const t = `${F}ts\nconst a = 1\n${F}\n${block('root = A()')}`;
    expect(kinds(splitResponse(t))).toEqual([`md:${F}ts\nconst a = 1\n${F}`, 'ui0:closed:root = A()']);
  });

  test('(7) an unterminated last block while streaming and (8) after done stays open', () => {
    const t = `Here:\n${F}openui-lang\nroot = Stack([a])\na = TextContent("hi`;
    expect(kinds(splitResponse(t))).toEqual(['md:Here:', 'ui0:open:root = Stack([a])\na = TextContent("hi']);
    // Growing text keeps the block index; earlier blocks keep their source.
    const grown = `${block('root = A()')}\nand\n${F}openui-lang\nroot = B(`;
    const s = splitResponse(grown);
    expect(s[0]).toEqual({ kind: 'openui', source: 'root = A()', closed: true, index: 0 });
    expect(s[2]).toMatchObject({ kind: 'openui', closed: false, index: 1 });
  });

  test('CRLF line endings', () => {
    const t = 'Hi.\r\n```openui-lang\r\nroot = Stack([])\r\n```\r\nBye.\r\n';
    expect(kinds(splitResponse(t))).toEqual(['md:Hi.\r', 'ui0:closed:root = Stack([])', 'md:Bye.\r\n']);
  });

  test('linear on a large input', () => {
    const big = `${'x'.repeat(80)}\n`.repeat(50_000) + block('root = A()');
    const t0 = performance.now();
    splitResponse(big);
    expect(performance.now() - t0).toBeLessThan(500);
  });
});

describe('openuiText', () => {
  test('(21) shown words in render order, tables as rows, no component names or ids', () => {
    const src = [
      'root = Stack([title, tbl, form, m])',
      'title = TextContent("Library **comparison**", "large-heavy")',
      'tbl = Table([Col("Name", names), Col("Stars", stars, "number")])',
      'names = ["React", "Vue"]',
      'stars = [230, 210]',
      'm = Metric("Open issues", "1 204", null, "+3%", "warning")',
      'form = Form("pick", btns, [f1])',
      'f1 = FormControl("Favourite", Select("fav", [SelectItem("r", "React"), SelectItem("v", "Vue")]))',
      'btns = Buttons([Button("Choose", @ToAssistant("I chose"), "primary")])',
    ].join('\n');
    const text = openuiText(src);
    expect(text.split('\n')).toEqual(['Library **comparison**', 'Name | Stars', 'React | 230', 'Vue | 210', 'Favourite', 'React', 'Vue', 'Choose', 'Open issues', '1 204', '+3%']);
    for (const word of ['Stack', 'TextContent', 'large-heavy', 'pick', 'fav', 'I chose', 'warning']) expect(text).not.toContain(word);
  });

  test('a source the parser cannot use falls back to its string literals', () => {
    expect(openuiText('root = Stack([x]\nx = Nope("a \\"b\\"", "c")')).toBe('a "b"\nc');
    expect(openuiText('')).toBe('');
  });

  test('KeyValue items read as key: value', () => {
    expect(openuiText('root = Stack([kv])\nkv = KeyValue([{key: "Host", value: "db1"}])')).toBe('Host: db1');
  });
});
