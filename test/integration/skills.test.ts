// Roadmap 0.5 milestone 12: skills with the real docker-agent. A skill created as Docker Agent creates it
// (a folder with SKILL.md in the chat folder's .agents/skills) is listed by `docker-agent-desktop-bridge skills`
// with its path, and a chat reads it with read_skill. HOME (and USERPROFILE) point into the test
// folder so the user's own skill folders are never searched.
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TurnController } from '../../src/client/turn.ts';
import { newSkillFile, parseSkills, skillRoots, skillScope } from '../../src/runtime/skills.ts';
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

describe.skipIf(!haveRuntime)('skills', () => {
  let h: Harness;
  let fixtures: string;
  let fakeHome: string;
  beforeAll(async () => {
    mkdirSync(resolve('.work'), { recursive: true });
    fixtures = mkdtempSync(join(resolve('.work'), 'it-skills-fixture-'));
    fakeHome = join(fixtures, 'user home');
    mkdirSync(fakeHome);
    const agents = join(fixtures, 'agents');
    mkdirSync(agents);
    writeFileSync(join(agents, 'skilled.yaml'), [
      'agents:',
      '  root:',
      '    model: endpoint/mock-model',
      '    description: Uses skills',
      '    instruction: Use your skills.',
      '    skills: true',
      '',
    ].join('\n'));
    h = await startHarness({ name: 'skills', agentsFrom: agents, env: { HOME: fakeHome, USERPROFILE: fakeHome } });
  }, 60_000);
  afterAll(async () => {
    await h?.close();
    if (fixtures) rmSync(fixtures, { recursive: true, force: true });
  }, 30_000);

  it('a new skill is listed with its path and a chat reads it', async () => {
    const engine = {
      runtime: resolve(process.env.DOCKER_AGENT_DESKTOP_RUNTIME!), configDir: join(h.home, 'engine', 'config'), dataDir: join(h.home, 'engine', 'data'),
      cacheDir: join(h.home, 'engine', 'cache'), envFile: '', env: { DOCKER_AGENT_DEFAULT_MODEL: 'endpoint/mock-model', HOME: fakeHome, USERPROFILE: fakeHome }, dir: h.project,
    };
    const file = join(h.home, 'projects', 'proj', 'agents', 'skilled.yaml');
    const before = await helper('skills', { ...engine, file });
    expect(before.ev.event).toBe('done');
    expect(parseSkills(String(before.ev.output))[0]!.skills).toEqual([]);

    const dir = join(h.project, '.agents', 'skills', 'it-notes');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'SKILL.md'), newSkillFile('it-notes', 'Keep notes: the integration skill').replace('Describe when', 'MARKER-7351. Describe when').replace(/\n/g, '\r\n'));
    const after = await helper('skills', { ...engine, file });
    const skill = parseSkills(String(after.ev.output))[0]!.skills[0]!;
    expect(skill).toMatchObject({ name: 'it-notes', description: 'Keep notes: the integration skill', forked: false });
    expect(skillScope(skill.path, skillRoots(h.project, fakeHome), engine.cacheDir).scope).toBe('project');

    const s = await h.api.createSession({ working_dir: h.project });
    const t = new TurnController(h.api, s.id!);
    await t.start({ agentId: 'skilled', messages: [{ role: 'user', content: '[[readskill]] take notes' }] });
    await waitFor(() => t.state.status !== 'running' && t.state.status !== 'starting', 30_000, 'turn end');
    if (t.state.status === 'waiting-approval') await t.approve('approve');
    await t.finished;
    expect(t.state.status).toBe('finished');
    const call = t.state.items.find((i) => i.kind === 'tool' && i.name === 'read_skill') as { output?: string; response?: string | null; isError?: boolean } | undefined;
    expect(call?.isError).toBe(false);
    expect(`${call?.output ?? ''}${call?.response ?? ''}`).toContain('MARKER-7351');
  }, 120_000);
});
