// What expanding, collapsing and removing a folder of the sidebar do (roadmap 0.4 milestone 5),
// with the effects injected so the decisions are tested without a window.
import { removeWorkspaceFolder, setCollapsed, type Workspace } from '../stores/settings.ts';

export interface FolderOps {
  /** Changes the workspace in settings.json. */
  save(change: (w: Workspace) => Workspace): Promise<void>;
  ensureStarted(folder: string): Promise<void>;
  stop(folder: string): Promise<void>;
  /** Forgets the folder in the stores of this window. */
  forget(folder: string): void;
  turnRunning(folder: string): boolean;
  /** Asks whether to remove a folder in which a turn runs. */
  ask(folder: string): Promise<boolean>;
}

/** Expanding starts the folder's runtime; collapsing keeps it running. */
export async function setFolderCollapsed(ops: FolderOps, folder: string, collapsed: boolean): Promise<void> {
  await ops.save((w) => setCollapsed(w, folder, collapsed));
  if (!collapsed) await ops.ensureStarted(folder);
}

/** "Remove from sidebar": asks while a turn runs there, then stops the runtime. False = kept. */
export async function removeFromSidebar(ops: FolderOps, folder: string): Promise<boolean> {
  if (ops.turnRunning(folder) && !(await ops.ask(folder))) return false;
  await ops.stop(folder);
  ops.forget(folder);
  await ops.save((w) => removeWorkspaceFolder(w, folder));
  return true;
}
