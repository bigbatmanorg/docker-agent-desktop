// Pinned tools Docker Agent downloads on first use (roadmap 0.8: agent-browser and agent-desktop for browser
// and computer use, milestone 18), and
// the docker-agent-desktop-mcp command that agent files use to start Docker Agent's own MCP servers (milestone 16).
import lock from '../tools.lock.json';
import { platformKey } from '../platform/env.ts';
import { exists, isDirectory, list, mkdirp, modifiedAt, remove } from '../platform/fs.ts';
import { basename, isWindows, join } from '../platform/paths.ts';
import { spawnHelper } from '../platform/proc.ts';
import { quotePath } from '../platform/shell.ts';
import { errText } from './bridge.ts';

export type PinnedTool = keyof typeof lock;
/**
 * name: the downloaded file; extract: comma-separated files to take out of that archive (empty for a
 * plain program); program: the file that runs.
 */
export interface ToolAsset { name: string; url: string; sha256: string; extract: string; program: string }

export const assetOf = (key: PinnedTool, platform = platformKey()): ToolAsset => (lock[key].assets as Record<string, ToolAsset>)[platform]!;

/** DOCKER_AGENT_DESKTOP_HOME/runtime/<tool>-<tag>/ */
export const pinnedToolDir = (home: string, key: PinnedTool): string => join(home, 'runtime', `${key}-${lock[key].tag}`);

/** Where the pinned tool's program is (it may not be downloaded yet). */
export const pinnedToolPath = (home: string, key: PinnedTool, platform = platformKey()): string =>
  join(pinnedToolDir(home, key), assetOf(key, platform).program);

export const pinnedToolTag = (key: PinnedTool): string => lock[key].tag;

/** Runs `docker-agent-desktop-bridge <args>` and resolves when it printed {"event":"done"}; rejects with its error. */
async function helperDone(bridge: string, args: string[], onDone?: (ev: Record<string, unknown>) => void): Promise<void> {
  const proc = await spawnHelper(bridge, args);
  let failure: string | null = null;
  let done = false;
  proc.onLine((line) => {
    try {
      const ev = JSON.parse(line) as { event?: string; message?: string };
      if (ev.event === 'done') {
        done = true;
        onDone?.(ev as Record<string, unknown>);
      }
      else if (ev.event === 'error') failure = ev.message ?? 'unknown error';
    } catch {
      // not JSON: ignore
    }
  });
  const code = await proc.exited;
  if (done && code === 0) return;
  throw new Error(failure ?? (proc.stderrText().trim() || `docker-agent-desktop-bridge ${args[0]} exited with ${code}`));
}

/**
 * Downloads and checks a pinned tool when it is missing (`docker-agent-desktop-bridge fetch … --extract`); returns
 * its path. URL, hash and member name are constants of the committed lock file; paths derive from
 * DOCKER_AGENT_DESKTOP_HOME (CLAUDE.md rule 6).
 */
export async function ensurePinnedTool(home: string, bridge: string, key: PinnedTool): Promise<string> {
  const path = pinnedToolPath(home, key);
  if (await exists(path)) return path;
  const asset = assetOf(key);
  const dir = pinnedToolDir(home, key);
  await mkdirp(dir);
  try {
    await helperDone(bridge, ['fetch', '--url', quotePath(asset.url), '--sha256', asset.sha256, '--out', quotePath(join(dir, asset.name)), '--mode', '755', ...(asset.extract ? ['--extract', asset.extract] : [])]);
  } catch (e) {
    throw new Error(`Could not download ${key} ${lock[key].tag}: ${errText(e)}`);
  }
  return path;
}

/** DOCKER_AGENT_DESKTOP_HOME/bin/mcp-<sha12>: the folder of docker-agent-desktop-mcp for this helper build. */
export function mcpDir(home: string, bridge: string): string {
  const m = /docker-agent-desktop-bridge-([0-9a-f]{12})/i.exec(basename(bridge));
  return join(home, 'bin', `mcp-${m ? m[1]!.toLowerCase() : 'dev'}`);
}

export const mcpCommandPath = (dir: string): string => join(dir, isWindows() ? 'docker-agent-desktop-mcp.exe' : 'docker-agent-desktop-mcp');

/**
 * Makes sure docker-agent-desktop-mcp (a copy of the helper) exists for this build and returns its folder, which
 * every runtime start puts first on docker-agent's PATH (DOCKER_AGENT_DESKTOP_MCP_DIR): docker-agent does not
 * expand ${env.…} in an MCP command, but finds a bare name on PATH (DOCKER-AGENT-FACTS.md).
 */
export async function ensureMcpCommand(home: string, bridge: string): Promise<string> {
  const dir = mcpDir(home, bridge);
  const target = mcpCommandPath(dir);
  if (!(await exists(target)) || dir.endsWith('mcp-dev')) {
    await mkdirp(dir);
    await helperDone(bridge, ['copy-self', '--out', quotePath(target)]);
  }
  return dir;
}

/** mcp-<sha12> folders of other builds older than 7 days: deleted at start (a running copy stays). */
export function prunableMcpDirs(entries: { name: string; modifiedAt: number }[], current: string, now: number): string[] {
  const week = 7 * 24 * 3600 * 1000;
  return entries.filter((e) => /^mcp-[0-9a-f]{12}$|^mcp-dev$/.test(e.name) && e.name !== current && now - e.modifiedAt > week).map((e) => e.name);
}

export async function pruneOldMcpDirs(home: string, current: string, log: (line: string) => Promise<void>): Promise<void> {
  try {
    const binDir = join(home, 'bin');
    if (!(await isDirectory(binDir))) return;
    const entries = [];
    for (const e of await list(binDir)) if (e.isDirectory) entries.push({ name: e.name, modifiedAt: await modifiedAt(e.path) });
    for (const name of prunableMcpDirs(entries, basename(current), Date.now())) {
      await remove(join(binDir, name)).then(() => log(`helper: removed old ${name}`), () => {});
    }
  } catch {
    // best effort
  }
}

/**
 * Chrome for Testing for agent-browser (milestone 18): `docker-agent-desktop-bridge browser-install` runs
 * `agent-browser install` with HOME set to `browserDir`; returns the Chrome program. Paths derive
 * from DOCKER_AGENT_DESKTOP_HOME (rule 6).
 */
export async function installBrowser(bridge: string, agentBrowser: string, browserDir: string): Promise<string> {
  let exe = '';
  await helperDone(bridge, ['browser-install', '--bin', quotePath(agentBrowser), '--home', quotePath(browserDir)], (ev) => {
    exe = typeof ev.executable === 'string' ? ev.executable : '';
  });
  if (!exe) throw new Error('agent-browser installed no Chrome');
  return exe;
}
