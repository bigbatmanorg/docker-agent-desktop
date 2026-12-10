// The built-in agents' shared memory (roadmap 0.5 milestone 4, architecture sections 3.4d and 5):
// the entries Docker Agent lists and deletes through `docker-agent-desktop-bridge memory`, never through the model, and the
// compact timeline text of the memory tools.
import { create } from 'zustand';
import { spawnHelper } from '../platform/proc.ts';

export interface MemoryEntry { id: string; createdAt: string; memory: string; category: string }

export type MemoryRequest = { db: string; op: 'list' } | { db: string; op: 'delete'; id: string };
/** Runs `docker-agent-desktop-bridge memory`; resolves with the entries (list) or [] (delete); throws the helper's message. */
export type MemoryRunner = (req: MemoryRequest) => Promise<MemoryEntry[]>;

export function helperMemory(bridge: string): MemoryRunner {
  return async (req) => {
    const proc = await spawnHelper(bridge, ['memory']);
    let entries: MemoryEntry[] | null = null;
    let done = false;
    let error: string | null = null;
    proc.onLine((line) => {
      try {
        const ev = JSON.parse(line) as { event?: string; entries?: unknown; message?: string };
        if (ev.event === 'memories' && Array.isArray(ev.entries)) entries = ev.entries.filter(validEntry);
        else if (ev.event === 'done') done = true;
        else if (ev.event === 'error') error = ev.message ?? 'unknown error';
      } catch {
        // not JSON: ignore
      }
    });
    await proc.writeLine(JSON.stringify(req));
    await proc.closeStdin();
    const code = await proc.exited;
    if (code === 0 && (entries || done)) return entries ?? [];
    throw new Error(error ?? (proc.stderrText().trim() || `docker-agent-desktop-bridge memory exited with ${code}`));
  };
}

function validEntry(e: unknown): e is MemoryEntry {
  const o = e as Record<string, unknown>;
  return !!o && typeof o.id === 'string' && typeof o.memory === 'string' && typeof o.createdAt === 'string' && typeof o.category === 'string';
}

interface MemoryStore {
  db: string | null;
  runner: MemoryRunner | null;
  entries: MemoryEntry[] | null;
  error: string | null;
  loading: boolean;
  setup(db: string, runner: MemoryRunner): void;
  load(): Promise<void>;
  remove(id: string): Promise<void>;
}

export const useMemory = create<MemoryStore>((set, get) => ({
  db: null,
  runner: null,
  entries: null,
  error: null,
  loading: false,
  setup: (db, runner) => set({ db, runner }),
  async load() {
    const { db, runner } = get();
    if (!db || !runner) return;
    set({ loading: true });
    try {
      set({ entries: await runner({ db, op: 'list' }), error: null, loading: false });
    } catch (e) {
      set({ error: e instanceof Error ? e.message : String(e), loading: false });
    }
  },
  async remove(id) {
    const { db, runner } = get();
    if (!db || !runner) return;
    await runner({ db, op: 'delete', id });
    set({ entries: (get().entries ?? []).filter((e) => e.id !== id) });
    await get().load();
  },
}));

export const MEMORY_TOOLS = new Set(['add_memory', 'update_memory', 'delete_memory', 'search_memories', 'get_memories']);

/** "Remembered: …" and friends for a memory tool call; null for other tools. */
export function memorySummary(name: string, args: unknown, known?: MemoryEntry[] | null): string | null {
  if (!MEMORY_TOOLS.has(name)) return null;
  const a = (args && typeof args === 'object' ? args : {}) as Record<string, unknown>;
  const text = typeof a.memory === 'string' ? a.memory : '';
  const cat = typeof a.category === 'string' && a.category ? ` (${a.category})` : '';
  switch (name) {
    case 'add_memory':
      return `Remembered: ${text}${cat}`;
    case 'update_memory':
      return `Updated memory: ${text}${cat}`;
    case 'search_memories':
      return `Searched memory${typeof a.query === 'string' && a.query ? `: ${a.query}` : ''}${cat}`;
    case 'get_memories':
      return 'Read all memories';
    default: {
      const id = typeof a.id === 'string' ? a.id : '';
      const entry = known?.find((e) => e.id === id);
      return entry ? `Forget memory: ${entry.memory}${entry.category ? ` (${entry.category})` : ''}` : `Forget memory ${id}`;
    }
  }
}
