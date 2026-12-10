// 1.2 M1: tool discovery output, grouping under configured toolsets, search, and the shared store.
import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, test } from 'vitest';
import { MAX_SCHEMA, parseToolsets, schemaParams, textHash, toolGroups, toolMatches, type AgentTools } from '../src/runtime/tools.ts';
import { discoverTools, discoveryFor, useToolDiscovery } from '../src/stores/tool-discovery.ts';

// Real `debug toolsets --json` of v1.168.1 (root: filesystem filtered to read_file, think, sub-agent
// helper; helper: todo), captured 2026-12-10.
const FIXTURE = readFileSync('test/fixtures/debug-toolsets-v1.168.1.json', 'utf8');
const FIXTURE_CONFIG = { agents: [
  { Name: 'root', sub_agents: ['helper'], toolsets: [{ type: 'filesystem', tools: ['read_file'] }, { type: 'think' }] },
  { Name: 'helper', toolsets: [{ type: 'todo' }] },
] };

describe('parseToolsets', () => {
  test('keeps the parameters, annotations and output schema docker-agent gives', () => {
    const all = parseToolsets(FIXTURE);
    expect(all.map((a) => a.agent)).toEqual(['root', 'helper']);
    const read = all[0]!.tools.find((t) => t.name === 'read_file')!;
    expect(read.category).toBe('filesystem');
    expect(read.annotations).toMatchObject({ readOnlyHint: true, title: 'Read' });
    expect(Object.keys((read.parameters as { properties: object }).properties)).toEqual(['path', 'line', 'limit']);
    expect(read.outputSchema).toEqual({ type: 'string' });
  });
  test('null is no tools; missing and unknown fields are tolerated; nameless entries skipped', () => {
    expect(parseToolsets('null')).toEqual([]);
    expect(parseToolsets('')).toEqual([]);
    const all = parseToolsets(JSON.stringify([
      { agent: 'a', tools: [{ name: 'x', future: 1, annotations: { readOnlyHint: 'yes', title: 3 } }, { category: 'c' }, 7] },
      { agent: 'b' },
      { tools: [] },
    ]));
    expect(all).toEqual([{ agent: 'a', tools: [{ name: 'x', category: '', description: '', annotations: {} }] }, { agent: 'b', tools: [] }]);
  });
  test('output that is not the list is an error, not an empty list', () => {
    expect(() => parseToolsets('not json')).toThrow(/not JSON/);
    expect(() => parseToolsets('{"agent":"a"}')).toThrow(/not a list/);
  });
  test('schemas over the limit are dropped and marked', () => {
    const big = { type: 'object', properties: { p: { description: 'x'.repeat(MAX_SCHEMA) } } };
    const [a] = parseToolsets(JSON.stringify([{ agent: 'a', tools: [{ name: 't', parameters: big }] }]));
    expect(a!.tools[0]).toMatchObject({ name: 't', schemaTooLarge: true });
    expect(a!.tools[0]!.parameters).toBeUndefined();
  });
});

test('schemaParams lists top-level parameters with type and whether they are required', () => {
  const read = parseToolsets(FIXTURE)[0]!.tools.find((t) => t.name === 'read_file')!;
  expect(schemaParams(read.parameters)).toEqual([
    { name: 'path', type: 'string', required: true, description: 'File to read' },
    expect.objectContaining({ name: 'line', type: 'integer, optional', required: false }),
    expect.objectContaining({ name: 'limit', type: 'integer, optional', required: false }),
  ]);
  expect(schemaParams(undefined)).toEqual([]);
  expect(schemaParams({ properties: { e: { enum: ['a'] }, n: 5 } })).toEqual([
    { name: 'e', type: 'one of several', required: false, description: '' },
    { name: 'n', type: 'any', required: false, description: '' },
  ]);
});

describe('toolGroups', () => {
  test('configured toolsets of every type before discovery, tools unknown', () => {
    const g = toolGroups({ agents: [{ Name: 'root', toolsets: [{ type: 'shell' }, { type: 'some_future_type' }, { type: 'mcp', ref: 'docker:github' }] }] }, null);
    expect(g).toEqual([{ member: 'root', other: null, toolsets: [
      { index: 0, type: 'shell', name: '', filter: [], tools: null },
      { index: 1, type: 'some_future_type', name: '', filter: [], tools: null },
      { index: 2, type: 'mcp', name: '', filter: [], source: 'docker:github', tools: null },
    ] }]);
  });
  test('discovered tools land under their toolset; sub-agent transfer is "other"', () => {
    const [root, helper] = toolGroups(FIXTURE_CONFIG, parseToolsets(FIXTURE));
    expect(root!.toolsets.map((t) => [t.type, t.tools?.map((x) => x.name)])).toEqual([['filesystem', ['read_file']], ['think', ['think']]]);
    expect(root!.toolsets[0]!.filter).toEqual(['read_file']);
    expect(root!.other!.map((t) => t.name)).toEqual(['transfer_task']);
    expect(helper!.toolsets[0]!.tools!.map((t) => t.name)).toEqual(['create_todo', 'create_todos', 'update_todos', 'list_todos']);
    expect(helper!.other).toEqual([]);
  });
  test('MCP tools by name prefix; one unnamed server gets the rest; ambiguity is never guessed', () => {
    const tools: AgentTools[] = [{ agent: 'a', tools: [
      { name: 'gh_issue', category: 'mcp', description: '' },
      { name: 'plain', category: 'mcp', description: '' },
      { name: 'run_shell', category: 'shell', description: '' },
    ] }];
    const one = toolGroups({ agents: [{ Name: 'a', toolsets: [{ type: 'mcp', name: 'gh', remote: { url: 'https://x.example.test/mcp' } }, { type: 'mcp', command: 'srv' }, { type: 'shell' }] }] }, tools)[0]!;
    expect(one.toolsets.map((t) => t.tools?.map((x) => x.name))).toEqual([['gh_issue'], ['plain'], ['run_shell']]);
    expect(one.toolsets[0]!.source).toBe('https://x.example.test/mcp');
    expect(one.other).toEqual([]);
    const two = toolGroups({ agents: [{ Name: 'a', toolsets: [{ type: 'mcp', command: 's1' }, { type: 'mcp', command: 's2' }, { type: 'shell' }, { type: 'shell' }] }] }, tools)[0]!;
    expect(two.toolsets.every((t) => t.tools === null && t.unattributed)).toBe(true);
    expect(two.other!.map((t) => t.name)).toEqual(['gh_issue', 'plain', 'run_shell']);
  });
  test('a member the discovery does not list has no tools, not unknown ones', () => {
    const [m] = toolGroups({ agents: [{ name: 'lonely', toolsets: [{ type: 'shell' }] }] }, []);
    expect(m!.toolsets[0]!.tools).toEqual([]);
    expect(m!.other).toEqual([]);
  });
});

test('toolMatches searches name, title and description', () => {
  const t = { name: 'read_file', category: 'filesystem', description: 'Read the contents', annotations: { title: 'Viewer' } };
  expect(toolMatches(t, '')).toBe(true);
  expect(toolMatches(t, 'READ_')).toBe(true);
  expect(toolMatches(t, 'viewer')).toBe(true);
  expect(toolMatches(t, 'contents')).toBe(true);
  expect(toolMatches(t, 'shell')).toBe(false);
});

describe('discovery store', () => {
  beforeEach(() => useToolDiscovery.setState({ byFile: {}, running: {} }));
  test('a result belongs to the file content it ran on', async () => {
    const h = textHash('agents: a');
    const d = await discoverTools('/s/a.yaml', h, async () => FIXTURE, () => 5);
    expect(d).toMatchObject({ state: 'done', at: 5 });
    expect(discoveryFor(useToolDiscovery.getState(), '/s/a.yaml', h)).toBe(d);
    expect(discoveryFor(useToolDiscovery.getState(), '/s/a.yaml', textHash('agents: b'))).toBeNull();
    expect(discoveryFor(useToolDiscovery.getState(), '/s/b.yaml', h)).toBeNull();
    expect(textHash('agents: a')).not.toBe(textHash('agents: b'));
  });
  test('failure, time-out and unreadable output are kept as such', async () => {
    expect(await discoverTools('/f1', 'h', async () => { throw new Error('boom'); })).toMatchObject({ state: 'failed', error: 'boom' });
    expect(await discoverTools('/f2', 'h', async () => { throw Object.assign(new Error('slow'), { timedOut: true }); })).toMatchObject({ state: 'timeout', error: 'slow' });
    expect(await discoverTools('/f3', 'h', async () => 'garbage')).toMatchObject({ state: 'failed' });
    expect(useToolDiscovery.getState().running).toEqual({});
  });
  test('a second discovery of the same file while one runs does nothing; other files run', async () => {
    let release!: (v: string) => void;
    let runs = 0;
    const slow = () => { runs++; return new Promise<string>((r) => (release = r)); };
    const first = discoverTools('/f', 'h', slow);
    expect(await discoverTools('/f', 'h', slow)).toBeNull();
    expect(useToolDiscovery.getState().running['/f']).toBe(true);
    await discoverTools('/g', 'h', async () => 'null');
    release('null');
    expect(await first).toMatchObject({ state: 'done', tools: [] });
    expect(runs).toBe(1);
  });
});
