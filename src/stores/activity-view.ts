// Open and closed disclosures of the compact activity view (roadmap 0.5 milestone 13, spec
// docs/ACTIVITY-VIEW.md 4.5): per chat, per row key; `true` opened and `false` closed by the user,
// absent = automatic. In memory only. A chat's entries go when the chat leaves the window (evicted,
// deleted, its folder removed).
import { create } from 'zustand';
import { useConversations } from './conversations.ts';

interface ActivityViewStore {
  expanded: Record<string, Record<string, boolean>>;
  /** Sets keys of one chat (several at once: opening a member opens its subgroup and group). */
  set(chat: string, keys: string[], open: boolean): void;
  drop(chats: string[]): void;
}

export const useActivityView = create<ActivityViewStore>((set, get) => ({
  expanded: {},
  set(chat, keys, open) {
    const cur = get().expanded[chat] ?? {};
    if (keys.every((k) => cur[k] === open)) return;
    const next = { ...cur };
    for (const k of keys) next[k] = open;
    set({ expanded: { ...get().expanded, [chat]: next } });
  },
  drop(chats) {
    const all = get().expanded;
    if (!chats.some((c) => c in all)) return;
    const next = { ...all };
    for (const c of chats) delete next[c];
    set({ expanded: next });
  },
}));

/** The stored state of one disclosure (undefined: automatic). */
export function useExpanded(chat: string, key: string): boolean | undefined {
  return useActivityView((s) => s.expanded[chat]?.[key]);
}

// Chats that are no longer open lose their state.
useConversations.subscribe((s, prev) => {
  if (s.open === prev.open) return;
  const gone = Object.keys(useActivityView.getState().expanded).filter((c) => !(c in s.open));
  if (gone.length) useActivityView.getState().drop(gone);
});
