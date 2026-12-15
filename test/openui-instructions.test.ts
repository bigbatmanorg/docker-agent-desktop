// Roadmap milestone 14 step 5: the generated openui-lang reference, the presentation policy and the
// staging of the built-in agents' `_desktop/` instruction files (docs/GENERATIVE-UI.md section 8).
// Numbers are the roadmap's acceptance list.
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterAll, describe, expect, test, vi } from 'vitest';

vi.mock('@neutralinojs/lib', () => {
  const fail = new Proxy({}, { get: () => async () => { throw new Error('no native host in tests'); } });
  return { filesystem: fail, os: fail, app: fail, events: fail, init: () => {}, window: fail, computer: fail, clipboard: fail };
});

import { builtinCalls, parseBlock } from '../src/client/openui-text.ts';
import { splitResponse } from '../src/client/openui-split.ts';
import { estimateTokens, EXAMPLES, openuiPrompt } from '../src/openui/prompt.ts';
import { ACTIONS, COMPONENT_NAMES, componentTable } from '../src/openui/registry.ts';
import { BUILT_IN_AGENTS, SHARED_FILES, PLAIN_POLICY, stageAgents, withRoleModels, type StageOps } from '../src/runtime/staging.ts';
import { TEAM_ROLES, parseRoleModels, teamRoleRefs } from '../src/runtime/models.ts';

const shared = (name: string) => readFileSync(resolve('resources/agents/_desktop', name), 'utf8');

describe('openui-lang.md', () => {
  test('(22) equals a fresh generation (run npm run gen:openui) and fits the budget with the policy', () => {
    expect(shared('openui-lang.md'), 'resources/agents/_desktop/openui-lang.md is stale: run npm run gen:openui').toBe(openuiPrompt());
    expect(estimateTokens(shared('openui-lang.md') + shared('presentation.md'))).toBeLessThanOrEqual(4000);
  });

  test('milestone 25 (GUI finding F6): check_canvas\'s component table equals a fresh generation from the registry', () => {
    const table = JSON.parse(readFileSync(resolve('bridge/openui-components.json'), 'utf8')) as Record<string, [string, string[]][]>;
    expect(table, 'bridge/openui-components.json is stale: run npm run gen:openui').toEqual(componentTable());
    expect(Object.keys(table)).toEqual(COMPONENT_NAMES);
    expect(table.Card![1]).toEqual(['variant', ['card', 'sunk', 'clear']]);
  });

  test('milestone 26 (GUI finding G2): check_canvas\'s list of @functions equals the ones the parser evaluates', () => {
    const calls = JSON.parse(readFileSync(resolve('bridge/openui-calls.json'), 'utf8')) as string[];
    expect(calls, 'bridge/openui-calls.json is stale: run npm run gen:openui').toEqual(builtinCalls());
    expect(calls).toEqual(expect.arrayContaining(['Round', 'Each', 'Run', 'Count', 'Sum', 'Set', 'ToAssistant']));
    expect(calls).not.toContain('String');
    expect(calls).not.toContain('Query');
  });

  test('(23) names every registered component and action, and no other', () => {
    const text = shared('openui-lang.md');
    for (const name of COMPONENT_NAMES) expect(text, name).toMatch(new RegExp(`(^|\\n)${name}\\(`));
    const called = new Set([...text.matchAll(/(?<![@\w])([A-Z][A-Za-z]*)\(/g)].map((m) => m[1]!));
    // Syntax, not components: Action([...]) groups steps; TypeName and SomeComp are the syntax rules' placeholders.
    for (const s of ['Action', 'TypeName', 'SomeComp']) called.delete(s);
    expect([...called].filter((c) => !COMPONENT_NAMES.includes(c as never))).toEqual([]);
    const steps = new Set([...text.matchAll(/@([A-Za-z]+)\(/g)].map((m) => m[1]!));
    expect([...steps].sort()).toEqual(['OpenUrl', 'ToAssistant']);
    expect(ACTIONS).toEqual(['continue_conversation', 'open_url']);
  });

  test("Docker Agent's examples are fenced the way the splitter reads them and parse without errors", () => {
    for (const ex of EXAMPLES) {
      const blocks = splitResponse(ex).filter((s) => s.kind === 'openui');
      expect(blocks).toHaveLength(1);
      const b = blocks[0]!;
      if (b.kind !== 'openui') throw new Error('not a block');
      expect(b.closed).toBe(true);
      const r = parseBlock(b.source);
      expect(r.root?.typeName).toBe('Stack');
      expect(r.meta.errors).toEqual([]);
      expect(r.meta.unresolved ?? []).toEqual([]);
    }
  });
});

describe('built-in agent files', () => {
  test('the user-facing roots read their role text, the reference and the policy, in that order; specialists read their own files without OpenUI text', () => {
    const a = readFileSync(resolve('resources/agents/assistant.yaml'), 'utf8');
    const t = readFileSync(resolve('resources/agents/team.yaml'), 'utf8');
    expect(a).toContain('instruction_file: [_desktop/assistant.md, _desktop/computer-use.md, _desktop/openui-lang.md, _desktop/presentation.md]');
    expect(t).toContain('instruction_file: [_desktop/team-lead.md, _desktop/openui-lang.md, _desktop/presentation.md]');
    expect(a).not.toMatch(/^\s+instruction:/m);
    // coder, reviewer, tester, researcher: their own files (milestone 18 moved the text out), no OpenUI text;
    // docker-agent refuses `instruction` next to `instruction_file`.
    expect(t).not.toMatch(/^\s+instruction:/m);
    expect(t).toContain('instruction_file: [_desktop/coder.md, _desktop/computer-use.md]');
    expect(t).toContain('instruction_file: [_desktop/reviewer.md]');
    expect(t).toContain('instruction_file: [_desktop/tester.md, _desktop/computer-use.md]');
    expect(t).toContain('instruction_file: [_desktop/researcher.md, _desktop/computer-use.md]');
    expect(shared('assistant.md')).toMatch(/^You are a capable, concise assistant/);
    expect(shared('team-lead.md')).toMatch(/^You lead a small team/);
    for (const f of SHARED_FILES) expect(existsSync(resolve('resources/agents/_desktop', f)), f).toBe(true);
  });
});

// Staging on real folders under .work/, with Node's file system in place of the platform's.
const root = (() => {
  mkdirSync(resolve('.work'), { recursive: true });
  return mkdtempSync(join(resolve('.work'), 'stage-test-'));
})();
afterAll(() => rmSync(root, { recursive: true, force: true }));

const nodeOps: StageOps = {
  async remove(p) { rmSync(p, { recursive: true, force: true }); },
  async move(a, b) { renameSync(a, b); },
  async sleep() {},
  async isDirectory(p) { return existsSync(p) && statSync(p).isDirectory(); },
  async list(d) { return readdirSync(d, { withFileTypes: true }).map((e) => ({ name: e.name, path: join(d, e.name), isFile: e.isFile() })); },
  async mkdirp(p) { mkdirSync(p, { recursive: true }); },
  async writeText(p, t) { writeFileSync(p, t); },
  async copyFile(a, b) { copyFileSync(a, b); },
  async fetchText(p) { return readFileSync(join(resolve('resources'), p), 'utf8'); },
};

function folders(name: string) {
  const base = join(root, name);
  const g = join(base, 'global');
  const p = join(base, 'project');
  mkdirSync(g, { recursive: true });
  mkdirSync(p, { recursive: true });
  return { stage: join(base, 'staged'), g, p };
}

describe('stageAgents', () => {
  test('(23) a start stages the built-in YAML with instruction_file and the _desktop/ files', async () => {
    const f = folders('builtin');
    const staged = await stageAgents(f.stage, f.g, f.p, { ops: nodeOps });
    expect(staged.map((s) => `${s.name}:${s.source}`)).toEqual([...BUILT_IN_AGENTS].map((n) => `${n}:built-in`));
    expect(readdirSync(f.stage).sort()).toEqual(['_desktop', ...BUILT_IN_AGENTS.map((n) => `${n}.yaml`)]);
    expect(readFileSync(join(f.stage, 'assistant.yaml'), 'utf8')).toBe(readFileSync(resolve('resources/agents/assistant.yaml'), 'utf8'));
    for (const n of SHARED_FILES) expect(readFileSync(join(f.stage, '_desktop', n), 'utf8'), n).toBe(shared(n));
  });

  test('(24) global and project agent files are staged byte-identical; _desktop/ is staged anyway', async () => {
    const f = folders('custom');
    const own = 'agents:\n  root:\n    model: auto\n    instruction: "Mine."\r\n';
    writeFileSync(join(f.g, 'helper.yaml'), own);
    writeFileSync(join(f.p, 'local.yml'), own + '# project\n');
    await stageAgents(f.stage, f.g, f.p, { ops: nodeOps });
    expect(readFileSync(join(f.stage, 'helper.yaml'), 'utf8')).toBe(own);
    expect(readFileSync(join(f.stage, 'local.yaml'), 'utf8')).toBe(own + '# project\n');
    expect(readdirSync(join(f.stage, '_desktop')).sort()).toEqual([...SHARED_FILES].sort());
  });

  test('(25) a global assistant.yaml with its own instruction replaces the built-in one byte-identical and names no OpenUI text', async () => {
    const f = folders('replaced');
    const own = 'agents:\n  root:\n    model: auto\n    instruction: |\n      Only my words.\n';
    writeFileSync(join(f.g, 'assistant.yaml'), own);
    const staged = await stageAgents(f.stage, f.g, f.p, { ops: nodeOps });
    expect(staged.find((s) => s.name === 'assistant')?.source).toBe('global');
    expect(readFileSync(join(f.stage, 'assistant.yaml'), 'utf8')).toBe(own);
  });

  test('instructions off: the reference is empty and the policy asks for plain Markdown; the role files stay', async () => {
    const f = folders('off');
    await stageAgents(f.stage, f.g, f.p, { ops: nodeOps, instructions: false });
    expect(readFileSync(join(f.stage, '_desktop', 'openui-lang.md'), 'utf8')).toBe('');
    expect(readFileSync(join(f.stage, '_desktop', 'presentation.md'), 'utf8')).toBe(PLAIN_POLICY);
    expect(PLAIN_POLICY.trim().split('\n')).toHaveLength(2);
    expect(readFileSync(join(f.stage, '_desktop', 'assistant.md'), 'utf8')).toBe(shared('assistant.md'));
    // Staging again with them on replaces the folder.
    await stageAgents(f.stage, f.g, f.p, { ops: nodeOps });
    expect(readFileSync(join(f.stage, '_desktop', 'openui-lang.md'), 'utf8')).toBe(shared('openui-lang.md'));
  });

  test('a missing shipped file fails the staging and leaves no partial folder', async () => {
    const f = folders('broken');
    const ops = { ...nodeOps, fetchText: async (p: string) => (p.includes('_desktop') ? Promise.reject(new Error('HTTP 404')) : nodeOps.fetchText(p)) };
    await expect(stageAgents(f.stage, f.g, f.p, { ops })).rejects.toThrow(/HTTP 404/);
    expect(readdirSync(join(root, 'broken'))).not.toContain(expect.stringMatching(/staged/));
  });
});

// 1.1 M4: the members of the built-in team on their own models.
describe('stageAgents: the built-in team members\' models', () => {
  const builtInTeam = () => readFileSync(resolve('resources/agents/team.yaml'), 'utf8');

  test('withRoleModels changes only the members\' `model: auto` lines and keeps every comment', () => {
    const text = builtInTeam();
    const out = withRoleModels(text, { coder: 'gw/code-model', reviewer: 'other/review:7b', researcher: 'gw/r' });
    const changed = out.split('\n').filter((l, i) => l !== text.split('\n')[i]);
    expect(changed).toEqual(['    model: "gw/code-model"', '    model: "other/review:7b"', '    model: "gw/r"']);
    expect(out.split('\n')).toHaveLength(text.split('\n').length);
    // The lead keeps auto (it follows agentModels.team and the chat's model).
    expect(out).toMatch(/\n {2}root:\n {4}model: auto\n/);
  });

  test('the shipped team file has `model: auto` right under each member, so every role can be rewritten', () => {
    for (const role of TEAM_ROLES) expect(builtInTeam()).toMatch(new RegExp(`\\n  ${role}:\\n    model: auto\\n`));
  });

  test('a ref is written as a quoted YAML string; nothing for no refs', () => {
    expect(withRoleModels(builtInTeam(), {})).toBe(builtInTeam());
    expect(withRoleModels(builtInTeam(), { coder: 'gw/a "b" #c' })).toContain('\n  coder:\n    model: "gw/a \\"b\\" #c"\n');
  });

  test('staging writes the refs into the built-in team only; a user\'s own team file stays as it is', async () => {
    const f = folders('roles');
    await stageAgents(f.stage, f.g, f.p, { ops: nodeOps, roleModels: { coder: 'gw/c' } });
    expect(readFileSync(join(f.stage, 'team.yaml'), 'utf8')).toContain('\n  coder:\n    model: "gw/c"\n');
    expect(readFileSync(join(f.stage, 'assistant.yaml'), 'utf8')).toBe(readFileSync(resolve('resources/agents/assistant.yaml'), 'utf8'));
    const own = builtInTeam().replace('Team lead', 'My team lead');
    writeFileSync(join(f.g, 'team.yaml'), own);
    await stageAgents(f.stage, f.g, f.p, { ops: nodeOps, roleModels: { coder: 'gw/c' } });
    expect(readFileSync(join(f.stage, 'team.yaml'), 'utf8')).toBe(own);
  });

  test('settings: roleModels keeps only the team\'s roles and model refs; a removed provider\'s ref is not written', () => {
    expect(parseRoleModels({ team: { coder: 'gw/c', reviewer: 'bad', qa: 'gw/q', researcher: 'x/y' }, other: { coder: 'gw/c' } })).toEqual({ team: { coder: 'gw/c', researcher: 'x/y' } });
    for (const v of [null, [], 'x', { team: [] }, { team: {} }]) expect(parseRoleModels(v)).toEqual({});
    const s = { providers: [{ id: 'gw', kind: 'custom' as const, label: 'GW', baseUrl: 'http://example.test', keyVar: null }], defaultModel: 'gw/m', roleModels: { team: { coder: 'gw/c', reviewer: 'gone/r' } } };
    expect(teamRoleRefs(s)).toEqual({ coder: 'gw/c' });
  });
});
