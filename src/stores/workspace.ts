// What the sidebar may do with the window's folders (roadmap 0.4 milestone 5). main.tsx provides
// the implementations once the window runs; until then every action does nothing.
import { create } from 'zustand';

export interface WorkspaceActions {
  /**
   * Adds a folder (null: choose it in the folder dialog), expands it and starts its runtime.
   * Returns the folder added (null: cancelled or refused, with a message).
   */
  addFolder(path: string | null): Promise<string | null>;
  /** Starts the folder's runtime if it is not running (expanding a folder, opening a chat). */
  ensureStarted(folder: string): Promise<void>;
  setCollapsed(folder: string, collapsed: boolean): Promise<void>;
  /** Asks while a turn runs there, stops its runtime and takes it off the list. */
  remove(folder: string): Promise<void>;
  reloadAgents(folder: string): Promise<void>;
  openInNewWindow(folder: string): Promise<void>;
  reveal(folder: string): Promise<void>;
  /** Opens a chat; starts the folder's runtime first when needed. */
  openChat(folder: string, sessionId: string): Promise<void>;
  /** Shows the Agents screen for a folder. */
  showAgents(folder: string): Promise<void>;
}

const noop = async () => {};
export const useWorkspace = create<{ actions: WorkspaceActions }>(() => ({
  actions: { addFolder: async () => null, ensureStarted: noop, setCollapsed: noop, remove: noop, reloadAgents: noop, openInNewWindow: noop, reveal: noop, openChat: noop, showAgents: noop },
}));

export const workspaceActions = () => useWorkspace.getState().actions;
