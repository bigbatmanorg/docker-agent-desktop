// Roadmap 0.8 milestone 24 with the real docker-agent: the stack is resolved by
// src/runtime/instructions.ts (Node's file system, a test home under .work/), written as
// instructions.json, and read on every turn by the agents' turn_start hook `docker-agent-desktop-mcp instructions`.
// A rule in each layer reaches the model request exactly once; a copy and a switched-off source do
// not; an edited file reaches the next turn. stage_instruction (through `docker-agent-desktop-mcp
// instruction-tools`) asks, then stages a rule that Apply appends to
// <folder>/.docker-agent-desktop/AGENTS.md and the next turn carries; Discard writes nothing; a rule already loaded
// is not staged.
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TurnController } from '../../src/client/turn.ts';
import { applyItems, builderConfig, clearPending, readPending, type BuilderFs } from '../../src/runtime/builder.ts';
import { findCandidates, instructionList, LAYERS, resolveStack, targetFor, type InstructionFs } from '../../src/runtime/instructions.ts';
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
const instrFs: InstructionFs = {
  size: async (p) => (existsSync(p) && statSync(p).isFile() ? statSync(p).size : null),
  readText: async (p) => readFileSync(p, 'utf8'),
};

// The hook, the stage_instruction server and its allow entry exactly as the built-in agents name
// them (test/builtin-permissions.test.ts pins the entry in the built-in files).
const AGENT = [
  'agents:',
  '  root:',
  '    model: auto',
  '    description: Follows the instruction files',
  '    instruction: Follow the rules.',
  '    hooks:',
  '      turn_start:',
  '        - type: command',
  '          command: docker-agent-desktop-mcp instructions',
  '          timeout: 10',
  '    toolsets:',
  '      - type: mcp',
  '        command: docker-agent-desktop-mcp',
  '        args: [instruction-tools]',
  'permissions:',
  '  allow:',
  '    - stage_instruction',
  '',
].join('\n');

describe.skipIf(!haveRuntime)('instruction files', () => {
  let model: MockModelServer;
  let h: Harness;
  let fixtures: string;
  let p: { root: string; home: string; project: string; agentsDir: string };
  let userHome: string;
  let listPath: string;

  const write = (path: string, text: string) => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
  };
  const places = () => ({ userHome, appHome: p.home, folder: p.project });
  async function stage(switches: Record<string, boolean> = {}) {
    const stack = await resolveStack(await findCandidates(places(), instrFs, process.platform === 'win32'), switches, instrFs, process.platform === 'win32');
    writeFileSync(listPath, JSON.stringify(instructionList(stack, join(p.root, 'instructions-loaded.json'))));
    return stack;
  }

  beforeAll(async () => {
    fixtures = mkdtempSync(join(resolve('.work'), 'it-instructions-fixture-'));
    const agents = join(fixtures, 'agents');
    mkdirSync(agents, { recursive: true });
    writeFileSync(join(agents, 'ruled.yaml'), AGENT);
    const mcpDir = join(fixtures, 'mcp');
    execFileSync(resolve(process.env.DOCKER_AGENT_DESKTOP_BRIDGE!), ['copy-self', '--out', join(mcpDir, process.platform === 'win32' ? 'docker-agent-desktop-mcp.exe' : 'docker-agent-desktop-mcp')]);
    model = await startMockModelServer({
      scenarios: {
        stagerule: { steps: [
          { kind: 'tools', calls: [{ name: 'stage_instruction', args: { layer: 'desktop-project', text: '- RULE-NEW-6: write tests first.', reason: 'You said so' } }] },
          { kind: 'text', chunks: ['Staged; apply it in the card.'] },
        ] },
        stageother: { steps: [
          { kind: 'tools', calls: [{ name: 'stage_instruction', args: { layer: 'project', text: 'RULE-DISCARD-7', reason: 'r' } }] },
          { kind: 'text', chunks: ['Staged.'] },
        ] },
        existing: { steps: [
          { kind: 'tools', calls: [{ name: 'stage_instruction', args: { layer: 'desktop', text: 'RULE-APP-2 applies.', reason: 'r' } }] },
          { kind: 'text', chunks: ['It is there already.'] },
        ] },
      },
    });
    h = await startHarness({
      name: 'instructions', model, agentsFrom: agents,
      prepare: (q) => {
        p = q;
        // The test home contains the project, as a real home does: the walk-up stops below it.
        userHome = q.root;
        listPath = join(q.root, 'instructions.json');
        const cfgPath = join(q.root, 'builder-1', 'config.json');
        mkdirSync(dirname(cfgPath), { recursive: true });
        writeFileSync(cfgPath, JSON.stringify(builderConfig({
          home: q.home, folder: q.project, projectDir: join(q.home, 'projects', 'proj'), agentsDir: q.agentsDir, dir: join(q.root, 'builder-1'),
          userHome, projectAgents: null, staged: [], runtime: resolve(process.env.DOCKER_AGENT_DESKTOP_RUNTIME!), envFile: join(q.home, '.env'),
          env: { DOCKER_AGENT_DEFAULT_MODEL: 'endpoint/mock-model' },
        })));
        return { DOCKER_AGENT_DESKTOP_MCP_DIR: mcpDir, DOCKER_AGENT_DESKTOP_BUILDER_CONFIG: cfgPath, DOCKER_AGENT_DESKTOP_INSTRUCTIONS: listPath };
      },
    });
    // One rule per layer, a copy of the first, and a source that will be switched off.
    write(join(userHome, '.claude', 'CLAUDE.md'), '- RULE-EVERYWHERE-1 applies.\n');
    write(join(userHome, 'AGENTS.md'), '-   RULE-EVERYWHERE-1 applies.\r\n');
    write(join(userHome, '.codex', 'AGENTS.md'), 'RULE-OFF-5\n');
    write(join(p.home, 'AGENTS.md'), 'RULE-APP-2 applies.\n');
    write(join(p.project, 'AGENTS.md'), 'RULE-PROJECT-3 applies.\n');
    write(join(p.project, '.docker-agent-desktop', 'AGENTS.md'), 'RULE-APPPROJ-4 applies.\n');
  }, 90_000);
  afterAll(async () => {
    await h?.close();
    await model?.close();
    if (fixtures) rmSync(fixtures, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }, 60_000);

  /** The text of the system messages of the last model request of the agent (not the title one). */
  const lastPrompt = () => {
    const chats = model.requests.filter((r) => r.path.endsWith('/chat/completions') && !JSON.stringify(r.body).includes('generates concise, descriptive titles'));
    const msgs = (chats.at(-1)!.body as { messages: { role: string; content: unknown }[] }).messages;
    return msgs.filter((m) => m.role === 'system').map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content))).join('\n');
  };
  const count = (s: string, x: string) => s.split(x).length - 1;

  async function turn(sessionId: string, text: string) {
    const t = new TurnController(h.api, sessionId);
    let asked = false;
    await t.start({ agentId: 'ruled', messages: [{ role: 'user', content: text }] });
    await waitFor(() => t.state.status === 'waiting-approval' || !t.active, 60_000, 'approval or end');
    if (t.active) {
      asked = true;
      await t.approve('approve', { sessionId: [...t.state.approvals.keys()][0]! });
    }
    await t.finished;
    const responses = t.state.items.filter((i) => i.kind === 'tool').map((i) => i as unknown as { name: string; response: string | null });
    return { t, asked, responses };
  }

  let session = '';

  it('a rule in each layer reaches the request once, in order; a copy and a switched-off source do not', async () => {
    const stack = await stage({ codex: false });
    expect(stack.filter((e) => e.state === 'loaded').map((e) => e.id)).toEqual(['home-agents', 'desktop', 'project-agents', 'desktop-project']);
    expect(stack.find((e) => e.id === 'claude')?.state).toBe('duplicate');
    session = (await h.api.createSession({ working_dir: h.project })).id!;
    await turn(session, 'hello');
    const prompt = lastPrompt();
    const rules = ['RULE-EVERYWHERE-1', 'RULE-APP-2', 'RULE-PROJECT-3', 'RULE-APPPROJ-4'];
    for (const r of rules) expect(count(prompt, r), r).toBe(1);
    const at = rules.map((r) => prompt.indexOf(r));
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    expect(prompt).not.toContain('RULE-OFF-5');
    expect(prompt).toContain(`Instructions from: ${join(userHome, 'AGENTS.md')} (Everywhere)`);
    expect(prompt).not.toContain(`Instructions from: ${join(userHome, '.claude', 'CLAUDE.md')}`);
    // What the hook loaded is recorded for Settings.
    const rec = JSON.parse(readFileSync(join(p.root, 'instructions-loaded.json'), 'utf8')) as { loaded: { id: string }[]; skipped: { id: string; reason: string }[] };
    expect(rec.loaded.map((x) => x.id)).toEqual(['home-agents', 'desktop', 'project-agents', 'desktop-project']);
  }, 120_000);

  it('an edited file reaches the next turn', async () => {
    writeFileSync(join(p.project, 'AGENTS.md'), 'RULE-PROJECT-3B now.\n');
    await turn(session, 'again');
    const prompt = lastPrompt();
    // Without cache_stable_prompts (Docker Agent's default) docker-agent sends the files' current text each turn.
    expect(count(prompt, 'RULE-PROJECT-3B now.')).toBe(1);
    expect(prompt).not.toContain('RULE-PROJECT-3 applies.');
  }, 120_000);

  const pendingDir = () => join(p.root, 'builder-1', 'pending');
  const builderPlaces = async () => {
    const stack = await stage({ codex: false });
    return { home: p.home, folder: p.project, userHome, staged: [], instructionTargets: Object.fromEntries(LAYERS.map((l) => [l.id, targetFor(l.id, stack, places())])) };
  };

  it('stage_instruction stages without asking; Apply appends to <folder>/.docker-agent-desktop/AGENTS.md and the next turn carries it', async () => {
    const s = (await h.api.createSession({ working_dir: h.project })).id!;
    const r = await turn(s, '[[stagerule]] always write tests first');
    // It only stages, so it runs without asking (CLAUDE.md rule 9, decided by the user on 2026-12-04).
    expect(r.asked).toBe(false);
    expect(r.responses.find((x) => x.name === 'stage_instruction')?.response ?? '').toContain('Staged for Docker Agent in this project');
    const target = join(p.project, '.docker-agent-desktop', 'AGENTS.md');
    expect(readFileSync(target, 'utf8')).not.toContain('RULE-NEW-6');
    const state = await readPending(pendingDir(), await builderPlaces(), nodeFs);
    expect(state.problems).toEqual([]);
    expect(state.items.map((i) => [i.change.kind, i.target])).toEqual([['instruction', target]]);
    await applyItems(state.items, nodeFs);
    await clearPending(pendingDir(), nodeFs);
    expect(readFileSync(target, 'utf8')).toBe('RULE-APPPROJ-4 applies.\n\n- RULE-NEW-6: write tests first.\n');
    await turn(s, 'next');
    expect(count(lastPrompt(), 'RULE-NEW-6')).toBe(1);
  }, 120_000);

  it('Discard writes nothing; a rule already loaded is not staged', async () => {
    const s = (await h.api.createSession({ working_dir: h.project })).id!;
    const before = readFileSync(join(p.project, 'AGENTS.md'), 'utf8');
    await turn(s, '[[stageother]]');
    expect((await readPending(pendingDir(), await builderPlaces(), nodeFs)).items).toHaveLength(1);
    await clearPending(pendingDir(), nodeFs);
    expect(readFileSync(join(p.project, 'AGENTS.md'), 'utf8')).toBe(before);
    expect((await readPending(pendingDir(), await builderPlaces(), nodeFs)).items).toHaveLength(0);
    const r = await turn(s, '[[existing]]');
    expect(r.responses.find((x) => x.name === 'stage_instruction')?.response ?? '').toContain(`Already in ${join(p.home, 'AGENTS.md')}`);
    expect((await readPending(pendingDir(), await builderPlaces(), nodeFs)).items).toHaveLength(0);
  }, 120_000);
});
