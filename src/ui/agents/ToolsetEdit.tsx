// Adding and removing toolsets of the app's own agent files (1.2 M2): the type picker of a member
// and the review of a change (diff, then Apply: check with docker-agent, write, restart).
import { ExternalLink, Plus } from 'lucide-react';
import { useEffect, useState } from 'react';
import { diffHunks, lineDiff } from '../../client/line-diff.ts';
import { listToolsetTypes } from '../../runtime/agent-ops.ts';
import { isOneClick, parseToolsetTypes, type ToolsetType } from '../../runtime/toolset-edit.ts';
import type { AgentControl } from '../../stores/agents.ts';
import { Button } from '../kit/button.tsx';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '../kit/dialog.tsx';
import { Spinner } from '../kit/misc.tsx';
import { openLink } from '../links.tsx';
import { engine } from './engine.ts';

/** What the Tools section may change: the file text it was read as, and how a change is applied. */
export interface ToolsetEditor {
  text: string;
  /** Checks `after` with docker-agent, writes it if the file is still `text`, restarts; throws why not. */
  apply(after: string, reason: string): Promise<void>;
}

export interface Review { title: string; reason: string; after: string; confirmLabel: string; destructive?: boolean }

/** The toolset types of an engine binary, listed once per binary. */
const typeCache = new Map<string, Promise<ToolsetType[]>>();
export async function toolsetTypes(control: AgentControl): Promise<ToolsetType[]> {
  let p = typeCache.get(control.runtime);
  if (!p) {
    p = (async () => parseToolsetTypes(await listToolsetTypes(control.bridge, await engine(control))))();
    typeCache.set(control.runtime, p);
    p.catch(() => typeCache.delete(control.runtime));
  }
  return p;
}
/** Tests only. */
export const clearToolsetTypes = () => typeCache.clear();

export function AddToolsetPicker({ member, control, present, onPick, onClose }: {
  member: string; control: AgentControl; present: string[]; onPick(type: string): void; onClose(): void;
}) {
  const [types, setTypes] = useState<ToolsetType[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    toolsetTypes(control).then((t) => live && setTypes(t), (e) => live && setError(e instanceof Error ? e.message : String(e)));
    return () => {
      live = false;
    };
  }, [control]);
  const simple = (types ?? []).filter((t) => isOneClick(t.type) && !present.includes(t.type));
  const other = (types ?? []).filter((t) => !isOneClick(t.type));
  return (
    <div className="flex flex-col gap-1.5 rounded-md border bg-card p-2 text-xs" role="group" aria-label={`Add a toolset to ${member}`}>
      <div className="flex items-center gap-2">
        <span className="font-medium">Add a toolset to {member}</span>
        <Button size="sm" variant="ghost" className="ml-auto" onClick={onClose}>Close</Button>
      </div>
      {error ? <pre role="alert" className="whitespace-pre-wrap rounded-md bg-destructive/10 p-2 text-destructive">{error}</pre> : null}
      {!types && !error ? <span className="text-muted-foreground"><Spinner /> Asking docker-agent for its toolset types…</span> : null}
      {types ? (
        <>
          <ul className="flex flex-col gap-0.5" aria-label="Toolsets you can add">
            {simple.map((t) => (
              <li key={t.type} className="flex items-center gap-2">
                <Button size="sm" variant="outline" aria-label={`Add ${t.type}`} onClick={() => onPick(t.type)}><Plus /> {t.type}</Button>
                <span className="text-muted-foreground">{t.summary}</span>
              </li>
            ))}
            {!simple.length ? <li className="text-muted-foreground">{member} already has every toolset that needs no settings.</li> : null}
          </ul>
          <details>
            <summary className="cursor-default text-muted-foreground">Toolsets that need settings (add them in the YAML with Edit)</summary>
            <ul className="mt-1 flex flex-col gap-0.5" aria-label="Toolsets that need settings">
              {other.map((t) => (
                <li key={t.type} className="flex items-center gap-2">
                  <span className="w-28 shrink-0 font-mono">{t.type}</span>
                  <span className="min-w-0 flex-1 text-muted-foreground">{t.summary}</span>
                  {t.docs ? <Button size="sm" variant="ghost" aria-label={`Documentation of ${t.type}`} onClick={() => void openLink(t.docs)}><ExternalLink /> Docs</Button> : null}
                </li>
              ))}
            </ul>
          </details>
        </>
      ) : null}
    </div>
  );
}

function DiffView({ before, after }: { before: string; after: string }) {
  const hunks = diffHunks(lineDiff(before, after));
  return (
    <pre aria-label="Changes" className="max-h-72 overflow-auto rounded border bg-muted/40 p-2 font-mono text-[11px] leading-4">
      {hunks.map((l, i) => l === null
        ? <div key={i} className="text-muted-foreground">…</div>
        : <div key={i} className={l.op === '+' ? 'bg-success/15 text-success' : l.op === '-' ? 'bg-destructive/10 text-destructive' : 'text-muted-foreground'}>{l.op} {l.line}</div>)}
    </pre>
  );
}

export function ReviewDialog({ review, editor, onClose }: { review: Review; editor: ToolsetEditor; onClose(): void }) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const apply = async () => {
    setBusy(true);
    setProblem(null);
    try {
      await editor.apply(review.after, review.reason);
      onClose();
    } catch (e) {
      setProblem(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open onOpenChange={(o) => { if (!o && !busy) onClose(); }}>
      <DialogContent wide aria-describedby={undefined} className="flex max-h-[85vh] flex-col">
        <DialogHeader>
          <DialogTitle>{review.title}</DialogTitle>
        </DialogHeader>
        <DiffView before={editor.text} after={review.after} />
        {problem ? <pre role="alert" className="max-h-40 overflow-auto whitespace-pre-wrap rounded-md bg-destructive/10 p-2 text-xs text-destructive">{problem}</pre> : null}
        <DialogFooter className="items-center">
          <span className="mr-auto text-[11px] text-muted-foreground">Apply checks the file with docker-agent, saves it and restarts the runtime; chats use the change after the restart.</span>
          <Button variant="ghost" disabled={busy} onClick={onClose}>Cancel</Button>
          <Button variant={review.destructive ? 'destructive' : 'default'} disabled={busy} onClick={() => void apply()}>
            {busy ? <Spinner /> : null} {review.confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
