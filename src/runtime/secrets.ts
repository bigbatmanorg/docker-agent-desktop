// API keys live only in DOCKER_AGENT_DESKTOP_HOME/.env (mode 0600), written by `docker-agent-desktop-bridge write-private`. The key
// travels on the helper's stdin, never on a command line, and is never logged.
import { exists, readText } from '../platform/fs.ts';
import { join } from '../platform/paths.ts';
import { spawnHelper } from '../platform/proc.ts';
import { quotePath } from '../platform/shell.ts';

const LINE = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/;

/** Replaces the line for `name` (or appends one); every other line is kept as it is. */
export function setEnvLine(text: string, name: string, value: string): string {
  const lines = text === '' ? [] : text.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n');
  let found = false;
  const out: string[] = [];
  for (const l of lines) {
    if (LINE.exec(l)?.[1] === name) {
      if (!found) out.push(`${name}=${value}`);
      found = true;
    } else out.push(l);
  }
  if (!found) out.push(`${name}=${value}`);
  return out.join('\n') + '\n';
}

/** Removes every line for `name`; every other line is kept as it is. */
export function removeEnvLine(text: string, name: string): string {
  const lines = text === '' ? [] : text.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n');
  const out = lines.filter((l) => LINE.exec(l)?.[1] !== name);
  return out.length ? out.join('\n') + '\n' : '';
}

/** Names of the variables set in .env text (values are not returned). */
export function envNames(text: string): Set<string> {
  const names = new Set<string>();
  for (const l of text.split(/\r?\n/)) {
    const m = LINE.exec(l);
    if (m && l.slice(l.indexOf('=') + 1).trim() !== '') names.add(m[1]!);
  }
  return names;
}

export const envPath = (home: string) => join(home, '.env');

export async function savedKeyNames(home: string): Promise<Set<string>> {
  const p = envPath(home);
  return (await exists(p)) ? envNames(await readText(p)) : new Set();
}

/** Writes `name=value` into DOCKER_AGENT_DESKTOP_HOME/.env through the helper. */
export async function saveKey(bridge: string, home: string, name: string, value: string): Promise<void> {
  await updateKeys(bridge, home, [{ name, value }], []);
}

/** Sets and removes lines of DOCKER_AGENT_DESKTOP_HOME/.env in one write through the helper. */
export async function updateKeys(bridge: string, home: string, set: { name: string; value: string }[], remove: string[]): Promise<void> {
  if (!set.length && !remove.length) return;
  const p = envPath(home);
  const current = (await exists(p)) ? await readText(p) : '';
  let content = current;
  for (const r of remove) content = removeEnvLine(content, r);
  for (const k of set) content = setEnvLine(content, k.name, k.value);
  if (content === current) return;
  await writePrivate(bridge, p, content);
}

/** Writes a file only the user can read (mode 0600), through the helper; the text travels on stdin. */
export async function writePrivate(bridge: string, path: string, content: string): Promise<void> {
  const proc = await spawnHelper(bridge, ['write-private', '--out', quotePath(path)]);
  let error: string | null = null;
  let done = false;
  proc.onLine((line) => {
    try {
      const ev = JSON.parse(line) as { event?: string; message?: string };
      if (ev.event === 'done') done = true;
      if (ev.event === 'error') error = ev.message ?? 'error';
    } catch {
      // ignore
    }
  });
  // writeLine adds the final newline itself; an empty file is written as one empty line.
  await proc.writeLine(content.replace(/\n$/, ''));
  await proc.closeStdin();
  const code = await proc.exited;
  if (!done || code !== 0) throw new Error(`Saving ${path} failed: ${error ?? `helper exited with ${code}`}`);
}
