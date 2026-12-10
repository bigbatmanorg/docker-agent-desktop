// Settings, Instructions (roadmap 0.8 milestone 24): the stack of instruction files for one folder,
// what the agents' hook loaded on the last turn, the on/off switches and the editor of Docker Agent's own
// files. The file work is in src/runtime/instructions.ts; main.tsx provides the deps.
import { create } from 'zustand';
import type { LoadedRecord, StackEntry } from '../runtime/instructions.ts';

export interface InstructionsDeps {
  /** The stack for this folder (null: no folder, layers 1 and 2 only) and the hook's last record. */
  load(folder: string | null): Promise<{ stack: StackEntry[]; record: LoadedRecord | null }>;
  open(path: string): Promise<void>;
  /** The text of a file, or '' when it does not exist. */
  read(path: string): Promise<string>;
  /** Writes one of Docker Agent's own files and restarts the runtimes that read it. */
  write(path: string, text: string): Promise<'done' | 'cancelled'>;
  /** Saves the switches and restarts the runtimes. */
  setSwitches(next: Record<string, boolean>): Promise<'done' | 'cancelled'>;
}

interface InstructionsStore {
  deps: InstructionsDeps | null;
  folder: string | null;
  stack: StackEntry[];
  record: LoadedRecord | null;
  error: string | null;
  setDeps(d: InstructionsDeps): void;
  load(folder: string | null): Promise<void>;
}

export const useInstructions = create<InstructionsStore>((set, get) => ({
  deps: null,
  folder: null,
  stack: [],
  record: null,
  error: null,
  setDeps: (deps) => set({ deps }),
  async load(folder) {
    const deps = get().deps;
    if (!deps) return;
    set({ folder });
    try {
      const r = await deps.load(folder);
      if (get().folder === folder) set({ stack: r.stack, record: r.record, error: null });
    } catch (e) {
      set({ error: e instanceof Error ? e.message : String(e) });
    }
  },
}));
