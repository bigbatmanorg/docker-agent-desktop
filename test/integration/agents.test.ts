// Agent files from the Agents screen against docker-agent (roadmap 0.3 milestone 3).
import { spawn } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { agentTemplate } from '../../src/runtime/agent-files.ts';
import { haveRuntime, startHarness, type Harness } from './harness.ts';

/** `docker-agent-desktop-bridge check-agent` with its JSON line, as the app sends it. */
function checkAgent(file: string, home: string): Promise<{ event: string; message?: string }> {
  return new Promise((ok, fail) => {
    const p = spawn(resolve(process.env.DOCKER_AGENT_DESKTOP_BRIDGE!), ['check-agent'], { stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    p.stdout!.on('data', (d) => (out += String(d)));
    p.on('error', fail);
    p.on('exit', () => {
      try {
        ok(JSON.parse(out.trim().split('\n').pop()!));
      } catch (e) {
        fail(new Error(`bad output ${out}: ${e}`));
      }
    });
    p.stdin!.end(JSON.stringify({
      runtime: resolve(process.env.DOCKER_AGENT_DESKTOP_RUNTIME!), file,
      configDir: join(home, 'engine', 'config'), dataDir: join(home, 'engine', 'data'), cacheDir: join(home, 'engine', 'cache'),
    }) + '\n');
  });
}

describe.skipIf(!haveRuntime)('agent files against docker-agent', () => {
  let running: Harness;
  let dir: string;
  beforeAll(async () => {
    running = await startHarness({ name: 'agents-a' });
    mkdirSync(resolve('.work'), { recursive: true });
    dir = mkdtempSync(join(resolve('.work'), 'it-agentfiles-'));
    cpSync(resolve('test/integration/fixtures/agents'), dir, { recursive: true });
  }, 60_000);
  afterAll(async () => {
    await running?.close();
  }, 30_000);

  it('files from both templates pass the check and are listed after a restart', async () => {
    writeFileSync(join(dir, 'crew.yaml'), agentTemplate('crew', 'A crew from the template', 'team'));
    writeFileSync(join(dir, 'solo.yaml'), agentTemplate('solo', 'One agent from the template', 'single'));
    expect(await checkAgent(join(dir, 'crew.yaml'), running.home)).toEqual({ event: 'done' });
    expect(await checkAgent(join(dir, 'solo.yaml'), running.home)).toEqual({ event: 'done' });
    const restarted = await startHarness({ name: 'agents-b', agentsFrom: dir, model: running.model });
    try {
      const agents = await restarted.api.listAgents();
      expect(agents.find((a) => a.name === 'crew')?.description).toBe('A crew from the template');
      expect(agents.find((a) => a.name === 'solo')?.description).toBe('One agent from the template');
      expect(agents.find((a) => a.name === 'crew')?.multi).toBe(true);
    } finally {
      await restarted.close();
    }
  }, 90_000);

  it("an invalid file yields docker-agent's message and the running set is untouched", async () => {
    const before = (await running.api.listAgents()).map((a) => a.name).sort();
    writeFileSync(join(dir, 'broken.yaml'), 'agents:\n  root:\n    model: auto\n    descripton: typo\n');
    const r = await checkAgent(join(dir, 'broken.yaml'), running.home);
    expect(r.event).toBe('error');
    expect(r.message).toMatch(/unknown field "descripton"/);
    expect(r.message).not.toMatch(/\u001b\[/);
    expect((await running.api.health()) ?? true).toBeTruthy();
    expect((await running.api.listAgents()).map((a) => a.name).sort()).toEqual(before);
  }, 30_000);
});
