import { parseNativeSelection, parseTrusted, type NativeAlias, type NativeSelection, type TrustedFile } from './native-source.ts';
// Helper calls and file operations of the Agents screen (roadmap 0.3 milestone 3). The helper
// gets paths in a JSON line on stdin, never on a command line (CLAUDE.md rule 6).
import { readText, remove, withLock, writeText, exists } from '../platform/fs.ts';
import { join } from '../platform/paths.ts';
import { spawnHelper } from '../platform/proc.ts';
import { parseProjectAgents, parseProjectDefault, type ProjectAgentsChoice } from './agent-files.ts';
import { writeSharedFiles } from './staging.ts';

/**
 * Runs `docker-agent-desktop-bridge <command>` (a constant word) with one JSON line on stdin. Returns the error
 * message or null, and the `output` field of the done event.
 */
async function helperRun(bridge: string, command: 'open' | 'check-agent' | 'git' | 'title' | 'doctor' | 'aliases' | 'toolsets' | 'toolset-types' | 'plans' | 'skills' | 'oauth' | 'chatgpt' | 'search-test' | 'update-check' | 'update-start', request: object): Promise<{ error: string | null; reason?: string; output: string; done: Record<string, unknown> }> {
  const proc = await spawnHelper(bridge, [command]);
  let error: string | null = null;
  let reason: string | undefined;
  let done = false;
  let output = '';
  let doneEvent: Record<string, unknown> = {};
  proc.onLine((line) => {
    try {
      const ev = JSON.parse(line) as { event?: string; message?: string; output?: string; reason?: string };
      if (ev.event === 'done') {
        done = true;
        output = ev.output ?? '';
        doneEvent = ev as Record<string, unknown>;
      } else if (ev.event === 'error') {
        error = ev.message ?? 'unknown error';
        reason = ev.reason;
      }
    } catch {
      // not JSON: ignore
    }
  });
  await proc.writeLine(JSON.stringify(request));
  await proc.closeStdin();
  const code = await proc.exited;
  if (done && code === 0) return { error: null, output, done: doneEvent };
  return { error: error ?? (proc.stderrText().trim() || `docker-agent-desktop-bridge ${command} exited with ${code}`), ...(reason ? { reason } : {}), output: '', done: {} };
}

async function helperCall(bridge: string, command: 'open' | 'check-agent', request: object): Promise<string | null> {
  return (await helperRun(bridge, command, request)).error;
}

/**
 * How the helper runs docker-agent once with the folder runtime's environment (bridge/debugrun.go):
 * the binary, its folders under DOCKER_AGENT_DESKTOP_HOME/engine, DOCKER_AGENT_DESKTOP_HOME/.env and Docker Agent's variables.
 */
export interface EngineRun {
  runtime: string;
  configDir: string;
  dataDir: string;
  cacheDir: string;
  envFile: string;
  env: Record<string, string>;
  dir: string;
}

/** The engine fields for one docker-agent run in folder `dir`, as the folder's runtime runs it. */
export async function engineRun(home: string, runtime: string, env: Record<string, string>, dir: string): Promise<EngineRun> {
  const envPath = join(home, '.env');
  return {
    runtime,
    configDir: join(home, 'engine', 'config'),
    dataDir: join(home, 'engine', 'data'),
    cacheDir: join(home, 'engine', 'cache'),
    envFile: (await exists(envPath)) ? envPath : '',
    env,
    dir,
  };
}

/** A title made by `docker-agent debug title` through `docker-agent-desktop-bridge title` (0.5 milestone 7). */
export async function generateTitle(bridge: string, req: EngineRun & { file: string; model: string; text: string }): Promise<string> {
  const r = await helperRun(bridge, 'title', req);
  if (r.error) throw new Error(r.error);
  return r.output;
}

/**
 * `docker-agent doctor` through `docker-agent-desktop-bridge doctor` (0.5 milestone 9); code != 0: issues found.
 * With `computer` the bridge appends Docker Agent's "Browser use" and "Computer use" lines (0.8 milestone 18).
 */
export async function runDoctor(bridge: string, req: EngineRun & { file: string; computer?: { agentBrowser: string; agentDesktop: string; browserHome: string; desktopHome: string } }): Promise<{ output: string; stderr: string; code: number }> {
  const r = await helperRun(bridge, 'doctor', req);
  if (r.error) throw new Error(r.error);
  return { output: r.output, stderr: String(r.done.stderr ?? ''), code: Number(r.done.code ?? 0) };
}

/** One query against the user's SearXNG (Settings → Web search → Test): the number of results. */
export async function searchTest(bridge: string, url: string): Promise<number> {
  const r = await helperRun(bridge, 'search-test', { url, query: 'docker agent' });
  if (r.error) throw new Error(r.error);
  return Number(r.done.count ?? 0);
}

/** The skills of every agent of a file (`docker-agent debug skills --json`, run in the chat folder `dir`). */
export async function listSkills(bridge: string, req: EngineRun & { file: string }): Promise<string> {
  const r = await helperRun(bridge, 'skills', req);
  if (r.error) throw new Error(r.error);
  return r.output;
}

/** The tools of every agent of a file (`docker-agent debug toolsets --json`; starts its MCP servers). */
export async function listToolsets(bridge: string, req: EngineRun & { file: string }): Promise<string> {
  const r = await helperRun(bridge, 'toolsets', req);
  if (r.error) throw Object.assign(new Error(r.error), { timedOut: r.reason === 'timeout' });
  return r.output;
}

/** `docker-agent toolsets --format json`: the built-in toolset types of the engine (starts nothing). */
export async function listToolsetTypes(bridge: string, req: EngineRun): Promise<string> {
  const r = await helperRun(bridge, 'toolset-types', req);
  if (r.error) throw new Error(r.error);
  return r.output;
}

/**
 * `docker-agent plans list|get --json` with the runtime's folders (1.2 M4, read-only). A failure
 * throws an Error whose `reason` is docker-agent's error code ("not_found", ...) or "timeout".
 */
export async function readPlans(bridge: string, req: EngineRun & { action: 'list' } | EngineRun & { action: 'get'; name: string }): Promise<string> {
  const r = await helperRun(bridge, 'plans', req);
  if (r.error) throw Object.assign(new Error(r.error), { reason: r.reason ?? null });
  return r.output;
}

export interface OAuthToken { resource_url: string; expires_at?: string; expired: boolean; has_refresh_token: boolean; scope?: string }

/** Stored MCP OAuth tokens (never the token text: docker-agent-desktop-bridge drops it). */
export async function oauthList(bridge: string, req: EngineRun): Promise<OAuthToken[]> {
  const r = await helperRun(bridge, 'oauth', { ...req, action: 'list' });
  if (r.error) throw new Error(r.error);
  return (r.done.tokens as OAuthToken[] | undefined) ?? [];
}

/** Signs out of a remote MCP server (removes its stored token). */
export async function oauthRemove(bridge: string, req: EngineRun, url: string): Promise<void> {
  const r = await helperRun(bridge, 'oauth', { ...req, action: 'remove', url });
  if (r.error) throw new Error(r.error);
}

/** Signs in to a remote MCP server of an agent file; docker-agent opens the browser (5 minutes at most). */
export async function oauthLogin(bridge: string, req: EngineRun, file: string, server: string): Promise<void> {
  const r = await helperRun(bridge, 'oauth', { ...req, action: 'login', file, server });
  if (r.error) throw new Error(r.error);
}

/** The ChatGPT sign-in of docker-agent's config folder (never the token: docker-agent-desktop-bridge keeps it). */
export interface ChatGPTStatus { signedIn: boolean; email?: string; plan?: string; expiresAt?: string }

/** Who is signed in with ChatGPT for docker-agent's `chatgpt` provider (`docker-agent-desktop-bridge chatgpt status`). */
export async function chatgptStatus(bridge: string, configDir: string): Promise<ChatGPTStatus> {
  const r = await helperRun(bridge, 'chatgpt', { action: 'status', configDir });
  if (r.error) throw new Error(r.error);
  const d = r.done;
  return {
    signedIn: d.signedIn === true,
    ...(typeof d.email === 'string' && d.email ? { email: d.email } : {}),
    ...(typeof d.plan === 'string' && d.plan ? { plan: d.plan } : {}),
    ...(typeof d.expiresAt === 'string' ? { expiresAt: d.expiresAt } : {}),
  };
}

/** A model the Codex backend offers the signed-in ChatGPT account. */
export interface ChatGPTModel { id: string; name?: string }

/**
 * The models of the signed-in ChatGPT account, in Codex CLI's order (`docker-agent-desktop-bridge chatgpt models`).
 * null when the access token has expired: docker-agent refreshes it on the next chat request.
 */
export async function chatgptModels(bridge: string, configDir: string): Promise<ChatGPTModel[] | null> {
  const r = await helperRun(bridge, 'chatgpt', { action: 'models', configDir });
  if (r.error) throw new Error(r.error);
  if (r.done.expired === true) return null;
  const list = Array.isArray(r.done.models) ? r.done.models : [];
  return list.flatMap((m: unknown) => {
    const o = m as { id?: unknown; name?: unknown };
    return typeof o?.id === 'string' && o.id ? [{ id: o.id, ...(typeof o.name === 'string' && o.name ? { name: o.name } : {}) }] : [];
  });
}

/** Deletes the ChatGPT sign-in (`docker-agent-desktop-bridge chatgpt logout`). */
export async function chatgptLogout(bridge: string, configDir: string): Promise<void> {
  const r = await helperRun(bridge, 'chatgpt', { action: 'logout', configDir });
  if (r.error) throw new Error(r.error);
}

/**
 * Runs the ChatGPT browser sign-in (`docker-agent-desktop-bridge chatgpt login`, 10 minutes at most). `onUrl` gets
 * the sign-in address (the helper opens the browser too). `cancel` stops the helper.
 */
export function chatgptLogin(bridge: string, configDir: string, onUrl: (url: string) => void): { done: Promise<ChatGPTStatus>; cancel(): void } {
  let proc: Awaited<ReturnType<typeof spawnHelper>> | null = null;
  let cancelled = false;
  const done = (async () => {
    proc = await spawnHelper(bridge, ['chatgpt']);
    if (cancelled) await proc.kill();
    let error: string | null = null;
    let result: ChatGPTStatus | null = null;
    proc.onLine((line) => {
      try {
        const ev = JSON.parse(line) as { event?: string; message?: string; url?: string; email?: string; plan?: string };
        if (ev.event === 'url' && typeof ev.url === 'string') onUrl(ev.url);
        else if (ev.event === 'done') result = { signedIn: true, ...(ev.email ? { email: ev.email } : {}), ...(ev.plan ? { plan: ev.plan } : {}) };
        else if (ev.event === 'error') error = ev.message ?? 'unknown error';
      } catch {
        // not JSON: ignore
      }
    });
    await proc.writeLine(JSON.stringify({ action: 'login', configDir }));
    await proc.closeStdin();
    const code = await proc.exited;
    if (cancelled) throw new Error('The sign-in was cancelled.');
    if (result && code === 0) return result;
    throw new Error(error ?? `docker-agent-desktop-bridge chatgpt exited with ${code}`);
  })();
  return {
    done,
    cancel() {
      cancelled = true;
      if (proc) void proc.kill();
    },
  };
}

/** Opens an http(s) address in the system browser (the helper checks the address again). */
export async function openUrl(bridge: string, url: string): Promise<void> {
  const err = await helperCall(bridge, 'open', { url });
  if (err) throw new Error(err);
}

/** `git status --porcelain` and `git diff --numstat` in dir, or null outside a repository. */
export async function gitChanges(bridge: string, dir: string): Promise<{ status: string; numstat: string } | null> {
  const st = await helperRun(bridge, 'git', { dir, query: 'status' });
  if (st.error) {
    if (/not a git repository/i.test(st.error)) return null;
    throw new Error(st.error);
  }
  const ns = await helperRun(bridge, 'git', { dir, query: 'numstat' });
  if (ns.error) throw new Error(ns.error);
  return { status: st.output, numstat: ns.output };
}

/**
 * The diff of one changed file against HEAD (paths as `git status` prints them, relative to the
 * repository root), of a rename (oldPath), or of an untracked file against nothing. At most 1 MB.
 */
export async function gitDiff(bridge: string, dir: string, file: { path: string; oldPath?: string; untracked?: boolean }): Promise<{ diff: string; truncated: boolean }> {
  const r = await helperRun(bridge, 'git', { dir, query: 'diff', path: file.path, ...(file.oldPath ? { oldPath: file.oldPath } : {}), ...(file.untracked ? { untracked: true } : {}) });
  if (r.error) throw new Error(r.error);
  return { diff: r.output, truncated: r.done.truncated === true };
}

/** Ignored files and folders of dir (relative to it, "/" between names, folders end with "/"), or null outside a repository. */
export async function gitIgnored(bridge: string, dir: string): Promise<string[] | null> {
  const r = await helperRun(bridge, 'git', { dir, query: 'ignored' });
  if (r.error) {
    if (/not a git repository/i.test(r.error)) return null;
    throw new Error(r.error);
  }
  return r.output.split('\0').filter((x) => x !== '');
}

/** Opens a folder (file manager) or a file (its default program) inside a workspace folder. */
export async function openInFolder(bridge: string, path: string, root: string): Promise<void> {
  const err = await helperCall(bridge, 'open', { path, root });
  if (err) throw new Error(err);
}

/** Opens an agent file (system editor) or an agents folder (file manager). */
export async function openWithSystem(bridge: string, path: string): Promise<void> {
  const err = await helperCall(bridge, 'open', { path });
  if (err) throw new Error(err);
}

/**
 * Checks YAML text with `docker-agent debug config` before it replaces an agent file: the text is
 * written to DOCKER_AGENT_DESKTOP_HOME/agent-check/<name>.yaml first, next to the `_desktop/` instruction files that
 * the built-in agents' `instruction_file` lines name (as in a staged folder). Returns
 * docker-agent's message or null.
 */
export async function checkAgentText(bridge: string, runtime: string, home: string, name: string, text: string, instructions = true): Promise<string | null> {
  const dir = join(home, 'agent-check');
  const file = join(dir, `${name}-${Math.random().toString(36).slice(2, 8)}.yaml`);
  await writeSharedFiles(dir, instructions);
  await writeText(file, text);
  try {
    return await helperCall(bridge, 'check-agent', {
      runtime, file,
      configDir: join(home, 'engine', 'config'), dataDir: join(home, 'engine', 'data'), cacheDir: join(home, 'engine', 'cache'),
    });
  } finally {
    await remove(file).catch(() => {});
  }
}

const projectJson = (projectDir: string) => join(projectDir, 'project.json');

async function readProjectJson(projectDir: string): Promise<string | null> {
  const p = projectJson(projectDir);
  return (await exists(p)) ? readText(p) : null;
}

export async function loadFolderDefault(projectDir: string): Promise<string | null> {
  return parseProjectDefault(await readProjectJson(projectDir));
}

export async function loadProjectAgents(projectDir: string): Promise<ProjectAgentsChoice | null> {
  return parseProjectAgents(await readProjectJson(projectDir));
}

/** Read-modify-write of projects/<key>/project.json under its lock. */
async function updateProjectJson(projectDir: string, change: (obj: Record<string, unknown>) => void): Promise<void> {
  const p = projectJson(projectDir);
  await withLock(p, async () => {
    let obj: Record<string, unknown> = {};
    try {
      if (await exists(p)) obj = JSON.parse(await readText(p)) as Record<string, unknown>;
    } catch {
      obj = {};
    }
    change(obj);
    await writeText(p, JSON.stringify(obj, null, 2) + '\n');
  });
}

/** Sets (or clears with null) the folder's default agent in projects/<key>/project.json. */
export async function saveFolderDefault(projectDir: string, name: string | null): Promise<void> {
  await updateProjectJson(projectDir, (obj) => {
    if (name) obj.defaultAgent = name;
    else delete obj.defaultAgent;
  });
}

/** Stores whether this folder's own agents may be used (review S2). */
export async function saveProjectAgents(projectDir: string, choice: ProjectAgentsChoice): Promise<void> {
  await updateProjectJson(projectDir, (obj) => {
    obj.projectAgents = choice;
  });
}

/** Asks GitHub for the latest release now (bridge/update.go); the helper also writes update-check.json. */
export async function updateCheck(bridge: string, home: string): Promise<unknown> {
  const r = await helperRun(bridge, 'update-check', { home });
  if (r.error) throw new Error(r.error);
  return r.done.state;
}

/** Starts the installer detached; it waits for waitPid to exit, then replaces the app. */
export async function updateStart(bridge: string, req: { home: string; script: string; version: string; waitPid: number }): Promise<{ log: string }> {
  const r = await helperRun(bridge, 'update-start', req);
  if (r.error) throw new Error(r.error);
  return { log: String(r.done.log ?? '') };
}

/** `docker-agent-desktop-bridge version` → its version string, or "unknown". */
export async function helperVersion(bridge: string): Promise<string> {
  try {
    const proc = await spawnHelper(bridge, ['version']);
    let v = 'unknown';
    proc.onLine((line) => {
      try {
        v = (JSON.parse(line) as { version?: string }).version ?? v;
      } catch {
        // ignore
      }
    });
    await proc.exited;
    return v;
  } catch {
    return 'unknown';
  }
}

/** Selection only; the engine loads the original file. */
export async function loadNativeSelection(projectDir: string): Promise<NativeSelection> {
  const text = await readProjectJson(projectDir);
  try { return parseNativeSelection(text ? JSON.parse(text).nativeSelection : null); }
  catch { return { mode: 'auto' }; }
}
export async function saveNativeSelection(projectDir: string, selection: NativeSelection): Promise<void> {
  await updateProjectJson(projectDir, obj => { obj.nativeSelection = selection; });
}

/** Native files the user agreed to load in this folder, with the SHA-256 of the trusted text. */
export async function loadNativeTrust(projectDir: string): Promise<TrustedFile[]> {
  const text = await readProjectJson(projectDir);
  try { return parseTrusted(text ? JSON.parse(text).nativeTrust : null); }
  catch { return []; }
}
export async function saveNativeTrust(projectDir: string, list: TrustedFile[]): Promise<void> {
  await updateProjectJson(projectDir, obj => { obj.nativeTrust = list; });
}

/**
 * The aliases of the user's own docker-agent CLI configuration (`docker-agent alias list --json`
 * through `docker-agent-desktop-bridge aliases`, read-only). The CLI's default configuration folder is used, as when
 * the user runs `docker-agent` in a terminal.
 */
export async function nativeAliases(bridge: string, runtime: string): Promise<NativeAlias[]> {
  const r = await helperRun(bridge, 'aliases', { runtime });
  if (r.error) throw new Error(r.error);
  const list = r.done.aliases;
  return Array.isArray(list) ? list.filter((a): a is NativeAlias => !!a && typeof a.name === 'string' && typeof a.path === 'string' && typeof a.local === 'boolean') : [];
}
