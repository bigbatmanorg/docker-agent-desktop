// The built-in agents beside assistant, builder and team, with the real docker-agent and the mock model:
// - docker-agent serves every one of them, and each root answers;
// - the researchers can open pages and cannot write or run anything;
// - the audit's four reviewers run at the same time without asking for anything: docker-agent has one
//   answer channel for all delegates (DOCKER-AGENT-FACTS, Sub-agent transfers), so only delegates that
//   never ask may run together;
// - the spec-kit lead sees the project's own Spec Kit steps and its guides as skills, and its
//   implementer's write asks.
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TurnController } from '../../src/client/turn.ts';
import { BUILT_IN_AGENTS } from '../../src/runtime/staging.ts';
import { haveRuntime, startHarness, waitFor, type Harness } from './harness.ts';
import { startMockModelServer, type MockModelServer } from './mock-model-server.ts';

type Body = { messages: { role: string; content?: unknown }[]; tools?: { function: { name: string; description?: string } }[] };
const toolNames = (b: Body) => (b.tools ?? []).map((t) => t.function.name);
const systemText = (b: Body) => b.messages.filter((m) => m.role === 'system').map((m) => String(m.content)).join('\n');
const WRITES = ['shell', 'write_file', 'edit_file', 'create_directory', 'remove_directory'];
const transfer = (agent: string, task: string) => ({ name: 'transfer_task', args: { agent, task, expected_output: 'a report' } });

describe.skipIf(!haveRuntime)('built-in agents', () => {
  let model: MockModelServer;
  let h: Harness;
  let fixtures = '';

  beforeAll(async () => {
    model = await startMockModelServer({
      scenarios: {
        research: { steps: [{ kind: 'tools', calls: [transfer('web-researcher', '[[hello]] question')] }, { kind: 'text', chunks: ['Researched.'] }] },
        audit: { steps: [{ kind: 'tools', calls: ['architecture', 'backend', 'frontend', 'quality'].map((n) => transfer(`${n}-reviewer`, '[[look]] look')) }, { kind: 'text', chunks: ['Audited.'] }] },
        look: { steps: [{ kind: 'tools', calls: [{ name: 'git_log', args: {} }, { name: 'list_directory', args: { path: '.' } }, { name: 'read_skill', args: { name: 'code-review' } }] }, { kind: 'text', chunks: ['No findings.'] }] },
        twotasks: { steps: [{ kind: 'tools', calls: [transfer('implementer', '[[taska]] T001')] }, { kind: 'tools', calls: [transfer('implementer', '[[taskb]] T002')] }, { kind: 'text', chunks: ['Phase done.'] }] },
        taska: { steps: [{ kind: 'tools', calls: [{ name: 'write_file', args: { path: 'a.txt', content: 'a\n' } }] }, { kind: 'text', chunks: ['A done.'] }] },
        taskb: { steps: [{ kind: 'tools', calls: [{ name: 'write_file', args: { path: 'b.txt', content: 'b\n' } }] }, { kind: 'text', chunks: ['B done.'] }] },
      },
    });
    mkdirSync(resolve('.work'), { recursive: true });
    fixtures = mkdtempSync(join(resolve('.work'), 'it-builtin-'));
    const mcpDir = join(fixtures, 'mcp');
    mkdirSync(mcpDir);
    execFileSync(resolve(process.env.DOCKER_AGENT_DESKTOP_BRIDGE!), ['copy-self', '--out', join(mcpDir, process.platform === 'win32' ? 'docker-agent-desktop-mcp.exe' : 'docker-agent-desktop-mcp')]);
    h = await startHarness({
      name: 'builtin', model, agentsFrom: 'resources/agents', envText: '',
      prepare: (p) => {
        const step = join(p.project, '.agents', 'skills', 'speckit-specify');
        mkdirSync(step, { recursive: true });
        writeFileSync(join(step, 'SKILL.md'), '---\nname: "speckit-specify"\ndescription: "Project step file for specify."\n---\n\n$ARGUMENTS\n');
        return {
          DOCKER_AGENT_DESKTOP_MCP_DIR: mcpDir,
          DOCKER_AGENT_DESKTOP_MEMORY_DB: join(p.home, 'memory', 'memory.db'),
          DOCKER_AGENT_DESKTOP_BROWSER_HOME: join(p.home, 'engine', 'browser'),
          DOCKER_AGENT_DESKTOP_SEARCH_URL: 'http://127.0.0.1:9',
        };
      },
    });
  }, 90_000);
  afterAll(async () => {
    await h?.close();
    await model?.close();
    if (fixtures) rmSync(fixtures, { recursive: true, force: true });
  }, 30_000);

  /** One turn, approving everything; returns the turn, its model requests and the most approvals open at once. */
  async function run(agentId: string, text: string) {
    const before = model.requests.length;
    const s = await h.api.createSession({ working_dir: h.project });
    const t = new TurnController(h.api, s.id!);
    let open = 0;
    await t.start({ agentId, messages: [{ role: 'user', content: text }] });
    while (t.active) {
      await waitFor(() => t.state.approvals.size > 0 || !t.active, 30_000, 'approval or end');
      if (!t.active) break;
      await new Promise((r) => setTimeout(r, 300)); // a second parallel delegate asks a moment later
      open = Math.max(open, t.state.approvals.size);
      const [sessionId] = [...t.state.approvals.keys()];
      const n = t.state.approvals.size;
      if (!sessionId) continue;
      await t.approve('approve', { sessionId });
      await waitFor(() => t.state.approvals.size < n || !t.active || !t.state.approvals.has(sessionId), 30_000, 'resumed');
    }
    await t.finished;
    const bodies = model.requests.slice(before).map((r) => r.body as Body).filter((b) => b.tools?.length);
    return { t, bodies, open };
  }

  it.each(BUILT_IN_AGENTS.filter((n) => n !== 'assistant' && n !== 'builder' && n !== 'team'))('%s answers', async (name) => {
    const { t, bodies } = await run(name, '[[hello]] hi');
    expect(t.state.status).toBe('finished');
    for (const n of ['user_prompt', 'transfer_task', 'add_memory', 'read_file']) expect(toolNames(bodies[0]!), n).toContain(n);
  }, 60_000);

  it('a researcher can search and open pages, and cannot write or run anything', async () => {
    const { t, bodies } = await run('research', '[[research]] go');
    expect(t.state.status).toBe('finished');
    const r = bodies.find((b) => systemText(b).includes('Answer the one question in your brief'))!;
    for (const n of ['web_search', 'fetch', 'read_file']) expect(toolNames(r)).toContain(n);
    for (const w of WRITES) expect(toolNames(r)).not.toContain(w);
  }, 60_000);

  it('the audit reviewers are read-only, have the review skill and run together without asking', async () => {
    const { t, bodies, open } = await run('audit', '[[audit]] go');
    const r = bodies.find((b) => systemText(b).includes('You review server-side and library code'))!;
    for (const n of ['read_file', 'git_log', 'read_skill']) expect(toolNames(r)).toContain(n);
    for (const w of WRITES) expect(toolNames(r)).not.toContain(w);
    expect(JSON.stringify(r)).toContain('code-review');
    expect(t.state.status).toBe('finished');
    expect(open).toBe(0);
    for (const n of ['architecture of a codebase', 'review server-side', 'review a user interface', 'keeps its quality']) expect(bodies.some((b) => systemText(b).includes(n)), n).toBe(true);
  }, 60_000);

  it("spec-kit sees the project's own steps, and its implementers ask before they write", async () => {
    const { t, bodies, open } = await run('spec-kit', '[[twotasks]] go');
    expect(t.state.status).toBe('finished');
    const lead = JSON.stringify(bodies.find((b) => systemText(b).includes('spec-driven development with GitHub Spec Kit'))!);
    for (const s of ['speckit-guide', 'speckit-tasks-guide', 'Project step file for specify.']) expect(lead).toContain(s);
    expect(readFileSync(join(h.project, 'a.txt'), 'utf8')).toBe('a\n');
    expect(existsSync(join(h.project, 'b.txt'))).toBe(true);
    expect(open).toBe(1);
  }, 90_000);
});
