// The command line's side of "one Docker Agent" with the real docker-agent: the merged config.yaml is
// read by the CLI, its aliases resolve, the CLI may rewrite the file, and `docker-agent run <agent>`
// answers with the provider, the key and the default model that were written there.
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawn } from 'node:child_process';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('@neutralinojs/lib', () => ({ filesystem: {}, os: {}, events: {} }));
import { cliAgentText, CLI_POLICY, DESKTOP_ONLY, EMPTY_RECORD, mergeCliConfig, mergeCliEnv } from '../../src/runtime/cli-share.ts';
import { providerBlocks } from '../../src/runtime/engine-config.ts';
import { BUILT_IN_AGENTS, SHARED_FILES } from '../../src/runtime/staging.ts';
import { haveRuntime } from './harness.ts';
import { startMockModelServer, type MockModelServer } from './mock-model-server.ts';

describe.skipIf(!haveRuntime)('the CLI with what the app shares', () => {
  let model: MockModelServer;
  let root = '';
  let agents = '';
  let configDir = '';
  const names = BUILT_IN_AGENTS.filter((n) => !DESKTOP_ONLY.includes(n));
  const engine = () => resolve(process.env.DOCKER_AGENT_DESKTOP_RUNTIME!);
  const env = () => ({ PATH: process.env.PATH!, HOME: root, USERPROFILE: root, TELEMETRY_ENABLED: 'false', ...(process.platform === 'win32' ? { SystemRoot: process.env.SystemRoot! } : {}) });
  const cli = (...args: string[]) => spawnSync(engine(), args, { encoding: 'utf8', env: env(), cwd: join(root, 'project'), timeout: 60_000 });
  let record = EMPTY_RECORD;

  beforeAll(async () => {
    model = await startMockModelServer({ scenarios: {} });
    mkdirSync(resolve('.work'), { recursive: true });
    root = mkdtempSync(join(resolve('.work'), 'it-cli-'));
    agents = join(root, 'app', 'cli', 'agents');
    configDir = join(root, '.config', 'cagent');
    for (const d of [join(agents, '_desktop'), configDir, join(root, 'project'), join(root, 'app', 'memory')]) mkdirSync(d, { recursive: true });
    const mcp = join(root, 'app', process.platform === 'win32' ? 'docker-agent-desktop-mcp.exe' : 'docker-agent-desktop-mcp');
    execFileSync(resolve(process.env.DOCKER_AGENT_DESKTOP_BRIDGE!), ['copy-self', '--out', mcp]);
    for (const f of SHARED_FILES) writeFileSync(join(agents, '_desktop', f), f === 'presentation.md' ? CLI_POLICY : f === 'openui-lang.md' ? '' : readFileSync(join('resources/agents/_desktop', f), 'utf8'));
    for (const n of names) {
      writeFileSync(join(agents, `${n}.yaml`), cliAgentText(readFileSync(`resources/agents/${n}.yaml`, 'utf8'), {
        mcp, memoryDb: join(root, 'app', 'memory', 'memory.db'), browserHome: root, desktopHome: root, agentBrowser: null, agentDesktop: null, chrome: null, searchUrl: '',
      }));
    }
    writeFileSync(join(root, 'project', 'AGENTS.md'), 'PROJECT-RULE-7 applies.\n');
    const merged = mergeCliConfig('version: v1\naliases:\n  mine: # my own\n    path: /nowhere/mine.yaml\n', {
      providers: providerBlocks({ providers: [{ id: 'gw', kind: 'custom', label: 'GW', baseUrl: model.url, keyVar: 'GW_KEY' }] }),
      aliases: Object.fromEntries(names.map((n) => [n, join(agents, `${n}.yaml`)])), defaultModel: 'gw/mock-model',
    }, record);
    const keys = await mergeCliEnv('', 'GW_KEY=test-value\n', ['GW_KEY'], merged.record, async (v) => createHash('sha256').update(v).digest('hex'));
    record = keys.record;
    writeFileSync(join(configDir, 'config.yaml'), merged.text);
    writeFileSync(join(configDir, '.env'), keys.text);
  }, 60_000);
  afterAll(async () => {
    await model?.close();
    if (root) rmSync(root, { recursive: true, force: true });
  });

  const aliases = () => (JSON.parse(cli('alias', 'list', '--json').stdout) as { name: string; path: string }[]).map((a) => a.name).sort();

  it('lists the agents next to the user\'s own alias', () => {
    expect(aliases()).toEqual([...names, 'mine'].sort());
  });

  it.each(names)('runs %s by name with the shared provider, key and default model', async (name) => {
    const before = model.requests.length;
    const r = await new Promise<{ code: number | null; out: string; err: string }>((done) => {
      const p = spawn(engine(), ['run', '--exec', name, '[[hello]] hi'], { env: env(), cwd: join(root, 'project') });
      let out = '', err = '';
      p.stdout.on('data', (d) => (out += d));
      p.stderr.on('data', (d) => (err += d));
      p.stdin.end();
      p.on('close', (code) => done({ code, out, err }));
    });
    expect(r.code, r.err + r.out).toBe(0);
    const req = model.requests.slice(before).find((x) => (x.body as { tools?: unknown[] }).tools?.length)!;
    const body = JSON.stringify(req.body);
    expect((req.body as { model: string }).model).toBe('mock-model');
    expect(body).toContain('PROJECT-RULE-7');
    expect(body).not.toContain('"stage_instruction"');
    expect(body).toContain('"add_memory"');
  }, 60_000);

  it('keeps following its entries after the CLI rewrote the file', () => {
    expect(cli('alias', 'add', 'another', join(agents, 'team.yaml')).status).toBe(0);
    const text = readFileSync(join(configDir, 'config.yaml'), 'utf8');
    const again = mergeCliConfig(text, { providers: {}, aliases: { team: join(agents, 'team.yaml') }, defaultModel: 'gw/other' }, record);
    expect(again.kept).toEqual([]);
    writeFileSync(join(configDir, 'config.yaml'), again.text);
    expect(aliases()).toEqual(['another', 'mine', 'team']);
    expect(existsSync(join(configDir, 'config.yaml'))).toBe(true);
    expect(again.text).toMatch(/default_model: "gw\/other"/);
    expect(again.text).not.toContain('base_url');
  });
});
