// Presentation state of OpenUI blocks in replies (roadmap milestone 14, docs/GENERATIVE-UI.md
// section 10): per chat and block key, the form values (`onStateUpdate` snapshots, passed back as
// `initialState` when a row remounts) and whether the block already sent its message; plus the
// replies that streamed in this app run (an action of any other reply goes to the composer). In
// memory only; a chat's entries go when the chat leaves the window.
import { create } from 'zustand';
import { useConversations } from './conversations.ts';

interface OpenUIStateStore {
  forms: Record<string, Record<string, Record<string, unknown>>>;
  sent: Record<string, Record<string, true>>;
  /** Response keys (`m:<messageId>` or item id) seen while streaming in this app run. */
  live: Record<string, true>;
  setForm(chat: string, block: string, state: Record<string, unknown>): void;
  /** Marks a block as sent; false when it already was (a second click sends nothing). */
  markSent(chat: string, block: string): boolean;
  markLive(response: string): void;
  drop(chats: string[]): void;
}

export const useOpenUIState = create<OpenUIStateStore>((set, get) => ({
  forms: {},
  sent: {},
  live: {},
  setForm(chat, block, state) {
    set({ forms: { ...get().forms, [chat]: { ...get().forms[chat], [block]: state } } });
  },
  markSent(chat, block) {
    if (get().sent[chat]?.[block]) return false;
    set({ sent: { ...get().sent, [chat]: { ...get().sent[chat], [block]: true } } });
    return true;
  },
  markLive(response) {
    if (get().live[response]) return;
    set({ live: { ...get().live, [response]: true } });
  },
  drop(chats) {
    const { forms, sent } = get();
    if (!chats.some((c) => c in forms || c in sent)) return;
    const f = { ...forms };
    const s = { ...sent };
    for (const c of chats) {
      delete f[c];
      delete s[c];
    }
    set({ forms: f, sent: s });
  },
}));

// Chats that are no longer open lose their state.
useConversations.subscribe((s, prev) => {
  if (s.open === prev.open) return;
  const gone = Object.keys(prev.open).filter((id) => !(id in s.open));
  if (gone.length) useOpenUIState.getState().drop(gone);
});
