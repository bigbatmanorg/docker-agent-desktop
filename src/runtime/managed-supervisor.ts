// The managed (background) service of one folder (docs/COMPLETION.md P1): instead of a helper that
// lives and dies with this window (supervisor.ts), `docker-agent-desktop-bridge managed-launch` attaches to the
// service that owns the folder's session database or starts one detached. The service writes its
// address and token into managed-endpoint.json beside the database (0600); this window reads it.
//
// stop() only detaches (closing the window never stops runs); shutdown() stops the service on an
// explicit request (Settings, or a restart for new settings that the user confirmed).
import type { Endpoint } from './project-runtime.ts';
import type { ManagedApi, ServiceInfo } from '../client/managed.ts';
import { join } from '../platform/paths.ts';

export type ManagedState = 'stopped' | 'starting' | 'running' | 'stopping' | 'failed';

export interface ManagedDeps {
  /** Runs `docker-agent-desktop-bridge managed-launch` with the config line; resolves with its one output line. */
  launch(configLine: string): Promise<string>;
  readText(path: string): Promise<string>;
  exists(path: string): Promise<boolean>;
  api(endpoint: Endpoint): ManagedApi;
  log(message: string): Promise<void>;
  sleep?(ms: number): Promise<void>;
}

export interface ManagedSupervisorOptions {
  /** The config line `serve` would get (allowedOrigin and hostPid are replaced). */
  config: () => Promise<Record<string, unknown>>;
  /** projects/<key>: the session database and managed-endpoint.json are here. */
  projectDir: string;
  /** Start a service when none answers (false: attach only). */
  launch: boolean;
  deps: ManagedDeps;
  onChange?: (s: ManagedSupervisor) => void;
  /** Health check interval (tests shorten it). */
  watchMs?: number;
}

export const endpointFileOf = (projectDir: string) => join(projectDir, 'managed-endpoint.json');

/** Reads managed-endpoint.json; null when there is none or it is not of this version. */
export async function readEndpointFile(deps: Pick<ManagedDeps, 'readText' | 'exists'>, projectDir: string): Promise<(Endpoint & { pid: number }) | null> {
  const path = endpointFileOf(projectDir);
  if (!(await deps.exists(path))) return null;
  try {
    const e = JSON.parse(await deps.readText(path)) as { version?: number; url?: string; token?: string; pid?: number };
    if (e.version !== 1 || typeof e.url !== 'string' || !/^http:\/\/127\.0\.0\.1:\d+$/.test(e.url) || typeof e.token !== 'string' || !e.token) return null;
    return { baseUrl: e.url, token: e.token, pid: e.pid ?? 0 };
  } catch {
    return null;
  }
}

export class ManagedSupervisor {
  readonly managed = true as const;
  state: ManagedState = 'stopped';
  endpoint: Endpoint | null = null;
  error: string | null = null;
  pid: number | null = null;
  runtimePid: number | null = null;
  /** Whether this window started the service (false: it attached to a running one). */
  launched = false;
  info: ServiceInfo | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private misses = 0;

  constructor(private readonly opts: ManagedSupervisorOptions) {}

  private set(state: ManagedState, error: string | null = this.error): void {
    this.state = state;
    this.error = error;
    this.opts.onChange?.(this);
  }

  /** The config line for managed-launch: any loopback window may use the service; no host pid. */
  async configLine(): Promise<string> {
    return JSON.stringify({ ...(await this.opts.config()), allowedOrigin: 'loopback', hostPid: 0 });
  }

  /** The service named in the endpoint file, if it answers and owns this folder's database. */
  private async probe(): Promise<{ endpoint: Endpoint; info: ServiceInfo } | null> {
    const e = await readEndpointFile(this.opts.deps, this.opts.projectDir);
    if (!e) return null;
    const endpoint = { baseUrl: e.baseUrl, token: e.token };
    try {
      const info = await this.opts.deps.api(endpoint).serviceInfo();
      const db = join(this.opts.projectDir, 'sessions.db');
      if (db && info.sessionDb && info.sessionDb.replace(/\\/g, '/') !== db.replace(/\\/g, '/')) return null;
      return { endpoint, info };
    } catch {
      return null;
    }
  }

  /**
   * A running service started with other settings (CLI configuration, providers, default model,
   * agents of an older window): stopped and started again when no run is open, so docker-agent gets
   * what this window would give it. With open runs it stays as it is until they end (logged).
   */
  private async replaceIfStale(found: { endpoint: Endpoint; info: ServiceInfo }): Promise<{ endpoint: Endpoint; info: ServiceInfo } | null> {
    const api = this.opts.deps.api(found.endpoint);
    let check: { differs: string[]; activeRuns: number };
    try {
      check = await api.configDiffers(JSON.parse(await this.configLine()));
    } catch (e) {
      // A service of an older version has no such route: it counts as different.
      if ((e as { status?: unknown }).status === 404) check = { differs: ['service version'], activeRuns: found.info.activeRuns ?? 0 };
      else {
        await this.opts.deps.log(`service: could not compare its configuration: ${e instanceof Error ? e.message : String(e)}`);
        return found;
      }
    }
    if (!check.differs.length) return found;
    if (check.activeRuns > 0) {
      await this.opts.deps.log(`service: runs with older settings (${check.differs.join(', ')}); kept until its ${check.activeRuns} open run(s) end`);
      return found;
    }
    const answer = await api.shutdownService(false);
    if (answer.state !== 'stopping') {
      await this.opts.deps.log(`service: older settings (${check.differs.join(', ')}) kept: ${answer.message ?? 'it refused to stop'}`);
      return found;
    }
    const sleep = this.opts.deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
    const until = Date.now() + 20_000;
    while (Date.now() < until && (await this.opts.deps.exists(endpointFileOf(this.opts.projectDir)))) await sleep(150);
    await this.opts.deps.log(`service: restarting pid=${found.info.pid} for changed settings (${check.differs.join(', ')})`);
    return null;
  }

  async start(): Promise<void> {
    if (this.state === 'starting' || this.state === 'running') return;
    this.endpoint = null;
    this.launched = false;
    this.set('starting', null);
    try {
      let found = await this.probe();
      if (found && this.opts.launch) found = await this.replaceIfStale(found);
      if (!found) {
        if (!this.opts.launch) throw new Error('No background service runs for this folder.');
        const line = await this.opts.deps.launch(await this.configLine());
        let ev: { event?: string; message?: string; attached?: boolean; detached?: boolean; pid?: number };
        try {
          ev = JSON.parse(line);
        } catch {
          throw new Error(`The background service could not be started: ${line || 'no answer from the helper'}`);
        }
        if (ev.event !== 'ready') throw new Error((ev.message ?? 'The background service could not be started.').replace(/^managed-launch: /, ''));
        this.launched = !ev.attached;
        await this.opts.deps.log(`service: ${ev.attached ? 'attached to' : 'started'} pid=${ev.pid}${ev.detached === false ? ' (not detached: it ends with this app)' : ''}`);
        found = await this.probe();
        if (!found) throw new Error('The background service started but does not answer.');
      } else {
        await this.opts.deps.log(`service: attached to running pid=${found.info.pid}`);
      }
      this.endpoint = { ...found.endpoint, managed: true };
      this.info = found.info;
      this.pid = found.info.pid;
      this.runtimePid = found.info.runtimePid;
      this.misses = 0;
      this.set('running', null);
      this.watch();
    } catch (e) {
      this.set('failed', e instanceof Error ? e.message : String(e));
      throw e;
    }
  }

  /** Asks the service every few seconds; two missed answers mean it is gone. */
  private watch(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(async () => {
      this.timer = null;
      if (this.state !== 'running' || !this.endpoint) return;
      try {
        this.info = await this.opts.deps.api(this.endpoint).serviceInfo();
        this.misses = 0;
      } catch {
        this.misses++;
        if (this.misses >= 2) {
          await this.opts.deps.log('service: no longer answers');
          this.endpoint = null;
          this.set('failed', 'The background service stopped. Runs that were open are shown as interrupted after it restarts.');
          return;
        }
      }
      this.watch();
    }, this.opts.watchMs ?? 5000);
  }

  /** Detaches this window. The service and its runs go on. */
  async stop(): Promise<void> {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.endpoint = null;
    this.set('stopped', null);
  }

  /**
   * Stops the service (an explicit request). force: open runs are stopped too (docker-agent stops a
   * run whose stream closes; they become interrupted, never resubmitted). Without force the service
   * refuses while runs are open, and this throws.
   */
  async shutdown(force = true): Promise<void> {
    const endpoint = this.endpoint ?? (await this.probe())?.endpoint ?? null;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (!endpoint) {
      this.endpoint = null;
      this.set('stopped', null);
      return;
    }
    this.set('stopping');
    const api = this.opts.deps.api(endpoint);
    let answer: Awaited<ReturnType<ManagedApi['shutdownService']>>;
    try {
      answer = await api.shutdownService(force);
    } catch (e) {
      this.set('running');
      this.watch();
      throw e;
    }
    if (answer.state !== 'stopping') {
      this.set('running');
      this.watch();
      throw new Error(answer.message ?? 'The background service refused to stop.');
    }
    const sleep = this.opts.deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
    // The service removes its endpoint file once docker-agent has stopped.
    const until = Date.now() + 20_000;
    while (Date.now() < until && (await this.opts.deps.exists(endpointFileOf(this.opts.projectDir)))) await sleep(150);
    await this.opts.deps.log(`service: stopped pid=${this.pid}`);
    this.endpoint = null;
    this.set('stopped', null);
  }

  /** A start that failed after this window launched the service: stop it again when nothing runs. */
  async discard(): Promise<void> {
    if (this.launched && this.endpoint) await this.shutdown(false).catch(() => this.stop());
    else await this.stop();
  }

  async restart(): Promise<void> {
    await this.shutdown(true);
    await this.start();
  }
}
