// 1.2 M2: adding and removing toolsets of an agent file as line edits.
import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import { removeToolset } from '../src/runtime/mcp.ts';
import { hasYamlReferences, isOneClick, ONE_CLICK_TYPES, parseToolsetTypes, planAdd, planRemove } from '../src/runtime/toolset-edit.ts';

const FILE = [
  '# my agent',
  'agents:',
  '  root:',
  '    model: auto',
  '    toolsets:',
  '      - type: filesystem',
  '        tools: [read_file]  # only reading',
  '      # the shell is for builds',
  '      - type: shell',
  '      - type: mcp',
  '        name: "gh"',
  '        remote:',
  '          url: https://x.example.test/mcp',
  '    instruction: |',
  '      Work.',
  '  helper:',
  '    model: auto',
  '    toolsets:',
  '      - type: todo',
  '    instruction: Keep the list.',
  '',
].join('\n');
const CONFIG = { agents: [
  { Name: 'root', toolsets: [{ type: 'filesystem' }, { type: 'shell' }, { type: 'mcp', name: 'gh' }] },
  { Name: 'helper', toolsets: [{ type: 'todo' }] },
] };

describe('planAdd', () => {
  test('appends a bare toolset to the member, other lines unchanged', () => {
    const out = planAdd(FILE, CONFIG, 'root', 'think');
    expect(out).toBe(FILE.replace('          url: https://x.example.test/mcp\n', '          url: https://x.example.test/mcp\n      - type: think\n'));
    expect(planAdd(FILE, CONFIG, 'helper', 'shell')).toContain('      - type: todo\n      - type: shell\n    instruction: Keep the list.');
  });
  test('keeps CRLF', () => {
    const out = planAdd(FILE.replace(/\n/g, '\r\n'), CONFIG, 'helper', 'memory');
    expect(out).toBe(planAdd(FILE, CONFIG, 'helper', 'memory').replace(/\n/g, '\r\n'));
  });
  test('adds the toolsets key when the member has none', () => {
    expect(planAdd('agents:\n  root:\n    model: auto\n', { agents: [{ Name: 'root' }] }, 'root', 'todo')).toBe('agents:\n  root:\n    model: auto\n    toolsets:\n      - type: todo\n');
  });
  test('refuses duplicates, types that need settings, flow style and YAML references', () => {
    expect(() => planAdd(FILE, CONFIG, 'root', 'shell')).toThrow(/already has a shell toolset/);
    expect(() => planAdd(FILE, CONFIG, 'root', 'mcp')).toThrow(/needs settings/);
    expect(() => planAdd('agents:\n  root:\n    toolsets: [{type: shell}]\n', { agents: [{ Name: 'root' }] }, 'root', 'todo')).toThrow(/flow style/);
    expect(() => planAdd('x: &base\n  a: 1\nagents:\n  root:\n    <<: *base\n', { agents: [{ Name: 'root' }] }, 'root', 'todo')).toThrow(/anchors or references/);
  });
});

describe('removeToolset', () => {
  test('removes exactly the item; a comment before the next item stays', () => {
    expect(removeToolset(FILE, 'root', 0, { type: 'filesystem' })).toBe(FILE.replace('      - type: filesystem\n        tools: [read_file]  # only reading\n', ''));
    expect(removeToolset(FILE, 'root', 1, { type: 'shell' })).toBe(FILE.replace('      - type: shell\n', ''));
    expect(removeToolset(FILE, 'root', 2, { type: 'mcp', name: 'gh' })).toBe(FILE.replace('      - type: mcp\n        name: "gh"\n        remote:\n          url: https://x.example.test/mcp\n', ''));
  });
  test('the last toolset takes the key with it; CRLF kept', () => {
    expect(removeToolset(FILE, 'helper', 0, { type: 'todo' })).toBe(FILE.replace('    toolsets:\n      - type: todo\n    instruction: Keep', '    instruction: Keep'));
    const crlf = FILE.replace(/\n/g, '\r\n');
    expect(removeToolset(crlf, 'helper', 0, { type: 'todo' })).toBe(removeToolset(FILE, 'helper', 0, { type: 'todo' }).replace(/\n/g, '\r\n'));
    expect(removeToolset('agents:\n  a:\n    toolsets:\n      # keep me\n      - type: todo\n', 'a', 0, { type: 'todo' })).toBe('agents:\n  a:\n    toolsets: []\n      # keep me\n');
  });
  test('refuses an item that is not the expected one, a missing index, flow items', () => {
    expect(() => removeToolset(FILE, 'root', 1, { type: 'filesystem' })).toThrow(/not where it was/);
    expect(() => removeToolset(FILE, 'root', 2, { type: 'mcp', name: 'other' })).toThrow(/not where it was/);
    expect(() => removeToolset(FILE, 'root', 9, { type: 'shell' })).toThrow(/no toolset number 10/);
    expect(() => removeToolset('agents:\n  a:\n    toolsets:\n      - {type: todo}\n', 'a', 0, { type: 'todo' })).toThrow(/flow style/);
    expect(() => removeToolset('agents:\n  a:\n    model: auto\n', 'a', 0, { type: 'todo' })).toThrow(/no toolsets list/);
  });
  test('planRemove refuses YAML references', () => {
    expect(() => planRemove('agents:\n  a: &x\n    toolsets:\n      - type: todo\n', 'a', 0, { type: 'todo' })).toThrow(/anchors or references/);
  });
});

test('YAML references: anchors, aliases, merge keys; not inside quotes or comments', () => {
  expect(hasYamlReferences('a: &b 1')).toBe(true);
  expect(hasYamlReferences('a: *b')).toBe(true);
  expect(hasYamlReferences('  <<: x')).toBe(true);
  expect(hasYamlReferences('a: "use *bold* & co"')).toBe(false);
  expect(hasYamlReferences('a: 1  # see *notes')).toBe(false);
  expect(hasYamlReferences('instruction: Read files & answer')).toBe(false);
});

test('YAML references: Markdown in a block scalar is text, not an alias (review finding 3)', () => {
  const md = 'agents:\n  a:\n    instruction: |\n      Be *very* careful.\n\n      Run `ls *-test`.\n    toolsets:\n      - type: shell\n';
  expect(hasYamlReferences(md)).toBe(false);
  expect(hasYamlReferences(md.replace('\n', '\r\n'))).toBe(false);
  expect(hasYamlReferences('a:\n  b: >-\n    *text*\n  c: *alias\n')).toBe(true);
  expect(hasYamlReferences('- |\n  *x*\n- *y\n')).toBe(true);
});

test('toolset types from the engine; the one-click list is a subset of them', () => {
  // Real `toolsets --format json` of v1.168.1 is a list of {type, summary, docs}.
  const types = parseToolsetTypes(JSON.stringify([{ type: 'shell', summary: 'Execute shell commands', docs: 'https://docker.github.io/docker-agent/tools/shell' }, { type: 'x', docs: 'javascript:alert(1)' }, { nope: 1 }]));
  expect(types).toEqual([{ type: 'shell', summary: 'Execute shell commands', docs: 'https://docker.github.io/docker-agent/tools/shell' }, { type: 'x', summary: '', docs: '' }]);
  expect(() => parseToolsetTypes('{}')).toThrow();
  expect(isOneClick('shell')).toBe(true);
  expect(isOneClick('mcp')).toBe(false);
  const fixture = JSON.parse(readFileSync('test/fixtures/toolset-types-v1.168.1.json', 'utf8')) as { type: string }[];
  for (const t of ONE_CLICK_TYPES) expect(fixture.map((f) => f.type)).toContain(t);
});
