// Teams and chat management against docker-agent and the mock model (roadmap milestone 6).
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { historyToItems } from '../../src/client/history.ts';
import { TurnController } from '../../src/client/turn.ts';
import { haveRuntime, startHarness, waitFor, type Harness } from './harness.ts';

const AGENT = 'mock';

describe.skipIf(!haveRuntime)('teams and chat management', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await startHarness({ name: 'teams' });
  }, 60_000);
  afterAll(async () => {
    await h?.close();
  }, 30_000);

  async function newTurn(): Promise<TurnController> {
    const s = await h.api.createSession({ working_dir: h.project });
    return new TurnController(h.api, s.id!);
  }
  const say = (t: TurnController, text: string) => t.start({ agentId: AGENT, messages: [{ role: 'user', content: text }] });
  const file = () => join(h.project, 'approved.txt');

  it('[[delegate]]: the sub-agent helper produces text attributed to it', async () => {
    const t = await newTurn();
    await say(t, '[[delegate]] go');
    // transfer_task is not a read-only tool: approve it when asked.
    for (let i = 0; i < 3; i++) {
      await waitFor(() => t.state.status === 'waiting-approval' || !t.active, 20_000, 'approval or end');
      if (!t.active) break;
      await t.approve('approve', { sessionId: [...t.state.approvals.keys()][0]! });
    }
    await t.finished;
    expect(t.state.status).toBe('finished');
    const delegation = t.state.items.find((i) => i.kind === 'delegation') as { childAgent: string; childSessionId: string; status: string } | undefined;
    expect(delegation?.childAgent).toBe('helper');
    const helperText = t.state.items
      .filter((i) => i.kind === 'assistant' && i.agent === 'helper')
      .map((i) => (i as { text: string }).text)
      .join('');
    expect(helperText).toBe('Hello, naïve wörld 🚀!');
    const helperItem = t.state.items.find((i) => i.kind === 'assistant' && i.agent === 'helper')!;
    expect(helperItem.sessionId).toBe(delegation!.childSessionId);
    const rootText = t.state.items
      .filter((i) => i.kind === 'assistant' && i.sessionId === t.sessionId)
      .map((i) => (i as { text: string }).text)
      .join('');
    expect(rootText).toContain('Delegation complete.');
    // The stored history of the chat keeps the delegation and its result.
    const history = historyToItems(t.sessionId, (await h.api.getSession(t.sessionId)).messages);
    const transfer = history.find((i) => i.kind === 'tool' && (i as { name: string }).name === 'transfer_task') as { response: string | null } | undefined;
    expect(transfer).toBeTruthy();
    expect(transfer!.response ?? '').toContain('Hello, naïve wörld 🚀!');
  }, 60_000);

  it('auto-approve on: [[write]] writes the file without an approval call', async () => {
    if (existsSync(file())) rmSync(file());
    const t = await newTurn();
    await h.api.toggleToolsApproved(t.sessionId);
    expect((await h.api.getSession(t.sessionId)).tools_approved).toBe(true);
    let sawApproval = false;
    t.setOnChange(() => {
      if (t.state.approvals.size > 0) sawApproval = true;
    });
    await say(t, '[[write]] go');
    await t.finished;
    expect(sawApproval).toBe(false);
    expect(t.state.status).toBe('finished');
    expect(readFileSync(file(), 'utf8')).toBe('written after approval');
  }, 30_000);

  it('auto-approve off again: the turn waits for approval', async () => {
    if (existsSync(file())) rmSync(file());
    const t = await newTurn();
    await h.api.toggleToolsApproved(t.sessionId);
    await h.api.toggleToolsApproved(t.sessionId);
    expect((await h.api.getSession(t.sessionId)).tools_approved).toBe(false);
    await say(t, '[[write]] go');
    await waitFor(() => t.state.status === 'waiting-approval', 15_000, 'waiting-approval');
    await new Promise((r) => setTimeout(r, 300));
    expect(existsSync(file())).toBe(false);
    await t.approve('reject');
    await t.finished;
    expect(existsSync(file())).toBe(false);
  }, 30_000);

  it('rename and delete through the client', async () => {
    const t = await newTurn();
    await say(t, '[[hello]] to be renamed');
    await t.finished;
    await h.api.updateTitle(t.sessionId, 'Renamed chat ✓');
    expect((await h.api.listSessions()).find((s) => s.id === t.sessionId)?.title).toBe('Renamed chat ✓');
    const r = await h.api.deleteSession(t.sessionId, { wait: true, timeout: '10s' });
    expect(r.stopped).toBe(true);
    expect((await h.api.listSessions()).some((s) => s.id === t.sessionId)).toBe(false);
  }, 30_000);

  for (const decision of ['continue', 'stop'] as const) {
    it(`step limit (max_iterations: 1): ${decision}`, async () => {
      if (existsSync(file())) rmSync(file());
      const s = await h.api.createSession({ working_dir: h.project });
      const t = new TurnController(h.api, s.id!);
      await t.start({ agentId: 'limited', messages: [{ role: 'user', content: '[[write]] go' }] });
      await waitFor(() => t.state.status === 'waiting-approval', 15_000, 'approval');
      await t.approve('approve');
      await waitFor(() => t.state.iterationLimit !== null, 15_000, 'max_iterations_reached');
      expect(t.state.iterationLimit?.max).toBe(1);
      expect(t.state.status).toBe('waiting-input');
      await t.answerIterationLimit(decision);
      await t.finished;
      expect(t.state.status).toBe('finished');
      const text = t.state.items.filter((i) => i.kind === 'assistant').map((i) => (i as { text: string }).text).join('');
      if (decision === 'continue') expect(text).toContain('File written.');
      else expect(text).not.toContain('File written.');
    }, 30_000);
  }
});
