// Roadmap milestone 14 (docs/GENERATIVE-UI.md): generative UI against the real docker-agent.
// Step 5 fact check: the built-in agents staged with their `_desktop/` instruction files load, and the
// role text, the openui-lang reference and the presentation policy reach the model as one system
// message, in that order; with the instructions off the plain policy does. `check-agent` resolves
// `instruction_file` next to the checked file.
// Step 9: the [[openui]] scenario (text, a table, a form, a closing sentence after a write_file call
// that needs approval) live and after "Reload history", the form's message reaching the model, a
// team chat and two folders at once, and milestone 13's compact projection and fold.
import { spawn } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { foldTurns, projectActivity } from '../../src/client/activity.ts';
import { historyToItems } from '../../src/client/history.ts';
import { splitResponse } from '../../src/client/openui-split.ts';
import { parseBlock } from '../../src/client/openui-text.ts';
import type { TimelineItem } from '../../src/client/reducer.ts';
import { TurnController } from '../../src/client/turn.ts';
import { actionMessage } from '../../src/openui/Renderer.tsx';
import { OPENUI_REPLY } from './mock-model-server.ts';
import { SHARED_FILES, PLAIN_POLICY } from '../../src/runtime/staging.ts';
import { haveRuntime, startHarness, waitFor, type Harness } from './harness.ts';

type Body = { messages?: { role: string; content?: unknown }[] };
const shared = (name: string) => readFileSync(resolve('resources/agents/_desktop', name), 'utf8');

function checkAgent(file: string, home: string): Promise<{ event: string; message?: string }> {
  return new Promise((ok, fail) => {
    const p = spawn(resolve(process.env.DOCKER_AGENT_DESKTOP_BRIDGE!), ['check-agent'], { stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    p.stdout!.on('data', (d) => (out += String(d)));
    p.on('error', fail);
    p.on('exit', () => {
      try {
        ok(JSON.parse(out.trim().split('\n').pop()!));
      } catch (e) {
        fail(new Error(`bad output ${out}: ${e}`));
      }
    });
    p.stdin!.end(JSON.stringify({
      runtime: resolve(process.env.DOCKER_AGENT_DESKTOP_RUNTIME!), file,
      configDir: join(home, 'engine', 'config'), dataDir: join(home, 'engine', 'data'), cacheDir: join(home, 'engine', 'cache'),
    }) + '\n');
  });
}

/** A folder staged like stageAgents does it: the built-in YAML files and `_desktop/`. */
function stagedBuiltIns(dir: string, instructions: boolean): string {
  mkdirSync(join(dir, '_desktop'), { recursive: true });
  for (const f of ['assistant.yaml', 'builder.yaml', 'team.yaml']) cpSync(resolve('resources/agents', f), join(dir, f));
  for (const f of SHARED_FILES) cpSync(resolve('resources/agents/_desktop', f), join(dir, '_desktop', f));
  if (!instructions) {
    writeFileSync(join(dir, '_desktop', 'openui-lang.md'), '');
    writeFileSync(join(dir, '_desktop', 'presentation.md'), PLAIN_POLICY);
  }
  return dir;
}

describe.skipIf(!haveRuntime)('OpenUI instructions of the built-in agents', () => {
  let work: string;
  let on: Harness;
  beforeAll(async () => {
    mkdirSync(resolve('.work'), { recursive: true });
    work = mkdtempSync(join(resolve('.work'), 'it-openui-'));
    const env = { DOCKER_AGENT_DESKTOP_MEMORY_DB: join(work, 'memory.db') };
    on = await startHarness({ name: 'openui-on', agentsFrom: stagedBuiltIns(join(work, 'on'), true), env });
  }, 60_000);
  afterAll(async () => {
    await on?.close();
    rmSync(work, { recursive: true, force: true });
  }, 30_000);

  async function systemPrompt(h: Harness, agentId: string): Promise<string> {
    const s = await h.api.createSession({ working_dir: h.project });
    const t = new TurnController(h.api, s.id!);
    const from = h.model.requests.length;
    await t.start({ agentId, messages: [{ role: 'user', content: 'hello' }] });
    await waitFor(() => !t.active, 30_000, 'turn end');
    await t.finished;
    expect(t.state.status).toBe('finished');
    const body = h.model.requests.slice(from).map((r) => r.body as Body)
      .find((b) => !JSON.stringify(b.messages).includes('generates concise, descriptive titles'));
    return (body?.messages ?? []).filter((m) => m.role === 'system').map((m) => String(m.content)).join('\n');
  }

  it('fact: the staged built-in agents load (sub-folder _desktop/ is not an agent)', async () => {
    const names = (await on.api.listAgents()).map((a) => a.name).sort();
    expect(names).toEqual(['assistant', 'builder', 'team']);
  });

  it('fact: role text, reference and policy reach the model in that order (assistant and team lead)', async () => {
    // The assistant also reads the browser and desktop rules (milestone 18) before the reference.
    for (const [agent, roles] of [['assistant', ['assistant.md', 'computer-use.md']], ['team', ['team-lead.md']]] as const) {
      const sys = await systemPrompt(on, agent);
      const role = roles[0];
      const joined = [...roles.map(shared), shared('openui-lang.md'), shared('presentation.md')].join('\n\n');
      expect(sys, agent).toContain(joined.trim());
      expect(sys.indexOf('openui-lang interfaces')).toBeGreaterThan(sys.indexOf(shared(role).split('\n')[0]!));
      expect(sys.indexOf('How to present your answers')).toBeGreaterThan(sys.indexOf('## Component Signatures'));
    }
  }, 90_000);

  it('fact: with the instructions off the plain policy reaches the model and no reference', async () => {
    const off = await startHarness({ name: 'openui-off', model: on.model, agentsFrom: stagedBuiltIns(join(work, 'off'), false), env: { DOCKER_AGENT_DESKTOP_MEMORY_DB: join(work, 'memory.db') } });
    try {
      const sys = await systemPrompt(off, 'assistant');
      expect(sys).toContain(shared('assistant.md').trim());
      expect(sys).toContain(PLAIN_POLICY.trim());
      expect(sys).not.toContain('Component Signatures');
    } finally {
      await off.close();
    }
  }, 90_000);

  it('fact: check-agent resolves instruction_file next to the checked file and fails without it', async () => {
    const dir = join(work, 'check');
    stagedBuiltIns(dir, true);
    expect(await checkAgent(join(dir, 'assistant.yaml'), on.home)).toEqual({ event: 'done' });
    const bare = join(work, 'check-bare');
    mkdirSync(bare, { recursive: true });
    cpSync(resolve('resources/agents/assistant.yaml'), join(bare, 'assistant.yaml'));
    const r = await checkAgent(join(bare, 'assistant.yaml'), on.home);
    expect(r.event).toBe('error');
    expect(r.message).toMatch(/instruction_file "_desktop\/assistant.md"/);
  }, 30_000);
});

type Assistant = Extract<TimelineItem, { kind: 'assistant' }>;
/** A root with file tools (write_file asks) and a "helper" sub-agent, on the mock model. */
const WORKER = [
  'agents:',
  '  root:',
  '    model: endpoint/mock-model',
  '    description: Works on files and delegates',
  '    instruction: Work on the files.',
  '    sub_agents: [helper]',
  '    toolsets:',
  '      - type: filesystem',
  '  helper:',
  '    model: endpoint/mock-model',
  '    description: Reads files',
  '    instruction: Read files.',
  '',
].join('\n');
const blocksOf = (text: string) => splitResponse(text).filter((s) => s.kind === 'openui') as Extract<ReturnType<typeof splitResponse>[number], { kind: 'openui' }>[];

describe.skipIf(!haveRuntime)('OpenUI replies with the real runtime ([[openui]])', () => {
  let work: string;
  let a: Harness;
  let b: Harness;
  beforeAll(async () => {
    mkdirSync(resolve('.work'), { recursive: true });
    work = mkdtempSync(join(resolve('.work'), 'it-openui-run-'));
    mkdirSync(join(work, 'agents'));
    writeFileSync(join(work, 'agents', 'worker.yaml'), WORKER);
    a = await startHarness({ name: 'openui-a', agentsFrom: join(work, 'agents') });
    b = await startHarness({ name: 'openui-b', agentsFrom: join(work, 'agents'), model: a.model });
  }, 90_000);
  afterAll(async () => {
    await b?.close();
    await a?.close();
    rmSync(work, { recursive: true, force: true });
  }, 30_000);

  /** Runs one turn; records whether an approval was asked before any block text and the open-block states seen live. */
  async function run(h: Harness, sessionId: string | null, text: string) {
    const id = sessionId ?? (await h.api.createSession({ working_dir: h.project })).id!;
    const states: { blocks: number; open: boolean }[] = [];
    const t = new TurnController(h.api, id, () => {
      const last = [...t.state.items].reverse().find((i) => i.kind === 'assistant' && i.sessionId === id) as Assistant | undefined;
      if (last?.text.includes('openui-lang')) {
        const bl = blocksOf(last.text);
        states.push({ blocks: bl.length, open: bl.some((x) => !x.closed) });
      }
    });
    const asked: { tool: string; textSoFar: string }[] = [];
    await t.start({ agentId: 'worker', messages: [{ role: 'user', content: text }] });
    for (let i = 0; i < 6; i++) {
      await waitFor(() => t.state.status === 'waiting-approval' || !t.active, 30_000, 'approval or end');
      if (!t.active) break;
      for (const ap of t.state.approvals.values()) asked.push({ tool: ap.toolName, textSoFar: t.state.items.filter((x) => x.kind === 'assistant').map((x) => (x as Assistant).text).join('') });
      await t.approve('approve', { sessionId: [...t.state.approvals.keys()][0]! });
    }
    await t.finished;
    return { t, id, states, asked };
  }

  it('(19, 31) streams text, a table and a form; the write call waited for approval first; history gives the same reply', async () => {
    const { t, id, states, asked } = await run(a, null, '[[openui]] compare and set up a backup');
    expect(t.state.status).toBe('finished');
    expect(asked).toEqual([{ tool: 'write_file', textSoFar: '' }]);
    const live = t.state.items.filter((i) => i.kind === 'assistant' && i.text) as Assistant[];
    expect(live.at(-1)!.text).toBe(OPENUI_REPLY);
    // While streaming: an open (unterminated) block was seen, then two closed ones.
    expect(states.some((s) => s.open)).toBe(true);
    expect(states.at(-1)).toEqual({ blocks: 2, open: false });
    const blocks = blocksOf(live.at(-1)!.text);
    expect(blocks.map((x) => parseBlock(x.source).meta.errors)).toEqual([[], []]);
    // "Reload history": the stored reply is the same text with the same key.
    const history = historyToItems(id, (await a.api.getSession(id)).messages);
    const stored = history.filter((i) => i.kind === 'assistant' && (i as Assistant).text) as Assistant[];
    expect(stored.at(-1)!.text).toBe(OPENUI_REPLY);
    expect(stored.at(-1)!.messageId).toBe(live.at(-1)!.messageId);
  }, 90_000);

  it("the form's button: one user message with the values reaches the model", async () => {
    const { id } = await run(a, null, '[[openui]] again');
    const form = blocksOf(OPENUI_REPLY)[1]!;
    const msg = actionMessage('Create the backup job', { job: { name: { value: 'nightly-db' }, freq: { value: 'weekly' } } }, 'job', parseBlock(form.source).root);
    expect(msg).toBe('Create the backup job\n- Job name: nightly-db\n- Frequency: Weekly');
    const from = a.model.requests.length;
    await run(a, id, `[[hello]] ${msg}`);
    const users = a.model.requests.slice(from).map((r) => r.body as Body).flatMap((bd) => (bd.messages ?? []).filter((m) => m.role === 'user').map((m) => String(m.content)));
    expect(users.filter((u) => u.includes('- Job name: nightly-db')).length).toBeGreaterThanOrEqual(1);
    expect(users.at(-1)).toContain('- Frequency: Weekly');
  }, 90_000);

  it("(34) a team chat: the lead's block and the helper's plain report; two folders at once stay apart", async () => {
    const [one, two] = await Promise.all([run(a, null, '[[openuiteam]] ask the helper'), run(b, null, '[[openui]] in folder b')]);
    const lead = one.t.state.items.filter((i) => i.kind === 'assistant' && i.sessionId === one.id && (i as Assistant).text) as Assistant[];
    const helper = one.t.state.items.filter((i) => i.kind === 'assistant' && i.sessionId !== one.id && (i as Assistant).text) as Assistant[];
    expect(blocksOf(lead.at(-1)!.text)).toHaveLength(1);
    expect(helper.length).toBeGreaterThan(0);
    for (const x of helper) expect(blocksOf(x.text)).toHaveLength(0);
    expect(one.t.state.items.some((i) => i.kind === 'delegation')).toBe(true);
    // Folder b's turn has its own reply in its own session, with both blocks.
    const other = two.t.state.items.filter((i) => i.kind === 'assistant' && (i as Assistant).text) as Assistant[];
    expect(other.every((i) => i.sessionId === two.id)).toBe(true);
    expect(blocksOf(other.at(-1)!.text)).toHaveLength(2);
  }, 120_000);

  it('(33) compact view: blocks stay text rows outside groups, visible after the turn; the fold keeps the final reply', async () => {
    const { t, id } = await run(a, null, '[[openui]] compact');
    for (const items of [t.state.items, historyToItems(id, (await a.api.getSession(id)).messages)]) {
      const rows = projectActivity(items, { active: false });
      const textRows = rows.filter((r) => r.kind === 'text') as Extract<ReturnType<typeof projectActivity>[number], { kind: 'text' }>[];
      expect(textRows.at(-1)!.item.text).toBe(OPENUI_REPLY);
      for (const r of rows) if (r.kind === 'activity') expect(r.group.entries.every((e) => e.item.kind !== 'assistant' || !e.item.text.includes('openui-lang'))).toBe(true);
      const folded = foldTurns(rows, { active: false });
      const visible = folded.filter((r) => r.kind === 'text') as typeof textRows;
      expect(visible.map((r) => r.item.text)).toContain(OPENUI_REPLY);
    }
  }, 90_000);
});
