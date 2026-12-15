// One Docker Agent for this app and the command line (decided by the user on 2026-12-15).
//
// The program: an installed CLI that fits (the pinned version or a later one of the same major
// version) runs this app too. When there is none, the pinned and checked program is installed where
// Docker looks for plugins, so `docker agent` works, and on Linux also as `docker-agent` in
// ~/.local/bin. A CLI the user installed is never replaced: when it is too old, the app keeps its own
// copy under DOCKER_AGENT_DESKTOP_HOME/runtime.
//
// The configuration: providers, default model, keys and the agents, merged into ~/.config/cagent
// (src/runtime/cli-share.ts has the rules).
import { log } from '../log.ts';
import { getEnv } from '../platform/env.ts';
import { copyFile, exists, isDirectory, list, makeExecutable, mkdirp, move, readText, remove, withLock, writeText } from '../platform/fs.ts';
import { cliConfigDir, isWindows, join } from '../platform/paths.ts';
import { spawnHelper } from '../platform/proc.ts';
import { quotePath } from '../platform/shell.ts';
import { browserHome, desktopHome } from '../runtime/computer-use.ts';
import {
  aliasNameOk, cliAgentText, CLI_POLICY, cliShareDir, DESKTOP_ONLY, mergeCliConfig, mergeCliEnv, parseRecord, pluginPath, shareRecordPath, versionFits,
  type CliAgentPaths, type ShareRecord,
} from '../runtime/cli-share.ts';
import { memoryDbPath, providerBlocks } from '../runtime/engine-config.ts';
import { sha256Hex } from '../runtime/native-source.ts';
import { envPath, writePrivate } from '../runtime/secrets.ts';
import { BUILT_IN_AGENTS, fsStageOps, mergeAgentLayers, sharedFiles } from '../runtime/staging.ts';
import type { Settings } from '../stores/settings.ts';
import { errText } from './bridge.ts';
import { fetchRuntime, resolveRuntime, RUNTIME_TAG, runtimePath, type RuntimeInfo } from './runtime.ts';
import { mcpCommandPath, pinnedToolPath } from './tools.ts';

/** What Settings shows about the shared program and configuration. */
export interface CliStatus {
  /** The program both use, or null when the app uses its own copy. */
  program: string | null;
  version: string;
  /** Why the app uses its own copy, or what could not be shared. */
  note: string | null;
  /** Agents the command line can run by name. */
  agents: string[];
  /** Entries left alone because the user has their own. */
  kept: string[];
  configDir: string;
}

let status: CliStatus | null = null;
export const cliStatus = (): CliStatus | null => status;

export const userHome = () => getEnv(isWindows() ? 'USERPROFILE' : 'HOME');

/** On unless switched off; a window with its own data folder or engine (tests, portable) must be told. */
export async function sharesCli(s: Pick<Settings, 'cliShare'>): Promise<boolean> {
  if (s.cliShare !== null) return s.cliShare;
  return !(await getEnv('DOCKER_AGENT_DESKTOP_HOME')) && !(await getEnv('DOCKER_AGENT_DESKTOP_RUNTIME'));
}

const readIf = async (path: string) => ((await exists(path)) ? readText(path) : null);
const loadRecord = async (home: string): Promise<ShareRecord> => parseRecord(await readIf(shareRecordPath(home)));
const saveRecord = (home: string, r: ShareRecord) => writeText(shareRecordPath(home), JSON.stringify(r, null, 2) + '\n');

/** A change of the record, one window at a time. Only short work: a lock counts as abandoned after 5 s. */
async function locked<T>(home: string, fn: (record: ShareRecord) => Promise<T>): Promise<T> {
  await mkdirp(join(home, 'engine'));
  return withLock(shareRecordPath(home), async () => fn(await loadRecord(home)));
}
const recordEngine = (home: string, path: string) => locked(home, (r) => saveRecord(home, { ...r, engine: { path, tag: RUNTIME_TAG } }));

/** Where a CLI may be: the user's plugin (what `docker agent` runs first), PATH, then Docker's shared plugin folders. */
async function candidates(home: string): Promise<string[]> {
  const exe = isWindows() ? 'docker-agent.exe' : 'docker-agent';
  const path = (await getEnv(isWindows() ? 'Path' : 'PATH')) || (await getEnv('PATH'));
  const system = isWindows()
    ? [join((await getEnv('ProgramFiles')) || 'C:\\Program Files', 'Docker', 'cli-plugins'), join((await getEnv('ProgramData')) || 'C:\\ProgramData', 'Docker', 'cli-plugins')]
    : ['/usr/local/lib/docker/cli-plugins', '/usr/local/libexec/docker/cli-plugins', '/usr/lib/docker/cli-plugins', '/usr/libexec/docker/cli-plugins'];
  const dirs = [...path.split(isWindows() ? ';' : ':').filter((d) => d && (isWindows() ? /^[A-Za-z]:[\\/]/.test(d) : d.startsWith('/'))), ...(isWindows() ? [] : [join(home, '.local', 'bin')]), ...system];
  return [...new Set([pluginPath(home), ...dirs.map((d) => join(d, exe))])];
}

/** `docker-agent version` → "v1.168.1", or null when the program does not answer like docker-agent. */
async function versionOf(path: string): Promise<string | null> {
  try {
    const proc = await spawnHelper(path, ['version']);
    let found: string | null = null;
    proc.onLine((l) => { found ??= /\bversion (v\d+\.\d+\.\d+)\b/.exec(l)?.[1] ?? null; });
    const timer = setTimeout(() => void proc.kill(), 15_000);
    const code = await proc.exited;
    clearTimeout(timer);
    return code === 0 ? found : null;
  } catch {
    return null;
  }
}

const LAUNCHER = '#!/bin/sh\n# Installed by Docker Agent Desktop: the same program as `docker agent`.\nexec "$HOME/.docker/cli-plugins/docker-agent" "$@"\n';

/** Installs the pinned program as the CLI: a copy of the app's own one when it is there, else the download. */
async function install(home: string, bridge: string, target: string, onProgress: (received: number, total: number) => void): Promise<void> {
  const own = runtimePath(home);
  if (await exists(own)) {
    const tmp = `${target}.part-${Math.random().toString(36).slice(2, 10)}`;
    try {
      await copyFile(own, tmp);
      if (!isWindows()) await makeExecutable(tmp);
      await move(tmp, target);
    } catch (e) {
      await remove(tmp).catch(() => {});
      throw e;
    }
  } else await fetchRuntime(bridge, target, onProgress);
}

/** The docker-agent this window runs: the command line's where possible, else the app's own copy. */
export async function resolveEngine(home: string, bridge: string, s: Settings, onProgress: (received: number, total: number) => void): Promise<RuntimeInfo> {
  const own = async (note: string | null): Promise<RuntimeInfo> => {
    const r = await resolveRuntime(home, bridge, onProgress);
    status = { program: null, version: r.tag, note, agents: [], kept: [], configDir: await cliConfigDir().catch(() => '') };
    return r;
  };
  if ((await getEnv('DOCKER_AGENT_DESKTOP_RUNTIME')) || !(await sharesCli(s))) return own(null);
  const user = await userHome();
  if (!user) return own('The home folder is not known.');
  const shared = async (path: string, tag: string): Promise<RuntimeInfo> => {
    status = { program: path, version: tag, note: null, agents: [], kept: [], configDir: await cliConfigDir() };
    await log(`docker-agent: ${path} ${tag}, shared with the command line`);
    return { path, tag };
  };
  try {
    const record = await loadRecord(home);
    const target = pluginPath(user);
    let old: string | null = null;
    for (const path of await candidates(user)) {
      if (!(await exists(path)) || (await isDirectory(path))) continue;
      const version = await versionOf(path);
      if (versionFits(version, RUNTIME_TAG)) return shared(path, version!);
      // The program this app installed for an earlier version of itself follows the app.
      if (path === target && record.engine?.path === path && version !== null && version === record.engine.tag) {
        await log(`docker-agent: updating ${path} from ${version} to ${RUNTIME_TAG}`);
        await install(home, bridge, path, onProgress);
        await recordEngine(home, path);
        return shared(path, RUNTIME_TAG);
      }
      old ??= `${path} (${version ?? 'unknown version'})`;
    }
    if (old) {
      await log(`docker-agent: ${old} does not fit ${RUNTIME_TAG}; using the app's own copy`);
      return own(`This app needs docker-agent ${RUNTIME_TAG} or a later 1.x. The installed ${old} was left as it is, and the app uses its own copy. Update the installed one to share it.`);
    }
    await install(home, bridge, target, onProgress);
    await recordEngine(home, target);
    await log(`docker-agent: installed ${RUNTIME_TAG} for the command line at ${target}`);
    if (!isWindows()) {
      const launcher = join(user, '.local', 'bin', 'docker-agent');
      if (!(await exists(launcher))) await writeText(launcher, LAUNCHER).then(() => makeExecutable(launcher)).catch((e) => log(`docker-agent: no launcher: ${errText(e)}`));
    }
    return shared(target, RUNTIME_TAG);
  } catch (e) {
    await log(`docker-agent: sharing with the command line failed: ${errText(e)}`);
    return own(`Docker Agent could not be set up for the command line: ${errText(e)}`);
  }
}

/** The agents for the command line: the built-in ones and those in DOCKER_AGENT_DESKTOP_HOME/agents, which win. */
async function stageCliAgents(home: string, mcpDir: string, s: Settings, chrome: string | null): Promise<Record<string, string>> {
  const dir = cliShareDir(home);
  const globalDir = join(home, 'agents');
  const program = async (key: 'agent-browser' | 'agent-desktop') => {
    const p = pinnedToolPath(home, key);
    return (await exists(p)) ? p : null;
  };
  const paths: CliAgentPaths = {
    mcp: mcpCommandPath(mcpDir), memoryDb: memoryDbPath(home), browserHome: browserHome(home), desktopHome: desktopHome(home),
    agentBrowser: await program('agent-browser'), agentDesktop: await program('agent-desktop'), chrome, searchUrl: s.searchUrl,
  };
  const agents = mergeAgentLayers([
    { source: 'built-in', files: BUILT_IN_AGENTS.filter((n) => !DESKTOP_ONLY.includes(n)).map((n) => ({ file: `${n}.yaml`, path: `/agents/${n}.yaml` })) },
    { source: 'global', files: (await isDirectory(globalDir)) ? (await list(globalDir)).filter((e) => e.isFile).map((e) => ({ file: e.name, path: e.path })) : [] },
  ]).filter((a) => aliasNameOk(a.name));
  await mkdirp(join(dir, '_desktop'));
  for (const f of await sharedFiles(fsStageOps.fetchText, false)) await writeText(join(dir, '_desktop', f.name), f.name === 'presentation.md' ? CLI_POLICY : f.text);
  const aliases: Record<string, string> = {};
  for (const a of agents) {
    const file = join(dir, `${a.name}.yaml`);
    await writeText(file, cliAgentText(a.source === 'built-in' ? await fsStageOps.fetchText(a.path) : await readText(a.path), paths));
    aliases[a.name] = file;
  }
  const keep = new Set(agents.map((a) => `${a.name}.yaml`));
  for (const e of await list(dir)) if (e.isFile && e.name.endsWith('.yaml') && !keep.has(e.name)) await remove(e.path);
  return aliases;
}

export interface CliSyncResult { /** Something was written for the first time. */ first: boolean; /** Entries left alone that were not reported before. */ newlyKept: string[] }

/**
 * Brings ~/.config/cagent in step with the providers, keys and agents of this app. Nothing is written
 * while the app itself runs on the CLI configuration (settings.cliConfig) or sharing is off.
 */
export async function syncCli(o: { home: string; bridge: string; mcpDir: string; settings: Settings; chrome: string | null }): Promise<CliSyncResult | null> {
  const { home, bridge, settings: s } = o;
  if (s.cliConfig || !(await sharesCli(s))) return null;
  const aliases = await stageCliAgents(home, o.mcpDir, s, o.chrome);
  const dir = await cliConfigDir();
  return locked(home, async (before) => {
    const configPath = join(dir, 'config.yaml');
    const text = (await readIf(configPath)) ?? '';
    const config = mergeCliConfig(text, { providers: providerBlocks(s), aliases, defaultModel: s.defaultModel }, before);
    const cliEnv = join(dir, '.env');
    const envText = (await readIf(cliEnv)) ?? '';
    const names = s.providers.flatMap((p) => ('keyVar' in p && p.keyVar ? [p.keyVar] : []));
    const env = await mergeCliEnv(envText, (await readIf(envPath(home))) ?? '', [...new Set(names)], config.record, sha256Hex);
    // Keys first: a provider whose key is missing would stop the CLI from starting its model.
    if (env.text !== envText) await writePrivate(bridge, cliEnv, env.text);
    if (config.text !== text) await writePrivate(bridge, configPath, config.text);
    const kept = [...config.kept, ...env.kept];
    await saveRecord(home, { ...env.record, kept });
    const ours = Object.keys(env.record.aliases);
    if (status) status = { ...status, agents: ours, kept, configDir: dir };
    if (config.text !== text || env.text !== envText) await log(`cli: updated ${dir} (agents ${ours.join(',') || 'none'}${kept.length ? `; left alone: ${kept.join(', ')}` : ''})`);
    return { first: !Object.keys(before.aliases).length && ours.length > 0, newlyKept: kept.filter((k) => !before.kept.includes(k)) };
  });
}
