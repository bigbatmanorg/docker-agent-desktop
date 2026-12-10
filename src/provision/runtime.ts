// Resolves the pinned docker-agent binary (docs/ARCHITECTURE.md).
import lock from '../runtime.lock.json';
import { getEnv, platformKey } from '../platform/env.ts';
import { exists, mkdirp } from '../platform/fs.ts';
import { isWindows, join } from '../platform/paths.ts';
import { spawnHelper } from '../platform/proc.ts';
import { quotePath } from '../platform/shell.ts';
import { ChecksumError, DownloadError, errText } from './bridge.ts';

export const RUNTIME_TAG: string = lock.tag;

export interface RuntimeInfo { path: string; tag: string }

export function runtimePath(home: string): string {
  return join(home, 'runtime', lock.tag, isWindows() ? 'docker-agent.exe' : 'docker-agent');
}

/**
 * Returns the docker-agent path, downloading it with `docker-agent-desktop-bridge fetch` when missing.
 * onProgress receives bytes received and the total (0 when unknown).
 */
export async function resolveRuntime(
  home: string,
  bridge: string,
  onProgress: (received: number, total: number) => void,
): Promise<RuntimeInfo> {
  const override = await getEnv('DOCKER_AGENT_DESKTOP_RUNTIME');
  if (override) {
    if (!(await exists(override))) throw new Error(`DOCKER_AGENT_DESKTOP_RUNTIME points to a missing file: ${override}`);
    return { path: override, tag: lock.tag };
  }
  const path = runtimePath(home);
  if (await exists(path)) return { path, tag: lock.tag };

  const asset = lock.assets[platformKey()];
  await mkdirp(join(home, 'runtime', lock.tag));
  onProgress(0, asset.size);
  // URL and hash are constants from the committed lock file; the path derives from DOCKER_AGENT_DESKTOP_HOME.
  const proc = await spawnHelper(bridge, [
    'fetch', '--url', quotePath(asset.url), '--sha256', asset.sha256, '--out', quotePath(path), '--mode', '755',
  ]);
  let failure: string | null = null;
  let done = false;
  proc.onLine((line) => {
    try {
      const ev = JSON.parse(line) as { event?: string; received?: number; total?: number; message?: string };
      if (ev.event === 'progress') onProgress(ev.received ?? 0, ev.total || asset.size);
      else if (ev.event === 'done') done = true;
      else if (ev.event === 'error') failure = ev.message ?? 'unknown error';
    } catch {
      // not a JSON line: ignore
    }
  });
  const code = await proc.exited;
  if (done && code === 0) return { path, tag: lock.tag };
  const message = failure ?? (proc.stderrText().trim() || `helper exited with ${code}`);
  if (/checksum mismatch/i.test(message)) throw new ChecksumError(`Checksum mismatch for docker-agent ${lock.tag}: ${message}`);
  if (/stalled/i.test(message)) throw new DownloadError(`The download stalled: docker-agent ${lock.tag} received no data for 30 seconds. Check the network connection and retry.`);
  throw new DownloadError(`Could not download docker-agent ${lock.tag}. Check the network connection. (${errText(message)})`);
}
