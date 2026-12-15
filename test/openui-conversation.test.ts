// Roadmap milestone 14 step 7: blocks in search, export, the completed-turn fold and settings
// (docs/GENERATIVE-UI.md sections 11 and 12). Numbers are the roadmap's acceptance list.
import { describe, expect, test } from 'vitest';
import { foldTurns, projectActivity, type Row } from '../src/client/activity.ts';
import { exportMarkdown } from '../src/client/export.ts';
import { hasActions } from '../src/client/openui-split.ts';
import { exportText, searchText } from '../src/client/openui-text.ts';
import type { TimelineItem } from '../src/client/reducer.ts';
import { matchesQuery, sessionText } from '../src/client/search.ts';
import { instructionFiles } from '../src/runtime/agent-files.ts';
import type { SessionResponse } from '../src/sdk/index.ts';
import { DEFAULT_GEN_UI, parseGenUi, parseSettings } from '../src/stores/settings.ts';

const F = '```';
const TABLE = 'root = Stack([t])\nt = Table([Col("Language", ["Python", "Rust"]), Col("Users", [15.7, 3.2], "number")])';
const reply = `Here is the comparison.\n\n${F}openui-lang\n${TABLE}\n${F}\n\nPython leads.`;

let seq = 0;
const base = () => ({ id: `i${++seq}`, sessionId: 's', attribution: 'explicit' as const, agent: 'root', receivedAt: 1000 * seq });
const user = (text: string) => ({ ...base(), kind: 'user', text, parts: null, messageId: null, position: null }) as TimelineItem;
const say = (text: string) => ({ ...base(), kind: 'assistant', messageId: `m${seq}`, text, reasoning: '', done: true, parts: null }) as TimelineItem;
const tool = (name: string) => ({ ...base(), kind: 'tool', toolCallId: `t${seq}`, name, category: null, definition: null, argsText: '{}', args: {}, argsValid: true, output: '', outputTruncated: false, response: 'ok', result: null, isError: false, status: 'done', confirmationMetadata: null }) as unknown as TimelineItem;

describe('search (21)', () => {
  test('words shown in a block are found, component names and syntax are not', () => {
    const s = { messages: [{ message: { role: 'user', content: 'Compare languages' } }, { message: { role: 'assistant', content: reply } }] } as unknown as SessionResponse;
    const text = sessionText(s);
    expect(matchesQuery(text, 'rust python')).toBe(true);
    expect(matchesQuery(text, '15.7')).toBe(true);
    expect(matchesQuery(text, 'python leads')).toBe(true);
    for (const syntax of ['stack(', 'table(', 'col(', 'openui-lang', 'root =']) expect(text.includes(syntax), syntax).toBe(false);
  });

  test('a user message and a reply without a block are searched as they are', () => {
    const plain = 'Use `Stack(` in **code**.';
    expect(searchText(plain)).toBe(plain);
    const s = { messages: [{ message: { role: 'user', content: `${F}openui-lang\nroot = Stack([])\n${F}` } }] } as unknown as SessionResponse;
    expect(sessionText(s)).toContain('root = stack([])');
  });
});

describe('export (21, 20)', () => {
  test('a block is exported as its text, then the original fence inside <details>', () => {
    const out = exportText(reply);
    expect(out).toBe([
      'Here is the comparison.',
      '',
      'Language | Users',
      'Python | 15.7',
      'Rust | 3.2',
      '',
      '<details>',
      '<summary>Interface (OpenUI source)</summary>',
      '',
      `${F}openui-lang`,
      TABLE,
      F,
      '',
      '</details>',
      '',
      'Python leads.',
    ].join('\n'));
  });

  test('(20) a plain Markdown chat exports byte-identical to before', () => {
    const items = [user('Hi'), say('# Title\n\nSome `code` and\n\n```ts\nx = y()\n```\n'), say(`${F}openui-example\nroot = Stack([])\n${F}`)];
    const md = exportMarkdown('Plain', items, { exportedAt: new Date('2026-12-04T00:00:00Z') });
    expect(md).toBe([
      '# Plain', '', '_Exported: 2026-12-04T00:00:00.000Z_', '',
      '## You', '', 'Hi', '',
      '## Assistant', '', '# Title', '', 'Some `code` and', '', '```ts', 'x = y()', '```', '',
      '## Assistant', '', '```openui-example', 'root = Stack([])', '```', '',
    ].join('\n'));
    for (const it of items) if (it.kind === 'assistant') expect(exportText(it.text)).toBe(it.text);
  });

  test('a chat with a block: the export has the projection and the source', () => {
    const md = exportMarkdown('Mixed', [user('Compare'), say(reply)], { exportedAt: new Date(0) });
    expect(md).toContain('## Assistant\n\nHere is the comparison.\n\nLanguage | Users\nPython | 15.7');
    expect(md).toContain(`<details>\n<summary>Interface (OpenUI source)</summary>\n\n${F}openui-lang\n${TABLE}\n${F}\n\n</details>`);
  });
});

describe('completed-turn fold (33)', () => {
  const form = `Pick one:\n${F}openui-lang\nroot = Stack([b])\nb = Buttons([Button("Yes", @ToAssistant("yes"))])\n${F}`;
  test('hasActions: a block with a button or an action; not a block without, not Markdown', () => {
    expect(hasActions(form)).toBe(true);
    expect(hasActions(reply)).toBe(false);
    expect(hasActions('Button("x", @ToAssistant("y")) in prose')).toBe(false);
    expect(hasActions(`${F}openui-example\nb = Button("x")\n${F}`)).toBe(false);
  });

  test('a text row with an action block stays visible; other text before the final reply folds', () => {
    const items = [user('go'), tool('read_file'), say(form), tool('shell'), say('Middle.'), tool('read_file'), say(reply)];
    const rows = foldTurns(projectActivity(items, { active: false }), { active: false });
    const fold = rows.find((r) => r.kind === 'fold') as Extract<Row, { kind: 'fold' }>;
    const visibleText = rows.filter((r) => r.kind === 'text').map((r) => (r as Extract<Row, { kind: 'text' }>).item.text);
    expect(visibleText).toEqual([form, reply]);
    expect(fold.turn.rows.filter((r) => r.kind === 'text').map((r) => (r as Extract<Row, { kind: 'text' }>).item.text)).toEqual(['Middle.']);
    // Blocks are text rows, never inside activity groups.
    for (const r of rows) if (r.kind === 'activity') expect(r.group.entries.every((e) => e.kind !== 'text' as never)).toBe(true);
  });
});

describe('settings genUi (section 12)', () => {
  test('defaults, invalid values fall back, unknown fields are kept', () => {
    expect(parseSettings(null).genUi).toEqual({ render: 'rich', instructions: true });
    expect(DEFAULT_GEN_UI).toEqual({ render: 'rich', instructions: true });
    expect(parseGenUi({ render: 'plain', instructions: false })).toEqual({ render: 'plain', instructions: false });
    expect(parseGenUi({ render: 'fancy', instructions: 'no' })).toEqual({ render: 'rich', instructions: true });
    expect(parseGenUi([1])).toEqual(DEFAULT_GEN_UI);
  });

  test('a 0.6.1 settings.json without genUi loads unchanged otherwise', () => {
    const old = { schemaVersion: 1, providers: [], defaultModel: null, agentModels: {}, defaultAgent: 'team', recentFolders: ['/a'], theme: 'dark', workspace: { folders: ['/a'], collapsed: [] }, chatView: { mode: 'detailed', collapse: false, foldTurns: true }, extra: 7 };
    const s = parseSettings(JSON.stringify(old));
    const { genUi, searchUrl, instructionSources, accent, execution, cliConfig, cliShare, updates, newChat, roleModels, ...rest } = s;
    expect(roleModels).toEqual({});
    expect(newChat).toEqual({ folder: null, agent: null });
    expect(updates).toEqual({ check: true, skip: null });
    expect(accent).toBe('blue');
    expect(genUi).toEqual(DEFAULT_GEN_UI);
    expect(searchUrl).toBe('');
    expect(instructionSources).toEqual({});
    expect(execution).toEqual({ managed: false });
    expect(cliConfig).toBe(false);
    expect(cliShare).toBeNull();
    expect(rest).toEqual(old);
  });
});

describe('Agents screen', () => {
  test('instructionFiles reads the list or one path, in order', () => {
    expect(instructionFiles('agents:\n  root:\n    instruction_file: [_desktop/assistant.md, _desktop/openui-lang.md, "_desktop/presentation.md"]\n')).toEqual(['_desktop/assistant.md', '_desktop/openui-lang.md', '_desktop/presentation.md']);
    expect(instructionFiles('agents:\n  root:\n    instruction_file: notes.md\n')).toEqual(['notes.md']);
    expect(instructionFiles('# instruction_file: [x]\nagents: {}\n')).toEqual([]);
  });
});
