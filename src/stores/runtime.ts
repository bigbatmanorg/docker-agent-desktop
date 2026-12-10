// The runtimes of this window, one per folder (roadmap 0.4 milestone 4): state, API client and agent
// list of each. `folder` is the folder the window shows (the one opened folder until milestone 5).
import { create } from 'zustand';
import { DockerAgentApi } from '../client/api.ts';
import { ManagedApi } from '../client/managed.ts';
import { fetchTransport, type Endpoint } from '../client/transport.ts';
import type { AgentInfo, RuntimeState } from '../runtime/project-runtime.ts';
import { isWindows } from '../platform/paths.ts';

export type { AgentInfo } from '../runtime/project-runtime.ts';

export interface ProjectState {
  state: RuntimeState;
  api: DockerAgentApi | null;
  agents: AgentInfo[];
  projectDir: string;
  /** Why the runtime stopped while it was running (or failed to start); null otherwise. */
  stopped: string | null;
}

interface RuntimeStore {
  folder: string | null;
  projects: Record<string, ProjectState>;
  setFolder(folder: string | null): void;
  setProject(folder: string, p: Partial<ProjectState> & { projectDir?: string }): void;
  removeProject(folder: string): void;
}

const empty = (projectDir: string): ProjectState => ({ state: 'stopped', api: null, agents: [], projectDir, stopped: null });

/** The API client for an endpoint: WebView2 delivers fetch() streams; WebKitGTK does not (seen in the 0.1 cycle). */
export function apiFor(endpoint: Endpoint): DockerAgentApi {
  const transport = fetchTransport(endpoint, { streamWith: isWindows() ? 'fetch' : 'xhr' });
  return endpoint.managed ? new ManagedApi(transport) : new DockerAgentApi(transport);
}

export const useRuntime = create<RuntimeStore>((set, get) => ({
  folder: null,
  projects: {},
  setFolder: (folder) => set({ folder }),
  setProject(folder, p) {
    const cur = get().projects[folder] ?? empty(p.projectDir ?? '');
    set({ projects: { ...get().projects, [folder]: { ...cur, ...p } } });
  },
  removeProject(folder) {
    const projects = { ...get().projects };
    delete projects[folder];
    set({ projects });
  },
}));

/** The state of one folder's runtime (undefined while it is not known to this window). */
export const projectOf = (folder: string | null | undefined): ProjectState | undefined => (folder ? useRuntime.getState().projects[folder] : undefined);

/** Hook: one folder's runtime state. */
export function useProject(folder: string | null | undefined): ProjectState | undefined {
  return useRuntime((s) => (folder ? s.projects[folder] : undefined));
}

/** Hook: the folder the window shows. */
export const useCurrentFolder = () => useRuntime((s) => s.folder);

const NO_AGENTS: AgentInfo[] = [];
/** Hook: the agents of a folder's runtime (a stable empty list while it does not run). */
export const useFolderAgents = (folder: string | null | undefined): AgentInfo[] => useRuntime((s) => (folder ? s.projects[folder]?.agents : undefined) ?? NO_AGENTS);
/** Hook: the API client of a folder's runtime, or null. */
export const useFolderApi = (folder: string | null | undefined) => useRuntime((s) => (folder ? s.projects[folder]?.api : undefined) ?? null);
