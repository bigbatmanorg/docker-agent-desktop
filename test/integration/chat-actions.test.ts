// Roadmap 0.5 milestone 7: chat actions against the real docker-agent and helper. Fact checks:
// `docker-agent debug title` through `docker-agent-desktop-bridge title` makes a title with the folder's model;
// PATCH /title stores it; a message added with POST /messages is seen by the next run; batch delete
// deletes idle chats and names the ones it could not delete.
import { spawn } from 'node:child_process';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TurnController } from '../../src/client/turn.ts';
import { haveRuntime, startHarness, waitFor, type Harness } from './harness.ts';

function helper(command: string, req: object): Promise<{ code: number | null; ev: Record<string, unknown> }> {
  return new Promise((ok) => {
    const p = spawn(resolve(process.env.DOCKER_AGENT_DESKTOP_BRIDGE!), [command], { stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    p.stdout!.on('data', (d) => (out += String(d)));
    p.on('exit', (code) => ok({ code, ev: JSON.parse(out.trim().split('\n').pop() || '{}') }));
    p.stdin!.end(JSON.stringify(req) + '\n');
  });
}

type Req = { messages?: { role: string; content?: unknown }[] };

describe.skipIf(!haveRuntime)('chat actions', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await startHarness({ name: 'actions' });
  }, 30_000);
  afterAll(async () => {
    await h?.close();
  }, 30_000);

  async function turn(sessionId: string, text: string) {
    const t = new TurnController(h.api, sessionId);
    await t.start({ agentId: 'mock', messages: [{ role: 'user', content: text }] });
    await t.finished;
    return t;
  }

  it('regenerates a title through docker-agent-desktop-bridge title and stores it', async () => {
    const s = await h.api.createSession({ working_dir: h.project });
    await turn(s.id!, '[[hello]] tell me about rust');
    const engine = {
      runtime: resolve(process.env.DOCKER_AGENT_DESKTOP_RUNTIME!), configDir: join(h.home, 'engine', 'config'), dataDir: join(h.home, 'engine', 'data'),
      cacheDir: join(h.home, 'engine', 'cache'), envFile: '', env: { DOCKER_AGENT_DEFAULT_MODEL: 'endpoint/mock-model' }, dir: h.project,
    };
    const before = h.model.requests.length;
    const r = await helper('title', { ...engine, file: join(h.home, 'projects', 'proj', 'agents', 'mock.yaml'), model: 'endpoint/mock-model-2', text: '-x [[hello]] tell me about rust' });
    expect(r.code).toBe(0);
    expect(typeof r.ev.output).toBe('string');
    expect(String(r.ev.output).length).toBeGreaterThan(0);
    // The title model got the text (also a text starting with "-") and the chat's model.
    const req = h.model.requests.slice(before).map((x) => x.body as Req & { model?: string });
    expect(req.some((b) => JSON.stringify(b.messages).includes('-x [[hello]] tell me about rust') && b.model === 'mock-model-2')).toBe(true);
    await h.api.updateTitle(s.id!, String(r.ev.output));
    expect((await h.api.getSession(s.id!)).title).toBe(String(r.ev.output));
    // A broken agent file: docker-agent's error comes back.
    const bad = await helper('title', { ...engine, file: join(h.home, 'nope.yaml'), model: '', text: 'x' });
    expect(bad.code).toBe(1);
    expect(String(bad.ev.message)).not.toBe('');
  }, 60_000);

  it('a message added without running is seen by the next run', async () => {
    const s = await h.api.createSession({ working_dir: h.project });
    await turn(s.id!, '[[hello]] first');
    await h.api.addMessage(s.id!, { agent_name: '', message: { role: 'user', content: 'Note added without running: the answer is 42.' } } as never);
    const hist = await h.api.getSession(s.id!);
    expect(hist.messages?.some((m) => m.message.content === 'Note added without running: the answer is 42.')).toBe(true);
    const before = h.model.requests.length;
    await turn(s.id!, '[[hello]] second');
    const sent = h.model.requests.slice(before).map((x) => JSON.stringify((x.body as Req).messages));
    expect(sent.some((m) => m.includes('the answer is 42.') && m.includes('[[hello]] second'))).toBe(true);
  }, 60_000);

  it('adding a message while a turn runs is refused', async () => {
    const s = await h.api.createSession({ working_dir: h.project });
    const t = new TurnController(h.api, s.id!);
    await t.start({ agentId: 'mock', messages: [{ role: 'user', content: '[[slow3]]' }] });
    await waitFor(() => t.state.status === 'running' || !t.active, 10_000, 'running');
    await expect(h.api.addMessage(s.id!, { agent_name: '', message: { role: 'user', content: 'x' } } as never)).rejects.toThrow();
    await t.finished;
  }, 60_000);

  it('batch delete deletes idle chats', async () => {
    const a = await h.api.createSession({ working_dir: h.project });
    const b = await h.api.createSession({ working_dir: h.project });
    const r = await h.api.batchDelete([a.id!, b.id!, 'no-such-session']);
    const left = (await h.api.listSessions()).map((x) => x.id);
    expect(left).not.toContain(a.id);
    expect(left).not.toContain(b.id);
    expect(r.deleted_count + r.failed_count).toBe(3);
    expect(r.deleted_count).toBeGreaterThanOrEqual(2);
  }, 60_000);
});
