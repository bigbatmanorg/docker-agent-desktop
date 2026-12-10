// Starts and stops docker-agent-desktop-bridge, which starts and stops docker-agent (architecture sections 3 and 6).
import { log } from '../log.ts';
import { hostPid } from '../platform/env.ts';
import { mkdirp } from '../platform/fs.ts';
import { join } from '../platform/paths.ts';
import { spawnHelper, type HelperProcess } from '../platform/proc.ts';

export type SupervisorState = 'stopped' | 'starting' | 'running' | 'stopping' | 'failed';
export interface Endpoint { baseUrl: string; token: string }

export interface SupervisorOptions {
  bridge: string;
  runtime: string;
  home: string;
  /** projects/<key> folder of the open folder */
  projectDir: string;
  /** canonical folder string */
  folder: string;
  /** The staged agents folder of this window (projects/<key>/agents-<host pid>). */
  agentsDir: string;
  env: Record<string, string>;
  /** DOCKER_AGENT_DESKTOP_HOME/.env when it exists, else '' */
  envFile: string;
  /** The engine configuration folder; default DOCKER_AGENT_DESKTOP_HOME/engine/config. The Docker Agent CLI folder when shared. */
  configDir?: string;
  onChange?: (s: Supervisor) => void;
  /** How long stop() waits for the helper before killing it (tests shorten it). */
  stopLimitMs?: number;
}

const STOP_LIMIT_MS = 8000;
/** After a kill: how long stop() waits for the exit event (review B7). */
const KILL_WAIT_MS = 3000;
const READY_LIMIT_MS = 45_000; // helper waits 30 s for docker-agent; leave room for its own start

export class Supervisor {
  state: SupervisorState = 'stopped';
  endpoint: Endpoint | null = null;
  error: string | null = null;
  pid: number | null = null;
  runtimePid: number | null = null;
  /** docker-agent's exit code from the helper's runtime-exit event. */
  runtimeExitCode: number | null = null;
  private proc: HelperProcess | null = null;

  constructor(private readonly opts: SupervisorOptions) {}

  private set(state: SupervisorState, error: string | null = this.error): void {
    this.state = state;
    this.error = error;
    this.opts.onChange?.(this);
  }

  /** The JSON config line for `docker-agent-desktop-bridge serve` (docs/ARCHITECTURE.md). */
  async helperConfig(): Promise<Record<string, unknown>> {
    const { home, projectDir } = this.opts;
    return {
      runtime: this.opts.runtime,
      agentsDir: this.opts.agentsDir,
      workingDir: this.opts.folder,
      sessionDb: join(projectDir, 'sessions.db'),
      configDir: this.opts.configDir ?? join(home, 'engine', 'config'),
      dataDir: join(home, 'engine', 'data'),
      cacheDir: join(home, 'engine', 'cache'),
      envFile: this.opts.envFile,
      env: this.opts.env,
      allowedOrigin: window.location.origin,
      logFile: join(projectDir, 'runtime.log'),
      hostPid: hostPid(),
    };
  }

  async start(): Promise<void> {
    if (this.state === 'starting' || this.state === 'running') return;
    this.endpoint = null;
    this.set('starting', null);
    const { home } = this.opts;
    for (const d of ['data', 'cache']) await mkdirp(join(home, 'engine', d));
    const config = await this.helperConfig();
    let proc: HelperProcess;
    try {
      proc = await spawnHelper(this.opts.bridge, ['serve']);
    } catch (e) {
      this.set('failed', `The helper could not be started: ${e instanceof Error ? e.message : String(e)}`);
      throw new Error(this.error!);
    }
    this.proc = proc;
    this.pid = proc.pid;

    const ready = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('The helper did not report ready within 45 s.')), READY_LIMIT_MS);
      proc.onLine((line) => {
        let ev: { event?: string; port?: number; token?: string; pid?: number; runtimePid?: number; message?: string; code?: number };
        try {
          ev = JSON.parse(line);
        } catch {
          return;
        }
        if (ev.event === 'ready') {
          clearTimeout(timer);
          this.endpoint = { baseUrl: `http://127.0.0.1:${ev.port}`, token: ev.token! };
          this.pid = ev.pid ?? proc.pid;
          this.runtimePid = ev.runtimePid ?? null;
          void log(`bridge: ready port=${ev.port} pid=${this.pid} runtimePid=${this.runtimePid}`);
          resolve();
        } else if (ev.event === 'error') {
          clearTimeout(timer);
          reject(new Error((ev.message ?? 'helper error').replace(/^serve: /, '')));
        } else if (ev.event === 'runtime-exit') {
          this.runtimeExitCode = ev.code ?? null;
          void log(`runtime: exited code=${ev.code}`);
        }
      });
      void proc.exited.then((code) => {
        clearTimeout(timer);
        const stderr = proc.stderrText().trim();
        reject(new Error(`The helper could not be started (it exited with code ${code}).${stderr ? `\n${stderr}` : ''}`));
      });
    });
    void proc.exited.then((code) => this.onExit(proc, code));

    await proc.writeLine(JSON.stringify(config));
    try {
      await ready;
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      await log(`bridge: failed ${msg}`);
      await this.kill(proc);
      this.set('failed', msg);
      throw e;
    }
    this.set('running', null);
  }

  private onExit(proc: HelperProcess, code: number | null): void {
    if (proc !== this.proc) return;
    this.proc = null;
    this.endpoint = null;
    if (this.state === 'stopping' || this.state === 'stopped') return;
    if (this.state === 'running') {
      void log(`bridge: exited unexpectedly code=${code}`);
      this.set('failed', this.runtimeExitCode !== null
        ? `docker-agent exited unexpectedly${this.runtimeExitCode >= 0 ? ` (code ${this.runtimeExitCode})` : ' (it was killed)'}.`
        : `The helper exited unexpectedly (code ${code}).`);
    }
  }

  private async kill(proc: HelperProcess): Promise<void> {
    await proc.closeStdin().catch(() => {});
    const t = setTimeout(() => void proc.kill().catch(() => {}), 2000);
    await proc.exited;
    clearTimeout(t);
  }

  /** Closes the helper's stdin, waits up to 8 s for it to exit, then kills it. */
  async stop(): Promise<void> {
    const proc = this.proc;
    if (!proc) {
      this.set('stopped');
      return;
    }
    this.set('stopping');
    await proc.closeStdin().catch(() => {});
    const limit = this.opts.stopLimitMs ?? STOP_LIMIT_MS;
    const wait = (ms: number) => new Promise<'timeout'>((r) => setTimeout(() => r('timeout'), ms));
    if ((await Promise.race([proc.exited, wait(limit)])) === 'timeout') {
      await log(`bridge: did not stop within ${limit / 1000} s, killing it`);
      await proc.kill().catch(() => {});
      // A new helper must not start while the old docker-agent still holds sessions.db (review B7).
      if ((await Promise.race([proc.exited, wait(KILL_WAIT_MS)])) === 'timeout') await log('bridge: no exit event within 3 s after the kill');
    }
    this.proc = null;
    this.endpoint = null;
    this.set('stopped', null);
  }

  async restart(): Promise<void> {
    await this.stop();
    await this.start();
  }
}
