// 1.2 M4: an agent with the plan toolset writes a plan in a chat (mock model, real engine); the
// turn counts the plan_changed events, and the real docker-agent-desktop-bridge `plans` command
// lists and reads it from the runtime's data folder. A missing plan is not_found.
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TurnController } from '../../src/client/turn.ts';
import { parsePlan, parsePlanList } from '../../src/runtime/plans.ts';
import { haveRuntime, startHarness, waitFor, type Harness } from './harness.ts';

function helper(command: string, req: object): Promise<Record<string, unknown>> {
  return new Promise((ok) => {
    const p = spawn(resolve(process.env.DOCKER_AGENT_DESKTOP_BRIDGE!), [command], { stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    p.stdout!.on('data', (d) => (out += String(d)));
    p.on('exit', () => ok(JSON.parse(out.trim().split('\n').pop() || '{}') as Record<string, unknown>));
    p.stdin!.end(JSON.stringify(req) + '\n');
  });
}

describe.skipIf(!haveRuntime)('shared plans', () => {
  let h: Harness;
  let fixtures: string;
  beforeAll(async () => {
    mkdirSync(resolve('.work'), { recursive: true });
    fixtures = mkdtempSync(join(resolve('.work'), 'it-plans-fixture-'));
    mkdirSync(join(fixtures, 'agents'));
    writeFileSync(join(fixtures, 'agents', 'planner.yaml'), 'agents:\n  root:\n    model: endpoint/mock-model\n    instruction: Plan the work.\n    toolsets:\n      - type: plan\n');
    h = await startHarness({ name: 'plans', agentsFrom: join(fixtures, 'agents') });
  }, 60_000);
  afterAll(async () => {
    await h?.close();
    rmSync(fixtures, { recursive: true, force: true });
  });

  it('a plan written in a chat is listed and read through the bridge', async () => {
    const engine = {
      runtime: resolve(process.env.DOCKER_AGENT_DESKTOP_RUNTIME!), configDir: join(h.home, 'engine', 'config'), dataDir: join(h.home, 'engine', 'data'),
      cacheDir: join(h.home, 'engine', 'cache'), envFile: '', env: {}, dir: h.project,
    };
    const before = await helper('plans', { ...engine, action: 'list' });
    expect(before.event).toBe('done');
    expect(parsePlanList(String(before.output))).toEqual([]);

    const s = await h.api.createSession({ working_dir: h.project });
    const t = new TurnController(h.api, s.id!);
    await t.start({ agentId: 'planner', messages: [{ role: 'user', content: '[[plan]] plan the release' }] });
    for (let i = 0; i < 4; i++) {
      await waitFor(() => t.state.status === 'waiting-approval' || !t.active, 30_000, 'approval or end');
      if (!t.active) break;
      await t.approve('approve', { sessionId: [...t.state.approvals.keys()][0]! });
    }
    await t.finished;
    expect(t.state.status).toBe('finished');
    expect(t.state.planChanges).toBe(2);

    const listed = await helper('plans', { ...engine, action: 'list' });
    expect(parsePlanList(String(listed.output))).toEqual([expect.objectContaining({ name: 'gui-release', title: 'GUI release plan', status: 'in_progress', version: 2 })]);
    const got = await helper('plans', { ...engine, action: 'get', name: 'gui-release' });
    expect(parsePlan(String(got.output)).content).toContain('- [ ] check on Windows');
    const missing = await helper('plans', { ...engine, action: 'get', name: 'nope' });
    expect(missing).toMatchObject({ event: 'error', reason: 'not_found' });
  }, 120_000);
});
