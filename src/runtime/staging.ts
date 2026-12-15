// Stages the agent files the runtime is started on (docs/ARCHITECTURE.md): built-in, then
// DOCKER_AGENT_DESKTOP_HOME/agents, then <folder>/.docker-agent-desktop/agents; a later layer wins for the same name.
import { copyFile, isDirectory, list, mkdirp, move, remove, writeText } from '../platform/fs.ts';
import { isWindows, join } from '../platform/paths.ts';
import { agentNamesOf } from './agent-files.ts';

/** Built-in agents shipped in resources/agents/. */
export const BUILT_IN_AGENTS = ['ai-models', 'architect', 'assistant', 'audit', 'builder', 'infrastructure', 'research', 'spec-kit', 'team'] as const;

export type AgentSource = 'built-in' | 'global' | 'project';
export interface StagedAgent { name: string; source: AgentSource; path: string }
export interface LayerFile { file: string; path: string }

const AGENT_FILE = /^(.+)\.(ya?ml)$/i;

/**
 * Pure merge of the three layers. `files` are file names in each layer folder. On Windows
 * `Assistant.yaml` and `assistant.yaml` are one file in the staged folder, so names are compared
 * without case there (review B5); the later layer wins as for equal names.
 */
export function mergeAgentLayers(layers: { source: AgentSource; files: LayerFile[] }[], ignoreCase = isWindows()): StagedAgent[] {
  const byName = new Map<string, StagedAgent>();
  for (const layer of layers) {
    for (const f of layer.files) {
      const m = AGENT_FILE.exec(f.file);
      if (!m) continue;
      byName.set(ignoreCase ? m[1]!.toLowerCase() : m[1]!, { name: m[1]!, source: layer.source, path: f.path });
    }
  }
  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** The staged agents folder of one window: `projects/<key>/agents-<host pid>` (review B6). */
export const stagedAgentsDir = (projectDir: string, pid: number) => join(projectDir, `agents-${pid}`);

/**
 * Names in `projects/<key>/` to delete at start: staged folders (and unfinished staging copies) of
 * windows that no longer run, and the shared `agents` folder and its copies from before 0.3.3.
 */
export function stagedFoldersToRemove(names: string[], ownPid: number, running: Set<number>): string[] {
  return names.filter((n) => {
    if (n === 'agents' || /^agents\.new-/.test(n)) return true;
    const m = /^agents-(\d+)(\.new-.+)?$/.exec(n);
    if (!m) return false;
    const pid = Number(m[1]);
    return pid !== ownPid && !running.has(pid);
  });
}

/** Process ids from `tasklist /FO CSV /NH` output (second column). */
export function parsePidList(csv: string): Set<number> {
  const out = new Set<number>();
  for (const line of csv.split(/\r?\n/)) {
    const m = /^"[^"]*","(\d+)"/.exec(line);
    if (m) out.add(Number(m[1]));
  }
  return out;
}

export interface SwapOps {
  remove(path: string): Promise<void>;
  move(from: string, to: string): Promise<void>;
  sleep(ms: number): Promise<void>;
}

/**
 * Replaces `target` with the fully staged folder `staged`. Two windows on one folder stage into the
 * same `projects/<key>/agents` at start-up; each builds its own folder first and swaps it in, so
 * neither deletes files the other is writing. A swap that loses the race is retried.
 */
export async function swapIntoPlace(ops: SwapOps, staged: string, target: string, attempts = 5): Promise<void> {
  for (let i = 1; ; i++) {
    try {
      await ops.remove(target);
      await ops.move(staged, target);
      return;
    } catch (e) {
      if (i >= attempts) {
        await ops.remove(staged).catch(() => {});
        throw e;
      }
      await ops.sleep(50 * i);
    }
  }
}

/**
 * Instruction files of the built-in agents (roadmap milestone 14, docs/GENERATIVE-UI.md section 8),
 * shipped in resources/agents/_desktop/ and staged into `<staged folder>/_desktop/` every time, whatever
 * layer wins: the built-in YAML files name them in `instruction_file`, and a customized copy that
 * keeps those lines gets them too. docker-agent skips sub-folders when it lists agents.
 */
export const SHARED_FILES = [
  'assistant.md', 'team-lead.md', 'builder.md', 'coder.md', 'reviewer.md', 'researcher.md', 'tester.md',
  'spec-kit.md', 'implementer.md', 'research-lead.md', 'web-researcher.md', 'fact-checker.md',
  'audit-lead.md', 'audit-architecture.md', 'audit-backend.md', 'audit-frontend.md', 'audit-quality.md', 'audit-reviewer.md',
  'architect.md', 'infrastructure.md', 'ai-models.md', 'model-scout.md', 'lead-rules.md',
  'computer-use.md', 'openui-lang.md', 'presentation.md',
] as const;

/** presentation.md when the generated-interface instructions are off (setting genUi.instructions). */
export const PLAIN_POLICY = 'Answer in plain Markdown.\nDo not write openui-lang blocks.\n';

/** The `_desktop/` files to stage: as shipped, or with the reference empty and the plain policy. */
export async function sharedFiles(fetchText: (path: string) => Promise<string>, instructions: boolean): Promise<{ name: string; text: string }[]> {
  const out: { name: string; text: string }[] = [];
  for (const name of SHARED_FILES) {
    if (!instructions && name === 'openui-lang.md') out.push({ name, text: '' });
    else if (!instructions && name === 'presentation.md') out.push({ name, text: PLAIN_POLICY });
    else out.push({ name, text: await fetchText(`/agents/_desktop/${name}`) });
  }
  return out;
}

/** What staging needs from the file system (the platform's by default; Node's in tests). */
export interface StageOps extends SwapOps {
  isDirectory(path: string): Promise<boolean>;
  list(dir: string): Promise<{ name: string; path: string; isFile: boolean }[]>;
  mkdirp(path: string): Promise<void>;
  writeText(path: string, text: string): Promise<void>;
  copyFile(from: string, to: string): Promise<void>;
  /** A file shipped in resources/ (`/agents/...`). */
  fetchText(path: string): Promise<string>;
}

async function fetchResource(path: string): Promise<string> {
  const r = await fetch(path);
  if (!r.ok) throw new Error(`${path} is missing from this build (HTTP ${r.status})`);
  return r.text();
}

export const fsStageOps: StageOps = {
  remove, move, sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  isDirectory, list, mkdirp, writeText, copyFile, fetchText: fetchResource,
};

async function layerFiles(dir: string, ops: Pick<StageOps, 'isDirectory' | 'list'> = fsStageOps): Promise<LayerFile[]> {
  if (!(await ops.isDirectory(dir))) return [];
  return (await ops.list(dir)).filter((e) => e.isFile).map((e) => ({ file: e.name, path: e.path }));
}

/** Agent names in a layer folder (none when it does not exist). */
export async function layerAgentNames(dir: string): Promise<string[]> {
  return agentNamesOf((await layerFiles(dir)).map((f) => f.file));
}

/** Writes the `_desktop/` files into `dir` (a staged folder, or the agent-check folder). */
export async function writeSharedFiles(dir: string, instructions: boolean, ops: Pick<StageOps, 'mkdirp' | 'writeText' | 'fetchText'> = fsStageOps): Promise<void> {
  await ops.mkdirp(join(dir, '_desktop'));
  for (const f of await sharedFiles(ops.fetchText, instructions)) await ops.writeText(join(dir, '_desktop', f.name), f.text);
}

/**
 * The built-in team file with the chosen model of each member (1.1 M4): `model: auto` under
 * `coder:`, `reviewer:`, `tester:` or `researcher:` becomes the ref. Only the built-in file goes through here,
 * whose layout test/openui-instructions.test.ts pins, so a text replacement keeps every comment; a user's
 * own team file is staged unchanged.
 */
export function withRoleModels(text: string, refs: Partial<Record<string, string>>): string {
  let out = text;
  for (const [role, ref] of Object.entries(refs)) {
    if (!ref || !/^[a-z_-]+$/.test(role)) continue;
    // A JSON string is a valid YAML double-quoted scalar, whatever the ref holds.
    out = out.replace(new RegExp(`\n  ${role}:\n    model: auto\n`), () => `\n  ${role}:\n    model: ${JSON.stringify(ref)}\n`);
  }
  return out;
}

/**
 * Rebuilds stageDir with the winning file of each name as <name>.yaml and the `_desktop/` files
 * (built in a private folder, then swapped into place).
 * Returns where each staged agent came from. projectDir null leaves the folder's own agents out.
 */
export async function stageAgents(
  stageDir: string, globalDir: string, projectDir: string | null,
  opts: { instructions?: boolean; ops?: StageOps; /** The built-in team's members' models. */ roleModels?: Partial<Record<string, string>> } = {},
): Promise<StagedAgent[]> {
  const ops = opts.ops ?? fsStageOps;
  const builtIn: LayerFile[] = BUILT_IN_AGENTS.map((n) => ({ file: `${n}.yaml`, path: `/agents/${n}.yaml` }));
  const merged = mergeAgentLayers([
    { source: 'built-in', files: builtIn },
    { source: 'global', files: await layerFiles(globalDir, ops) },
    { source: 'project', files: projectDir ? await layerFiles(projectDir, ops) : [] },
  ]);
  const staged = `${stageDir}.new-${Math.random().toString(36).slice(2, 10)}`;
  await ops.mkdirp(staged);
  try {
    for (const a of merged) {
      const target = join(staged, `${a.name}.yaml`);
      if (a.source === 'built-in') {
        const text = await ops.fetchText(a.path).catch((e: Error) => {
          throw new Error(`built-in agent ${a.name} is missing from this build (${e.message})`);
        });
        await ops.writeText(target, a.name === 'team' && opts.roleModels ? withRoleModels(text, opts.roleModels) : text);
      } else {
        await ops.copyFile(a.path, target);
      }
    }
    await writeSharedFiles(staged, opts.instructions ?? true, ops);
  } catch (e) {
    // A failed staging run leaves no partial folder behind (review B10).
    await ops.remove(staged).catch(() => {});
    throw e;
  }
  await swapIntoPlace(ops, staged, stageDir);
  return merged;
}
