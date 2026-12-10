// Spawning the helper through Neutralino (docs/ARCHITECTURE.md).
// Reference: packages/platform-neutralino/src/process.ts (old project, ProcessRouter).
import { events, filesystem, os } from '@neutralinojs/lib';
import { parsePidList } from '../runtime/staging.ts';
import { isWindows } from './paths.ts';
import { quotePath } from './shell.ts';

type ProcEvent = { id: number; action: 'stdOut' | 'stdErr' | 'exit'; data: string | number };

/**
 * Routes `spawnedProcess` events by id. Output and exit events can arrive before spawnProcess()
 * returns the id, so events for unknown ids are kept until the id is registered.
 */
class Router {
  private handlers = new Map<number, (e: ProcEvent) => void>();
  private early = new Map<number, ProcEvent[]>();
  private listening: Promise<unknown> | null = null;

  listen(): Promise<unknown> {
    this.listening ??= events.on('spawnedProcess', (ev: CustomEvent) => this.dispatch(ev.detail as ProcEvent));
    return this.listening;
  }

  private dispatch(e: ProcEvent): void {
    const h = this.handlers.get(e.id);
    if (h) return h(e);
    const list = this.early.get(e.id) ?? [];
    list.push(e);
    this.early.set(e.id, list);
  }

  register(id: number, h: (e: ProcEvent) => void): void {
    this.handlers.set(id, h);
    const early = this.early.get(id) ?? [];
    this.early.delete(id);
    for (const e of early) h(e);
  }

  unregister(id: number): void {
    this.handlers.delete(id);
  }
}

const router = new Router();

export interface HelperProcess {
  readonly id: number;
  readonly pid: number;
  /** Complete stdout lines (without line ending). Lines before the first subscriber are kept. */
  onLine(cb: (line: string) => void): () => void;
  stderrText(): string;
  writeLine(s: string): Promise<void>;
  closeStdin(): Promise<void>;
  kill(): Promise<void>;
  /** Exit code, or null when unknown. */
  readonly exited: Promise<number | null>;
}

/** Neutralino reports updates to a process that already exited as NE_OS_UNLTOUP; ignore those. */
function ignoreGone(e: unknown): void {
  const code = (e as { code?: string })?.code;
  if (code === 'NE_OS_UNLTOUP' || /Unable to update process id/.test(String((e as Error)?.message ?? e))) return;
  throw e;
}

const MAX_STDERR = 64 * 1024;

/**
 * Starts `<quoted path> <args>`. args must be constant words or values already passed through
 * quotePath(); the helper's own config travels on stdin.
 */
export async function spawnHelper(path: string, args: string[]): Promise<HelperProcess> {
  await router.listen();
  const command = [quotePath(path), ...args].join(' ');
  let partial = '';
  let stderr = '';
  const pending: string[] = [];
  const listeners = new Set<(line: string) => void>();
  let done = false;
  let resolveExit!: (code: number | null) => void;
  const exited = new Promise<number | null>((r) => (resolveExit = r));

  const emit = (line: string) => {
    if (listeners.size === 0) pending.push(line);
    else for (const l of listeners) l(line);
  };
  const onStdout = (chunk: string) => {
    partial += chunk;
    let i: number;
    while ((i = partial.indexOf('\n')) >= 0) {
      emit(partial.slice(0, i).replace(/\r$/, ''));
      partial = partial.slice(i + 1);
    }
  };

  const { id, pid } = await os.spawnProcess(command);
  router.register(id, (e) => {
    if (e.action === 'stdOut') onStdout(String(e.data));
    else if (e.action === 'stdErr') stderr = (stderr + String(e.data)).slice(-MAX_STDERR);
    else if (e.action === 'exit') {
      done = true;
      if (partial) emit(partial.replace(/\r$/, ''));
      partial = '';
      router.unregister(id);
      resolveExit(typeof e.data === 'number' && e.data >= 0 ? e.data : null);
    }
  });

  return {
    id,
    pid,
    exited,
    onLine(cb) {
      listeners.add(cb);
      for (const line of pending.splice(0)) cb(line);
      return () => listeners.delete(cb);
    },
    stderrText: () => stderr,
    async writeLine(s) {
      if (!done) await os.updateSpawnedProcess(id, 'stdIn', s + '\n').catch(ignoreGone);
    },
    async closeStdin() {
      if (!done) await os.updateSpawnedProcess(id, 'stdInEnd').catch(ignoreGone);
    },
    async kill() {
      if (!done) await os.updateSpawnedProcess(id, 'exit').catch(ignoreGone);
    },
  };
}

/**
 * Linux: the command lines of all processes (`ps -eo args`, a constant command), or null when they
 * cannot be read.
 */
export async function runningCommandLines(): Promise<string[] | null> {
  try {
    const r = await os.execCommand('ps -eo args');
    return r.exitCode === 0 ? r.stdOut.split('\n') : null;
  } catch {
    return null;
  }
}

/**
 * Ids of the running processes: /proc on Linux, `tasklist` on Windows (a fixed command, nothing
 * spliced in). Null when they cannot be listed.
 */
export async function runningPids(): Promise<Set<number> | null> {
  try {
    if (isWindows()) {
      const r = await os.execCommand('tasklist /FO CSV /NH');
      return r.exitCode === 0 ? parsePidList(r.stdOut) : null;
    }
    const entries = await filesystem.readDirectory('/proc');
    return new Set(entries.filter((e) => /^\d+$/.test(e.entry)).map((e) => Number(e.entry)));
  } catch {
    return null;
  }
}
