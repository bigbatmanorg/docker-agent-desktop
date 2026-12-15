// One Docker Agent for this app and the command line (decided by the user on 2026-12-15): what Docker
// Agent Desktop puts into the CLI's own configuration (~/.config/cagent), as pure text operations.
//
// The CLI's config.yaml belongs to the user. An entry is written only when it is missing or still what
// this app wrote last (the record in DOCKER_AGENT_DESKTOP_HOME/engine/cli-share.json); everything else
// in the file, comments included, stays as it is. The CLI writes the file too (`alias add`) and then
// changes quotes and order, so entries are compared by their values, not by their text.
import { isWindows, join } from '../platform/paths.ts';
import { envNames, removeEnvLine, setEnvLine } from './secrets.ts';

type Node = string | { [key: string]: Node };
const KEY = /^( *)("(?:[^"\\]|\\.)*"|'[^']*'|[^\s#:"'{[\]}&*!|>%@`-][^:#]*?|-?[A-Za-z0-9][^:#]*?):(?: +(.*)|)$/;

function scalar(raw: string): string | null {
  const v = raw.trim();
  if (v.startsWith('"')) {
    const m = /^("(?:[^"\\]|\\.)*")(?:\s+#.*)?$/.exec(v);
    if (!m) return null;
    try { return JSON.parse(m[1]!) as string; } catch { return null; }
  }
  if (v.startsWith("'")) {
    const m = /^'((?:[^']|'')*)'(?:\s+#.*)?$/.exec(v);
    return m ? m[1]!.replace(/''/g, "'") : null;
  }
  // Lists, flow collections, anchors, tags and block scalars are not read here.
  if (/^[[{&*!|>%@`]/.test(v)) return null;
  return v.replace(/\s+#.*$/, '');
}

const blank = (l: string) => !l.trim() || l.trim().startsWith('#');
const indentOf = (l: string) => l.length - l.trimStart().length;

/** A block mapping of scalars and mappings, or null when it holds anything else. */
export function parseBlock(lines: string[]): { [key: string]: Node } | null {
  const out: { [key: string]: Node } = {};
  const body = lines.filter((l) => !blank(l));
  const indent = body.length ? indentOf(body[0]!) : 0;
  for (let i = 0; i < body.length; i++) {
    const m = KEY.exec(body[i]!);
    if (!m || m[1]!.length !== indent) return null;
    const key = scalar(m[2]!);
    if (key === null) return null;
    const rest = (m[3] ?? '').trim();
    if (rest && !rest.startsWith('#')) {
      const v = scalar(rest);
      if (v === null) return null;
      out[key] = v;
      continue;
    }
    let j = i + 1;
    while (j < body.length && indentOf(body[j]!) > indent) j++;
    const child = j > i + 1 ? parseBlock(body.slice(i + 1, j)) : '';
    if (child === null) return null;
    out[key] = child;
    i = j - 1;
  }
  return out;
}

const canonical = (n: Node): string => (typeof n === 'string' ? JSON.stringify(n) : `{${Object.keys(n).sort().map((k) => `${JSON.stringify(k)}:${canonical(n[k]!)}`).join(',')}}`);

interface Section { /** index of the `key:` line, or -1 */ at: number; end: number; entries: Map<string, { from: number; to: number; value: string | null }> }

/** The entries of a top-level block mapping, each with its lines and its canonical value (null: not readable here). */
function section(lines: string[], key: string): Section {
  const at = lines.findIndex((l) => new RegExp(`^${key}:(\\s|$)`).test(l));
  const s: Section = { at, end: at + 1, entries: new Map() };
  if (at < 0) return s;
  const rest = lines[at]!.slice(key.length + 1).replace(/\s+#.*$/, '').trim();
  if (rest && rest !== '{}' && rest !== 'null' && rest !== '~' && !rest.startsWith('#')) throw new Error(`"${key}" is written in a form this app does not edit`);
  let end = at + 1;
  while (end < lines.length && (blank(lines[end]!) || /^\s/.test(lines[end]!))) end++;
  while (end > at + 1 && blank(lines[end - 1]!)) end--;
  s.end = end;
  let indent = -1;
  let open: { name: string; from: number } | null = null;
  const close = (to: number) => {
    if (!open) return;
    while (to > open.from + 1 && blank(lines[to - 1]!)) to--;
    const block = parseBlock(lines.slice(open.from, to));
    s.entries.set(open.name, { from: open.from, to, value: block ? canonical(Object.values(block)[0] ?? '') : null });
  };
  for (let i = at + 1; i < end; i++) {
    const l = lines[i]!;
    if (l.includes('\t')) throw new Error(`"${key}" is indented with tabs`);
    if (blank(l)) continue;
    if (indent < 0) indent = indentOf(l);
    if (indentOf(l) > indent) continue;
    const m = KEY.exec(l);
    const name = m ? scalar(m[2]!) : null;
    if (indentOf(l) !== indent || name === null) throw new Error(`"${key}" is written in a form this app does not edit`);
    close(i);
    open = { name, from: i };
  }
  close(end);
  return s;
}

/** What the app wrote last: the canonical value of each entry, and a hash of each key's value. */
export interface ShareRecord {
  providers: Record<string, string>;
  aliases: Record<string, string>;
  defaultModel: string | null;
  keys: Record<string, string>;
  /** The CLI program this app installed: where, and which version. */
  engine: { path: string; tag: string } | null;
  /** Names left alone at the last run because the user has their own; a change is shown once. */
  kept: string[];
}

export const EMPTY_RECORD: ShareRecord = { providers: {}, aliases: {}, defaultModel: null, keys: {}, engine: null, kept: [] };

export function parseRecord(text: string | null): ShareRecord {
  try {
    const v = JSON.parse(text ?? '') as Partial<ShareRecord>;
    const map = (x: unknown) => Object.fromEntries(Object.entries(x && typeof x === 'object' && !Array.isArray(x) ? x : {}).filter((e): e is [string, string] => typeof e[1] === 'string'));
    const e = v.engine;
    return {
      providers: map(v.providers), aliases: map(v.aliases), keys: map(v.keys),
      defaultModel: typeof v.defaultModel === 'string' ? v.defaultModel : null,
      engine: e && typeof e.path === 'string' && typeof e.tag === 'string' ? { path: e.path, tag: e.tag } : null,
      kept: Array.isArray(v.kept) ? v.kept.filter((x): x is string => typeof x === 'string') : [],
    };
  } catch {
    return EMPTY_RECORD;
  }
}

export interface ShareWanted {
  /** Provider blocks as engineSetup writes them: the lines below `providers:`. */
  providers: Record<string, string[]>;
  aliases: Record<string, string>;
  defaultModel: string | null;
}

/** Updates one top-level mapping; returns the names left alone because the user has their own. */
function mergeSection(lines: string[], key: string, wanted: Map<string, string[]>, owned: Record<string, string>): { owned: Record<string, string>; kept: string[] } {
  const next: Record<string, string> = {};
  const kept: string[] = [];
  const valueOf = (block: string[]) => canonical(Object.values(parseBlock(block)!)[0]!);
  for (const name of Object.keys(owned)) {
    if (wanted.has(name)) continue;
    const e = section(lines, key).entries.get(name);
    if (e && e.value === owned[name]) lines.splice(e.from, e.to - e.from);
  }
  for (const [name, block] of wanted) {
    const s = section(lines, key);
    const e = s.entries.get(name);
    const value = valueOf(block);
    if (e && (owned[name] === undefined || e.value !== owned[name])) {
      if (e.value !== value) kept.push(name);
      continue;
    }
    next[name] = value;
    if (e) {
      if (e.value !== value) lines.splice(e.from, e.to - e.from, ...block);
    } else if (s.at < 0) lines.push(`${key}:`, ...block);
    else {
      // The file's own indentation of this section.
      const first = [...s.entries.values()][0];
      const pad = first ? indentOf(lines[first.from]!) : 2;
      lines[s.at] = `${key}:`;
      lines.splice(s.end, 0, ...block.map((l) => ' '.repeat(Math.max(0, pad - 2)) + l));
    }
  }
  const after = section(lines, key);
  if (after.at >= 0 && after.entries.size === 0 && Object.keys(owned).length) lines.splice(after.at, 1);
  return { owned: next, kept };
}

/** config.yaml with the wanted entries merged in. Throws when the file is in a form it cannot edit safely. */
export function mergeCliConfig(text: string, wanted: ShareWanted, record: ShareRecord): { text: string; record: ShareRecord; kept: string[] } {
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.trim() ? text.replace(/\r\n/g, '\n').replace(/\n+$/, '').split('\n') : ['version: v1'];
  const body = lines.filter((l) => !blank(l));
  if (/^\s|^[{[]/.test(body[0] ?? '') || body.slice(1).some((l) => /^(---|\.\.\.)(\s|$)/.test(l))) throw new Error('the file is written in a form this app does not edit');
  const p = mergeSection(lines, 'providers', new Map(Object.entries(wanted.providers)), record.providers);
  const a = mergeSection(lines, 'aliases', new Map(Object.entries(wanted.aliases).map(([n, path]) => [n, [`  ${n}:`, `    path: ${JSON.stringify(path)}`]])), record.aliases);
  const kept = [...p.kept.map((n) => `provider ${n}`), ...a.kept.map((n) => `agent ${n}`)];
  let defaultModel: string | null = null;
  const at = lines.findIndex((l) => /^default_model:/.test(l));
  const raw = at < 0 ? null : lines[at]!.slice('default_model:'.length).trim();
  // `default_model:` with nothing behind it may hold a mapping on the next lines: the user's.
  const nested = at >= 0 && !raw && /^\s+\S/.test(lines[at + 1] ?? '');
  const current = raw === null || nested ? null : scalar(raw);
  const ours = record.defaultModel !== null && current === record.defaultModel;
  if (at < 0 || ours) {
    if (wanted.defaultModel) {
      const line = `default_model: ${JSON.stringify(wanted.defaultModel)}`;
      if (at < 0) lines.push(line);
      else if (current !== wanted.defaultModel) lines[at] = line;
      defaultModel = wanted.defaultModel;
    } else if (ours) lines.splice(at, 1);
  } else if (wanted.defaultModel && current !== wanted.defaultModel) kept.push('default model');
  return { text: lines.join(eol) + eol, record: { ...record, providers: p.owned, aliases: a.owned, defaultModel }, kept };
}

const LINE = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$/;
/** The text after `NAME=` as it is written in the file, or null. */
function rawValue(text: string, name: string): string | null {
  for (const l of text.split(/\r?\n/)) {
    const m = LINE.exec(l);
    if (m?.[1] === name) return m[2]!;
  }
  return null;
}

/** The CLI's .env with the providers' keys of this app's .env. A key the user set there stays. */
export async function mergeCliEnv(text: string, source: string, names: string[], record: ShareRecord, hash: (v: string) => Promise<string>): Promise<{ text: string; record: ShareRecord; kept: string[] }> {
  let out = text;
  const keys: Record<string, string> = {};
  const kept: string[] = [];
  const have = envNames(source);
  const wanted = names.filter((n) => have.has(n));
  for (const n of Object.keys(record.keys)) {
    const v = rawValue(out, n);
    if (!wanted.includes(n) && v !== null && (await hash(v)) === record.keys[n]) out = removeEnvLine(out, n);
  }
  for (const n of wanted) {
    const value = rawValue(source, n)!;
    const current = rawValue(out, n);
    if (current !== null && current.trim() !== '' && (record.keys[n] === undefined || (await hash(current)) !== record.keys[n])) {
      if (current !== value) kept.push(`key ${n}`);
      continue;
    }
    if (current !== value) out = setEnvLine(out, n, value);
    keys[n] = await hash(value);
  }
  return { text: out, record: { ...record, keys }, kept };
}

/** Programs and folders the CLI variants of the agents name; null when a program is not there. */
export interface CliAgentPaths {
  mcp: string;
  memoryDb: string;
  browserHome: string;
  desktopHome: string;
  agentBrowser: string | null;
  agentDesktop: string | null;
  chrome: string | null;
  searchUrl: string;
}

/** Agents that only make sense inside the app: the builder stages changes for the app's Apply card. */
export const DESKTOP_ONLY = ['builder'];
export const aliasNameOk = (n: string) => /^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(n) && n !== 'default';

/**
 * An agent file as the command line runs it. The app gives its runtimes a PATH and variables the CLI
 * does not have, so programs and folders are named by their full paths; standing rules come from
 * AGENTS.md through docker-agent itself, since the instructions hook and the Apply card are the app's.
 */
export function cliAgentText(text: string, p: CliAgentPaths): string {
  const q = (s: string) => JSON.stringify(s);
  let out = text.replace(/\r\n/g, '\n')
    .replace(/^ {4}hooks:\n {6}turn_start:\n {8}- type: command\n {10}command: docker-agent-desktop-mcp instructions\n {10}timeout: \d+\n/gm, '    add_prompt_files: [AGENTS.md]\n')
    .replace(/^ {4}# (?:Instruction files \(roadmap|The user's instruction files).*\n(?: {4}#.*\n)*/gm, '')
    .replace(/^(?: {6}#.*\n)* {6}- type: mcp\n {8}command: docker-agent-desktop-mcp\n {8}args: \[instruction-tools\]\n/gm, '')
    .replace(/^( *)command: docker-agent-desktop-mcp\n( *)args: \[web-search\]\n/gm, (_m, a: string) => `${a}command: ${q(p.mcp)}\n${a}args: [web-search]\n${a}env:\n${a}  DOCKER_AGENT_DESKTOP_SEARCH_URL: ${q(p.searchUrl)}\n`)
    .replace(/^ {4}- stage_instruction\n/gm, '');
  // The HOME and USERPROFILE lines of the browser entry keep their place; its session variables follow.
  const browser = /^(?: {6}#.*\n)* {6}- type: mcp\n {8}command: agent-browser\n((?: {8}.*\n)+)/gm;
  out = out.replace(browser, (_m, rest: string) => (p.agentBrowser
    ? `      - type: mcp\n        command: ${q(p.agentBrowser)}\n${rest.replace(/^ {8}env:\n/m, () => `        env:\n          AGENT_BROWSER_SESSION: docker-agent-cli\n          AGENT_BROWSER_IDLE_TIMEOUT_MS: "1800000"\n${p.chrome ? `          AGENT_BROWSER_EXECUTABLE_PATH: ${q(p.chrome)}\n` : ''}`)}`
    : ''));
  const desktop = /^(?: {6}#.*\n)* {6}- type: mcp\n {8}command: agent-desktop\n((?: {8}.*\n)+)/gm;
  out = out.replace(desktop, (_m, rest: string) => (p.agentDesktop ? `      - type: mcp\n        command: ${q(p.agentDesktop)}\n${rest}        env:\n          AGENT_DESKTOP_HOME: ${q(p.desktopHome)}\n` : ''));
  return out
    .replaceAll('${env.DOCKER_AGENT_DESKTOP_MEMORY_DB}', () => q(p.memoryDb))
    .replaceAll('${env.DOCKER_AGENT_DESKTOP_BROWSER_HOME}', () => q(p.browserHome));
}

/** Goes with the plain-Markdown policy of the CLI variants (presentation.md). */
export const CLI_POLICY = 'Answer in plain Markdown.\nDo not write openui-lang blocks.\nThere is no `stage_instruction` tool on the command line: when the user gives you a standing rule, offer to add it to the project\'s `AGENTS.md`.\n';

export const cliShareDir = (home: string) => join(home, 'cli', 'agents');
export const shareRecordPath = (home: string) => join(home, 'engine', 'cli-share.json');

/** Where Docker's CLI looks for the user's plugins; `docker agent` runs the program there. */
export const pluginPath = (userHome: string) => join(userHome, '.docker', 'cli-plugins', isWindows() ? 'docker-agent.exe' : 'docker-agent');

/** 1.171.0 runs an app made for 1.168.1; an older one or another major version does not. */
export function versionFits(version: string | null, pinned: string): boolean {
  const parse = (v: string) => /^v?(\d+)\.(\d+)\.(\d+)$/.exec(v)?.slice(1).map(Number) ?? null;
  const a = version ? parse(version) : null;
  const b = parse(pinned);
  if (!a || !b || a[0] !== b[0]) return false;
  return a[1]! !== b[1]! ? a[1]! > b[1]! : a[2]! >= b[2]!;
}
