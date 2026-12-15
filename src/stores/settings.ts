// DOCKER_AGENT_DESKTOP_HOME/settings.json (docs/ARCHITECTURE.md). Unknown fields are kept. For display a missing
// or unreadable file means defaults; an update fails on an unreadable file (updateSettingsFile).
import { create } from 'zustand';
import { exists, readText, withLock, writeText } from '../platform/fs.ts';
import { isWindows, join } from '../platform/paths.ts';
import { parseAgentModels, parseRoleModels, type AgentModels, type RoleModels } from '../runtime/models.ts';
import { migrateProvider, parseDefaultModel, parseLegacyProvider, parseProviders, type ProviderEntry } from '../runtime/providers.ts';
import { parseInstructionSources } from '../runtime/instructions.ts';
import { parseSearchUrl } from '../runtime/websearch.ts';
import { parseAccent, type Accent } from '../runtime/accent.ts';

export type { ProviderEntry } from '../runtime/providers.ts';

/** The window's folders in sidebar order, and those whose chats are folded away (0.4). */
export interface Workspace { folders: string[]; collapsed: string[] }

/** How chats show the agent's work (0.5 milestone 13, docs/ACTIVITY-VIEW.md 4.11). */
export interface ChatView { mode: 'compact' | 'detailed'; collapse: boolean; foldTurns: boolean }

export const DEFAULT_CHAT_VIEW: ChatView = { mode: 'compact', collapse: true, foldTurns: false };

export function parseChatView(v: unknown): ChatView {
  const o = v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  return {
    mode: o.mode === 'detailed' ? 'detailed' : 'compact',
    collapse: typeof o.collapse === 'boolean' ? o.collapse : DEFAULT_CHAT_VIEW.collapse,
    foldTurns: typeof o.foldTurns === 'boolean' ? o.foldTurns : DEFAULT_CHAT_VIEW.foldTurns,
  };
}

/**
 * Interfaces in replies (0.5 milestone 14, docs/GENERATIVE-UI.md section 12): `render` draws
 * OpenUI blocks (rich) or shows their text and source (plain); `instructions` gives the built-in
 * agents the OpenUI reference and policy (off: a plain-Markdown policy; needs a runtime restart).
 */
export interface GenUi { render: 'rich' | 'plain'; instructions: boolean }

export const DEFAULT_GEN_UI: GenUi = { render: 'rich', instructions: true };

export function parseGenUi(v: unknown): GenUi {
  const o = v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  return {
    render: o.render === 'plain' ? 'plain' : 'rich',
    instructions: typeof o.instructions === 'boolean' ? o.instructions : DEFAULT_GEN_UI.instructions,
  };
}

export interface Settings {
  schemaVersion: 1;
  /** The providers (0.5); they replace 0.4's single `provider`, which is read once and dropped. */
  providers: ProviderEntry[];
  /** `<provider id>/<model>`; null only when the list is [environment]. */
  defaultModel: string | null;
  /** Each agent's own default model (0.5 milestone 3): agent name -> model ref. */
  agentModels: AgentModels;
  /** The built-in team's members' models (1.1 M4); written into the staged team file. */
  roleModels: RoleModels;
  defaultAgent: string;
  recentFolders: string[];
  theme: 'system' | 'light' | 'dark';
  /** The accent preset (0.8 milestone 22); blue is the look before it. */
  accent: Accent;
  workspace: Workspace;
  chatView: ChatView;
  genUi: GenUi;
  /** The user's SearXNG address for web_search (0.8 milestone 19); '' when not set. */
  searchUrl: string;
  /** Instruction sources switched on or off (0.8 milestone 24); a source not listed is on. */
  instructionSources: Record<string, boolean>;
  /**
   * How turns run. managed: in the background service of each folder, which keeps running when
   * the window closes (opt-in until its acceptance tests pass; docs/COMPLETION.md P1).
   */
  execution: { managed: boolean };
  /**
   * Use the Docker Agent CLI configuration (~/.config/cagent: its providers, default model and .env)
   * in place of the providers set up here. While it is on this app only reads that folder.
   */
  cliConfig: boolean;
  /**
   * One Docker Agent for this app and the command line (src/provision/cli.ts): use and install the
   * CLI's program, and keep its configuration in step with the providers and agents here. null: not
   * chosen, which means on, except where DOCKER_AGENT_DESKTOP_HOME points somewhere else.
   */
  cliShare: boolean | null;
  /**
   * Update check (docs/DISTRIBUTION-PLAN.md): `check` on means the window checks at start, or the
   * background service once a day when it runs; `skip` is a version the user chose to skip.
   * The background service reads `check` from this file too (bridge/update.go).
   */
  updates: { check: boolean; skip: string | null };
  /** The folder and agent of the last chat started from the New chat page (1.1 M2); preselected next time. */
  newChat: NewChatChoice;
  [unknown: string]: unknown;
}

export const DEFAULT_SETTINGS: Settings = {
  schemaVersion: 1,
  providers: [],
  defaultModel: null,
  agentModels: {},
  roleModels: {},
  defaultAgent: 'assistant',
  recentFolders: [],
  theme: 'system',
  accent: 'blue',
  workspace: { folders: [], collapsed: [] },
  chatView: DEFAULT_CHAT_VIEW,
  genUi: DEFAULT_GEN_UI,
  searchUrl: '',
  instructionSources: {},
  execution: { managed: false },
  cliConfig: false,
  cliShare: null,
  updates: { check: true, skip: null },
  newChat: { folder: null, agent: null },
};

export interface NewChatChoice { folder: string | null; agent: string | null }

export function parseNewChat(v: unknown): NewChatChoice {
  const o = v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  const str = (x: unknown) => (typeof x === 'string' && x ? x : null);
  return { folder: str(o.folder), agent: str(o.agent) };
}

function parseUpdates(v: unknown): Settings['updates'] {
  const o = v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  return {
    check: typeof o.check === 'boolean' ? o.check : true,
    skip: typeof o.skip === 'string' && /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(o.skip) ? o.skip : null,
  };
}

const MAX_RECENT = 10;

/** Parses settings.json text; anything missing or invalid falls back to the default. */
export function parseSettings(text: string | null): Settings {
  let raw: Record<string, unknown> = {};
  if (text) {
    try {
      const v = JSON.parse(text);
      if (v && typeof v === 'object' && !Array.isArray(v)) raw = v as Record<string, unknown>;
    } catch {
      raw = {};
    }
  }
  // 0.4 wrote one `provider`; it is migrated when `providers` is missing and never written again.
  const { provider: legacy, ...rest } = raw;
  const fromList = Array.isArray(raw.providers);
  const migrated = fromList ? null : migrateProvider(parseLegacyProvider(legacy));
  return {
    ...rest,
    schemaVersion: 1,
    providers: migrated ? migrated.providers : parseProviders(raw.providers),
    defaultModel: migrated ? migrated.defaultModel : parseDefaultModel(raw.defaultModel),
    agentModels: parseAgentModels(raw.agentModels),
    roleModels: parseRoleModels(raw.roleModels),
    defaultAgent: typeof raw.defaultAgent === 'string' && raw.defaultAgent ? raw.defaultAgent : DEFAULT_SETTINGS.defaultAgent,
    recentFolders: Array.isArray(raw.recentFolders) ? raw.recentFolders.filter((x): x is string => typeof x === 'string').slice(0, MAX_RECENT) : [],
    theme: raw.theme === 'light' || raw.theme === 'dark' ? raw.theme : 'system',
    accent: parseAccent(raw.accent),
    workspace: parseWorkspace(raw.workspace),
    chatView: parseChatView(raw.chatView),
    genUi: parseGenUi(raw.genUi),
    searchUrl: parseSearchUrl(raw.searchUrl),
    instructionSources: parseInstructionSources(raw.instructionSources),
    execution: { managed: !!(raw.execution && typeof raw.execution === 'object' && (raw.execution as { managed?: unknown }).managed === true) },
    cliConfig: raw.cliConfig === true,
    cliShare: typeof raw.cliShare === 'boolean' ? raw.cliShare : null,
    updates: parseUpdates(raw.updates),
    newChat: parseNewChat(raw.newChat),
  };
}

function parseWorkspace(v: unknown): Workspace {
  const o = v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  const strings = (x: unknown) => (Array.isArray(x) ? x.filter((f): f is string => typeof f === 'string' && f !== '') : []);
  const folders = [...new Set(strings(o.folders))];
  return { folders, collapsed: [...new Set(strings(o.collapsed))].filter((f) => folders.includes(f)) };
}

const sameFolder = (a: string, b: string, win: boolean) => (win ? a.toLowerCase() === b.toLowerCase() : a === b);

/** Adds a folder at the end of the sidebar (or finds it there) and expands it. */
export function addWorkspaceFolder(w: Workspace, folder: string, win = isWindows()): Workspace {
  const known = w.folders.find((f) => sameFolder(f, folder, win));
  return {
    folders: known ? w.folders : [...w.folders, folder],
    collapsed: w.collapsed.filter((f) => !sameFolder(f, folder, win)),
  };
}

export function removeWorkspaceFolder(w: Workspace, folder: string, win = isWindows()): Workspace {
  return { folders: w.folders.filter((f) => !sameFolder(f, folder, win)), collapsed: w.collapsed.filter((f) => !sameFolder(f, folder, win)) };
}

export function setCollapsed(w: Workspace, folder: string, collapsed: boolean, win = isWindows()): Workspace {
  const rest = w.collapsed.filter((f) => !sameFolder(f, folder, win));
  return { folders: w.folders, collapsed: collapsed ? [...rest, folder] : rest };
}

/**
 * The workspace for a window opened on `target` (`docker-agent-desktop <folder>`): the folder is added and
 * expanded. On the first start of 0.4 the list is empty, so it becomes the opened folder only.
 */
export function workspaceWith(w: Workspace, target: string | null, win = isWindows()): Workspace {
  return target ? addWorkspaceFolder(w, target, win) : w;
}

/** Puts folder first, removes duplicates (case-insensitive on Windows), keeps at most 10. */
export function addRecentFolder(list: string[], folder: string, win = isWindows()): string[] {
  const same = (a: string) => (win ? a.toLowerCase() === folder.toLowerCase() : a === folder);
  return [folder, ...list.filter((x) => !same(x))].slice(0, MAX_RECENT);
}

export const settingsPath = (home: string) => join(home, 'settings.json');

export async function loadSettings(home: string): Promise<Settings> {
  const path = settingsPath(home);
  try {
    return parseSettings((await exists(path)) ? await readText(path) : null);
  } catch {
    return parseSettings(null);
  }
}

export async function saveSettings(home: string, s: Settings): Promise<void> {
  await writeText(settingsPath(home), JSON.stringify(s, null, 2) + '\n');
}

export interface SettingsIo {
  exists(path: string): Promise<boolean>;
  readText(path: string): Promise<string>;
  writeText(path: string, text: string): Promise<void>;
  withLock<T>(path: string, fn: () => Promise<T>): Promise<T>;
  join(...parts: string[]): string;
}

/**
 * Read-modify-write of settings.json under its lock (review B3). Only a missing file means
 * defaults; a read error or a file that is not a JSON object (for example half written by another
 * window) fails the update and leaves the file as it is, so a provider is never replaced by
 * defaults.
 */
export async function updateSettingsFile(io: SettingsIo, home: string, patch: Partial<Settings> | ((current: Settings) => Partial<Settings>)): Promise<Settings> {
  const path = io.join(home, 'settings.json');
  return io.withLock(path, async () => {
    let current = parseSettings(null);
    if (await io.exists(path)) {
      const text = await io.readText(path);
      let raw: unknown;
      try {
        raw = JSON.parse(text);
      } catch (e) {
        throw new Error(`settings.json could not be read (${e instanceof Error ? e.message : String(e)}); it was not changed.`);
      }
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('settings.json does not hold a JSON object; it was not changed.');
      current = parseSettings(text);
    }
    const next = { ...current, ...(typeof patch === 'function' ? patch(current) : patch) } as Settings;
    await io.writeText(path, JSON.stringify(next, null, 2) + '\n');
    return next;
  });
}

const platformIo: SettingsIo = { exists, readText, writeText, withLock, join };

interface SettingsStore {
  home: string | null;
  settings: Settings;
  load(home: string): Promise<Settings>;
  /** A patch, or a function of the settings read under the lock (for lists other windows change too). */
  update(patch: Partial<Settings> | ((current: Settings) => Partial<Settings>)): Promise<Settings>;
}

export const useSettings = create<SettingsStore>((set, get) => ({
  home: null,
  settings: DEFAULT_SETTINGS,
  async load(home) {
    const settings = await loadSettings(home);
    set({ home, settings });
    return settings;
  },
  async update(patch) {
    const { home } = get();
    if (!home) throw new Error('settings are not loaded');
    // Re-read under the file lock so fields written by another window are kept.
    const settings = await updateSettingsFile(platformIo, home, patch);
    set({ settings });
    return settings;
  },
}));
