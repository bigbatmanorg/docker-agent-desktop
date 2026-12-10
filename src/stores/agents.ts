import type { NativeAlias, NativeSelection, SourceOrigin } from '../runtime/native-source.ts';
// The Agents view and the per-folder agent settings (roadmap 0.3 milestone 3; per folder since 0.4
// milestone 5): which main view is shown, the selected agent, the folder the Agents screen works on,
// and for each folder its default agent, its own-agents choice and the operations main.tsx provides.
import { create } from 'zustand';
import type { ProjectAgentsChoice } from '../runtime/agent-files.ts';

export interface AgentControl {
  home: string;
  folder: string;
  projectDir: string;
  bridge: string;
  runtime: string;
  nativeSelection?: NativeSelection;
  nativeFile?: string | null;
  /** Where the loaded configuration came from and what discovery skipped (source inspector). */
  nativeOrigin?: SourceOrigin;
  nativeNotes?: string[];
  setNativeSelection?(selection: NativeSelection): Promise<void>;
  /** The aliases of the user's CLI configuration (read-only, `alias list --json`). */
  listAliases?(): Promise<NativeAlias[]>;
  /**
   * Restarts the runtime on freshly staged agents. Asks first while a turn is running; returns
   * 'cancelled' then, and 'busy' when a start is already under way (nothing was restarted).
   * Otherwise null, or the text of the agents docker-agent rejected (the runtime keeps running
   * with the others).
   */
  restart(reason: string): Promise<string | null | 'cancelled' | 'busy'>;
}

export interface ProjectAgents { names: string[]; choice: ProjectAgentsChoice | null }

interface AgentsStore {
  view: 'chats' | 'agents' | 'runs';
  selected: string | null;
  /** The folder the Agents screen shows. */
  folder: string | null;
  /** Per folder, set once its runtime ran in this window. */
  controls: Record<string, AgentControl>;
  folderDefaults: Record<string, string | null>;
  /** Agent files in `<folder>/.docker-agent-desktop/agents`, and whether the user allowed them (review S2). */
  projectAgents: Record<string, ProjectAgents>;
  /** Helper and paths of this window (set once provisioned). */
  app: { home: string; bridge: string; runtime: string } | null;
  /**
   * Switches the built-in agents' OpenUI instructions (setting genUi.instructions) and restarts
   * every running runtime of the window; asks first while a turn runs (set by main.tsx).
   */
  setInstructions: ((on: boolean) => Promise<'done' | 'cancelled'>) | null;
  setView(view: 'chats' | 'agents' | 'runs'): void;
  select(name: string | null): void;
  setFolder(folder: string | null): void;
}

export const useAgents = create<AgentsStore>((set) => ({
  view: 'chats',
  selected: null,
  folder: null,
  controls: {},
  folderDefaults: {},
  projectAgents: {},
  app: null,
  setInstructions: null,
  setView: (view) => set({ view }),
  select: (selected) => set({ selected }),
  setFolder: (folder) => set({ folder, selected: null }),
}));

const NO_PROJECT_AGENTS: ProjectAgents = { names: [], choice: null };

/** Hook: the control of the folder the Agents screen shows. */
export const useAgentControl = () => useAgents((s) => (s.folder ? s.controls[s.folder] : undefined) ?? null);
/** Hook: a folder's own default agent (project.json). */
export const useFolderDefault = (folder: string | null | undefined) => useAgents((s) => (folder ? s.folderDefaults[folder] : undefined) ?? null);
/** Hook: a folder's own agents and the user's choice about them. */
export const useProjectAgents = (folder: string | null | undefined) => useAgents((s) => (folder ? s.projectAgents[folder] : undefined) ?? NO_PROJECT_AGENTS);
/** Patch per-folder maps. */
export function setFolderAgents(folder: string, p: { control?: AgentControl; folderDefault?: string | null; projectAgents?: ProjectAgents }): void {
  const s = useAgents.getState();
  useAgents.setState({
    ...(p.control ? { controls: { ...s.controls, [folder]: p.control } } : {}),
    ...(p.folderDefault !== undefined ? { folderDefaults: { ...s.folderDefaults, [folder]: p.folderDefault } } : {}),
    ...(p.projectAgents ? { projectAgents: { ...s.projectAgents, [folder]: p.projectAgents } } : {}),
  });
}
/** Forget a folder removed from the sidebar. */
export function dropFolderAgents(folder: string): void {
  const s = useAgents.getState();
  const omit = <T,>(r: Record<string, T>) => Object.fromEntries(Object.entries(r).filter(([k]) => k !== folder));
  useAgents.setState({ controls: omit(s.controls), folderDefaults: omit(s.folderDefaults), projectAgents: omit(s.projectAgents), folder: s.folder === folder ? null : s.folder });
}
