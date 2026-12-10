// Resolves the docker-agent-desktop-bridge helper for this app version (docs/ARCHITECTURE.md).
import { filesystem } from '@neutralinojs/lib';
import { getEnv, platformKey } from '../platform/env.ts';
import { exists, list, makeExecutable, mkdirp, modifiedAt, move, remove, sha256File } from '../platform/fs.ts';
import { runningCommandLines } from '../platform/proc.ts';
import { isWindows, join } from '../platform/paths.ts';

export interface LockAsset { name: string; sha256: string; size: number; url: string }
export interface BridgeLock { version: string; assets: Record<'linux_x64' | 'win_x64', LockAsset> }

/** resources/bridge.lock.json is written by the build and fetched, not imported. */
export async function loadBridgeLock(): Promise<BridgeLock> {
  const r = await fetch('/bridge.lock.json');
  if (!r.ok) throw new Error(`bridge.lock.json is missing from this build (HTTP ${r.status})`);
  return (await r.json()) as BridgeLock;
}

/** DOCKER_AGENT_DESKTOP_HOME/bin/docker-agent-desktop-bridge-<first 12 hex of the expected sha>[.exe] */
export function bridgeFileName(asset: LockAsset): string {
  return `docker-agent-desktop-bridge-${asset.sha256.slice(0, 12)}${isWindows() ? '.exe' : ''}`;
}

export async function resolveBridge(home: string, report: (text: string) => void): Promise<string> {
  const override = await getEnv('DOCKER_AGENT_DESKTOP_BRIDGE');
  if (override) {
    if (!(await exists(override))) throw new Error(`DOCKER_AGENT_DESKTOP_BRIDGE points to a missing file: ${override}`);
    return override;
  }
  const lock = await loadBridgeLock();
  const asset = lock.assets[platformKey()];
  const binDir = join(home, 'bin');
  const path = join(binDir, bridgeFileName(asset));
  if (await exists(path)) {
    if (await sha256File(path) === asset.sha256) return path;
    throw new ChecksumError(`Existing helper has an invalid checksum: ${path}`);
  }


  report(`Installing the bundled helper (${(asset.size / 1e6).toFixed(1)} MB)…`);
  await mkdirp(binDir);
  // A unique name: several windows may download the helper at the same moment.
  const tmp = `${path}.download-${Math.random().toString(36).slice(2, 10)}`;
  try {
    const res = await fetch(`/bridge/${asset.name}`);
    if (!res.ok) throw new Error(`Bundled helper missing (HTTP ${res.status})`);
    await filesystem.writeBinaryFile(tmp, await res.arrayBuffer());
  } catch (e) {
    await remove(tmp).catch(() => {});
    throw new DownloadError(`Could not extract the bundled helper. Rebuild the desktop package. (${errText(e)})`);
  }
  const got = await sha256File(tmp);
  if (got !== asset.sha256) {
    await remove(tmp).catch(() => {});
    throw new ChecksumError(`Checksum mismatch for the helper: expected ${asset.sha256}, got ${got}.`);
  }
  if (!isWindows()) await makeExecutable(tmp);
  try {
    await move(tmp, path);
  } catch (e) {
    // Another window put the same file in place first (Windows cannot replace a running file).
    await remove(tmp).catch(() => {});
    if (!(await exists(path)) || (await sha256File(path)) !== asset.sha256) throw e;
  }
  return path;
}

const PRUNE_AGE_MS = 7 * 24 * 3600 * 1000;

/**
 * Helper builds of other versions that can go: older than 7 days and not the file of a running
 * process. Leftover download files older than a day go too.
 */
export function prunableHelpers(entries: { name: string; modifiedAt: number }[], current: string, running: string[], now: number): string[] {
  return entries
    .filter((e) => e.name.startsWith('docker-agent-desktop-bridge-') && e.name !== current)
    .filter((e) => now - e.modifiedAt > (e.name.includes('.download') ? 24 * 3600 * 1000 : PRUNE_AGE_MS))
    .filter((e) => !running.some((cmd) => cmd.includes(e.name)))
    .map((e) => e.name);
}

/**
 * Deletes old helper builds from DOCKER_AGENT_DESKTOP_HOME/bin (about 6.5 MB per release). Errors are ignored:
 * Windows refuses to delete a running file, and on Linux the process list is checked first; when
 * it cannot be read nothing is deleted.
 */
export async function pruneOldHelpers(home: string, current: string, log: (line: string) => Promise<void>): Promise<void> {
  try {
    const binDir = join(home, 'bin');
    const running = isWindows() ? [] : await runningCommandLines();
    if (running === null) return;
    const entries = [];
    for (const e of await list(binDir)) if (e.isFile) entries.push({ name: e.name, modifiedAt: await modifiedAt(e.path) });
    const currentName = current.split(/[\\/]/).pop() ?? '';
    for (const name of prunableHelpers(entries, currentName, running, Date.now())) {
      try {
        await remove(join(binDir, name));
        await log(`helper: removed old build ${name}`);
      } catch {
        // in use or not removable: try again next start
      }
    }
  } catch {
    // pruning is housekeeping only
  }
}

export class DownloadError extends Error {}
export class ChecksumError extends Error {}

export function errText(e: unknown): string {
  if (e instanceof Error) return e.message;
  if (e && typeof e === 'object' && 'message' in e) return String((e as { message: unknown }).message);
  return String(e);
}
