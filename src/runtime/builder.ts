// The builder agent's side in the window (roadmap 0.8 milestones 16 and 17, architecture section
// 5): the configuration file its MCP server (`docker-agent-desktop-mcp agent-tools`) reads, the staged changes it
// leaves in projects/<key>/builder-<host pid>/, and Apply / Discard. Every target path is computed
// here from kind, layer and name; nothing in the manifest is used as a path.
import { exists, isDirectory, list, mkdirp, move, readText, remove, writeText } from '../platform/fs.ts';
import { filesystem } from '@neutralinojs/lib';
import { join } from '../platform/paths.ts';
import { appendRule, LAYERS, type LayerId } from './instructions.ts';
import type { AgentSource, StagedAgent } from './staging.ts';

const isLayer = (l: unknown): l is LayerId => LAYERS.some((x) => x.id === l);
const RULE = /^rule-[0-9a-f]{8}$/;

/**
 * Moves a staged rule to another layer (the Apply card's choice, milestone 24): rewrites its entry
 * in manifest.json. Returns false when the rule or the layer is unknown.
 */
export async function setRuleLayer(pendingDir: string, name: string, layer: string, fs: BuilderFs = platformBuilderFs): Promise<boolean> {
  const mf = join(pendingDir, 'manifest.json');
  if (!isLayer(layer) || !(await fs.exists(mf))) return false;
  const raw = JSON.parse(await fs.readText(mf)) as { changes?: { kind?: string; name?: string; layer?: string }[] };
  const c = raw.changes?.find((x) => x.kind === 'instruction' && x.name === name);
  if (!c) return false;
  c.layer = layer;
  await fs.writeText(mf, JSON.stringify(raw, null, 2));
  return true;
}

export interface PendingChange {
  /** skill-folder (1.1 M5): a whole skill folder, staged as a copied tree in files/<file>/. */
  kind: 'agent' | 'skill' | 'skill-folder' | 'tool' | 'group' | 'instruction';
  name: string;
  layer?: string;
  group?: string;
  delete?: boolean;
  file?: string;
  summary?: string;
}
export interface PendingSecret { name: string; purpose: string }
export interface PendingManifest { changes: PendingChange[]; secrets: PendingSecret[] }

/** One staged change, ready to show and apply. */
export interface PendingItem {
  change: PendingChange;
  /** Where Apply writes (or deletes). */
  target: string;
  /** The current text of the target, or null when it does not exist. */
  before: string | null;
  /** The new text, or null for a deletion. For a skill folder: its SKILL.md. */
  after: string | null;
  /** A skill folder (1.1 M5): the staged tree to copy, and its files relative to it (with /). */
  tree?: { dir: string; files: string[] };
}

export interface PendingState { items: PendingItem[]; secrets: PendingSecret[]; problems: string[] }

/** What builder.ts needs from the file system (the platform's by default; Node's in tests). */
export interface BuilderFs {
  exists(p: string): Promise<boolean>;
  readText(p: string): Promise<string>;
  writeText(p: string, t: string): Promise<void>;
  mkdirp(p: string): Promise<void>;
  remove(p: string): Promise<void>;
  isDirectory(p: string): Promise<boolean>;
  list(p: string): Promise<{ name: string; path: string; isFile: boolean; isDirectory: boolean }[]>;
  /** Copies a folder with its content to a path that does not exist yet. */
  copyTree(from: string, to: string): Promise<void>;
  /** Renames a file or folder (same file system). */
  move(from: string, to: string): Promise<void>;
}
export const platformBuilderFs: BuilderFs = {
  exists, readText, writeText, mkdirp, remove, isDirectory, list, move,
  copyTree: async (from, to) => { await filesystem.copy(from, to, { recursive: true, overwrite: false, skip: false }); },
};

export const builderDir = (projectDir: string, pid: number) => join(projectDir, `builder-${pid}`);
export const builderConfigPath = (dir: string) => join(dir, 'config.json');
export const pendingDirOf = (dir: string) => join(dir, 'pending');

const AGENT = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const SKILL = /^[a-z0-9][a-z0-9-]{0,63}$/;
const SECRET = /^[A-Z][A-Z0-9_]{1,63}$/;

/** Where the user's files of one folder live, for computing targets. */
export interface BuilderPlaces {
  home: string;
  folder: string;
  /** The user's home folder (skills in ~/.agents/skills), or '' when unknown. */
  userHome: string;
  /** The staged agents with the layer and file they came from. */
  staged: Pick<StagedAgent, 'name' | 'source' | 'path'>[];
  /** The file a rule of each instruction layer is appended to (milestone 24), from the folder's stack. */
  instructionTargets?: Partial<Record<LayerId, string | null>>;
}

/** The file a change writes or deletes, or an error text when the change is not acceptable. */
export function targetOf(c: PendingChange, p: BuilderPlaces): string | { error: string } {
  switch (c.kind) {
    case 'agent': {
      if (!AGENT.test(c.name)) return { error: `agent name “${c.name}” is not valid` };
      if (c.layer !== 'global' && c.layer !== 'project') return { error: `agent ${c.name}: unknown layer` };
      const own = p.staged.find((a) => a.name === c.name && a.source === (c.layer as AgentSource));
      if (own) return own.path; // keeps an existing .yml name
      return c.layer === 'global' ? join(p.home, 'agents', `${c.name}.yaml`) : join(p.folder, '.docker-agent-desktop', 'agents', `${c.name}.yaml`);
    }
    case 'skill':
      if (!SKILL.test(c.name)) return { error: `skill name “${c.name}” is not valid` };
      if (c.layer === 'folder') return join(p.folder, '.agents', 'skills', c.name, 'SKILL.md');
      if (c.layer === 'user' && p.userHome) return join(p.userHome, '.agents', 'skills', c.name, 'SKILL.md');
      return { error: `skill ${c.name}: unknown location` };
    case 'skill-folder':
      if (!SKILL.test(c.name)) return { error: `skill name “${c.name}” is not valid` };
      if (c.layer === 'folder') return join(p.folder, '.agents', 'skills', c.name);
      if (c.layer === 'user' && p.userHome) return join(p.userHome, '.agents', 'skills', c.name);
      return { error: `skill ${c.name}: unknown location` };
    // Legacy script tools ran Python written by the builder. They are no longer a feature: a staged
    // change of this kind (left over from Docker Agent 0.8) is reported and never written.
    case 'tool':
      return { error: `tool “${c.group ?? ''}/${c.name}”: script tools are no longer supported; this change is not applied` };
    case 'group':
      return { error: `tool group “${c.name}”: script tools are no longer supported; this change is not applied` };
    case 'instruction': {
      if (!RULE.test(c.name)) return { error: `rule name “${c.name}” is not valid` };
      const t = isLayer(c.layer) ? p.instructionTargets?.[c.layer] : undefined;
      return t ? t : { error: `rule ${c.name}: no instruction file for “${c.layer ?? ''}”` };
    }
  }
  return { error: 'unknown kind of change' };
}

/** Parses manifest.json; anything malformed is dropped. */
export function parseManifest(text: string): PendingManifest {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { changes: [], secrets: [] };
  }
  const o = (raw ?? {}) as { changes?: unknown; secrets?: unknown };
  const changes = Array.isArray(o.changes) ? o.changes.filter((c): c is PendingChange => {
    const x = c as PendingChange;
    return !!x && ['agent', 'skill', 'skill-folder', 'tool', 'group', 'instruction'].includes(x.kind) && typeof x.name === 'string' && (x.file === undefined || (/^[A-Za-z0-9_.-]+$/.test(x.file) && x.file !== '.' && x.file !== '..'));
  }) : [];
  const secrets = Array.isArray(o.secrets) ? o.secrets.filter((s): s is PendingSecret => {
    const x = s as PendingSecret;
    return !!x && typeof x.name === 'string' && SECRET.test(x.name) && typeof x.purpose === 'string';
  }) : [];
  return { changes, secrets };
}

/** Reads the staged changes of one builder folder with the current and new text of each target. */
export async function readPending(pendingDir: string, places: BuilderPlaces, fs: BuilderFs = platformBuilderFs): Promise<PendingState> {
  const mf = join(pendingDir, 'manifest.json');
  if (!(await fs.exists(mf))) return { items: [], secrets: [], problems: [] };
  const m = parseManifest(await fs.readText(mf));
  const items: PendingItem[] = [];
  const problems: string[] = [];
  // Rules appended to one file build on each other: the next one starts from the previous result.
  const appended = new Map<string, string>();
  for (const change of m.changes) {
    const target = targetOf(change, places);
    if (typeof target !== 'string') {
      problems.push(target.error);
      continue;
    }
    if (change.kind === 'skill-folder') {
      const item = await readSkillFolder(pendingDir, change, target, fs);
      if (typeof item === 'string') problems.push(item);
      else items.push(item);
      continue;
    }
    const before = appended.has(target) ? appended.get(target)! : (await fs.exists(target)) ? await fs.readText(target) : null;
    let after: string | null = null;
    if (!change.delete) {
      if (!change.file || !(await fs.exists(join(pendingDir, 'files', change.file)))) {
        problems.push(`${change.kind} ${change.name}: the staged text is missing`);
        continue;
      }
      after = await fs.readText(join(pendingDir, 'files', change.file));
      if (change.kind === 'instruction') {
        after = appendRule(before, after, change.layer as LayerId);
        appended.set(target, after);
      }
    }
    if (change.delete && before === null) continue; // already gone
    items.push({ change, target, before, after });
  }
  return { items, secrets: m.secrets, problems };
}

/** The files of a staged tree, relative to it with /, sorted. */
async function treeFiles(dir: string, fs: BuilderFs, prefix = ''): Promise<string[]> {
  const out: string[] = [];
  for (const e of await fs.list(dir)) {
    if (e.isDirectory) out.push(...(await treeFiles(e.path, fs, `${prefix}${e.name}/`)));
    else if (e.isFile) out.push(`${prefix}${e.name}`);
  }
  return out.sort();
}

/** A staged skill folder as an item, or the reason it cannot be applied. */
async function readSkillFolder(pendingDir: string, change: PendingChange, target: string, fs: BuilderFs): Promise<PendingItem | string> {
  const dir = change.file && !change.delete ? join(pendingDir, 'files', change.file) : '';
  if (!dir || !(await fs.isDirectory(dir))) return `skill ${change.name}: the staged folder is missing`;
  if (await fs.exists(target)) return `skill ${change.name}: ${target} already exists; this folder is not applied`;
  const files = await treeFiles(dir, fs);
  if (!files.includes('SKILL.md')) return `skill ${change.name}: the staged folder has no SKILL.md`;
  return { change, target, before: null, after: await fs.readText(join(dir, 'SKILL.md')), tree: { dir, files } };
}

/** Empties the staged changes (Discard, and after Apply). */
export async function clearPending(pendingDir: string, fs: BuilderFs = platformBuilderFs): Promise<void> {
  await fs.remove(pendingDir).catch(() => {});
}

/** The parent folder of a path (either separator). */
const parentOf = (p: string) => p.replace(/[\\/][^\\/]*$/, '');

/**
 * Writes every item (deletes for deletions) and returns how to undo it. The caller restarts the
 * runtime and calls the undo when docker-agent rejects a changed agent file.
 */
export async function applyItems(items: PendingItem[], fs: BuilderFs = platformBuilderFs): Promise<() => Promise<void>> {
  const done: PendingItem[] = [];
  const undo = async () => {
    for (const it of [...done].reverse()) {
      if (it.before === null) await fs.remove(it.target).catch(() => {});
      else await fs.writeText(it.target, it.before);
    }
  };
  try {
    for (const it of items) {
      if (it.tree) {
        // A skill folder: copied next to the target, then renamed into place in one step, so the
        // skill never appears half written. Nothing in it is run.
        if (await fs.exists(it.target)) throw new Error(`${it.target} already exists`);
        await fs.mkdirp(parentOf(it.target));
        const tmp = `${it.target}.new-${Math.random().toString(36).slice(2, 10)}`;
        try {
          await fs.copyTree(it.tree.dir, tmp);
          await fs.move(tmp, it.target);
        } catch (e) {
          await fs.remove(tmp).catch(() => {});
          throw e;
        }
      } else if (it.after === null) {
        await fs.remove(it.target);
      } else {
        await fs.mkdirp(parentOf(it.target));
        await fs.writeText(it.target, it.after);
      }
      done.push(it);
    }
  } catch (e) {
    await undo();
    throw e;
  }
  return undo;
}

/** The file DOCKER_AGENT_DESKTOP_BUILDER_CONFIG names (read by bridge/agenttools.go `builderConfig`). */
export interface BuilderConfig {
  home: string;
  folder: string;
  projectDir: string;
  agentsDir: string;
  pendingDir: string;
  sessionDb: string;
  userHome: string;
  projectAgents: string;
  layers: Record<string, { source: AgentSource; path: string }>;
  engine: { runtime: string; configDir: string; dataDir: string; cacheDir: string; envFile: string; env: Record<string, string> };
}

export function builderConfig(o: {
  home: string; folder: string; projectDir: string; agentsDir: string; dir: string; userHome: string;
  projectAgents: string | null; staged: StagedAgent[]; runtime: string; envFile: string; env: Record<string, string>;
  /** The engine configuration folder when it is not DOCKER_AGENT_DESKTOP_HOME/engine/config (the shared CLI one). */
  configDir?: string;
}): BuilderConfig {
  return {
    home: o.home, folder: o.folder, projectDir: o.projectDir, agentsDir: o.agentsDir,
    pendingDir: pendingDirOf(o.dir), sessionDb: join(o.projectDir, 'sessions.db'), userHome: o.userHome,
    projectAgents: o.projectAgents ?? 'unset',
    layers: Object.fromEntries(o.staged.map((a) => [a.name, { source: a.source, path: a.path }])),
    engine: {
      runtime: o.runtime, configDir: o.configDir ?? join(o.home, 'engine', 'config'), dataDir: join(o.home, 'engine', 'data'),
      cacheDir: join(o.home, 'engine', 'cache'), envFile: o.envFile, env: o.env,
    },
  };
}

/**
 * The environment every runtime start adds for Docker Agent's MCP servers: the docker-agent-desktop-mcp folder (and the
 * pinned tools' folders) for PATH and the builder's config.
 */
export function mcpEnv(o: { mcpDirs: string[]; builderConfig: string; pathSep: string }): Record<string, string> {
  return {
    DOCKER_AGENT_DESKTOP_MCP_DIR: o.mcpDirs.join(o.pathSep),
    DOCKER_AGENT_DESKTOP_BUILDER_CONFIG: o.builderConfig,
  };
}

/** Writes the builder's configuration file. */
export async function writeBuilderConfig(dir: string, cfg: BuilderConfig, fs: BuilderFs = platformBuilderFs): Promise<string> {
  await fs.mkdirp(dir);
  const p = builderConfigPath(dir);
  await fs.writeText(p, JSON.stringify(cfg, null, 2) + '\n');
  return p;
}

/** builder-<pid> folders of windows that no longer run (like agents-<pid>). */
export function builderFoldersToRemove(names: string[], ownPid: number, running: Set<number>): string[] {
  return names.filter((n) => {
    const m = /^builder-(\d+)$/.exec(n);
    return !!m && Number(m[1]) !== ownPid && !running.has(Number(m[1]));
  });
}

/** Line-based diff for the Apply card: ' ', '+' or '-' and the line. Small files only. */
export function lineDiff(before: string | null, after: string | null): { op: ' ' | '+' | '-'; text: string }[] {
  const a = before === null ? [] : before.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n');
  const b = after === null ? [] : after.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n');
  if (a.length * b.length > 4_000_000) return [...a.map((t) => ({ op: '-' as const, text: t })), ...b.map((t) => ({ op: '+' as const, text: t }))];
  // Longest common subsequence table.
  const dp: number[][] = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) dp[i]![j] = a[i] === b[j] ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
  const out: { op: ' ' | '+' | '-'; text: string }[] = [];
  let i = 0, j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { out.push({ op: ' ', text: a[i]! }); i++; j++; }
    else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) out.push({ op: '-', text: a[i++]! });
    else out.push({ op: '+', text: b[j++]! });
  }
  while (i < a.length) out.push({ op: '-', text: a[i++]! });
  while (j < b.length) out.push({ op: '+', text: b[j++]! });
  return out;
}

/** Whether the manifest file changed since `since` was read (cheap poll after a turn). */
export async function pendingExists(pendingDir: string, fs: BuilderFs = platformBuilderFs): Promise<boolean> {
  return fs.exists(join(pendingDir, 'manifest.json'));
}

