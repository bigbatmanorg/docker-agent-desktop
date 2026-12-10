// File helpers over Neutralino's filesystem API.
import { filesystem } from '@neutralinojs/lib';
import { dirname, join } from './paths.ts';
import { withFileLock, type LockFs } from '../runtime/filelock.ts';
import { retrying } from './retry.ts';

export async function exists(path: string): Promise<boolean> {
  try {
    await filesystem.getStats(path);
    return true;
  } catch {
    return false;
  }
}

export async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await filesystem.getStats(path)).isDirectory;
  } catch {
    return false;
  }
}

/** Last modification time in ms since the epoch. */
export async function modifiedAt(path: string): Promise<number> {
  const st = await filesystem.getStats(path);
  return st.modifiedAt || st.createdAt;
}

/** Size in bytes. */
export async function fileSize(path: string): Promise<number> {
  return (await filesystem.getStats(path)).size;
}

export function readText(path: string): Promise<string> {
  return filesystem.readFile(path);
}

export async function mkdirp(path: string): Promise<void> {
  if (await isDirectory(path)) return;
  const parent = dirname(path);
  if (parent !== path) await mkdirp(parent);
  try {
    await filesystem.createDirectory(path);
  } catch (e) {
    if (!(await isDirectory(path))) throw e;
  }
}

/** Writes through a temporary file in the same folder and renames it into place. */
export async function writeText(path: string, text: string): Promise<void> {
  await mkdirp(dirname(path));
  const tmp = `${path}.tmp-${Math.random().toString(36).slice(2, 10)}`;
  await filesystem.writeFile(tmp, text);
  try {
    await retrying(() => filesystem.move(tmp, path));
  } catch (e) {
    await filesystem.remove(tmp).catch(() => {});
    throw e;
  }
}

export interface Entry { name: string; path: string; isFile: boolean; isDirectory: boolean }

export async function list(dir: string): Promise<Entry[]> {
  const entries = await filesystem.readDirectory(dir);
  return entries
    .filter((e) => e.entry !== '.' && e.entry !== '..')
    .map((e) => ({ name: e.entry, path: join(dir, e.entry), isFile: e.type === 'FILE', isDirectory: e.type === 'DIRECTORY' }));
}

/** Removes a file or a folder with its content. Missing paths are fine. */
export async function remove(path: string): Promise<void> {
  if (!(await exists(path))) return;
  await filesystem.remove(path);
}

export async function copyFile(from: string, to: string): Promise<void> {
  await mkdirp(dirname(to));
  await filesystem.copy(from, to, { recursive: false, overwrite: true, skip: false });
}

export async function move(from: string, to: string): Promise<void> {
  await filesystem.move(from, to);
}

export async function makeExecutable(path: string): Promise<void> {
  await filesystem.chmod(path, 0o755);
}

const MAX_HASH_BYTES = 20 * 1024 * 1024;

/** SHA-256 of a file read into the webview; for files up to 20 MB only. */
export async function sha256File(path: string): Promise<string> {
  const st = await filesystem.getStats(path);
  if (st.size > MAX_HASH_BYTES) throw new Error(`${path} is too large to hash in the app (${st.size} bytes)`);
  const data = await filesystem.readBinaryFile(path);
  const digest = await crypto.subtle.digest('SHA-256', data);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Lock primitives for src/runtime/filelock.ts: Neutralino's createDirectory fails when the folder exists. */
export const lockFs: LockFs = {
  async tryCreate(path) {
    try {
      await filesystem.createDirectory(path);
      return true;
    } catch {
      return false;
    }
  },
  async ageMs(path) {
    try {
      const st = await filesystem.getStats(path);
      return Date.now() - (st.modifiedAt || st.createdAt);
    } catch {
      return null;
    }
  },
  async writeOwner(lock, owner) {
    await filesystem.writeFile(join(lock, 'owner'), owner);
  },
  async readOwner(lock) {
    try {
      return await filesystem.readFile(join(lock, 'owner'));
    } catch {
      return null;
    }
  },
  async rename(from, to) {
    try {
      await filesystem.move(from, to);
      return true;
    } catch {
      return false;
    }
  },
  async remove(path) {
    await filesystem.remove(path);
  },
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
};

/** Runs a read-modify-write of path while holding its lock. */
export function withLock<T>(path: string, fn: () => Promise<T>): Promise<T> {
  return withFileLock(lockFs, path, fn);
}

/** Reads a whole file as bytes (attachments; the size is checked first by the caller's limit). */
export async function readBytes(path: string, maxBytes: number): Promise<Uint8Array> {
  const st = await filesystem.getStats(path);
  if (st.size > maxBytes) throw new Error(`larger than ${Math.round(maxBytes / 1024 / 1024)} MB`);
  return new Uint8Array(await filesystem.readBinaryFile(path));
}
