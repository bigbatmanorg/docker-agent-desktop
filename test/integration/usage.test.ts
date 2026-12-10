// Roadmap 0.5 milestone 8: what docker-agent reports about usage, per agent and per model, live
// (token_usage events) and stored (GET /api/sessions/:id), for a team whose lead's primary model is
// rate limited (429, so its fallback answers) and whose helper runs on a second model.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TurnController } from '../../src/client/turn.ts';
import { contextFill, usageByAgent, usageRows, usageTotal } from '../../src/client/usage.ts';
import { haveRuntime, startHarness, waitFor, type Harness } from './harness.ts';

describe.skipIf(!haveRuntime)('usage of a team chat', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await startHarness({ name: 'usage', agentsFrom: 'test/integration/fixtures/usage-agents' });
  }, 60_000);
  afterAll(async () => {
    await h?.close();
  }, 30_000);

  it('each response is stored with its agent, the model that answered and its usage', async () => {
    const s = await h.api.createSession({ working_dir: h.project });
    const t = new TurnController(h.api, s.id!);
    await t.start({ agentId: 'usage', messages: [{ role: 'user', content: '[[delegate]] go' }] });
    for (let i = 0; i < 4; i++) {
      await waitFor(() => t.state.status === 'waiting-approval' || !t.active, 30_000, 'approval or end');
      if (!t.active) break;
      await t.approve('approve', { sessionId: [...t.state.approvals.keys()][0]! });
    }
    await t.finished;
    expect(t.state.status).toBe('finished');
    // The primary was asked and refused; the fallback and the helper's model answered.
    const asked = h.model.requests.map((r) => (r.body as { model?: string }).model);
    expect(asked).toContain('rate-limited');
    // Live: one usage snapshot per session (lead and helper), with the model of the last response.
    const nodes = [...t.state.sessions.values()].filter((n) => n.usage);
    expect(nodes.map((n) => n.usage!.last_message?.Model).sort()).toEqual(['endpoint/mock-model', 'endpoint/mock-model-2']);
    // The mock reports no context limit and no price: unknown, not 0.
    expect(contextFill(nodes[0]!.usage)?.limit).toBeNull();
    // Stored: lead twice on the fallback model, helper once on its own model.
    const stored = await h.api.getSession(s.id!);
    const rows = usageRows(stored.messages);
    expect(rows.map((r) => [r.agent, r.model, r.responses])).toEqual([
      ['root', 'endpoint/mock-model', 2],
      ['helper', 'endpoint/mock-model-2', 1],
    ]);
    expect(rows.every((r) => r.cost === null && r.withoutUsage === 0 && r.input > 0 && r.output > 0)).toBe(true);
    expect(usageByAgent(rows).map((g) => g.agent)).toEqual(['root', 'helper']);
    // The session's own counters are the latest snapshot of the lead, not the sum.
    const total = usageTotal(rows);
    expect(total.input).toBeGreaterThan(stored.input_tokens);
    expect(stored.input_tokens).toBe(t.state.sessions.get(s.id!)!.usage!.input_tokens);

    // 1.2 M3: the model each agent reported, and the fallback of the lead.
    if (process.env.DUMP_EVENTS) {
      const keep = t.state.log.filter((e) => ['agent_info', 'team_info', 'model_fallback'].includes(e.type)).map((e) => (e.kind === 'malformed' ? null : e.raw));
      console.log(JSON.stringify(keep, null, 1));
    }
    expect(Object.fromEntries(t.state.agentModels)).toMatchObject({ helper: 'endpoint/mock-model-2' });
    expect(t.state.agentModels.get('root')).toMatch(/^endpoint\/(rate-limited|mock-model)$/);
    expect(t.state.fallbacks.length).toBeGreaterThanOrEqual(1);
    expect(t.state.fallbacks[0]).toMatchObject({ agent: 'root', failed: 'endpoint/rate-limited', fallback: 'endpoint/mock-model', attempt: expect.any(Number) });
  }, 120_000);
});
