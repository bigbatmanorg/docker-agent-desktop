// Instruction files (roadmap 0.8 milestone 24, docs/ARCHITECTURE.md): which files the built-in
// agents read, in which order, which are left out as duplicates, and which file a staged rule of
// each layer goes to. Pure; the file system comes in through InstructionFs. The resolved list is
// written to projects/<key>/instructions.json at every runtime start and read on every turn by
// the agents' turn_start hook `docker-agent-desktop-mcp instructions` (bridge/instructions.go).
import { basename, dirname, isWindows, join } from '../platform/paths.ts';

export type LayerId = 'everywhere' | 'desktop' | 'project' | 'desktop-project';

/** The four layers, read in this order: later and closer ones win. */
export const LAYERS: { id: LayerId; label: string; note: string }[] = [
  { id: 'everywhere', label: 'Everywhere', note: 'Your rules for all your coding agents (Claude Code, Codex, Gemini CLI and others read them too).' },
  { id: 'desktop', label: 'Docker Agent everywhere', note: "Docker Agent's own rules for every folder." },
  { id: 'project', label: 'This project', note: 'The repository\'s shared files, the closest found walking up from the folder.' },
  { id: 'desktop-project', label: 'Docker Agent in this project', note: "Docker Agent's own rules for this folder." },
];

export const layerLabel = (id: LayerId) => LAYERS.find((l) => l.id === id)!.label;

/** One possible instruction file. `rel` is relative to the user's home, DOCKER_AGENT_DESKTOP_HOME or the folder. */
export interface SourceDef { id: string; layer: LayerId; rel: string[]; base: 'home' | 'desktop' | 'walk' | 'folder' }

export const SOURCES: SourceDef[] = [
  { id: 'home-agents', layer: 'everywhere', rel: ['AGENTS.md'], base: 'home' },
  { id: 'claude', layer: 'everywhere', rel: ['.claude', 'CLAUDE.md'], base: 'home' },
  { id: 'codex', layer: 'everywhere', rel: ['.codex', 'AGENTS.md'], base: 'home' },
  { id: 'gemini', layer: 'everywhere', rel: ['.gemini', 'GEMINI.md'], base: 'home' },
  { id: 'desktop', layer: 'desktop', rel: ['AGENTS.md'], base: 'desktop' },
  { id: 'project-agents', layer: 'project', rel: ['AGENTS.md'], base: 'walk' },
  { id: 'project-claude', layer: 'project', rel: ['CLAUDE.md'], base: 'walk' },
  { id: 'project-claude-dir', layer: 'project', rel: ['.claude', 'CLAUDE.md'], base: 'walk' },
  { id: 'project-gemini', layer: 'project', rel: ['GEMINI.md'], base: 'walk' },
  { id: 'desktop-project', layer: 'desktop-project', rel: ['.docker-agent-desktop', 'AGENTS.md'], base: 'folder' },
];

/** Docker Agent's own files (layers 2 and 4): Settings can edit them, and they are created on first save. */
export const OWN_SOURCES = new Set(['desktop', 'desktop-project']);

/** What instructions.ts needs from the file system: the size of a file (null: no file), its text. */
export interface InstructionFs {
  size(p: string): Promise<number | null>;
  readText(p: string): Promise<string>;
}

export interface Candidate { id: string; layer: LayerId; path: string; exists: boolean; size: number }

export interface Places { userHome: string; appHome: string; folder: string | null }

const samePath = (a: string, b: string, win: boolean) => (win ? a.toLowerCase() === b.toLowerCase() : a === b);

/** The folders walked for a project file: the folder and its parents, stopping below the user's home. */
export function walkDirs(folder: string, userHome: string, win = isWindows()): string[] {
  const out: string[] = [];
  let dir = folder;
  for (;;) {
    if (userHome && samePath(dir, userHome, win)) break;
    out.push(dir);
    const up = dirname(dir);
    if (samePath(up, dir, win)) break;
    dir = up;
  }
  return out;
}

/** Every source with its path (the closest existing match for project files) and whether it exists. */
export async function findCandidates(p: Places, fs: InstructionFs, win = isWindows()): Promise<Candidate[]> {
  const out: Candidate[] = [];
  for (const s of SOURCES) {
    if ((s.base === 'walk' || s.base === 'folder') && !p.folder) continue;
    if (s.base === 'home' && !p.userHome) continue;
    if (s.base === 'walk') {
      let found: Candidate | null = null;
      for (const dir of walkDirs(p.folder!, p.userHome, win)) {
        const path = join(dir, ...s.rel);
        const size = await fs.size(path);
        if (size !== null) {
          found = { id: s.id, layer: s.layer, path, exists: true, size };
          break;
        }
      }
      out.push(found ?? { id: s.id, layer: s.layer, path: join(p.folder!, ...s.rel), exists: false, size: 0 });
      continue;
    }
    const base = s.base === 'home' ? p.userHome : s.base === 'desktop' ? p.appHome : p.folder!;
    const path = join(base, ...s.rel);
    const size = await fs.size(path);
    out.push({ id: s.id, layer: s.layer, path, exists: size !== null, size: size ?? 0 });
  }
  return out;
}

export type EntryState = 'loaded' | 'off' | 'missing' | 'duplicate';
export interface StackEntry extends Candidate { state: EntryState; note: string }

/** The text compared for duplicates: CRLF as LF, runs of white space as one space (as the hook does). */
export const normText = (s: string) => s.replace(/\r\n/g, '\n').split(/\s+/).filter(Boolean).join(' ');

/** `@AGENTS.md`-style import lines (Claude Code); Docker Agent does not expand them. */
const IMPORT = /^@(\S+)$/;

/** The files a CLAUDE.md made only of imports points to, or null when it has other text. */
export function importOnly(text: string, dir: string): string[] | null {
  const lines = text.replace(/\r\n/g, '\n').split('\n').map((l) => l.trim()).filter((l) => l && !/^<!--.*-->$/.test(l));
  if (!lines.length) return null;
  const out: string[] = [];
  for (const l of lines) {
    const m = IMPORT.exec(l);
    if (!m) return null;
    const target = m[1]!;
    out.push(/^([a-zA-Z]:)?[\\/]/.test(target) ? target : join(dir, target));
  }
  return out;
}

/** Too large for the hook to load (bridge/instructions.go instrMaxFile). */
export const MAX_FILE = 128 * 1024;

/**
 * The stack in reading order with each entry's state. A file is left out when switched off,
 * missing, too large, the same file or the same text as an earlier loaded one, or a CLAUDE.md
 * made only of imports of files already loaded. A source is on unless `switches[id] === false`.
 */
export async function resolveStack(cands: Candidate[], switches: Record<string, boolean>, fs: InstructionFs, win = isWindows()): Promise<StackEntry[]> {
  const loaded: { path: string; norm: string }[] = [];
  const out: StackEntry[] = [];
  for (const c of cands) {
    if (switches[c.id] === false) {
      out.push({ ...c, state: 'off', note: 'switched off' });
      continue;
    }
    if (!c.exists) {
      out.push({ ...c, state: 'missing', note: 'no file' });
      continue;
    }
    if (c.size > MAX_FILE) {
      out.push({ ...c, state: 'missing', note: `larger than ${MAX_FILE / 1024} KiB, not loaded` });
      continue;
    }
    const same = loaded.find((l) => samePath(l.path, c.path, win));
    if (same) {
      out.push({ ...c, state: 'duplicate', note: `same file as ${same.path}` });
      continue;
    }
    let text: string;
    try {
      text = await fs.readText(c.path);
    } catch {
      out.push({ ...c, state: 'missing', note: 'cannot be read' });
      continue;
    }
    const norm = normText(text);
    if (!norm) {
      out.push({ ...c, state: 'missing', note: 'empty' });
      continue;
    }
    const twin = loaded.find((l) => l.norm === norm);
    if (twin) {
      out.push({ ...c, state: 'duplicate', note: `same text as ${twin.path}` });
      continue;
    }
    const imports = basename(c.path) === 'CLAUDE.md' ? importOnly(text, dirname(c.path)) : null;
    if (imports && imports.every((i) => loaded.some((l) => samePath(l.path, i, win)))) {
      out.push({ ...c, state: 'duplicate', note: `only imports ${imports.join(', ')}` });
      continue;
    }
    loaded.push({ path: c.path, norm });
    out.push({ ...c, state: 'loaded', note: '' });
  }
  return out;
}

/** projects/<key>/instructions.json, read by `docker-agent-desktop-mcp instructions` on every turn. */
export interface InstructionList { files: { id: string; layer: string; path: string }[]; record: string }

export function instructionList(stack: StackEntry[], record: string): InstructionList {
  return { files: stack.filter((e) => e.state === 'loaded').map((e) => ({ id: e.id, layer: layerLabel(e.layer), path: e.path })), record };
}

/** What the hook loaded on the last turn (projects/<key>/instructions-loaded.json). */
export interface LoadedRecord { at: string; loaded: { id: string; path: string }[]; skipped: { id: string; path: string; reason: string }[] }

export function parseLoadedRecord(text: string | null): LoadedRecord | null {
  if (!text) return null;
  try {
    const v = JSON.parse(text) as Partial<LoadedRecord>;
    const items = (x: unknown) => (Array.isArray(x) ? x.filter((i) => i && typeof i.path === 'string' && typeof i.id === 'string') : []);
    return { at: typeof v.at === 'string' ? v.at : '', loaded: items(v.loaded), skipped: items(v.skipped).map((s) => ({ ...s, reason: String(s.reason ?? '') })) };
  } catch {
    return null;
  }
}

/** settings.json `instructionSources`: source id -> on/off; unknown ids and non-booleans are dropped. */
export function parseInstructionSources(v: unknown): Record<string, boolean> {
  const o = v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  const ids = new Set(SOURCES.map((s) => s.id));
  return Object.fromEntries(Object.entries(o).filter(([k, x]) => ids.has(k) && typeof x === 'boolean')) as Record<string, boolean>;
}

/**
 * The file a rule staged for a layer is appended to: Docker Agent's own file for layers 2 and 4; for the
 * shared layers the first existing switched-on file (AGENTS.md first), else a new AGENTS.md.
 */
export function targetFor(layer: LayerId, stack: StackEntry[], p: Places): string | null {
  if (layer === 'desktop') return join(p.appHome, 'AGENTS.md');
  if (layer === 'desktop-project') return p.folder ? join(p.folder, '.docker-agent-desktop', 'AGENTS.md') : null;
  const usable = stack.find((e) => e.layer === layer && e.exists && e.state !== 'off');
  if (usable) return usable.path;
  if (layer === 'everywhere') return p.userHome ? join(p.userHome, 'AGENTS.md') : null;
  return p.folder ? join(p.folder, 'AGENTS.md') : null;
}

export const DOCKER_AGENT_DESKTOP_MARK = '<!-- added by Docker Agent -->';

/** The file after appending a rule; shared files (layers 1 and 3) get a marked section. */
export function appendRule(before: string | null, rule: string, layer: LayerId): string {
  const shared = layer === 'everywhere' || layer === 'project';
  const text = rule.replace(/\r\n/g, '\n').trim();
  const crlf = !!before && before.includes('\r\n');
  let head = before ?? '';
  if (head && !head.endsWith('\n')) head += crlf ? '\r\n' : '\n';
  const gap = head ? (crlf ? '\r\n' : '\n') : '';
  const body = (shared ? `${DOCKER_AGENT_DESKTOP_MARK}\n${text}\n` : `${text}\n`);
  return head + gap + (crlf ? body.replace(/\n/g, '\r\n') : body);
}

/**
 * Whether every running folder's hook already loads this file, so that an edit reaches the next
 * turn without a restart. A new file, or one left out at the last start (empty, a copy), needs one.
 */
export function loadedEverywhere(path: string, stacks: StackEntry[][], win = isWindows()): boolean {
  return stacks.length > 0 && stacks.every((s) => s.some((e) => e.state === 'loaded' && samePath(e.path, path, win)));
}
