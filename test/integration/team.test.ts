// 1.1 M3: the built-in `team` file with the real docker-agent and the mock model.
// - The reviewer is read-only: the model request docker-agent sends for it lists the read-only file
//   and git tools and no tool that writes or runs commands; a scripted call to `shell` from the
//   reviewer is refused and nothing runs.
// - The team lead and the coder have the git tools next to the shell.
// - max_consecutive_tool_calls: 3 stops a lead that repeats the same call.
// 1.1 M4: with the members' models written into the staged file (withRoleModels), each member's
// requests carry its own model and the lead follows the chat's model override.
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TurnController } from '../../src/client/turn.ts';
import { withRoleModels } from '../../src/runtime/staging.ts';
import { haveRuntime, startHarness, waitFor, type Harness } from './harness.ts';
import { startMockModelServer, type MockModelServer } from './mock-model-server.ts';

const WRITES = ['shell', 'write_file', 'edit_file', 'create_directory', 'remove_directory'];
const GIT = ['git_status', 'git_log', 'git_branches', 'git_show', 'git_blame'];

type Body = { messages: { role: string; content?: unknown }[]; tools?: { function: { name: string } }[] };
const toolNames = (b: Body) => (b.tools ?? []).map((t) => t.function.name);
const systemText = (b: Body) => b.messages.filter((m) => m.role === 'system').map((m) => String(m.content)).join('\n');

/** A harness with the shipped team file (members' models written in when `roles` is given) as staging writes it. */
async function teamHarness(name: string, model: MockModelServer, fixtures: string, roles: Record<string, string> | null): Promise<Harness> {
  const agents = join(fixtures, `agents-${name}`);
  mkdirSync(join(agents, '_desktop'), { recursive: true });
  const text = readFileSync(resolve('resources/agents/team.yaml'), 'utf8');
  writeFileSync(join(agents, 'team.yaml'), roles ? withRoleModels(text, roles) : text);
  for (const f of readdirSync(resolve('resources/agents/_desktop'))) cpSync(resolve('resources/agents/_desktop', f), join(agents, '_desktop', f));
  const mcpDir = join(fixtures, `mcp-${name}`);
  mkdirSync(mcpDir);
  execFileSync(resolve(process.env.DOCKER_AGENT_DESKTOP_BRIDGE!), ['copy-self', '--out', join(mcpDir, process.platform === 'win32' ? 'docker-agent-desktop-mcp.exe' : 'docker-agent-desktop-mcp')]);
  return startHarness({
    name, model, agentsFrom: agents, envText: '',
    prepare: (p) => ({
      DOCKER_AGENT_DESKTOP_MCP_DIR: mcpDir,
      DOCKER_AGENT_DESKTOP_MEMORY_DB: join(p.home, 'memory', 'memory.db'),
      DOCKER_AGENT_DESKTOP_BROWSER_HOME: join(p.home, 'engine', 'browser'),
      DOCKER_AGENT_DESKTOP_SEARCH_URL: '',
    }),
  });
}

/** Runs a turn of `team`, approving every request (transfer_task asks). */
async function runTeam(h: Harness, text: string, model?: string): Promise<TurnController> {
  const s = await h.api.createSession({ working_dir: h.project });
  const t = new TurnController(h.api, s.id!);
  await t.start({ agentId: 'team', ...(model ? { model } : {}), messages: [{ role: 'user', content: text }] });
  while (t.active) {
    await waitFor(() => t.state.status === 'waiting-approval' || !t.active, 30_000, 'approval or end');
    if (!t.active) break;
    const [sessionId] = [...t.state.approvals.keys()];
    await t.approve('approve', { sessionId: sessionId! });
    await waitFor(() => t.state.status !== 'waiting-approval' || !t.active, 30_000, 'resumed');
  }
  await t.finished;
  return t;
}

describe.skipIf(!haveRuntime)('built-in team (1.1 M3)', () => {
  let model: MockModelServer;
  let h: Harness;
  let fixtures = '';

  beforeAll(async () => {
    model = await startMockModelServer({
      scenarios: {
        toreviewer: { steps: [
          { kind: 'tools', calls: [{ name: 'transfer_task', args: { agent: 'reviewer', task: '[[revshell]] review the change', expected_output: 'findings' } }] },
          { kind: 'text', chunks: ['Reviewed.'] },
        ] },
        revshell: { steps: [
          { kind: 'tools', calls: [{ name: 'shell', args: { cmd: 'echo x > reviewer-wrote.txt' } }] },
          { kind: 'text', chunks: ['No findings.'] },
        ] },
        tocoder: { steps: [
          { kind: 'tools', calls: [{ name: 'transfer_task', args: { agent: 'coder', task: '[[hello]] say hello', expected_output: 'a greeting' } }] },
          { kind: 'text', chunks: ['Done.'] },
        ] },
        loop: { steps: [
          ...Array.from({ length: 6 }, () => ({ kind: 'tools' as const, calls: [{ name: 'list_directory', args: { path: '.' } }] })),
          { kind: 'text', chunks: ['Loop not stopped.'] },
        ] },
      },
    });
    fixtures = mkdtempSync(join(resolve('.work'), 'it-team-fixture-'));
    h = await teamHarness('team', model, fixtures, null);
  }, 90_000);
  afterAll(async () => {
    await h?.close();
    await model?.close();
    if (fixtures) rmSync(fixtures, { recursive: true, force: true });
  }, 30_000);

  const run = (text: string) => runTeam(h, text);

  it('the reviewer gets only read-only tools, and its shell call runs nothing', async () => {
    const before = model.requests.length;
    const t = await run('[[toreviewer]] go');
    expect(t.state.status).toBe('finished');
    const bodies = model.requests.slice(before).map((r) => r.body as Body).filter((b) => b.tools?.length);
    const reviewer = bodies.filter((b) => systemText(b).includes('You review changes.'));
    expect(reviewer.length).toBeGreaterThan(0);
    for (const b of reviewer) {
      const names = toolNames(b);
      for (const w of WRITES) expect(names).not.toContain(w);
      for (const g of ['read_file', ...GIT]) expect(names).toContain(g);
    }
    expect(existsSync(join(h.project, 'reviewer-wrote.txt'))).toBe(false);
    const lead = bodies.find((b) => systemText(b).includes('You lead a small team'))!;
    for (const n of ['shell', 'write_file', 'transfer_task', ...GIT]) expect(toolNames(lead)).toContain(n);
  }, 90_000);

  it('the coder has the shell and the git tools', async () => {
    const before = model.requests.length;
    const t = await run('[[tocoder]] go');
    expect(t.state.status).toBe('finished');
    const coder = model.requests.slice(before).map((r) => r.body as Body).find((b) => systemText(b).includes('You are an experienced software engineer'));
    expect(coder).toBeTruthy();
    for (const n of ['shell', 'write_file', 'edit_file', ...GIT]) expect(toolNames(coder!)).toContain(n);
  }, 90_000);

  it('three identical calls in a row stop the lead (max_consecutive_tool_calls: 3)', async () => {
    const t = await run('[[loop]] go');
    const calls = t.state.items.filter((i) => i.kind === 'tool' && (i as { name: string }).name === 'list_directory');
    const text = t.state.items.filter((i) => i.kind === 'assistant').map((i) => (i as { text: string }).text).join('');
    expect(text).not.toContain('Loop not stopped.');
    expect(calls.length).toBeLessThanOrEqual(3);
  }, 90_000);
});

describe.skipIf(!haveRuntime)('built-in team with members on their own models (1.1 M4)', () => {
  let model: MockModelServer;
  let h: Harness;
  let fixtures = '';

  beforeAll(async () => {
    model = await startMockModelServer({
      scenarios: {
        both: { steps: [
          { kind: 'tools', calls: [{ name: 'transfer_task', args: { agent: 'coder', task: '[[hello]] say hello', expected_output: 'a greeting' } }] },
          { kind: 'tools', calls: [{ name: 'transfer_task', args: { agent: 'reviewer', task: '[[hello]] say hello', expected_output: 'a greeting' } }] },
          { kind: 'text', chunks: ['Both done.'] },
        ] },
      },
    });
    fixtures = mkdtempSync(join(resolve('.work'), 'it-team-roles-'));
    h = await teamHarness('team-roles', model, fixtures, { coder: 'endpoint/model-coder', reviewer: 'endpoint/model-reviewer' });
  }, 90_000);
  afterAll(async () => {
    await h?.close();
    await model?.close();
    if (fixtures) rmSync(fixtures, { recursive: true, force: true });
  }, 30_000);

  /** The model of each chat request since `from`, by the role its system prompt belongs to. */
  const modelsByRole = (from: number) => {
    const out: Record<string, Set<string>> = {};
    for (const r of model.requests.slice(from)) {
      const b = r.body as Body & { model?: string };
      if (!r.path.endsWith('/chat/completions') || !b.tools?.length) continue;
      const sys = systemText(b);
      const role = sys.includes('You lead a small team') ? 'lead' : sys.includes('You are an experienced software engineer') ? 'coder' : sys.includes('You review changes.') ? 'reviewer' : 'other';
      (out[role] ??= new Set()).add(b.model!);
    }
    return Object.fromEntries(Object.entries(out).map(([k, v]) => [k, [...v]]));
  };

  it('each member runs on its own model; the lead on the default', async () => {
    const before = model.requests.length;
    const t = await runTeam(h, '[[both]] go');
    expect(t.state.status).toBe('finished');
    expect(modelsByRole(before)).toEqual({ lead: ['mock-model'], coder: ['model-coder'], reviewer: ['model-reviewer'] });
  }, 90_000);

  it("the chat's model override moves the lead and leaves the members on theirs", async () => {
    const before = model.requests.length;
    const t = await runTeam(h, '[[both]] go', 'endpoint/model-chat');
    expect(t.state.status).toBe('finished');
    expect(modelsByRole(before)).toEqual({ lead: ['model-chat'], coder: ['model-coder'], reviewer: ['model-reviewer'] });
  }, 90_000);
});
