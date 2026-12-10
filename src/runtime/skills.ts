// Skills of an agent (roadmap 0.5 milestone 12): `docker-agent debug skills --json` output, the
// SKILL.md frontmatter as docker-agent reads it, which reported paths Docker Agent may edit, a new skill's
// file, and the skill tools seen in open chats. Facts (docs/DOCKER-AGENT-FACTS.md "Skills"): local
// skills are found in ~/.codex/skills and ~/.agents/skills (any depth), ~/.claude/skills and the
// folder's .claude/skills (one level), and .github/skills and .agents/skills of the folder and its
// parents (one level); remote skills are cached under the engine's cache folder.

import type { TimelineItem } from '../client/reducer.ts';
import { relPath } from './files.ts';
import { dirname, isWindows, join } from '../platform/paths.ts';

export interface SkillInfo { name: string; description: string; forked: boolean; path?: string }
export interface AgentSkills { agent: string; skills: SkillInfo[] }

/** Parses `debug skills --json` output (an array, or null when there are no agents). */
export function parseSkills(json: string): AgentSkills[] {
  const v = JSON.parse(json.trim() || 'null') as AgentSkills[] | null;
  return (v ?? []).map((a) => ({ agent: a.agent, skills: a.skills ?? [] }));
}

export interface Frontmatter {
  /** Top-level keys in file order; indented lines continue the key before them. Unknown keys are kept. */
  entries: [string, string][];
  body: string;
  /** False when the file has no frontmatter block (docker-agent then ignores it). */
  found: boolean;
}

const unquote = (v: string) => (v.length >= 2 && ((v[0] === '"' && v.endsWith('"')) || (v[0] === "'" && v.endsWith("'"))) ? v.slice(1, -1) : v);

/** As upstream pkg/skills/frontmatter.go: "---\n" first, the block ends at "\n---\n", keys split at the first ": ". */
export function splitFrontmatter(text: string): Frontmatter {
  const content = text.replace(/\r\n?/g, '\n');
  if (!content.startsWith('---\n')) return { entries: [], body: content, found: false };
  const padded = `\n${content.slice(4)}\n`;
  const end = padded.indexOf('\n---\n');
  if (end < 0) return { entries: [], body: content, found: false };
  const entries: [string, string][] = [];
  for (const line of padded.slice(1, end).split('\n')) {
    if (line !== '' && (line[0] === ' ' || line[0] === '\t')) {
      const last = entries.at(-1);
      if (last) last[1] = last[1] ? `${last[1]}\n${line.trim()}` : line.trim();
      continue;
    }
    const i = line.indexOf(': ');
    if (i > 0) entries.push([line.slice(0, i), unquote(line.slice(i + 2))]);
    else if (line.endsWith(':') && line.length > 1) entries.push([line.slice(0, -1), '']);
  }
  return { entries, body: padded.slice(end + 5).replace(/\n$/, ''), found: true };
}

/** The `skills` field of an agent in GET /api/agents/:id: false, true (local), or a list. */
export type SkillsField = boolean | (string | { name?: string; description?: string; context?: string })[] | undefined;

export interface SkillsUse { enabled: boolean; sources: string[]; include: string[]; inline: string[] }

/** What the resolved config says about an agent's skills (upstream SkillsConfig.marshalValue). */
export function skillsUse(field: SkillsField): SkillsUse {
  if (field === true) return { enabled: true, sources: ['local'], include: [], inline: [] };
  if (!Array.isArray(field)) return { enabled: false, sources: [], include: [], inline: [] };
  const sources: string[] = [];
  const include: string[] = [];
  const inline: string[] = [];
  for (const item of field) {
    if (typeof item === 'object' && item) inline.push(item.name ?? '?');
    else if (item === 'local' || /^https?:\/\//.test(String(item))) sources.push(String(item));
    else include.push(String(item));
  }
  if (!sources.length && include.length) sources.push('local');
  return { enabled: sources.length > 0 || inline.length > 0, sources, include, inline };
}

export type SkillScope = 'project' | 'global' | 'remote' | 'inline' | 'other';
export interface SkillRoot { dir: string; scope: 'project' | 'global'; recursive: boolean }

/** Every folder of `folder` up to its root, the folder first. */
function ancestors(folder: string): string[] {
  const out = [folder];
  for (let d = dirname(folder); d !== out.at(-1) && d !== '.'; d = dirname(d)) out.push(d);
  return out;
}

/** The local skill folders docker-agent searches for a chat in `folder` (home ones first). */
export function skillRoots(folder: string, home: string): SkillRoot[] {
  const roots: SkillRoot[] = [];
  if (home) {
    roots.push({ dir: join(home, '.codex', 'skills'), scope: 'global', recursive: true });
    roots.push({ dir: join(home, '.claude', 'skills'), scope: 'global', recursive: false });
    roots.push({ dir: join(home, '.agents', 'skills'), scope: 'global', recursive: true });
  }
  roots.push({ dir: join(folder, '.claude', 'skills'), scope: 'project', recursive: false });
  for (const a of ancestors(folder)) {
    for (const sub of ['.agents', '.github']) {
      const dir = join(a, sub, 'skills');
      if (!roots.some((r) => relPath(r.dir, dir) === '')) roots.push({ dir, scope: 'project', recursive: false });
    }
  }
  return roots;
}

const SKILL_FILE = 'SKILL.md';

/**
 * Where a reported SKILL.md lives: the local root it belongs to (then Docker Agent may edit it), the
 * engine's cache (a remote skill: read-only), an inline skill (no path) or somewhere else.
 */
export function skillScope(path: string | undefined, roots: SkillRoot[], cacheDir: string): { scope: SkillScope; root: SkillRoot | null } {
  if (!path) return { scope: 'inline', root: null };
  if (relPath(cacheDir, path) !== null) return { scope: 'remote', root: null };
  for (const r of roots) {
    const rel = relPath(r.dir, path);
    if (rel === null) continue;
    const segs = rel.split('/');
    if (segs.at(-1) !== SKILL_FILE || segs.length < 2 || (!r.recursive && segs.length !== 2)) continue;
    if (segs.slice(0, -1).some((s) => s.startsWith('.'))) continue;
    return { scope: r.scope, root: r };
  }
  return { scope: 'other', root: null };
}

export const SKILL_NAME = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,63}$/;
const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?$/i;

/** What is wrong with a new skill's name and description, or null. */
export function newSkillProblem(name: string, description: string, taken: string[]): string | null {
  if (!SKILL_NAME.test(name) || name.endsWith('.') || WINDOWS_RESERVED.test(name)) return 'The name starts with a letter, digit or _ and has only letters, digits, ., - and _ (64 at most).';
  if (taken.includes(name)) return `There is already a skill named ${name}.`;
  if (!description.trim()) return 'Give a description: the model reads it to decide when the skill applies.';
  if (/[\r\n]/.test(description)) return 'The description is one line.';
  return null;
}

/** A new SKILL.md; the folder name is the skill name. */
export function newSkillFile(name: string, description: string): string {
  return `---\nname: ${name}\ndescription: ${description.trim()}\n---\n\n# ${name}\n\nDescribe when and how the agent uses this skill.\n`;
}

/** The SKILL.md path of a new skill in a root. */
export const newSkillPath = (root: string, name: string) => join(root, name, SKILL_FILE);

/** Text edited with "\n" line ends, written back with the file's own line ends. */
export function withLineEnds(text: string, crlf: boolean): string {
  const lf = text.replace(/\r\n?/g, '\n');
  return crlf ? lf.replace(/\n/g, '\r\n') : lf;
}

/** The skills toolset's tools (upstream pkg/tools/builtin/skills/skills.go). */
export const SKILL_TOOLS: Record<string, 'read' | 'file' | 'fork'> = { read_skill: 'read', read_skill_file: 'file', run_skill: 'fork' };

export interface SkillUse { id: string; chat: string; skill: string; how: 'read' | 'file' | 'fork'; detail: string | null; status: string; agent: string | null; at: number }

/** Calls of the skill tools in the timelines of open chats, newest first. */
export function skillUses(chats: { id: string; items: TimelineItem[] }[]): SkillUse[] {
  const out: SkillUse[] = [];
  const seen = new Set<string>();
  for (const c of chats) {
    for (const it of c.items) {
      if (it.kind !== 'tool' || !(it.name in SKILL_TOOLS) || (it.category && it.category !== 'skills')) continue;
      const how = SKILL_TOOLS[it.name]!;
      const a = (it.args && typeof it.args === 'object' ? it.args : {}) as Record<string, unknown>;
      const skill = typeof (how === 'file' ? a.skill_name : a.name) === 'string' ? String(how === 'file' ? a.skill_name : a.name) : '';
      if (!skill) continue;
      const key = `${c.id}\u0000${it.toolCallId}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const detail = how === 'file' ? a.path : how === 'fork' ? a.task : null;
      out.push({ id: it.id, chat: c.id, skill, how, detail: typeof detail === 'string' ? detail : null, status: it.status, agent: it.agent, at: it.receivedAt });
    }
  }
  return out.sort((x, y) => y.at - x.at);
}

export const homeVar = () => (isWindows() ? 'USERPROFILE' : 'HOME');
