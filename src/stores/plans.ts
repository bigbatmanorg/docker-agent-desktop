// The shared plans (1.2 M4): the last list docker-agent gave, its error, and whether a
// `plan_changed` event made it stale. Read only on request (the Agents screen and its Plans page).
import { create } from 'zustand';
import { parsePlanList, type PlanError, type PlanSummary } from '../runtime/plans.ts';

/** At most one automatic refresh per this many ms while the page is open. */
export const PLANS_REFRESH_MS = 3000;

export function planError(e: unknown): PlanError {
  const reason = (e as { reason?: unknown } | null)?.reason;
  return { reason: typeof reason === 'string' ? reason : null, message: e instanceof Error ? e.message : String(e) };
}

interface PlansState {
  list: PlanSummary[] | null;
  error: PlanError | null;
  loading: boolean;
  /** Bumped by every plan_changed event. */
  changes: number;
  /** `changes` when the list was last read. */
  readAt: number;
  /** Date.now() of the last read. */
  loadedAt: number;
  markChanged(): void;
  /** `run` prints `plans list --json`. */
  load(run: () => Promise<string>): Promise<void>;
}

export const usePlans = create<PlansState>((set, get) => ({
  list: null,
  error: null,
  loading: false,
  changes: 0,
  readAt: 0,
  loadedAt: 0,
  markChanged: () => set((s) => ({ changes: s.changes + 1 })),
  async load(run) {
    if (get().loading) return;
    const at = get().changes;
    set({ loading: true });
    try {
      // A failed read keeps the old list visible, with the error beside it.
      set({ list: parsePlanList(await run()), error: null });
    } catch (e) {
      set({ error: planError(e) });
    } finally {
      set({ loading: false, readAt: at, loadedAt: Date.now() });
    }
  },
}));
