// The models the signed-in ChatGPT account may use (0.7.1): docker-agent's catalog default for the
// `chatgpt` provider can be one the Codex backend refuses for a ChatGPT account, so the model menu
// and the provider form use the account's own list. Kept in memory per window; the helper reads
// the sign-in, and no token passes through here.
import { create } from 'zustand';
import { join } from '../platform/paths.ts';
import { chatgptModels } from './agent-ops.ts';

interface ChatGPTModelsStore {
  /** Model ids in Codex CLI's order; null before a list arrived. */
  ids: string[] | null;
  error: string | null;
  loading: boolean;
  /** The access token had expired: nothing was listed (docker-agent renews it with the next message). */
  expired: boolean;
  /** Lists the models once per window; `force` lists them again (refresh, after a sign-in). */
  load(app: { bridge: string; home: string }, force?: boolean): Promise<void>;
  /** Forgets the list (sign-out). */
  reset(): void;
}

let inFlight: Promise<void> | null = null;

export const useChatGPTModels = create<ChatGPTModelsStore>((set, get) => ({
  ids: null,
  error: null,
  loading: false,
  expired: false,
  async load(app, force = false) {
    if (inFlight) return inFlight;
    if (!force && (get().ids || get().error || get().expired)) return;
    set({ loading: true, error: null, expired: false });
    inFlight = chatgptModels(app.bridge, join(app.home, 'engine', 'config')).then(
      // An expired sign-in lists nothing new; a list read earlier in this window stays.
      (models) => set({ ids: models ? models.map((m) => m.id) : get().ids, expired: !models, error: null, loading: false }),
      (e: unknown) => set({ ids: null, expired: false, error: e instanceof Error ? e.message : String(e), loading: false }),
    ).finally(() => {
      inFlight = null;
    });
    return inFlight;
  },
  reset: () => set({ ids: null, error: null, loading: false, expired: false }),
}));
