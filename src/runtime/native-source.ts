/** Native source selection. A selection identifies a real file, not a copied YAML.
 * Do not interpret YAML/HCL, resolve relative paths, or execute hooks here.
 *
 * Automatic discovery follows `docker-agent run` with no agent argument (checked against v1.168.1,
 * docs/LOCAL-VERIFICATION.md): docker-agent.yaml, then .yml, then .hcl in the folder itself (no
 * parent folders, no agent.yaml); otherwise the `default` alias of the user's CLI configuration;
 * otherwise the CLI's built-in default agent. Docker Agent uses its bundled agents in that last place: they
 * carry Docker Agent's own tools (instructions, memory, builder).
 */
export const PROJECT_CONFIG_NAMES = ['docker-agent.yaml', 'docker-agent.yml', 'docker-agent.hcl'] as const;
/**
 * alias: one alias of the user's CLI configuration, by name. It is looked up again at every start
 * (`alias list --json`), so re-pointing the alias with the CLI is followed, as `docker-agent run
 * <alias>` would. Only aliases that name a local file are supported.
 */
export type NativeSelection = { mode: 'auto' } | { mode: 'bundled' } | { mode: 'file'; path: string } | { mode: 'alias'; name: string };
export const DEFAULT_SELECTION: NativeSelection = { mode: 'auto' };
export const isConfigFile = (name: string) => /\.(yaml|yml|hcl)$/i.test(name);
const ALIAS_NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;
export function parseNativeSelection(raw: unknown): NativeSelection {
  if (!raw || typeof raw !== 'object') return DEFAULT_SELECTION;
  const value = raw as { mode?: unknown; path?: unknown; name?: unknown };
  if (value.mode === 'bundled') return { mode: 'bundled' };
  if (value.mode === 'file' && typeof value.path === 'string' && isConfigFile(value.path)) return { mode: 'file', path: value.path };
  if (value.mode === 'alias' && typeof value.name === 'string' && ALIAS_NAME.test(value.name)) return { mode: 'alias', name: value.name };
  return DEFAULT_SELECTION;
}

/** Why an alias cannot be loaded by the desktop, or null when it can (a local YAML/HCL file). */
export async function aliasProblem(a: NativeAlias, fs: Pick<DiscoveryFs, 'file'>): Promise<string | null> {
  if (!a.local) return `The CLI alias "${a.name}" points to a registry reference (${a.path}); the desktop loads only local files. Run it with the CLI.`;
  if (!isConfigFile(a.path) || !await fs.file(a.path)) return `The CLI alias "${a.name}" points to a missing or unsupported file: ${a.path}.`;
  return null;
}

/** One alias of `docker-agent alias list --json` (through `docker-agent-desktop-bridge aliases`). */
export interface NativeAlias { name: string; path: string; local: boolean }

export interface DiscoveryFs { file(path: string): Promise<boolean>; join(...parts: string[]): string }

export type SourceOrigin = 'explicit' | 'project' | 'alias' | 'selected-alias' | 'desktop-default' | 'bundled';
export interface NativeResolution {
  /** The file docker-agent loads in place, or null for Docker Agent's bundled agents. */
  file: string | null;
  origin: SourceOrigin;
  /** What discovery saw and skipped, for the source inspector (never secrets). */
  notes: string[];
}

export interface ResolveOptions {
  /** DOCKER_AGENT_DESKTOP_DEFAULT_AGENT_FILE: an optional desktop fallback before the CLI's default alias. */
  globalDefaultFile?: string;
  /** Reads the user's CLI aliases; a failure is reported in notes, not fatal. */
  aliases?: () => Promise<NativeAlias[]>;
}

/** Explicit selection must never silently fall back if it is missing. */
export async function resolveNativeSource(folder: string, selection: NativeSelection, fs: DiscoveryFs, opts: ResolveOptions = {}): Promise<NativeResolution> {
  if (selection.mode === 'bundled') return { file: null, origin: 'bundled', notes: ['Bundled agents chosen explicitly.'] };
  if (selection.mode === 'file') {
    if (!isConfigFile(selection.path) || !await fs.file(selection.path)) throw new Error(`Selected agent file not found: ${selection.path}`);
    return { file: selection.path, origin: 'explicit', notes: [] };
  }
  if (selection.mode === 'alias') {
    if (!opts.aliases) throw new Error(`The CLI aliases cannot be read here, so the alias "${selection.name}" cannot be loaded.`);
    const a = (await opts.aliases()).find((x) => x.name === selection.name);
    if (!a) throw new Error(`The CLI has no alias "${selection.name}" (any more). Choose another source.`);
    const problem = await aliasProblem(a, fs);
    if (problem) throw new Error(problem);
    return { file: a.path, origin: 'selected-alias', notes: [`CLI alias "${a.name}" → ${a.path}`] };
  }
  const notes: string[] = [];
  for (const name of PROJECT_CONFIG_NAMES) {
    const path = fs.join(folder, name);
    if (await fs.file(path)) {
      const shadowed: string[] = [];
      for (const other of PROJECT_CONFIG_NAMES.slice(PROJECT_CONFIG_NAMES.indexOf(name) + 1)) if (await fs.file(fs.join(folder, other))) shadowed.push(other);
      if (shadowed.length) notes.push(`Also present but not used (lower precedence): ${shadowed.join(', ')}.`);
      return { file: path, origin: 'project', notes };
    }
  }
  notes.push(`No ${PROJECT_CONFIG_NAMES.join(', ')} in this folder.`);
  // This is an optional desktop convention, not a replacement for native alias resolution.
  if (opts.globalDefaultFile) {
    if (await fs.file(opts.globalDefaultFile)) return { file: opts.globalDefaultFile, origin: 'desktop-default', notes };
    notes.push(`DOCKER_AGENT_DESKTOP_DEFAULT_AGENT_FILE not found: ${opts.globalDefaultFile}.`);
  }
  if (opts.aliases) {
    try {
      const def = (await opts.aliases()).find((a) => a.name === 'default');
      if (!def) notes.push('No "default" alias in the Docker Agent CLI configuration.');
      else if (!def.local) notes.push(`The CLI "default" alias points to a registry reference (${def.path}); Docker Agent loads only local files. Run it with the CLI.`);
      else if (!isConfigFile(def.path) || !await fs.file(def.path)) notes.push(`The CLI "default" alias points to a missing or unsupported file: ${def.path}.`);
      else return { file: def.path, origin: 'alias', notes };
    } catch (e) {
      notes.push(`Could not read the CLI aliases: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  notes.push('Using the bundled agents in place of the CLI built-in default.');
  return { file: null, origin: 'bundled', notes };
}

export const ORIGIN_LABEL: Record<SourceOrigin, string> = {
  explicit: 'Selected file',
  project: 'Project file',
  alias: 'CLI "default" alias',
  'selected-alias': 'Selected CLI alias',
  'desktop-default': 'DOCKER_AGENT_DESKTOP_DEFAULT_AGENT_FILE',
  bundled: 'Bundled agents',
};

/** SHA-256 of a text as hex (WebCrypto: the window and Node both have it). */
export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** A trusted native file: its path and the SHA-256 of the text the user agreed to load. */
export interface TrustedFile { path: string; sha256: string }

/** Whether this exact file content was trusted before (a changed file asks again). */
export const isTrusted = (list: TrustedFile[], path: string, sha256: string) => list.some((t) => t.path === path && t.sha256 === sha256);

/** Records trust of one file, replacing an older entry for the same path; at most 50 entries. */
export function withTrust(list: TrustedFile[], path: string, sha256: string): TrustedFile[] {
  return [...list.filter((t) => t.path !== path), { path, sha256 }].slice(-50);
}

export function parseTrusted(raw: unknown): TrustedFile[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((t): t is TrustedFile => !!t && typeof t.path === 'string' && typeof t.sha256 === 'string' && /^[0-9a-f]{64}$/.test(t.sha256));
}
