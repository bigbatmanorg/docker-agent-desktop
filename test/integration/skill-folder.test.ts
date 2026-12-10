// 1.1 M5: stage_skill_folder through `docker-agent-desktop-mcp agent-tools` with the real docker-agent and
// the mock model. The builder's allow list (from the shipped builder.yaml) lets it run without
// asking; it copies the folder into the pending area and writes nothing else; Apply (the window's
// readPending / applyItems) writes the tree into <folder>/.agents/skills/<name>; the next chat of an
// agent with `skills: true` reads the skill (read_skill) and one of its reference files (read_file). A refused folder (a
// link inside) stages nothing.
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TurnController } from '../../src/client/turn.ts';
import { applyItems, builderConfig, clearPending, readPending, type BuilderFs, type BuilderPlaces } from '../../src/runtime/builder.ts';
import { haveRuntime, startHarness, waitFor, type Harness } from './harness.ts';
import { startMockModelServer, type MockModelServer } from './mock-model-server.ts';

const nodeFs: BuilderFs = {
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

/** The builder's allow list as shipped (resources/agents/builder.yaml). */
function builderAllow(): string[] {
  const text = readFileSync(resolve('resources/agents/builder.yaml'), 'utf8');
  const m = /\npermissions:\n {2}allow:\n((?: {4}- .*\n)+)/.exec(text)!;
  return m[1]!.trim().split('\n').map((l) => l.replace(/^\s*- /, ''));
}

describe.skipIf(!haveRuntime)('builder: stage a skill folder (1.1 M5)', () => {
  let model: MockModelServer;
  let h: Harness;
  let fixtures = '';
  let src = '';
  let bad = '';
  let builderDir = '';
  let fakeHome = '';

  beforeAll(async () => {
    fixtures = mkdtempSync(join(resolve('.work'), 'it-skillfolder-fixture-'));
    fakeHome = join(fixtures, 'user home');
    mkdirSync(fakeHome);
    src = join(fixtures, 'pdf skill');
    for (const [rel, text] of Object.entries({
      'SKILL.md': '---\nname: it-pdf\ndescription: Work with PDF files (integration)\n---\nMARKER-SKILL-4410. Read references/guide.md.\n',
      'references/guide.md': 'MARKER-GUIDE-8821\n',
      'scripts/extract.sh': '#!/bin/sh\necho never-run > ran.txt\n',
    })) {
      mkdirSync(dirname(join(src, rel)), { recursive: true });
      writeFileSync(join(src, rel), text);
    }
    bad = join(fixtures, 'bad skill');
    cpSync(src, bad, { recursive: true });
    if (process.platform !== 'win32') symlinkSync(join(fixtures, 'pdf skill', 'SKILL.md'), join(bad, 'references', 'link.md'));

    const agents = join(fixtures, 'agents');
    mkdirSync(agents);
    writeFileSync(join(agents, 'maker.yaml'), [
      'agents:',
      '  root:',
      '    model: auto',
      '    description: Stages skills like the builder',
      '    instruction: Stage what the user asks.',
      '    toolsets:',
      '      - type: mcp',
      '        command: docker-agent-desktop-mcp',
      '        args: [agent-tools]',
      'permissions:',
      '  allow:',
      ...builderAllow().map((n) => `    - ${n}`),
      '',
    ].join('\n'));
    writeFileSync(join(agents, 'skilled.yaml'), 'agents:\n  root:\n    model: auto\n    description: Uses skills\n    instruction: Use your skills.\n    skills: true\n    toolsets:\n      - type: filesystem\n');
    const mcpDir = join(fixtures, 'mcp');
    execFileSync(resolve(process.env.DOCKER_AGENT_DESKTOP_BRIDGE!), ['copy-self', '--out', join(mcpDir, process.platform === 'win32' ? 'docker-agent-desktop-mcp.exe' : 'docker-agent-desktop-mcp')]);
    model = await startMockModelServer({
      scenarios: {
        stagefolder: { steps: [
          { kind: 'tools', calls: [{ name: 'stage_skill_folder', args: { path: src, name: 'it-pdf', location: 'folder', summary: 'adds PDF tools' } }] },
          { kind: 'text', chunks: ['Staged; apply it in the card.'] },
        ] },
        stagebad: { steps: [
          { kind: 'tools', calls: [{ name: 'stage_skill_folder', args: { path: bad, name: 'it-bad', location: 'folder', summary: 's' } }] },
          { kind: 'text', chunks: ['Refused.'] },
        ] },
        useskill: { steps: [
          { kind: 'tools', calls: [{ name: 'read_skill', args: { name: 'it-pdf' } }] },
          // docker-agent v1.168.1 offers only read_skill for a local skill: its reference files are
          // read with the file tools, at the path the skill was written to.
          { kind: 'tools', calls: [{ name: 'read_file', args: { path: '.agents/skills/it-pdf/references/guide.md' } }] },
          { kind: 'text', chunks: ['Used.'] },
        ] },
      },
    });
    h = await startHarness({
      name: 'skillfolder', model, agentsFrom: agents, env: { HOME: fakeHome, USERPROFILE: fakeHome },
      prepare: (q) => {
        builderDir = join(q.root, 'builder-1');
        const cfgPath = join(builderDir, 'config.json');
        mkdirSync(builderDir, { recursive: true });
        writeFileSync(cfgPath, JSON.stringify(builderConfig({
          home: q.home, folder: q.project, projectDir: join(q.home, 'projects', 'proj'), agentsDir: q.agentsDir, dir: builderDir,
          userHome: fakeHome, projectAgents: null, staged: [], runtime: resolve(process.env.DOCKER_AGENT_DESKTOP_RUNTIME!), envFile: '',
          env: { DOCKER_AGENT_DEFAULT_MODEL: 'endpoint/mock-model' },
        })));
        return { DOCKER_AGENT_DESKTOP_MCP_DIR: mcpDir, DOCKER_AGENT_DESKTOP_BUILDER_CONFIG: cfgPath };
      },
    });
  }, 90_000);
  afterAll(async () => {
    await h?.close();
    await model?.close();
    if (fixtures) rmSync(fixtures, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }, 30_000);

  const pendingDir = () => join(builderDir, 'pending');
  const places = (): BuilderPlaces => ({ home: h.home, folder: h.project, userHome: fakeHome, staged: [] });

  async function turn(agentId: string, text: string) {
    const s = await h.api.createSession({ working_dir: h.project });
    const t = new TurnController(h.api, s.id!);
    let asked = false;
    await t.start({ agentId, messages: [{ role: 'user', content: text }] });
    while (t.active) {
      await waitFor(() => t.state.status === 'waiting-approval' || !t.active, 30_000, 'approval or end');
      if (!t.active) break;
      asked = true;
      await t.approve('approve', { sessionId: [...t.state.approvals.keys()][0]! });
    }
    await t.finished;
    const tools = t.state.items.filter((i) => i.kind === 'tool').map((i) => i as unknown as { name: string; response: string | null; isError: boolean });
    return { t, asked, tools };
  }

  it('stages without asking and writes nothing; Apply writes the tree; a chat reads the skill and its reference file', async () => {
    const target = join(h.project, '.agents', 'skills', 'it-pdf');
    const r = await turn('maker', '[[stagefolder]] add my PDF skill');
    expect(r.t.state.status).toBe('finished');
    expect(r.asked).toBe(false);
    expect(r.tools.find((x) => x.name === 'stage_skill_folder')?.response ?? '').toContain('Staged skill folder it-pdf: 3 files');
    expect(existsSync(target)).toBe(false);

    const state = await readPending(pendingDir(), places(), nodeFs);
    expect(state.problems).toEqual([]);
    expect(state.items.map((i) => [i.change.kind, i.target, i.tree?.files])).toEqual([['skill-folder', target, ['SKILL.md', 'references/guide.md', 'scripts/extract.sh']]]);
    await applyItems(state.items, nodeFs);
    await clearPending(pendingDir(), nodeFs);
    expect(readFileSync(join(target, 'references', 'guide.md'), 'utf8')).toBe('MARKER-GUIDE-8821\n');
    expect(readdirSync(join(h.project, '.agents', 'skills'))).toEqual(['it-pdf']);
    // Nothing in the folder ran.
    expect(existsSync(join(h.project, 'ran.txt'))).toBe(false);
    expect(existsSync(join(target, 'scripts', 'ran.txt'))).toBe(false);

    const u = await turn('skilled', '[[useskill]] work on the PDF');
    expect(u.t.state.status).toBe('finished');
    const read = u.tools.find((x) => x.name === 'read_skill');
    expect(read?.isError).toBe(false);
    expect(read?.response ?? '').toContain('MARKER-SKILL-4410');
    const ref = u.tools.find((x) => x.name === 'read_file');
    expect(ref?.isError).toBe(false);
    expect(ref?.response ?? '').toContain('MARKER-GUIDE-8821');
  }, 120_000);

  it.skipIf(process.platform === 'win32')('a folder with a link inside is refused and nothing is staged', async () => {
    const r = await turn('maker', '[[stagebad]] add this one');
    const call = r.tools.find((x) => x.name === 'stage_skill_folder')!;
    expect(`${call.response}`).toContain('links are not copied');
    const state = await readPending(pendingDir(), places(), nodeFs);
    expect(state.items).toEqual([]);
    expect(existsSync(join(h.project, '.agents', 'skills', 'it-bad'))).toBe(false);
  }, 60_000);
});
