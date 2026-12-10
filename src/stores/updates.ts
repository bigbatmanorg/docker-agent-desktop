// Updates in the window (docs/DISTRIBUTION-PLAN.md): the check at start, the result of the
// background service's daily check, the "update available" notice and the Update button. Every
// effect goes through UpdateDeps (main.tsx wires the real ones), so the flow is tested with fakes.
import { create } from 'zustand';
import {
  availableUpdate,
  installerPath,
  installerProgress,
  parseUpdateState,
  startupAction,
  UPDATE_STATE_FILE,
  type AvailableUpdate,
  type InstallerProgress,
  type UpdateState,
} from '../runtime/updates.ts';

export interface UpdateDeps {
  home: string;
  /** This app's version (NL_APPVERSION). */
  current: string;
  /** The folder of the app executable (NL_PATH). */
  appDir: string;
  windows: boolean;
  pid(): number;
  readText(path: string): Promise<string | null>;
  exists(path: string): Promise<boolean>;
  move(from: string, to: string): Promise<void>;
  remove(path: string): Promise<void>;
  join(...parts: string[]): string;
  /** `update-check`: one request to GitHub; the helper writes update-check.json. */
  check(): Promise<unknown>;
  /** `update-start`: starts the installer detached; returns its log file. */
  start(req: { home: string; script: string; version: string; waitPid: number }): Promise<{ log: string }>;
  settings(): { check: boolean; skip: string | null; managed: boolean };
  saveUpdates(patch: { check?: boolean; skip?: string | null }): Promise<void>;
  /** Asks when a turn runs in this window (closing stops it); false: the user said no. */
  confirmClose(): Promise<boolean>;
  /** Closes the window the normal way (stops this window's runtimes, keeps background services). */
  close(): Promise<void>;
  notify(level: 'info' | 'error', title: string, body: string): void;
  log(line: string): Promise<void>;
  sleep(ms: number): Promise<void>;
  now(): number;
}

interface UpdatesStore {
  deps: UpdateDeps | null;
  info: UpdateState | null;
  available: AvailableUpdate | null;
  checking: boolean;
  /** This install has its installer (install.sh/install.ps1 and install-info.json): Update works. */
  installable: boolean;
  dialogOpen: boolean;
  applying: InstallerProgress | null;
  setup(deps: UpdateDeps): Promise<void>;
  /** Reads update-check.json (written by this window's check or by a background service). */
  refresh(): Promise<void>;
  checkNow(): Promise<void>;
  setCheck(on: boolean): Promise<void>;
  openDialog(): void;
  closeDialog(): void;
  skip(): Promise<void>;
  apply(): Promise<void>;
}

const PREPARE_LIMIT_MS = 10 * 60 * 1000;
const POLL_MS = 500;
const HOUR_MS = 60 * 60 * 1000;

let timer: ReturnType<typeof setInterval> | null = null;

export const useUpdates = create<UpdatesStore>((set, get) => {
  const recompute = (info: UpdateState | null) => {
    const d = get().deps;
    if (!d) return;
    const { skip, check } = d.settings();
    set({ info, available: check ? availableUpdate(info, d.current, skip) : null });
  };

  return {
    deps: null,
    info: null,
    available: null,
    checking: false,
    installable: false,
    dialogOpen: false,
    applying: null,

    async setup(deps) {
      set({ deps });
      const installable = (await deps.exists(installerPath(deps.appDir, deps.windows))) && (await deps.exists(deps.join(deps.appDir, 'install-info.json')));
      set({ installable });
      await reportLastUpdate(deps);
      await get().refresh();
      const s = deps.settings();
      const action = startupAction({ check: s.check, managed: s.managed, state: get().info, now: deps.now() });
      await deps.log(`updates: ${action} at start (check ${s.check ? 'on' : 'off'}, background service ${s.managed ? 'on' : 'off'}, installer ${installable ? 'present' : 'absent'})`);
      if (action === 'check') await get().checkNow();
      // A long-open window learns about the background service's daily check.
      if (timer) clearInterval(timer);
      timer = setInterval(() => void get().refresh(), HOUR_MS);
    },

    async refresh() {
      const d = get().deps;
      if (!d) return;
      recompute(parseUpdateState(await d.readText(d.join(d.home, UPDATE_STATE_FILE))));
    },

    async checkNow() {
      const d = get().deps;
      if (!d || get().checking) return;
      set({ checking: true });
      try {
        const state = parseUpdateState(await d.check());
        recompute(state);
        await d.log(state?.lastError ? `updates: check failed: ${state.lastError}` : `updates: latest release ${state?.latest ?? 'unknown'}, this is ${d.current}`);
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        await d.log(`updates: check failed: ${msg}`);
        set({ info: { checkedAt: new Date(d.now()).toISOString(), latest: get().info?.latest ?? null, url: get().info?.url ?? null, notes: get().info?.notes ?? '', lastError: msg, by: 'window' } });
      } finally {
        set({ checking: false });
      }
    },

    async setCheck(on) {
      const d = get().deps;
      if (!d) return;
      await d.saveUpdates({ check: on });
      await d.log(`updates: check switched ${on ? 'on' : 'off'}`);
      recompute(get().info);
    },

    openDialog: () => set({ dialogOpen: true }),
    closeDialog: () => {
      if (get().applying?.phase === 'working' || get().applying?.phase === 'ready') return;
      set({ dialogOpen: false, applying: null });
    },

    async skip() {
      const d = get().deps;
      const v = get().available?.version;
      if (!d || !v) return;
      await d.saveUpdates({ skip: v });
      await d.log(`updates: skipping ${v}`);
      set({ dialogOpen: false });
      recompute(get().info);
    },

    async apply() {
      const d = get().deps;
      const target = get().available;
      // One attempt at a time; a failed one may be tried again ("Try again").
      const phase = get().applying?.phase;
      if (!d || !target || !get().installable || phase === 'working' || phase === 'ready') return;
      if (!(await d.confirmClose())) return;
      set({ applying: { phase: 'working', message: 'Starting the installer…' } });
      await d.log(`updates: updating ${d.current} -> ${target.version}`);
      let logPath: string;
      try {
        ({ log: logPath } = await d.start({ home: d.home, script: installerPath(d.appDir, d.windows), version: target.version, waitPid: d.pid() }));
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        await d.log(`updates: could not start the installer: ${msg}`);
        set({ applying: { phase: 'failed', message: msg } });
        return;
      }
      const deadline = d.now() + PREPARE_LIMIT_MS;
      for (;;) {
        const p = installerProgress((await d.readText(logPath)) ?? '');
        if (p.phase === 'ready' || p.phase === 'done') {
          set({ applying: { phase: 'ready', message: 'Docker Agent restarts with the new version…' } });
          await d.log(`updates: installer ready (${p.message}); closing for the update`);
          try {
            await d.close();
          } catch (e) {
            // The installer waits for this window; say so instead of leaving a disabled dialog.
            const msg = `Could not close the window (${e instanceof Error ? e.message : String(e)}). Close Docker Agent yourself to finish the update.`;
            await d.log(`updates: ${msg}`);
            set({ applying: { phase: 'failed', message: msg } });
          }
          return;
        }
        if (p.phase === 'failed') {
          await d.log(`updates: installer failed: ${p.message}`);
          set({ applying: p });
          // Shown here already: keep it from being reported again at the next start.
          await retireLog(d, logPath);
          return;
        }
        if (d.now() > deadline) {
          const msg = `The installer did not get ready within 10 minutes. Its log: ${logPath}`;
          await d.log(`updates: ${msg}`);
          set({ applying: { phase: 'failed', message: msg } });
          return;
        }
        set({ applying: p });
        await d.sleep(POLL_MS);
      }
    },
  };
});

/**
 * An update that failed after the window had closed (for example the swap) can only be reported at
 * the next start: its log is read once, then kept as update.log.old.
 */
async function reportLastUpdate(d: UpdateDeps): Promise<void> {
  const path = d.join(d.home, 'updates', 'update.log');
  const text = await d.readText(path);
  if (text === null) return;
  const p = installerProgress(text);
  if (p.phase === 'failed') {
    d.notify('error', 'The last update failed', `${p.message}\nThis is ${d.current}. Log: ${path}.old`);
    await d.log(`updates: the last update failed: ${p.message}`);
  } else if (p.phase === 'done') {
    await d.log(`updates: the last update finished: ${p.message}`);
  }
  await retireLog(d, path);
}

/** Keeps a read installer log as update.log.old, so it is reported once. */
async function retireLog(d: UpdateDeps, path: string): Promise<void> {
  await d.remove(`${path}.old`).catch(() => {});
  await d.move(path, `${path}.old`).catch(() => d.remove(path).catch(() => {}));
}
