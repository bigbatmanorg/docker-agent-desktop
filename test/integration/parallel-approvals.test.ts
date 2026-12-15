// Two sub-agents of one batch that wait for an approval at the same time, with the real
// docker-agent and the mock model. The lead sends two transfer_task calls in one message; each
// sub-agent calls write_file, which asks. docker-agent emits both tool_call_confirmation events
// without session_id and its resume request names no call (one resume channel per runtime), so
// the desktop shows both and only answers them together, one resume at a time.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { TimelineItem } from '../../src/client/reducer.ts';
import { TurnController } from '../../src/client/turn.ts';
import { haveRuntime, startHarness, waitFor, type Harness } from './harness.ts';
import { startMockModelServer, type MockModelServer } from './mock-model-server.ts';

const TEAM = `agents:
  root:
    model: auto
    description: Lead
    instruction: You lead two helpers.
    sub_agents: [alpha, beta]
  alpha:
    model: auto
    description: Helper alpha
    instruction: You are alpha.
    toolsets:
      - type: filesystem
  beta:
    model: auto
    description: Helper beta
    instruction: You are beta.
    toolsets:
      - type: filesystem
`;

type Tool = Extract<TimelineItem, { kind: 'tool' }>;
const writes = (t: TurnController) => t.state.items.filter((i): i is Tool => i.kind === 'tool' && i.name === 'write_file');

describe.skipIf(!haveRuntime)('two parallel delegates that both ask', () => {
  let model: MockModelServer;
  let h: Harness;
  let fixtures = '';

  beforeAll(async () => {
    model = await startMockModelServer({
      scenarios: {
        par: { steps: [
          { kind: 'tools', calls: [
            { name: 'transfer_task', args: { agent: 'alpha', task: '[[wa]] write a.txt', expected_output: 'done' } },
            { name: 'transfer_task', args: { agent: 'beta', task: '[[wb]] write b.txt', expected_output: 'done' } },
          ] },
          { kind: 'text', chunks: ['Both returned.'] },
        ] },
        wa: { steps: [{ kind: 'tools', calls: [{ name: 'write_file', args: { path: 'a.txt', content: 'from alpha' } }] }, { kind: 'text', chunks: ['alpha finished'] }] },
        wb: { steps: [{ kind: 'tools', calls: [{ name: 'write_file', args: { path: 'b.txt', content: 'from beta' } }] }, { kind: 'text', chunks: ['beta finished'] }] },
      },
    });
    fixtures = mkdtempSync(join(resolve('.work'), 'it-par-fixture-'));
    mkdirSync(join(fixtures, 'agents'));
    writeFileSync(join(fixtures, 'agents', 'par.yaml'), TEAM);
    h = await startHarness({ name: 'par', model, agentsFrom: join(fixtures, 'agents') });
  }, 90_000);
  afterAll(async () => {
    await h?.close();
    await model?.close();
    if (fixtures) rmSync(fixtures, { recursive: true, force: true });
  }, 30_000);

  /** Starts [[par]], answers a lone transfer_task approval if asked, and returns once both write_file calls wait. */
  async function untilBothAsk(): Promise<TurnController> {
    for (const f of ['a.txt', 'b.txt']) rmSync(join(h.project, f), { force: true });
    const s = await h.api.createSession({ working_dir: h.project });
    const t = new TurnController(h.api, s.id!);
    await t.start({ agentId: 'par', messages: [{ role: 'user', content: '[[par]] go' }] });
    const writesWaiting = () => [...t.state.approvals.values()].filter((a) => a.toolName === 'write_file').length;
    for (;;) {
      await waitFor(() => writesWaiting() === 2 || (t.state.approvals.size > 0 && writesWaiting() === 0) || !t.active, 30_000, 'approvals');
      if (writesWaiting() === 2 || !t.active) break;
      // transfer_task may ask first in some permission modes: one at a time, and only that tool.
      const [only] = [...t.state.approvals.values()];
      expect(only!.toolName).toBe('transfer_task');
      await t.approve('approve');
    }
    expect(t.active).toBe(true);
    // Both prompts are visible; neither replaced the other.
    expect(t.state.waitingKeys()).toHaveLength(2);
    expect(new Set([...t.state.approvals.values()].map((a) => a.agent))).toEqual(new Set(['alpha', 'beta']));
    // A decision for one call alone is refused and sends nothing.
    await expect(t.approve('approve')).rejects.toMatchObject({ category: 'conflict' });
    await expect(t.approve('approve', { shown: [t.state.waitingKeys()[0]!] })).rejects.toMatchObject({ category: 'conflict' });
    await expect(t.approve('approve-tool', { shown: t.state.waitingKeys(), toolName: 'write_file' })).rejects.toMatchObject({ category: 'validation' });
    expect(t.state.waitingKeys()).toHaveLength(2);
    return t;
  }

  const finalText = (t: TurnController) => t.state.items.filter((i) => i.kind === 'assistant' && i.sessionId === t.sessionId).map((i) => (i as { text: string }).text).join('');
  const misrouted = (t: TurnController) => t.state.items.filter((i) => i.kind === 'notice' && i.eventType === 'desktop_answer_misrouted');

  for (let round = 1; round <= 3; round++) {
    it(`approve all shown: both files are written, nothing hangs (round ${round})`, async () => {
      const t = await untilBothAsk();
      await t.approve('approve', { shown: t.state.waitingKeys() });
      await t.finished;
      expect(t.state.status).toBe('finished');
      expect(readFileSync(join(h.project, 'a.txt'), 'utf8')).toBe('from alpha');
      expect(readFileSync(join(h.project, 'b.txt'), 'utf8')).toBe('from beta');
      expect(writes(t).map((w) => w.status).sort()).toEqual(['done', 'done']);
      expect(misrouted(t)).toEqual([]);
      expect(finalText(t)).toContain('Both returned.');
    }, 90_000);

    it(`reject all shown: neither file is written, both calls are rejected (round ${round})`, async () => {
      const t = await untilBothAsk();
      await t.approve('reject', { shown: t.state.waitingKeys(), reason: 'not in this test' });
      await t.finished;
      expect(t.state.status).toBe('finished');
      expect(existsSync(join(h.project, 'a.txt'))).toBe(false);
      expect(existsSync(join(h.project, 'b.txt'))).toBe(false);
      expect(writes(t).map((w) => w.status)).toEqual(['rejected', 'rejected']);
      for (const w of writes(t)) expect(w.response ?? '').toContain('not in this test');
      expect(misrouted(t)).toEqual([]);
      expect(finalText(t)).toContain('Both returned.');
    }, 90_000);
  }
});
