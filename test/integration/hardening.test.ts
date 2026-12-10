// Hardening checks against docker-agent and the mock model (roadmap milestone 7).
import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TurnController } from '../../src/client/turn.ts';
import { haveRuntime, startHarness, waitFor, type Harness } from './harness.ts';
import { startMockModelServer, type MockModelServer } from './mock-model-server.ts';

describe.skipIf(!haveRuntime)('two windows on one folder', () => {
  let model: MockModelServer;
  let a: Harness;
  let b: Harness;
  beforeAll(async () => {
    model = await startMockModelServer();
    mkdirSync(resolve('.work'), { recursive: true });
    const db = join(resolve('.work'), `shared-${process.pid}-${Date.now()}.db`);
    a = await startHarness({ name: 'winA', sessionDb: db, model });
    b = await startHarness({ name: 'winB', sessionDb: db, model });
  }, 90_000);
  afterAll(async () => {
    await a?.close();
    await b?.close();
    await model?.close();
  }, 30_000);

  it('runs a turn in each and both list both sessions', async () => {
    const sa = await a.api.createSession({ working_dir: a.project });
    const sb = await b.api.createSession({ working_dir: b.project });
    const ta = new TurnController(a.api, sa.id!);
    const tb = new TurnController(b.api, sb.id!);
    await Promise.all([
      ta.start({ agentId: 'mock', messages: [{ role: 'user', content: '[[hello]] from A' }] }),
      tb.start({ agentId: 'mock', messages: [{ role: 'user', content: '[[hello]] from B' }] }),
    ]);
    await Promise.all([ta.finished, tb.finished]);
    expect(ta.state.status).toBe('finished');
    expect(tb.state.status).toBe('finished');
    for (const h of [a, b]) {
      const ids = (await h.api.listSessions()).map((s) => s.id);
      expect(ids).toContain(sa.id);
      expect(ids).toContain(sb.id);
    }
    const hb = await b.api.getSession(sa.id!);
    expect((hb.messages ?? []).some((m) => m.message?.content === 'Hello, naïve wörld 🚀!')).toBe(true);
  }, 60_000);
});

describe.skipIf(!haveRuntime)('long streams', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await startHarness({ name: 'flood' });
  }, 60_000);
  afterAll(async () => {
    await h?.close();
  }, 30_000);

  for (const [marker, n] of [['flood', 1000], ['flood5k', 5000]] as const) {
    it(`[[${marker}]]: ${n} deltas complete; the retained raw events stay within the cap`, async () => {
      const s = await h.api.createSession({ working_dir: h.project });
      const t = new TurnController(h.api, s.id!);
      await t.start({ agentId: 'mock', messages: [{ role: 'user', content: `[[${marker}]] go` }] });
      await t.finished;
      expect(t.state.status).toBe('finished');
      const text = t.state.items.filter((i) => i.kind === 'assistant').map((i) => (i as { text: string }).text).join('');
      expect(text.startsWith('w0 w1 w2 ')).toBe(true);
      expect(text.endsWith(`w${n - 1} `)).toBe(true);
      // docker-agent batches model deltas into fewer agent_choice events.
      expect(t.state.counts.events).toBeGreaterThan(10);
      expect(t.state.log.length).toBeLessThanOrEqual(t.state.maxLog);
      expect(t.state.maxLog).toBe(2000);
    }, 60_000);
  }
});

/** Processes started by the [[sleeper]] scenario (the patterns do not match the query itself). */
function sleepers(): number {
  if (process.platform === 'win32') {
    const ps = "@(Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like ('*Start-Sleep -Seconds 30' + '11*') }).Count";
    return Number(execFileSync('powershell.exe', ['-NoProfile', '-Command', ps], { encoding: 'utf8' }).trim() || '0');
  }
  try {
    return execFileSync('pgrep', ['-f', 'sleep 30[12]1'], { encoding: 'utf8' }).trim().split('\n').filter(Boolean).length;
  } catch {
    return 0; // pgrep exits 1 when nothing matches
  }
}

describe.skipIf(!haveRuntime)('stopping the helper ends shell commands', () => {
  it('[[sleeper]]: no sleep process is left within 10 s after the window closes', async () => {
    const h = await startHarness({ name: 'sleeper' });
    try {
      expect(sleepers()).toBe(0);
      const s = await h.api.createSession({ working_dir: h.project });
      await h.api.toggleToolsApproved(s.id!);
      const t = new TurnController(h.api, s.id!);
      await t.start({ agentId: 'mock', messages: [{ role: 'user', content: '[[sleeper]] go' }] });
      const want = process.platform === 'win32' ? 1 : 2;
      await waitFor(() => sleepers() >= want, 20_000, 'sleep processes');
      t.cancel();
    } finally {
      await h.close();
    }
    const until = Date.now() + 10_000;
    while (sleepers() > 0 && Date.now() < until) await new Promise((r) => setTimeout(r, 200));
    expect(sleepers()).toBe(0);
  }, 60_000);
});
