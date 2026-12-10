// The builder's staged changes per folder (roadmap 0.8 milestone 16): read after each turn
// of a builder chat, shown in the Apply card, applied or discarded there. The file work is in
// src/runtime/builder.ts; main.tsx provides how a folder is restarted and where its files are.
import { create } from 'zustand';
import { log } from '../log.ts';
import { applyItems, clearPending, readPending, setRuleLayer, type BuilderPlaces, type PendingState } from '../runtime/builder.ts';

export interface BuilderDeps {
  /** The builder folder's pending/ and the places targets are computed from, or null. */
  where(folder: string): Promise<{ pendingDir: string; places: BuilderPlaces } | null>;
  /** Saves keys in DOCKER_AGENT_DESKTOP_HOME/.env (write-private). */
  saveKeys(keys: { name: string; value: string }[]): Promise<void>;
  /** Restarts the folder's runtime; null, the rejected agents' text, 'cancelled' or 'busy'. */
  restart(folder: string, reason: string): Promise<string | null | 'cancelled' | 'busy'>;
}

interface BuilderStore {
  deps: BuilderDeps | null;
  pending: Record<string, PendingState>;
  busy: Record<string, boolean>;
  setDeps(deps: BuilderDeps): void;
  refresh(folder: string): Promise<void>;
  apply(folder: string, keys: Record<string, string>): Promise<string>;
  discard(folder: string): Promise<void>;
  /** Moves a staged rule to another instruction layer (milestone 24). */
  setRuleLayer(folder: string, name: string, layer: string): Promise<void>;
}

const EMPTY: PendingState = { items: [], secrets: [], problems: [] };

export const useBuilder = create<BuilderStore>((set, get) => ({
  deps: null,
  pending: {},
  busy: {},
  setDeps: (deps) => set({ deps }),
  async refresh(folder) {
    const w = await get().deps?.where(folder);
    if (!w) return;
    const state = await readPending(w.pendingDir, w.places).catch(() => EMPTY);
    set({ pending: { ...get().pending, [folder]: state } });
  },
  async apply(folder, keys) {
    const deps = get().deps;
    const w = await deps?.where(folder);
    if (!deps || !w) throw new Error('The folder is not running.');
    set({ busy: { ...get().busy, [folder]: true } });
    try {
      const state = await readPending(w.pendingDir, w.places);
      const missing = state.secrets.filter((s) => !keys[s.name]?.trim());
      if (missing.length) throw new Error(`Type ${missing.map((s) => s.name).join(', ')} first.`);
      const undo = await applyItems(state.items);
      await log(`builder: applied ${state.items.map((i) => `${i.change.delete ? 'delete' : 'write'} ${i.change.kind} ${i.change.group ? `${i.change.group}/` : ''}${i.change.name}`).join(', ')}`);
      if (state.secrets.length) await deps.saveKeys(state.secrets.map((s) => ({ name: s.name, value: keys[s.name]!.trim() })));
      const r = await deps.restart(folder, 'The builder\'s changes were applied.');
      if (r === 'cancelled' || r === 'busy') {
        await undo();
        throw new Error(r === 'busy' ? 'The runtime is starting; nothing was changed. Try again in a moment.' : 'Nothing was changed: the restart was cancelled.');
      }
      if (r && state.items.some((i) => i.change.kind === 'agent')) {
        await undo();
        await deps.restart(folder, 'The builder\'s changes were taken back.');
        throw new Error(`docker-agent rejected an agent file, so every change was taken back.\n\n${r}`);
      }
      await clearPending(w.pendingDir);
      set({ pending: { ...get().pending, [folder]: EMPTY } });
      const n = state.items.length;
      return `${n} change${n === 1 ? '' : 's'} applied${state.secrets.length ? `, ${state.secrets.length} key${state.secrets.length === 1 ? '' : 's'} saved` : ''}.`;
    } finally {
      set({ busy: { ...get().busy, [folder]: false } });
    }
  },
  async setRuleLayer(folder, name, layer) {
    const w = await get().deps?.where(folder);
    if (!w || !(await setRuleLayer(w.pendingDir, name, layer))) return;
    await get().refresh(folder);
  },
  async discard(folder) {
    const w = await get().deps?.where(folder);
    if (w) await clearPending(w.pendingDir);
    await log('builder: discarded the staged changes');
    set({ pending: { ...get().pending, [folder]: EMPTY } });
  },
}));

/** Hook: a folder's staged changes. */
export const usePending = (folder: string | null | undefined): PendingState => useBuilder((s) => (folder ? s.pending[folder] : undefined) ?? EMPTY);
