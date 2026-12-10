// Composer features against docker-agent and the mock model (roadmap 0.3 milestone 2, step 5):
// model override, safety policies, steering, follow-up, attachments.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { SafetyPolicy } from '../../src/sdk/index.ts';
import { TurnController } from '../../src/client/turn.ts';
import { haveRuntime, startHarness, waitFor, type Harness } from './harness.ts';

const AGENT = 'mock';

type Req = { messages?: { role: string; content?: unknown }[]; model?: string };
const reqs = (h: Harness) => h.model.requests.map((r) => r.body as Req).filter((b) => !JSON.stringify(b.messages ?? []).includes('generates concise, descriptive titles'));
const text = (c: unknown) => (typeof c === 'string' ? c : JSON.stringify(c ?? ''));
const tools = (t: TurnController) => t.state.items.filter((i) => i.kind === 'tool') as Extract<TurnController['state']['items'][number], { kind: 'tool' }>[];

describe.skipIf(!haveRuntime)('composer features against docker-agent', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await startHarness({ name: 'composer' });
    writeFileSync(join(h.project, 'notes.txt'), 'some notes\n');
  }, 60_000);
  afterAll(async () => {
    await h?.close();
  }, 30_000);

  async function turn(content: string | { text: string; parts: unknown[] }, opts: { model?: string; policy?: SafetyPolicy; agent?: string } = {}) {
    const s = await h.api.createSession({ working_dir: h.project });
    if (opts.policy) await h.api.updateSafetyPolicy(s.id!, opts.policy);
    const t = new TurnController(h.api, s.id!);
    const message = typeof content === 'string'
      ? { role: 'user' as const, content }
      : { role: 'user' as const, content: content.text, multi_content: content.parts as never };
    await t.start({ agentId: opts.agent ?? AGENT, messages: [message], ...(opts.model ? { model: opts.model } : {}) });
    return t;
  }

  it('a model override reaches the model under that name and stays on the session', async () => {
    const t = await turn('[[hello]] which model', { model: 'endpoint/other-model' });
    await t.finished;
    expect(t.state.status).toBe('finished');
    const last = reqs(h).at(-1)!;
    expect(last.model).toBe('other-model');
    const models = await h.api.getSessionModels(t.sessionId);
    expect(models.current_model_ref).toBe('endpoint/other-model');
    // With `model: auto` the list holds the current override only (no is_default entry).
    expect(models.models?.find((m) => m.is_current)?.ref).toBe('endpoint/other-model');
  }, 30_000);

  // What each policy does with a write, a shell command and a read-only call
  // (docs/DOCKER-AGENT-FACTS.md "Safety policies").
  const expected: Record<string, Record<string, 'ask' | 'allow' | 'deny'>> = {
    legacy: { write: 'ask', shell: 'ask', read: 'allow' },
    strict: { write: 'ask', shell: 'ask', read: 'ask' },
    balanced: { write: 'ask', shell: 'ask', read: 'allow' },
    restricted: { write: 'deny', shell: 'deny', read: 'allow' },
    autonomous: { write: 'allow', shell: 'allow', read: 'allow' },
  };
  for (const [policy, row] of Object.entries(expected)) {
    for (const [scenario, want] of Object.entries(row)) {
      it(`policy ${policy}: [[${scenario}]] → ${want}`, async () => {
        const t = await turn(`[[${scenario}]] policy ${policy}`, policy === 'legacy' ? {} : { policy: policy as SafetyPolicy });
        await waitFor(() => t.state.status === 'waiting-approval' || !t.active, 15_000, 'approval or end');
        let got: string;
        if (t.state.status === 'waiting-approval') {
          got = 'ask';
          await t.approve('reject', { reason: 'test' });
        } else {
          const tool = tools(t)[0];
          got = tool && !tool.isError ? 'allow' : 'deny';
        }
        await t.finished;
        expect(got).toBe(want);
      }, 30_000);
    }
  }

  it('the policy is stored on the session; back to "" (the v0.2 default) asks again', async () => {
    const s = await h.api.createSession({ working_dir: h.project });
    await h.api.updateSafetyPolicy(s.id!, 'autonomous');
    expect((await h.api.getSession(s.id!)).safety_policy).toBe('autonomous');
    await h.api.updateSafetyPolicy(s.id!, '' as SafetyPolicy);
    const back = await h.api.getSession(s.id!);
    expect(back.safety_policy ?? '').toBe('');
    expect(back.tools_approved).toBe(false);
    const t = new TurnController(h.api, s.id!);
    await t.start({ agentId: AGENT, messages: [{ role: 'user', content: '[[write]] after reset' }] });
    await waitFor(() => t.state.status === 'waiting-approval' || !t.active, 15_000, 'approval or end');
    expect(t.state.status).toBe('waiting-approval');
    await t.approve('reject', { reason: 'test' });
    await t.finished;
  }, 30_000);

  it('steering during [[slow3]] reaches a later model request of the same turn', async () => {
    const t = await turn('[[slow3]] steer me');
    await waitFor(() => t.state.items.some((i) => i.kind === 'assistant'), 10_000, 'first text');
    const before = reqs(h).length;
    await h.api.steer(t.sessionId, [{ role: 'user', content: 'STEER-7f3a use short answers' }]);
    await t.finished;
    expect(t.state.status).toBe('finished');
    const later = reqs(h).slice(before);
    expect(later.some((r) => (r.messages ?? []).some((m) => m.role === 'user' && text(m.content).includes('STEER-7f3a')))).toBe(true);
  }, 30_000);

  it('a follow-up queued during [[slow3]] runs after the turn, in the same stream', async () => {
    const t = await turn('[[slow3]] then follow up');
    await waitFor(() => t.state.items.some((i) => i.kind === 'assistant'), 10_000, 'first text');
    const r = await h.api.followUp(t.sessionId, [{ role: 'user', content: '[[hello]] FOLLOW-9c2e' }], 'k-1');
    expect(r.status).toBe('queued_streaming');
    await t.finished;
    expect(t.state.status).toBe('finished');
    const users = t.state.items.filter((i) => i.kind === 'user').map((i) => (i as { text: string }).text);
    expect(users.some((u) => u.includes('FOLLOW-9c2e'))).toBe(true);
    const last = reqs(h).at(-1)!;
    expect(text(last.messages?.filter((m) => m.role === 'user').at(-1)?.content)).toContain('FOLLOW-9c2e');
  }, 30_000);

  it('a text attachment and an image attachment arrive in the model request (model declares image input)', async () => {
    const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
    const t = await turn({
      text: '[[hello]] see attached',
      parts: [
        { type: 'text', text: '[[hello]] see attached' },
        { type: 'document', document: { name: 'notes.txt', mime_type: 'text/plain', size: 11, source: { inline_text: 'ATTACHED-TEXT-41b' } } },
        { type: 'image_url', image_url: { url: `data:image/png;base64,${png}` } },
      ],
    }, { agent: 'vision' });
    await t.finished;
    expect(t.state.status).toBe('finished');
    const body = JSON.stringify(reqs(h).at(-1));
    expect(body).toContain('ATTACHED-TEXT-41b');
    expect(body).toContain(`data:image/png;base64,${png}`);
  }, 30_000);

  it('an image to a model without declared image input is dropped by docker-agent; text survives', async () => {
    const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
    const t = await turn({
      text: '[[hello]] image to a text model',
      parts: [{ type: 'text', text: '[[hello]] image to a text model' }, { type: 'image_url', image_url: { url: `data:image/png;base64,${png}` } }],
    });
    await t.finished;
    expect(t.state.status).toBe('finished');
    const body = JSON.stringify(reqs(h).at(-1));
    expect(body).toContain('image to a text model');
    expect(body).not.toContain('data:image/png');
  }, 30_000);
});
