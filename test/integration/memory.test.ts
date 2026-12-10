// Roadmap 0.5 milestone 4: one memory for the built-in agents. Fact check (step 1) and the
// milestone's integration test: an agent with `type: memory` and `path: ${env.DOCKER_AGENT_DESKTOP_MEMORY_DB}`
// stores in folder A; after a restart of both runtimes a new chat in folder B finds it; two
// runtimes adding at the same time lose nothing (several adds in one batch: see below); add_memory runs without a prompt (permissions:
// allow), delete_memory asks; `docker-agent-desktop-bridge memory` lists and deletes on the same file.
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TurnController } from '../../src/client/turn.ts';
import { haveRuntime, startHarness, waitFor, type Harness } from './harness.ts';
import { startMockModelServer, type MockModelServer } from './mock-model-server.ts';

function helperMemory(req: object): Promise<{ code: number | null; ev: Record<string, unknown> }> {
  return new Promise((ok) => {
    const p = spawn(resolve(process.env.DOCKER_AGENT_DESKTOP_BRIDGE!), ['memory'], { stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    p.stdout!.on('data', (d) => (out += String(d)));
    p.on('exit', (code) => ok({ code, ev: JSON.parse(out.trim().split('\n').pop() || '{}') }));
    p.stdin!.end(JSON.stringify(req) + '\n');
  });
}

describe.skipIf(!haveRuntime)('shared memory of the built-in agents', () => {
  let model: MockModelServer;
  let dir: string;
  let db: string;
  const open: Harness[] = [];
  const start = async (name: string) => {
    const h = await startHarness({ name, model, agentsFrom: 'test/integration/fixtures/memory-agents', env: { DOCKER_AGENT_DESKTOP_MEMORY_DB: db } });
    open.push(h);
    return h;
  };
  const close = async (h: Harness) => {
    open.splice(open.indexOf(h), 1);
    await h.close();
  };
  beforeAll(async () => {
    model = await startMockModelServer();
    mkdirSync(resolve('.work'), { recursive: true });
    dir = mkdtempSync(join(resolve('.work'), 'it-memory '));
    db = join(dir, 'memory', 'memory.db');
  }, 30_000);
  afterAll(async () => {
    for (const h of [...open]) await h.close();
    await model?.close();
    if (dir) rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }, 60_000);

  async function turn(h: Harness, text: string, policy?: 'strict') {
    const s = await h.api.createSession({ working_dir: h.project });
    if (policy) await h.api.updateSafetyPolicy(s.id!, policy);
    const t = new TurnController(h.api, s.id!);
    let asked = false;
    await t.start({ agentId: 'memo', messages: [{ role: 'user', content: text }] });
    await waitFor(() => t.state.status === 'waiting-approval' || !t.active, 20_000, 'approval or end');
    if (t.active) {
      asked = true;
      await t.approve('reject', { sessionId: [...t.state.approvals.keys()][0]! });
    }
    await t.finished;
    const responses = t.state.items.filter((i) => i.kind === 'tool').map((i) => i as unknown as { name: string; response: string | null });
    return { t, asked, responses };
  }

  it('stores in folder A without a prompt, in the default mode and in "Ask for everything"', async () => {
    const a = await start('memA');
    const r = await turn(a, '[[memory]] remember');
    expect(r.asked).toBe(false);
    expect(r.t.state.status).toBe('finished');
    expect(r.responses.find((x) => x.name === 'add_memory')?.response ?? '').not.toMatch(/error|denied/i);
    const strict = await turn(a, '[[memory]] remember again', 'strict');
    expect(strict.asked).toBe(false);
    const listed = await helperMemory({ db, op: 'list' });
    expect(listed.code).toBe(0);
    const entries = listed.ev.entries as { id: string; memory: string; category: string }[];
    expect(entries.filter((e) => e.memory === 'favourite editor is Helix' && e.category === 'preference')).toHaveLength(2);
    // delete_memory is not allowed by the file: the default mode asks.
    const forget = await turn(a, '[[forget]]');
    expect(forget.asked).toBe(true);
    await close(a);
  }, 90_000);

  it('after a restart, a new chat in folder B finds it with search_memories', async () => {
    const a2 = await start('memA2');
    const b = await start('memB');
    const r = await turn(b, '[[recall]] which editor do I like?');
    expect(r.asked).toBe(false);
    expect(r.responses.find((x) => x.name === 'search_memories')?.response ?? '').toContain('favourite editor is Helix');
    // Two runtimes adding at the same time lose nothing: five rounds of one add_memory in each
    // runtime, A and B in parallel.
    // On Windows two runtimes adding in the same 100 ns step can also collide (seen once in CI,
    // 2026-12-04): what Docker Agent relies on is that a failed add is a visible error, never a silent loss.
    const count = async () => ((await helperMemory({ db, op: 'list' })).ev.entries as unknown[]).length;
    const stored = (r: Awaited<ReturnType<typeof turn>>) => r.responses.filter((x) => x.name === 'add_memory' && /Memory added successfully/.test(x.response ?? '')).length;
    const before = await count();
    let ok = 0;
    for (let i = 0; i < 5; i++) {
      const [x, y] = await Promise.all([turn(a2, '[[memory]] again'), turn(b, '[[memory]] again')]);
      expect([x.t.state.status, y.t.state.status]).toEqual(['finished', 'finished']);
      for (const r of [x, y]) {
        const add = r.responses.find((z) => z.name === 'add_memory');
        expect(add?.response ?? '').toMatch(/Memory added successfully|UNIQUE constraint failed/);
        ok += stored(r);
      }
    }
    expect(await count()).toBe(before + ok);
    if (process.platform !== 'win32') expect(ok).toBe(10);
    // Several add_memory calls in one model batch run in parallel inside one runtime, and
    // docker-agent v1.168.1 makes the id from time.Now().UnixNano(): on Windows (100 ns clock) some
    // of them fail with "UNIQUE constraint failed" (DOCKER-AGENT-FACTS "Memory"). What Docker Agent relies
    // on: nothing is lost silently — every call either stored its entry or returned an error to
    // the model (shown as a failed call in the timeline).
    const mid = await count();
    const many = await turn(b, '[[memmany]]');
    const adds = many.responses.filter((x) => x.name === 'add_memory');
    expect(adds).toHaveLength(5);
    const okBatch = adds.filter((x) => /Memory added successfully/.test(x.response ?? '')).length;
    expect(adds.filter((x) => !/Memory added successfully/.test(x.response ?? '')).every((x) => /UNIQUE constraint failed/.test(x.response ?? ''))).toBe(true);
    expect(await count()).toBe(mid + okBatch);
    if (process.platform !== 'win32') expect(okBatch).toBe(5);
    const after = (await helperMemory({ db, op: 'list' })).ev.entries as { id: string; memory: string }[];
    // docker-agent-desktop-bridge memory delete while both runtimes run; the agents no longer find it.
    for (const e of after.filter((e) => e.memory === 'favourite editor is Helix')) {
      expect((await helperMemory({ db, op: 'delete', id: e.id })).code).toBe(0);
    }
    const again = await turn(b, '[[recall]] which editor do I like?');
    expect(again.responses.find((x) => x.name === 'search_memories')?.response ?? '').not.toContain('Helix');
    await close(a2);
    await close(b);
  }, 120_000);
});
