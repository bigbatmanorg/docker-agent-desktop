// Roadmap 0.5 milestone 13: the compact activity view's projection (docs/ACTIVITY-VIEW.md). The
// numbers in the test names are the cases of the roadmap's "Done when" list.
import { describe, expect, test } from 'vitest';
import { classify, foldLabel, foldTurns, formatDuration, itemKey, projectActivity, rowItemIds, shellFailed, type ActivityGroup, type Row } from '../src/client/activity.ts';
import type { TimelineItem, ToolStatus } from '../src/client/reducer.ts';

let seq = 0;
const base = (o: Partial<TimelineItem> = {}) => ({ id: `r1-${++seq}`, sessionId: 's', attribution: 'explicit' as const, agent: 'root', receivedAt: 1000 * seq, ...o });
const user = (text = 'go', o: Partial<TimelineItem> = {}): TimelineItem => ({ ...base(o), kind: 'user', text, parts: null, messageId: null, position: null }) as TimelineItem;
const say = (text: string, reasoning = '', o: Record<string, unknown> = {}): TimelineItem => ({ ...base(), kind: 'assistant', messageId: `msg${seq}`, text, reasoning, done: true, ...o }) as TimelineItem;
const tool = (name: string, args: unknown = {}, status: ToolStatus = 'done', o: Record<string, unknown> = {}): TimelineItem =>
  ({ ...base(), kind: 'tool', toolCallId: `c${seq}`, name, category: null, definition: null, argsText: JSON.stringify(args), args, argsValid: true, output: '', outputTruncated: false, response: 'ok', result: undefined, isError: status === 'error', status, confirmationMetadata: null, blockedMessage: null, ...o }) as TimelineItem;
const notice = (level: 'info' | 'warning' | 'error', eventType = 'hook', o: Record<string, unknown> = {}): TimelineItem => ({ ...base(), kind: 'notice', level, eventType, text: eventType, raw: {}, ...o }) as TimelineItem;
const delegation = (childAgent: string, status: 'running' | 'completed' = 'completed'): TimelineItem => ({ ...base(), kind: 'delegation', childSessionId: `child-${childAgent}`, childAgent, status }) as TimelineItem;

const groups = (rows: Row[]) => rows.filter((r) => r.kind === 'activity').map((r) => (r as { group: ActivityGroup }).group);
/** Every input item appears once (an assistant item with reasoning and text twice: once each part). */
function checkAll(items: TimelineItem[], rows: Row[]) {
  const out = rows.flatMap(rowItemIds);
  const twice = new Set(items.filter((i) => i.kind === 'assistant' && i.reasoning.trim() && (i.text.trim() || i.parts?.length)).map((i) => i.id));
  for (const i of items) expect(out.filter((x) => x === i.id).length, i.id).toBe(twice.has(i.id) ? 2 : 1);
  expect(out.length).toBe(items.length + twice.size);
  const keys = rows.map((r) => r.key);
  expect(new Set(keys).size).toBe(keys.length);
}
const project = (items: TimelineItem[], active = false) => {
  const rows = projectActivity(items, { active });
  checkAll(items, rows);
  return rows;
};

describe('classify (spec 4.2)', () => {
  const table: [string, string][] = [
    ['think', 'thinking'], ['read_file', 'read'], ['read_multiple_files', 'read'], ['read_skill_file', 'read'],
    ['search_files_content', 'search'], ['lsp_references', 'search'], ['lsp_workspace_symbols', 'search'], ['lsp_document_symbols', 'search'], ['lsp_definition', 'search'], ['lsp_implementations', 'search'],
    ['directory_tree', 'explore'], ['list_directory', 'explore'],
    ['edit_file', 'edit'], ['lsp_rename', 'edit'], ['lsp_format', 'edit'], ['lsp_code_actions', 'edit'],
    ['write_file', 'create'], ['create_directory', 'create'], ['remove_directory', 'delete'],
    ['shell', 'command'], ['run_background_job', 'command'], ['list_background_jobs', 'command'], ['wait_background_job', 'command'],
    ['fetch', 'web'], ['open_url', 'web'],
    ['create_todo', 'plan'], ['create_todos', 'plan'], ['update_todos', 'plan'], ['list_todos', 'plan'],
    ['read_skill', 'skill'], ['run_skill', 'skill'],
    ['add_memory', 'memory'], ['get_memories', 'memory'], ['search_memories', 'memory'], ['update_memory', 'memory'], ['delete_memory', 'memory'],
    ['transfer_task', 'delegate'], ['handoff', 'delegate'], ['run_background_agent', 'delegate'], ['wait_background_agents', 'delegate'],
    ['user_prompt', 'ask'],
    ['lsp_hover', 'generic'], ['lsp_diagnostics', 'generic'], ['git_status', 'generic'], ['no_such_tool', 'generic'],
  ];
  test.each(table)('%s → %s', (name, cat) => expect(classify(tool(name))).toBe(cat));
  test('by category; MCP tools, no definition, a definition without category', () => {
    expect(classify(tool('add_task', {}, 'done', { category: 'tasks' }))).toBe('plan');
    expect(classify(tool('lsp_whatever', {}, 'done', { category: 'lsp' }))).toBe('search');
    expect(classify(tool('read_file', {}, 'done', { category: 'mcp' }))).toBe('generic');
    expect(classify(tool('fixture_echo', {}, 'done', { category: 'mcp' }))).toBe('generic');
    expect(classify(tool('custom', {}, 'done', { category: null, definition: null }))).toBe('generic');
    expect(classify(tool('custom', {}, 'done', { category: null, definition: { name: 'custom' } }))).toBe('generic');
    expect(classify(tool('x', {}, 'done', { category: null, definition: { name: 'x', category: 'fetch' } }))).toBe('web');
    expect(classify(say('', 'r'))).toBe('thinking');
    expect(classify(delegation('helper'))).toBe('delegate');
  });
});

describe('projectActivity (spec 4.3–4.5)', () => {
  test('(1) one tool call', () => {
    const rows = project([user(), tool('read_file', { path: 'a' })]);
    expect(rows.map((r) => r.kind)).toEqual(['item', 'activity']);
    expect(groups(rows)[0]!.label).toBe('Read 1 file');
  });
  test('(2) eight reads → one subgroup "Read 8 files"; distinct paths', () => {
    const reads = Array.from({ length: 8 }, (_, i) => tool('read_file', { path: `f${i}` }));
    const g = groups(project([user(), ...reads]))[0]!;
    expect(g.subgroups).toHaveLength(1);
    expect(g.label).toBe('Read 8 files');
    expect(groups(project([user(), tool('read_file', { path: 'a' }), tool('read_file', { path: 'a' })]))[0]!.label).toBe('Read 1 file');
    expect(groups(project([user(), tool('read_file', { path: 'a' }), tool('read_file', {})]))[0]!.label).toBe('Read 2 files');
  });
  test('(3) read, search, shell → three subgroups, "3 tools used"', () => {
    const g = groups(project([user(), tool('read_file', { path: 'a' }), tool('search_files_content'), tool('shell', { cmd: 'ls' })]))[0]!;
    expect(g.subgroups.map((s) => s.category)).toEqual(['read', 'search', 'command']);
    expect(g.label).toBe('3 tools used');
  });
  test('(4) reasoning then tools; a group of only reasoning reads "Thought"', () => {
    const g = groups(project([user(), say('', 'hmm'), tool('read_file', { path: 'a' })]))[0]!;
    expect(g.subgroups.map((s) => s.category)).toEqual(['thinking', 'read']);
    expect(g.label).toBe('1 tool used');
    expect(groups(project([user(), say('', 'hmm'), say('done', '')]))[0]!.label).toBe('Thought');
  });
  test('(5) reasoning-only and empty assistant items between tools stay in the group', () => {
    const rows = project([user(), tool('read_file', { path: 'a' }), say('', 'more'), say('', ''), tool('read_file', { path: 'b' })]);
    expect(groups(rows)).toHaveLength(1);
    expect(rows).toHaveLength(2);
  });
  test('(6) text between tools splits; reasoning + text → reasoning member and text row', () => {
    const mixed = say('Now I edit.', 'why');
    const rows = project([user(), tool('read_file', { path: 'a' }), mixed, tool('edit_file', { path: 'a' })]);
    expect(rows.map((r) => r.kind)).toEqual(['item', 'activity', 'text', 'activity']);
    expect(groups(rows)[0]!.entries.map((e) => e.kind)).toEqual(['tool', 'reasoning']);
    expect(rows[2]!.key).toBe(`${itemKey(mixed)}:text`);
  });
  test('(7) streamed reasoning growing over several states keeps the group key', () => {
    const r = say('', 'a', { done: false });
    const t1 = tool('read_file', { path: 'a' }, 'running');
    const key1 = groups(project([user(), r, t1], true))[0]!.key;
    const r2 = { ...r, reasoning: 'a longer reasoning' } as TimelineItem;
    const key2 = groups(project([user(), r2, t1], true))[0]!.key;
    expect(key2).toBe(key1);
    const withText = { ...r2, text: 'Done.' } as TimelineItem;
    const rows = project([user(), withText, t1], true);
    expect(rows[1]!.key).toBe(key1);
  });
  test('(8) a parallel batch finishing out of order: live until the last, current never moves back', () => {
    const a = tool('read_file', { path: 'a' }, 'running');
    const b = tool('search_files_content', {}, 'running');
    const c = tool('list_directory', {}, 'running');
    const states: TimelineItem[][] = [
      [a, b, c],
      [a, b, { ...c, status: 'done' } as TimelineItem],
      [{ ...a, status: 'done' } as TimelineItem, b, { ...c, status: 'done' } as TimelineItem],
    ];
    const labels = states.map((s) => groups(project([user(), ...s], true))[0]!);
    expect(labels.map((g) => g.state)).toEqual(['live', 'live', 'live']);
    expect(labels.map((g) => g.current)).toEqual([2, 2, 2]);
    expect(labels[0]!.label).toBe('Exploring directories… · 2 more running');
    expect(labels[1]!.label).toBe('Exploring directories… · 2 more running');
    expect(labels[2]!.label).toBe('Exploring directories… · 1 more running');
    const done = groups(project([user(), ...states[2]!.map((i) => ({ ...i, status: 'done' }) as TimelineItem)], true))[0]!;
    expect(done.state).toBe('settled');
    expect(done.label).toBe('3 tools used');
    expect(groups(project([user(), tool('shell', {}, 'running'), tool('shell', {}, 'running')], true))[0]!.label).toBe('Running 2 commands…');
  });
  test('(9) streaming arguments with partial and invalid JSON, live output', () => {
    const t = tool('read_file', undefined, 'streaming-args', { argsText: '{"pa', argsValid: false, output: 'partial' });
    const g = groups(project([user(), t], true))[0]!;
    expect(g.state).toBe('live');
    expect(g.label).toBe('Reading 1 file…');
  });
  test('(10) unknown tool and MCP names are generic', () => {
    const g = groups(project([user(), tool('no_such_tool'), tool('fixture_echo', {}, 'done', { category: 'mcp' })]))[0]!;
    expect(g.subgroups.map((s) => s.category)).toEqual(['generic']);
    expect(g.label).toBe('Used 2 tools');
  });
  test('(11) error, rejected, blocked counted as failed; retracted shown, not counted; a failing shell', () => {
    const g = groups(project([user(), tool('read_file', { path: 'a' }, 'error'), tool('read_file', { path: 'b' }, 'rejected'), tool('read_file', { path: 'c' }, 'blocked'), tool('read_file', { path: 'd' }, 'retracted'), tool('read_file', { path: 'e' })]))[0]!;
    expect(g.failed).toBe(3);
    expect(g.label).toBe('Read 4 files · 3 failed');
    const sh = groups(project([user(), tool('shell', { cmd: 'exit 3' }, 'done', { response: 'Error executing command: exit status 3\nOutput:' })]))[0]!;
    expect(sh.failed).toBe(1);
    expect(sh.label).toBe('Ran 1 command · 1 failed');
    expect(shellFailed('[shell-hint] use ;\n\nError executing command: exit status 1')).toBe(true);
    expect(shellFailed('checked')).toBe(false);
  });
  test('(12) awaiting approval → waiting; elicitations are rows of their own', () => {
    const elicit = { ...base(), kind: 'elicitation', elicitationId: 'e', message: 'q', mode: null, schema: null, url: null, meta: null, status: 'pending', answer: null } as TimelineItem;
    const rows = project([user(), tool('write_file', { path: 'a' }, 'awaiting-approval'), elicit, tool('read_file', { path: 'a' })], true);
    expect(rows.map((r) => r.kind)).toEqual(['item', 'activity', 'item', 'activity']);
    expect(groups(rows)[0]!.waiting).toBe(1);
    expect(groups(rows)[0]!.state).toBe('live');
  });
  test('(13) a stopped or disconnected turn settles its group', () => {
    const g = groups(project([user(), tool('shell', {}, 'running'), say('', 'r', { done: false })], false))[0]!;
    expect(g.state).toBe('settled');
    expect(g.running).toBe(0);
  });
  test('warning and error notices, gaps, unknown and shell items are rows; info notes join groups; agent_switching splits', () => {
    const gap = { ...base(), kind: 'gap', text: 'gap' } as TimelineItem;
    const items = [user(), notice('info', 'mcp_init'), tool('read_file', { path: 'a' }), notice('info', 'tool_result'), notice('warning'), tool('read_file', { path: 'b' }), gap, tool('read_file', { path: 'c' }), notice('info', 'agent_switching'), tool('read_file', { path: 'd' })];
    const rows = project(items);
    expect(rows.map((r) => r.kind)).toEqual(['item', 'activity', 'item', 'activity', 'item', 'activity', 'item', 'activity']);
    expect(groups(rows)[0]!.entries.map((e) => e.kind)).toEqual(['tool', 'note', 'note']);
    expect(groups(rows)[0]!.label).toBe('Read 1 file');
    // Info notes before a boundary stay rows.
    expect(project([user(), notice('info'), user()]).map((r) => r.kind)).toEqual(['item', 'item', 'item']);
  });
  test('(17) history items give the same tool keys as the live items of the turn', () => {
    const live = tool('read_file', { path: 'a' });
    const stored = { ...live, id: 'h7' } as TimelineItem;
    expect(groups(project([user(), stored]))[0]!.key).toBe(groups(project([user(), live]))[0]!.key);
    const liveText = say('hi');
    expect(project([{ ...liveText, id: 'h9' } as TimelineItem])[0]!.key).toBe(project([liveText])[0]!.key);
  });
  test('(18) history of earlier turns plus live items of this turn: no duplicate row', () => {
    const history = [{ ...user('one'), id: 'h1' } as TimelineItem, { ...tool('read_file', { path: 'a' }), id: 'h2' } as TimelineItem, { ...say('done'), id: 'h3' } as TimelineItem];
    const live = [user('two'), tool('read_file', { path: 'b' }, 'running'), say('', '', { done: false })];
    const rows = project([...history, ...live], true);
    expect(rows.map((r) => r.kind)).toEqual(['item', 'activity', 'text', 'item', 'activity']);
    expect(groups(rows).map((g) => g.state)).toEqual(['settled', 'live']);
  });
  test('(19) team: another agent or session never shares a group', () => {
    const rows = project([user(), tool('transfer_task', { agent: 'helper' }), delegation('helper'), { ...tool('read_file', { path: 'x' }), agent: 'helper' } as TimelineItem, tool('read_file', { path: 'y' })]);
    expect(groups(rows).map((g) => [g.agent, g.label])).toEqual([['root', 'Delegated to helper'], ['helper', 'Read 1 file'], ['root', 'Read 1 file']]);
    const two = groups(project([user(), delegation('a'), delegation('b')]))[0]!;
    expect(two.subgroups).toHaveLength(2);
    expect(two.label).toBe('Delegated 2 tasks');
    const live = groups(project([user(), tool('transfer_task', { agent: 'helper' }, 'running'), delegation('helper', 'running')], true))[0]!;
    expect(live.label).toBe('Delegating to helper…');
  });
  test('(23) receivedAt 0 and uncorrelated attribution', () => {
    const t = { ...tool('read_file', { path: 'a' }), receivedAt: 0, attribution: 'uncorrelated', sessionId: null } as TimelineItem;
    const rows = project([user(), t, tool('read_file', { path: 'b' })]);
    expect(groups(rows)).toHaveLength(2);
  });
  test('(27) malformed arguments and unknown fields', () => {
    const t = { ...tool('edit_file', undefined, 'done', { argsText: 'not json', argsValid: false }), extra: { weird: true } } as unknown as TimelineItem;
    expect(groups(project([user(), t]))[0]!.label).toBe('Edited 1 file');
    const odd = tool('read_file', 'a string', 'done');
    expect(groups(project([user(), odd]))[0]!.label).toBe('Read 1 file');
  });
  test('(24) 5 000 tool items: median of 20 runs (logged)', () => {
    const cats = ['read_file', 'search_files_content', 'shell', 'edit_file'];
    const items: TimelineItem[] = [user()];
    for (let i = 0; i < 5000; i++) {
      items.push(tool(cats[Math.floor(i / 7) % 4]!, { path: `f${i % 50}` }));
      if (i % 40 === 39) items.push(say(`text ${i}`));
    }
    const times: number[] = [];
    for (let i = 0; i < 20; i++) {
      const t0 = performance.now();
      projectActivity(items, { active: false });
      times.push(performance.now() - t0);
    }
    times.sort((a, b) => a - b);
    console.log(`[activity perf] 5000 tool items: median ${times[10]!.toFixed(2)} ms, max ${times[19]!.toFixed(2)} ms`);
    expect(times[10]).toBeGreaterThan(0);
  });
});

describe('turn fold (spec 4.8)', () => {
  test('labels and durations', () => {
    expect(formatDuration(400)).toBe('<1s');
    expect(formatDuration(42_000)).toBe('42s');
    expect(formatDuration(185_000)).toBe('3m 5s');
    const u = { ...user(), receivedAt: 10_000 } as TimelineItem;
    expect(foldLabel(u, { ...say('x'), receivedAt: 52_000 } as TimelineItem, false)).toBe('Worked for 42s');
    expect(foldLabel(u, { ...say('x'), receivedAt: 52_000 } as TimelineItem, true)).toBe('Stopped after 42s');
    expect(foldLabel(u, { ...say('x'), receivedAt: 0 } as TimelineItem, false)).toBe('Show activity');
    expect(foldLabel(u, { ...say('x'), id: 'h3', receivedAt: 52_000 } as TimelineItem, false)).toBe('Show activity');
  });
  test('a finished turn folds all but the final text; attention stays; the running turn does not fold', () => {
    const warn = notice('warning');
    const items = [user('one'), tool('read_file', { path: 'a' }), say('Middle.'), tool('shell'), warn, say('Final.'), user('two'), tool('read_file', { path: 'b' }, 'running')];
    const rows = projectActivity(items, { active: true });
    const folded = foldTurns(rows, { active: true });
    expect(folded.map((r) => r.kind)).toEqual(['item', 'fold', 'item', 'text', 'item', 'activity']);
    const fold = folded[1] as Extract<Row, { kind: 'fold' }>;
    expect(fold.turn.rows.map((r) => r.kind)).toEqual(['activity', 'text', 'activity']);
    expect(fold.turn.label).toMatch(/^Worked for /);
    expect((folded[3] as { item: { text: string } }).item.text).toBe('Final.');
    // Nothing lost.
    expect(folded.flatMap(rowItemIds).sort()).toEqual(rows.flatMap(rowItemIds).sort());
    // A turn with one text row and no activity is not folded.
    expect(foldTurns(projectActivity([user(), say('Just text.')], { active: false }), { active: false }).map((r) => r.kind)).toEqual(['item', 'text']);
    // Stopped.
    const r2 = projectActivity([user('x'), tool('shell'), say('end')], { active: false });
    expect((foldTurns(r2, { active: false, stoppedUsers: new Set([r2[0]!.key]) })[1] as Extract<Row, { kind: 'fold' }>).turn.label).toMatch(/^Stopped after /);
  });
});
