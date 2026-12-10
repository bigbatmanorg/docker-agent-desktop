// Roadmap 0.8 milestone 16: the window's side of the builder (src/runtime/builder.ts).
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';
import { applyItems, builderConfig, builderFoldersToRemove, clearPending, lineDiff, mcpEnv, parseManifest, readPending, setRuleLayer, targetOf, type BuilderFs, type BuilderPlaces } from '../src/runtime/builder.ts';
import { prunableMcpDirs } from '../src/provision/tools.ts';

const fs: BuilderFs = {
  exists: async (p) => existsSync(p),
  readText: async (p) => readFileSync(p, 'utf8'),
  writeText: async (p, t) => writeFileSync(p, t),
  mkdirp: async (p) => void mkdirSync(p, { recursive: true }),
  remove: async (p) => rmSync(p, { recursive: true, force: true }),
  isDirectory: async (p) => existsSync(p) && statSync(p).isDirectory(),
  list: async (p) => readdirSync(p, { withFileTypes: true }).map((e) => ({ name: e.name, path: join(p, e.name), isFile: e.isFile(), isDirectory: e.isDirectory() })),
  copyTree: async (a, b) => cpSync(a, b, { recursive: true, errorOnExist: true, force: false }),
  move: async (a, b) => renameSync(a, b),
};

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
function tmp(): string {
  const d = mkdtempSync(join(tmpdir(), 'docker-agent-desktop-builder-'));
  dirs.push(d);
  return d;
}

const places = (root: string): BuilderPlaces => ({
  home: join(root, 'home'), folder: join(root, 'proj'), userHome: join(root, 'user'),
  staged: [{ name: 'old', source: 'global', path: join(root, 'home', 'agents', 'old.yml') }],
});

describe('targetOf', () => {
  test('computes every target from kind, layer and name', () => {
    const p = places('/r');
    expect(targetOf({ kind: 'agent', name: 'a', layer: 'global' }, p)).toBe(join('/r', 'home', 'agents', 'a.yaml'));
    expect(targetOf({ kind: 'agent', name: 'a', layer: 'project' }, p)).toBe(join('/r', 'proj', '.docker-agent-desktop', 'agents', 'a.yaml'));
    expect(targetOf({ kind: 'agent', name: 'old', layer: 'global' }, p)).toBe(join('/r', 'home', 'agents', 'old.yml'));
    expect(targetOf({ kind: 'skill', name: 'notes', layer: 'folder' }, p)).toBe(join('/r', 'proj', '.agents', 'skills', 'notes', 'SKILL.md'));
    expect(targetOf({ kind: 'skill', name: 'notes', layer: 'user' }, p)).toBe(join('/r', 'user', '.agents', 'skills', 'notes', 'SKILL.md'));
  });
  test('refuses legacy executable script tool and group changes', () => {
    const p = places('/r');
    expect(targetOf({ kind: 'tool', name: 'wc', group: 'text' }, p)).toEqual({ error: 'tool “text/wc”: script tools are no longer supported; this change is not applied' });
    expect(targetOf({ kind: 'group', name: 'text' }, p)).toEqual({ error: 'tool group “text”: script tools are no longer supported; this change is not applied' });
  });
  test('refuses names that could leave their folder', () => {
    const p = places('/r');
    for (const c of [
      { kind: 'agent', name: '../x', layer: 'global' },
      { kind: 'agent', name: 'a', layer: 'elsewhere' },
      { kind: 'skill', name: 'A/B', layer: 'folder' },
      { kind: 'skill', name: 'x', layer: 'user-home' },
      { kind: 'tool', name: 'wc', group: '../t' },
      { kind: 'tool', name: 'w.c', group: 't' },
      { kind: 'group', name: 'Text' },
    ] as const) expect(typeof targetOf(c, p)).toBe('object');
    expect(typeof targetOf({ kind: 'skill', name: 'x', layer: 'user' }, { ...p, userHome: '' })).toBe('object');
  });
});

test('parseManifest drops malformed entries and file names with separators', () => {
  const m = parseManifest(JSON.stringify({
    changes: [{ kind: 'agent', name: 'a', file: 'agent-a.txt' }, { kind: 'agent', name: 'b', file: '../x' }, { kind: 'bad', name: 'c' }, null],
    secrets: [{ name: 'GH_TOKEN', purpose: 'x' }, { name: 'bad name', purpose: 'y' }],
  }));
  expect(m.changes.map((c) => c.name)).toEqual(['a']);
  expect(m.secrets.map((s) => s.name)).toEqual(['GH_TOKEN']);
  expect(parseManifest('not json')).toEqual({ changes: [], secrets: [] });
});

describe('readPending and applyItems', () => {
  function staged(root: string) {
    const pending = join(root, 'pending');
    mkdirSync(join(pending, 'files'), { recursive: true });
    mkdirSync(join(root, 'home', 'agents'), { recursive: true });
    writeFileSync(join(root, 'home', 'agents', 'old.yml'), 'old text\n');
    writeFileSync(join(root, 'home', 'agents', 'gone.yaml'), 'bye\n');
    writeFileSync(join(pending, 'files', 'agent-new.txt'), 'new agent\n');
    writeFileSync(join(pending, 'files', 'agent-old.txt'), 'changed text\n');
    writeFileSync(join(pending, 'files', 'tool-text-wc.txt'), 'print(1)\n');
    writeFileSync(join(pending, 'manifest.json'), JSON.stringify({
      changes: [
        { kind: 'agent', name: 'new', layer: 'global', file: 'agent-new.txt' },
        { kind: 'agent', name: 'old', layer: 'global', file: 'agent-old.txt' },
        { kind: 'agent', name: 'gone', layer: 'global', delete: true },
        { kind: 'agent', name: 'never', layer: 'global', delete: true },
        { kind: 'tool', name: 'wc', group: 'text', file: 'tool-text-wc.txt' },
        { kind: 'agent', name: 'lost', layer: 'global', file: 'missing.txt' },
        { kind: 'agent', name: '../evil', layer: 'global', file: 'agent-new.txt' },
      ],
      secrets: [{ name: 'GH_TOKEN', purpose: 'GitHub' }],
    }));
    return pending;
  }
  test('lists each change with before and after text; problems are reported, not applied', async () => {
    const root = tmp();
    const s = await readPending(staged(root), places(root), fs);
    expect(s.items.map((i) => [i.change.name, i.before, i.after])).toEqual([
      ['new', null, 'new agent\n'], ['old', 'old text\n', 'changed text\n'], ['gone', 'bye\n', null],
    ]);
    expect(s.problems).toHaveLength(3);
    expect(s.problems).toContain('tool “text/wc”: script tools are no longer supported; this change is not applied');
    expect(s.secrets).toEqual([{ name: 'GH_TOKEN', purpose: 'GitHub' }]);
    expect(await readPending(join(root, 'nothing'), places(root), fs)).toEqual({ items: [], secrets: [], problems: [] });
  });
  test('Apply writes and deletes; the undo restores every file', async () => {
    const root = tmp();
    const pending = staged(root);
    const s = await readPending(pending, places(root), fs);
    const undo = await applyItems(s.items, fs);
    const a = (n: string) => join(root, 'home', 'agents', n);
    expect(readFileSync(a('new.yaml'), 'utf8')).toBe('new agent\n');
    expect(readFileSync(a('old.yml'), 'utf8')).toBe('changed text\n');
    expect(existsSync(a('gone.yaml'))).toBe(false);
    expect(existsSync(join(root, 'home', 'tools', 'text', 'wc.py'))).toBe(false);
    expect(existsSync(join(root, 'home', 'tools'))).toBe(false);
    await undo();
    expect(existsSync(a('new.yaml'))).toBe(false);
    expect(readFileSync(a('old.yml'), 'utf8')).toBe('old text\n');
    expect(readFileSync(a('gone.yaml'), 'utf8')).toBe('bye\n');
    await clearPending(pending, fs);
    expect(existsSync(pending)).toBe(false);
  });
  test('a failing write undoes the earlier ones', async () => {
    const root = tmp();
    const s = await readPending(staged(root), places(root), fs);
    let n = 0;
    const failing: BuilderFs = { ...fs, writeText: async (p, t) => { if (++n === 2) throw new Error('disk full'); writeFileSync(p, t); } };
    await expect(applyItems(s.items, failing)).rejects.toThrow('disk full');
    expect(existsSync(join(root, 'home', 'agents', 'new.yaml'))).toBe(false);
  });
});

test('builderConfig and mcpEnv', () => {
  const cfg = builderConfig({
    home: '/h', folder: '/f', projectDir: '/h/projects/f-1', agentsDir: '/h/projects/f-1/agents-7', dir: '/h/projects/f-1/builder-7', userHome: '/u',
    projectAgents: null, staged: [{ name: 'assistant', source: 'built-in', path: '/agents/assistant.yaml' }], runtime: '/rt', envFile: '/h/.env', env: { A: '1' },
  });
  expect(cfg.pendingDir).toBe(join('/h/projects/f-1/builder-7', 'pending'));
  expect(cfg.layers.assistant).toEqual({ source: 'built-in', path: '/agents/assistant.yaml' });
  expect(cfg.projectAgents).toBe('unset');
  expect(cfg.engine.envFile).toBe('/h/.env');
  expect(JSON.stringify(cfg)).not.toMatch(/key|token/i);
  const env = mcpEnv({ mcpDirs: ['/a', '/b'], builderConfig: '/c.json', pathSep: ':' });
  expect(env).toEqual({ DOCKER_AGENT_DESKTOP_MCP_DIR: '/a:/b', DOCKER_AGENT_DESKTOP_BUILDER_CONFIG: '/c.json' });
});

test('lineDiff', () => {
  expect(lineDiff('a\nb\nc\n', 'a\nx\nc\n')).toEqual([{ op: ' ', text: 'a' }, { op: '-', text: 'b' }, { op: '+', text: 'x' }, { op: ' ', text: 'c' }]);
  expect(lineDiff(null, 'n\n')).toEqual([{ op: '+', text: 'n' }]);
  expect(lineDiff('o\r\n', null)).toEqual([{ op: '-', text: 'o' }]);
});

test('folders of gone windows and old docker-agent-desktop-mcp builds are removed', () => {
  expect(builderFoldersToRemove(['builder-1', 'builder-2', 'builder-3', 'agents-1', 'builder-x'], 2, new Set([3]))).toEqual(['builder-1']);
  const now = 10 * 24 * 3600 * 1000;
  expect(prunableMcpDirs([
    { name: 'mcp-aaaaaaaaaaaa', modifiedAt: 0 }, { name: 'mcp-bbbbbbbbbbbb', modifiedAt: now }, { name: 'mcp-cccccccccccc', modifiedAt: 0 }, { name: 'docker-agent-desktop-bridge-x', modifiedAt: 0 },
  ], 'mcp-cccccccccccc', now)).toEqual(['mcp-aaaaaaaaaaaa']);
});

describe('staged rules (milestone 24)', () => {
  const rulePlaces = (root: string): BuilderPlaces => ({
    ...places(root),
    instructionTargets: { 'desktop-project': join(root, 'proj', '.docker-agent-desktop', 'AGENTS.md'), project: join(root, 'proj', 'AGENTS.md'), desktop: join(root, 'home', 'AGENTS.md'), everywhere: null },
  });
  const stageRules = (pending: string, rules: { name: string; layer: string; text: string }[]) => {
    mkdirSync(join(pending, 'files'), { recursive: true });
    for (const r of rules) writeFileSync(join(pending, 'files', `${r.name}.txt`), `${r.text}\n`);
    writeFileSync(join(pending, 'manifest.json'), JSON.stringify({ changes: rules.map((r) => ({ kind: 'instruction', name: r.name, layer: r.layer, file: `${r.name}.txt`, summary: 'why' })), secrets: [] }));
  };

  test('targetOf uses the layer\'s file; unknown layers, names and missing files are refused', () => {
    const p = rulePlaces('/r');
    expect(targetOf({ kind: 'instruction', name: 'rule-0a1b2c3d', layer: 'desktop-project' }, p)).toBe(join('/r', 'proj', '.docker-agent-desktop', 'AGENTS.md'));
    expect(targetOf({ kind: 'instruction', name: 'rule-0a1b2c3d', layer: 'everywhere' }, p)).toEqual({ error: 'rule rule-0a1b2c3d: no instruction file for “everywhere”' });
    expect(targetOf({ kind: 'instruction', name: 'rule-0a1b2c3d', layer: 'system' }, p)).toEqual({ error: 'rule rule-0a1b2c3d: no instruction file for “system”' });
    expect(targetOf({ kind: 'instruction', name: '../x', layer: 'desktop' }, p)).toEqual({ error: 'rule name “../x” is not valid' });
  });

  test('rules are appended (two to one file build on each other), shared files get the Docker Agent mark, Apply writes them', async () => {
    const root = tmp();
    const pending = join(root, 'pending');
    mkdirSync(join(root, 'proj'), { recursive: true });
    writeFileSync(join(root, 'proj', 'AGENTS.md'), '# Team\r\n- Use tabs.\r\n');
    stageRules(pending, [
      { name: 'rule-00000001', layer: 'desktop-project', text: 'Answer in English.' },
      { name: 'rule-00000002', layer: 'desktop-project', text: 'Run the tests.' },
      { name: 'rule-00000003', layer: 'project', text: 'No force pushes.' },
    ]);
    const s = await readPending(pending, rulePlaces(root), fs);
    expect(s.problems).toEqual([]);
    expect(s.items.map((i) => [i.before, i.after])).toEqual([
      [null, 'Answer in English.\n'],
      ['Answer in English.\n', 'Answer in English.\n\nRun the tests.\n'],
      ['# Team\r\n- Use tabs.\r\n', '# Team\r\n- Use tabs.\r\n\r\n<!-- added by Docker Agent -->\r\nNo force pushes.\r\n'],
    ]);
    const undo = await applyItems(s.items, fs);
    expect(readFileSync(join(root, 'proj', '.docker-agent-desktop', 'AGENTS.md'), 'utf8')).toBe('Answer in English.\n\nRun the tests.\n');
    expect(readFileSync(join(root, 'proj', 'AGENTS.md'), 'utf8')).toContain('<!-- added by Docker Agent -->\r\nNo force pushes.');
    await undo();
    expect(existsSync(join(root, 'proj', '.docker-agent-desktop', 'AGENTS.md'))).toBe(false);
    expect(readFileSync(join(root, 'proj', 'AGENTS.md'), 'utf8')).toBe('# Team\r\n- Use tabs.\r\n');
  });

  test('setRuleLayer moves a rule to another layer; unknown rules and layers change nothing', async () => {
    const root = tmp();
    const pending = join(root, 'pending');
    stageRules(pending, [{ name: 'rule-00000001', layer: 'desktop-project', text: 'Be brief.' }]);
    expect(await setRuleLayer(pending, 'rule-00000001', 'desktop', fs)).toBe(true);
    expect(await setRuleLayer(pending, 'rule-00000001', 'system', fs)).toBe(false);
    expect(await setRuleLayer(pending, 'rule-99999999', 'desktop', fs)).toBe(false);
    const s = await readPending(pending, rulePlaces(root), fs);
    expect(s.items.map((i) => [i.change.layer, i.target])).toEqual([['desktop', join(root, 'home', 'AGENTS.md')]]);
  });
});

// 1.1 M5: a whole skill folder, staged by stage_skill_folder as a tree in files/skilldir-<name>/.
describe('staged skill folders', () => {
  function stagedFolder(root: string, layer = 'folder') {
    const pending = join(root, 'pending');
    const tree = join(pending, 'files', 'skilldir-pdf-tools');
    mkdirSync(join(tree, 'references', 'deep'), { recursive: true });
    mkdirSync(join(tree, 'scripts'), { recursive: true });
    writeFileSync(join(tree, 'SKILL.md'), '---\ndescription: PDFs\n---\nbody\n');
    writeFileSync(join(tree, 'references', 'deep', 'forms.md'), 'forms\n');
    writeFileSync(join(tree, 'scripts', 'extract.py'), "print('x')\n");
    writeFileSync(join(pending, 'manifest.json'), JSON.stringify({ changes: [{ kind: 'skill-folder', name: 'pdf-tools', layer, file: 'skilldir-pdf-tools', summary: 'adds PDF tools' }], secrets: [] }));
    return pending;
  }

  test('targetOf: the skill\'s folder at either location; bad names and locations refused', () => {
    const p = places('/r');
    expect(targetOf({ kind: 'skill-folder', name: 'pdf-tools', layer: 'folder' }, p)).toBe(join('/r', 'proj', '.agents', 'skills', 'pdf-tools'));
    expect(targetOf({ kind: 'skill-folder', name: 'pdf-tools', layer: 'user' }, p)).toBe(join('/r', 'user', '.agents', 'skills', 'pdf-tools'));
    for (const c of [{ name: '../x', layer: 'folder' }, { name: 'Pdf', layer: 'folder' }, { name: 'x', layer: 'home' }]) {
      expect(typeof targetOf({ kind: 'skill-folder', ...c }, p)).toBe('object');
    }
    expect(parseManifest(JSON.stringify({ changes: [{ kind: 'skill-folder', name: 'a', file: 'skilldir-a' }] })).changes).toHaveLength(1);
    // A file name of . or .. would name the pending folder or its parent (review finding).
    for (const file of ['.', '..']) expect(parseManifest(JSON.stringify({ changes: [{ kind: 'skill-folder', name: 'a', file }] })).changes).toHaveLength(0);
  });

  test('read lists its files and SKILL.md; Apply writes the tree in one rename and the undo removes it', async () => {
    const root = tmp();
    const pending = stagedFolder(root);
    const st = await readPending(pending, places(root), fs);
    expect(st.problems).toEqual([]);
    const target = join(root, 'proj', '.agents', 'skills', 'pdf-tools');
    expect(st.items).toHaveLength(1);
    expect(st.items[0]).toMatchObject({ target, before: null, after: '---\ndescription: PDFs\n---\nbody\n' });
    expect(st.items[0]!.tree!.files).toEqual(['SKILL.md', 'references/deep/forms.md', 'scripts/extract.py']);
    const moves: [string, string][] = [];
    const undo = await applyItems(st.items, { ...fs, move: async (a, b) => { moves.push([a, b]); await fs.move(a, b); } });
    expect(readFileSync(join(target, 'references', 'deep', 'forms.md'), 'utf8')).toBe('forms\n');
    expect(readFileSync(join(target, 'scripts', 'extract.py'), 'utf8')).toBe("print('x')\n");
    expect(moves).toHaveLength(1);
    expect(moves[0]![0]).toMatch(/pdf-tools\.new-[a-z0-9]+$/);
    expect(moves[0]![1]).toBe(target);
    expect(readdirSync(join(root, 'proj', '.agents', 'skills'))).toEqual(['pdf-tools']);
    await undo();
    expect(existsSync(target)).toBe(false);
  });

  test('a skill that appeared at the target is a problem, not overwritten; a missing staged tree too', async () => {
    const root = tmp();
    const pending = stagedFolder(root, 'user');
    const target = join(root, 'user', '.agents', 'skills', 'pdf-tools');
    mkdirSync(target, { recursive: true });
    writeFileSync(join(target, 'SKILL.md'), 'mine');
    const st = await readPending(pending, places(root), fs);
    expect(st.items).toEqual([]);
    expect(st.problems).toEqual([`skill pdf-tools: ${target} already exists; this folder is not applied`]);
    expect(readFileSync(join(target, 'SKILL.md'), 'utf8')).toBe('mine');
    rmSync(join(pending, 'files'), { recursive: true });
    expect((await readPending(pending, places(root), fs)).problems).toEqual(['skill pdf-tools: the staged folder is missing']);
  });

  test('a failed copy leaves no half-written skill and undoes the earlier writes', async () => {
    const root = tmp();
    const pending = stagedFolder(root);
    const st = await readPending(pending, places(root), fs);
    const agent = join(root, 'home', 'agents', 'x.yaml');
    const items = [{ change: { kind: 'agent' as const, name: 'x', layer: 'global' }, target: agent, before: null, after: 'agents: {}\n' }, ...st.items];
    const failing: BuilderFs = { ...fs, copyTree: async (a, b) => { await fs.copyTree(a, b); throw new Error('disk full'); } };
    await expect(applyItems(items, failing)).rejects.toThrow('disk full');
    expect(existsSync(join(root, 'proj', '.agents', 'skills'))).toBe(true);
    expect(readdirSync(join(root, 'proj', '.agents', 'skills'))).toEqual([]);
    expect(existsSync(agent)).toBe(false);
  });
});
