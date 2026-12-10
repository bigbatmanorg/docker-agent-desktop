// Roadmap 0.4 milestone 5: two folders in one process. Two ProjectRuntimes start their own helper
// and docker-agent; a turn in folder A and a turn in folder B run at the same time, and each
// reaches its own mock model with its own folder's AGENTS.md.
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { DockerAgentApi } from '../../src/client/api.ts';
import { fetchTransport } from '../../src/client/transport.ts';
import { TurnController } from '../../src/client/turn.ts';
import { ProjectRuntime, type Endpoint, type RuntimeState, type SupervisorLike } from '../../src/runtime/project-runtime.ts';
import { haveRuntime } from './harness.ts';
import { startMockModelServer, type MockModelServer } from './mock-model-server.ts';

const AGENT = `agents:
  root:
    model: auto
    description: Folder test agent
    instruction: You are a test agent.
    add_prompt_files: [AGENTS.md]
`;

/** A Node stand-in for src/runtime/supervisor.ts: `docker-agent-desktop-bridge serve` with the JSON config on stdin. */
class NodeSupervisor implements SupervisorLike {
  endpoint: Endpoint | null = null;
  private proc: ChildProcess | null = null;
  constructor(private readonly config: Record<string, unknown>, private readonly onState: (s: RuntimeState, e: string | null) => void) {}
  async start(): Promise<void> {
    const p = spawn(resolve(process.env.DOCKER_AGENT_DESKTOP_BRIDGE!), ['serve'], { stdio: ['pipe', 'pipe', 'pipe'] });
    this.proc = p;
    p.stdin!.write(JSON.stringify(this.config) + '\n');
    let stderr = '';
    p.stderr!.on('data', (d) => (stderr += String(d)));
    this.endpoint = await new Promise<Endpoint>((ok, fail) => {
      let buf = '';
      const timer = setTimeout(() => fail(new Error(`helper not ready: ${stderr}`)), 45_000);
      p.stdout!.on('data', (d) => {
        buf += String(d);
        let i: number;
        while ((i = buf.indexOf('\n')) >= 0) {
          const ev = JSON.parse(buf.slice(0, i)) as { event: string; port?: number; token?: string; message?: string };
          buf = buf.slice(i + 1);
          if (ev.event === 'ready') {
            clearTimeout(timer);
            ok({ baseUrl: `http://127.0.0.1:${ev.port}`, token: ev.token! });
          } else if (ev.event === 'error') {
            clearTimeout(timer);
            fail(new Error(ev.message));
          }
        }
      });
      p.on('exit', (c) => {
        fail(new Error(`helper exited ${c}: ${stderr}`));
        this.onState('failed', `helper exited ${c}`);
      });
    });
  }
  async stop(): Promise<void> {
    const p = this.proc;
    if (!p) return;
    this.proc = null;
    p.stdin!.end();
    await new Promise<void>((r) => {
      if (p.exitCode !== null) return r();
      const t = setTimeout(() => {
        p.kill('SIGKILL');
        r();
      }, 10_000);
      p.on('exit', () => {
        clearTimeout(t);
        r();
      });
    });
  }
}

interface Folder { name: string; dir: string; model: MockModelServer; rt: ProjectRuntime }

async function folder(root: string, name: string): Promise<Folder> {
  const model = await startMockModelServer();
  const dir = join(root, name);
  const home = join(root, `home-${name}`);
  const projectDir = join(home, 'projects', name);
  const agentsDir = join(projectDir, `agents-${process.pid}`);
  const configDir = join(home, 'engine', 'config');
  for (const d of [dir, agentsDir, configDir, join(home, 'engine', 'data'), join(home, 'engine', 'cache')]) mkdirSync(d, { recursive: true });
  writeFileSync(join(dir, 'AGENTS.md'), `# Rules of folder ${name}\nThe marker of this folder is MARKER-${name}.\n`);
  writeFileSync(join(agentsDir, 'folder.yaml'), AGENT);
  writeFileSync(join(configDir, 'config.yaml'), `version: v1\nproviders:\n  endpoint:\n    api_type: openai_chatcompletions\n    base_url: ${JSON.stringify(model.url)}\n`);
  const rt = new ProjectRuntime(dir, projectDir, {
    stage: async () => ({ staged: [{ name: 'folder', source: 'project', path: join(agentsDir, 'folder.yaml') }], agentsDir }),
    engine: async () => ({ env: { DOCKER_AGENT_DEFAULT_MODEL: 'endpoint/mock-model' }, envFile: '' }),
    supervisor: (o) => new NodeSupervisor({
      runtime: resolve(process.env.DOCKER_AGENT_DESKTOP_RUNTIME!), agentsDir: o.agentsDir, workingDir: o.folder, sessionDb: join(o.projectDir, 'sessions.db'),
      configDir, dataDir: join(home, 'engine', 'data'), cacheDir: join(home, 'engine', 'cache'), envFile: '', env: o.env,
      allowedOrigin: 'http://127.0.0.1:1', logFile: join(o.projectDir, 'runtime.log'), hostPid: process.pid,
    }, o.onState),
    api: (ep) => new DockerAgentApi(fetchTransport(ep)),
    log: async () => {},
    changed: () => {},
    turnRunning: () => false,
    ask: async () => false,
  });
  return { name, dir, model, rt };
}

describe.skipIf(!haveRuntime)('two folders in one process', () => {
  const root = (() => {
    mkdirSync(resolve('.work'), { recursive: true });
    return mkdtempSync(join(resolve('.work'), 'it-folders-'));
  })();
  const folders: Folder[] = [];
  afterAll(async () => {
    await Promise.all(folders.map((f) => f.rt.stop()));
    await Promise.all(folders.map((f) => f.model.close()));
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }, 30_000);

  it('turns in folder A and folder B run at the same time, each with its own AGENTS.md', async () => {
    folders.push(await folder(root, 'A'), await folder(root, 'B'));
    const [a, b] = folders as [Folder, Folder];
    expect(await Promise.all([a.rt.start(), b.rt.start()])).toEqual([null, null]);
    expect(a.rt.endpoint!.baseUrl).not.toBe(b.rt.endpoint!.baseUrl);
    expect(a.rt.agents.map((x) => x.name)).toEqual(['folder']);

    const turns = await Promise.all(
      [a, b].map(async (f) => {
        const s = await f.rt.api!.createSession({ working_dir: f.dir });
        const t = new TurnController(f.rt.api!, s.id!);
        await t.start({ agentId: 'folder', messages: [{ role: 'user', content: `[[slow3]] in ${f.name}` }] });
        return t;
      }),
    );
    // Both stream at the same time.
    expect(turns.every((t) => t.active)).toBe(true);
    await Promise.all(turns.map((t) => t.finished));
    expect(turns.map((t) => t.state.status)).toEqual(['finished', 'finished']);

    const seen = (m: MockModelServer) => m.requests.map((r) => JSON.stringify(r.body)).join('\n');
    expect(seen(a.model)).toContain('MARKER-A');
    expect(seen(a.model)).not.toContain('MARKER-B');
    expect(seen(b.model)).toContain('MARKER-B');
    expect(seen(b.model)).not.toContain('MARKER-A');
    expect(seen(a.model)).toContain('[[slow3]] in A');
    expect(seen(b.model)).not.toContain('[[slow3]] in A');

    // Stopping folder A leaves folder B running.
    await a.rt.stop();
    expect(a.rt.state).toBe('stopped');
    expect((await b.rt.api!.listSessions()).length).toBe(1);
  }, 90_000);
});
