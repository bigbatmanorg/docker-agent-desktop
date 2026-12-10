// The built-in agents' shared memory on the Agents screen (roadmap 0.5 milestone 4): the entries,
// newest first, with Delete per entry. Read and deleted through `docker-agent-desktop-bridge memory`, never through
// the model.
import { Brain, RefreshCw, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { log } from '../../log.ts';
import { useMemory } from '../../runtime/memory.ts';
import { Badge } from '../kit/badge.tsx';
import { Button } from '../kit/button.tsx';
import { confirmAction } from '../kit/confirm.tsx';
import { formatDate } from '../utils.ts';

/** "Memory (N entries)": the nav entry under the agent list. */
export function MemoryNavItem({ active, onClick }: { active: boolean; onClick(): void }) {
  const entries = useMemory((s) => s.entries);
  const load = useMemory((s) => s.load);
  useEffect(() => {
    void load();
  }, [load]);
  const n = entries?.length;
  return (
    <button className={`flex items-center gap-1.5 rounded-md px-2 py-1.5 text-left text-[13px] font-medium hover:bg-accent ${active ? 'bg-accent' : ''}`} aria-current={active ? 'page' : undefined} onClick={onClick}>
      <Brain className="size-4 text-muted-foreground" />
      Memory{n === undefined ? '' : ` (${n} ${n === 1 ? 'entry' : 'entries'})`}
    </button>
  );
}

export function MemoryPanel() {
  const entries = useMemory((s) => s.entries);
  const error = useMemory((s) => s.error);
  const loading = useMemory((s) => s.loading);
  const load = useMemory((s) => s.load);
  const remove = useMemory((s) => s.remove);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    void load();
  }, [load]);
  const del = async (id: string, text: string) => {
    const ok = await confirmAction({ title: 'Delete this memory?', body: `“${text}” is removed for every built-in agent. This cannot be undone.`, confirmLabel: 'Delete', destructive: true });
    if (!ok) return;
    try {
      setProblem(null);
      await remove(id);
      await log(`memory: deleted ${id}`);
    } catch (e) {
      setProblem(e instanceof Error ? e.message : String(e));
    }
  };
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-4" aria-label="Memory">
      <div className="flex items-center gap-2">
        <Brain className="size-5 text-muted-foreground" />
        <h2 className="text-[15px] font-semibold">Memory{entries ? ` (${entries.length} ${entries.length === 1 ? 'entry' : 'entries'})` : ''}</h2>
        <Button size="icon-sm" variant="ghost" aria-label="Refresh memory" className="ml-auto" disabled={loading} onClick={() => void load()}>
          <RefreshCw className={loading ? 'animate-spin' : ''} />
        </Button>
      </div>
      <p className="text-[13px] text-muted-foreground">
        What the built-in agents (assistant and the team) remember about you and your work, shared by every chat and folder.
        They save and update entries by themselves; each one shows in the chat as “Remembered: …”.
      </p>
      {error ? <p className="text-xs text-destructive" role="alert">Couldn't read the memory: {error}</p> : null}
      {problem ? <p className="text-xs text-destructive" role="alert">{problem}</p> : null}
      {entries && entries.length === 0 ? <p className="text-xs text-muted-foreground">Nothing remembered yet.</p> : null}
      <ul className="flex flex-col gap-1.5">
        {(entries ?? []).map((e) => (
          <li key={e.id} className="flex items-start gap-2 rounded-md border px-3 py-2" aria-label={`Memory ${e.memory}`}>
            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
              <span className="whitespace-pre-wrap break-words text-[13px]">{e.memory}</span>
              <span className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                {e.category ? <Badge variant="outline">{e.category}</Badge> : null}
                {e.createdAt ? formatDate(e.createdAt) : null}
              </span>
            </div>
            <Button size="icon-sm" variant="ghost" aria-label={`Delete memory ${e.memory}`} onClick={() => void del(e.id, e.memory)}>
              <Trash2 />
            </Button>
          </li>
        ))}
      </ul>
    </div>
  );
}
