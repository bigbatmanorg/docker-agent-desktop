// Roadmap 0.5 milestone 9: `docker-agent doctor` through `docker-agent-desktop-bridge doctor` with the runtime's
// folders and DOCKER_AGENT_DESKTOP_HOME/.env. Fact checks: the key in .env counts ("found ... env-file") and its
// value is never printed; an agent that needs a missing key gives exit code 1 and an Issues list.
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { haveRuntime, startHarness, type Harness } from './harness.ts';

function helper(req: object): Promise<{ code: number | null; ev: Record<string, unknown> }> {
  return new Promise((ok) => {
    const p = spawn(resolve(process.env.DOCKER_AGENT_DESKTOP_BRIDGE!), ['doctor'], { stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    p.stdout!.on('data', (d) => (out += String(d)));
    p.on('exit', (code) => ok({ code, ev: JSON.parse(out.trim().split('\n').pop() || '{}') }));
    p.stdin!.end(JSON.stringify(req) + '\n');
  });
}

const KEY = 'sk-doctor-test-value-0123456789';

describe.skipIf(!haveRuntime)('doctor', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await startHarness({ name: 'doctor', envText: `OPENAI_API_KEY=${KEY}\n` });
  }, 30_000);
  afterAll(async () => {
    await h?.close();
  }, 30_000);

  const engine = () => ({
    runtime: resolve(process.env.DOCKER_AGENT_DESKTOP_RUNTIME!), configDir: join(h.home, 'engine', 'config'), dataDir: join(h.home, 'engine', 'data'),
    cacheDir: join(h.home, 'engine', 'cache'), envFile: join(h.home, '.env'), env: { DOCKER_AGENT_DEFAULT_MODEL: 'endpoint/mock-model' }, dir: h.project,
  });

  it('reports the key from the env file without its value, and no issues for the mock agent', async () => {
    const r = await helper({ ...engine(), file: join(h.home, 'projects', 'proj', 'agents', 'mock.yaml') });
    expect(r.code).toBe(0);
    expect(r.ev.event).toBe('done');
    const out = String(r.ev.output);
    expect(out).toMatch(/openai\s+found\s+OPENAI_API_KEY\s+env-file/);
    expect(out).toContain('auto -> endpoint/mock-model');
    expect(out).toContain('No issues found.');
    expect(r.ev.code).toBe(0);
    expect(JSON.stringify(r.ev)).not.toContain(KEY);
  }, 90_000);

  it('an agent that needs a missing key: exit code 1 and the issue', async () => {
    const file = join(h.home, 'needs-key.yaml');
    writeFileSync(file, 'agents:\n  root:\n    model: anthropic/claude-sonnet-4-5\n    description: x\n    instruction: x\n');
    const r = await helper({ ...engine(), file });
    expect(r.code).toBe(0);
    expect(r.ev.code).toBe(1);
    expect(String(r.ev.output)).toMatch(/requires environment variables that are not set: ANTHROPIC_API_KEY/);
    expect(String(r.ev.stderr)).toContain('1 issue(s) found');
  }, 90_000);
});
