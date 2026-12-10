// Integration harness: the mock model, a temporary DOCKER_AGENT_DESKTOP_HOME under .work/, a project folder, and
// `docker-agent-desktop-bridge serve` with the real docker-agent. Tests talk to it through src/client only.
// Skipped unless DOCKER_AGENT_DESKTOP_BRIDGE and DOCKER_AGENT_DESKTOP_RUNTIME are set.
import { spawn, type ChildProcess } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DockerAgentApi } from '../../src/client/api.ts';
import { fetchTransport, type Endpoint } from '../../src/client/transport.ts';
import { startMockModelServer, type MockModelServer } from './mock-model-server.ts';

// The platform helpers (src/platform/paths.ts) read Neutralino's NL_OS, which plain Node does not
// set; the app always has it. Without it, Windows paths were handled with Linux rules (0.7.0 CI).
Object.assign(globalThis, { NL_OS: process.platform === 'win32' ? 'Windows' : 'Linux' });

export const haveRuntime = !!(process.env.DOCKER_AGENT_DESKTOP_BRIDGE && process.env.DOCKER_AGENT_DESKTOP_RUNTIME);

export interface Harness {
  api: DockerAgentApi;
  endpoint: Endpoint;
  model: MockModelServer;
  home: string;
  project: string;
  helper: ChildProcess;
  close(): Promise<void>;
}

export async function startHarness(opts: {
  name?: string; sessionDb?: string; model?: MockModelServer; agentsFrom?: string;
  /** config.yaml text instead of the one `endpoint` provider for the mock. */
  configYaml?: string;
  /** Lines of DOCKER_AGENT_DESKTOP_HOME/.env (passed with --env-from-file). */
  envText?: string;
  /** DOCKER_AGENT_DEFAULT_MODEL (default endpoint/mock-model). */
  defaultModel?: string;
  /** More environment for docker-agent. */
  env?: Record<string, string>;
  /** Runs before the helper starts, with the folders; returns more environment for docker-agent. */
  prepare?: (p: { root: string; home: string; project: string; agentsDir: string }) => Record<string, string>;
} = {}): Promise<Harness> {
  const model = opts.model ?? (await startMockModelServer());
  mkdirSync(resolve('.work'), { recursive: true });
  const root = mkdtempSync(join(resolve('.work'), `it-${opts.name ?? 'h'}-`));
  const home = join(root, 'home');
  const project = join(root, 'proj');
  const agentsDir = join(home, 'projects', 'proj', 'agents');
  const configDir = join(home, 'engine', 'config');
  for (const d of [project, agentsDir, configDir, join(home, 'engine', 'data'), join(home, 'engine', 'cache')]) mkdirSync(d, { recursive: true });
  cpSync(resolve(opts.agentsFrom ?? 'test/integration/fixtures/agents'), agentsDir, { recursive: true });
  writeFileSync(join(configDir, 'config.yaml'), opts.configYaml ??
    `version: v1\nproviders:\n  endpoint:\n    api_type: openai_chatcompletions\n    base_url: ${JSON.stringify(model.url)}\n`);
  if (opts.envText !== undefined) writeFileSync(join(home, '.env'), opts.envText);
  const prepared = opts.prepare?.({ root, home, project, agentsDir }) ?? {};

  const helper = spawn(resolve(process.env.DOCKER_AGENT_DESKTOP_BRIDGE!), ['serve'], { stdio: ['pipe', 'pipe', 'pipe'] });
  const config = {
    runtime: resolve(process.env.DOCKER_AGENT_DESKTOP_RUNTIME!),
    agentsDir,
    workingDir: project,
    sessionDb: opts.sessionDb ?? join(home, 'projects', 'proj', 'sessions.db'),
    configDir,
    dataDir: join(home, 'engine', 'data'),
    cacheDir: join(home, 'engine', 'cache'),
    envFile: opts.envText !== undefined ? join(home, '.env') : '',
    env: { DOCKER_AGENT_DEFAULT_MODEL: opts.defaultModel ?? 'endpoint/mock-model', ...(opts.env ?? {}), ...prepared },
    allowedOrigin: 'http://127.0.0.1:1',
    logFile: join(home, 'projects', 'proj', 'runtime.log'),
    hostPid: process.pid,
  };
  helper.stdin!.write(JSON.stringify(config) + '\n');
  let stderr = '';
  helper.stderr!.on('data', (d) => (stderr += String(d)));
  const endpoint = await new Promise<Endpoint>((ok, fail) => {
    let buf = '';
    const timer = setTimeout(() => fail(new Error(`helper not ready in 45 s: ${stderr}`)), 45_000);
    helper.stdout!.on('data', (d) => {
      buf += String(d);
      let i: number;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 1);
        const ev = JSON.parse(line) as { event: string; port?: number; token?: string; message?: string };
        if (ev.event === 'ready') {
          clearTimeout(timer);
          ok({ baseUrl: `http://127.0.0.1:${ev.port}`, token: ev.token! });
        } else if (ev.event === 'error') {
          clearTimeout(timer);
          fail(new Error(ev.message));
        }
      }
    });
    helper.on('exit', (c) => fail(new Error(`helper exited ${c}: ${stderr}`)));
  });
  const api = new DockerAgentApi(fetchTransport(endpoint));
  return {
    api,
    endpoint,
    model,
    home,
    project,
    helper,
    async close() {
      helper.stdin!.end();
      await new Promise<void>((r) => {
        if (helper.exitCode !== null) return r();
        const t = setTimeout(() => { helper.kill('SIGKILL'); r(); }, 10_000);
        helper.on('exit', () => { clearTimeout(t); r(); });
      });
      if (!opts.model) await model.close();
      rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    },
  };
}

/** Polls until cond() is true (or throws after ms). */
export async function waitFor(cond: () => boolean, ms = 10_000, what = 'condition'): Promise<void> {
  const until = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > until) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 25));
  }
}
