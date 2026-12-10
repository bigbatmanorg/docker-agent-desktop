// Path helpers for both systems (docs/ARCHITECTURE.md). On Windows the pure string functions
// accept `/` and `\`; on Linux only `/` separates (a `\` is part of a name, review B9). Output
// uses the native separator of the running system (`\` on Windows, where Neutralino
// itself returns `/`).
import { os } from '@neutralinojs/lib';

export function isWindows(): boolean {
  return (globalThis as { NL_OS?: string }).NL_OS === 'Windows';
}

const sep = () => (isWindows() ? '\\' : '/');
const SPLIT_WIN = /[\\/]+/;
const SPLIT_LINUX = /\/+/;
const split = (p: string) => p.split(isWindows() ? SPLIT_WIN : SPLIT_LINUX);

/** Splits an absolute path into its root (`/`, `C:\`, `\\server\`) and the rest. */
function splitRoot(p: string): { root: string; rest: string } {
  if (!isWindows()) return p.startsWith('/') ? { root: '/', rest: p.replace(/^\/+/, '') } : { root: '', rest: p };
  const drive = /^([a-zA-Z]):(?:[\\/]|$)/.exec(p);
  if (drive) return { root: `${drive[1]!.toUpperCase()}:${sep()}`, rest: p.slice(drive[0].length) };
  if (/^[\\/]{2}[^\\/]/.test(p)) return { root: '\\\\', rest: p.slice(2) };
  if (/^[\\/]/.test(p)) return { root: sep(), rest: p.replace(/^[\\/]+/, '') };
  return { root: '', rest: p };
}

export function isAbsolute(p: string): boolean {
  return isWindows() ? /^[a-zA-Z]:[\\/]/.test(p) || /^[\\/]/.test(p) : p.startsWith('/');
}

export function join(...parts: string[]): string {
  const nonEmpty = parts.filter((x) => x !== '');
  if (nonEmpty.length === 0) return '.';
  const { root, rest } = splitRoot(nonEmpty[0]!);
  const segs = [rest, ...nonEmpty.slice(1)].flatMap((x) => split(x)).filter((x) => x !== '');
  return root + segs.join(sep());
}

export function basename(p: string): string {
  const segs = split(splitRoot(p).rest).filter((x) => x !== '');
  return segs[segs.length - 1] ?? '';
}

export function dirname(p: string): string {
  const { root, rest } = splitRoot(p);
  const segs = split(rest).filter((x) => x !== '');
  segs.pop();
  if (segs.length === 0) return root || '.';
  return root + segs.join(sep());
}

/**
 * The one canonical string for a folder: absolute, native separators, `.` and `..` resolved,
 * no trailing separator (except for a root). Used for `workingDir`, `working_dir` and `<key>`.
 */
export function canonicalFolder(p: string): string {
  if (!isAbsolute(p)) throw new Error(`not an absolute path: ${p}`);
  const { root, rest } = splitRoot(p);
  const out: string[] = [];
  for (const s of split(rest)) {
    if (s === '' || s === '.') continue;
    if (s === '..') out.pop();
    else out.push(s);
  }
  return root + out.join(sep());
}

/** DOCKER_AGENT_DESKTOP_HOME if set, else HOME (USERPROFILE on Windows) + `.docker-agent-desktop`. */
export function appHomeFrom(env: { DOCKER_AGENT_DESKTOP_HOME?: string; HOME?: string; USERPROFILE?: string }): string {
  if (env.DOCKER_AGENT_DESKTOP_HOME) return canonicalFolder(env.DOCKER_AGENT_DESKTOP_HOME);
  const home = isWindows() ? env.USERPROFILE || env.HOME : env.HOME;
  if (!home) throw new Error(isWindows() ? 'USERPROFILE is not set' : 'HOME is not set');
  return join(canonicalFolder(home), '.docker-agent-desktop');
}

/**
 * The Docker Agent CLI configuration folder: HOME (USERPROFILE on Windows) + `.config/cagent`, the
 * default `docker-agent --help` names for --config-dir (v1.168.1).
 */
export function cliConfigDirFrom(env: { HOME?: string; USERPROFILE?: string }): string {
  const home = isWindows() ? env.USERPROFILE || env.HOME : env.HOME;
  if (!home) throw new Error(isWindows() ? 'USERPROFILE is not set' : 'HOME is not set');
  return join(canonicalFolder(home), '.config', 'cagent');
}

export async function cliConfigDir(): Promise<string> {
  const [HOME, USERPROFILE] = await Promise.all(['HOME', 'USERPROFILE'].map((k) => os.getEnv(k).catch(() => '')));
  return cliConfigDirFrom({ HOME, USERPROFILE });
}

export async function appHome(): Promise<string> {
  const [DOCKER_AGENT_DESKTOP_HOME, HOME, USERPROFILE] = await Promise.all(
    ['DOCKER_AGENT_DESKTOP_HOME', 'HOME', 'USERPROFILE'].map((k) => os.getEnv(k).catch(() => '')),
  );
  return appHomeFrom({ DOCKER_AGENT_DESKTOP_HOME, HOME, USERPROFILE });
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * `<name>-<hash>`: name = base name lower-cased, characters outside [a-z0-9._-] replaced by `-`,
 * at most 40 characters; hash = first 12 hex of SHA-256 of the canonical folder (lower-cased on
 * Windows).
 */
export async function projectKey(folder: string): Promise<string> {
  const canonical = canonicalFolder(folder);
  const name = basename(canonical).toLowerCase().replace(/[^a-z0-9._-]/g, '-').slice(0, 40) || 'root';
  const hash = (await sha256Hex(isWindows() ? canonical.toLowerCase() : canonical)).slice(0, 12);
  return `${name}-${hash}`;
}
