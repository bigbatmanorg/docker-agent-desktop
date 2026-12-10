// Runs of the managed (background) service, per folder: what the Runs view lists and what the
// restart guard counts. The service's ledger is the source; this store only caches its answers.
import { create } from 'zustand';
import { isActiveRun, isManagedApi, type ManagedRun, type ServiceInfo } from '../client/managed.ts';
import { AgentClientError } from '../client/errors/index.ts';
import { useRuntime } from './runtime.ts';

export interface FolderRuns {
  runs: ManagedRun[];
  service: ServiceInfo | null;
  error: string | null;
  /** When the ledger was last read (ms). */
  at: number;
}

/** What the app shell does for the Settings section (set by main.tsx). */
export interface ServiceActions {
  /** Turns the background service on or off and restarts the folders' runtimes. */
  saveExecution(managed: boolean): Promise<void>;
  /** Stops one folder's service; its open runs are stopped too. */
  stopService(folder: string): Promise<void>;
}

interface RunsStore {
  byFolder: Record<string, FolderRuns>;
  actions: ServiceActions | null;
  refresh(folder: string): Promise<void>;
  /** Reads the ledgers of every folder whose runtime is a managed service. */
  refreshAll(): Promise<void>;
  /** A turn of this folder changed: read the ledger again soon (at most every second). */
  noteTurn(folder: string): void;
  /** Asks the service to stop a run. */
  cancel(folder: string, id: string): Promise<void>;
  forget(folder: string): void;
}

const errText = (e: unknown) => (e instanceof AgentClientError ? e.message : e instanceof Error ? e.message : String(e));
const managedApi = (folder: string) => {
  const a = useRuntime.getState().projects[folder]?.api;
  return isManagedApi(a) ? a : null;
};

export const useRuns = create<RunsStore>((set, get) => {
  const soon = new Map<string, ReturnType<typeof setTimeout>>();
  const empty: FolderRuns = { runs: [], service: null, error: null, at: 0 };
  const put = (folder: string, p: Partial<FolderRuns>) =>
    set({ byFolder: { ...get().byFolder, [folder]: { ...(get().byFolder[folder] ?? empty), ...p } } });
  return {
    byFolder: {},
    actions: null,
    async refresh(folder) {
      const a = managedApi(folder);
      if (!a) {
        if (get().byFolder[folder]) get().forget(folder);
        return;
      }
      try {
        const [runs, service] = await Promise.all([a.listRuns(), a.serviceInfo()]);
        put(folder, { runs, service, error: null, at: Date.now() });
      } catch (e) {
        put(folder, { error: errText(e), at: Date.now() });
      }
    },
    async refreshAll() {
      await Promise.all(Object.keys(useRuntime.getState().projects).map((f) => get().refresh(f)));
    },
    noteTurn(folder) {
      if (soon.has(folder)) return;
      soon.set(folder, setTimeout(() => {
        soon.delete(folder);
        void get().refresh(folder);
      }, 1000));
    },
    async cancel(folder, id) {
      const a = managedApi(folder);
      if (!a) throw new Error('This folder does not use the background service.');
      await a.cancelRun(id);
      await get().refresh(folder);
    },
    forget(folder) {
      const byFolder = { ...get().byFolder };
      delete byFolder[folder];
      set({ byFolder });
    },
  };
});

/** Open runs of a folder's service as last read (also runs started by earlier windows). */
export const activeRunCount = (folder: string): number => (useRuns.getState().byFolder[folder]?.runs ?? []).filter(isActiveRun).length;
