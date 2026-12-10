// 1.2 M1: tool discovery with the real docker-agent-desktop-bridge and engine. The output of
// `docker-agent-desktop-bridge toolsets` parses with its schemas and lands under the configured
// toolsets of each member; a sub-agent's transfer tool is "other".
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseToolsets, toolGroups } from '../../src/runtime/tools.ts';
import { haveRuntime, startHarness, type Harness } from './harness.ts';

function helper(command: string, req: object): Promise<Record<string, unknown>> {
  return new Promise((ok) => {
    const p = spawn(resolve(process.env.DOCKER_AGENT_DESKTOP_BRIDGE!), [command], { stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    p.stdout!.on('data', (d) => (out += String(d)));
    p.on('exit', () => ok(JSON.parse(out.trim().split('\n').pop() || '{}') as Record<string, unknown>));
    p.stdin!.end(JSON.stringify(req) + '\n');
  });
}

describe.skipIf(!haveRuntime)('tools of an agent', () => {
  let h: Harness;
  let fixtures: string;
  beforeAll(async () => {
    mkdirSync(resolve('.work'), { recursive: true });
    fixtures = mkdtempSync(join(resolve('.work'), 'it-tools-fixture-'));
    mkdirSync(join(fixtures, 'agents'));
    writeFileSync(join(fixtures, 'agents', 'tooly.yaml'), [
      'agents:',
      '  root:',
      '    model: endpoint/mock-model',
      '    instruction: hi',
      '    sub_agents: [helper]',
      '    toolsets:',
      '      - type: filesystem',
      '        tools: [read_file]',
      '      - type: think',
      '  helper:',
      '    model: endpoint/mock-model',
      '    instruction: hi',
      '    toolsets:',
      '      - type: todo',
      '',
    ].join('\n'));
    h = await startHarness({ name: 'tools', agentsFrom: join(fixtures, 'agents') });
  }, 60_000);
  afterAll(async () => {
    await h?.close();
    rmSync(fixtures, { recursive: true, force: true });
  });

  it('discovery output parses and groups under the resolved config', async () => {
    const engine = {
      runtime: resolve(process.env.DOCKER_AGENT_DESKTOP_RUNTIME!), configDir: join(h.home, 'engine', 'config'), dataDir: join(h.home, 'engine', 'data'),
      cacheDir: join(h.home, 'engine', 'cache'), envFile: '', env: { DOCKER_AGENT_DEFAULT_MODEL: 'endpoint/mock-model' }, dir: h.project,
    };
    const ev = await helper('toolsets', { ...engine, file: join(h.home, 'projects', 'proj', 'agents', 'tooly.yaml') });
    expect(ev.event).toBe('done');
    const tools = parseToolsets(String(ev.output));
    const read = tools.find((a) => a.agent === 'root')!.tools.find((t) => t.name === 'read_file')!;
    expect(read.parameters).toMatchObject({ type: 'object', required: ['path'] });
    expect(read.annotations?.readOnlyHint).toBe(true);
    const [root, helperMember] = toolGroups(await h.api.getAgentConfig('tooly'), tools);
    expect(root!.toolsets.map((t) => [t.type, t.filter, t.tools?.map((x) => x.name)])).toEqual([['filesystem', ['read_file'], ['read_file']], ['think', [], ['think']]]);
    expect(root!.other!.map((t) => t.name)).toEqual(['transfer_task']);
    expect(helperMember!.toolsets[0]!.tools!.length).toBeGreaterThan(0);
    expect(helperMember!.other).toEqual([]);
  }, 120_000);
});
