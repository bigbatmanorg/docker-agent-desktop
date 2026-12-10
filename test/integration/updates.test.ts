// Updates end to end (docs/DISTRIBUTION-PLAN.md, M5 and M6) with the real helper, the real
// docker-agent (for the background service) and the real Linux installer against a fake GitHub on
// loopback. Asserted: the requests the fake GitHub received, update-check.json, the installed files.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { availableUpdate, installerProgress, parseUpdateState } from '../../src/runtime/updates.ts';
import { haveRuntime, waitFor } from './harness.ts';
import { startMockModelServer, type MockModelServer } from './mock-model-server.ts';

const bridge = () => resolve(process.env.DOCKER_AGENT_DESKTOP_BRIDGE!);
const SLEEP = '/usr/bin/sleep';

// Fake GitHub: /api/latest and /download/v<version>/<file>.
let server: Server;
let origin = '';
const requests: string[] = [];
const releases: Record<string, string> = {};
let latestTag = 'v1.1.0';

function helper(command: string, request: object, env: Record<string, string> = {}): Promise<{ code: number | null; lines: Record<string, unknown>[] }> {
  return new Promise((ok) => {
    const p = spawn(bridge(), [command], { stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, DOCKER_AGENT_DESKTOP_RELEASE_API: `${origin}/api/latest`, ...env } });
    let out = '';
    p.stdout!.on('data', (d) => (out += String(d)));
    p.on('exit', (code) => ok({ code, lines: out.trim().split('\n').filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>) }));
    p.stdin!.end(JSON.stringify(request) + '\n');
  });
}

const installerSource = readFileSync(resolve('installers/install.sh'), 'utf8');
const bake = (v: string) => installerSource.replace(/^VERSION='@VERSION@'$/m, `VERSION='${v}'`);

async function makeRelease(root: string, v: string): Promise<string> {
  const rel = join(root, `rel-${v}`);
  const content = join(root, `content-${v}`);
  mkdirSync(rel, { recursive: true });
  mkdirSync(content, { recursive: true });
  copyFileSync(SLEEP, join(content, 'docker-agent-desktop-app'));
  writeFileSync(join(content, 'resources.neu'), `resources ${v}`);
  writeFileSync(join(content, 'install.sh'), bake(v), { mode: 0o755 });
  const archive = `docker-agent-desktop-${v}-linux-x64.tar.gz`;
  await new Promise<void>((ok, fail) => {
    const t = spawn('tar', ['-czf', join(rel, archive), '-C', content, '.']);
    t.on('exit', (c) => (c === 0 ? ok() : fail(new Error(`tar exit ${c}`))));
  });
  const sum = createHash('sha256').update(readFileSync(join(rel, archive))).digest('hex');
  writeFileSync(join(rel, 'SHA256SUMS'), `${sum}  ${archive}\n`);
  return rel;
}

beforeAll(async () => {
  server = createServer((req, res) => {
    requests.push(req.url ?? '');
    const m = /^\/download\/v([^/]+)\/([^/]+)$/.exec(req.url ?? '');
    if (req.url === '/api/latest') {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ tag_name: latestTag, html_url: `https://github.com/bigbatmanorg/docker-agent-desktop/releases/tag/${latestTag}`, body: '## Fixed\n- things', draft: false, prerelease: false }));
    } else if (m && releases[m[1]!] && existsSync(join(releases[m[1]!]!, m[2]!))) {
      res.end(readFileSync(join(releases[m[1]!]!, m[2]!)));
    } else {
      res.statusCode = 404;
      res.end('{"message":"Not Found"}');
    }
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

describe.skipIf(!process.env.DOCKER_AGENT_DESKTOP_BRIDGE)('update-check and update-start with the real helper', () => {
  let root: string;
  beforeAll(() => {
    mkdirSync(resolve('.work'), { recursive: true });
    root = mkdtempSync(join(resolve('.work'), 'it-updates-'));
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  it('update-check: one request, update-check.json written, a newer release offered', async () => {
    const home = join(root, 'home-check');
    requests.length = 0;
    const r = await helper('update-check', { home });
    expect(r.code).toBe(0);
    expect(requests).toEqual(['/api/latest']);
    const saved = parseUpdateState(readFileSync(join(home, 'update-check.json'), 'utf8'));
    expect(saved).toMatchObject({ latest: '1.1.0', by: 'window', lastError: null });
    expect(availableUpdate(saved, '1.0.0', null)?.version).toBe('1.1.0');
    expect(r.lines.at(-1)).toMatchObject({ event: 'done', state: { latest: '1.1.0' } });
    // What the window parses is the printed state, not the file (a schema 0 reply was once ignored).
    expect(parseUpdateState(r.lines.at(-1)!.state)?.latest).toBe('1.1.0');
  });

  it('update-check refuses a release address outside GitHub and loopback', async () => {
    const r = await helper('update-check', { home: join(root, 'home-refuse') }, { DOCKER_AGENT_DESKTOP_RELEASE_API: 'https://example.test/latest' });
    expect(r.code).toBe(0);
    const saved = parseUpdateState(readFileSync(join(root, 'home-refuse', 'update-check.json'), 'utf8'));
    expect(saved?.lastError).toContain('refusing release API address');
  });

  it('update-start: the real installer waits for the app, then swaps in the new version (the relaunch is checked in the GUI checks)', async () => {
    releases['1.0.0'] = await makeRelease(root, '1.0.0');
    releases['1.1.0'] = await makeRelease(root, '1.1.0');
    const userHome = join(root, 'user');
    mkdirSync(userHome, { recursive: true });
    const env = { HOME: userHome, PATH: '/usr/bin:/bin', DOCKER_AGENT_DESKTOP_RELEASE_BASE: `${origin}/download`, DOCKER_AGENT_DESKTOP_RELEASE_API: `${origin}/api/latest` };
    // Install 1.0.0 with the bootstrap script, like the one-line install.
    writeFileSync(join(root, 'boot.sh'), bake('1.0.0'));
    await new Promise<void>((ok, fail) => spawn('sh', [join(root, 'boot.sh')], { env, stdio: 'ignore' }).on('exit', (c) => (c === 0 ? ok() : fail(new Error(`install exit ${c}`)))));
    const app = join(userHome, '.local', 'opt', 'docker-agent-desktop');
    expect(JSON.parse(readFileSync(join(app, 'install-info.json'), 'utf8')).version).toBe('1.0.0');

    // The "running app": the installed executable.
    const running = spawn(join(app, 'docker-agent-desktop-app'), ['60'], { stdio: 'ignore' });
    const dataHome = join(userHome, '.docker-agent-desktop');
    const r = await helper('update-start', { home: dataHome, script: join(app, 'install.sh'), version: '1.1.0', waitPid: running.pid }, env);
    expect(r.code).toBe(0);
    const log = String(r.lines.at(-1)!.log);
    await waitFor(() => installerProgress(existsSync(log) ? readFileSync(log, 'utf8') : '').phase === 'ready', 30_000, 'installer READY');
    expect(JSON.parse(readFileSync(join(app, 'install-info.json'), 'utf8')).version).toBe('1.0.0'); // not swapped while the app runs
    running.kill('SIGTERM');
    await waitFor(() => installerProgress(readFileSync(log, 'utf8')).phase === 'done', 30_000, 'installer DONE');
    expect(JSON.parse(readFileSync(join(app, 'install-info.json'), 'utf8')).version).toBe('1.1.0');
    expect(readFileSync(join(app, 'resources.neu'), 'utf8')).toBe('resources 1.1.0');
    expect(readFileSync(log, 'utf8')).toContain('update to 1.1.0 started');
  }, 90_000);
});

describe.skipIf(!haveRuntime)('the background service checks for updates', () => {
  let model: MockModelServer;
  let root: string;
  let pid = 0;

  beforeAll(async () => {
    model = await startMockModelServer();
    mkdirSync(resolve('.work'), { recursive: true });
    root = mkdtempSync(join(resolve('.work'), 'it-updates-svc-'));
  });
  afterAll(async () => {
    if (pid) try { process.kill(pid, 'SIGTERM'); } catch { /* gone */ }
    await model?.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  });

  // Several services checking at most once a day together: bridge/update_test.go (lock and due time).
  it('a service started with updateHome checks once and writes the result for the window', async () => {
    const home = join(root, 'home');
    const project = join(root, 'proj');
    const projectDir = join(home, 'projects', 'proj');
    const agentsDir = join(projectDir, 'agents-managed');
    const configDir = join(home, 'engine', 'config');
    for (const d of [project, agentsDir, configDir, join(home, 'engine', 'data'), join(home, 'engine', 'cache')]) mkdirSync(d, { recursive: true });
    cpSync(resolve('test/integration/fixtures/agents'), agentsDir, { recursive: true });
    writeFileSync(join(configDir, 'config.yaml'), `version: v1\nproviders:\n  endpoint:\n    api_type: openai_chatcompletions\n    base_url: ${JSON.stringify(model.url)}\n`);
    const config = {
      runtime: resolve(process.env.DOCKER_AGENT_DESKTOP_RUNTIME!), agentsDir, workingDir: project, sessionDb: join(projectDir, 'sessions.db'), configDir,
      dataDir: join(home, 'engine', 'data'), cacheDir: join(home, 'engine', 'cache'), envFile: '',
      env: { DOCKER_AGENT_DEFAULT_MODEL: 'endpoint/mock-model' }, allowedOrigin: 'loopback', logFile: join(projectDir, 'runtime.log'), hostPid: 0,
      updateHome: home,
    };
    requests.length = 0;
    latestTag = 'v1.2.0';
    const ev = (await helper('managed-launch', config)).lines[0]!;
    expect(ev).toMatchObject({ event: 'ready', detached: true });
    pid = ev.pid as number;
    await waitFor(() => existsSync(join(home, 'update-check.json')), 20_000, 'update-check.json');
    const saved = parseUpdateState(readFileSync(join(home, 'update-check.json'), 'utf8'));
    expect(saved).toMatchObject({ latest: '1.2.0', by: 'service', lastError: null });
    expect(requests.filter((u) => u === '/api/latest')).toHaveLength(1);
    expect(readFileSync(join(projectDir, 'runtime.log'), 'utf8')).toContain('update check: latest release 1.2.0');
  }, 90_000);
});
