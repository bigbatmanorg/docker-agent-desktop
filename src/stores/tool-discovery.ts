// The last tool discovery of each staged agent file (1.2 M1), shared by the Tools section and the
// MCP servers section of the Agents screen. A result belongs to the file's content when it ran: a
// changed file shows no result until the user discovers again. Nothing here starts a discovery by
// itself.
import { create } from 'zustand';
import { parseToolsets, type Discovery } from '../runtime/tools.ts';

interface Entry { hash: string; discovery: Discovery }

interface ToolDiscoveryStore {
  byFile: Record<string, Entry>;
  /** Staged files with a discovery running. */
  running: Record<string, true>;
}

export const useToolDiscovery = create<ToolDiscoveryStore>(() => ({ byFile: {}, running: {} }));

/** The discovery of `file` when its content still has `hash`. */
export function discoveryFor(s: ToolDiscoveryStore, file: string | null, hash: string | null): Discovery | null {
  if (!file || !hash) return null;
  const e = s.byFile[file];
  return e && e.hash === hash ? e.discovery : null;
}

/**
 * Runs one discovery of `file` (content hash `hash`) with `list`, which returns the `debug toolsets
 * --json` output or throws (an error with `timedOut` for the helper's time limit). A second call
 * while one runs for the same file does nothing.
 */
export async function discoverTools(file: string, hash: string, list: () => Promise<string>, now: () => number = Date.now): Promise<Discovery | null> {
  if (useToolDiscovery.getState().running[file]) return null;
  useToolDiscovery.setState((s) => ({ running: { ...s.running, [file]: true } }));
  let discovery: Discovery;
  try {
    discovery = { state: 'done', at: now(), tools: parseToolsets(await list()) };
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e);
    discovery = { state: (e as { timedOut?: boolean })?.timedOut ? 'timeout' : 'failed', at: now(), error };
  }
  useToolDiscovery.setState((s) => {
    const running = { ...s.running };
    delete running[file];
    return { running, byFile: { ...s.byFile, [file]: { hash, discovery } } };
  });
  return discovery;
}
