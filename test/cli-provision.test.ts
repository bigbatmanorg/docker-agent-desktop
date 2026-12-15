// Which docker-agent the app runs, and what it installs for the command line (src/provision/cli.ts),
// on real folders under .work/ with scripts in place of the program.
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync, copyFileSync, renameSync, readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { afterAll, beforeEach, describe, expect, test, vi } from 'vitest';

const env: Record<string, string> = {};
const fetched: string[] = [];
vi.mock('@neutralinojs/lib', () => ({ filesystem: {}, os: { getEnv: async (k: string) => env[k] ?? '' }, events: {} }));
vi.mock('../src/log.ts', () => ({ log: async () => {} }));
vi.mock('../src/platform/env.ts', () => ({ getEnv: async (k: string) => env[k] ?? '', platformKey: () => 'linux_x64', hostPid: () => 1 }));
vi.mock(import('../src/platform/fs.ts'), async (orig) => ({
  ...(await orig()),
  exists: async (p: string) => existsSync(p), isDirectory: async (p: string) => existsSync(p) && statSync(p).isDirectory(),
  readText: async (p: string) => readFileSync(p, 'utf8'), writeText: async (p: string, t: string) => { mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, t); },
  mkdirp: async (p: string) => { mkdirSync(p, { recursive: true }); }, remove: async (p: string) => rmSync(p, { recursive: true, force: true }),
  copyFile: async (a: string, b: string) => { mkdirSync(dirname(b), { recursive: true }); copyFileSync(a, b); }, move: async (a: string, b: string) => renameSync(a, b),
  makeExecutable: async (p: string) => chmodSync(p, 0o755), withLock: async <T,>(_p: string, fn: () => Promise<T>) => fn(),
  list: async (d: string) => readdirSync(d, { withFileTypes: true }).map((e) => ({ name: e.name, path: join(d, e.name), isFile: e.isFile(), isDirectory: e.isDirectory() })),
}));
const program = (version: string) => `#!/bin/sh\necho "docker agent version ${version}"\n`;
const put = (path: string, text: string) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, text); chmodSync(path, 0o755); };
/** The helper (`fetch`, `write-private`) and the programs themselves (`version`). */
vi.mock('../src/platform/proc.ts', () => ({
  spawnHelper: async (path: string, args: string[]) => {
    const out = (a: string) => args[args.indexOf(a) + 1]!.replace(/^'|'$/g, '');
    const lines: string[] = [];
    let code: number | null = 0;
    if (args[0] === 'fetch') { fetched.push(out('--out')); put(out('--out'), program('v1.168.1')); lines.push('{"event":"done"}'); }
    else if (args[0] === 'write-private') lines.push('{"event":"done"}');
    else { const r = spawnSync(path, args, { encoding: 'utf8' }); code = r.status; lines.push(...(r.stdout ?? '').split('\n')); }
    return {
      onLine: (cb: (l: string) => void) => lines.forEach(cb), exited: Promise.resolve(code), stderrText: () => '', kill: async () => {}, closeStdin: async () => {},
      writeLine: async (t: string) => { mkdirSync(dirname(out('--out')), { recursive: true }); writeFileSync(out('--out'), t + '\n', { mode: 0o600 }); },
    };
  },
}));

const { resolveEngine, syncCli, cliStatus, sharesCli } = await import('../src/provision/cli.ts');
const { DEFAULT_SETTINGS } = await import('../src/stores/settings.ts');

mkdirSync(resolve('.work'), { recursive: true });
const root = mkdtempSync(join(resolve('.work'), 'cli-prov-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let n = 0;
let user = '';
let home = '';
const plugin = () => join(user, '.docker/cli-plugins/docker-agent');
const resolveIt = (s = {}) => resolveEngine(home, '/bridge', { ...DEFAULT_SETTINGS, ...s }, () => {});
beforeEach(() => {
  user = join(root, `u${++n}`);
  home = join(user, '.docker-agent-desktop');
  mkdirSync(home, { recursive: true });
  for (const k of Object.keys(env)) delete env[k];
  Object.assign(env, { HOME: user, PATH: join(user, 'bin') });
  fetched.length = 0;
});

describe.skipIf(process.platform === 'win32')('the program', () => {
  test('nothing installed: it becomes the CLI, as plugin and as command', async () => {
    expect(await resolveIt()).toEqual({ path: plugin(), tag: 'v1.168.1' });
    expect(fetched).toEqual([plugin()]);
    const r = spawnSync(join(user, '.local/bin/docker-agent'), ['version'], { encoding: 'utf8', env: { HOME: user, PATH: process.env.PATH! } });
    expect(r.stdout).toContain('v1.168.1');
    // The next start finds it.
    fetched.length = 0;
    expect((await resolveIt()).path).toBe(plugin());
    expect(fetched).toEqual([]);
  });
  test('an earlier install of the app: its own copy is reused, nothing is downloaded', async () => {
    put(join(home, 'runtime/v1.168.1/docker-agent'), program('v1.168.1'));
    expect((await resolveIt()).path).toBe(plugin());
    expect(fetched).toEqual([]);
    expect(readdirSync(dirname(plugin()))).toEqual(['docker-agent']);
  });
  test('a newer CLI is used as it is, wherever it is', async () => {
    put(join(user, 'bin/docker-agent'), program('v1.171.0'));
    expect(await resolveIt()).toEqual({ path: join(user, 'bin/docker-agent'), tag: 'v1.171.0' });
    expect(existsSync(plugin())).toBe(false);
  });
  test('an older, broken or next-major CLI is left alone and the app uses its own copy', async () => {
    for (const text of [program('v1.100.0'), program('v2.0.0'), '#!/bin/sh\nexit 1\n']) {
      put(plugin(), text);
      expect((await resolveIt()).path).toBe(join(home, 'runtime/v1.168.1/docker-agent'));
      expect(readFileSync(plugin(), 'utf8')).toBe(text);
      expect(cliStatus()).toMatchObject({ program: null });
      expect(cliStatus()!.note).toContain('left as it is');
    }
  });
  test('the program this app installed earlier follows the app; one the user replaced does not', async () => {
    const record = (tag: string) => { mkdirSync(join(home, 'engine'), { recursive: true }); writeFileSync(join(home, 'engine/cli-share.json'), JSON.stringify({ engine: { path: plugin(), tag } })); };
    put(plugin(), program('v1.160.0'));
    record('v1.160.0');
    expect((await resolveIt()).path).toBe(plugin());
    expect(fetched).toEqual([plugin()]);
    put(plugin(), program('v1.150.0'));
    expect((await resolveIt()).path).not.toBe(plugin());
    expect(readFileSync(plugin(), 'utf8')).toBe(program('v1.150.0'));
  });
  test('switched off, or with its own data folder: nothing outside it is touched', async () => {
    expect((await resolveIt({ cliShare: false })).path).toBe(join(home, 'runtime/v1.168.1/docker-agent'));
    env.DOCKER_AGENT_DESKTOP_HOME = home;
    expect((await resolveIt()).path).toBe(join(home, 'runtime/v1.168.1/docker-agent'));
    expect(await sharesCli({ cliShare: true })).toBe(true);
    expect(existsSync(join(user, '.docker'))).toBe(false);
    expect(existsSync(join(user, '.local'))).toBe(false);
  });
});

describe.skipIf(process.platform === 'win32')('the configuration', () => {
  const settings = { ...DEFAULT_SETTINGS, providers: [{ id: 'gw', kind: 'custom' as const, label: 'GW', baseUrl: 'http://gw.test/v1', keyVar: 'GW_KEY' }], defaultModel: 'gw/m' };
  const sync = (s = settings) => syncCli({ home, bridge: '/bridge', mcpDir: join(home, 'bin/mcp-x'), settings: s, chrome: null });
  beforeEach(() => {
    globalThis.fetch = (async (p: string) => new Response(readFileSync(join('resources', p), 'utf8'))) as typeof fetch;
  });
  test('providers, key, default model and agents reach the CLI once; a custom agent wins over the built-in one', async () => {
    writeFileSync(join(home, '.env'), 'GW_KEY=abc\n');
    put(join(home, 'agents/team.yaml'), 'agents:\n  root:\n    model: auto\n    instruction: mine\n');
    put(join(home, 'agents/my helper.yaml'), 'agents: {}\n');
    expect(await sync()).toEqual({ first: true, newlyKept: [] });
    const dir = join(user, '.config/cagent');
    const config = readFileSync(join(dir, 'config.yaml'), 'utf8');
    expect(config).toContain('base_url: "http://gw.test/v1"');
    expect(config).toContain(`  spec-kit:\n    path: ${JSON.stringify(join(home, 'cli/agents/spec-kit.yaml'))}`);
    expect(config).not.toMatch(/builder:|my helper|default:/);
    expect(readFileSync(join(dir, '.env'), 'utf8')).toBe('GW_KEY=abc\n');
    expect(statSync(join(dir, '.env')).mode & 0o777).toBe(0o600);
    expect(readFileSync(join(home, 'cli/agents/team.yaml'), 'utf8')).toContain('instruction: mine');
    expect(readFileSync(join(home, 'cli/agents/_desktop/openui-lang.md'), 'utf8')).toBe('');
    expect(await sync()).toEqual({ first: false, newlyKept: [] });
    expect(readFileSync(join(dir, 'config.yaml'), 'utf8')).toBe(config);
  });
  test('nothing is written while the app uses the CLI configuration, or when sharing is off', async () => {
    expect(await sync({ ...settings, cliConfig: true })).toBeNull();
    expect(await sync({ ...settings, cliShare: false } as typeof settings)).toBeNull();
    expect(existsSync(join(user, '.config'))).toBe(false);
  });
});
