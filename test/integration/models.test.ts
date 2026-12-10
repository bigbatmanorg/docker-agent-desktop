// Roadmap 0.5 milestone 1: the endpoint's models through the real `docker-agent-desktop-bridge list-models`, and a
// chat started on a listed non-default model reaches the mock with that model name.
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TurnController } from '../../src/client/turn.ts';
import { haveRuntime, startHarness, waitFor, type Harness } from './harness.ts';
import { MOCK_MODELS, startMockModelServer, type MockModelServer } from './mock-model-server.ts';

/** Runs the real helper's list-models with one JSON line on stdin; returns its stdout lines. */
function listModels(req: object): Promise<{ code: number | null; lines: Record<string, unknown>[]; raw: string }> {
  return new Promise((ok) => {
    const p = spawn(resolve(process.env.DOCKER_AGENT_DESKTOP_BRIDGE!), ['list-models'], { stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    p.stdout!.on('data', (d) => (out += String(d)));
    p.on('exit', (code) => ok({ code, raw: out, lines: out.trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) }));
    p.stdin!.end(JSON.stringify(req) + '\n');
  });
}

describe.skipIf(!haveRuntime)('models of an endpoint', () => {
  let h: Harness;
  let keyed: MockModelServer;
  let dir: string;
  const key = 'it-key-0123456789';
  beforeAll(async () => {
    h = await startHarness({ name: 'models' });
    keyed = await startMockModelServer({ requireKey: key });
    mkdirSync(resolve('.work'), { recursive: true });
    dir = mkdtempSync(join(resolve('.work'), 'it-models-'));
    writeFileSync(join(dir, '.env'), `DOCKER_AGENT_DESKTOP_KEY_OTHER=x\nDOCKER_AGENT_DESKTOP_ENDPOINT_KEY=${key}\n`);
  }, 60_000);
  afterAll(async () => {
    await h?.close();
    await keyed?.close();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }, 30_000);

  it('lists the mock models through the helper', async () => {
    const r = await listModels({ baseUrl: h.model.url, keyVar: null, envFile: '' });
    expect(r.code).toBe(0);
    expect(r.lines).toEqual([{ event: 'models', ids: [...MOCK_MODELS].sort() }]);
  });

  it('sends the saved key only when keyVar is given, and never prints it', async () => {
    const without = await listModels({ baseUrl: keyed.url, keyVar: null, envFile: join(dir, '.env') });
    expect(without.code).toBe(1);
    expect(String(without.lines[0]?.message)).toContain('401');
    const withKey = await listModels({ baseUrl: keyed.url, keyVar: 'DOCKER_AGENT_DESKTOP_ENDPOINT_KEY', envFile: join(dir, '.env') });
    expect(withKey.code).toBe(0);
    expect(withKey.lines[0]?.ids).toEqual([...MOCK_MODELS].sort());
    expect(without.raw + withKey.raw).not.toContain(key);
    expect(keyed.requests.at(-1)?.authorization).toBe(`Bearer ${key}`);
  });

  it('a chat started on a listed non-default model reaches the mock with that model', async () => {
    const listed = (await listModels({ baseUrl: h.model.url, keyVar: null, envFile: '' })).lines[0]!.ids as string[];
    const other = listed.find((m) => m !== 'mock-model')!;
    const s = await h.api.createSession({ working_dir: h.project });
    const t = new TurnController(h.api, s.id!);
    const before = h.model.requests.length;
    await t.start({ agentId: 'mock', model: `endpoint/${other}`, messages: [{ role: 'user', content: 'first message' }] });
    await waitFor(() => !t.active, 20_000, 'turn end');
    const chats = h.model.requests.slice(before).filter((r) => r.path.endsWith('/chat/completions'))
      .map((r) => r.body as { model?: string; messages?: { role: string; content?: unknown }[] })
      .filter((b) => !JSON.stringify(b.messages).includes('generates concise, descriptive titles'));
    expect(chats.length).toBeGreaterThan(0);
    expect(chats.every((b) => b.model === other)).toBe(true);
  });
});
