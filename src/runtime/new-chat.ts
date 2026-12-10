// What the New chat page (1.1 M2) preselects. Folder: the one "New chat here" asked for, else the
// folder of the last chat started from the page, else the focused folder, else the first; only
// folders of the window count. Agent: the last one used when that folder has it, else the folder's
// default, else the global default (effectiveDefault falls back to the first agent).
import { effectiveDefault } from './agent-files.ts';
import type { NewChatChoice } from '../stores/settings.ts';

export function preselectFolder(folders: string[], requested: string | null, last: NewChatChoice, focused: string | null): string | null {
  for (const f of [requested, last.folder, focused]) if (f && folders.includes(f)) return f;
  return folders[0] ?? null;
}

/** null while the folder's agents are not known yet (its runtime is starting). */
export function preselectAgent(names: string[], last: NewChatChoice, folderDefault: string | null, globalDefault: string): string | null {
  if (!names.length) return null;
  if (last.agent && names.includes(last.agent)) return last.agent;
  return effectiveDefault(folderDefault, globalDefault, names);
}
