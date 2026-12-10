// Roadmap 0.5 milestone 3: a model for each agent.
// Fact check (step 1): a team (root plus one sub-agent) with a run override — which agent's
// requests carry it. Then: two agents with different models in one folder, each chat started on
// its agent's model (the rule in src/runtime/models.ts) reaches the mock with that model.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TurnController } from '../../src/client/turn.ts';
import { newChatModel } from '../../src/runtime/models.ts';
import { haveRuntime, startHarness, waitFor, type Harness } from './harness.ts';

type Body = { model?: string; messages?: { role: string; content?: unknown }[] };

describe.skipIf(!haveRuntime)('a model for each agent', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await startHarness({ name: 'agentmodels' });
  }, 60_000);
  afterAll(async () => {
    await h?.close();
  }, 30_000);

  const chatBodies = (from: number) => h.model.requests.slice(from)
    .filter((r) => r.path.endsWith('/chat/completions'))
    .map((r) => r.body as Body)
    .filter((b) => !JSON.stringify(b.messages).includes('generates concise, descriptive titles'));
  const isSubAgent = (b: Body) => (b.messages ?? []).some((m) => m.role === 'system' && String(m.content).includes('You are a test helper'));

  async function run(t: TurnController, text: string, model?: string) {
    await t.start({ agentId: 'mock', ...(model ? { model } : {}), messages: [{ role: 'user', content: text }] });
    for (let i = 0; i < 4; i++) {
      await waitFor(() => t.state.status === 'waiting-approval' || !t.active, 20_000, 'approval or end');
      if (!t.active) break;
      await t.approve('approve', { sessionId: [...t.state.approvals.keys()][0]! });
    }
    await t.finished;
  }

  it('fact: the run override reaches the root agent only; the sub-agent keeps model: auto', async () => {
    const s = await h.api.createSession({ working_dir: h.project });
    const t = new TurnController(h.api, s.id!);
    const from = h.model.requests.length;
    await run(t, '[[delegate]] go', 'endpoint/mock-model-2');
    expect(t.state.status).toBe('finished');
    const bodies = chatBodies(from);
    const root = bodies.filter((b) => !isSubAgent(b)).map((b) => b.model);
    const sub = bodies.filter(isSubAgent).map((b) => b.model);
    expect(root.length).toBeGreaterThanOrEqual(2);
    expect(sub.length).toBeGreaterThanOrEqual(1);
    expect(new Set(root)).toEqual(new Set(['mock-model-2']));
    expect(new Set(sub)).toEqual(new Set(['mock-model']));
  }, 60_000);

  it('two agents with different models in one folder: each chat reaches the mock with its agent\'s model', async () => {
    const settings = {
      providers: [{ id: 'endpoint', kind: 'custom' as const, label: 'Mock', baseUrl: h.model.url, keyVar: null }],
      defaultModel: 'endpoint/mock-model',
      agentModels: { mock: 'endpoint/mock-model-2', limited: 'endpoint/m3' },
    };
    for (const [agent, want] of [['mock', 'mock-model-2'], ['limited', 'm3']] as const) {
      const s = await h.api.createSession({ working_dir: h.project });
      const model = newChatModel(undefined, agent, settings);
      const t = new TurnController(h.api, s.id!);
      const from = h.model.requests.length;
      await t.start({ agentId: agent, ...(model ? { model } : {}), messages: [{ role: 'user', content: 'hi' }] });
      await t.finished;
      expect(chatBodies(from).map((b) => b.model)).toEqual([want]);
    }
  }, 60_000);
});
