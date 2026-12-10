// Settings, Instructions (roadmap 0.8 milestone 24): every instruction file the built-in agents
// can read, layer by layer, with its path, whether it exists, its size and whether the last turn
// loaded it; a switch per file (settings.json `instructionSources`), Open, and an editor for Docker Agent's
// own files (layers 2 and 4, created on first save).
import { FileText } from 'lucide-react';
import { useEffect, useState } from 'react';
import { LAYERS, OWN_SOURCES, type StackEntry } from '../../runtime/instructions.ts';
import { errText } from '../../stores/conversations.ts';
import { useInstructions } from '../../stores/instructions.ts';
import { useSettings } from '../../stores/settings.ts';
import { Badge } from '../kit/badge.tsx';
import { Button } from '../kit/button.tsx';

const size = (n: number) => (n < 1024 ? `${n} B` : `${(n / 1024).toFixed(1)} KiB`);

function stateBadge(e: StackEntry, lastTurn: boolean | null): { text: string; tone: 'success' | 'default' | 'outline' | 'warning' } {
  if (e.state === 'off') return { text: 'off', tone: 'outline' };
  if (e.state === 'duplicate') return { text: 'left out', tone: 'default' };
  if (e.state === 'missing') return { text: e.exists ? 'not loaded' : 'no file', tone: e.exists ? 'warning' : 'outline' };
  return lastTurn === false ? { text: 'not loaded on the last turn', tone: 'warning' } : { text: 'loaded', tone: 'success' };
}

function Editor({ entry, onDone }: { entry: StackEntry; onDone(): void }) {
  const deps = useInstructions((s) => s.deps);
  const [text, setText] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  useEffect(() => {
    void deps?.read(entry.path).then(setText).catch((e) => setStatus(errText(e)));
  }, [deps, entry.path]);
  if (text === null) return <p className="text-xs text-muted-foreground">{status ?? 'Reading…'}</p>;
  const save = async () => {
    setStatus('Saving…');
    try {
      const r = await deps!.write(entry.path, text);
      if (r === 'done') onDone();
      else setStatus(null);
    } catch (e) {
      setStatus(errText(e));
    }
  };
  return (
    <div className="flex flex-col gap-1.5">
      <textarea aria-label={`Text of ${entry.path}`} className="min-h-28 rounded-md border border-input bg-background p-2 font-mono text-xs" value={text} spellCheck={false}
        onChange={(e) => setText(e.target.value)} />
      <div className="flex items-center gap-2">
        <Button size="sm" disabled={!entry.exists && !text.trim()} onClick={() => void save()}>Save</Button>
        <Button size="sm" variant="ghost" onClick={onDone}>Cancel</Button>
        {status ? <span role="status" className="text-xs text-muted-foreground">{status}</span> : null}
      </div>
    </div>
  );
}

function Row({ e, lastTurn }: { e: StackEntry; lastTurn: boolean | null }) {
  const deps = useInstructions((s) => s.deps);
  const folder = useInstructions((s) => s.folder);
  const switches = useSettings((s) => s.settings.instructionSources);
  const [editing, setEditing] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const on = switches[e.id] !== false;
  const b = stateBadge(e, lastTurn);
  const toggle = async () => {
    setProblem(null);
    try {
      const next = { ...switches };
      if (on) next[e.id] = false;
      else delete next[e.id];
      if ((await deps!.setSwitches(next)) === 'done') await useInstructions.getState().load(folder);
    } catch (err) {
      setProblem(errText(err));
    }
  };
  const done = () => {
    setEditing(false);
    void useInstructions.getState().load(folder);
  };
  return (
    <li className="flex flex-col gap-1 rounded-md border px-2 py-1.5" aria-label={e.path}>
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <span className="min-w-0 flex-1 truncate font-mono" title={e.path}>{e.path}</span>
        <Badge variant={b.tone} className="text-[10px]">{b.text}</Badge>
        {e.exists ? <span className="text-muted-foreground">{size(e.size)}</span> : null}
        {e.exists || !on ? (
          <label className="flex items-center gap-1">
            <input type="checkbox" role="switch" aria-label={`Use ${e.path}`} checked={on} onChange={() => void toggle()} />
            <span>Use</span>
          </label>
        ) : null}
        {e.exists ? <Button size="sm" variant="outline" className="h-6 px-2 text-[11px]" aria-label={`Open ${e.path}`} onClick={() => void deps?.open(e.path)}>Open</Button> : null}
        {OWN_SOURCES.has(e.id) && !editing ? (
          <Button size="sm" variant="outline" className="h-6 px-2 text-[11px]" aria-label={`Edit ${e.path}`} onClick={() => setEditing(true)}>{e.exists ? 'Edit' : 'Create'}</Button>
        ) : null}
      </div>
      {e.note && (e.state === 'duplicate' || (e.state === 'missing' && e.exists)) ? <span className="text-[11px] text-muted-foreground">{e.note}</span> : null}
      {problem ? <span role="alert" className="text-[11px] text-destructive">{problem}</span> : null}
      {editing ? <Editor entry={e} onDone={done} /> : null}
    </li>
  );
}

export function Instructions({ folder }: { folder: string | null }) {
  const stack = useInstructions((s) => s.stack);
  const record = useInstructions((s) => s.record);
  const error = useInstructions((s) => s.error);
  useEffect(() => {
    void useInstructions.getState().load(folder);
  }, [folder]);
  const loadedLast = record ? new Set(record.loaded.map((l) => l.path)) : null;
  return (
    <section className="flex flex-col gap-2" aria-label="Instructions">
      <h3 className="flex items-center gap-2 text-[13px] font-semibold">
        <FileText className="size-4 text-muted-foreground" /> Instructions
      </h3>
      <p className="text-xs text-muted-foreground">
        The built-in agents read these files on every turn, from the most general to the most specific; when two disagree, the later one wins.
        A copy of a file already loaded is left out. Rules an agent saves for you appear in a card you apply.
        {folder ? <> Folder: <span className="font-mono">{folder}</span>.</> : ' Open a chat to see the files of its folder.'}
      </p>
      {record?.at ? (
        <p className="text-[11px] text-muted-foreground" aria-label="Last turn">
          Last turn ({new Date(record.at).toLocaleString()}): {record.loaded.length} file{record.loaded.length === 1 ? '' : 's'} loaded.
        </p>
      ) : null}
      {error ? <p role="alert" className="text-xs text-destructive">{error}</p> : null}
      {LAYERS.map((l) => {
        const entries = stack.filter((e) => e.layer === l.id);
        if (!entries.length) return null;
        return (
          <div key={l.id} className="flex flex-col gap-1" role="group" aria-label={l.label}>
            <div className="text-xs font-medium">{l.label} <span className="font-normal text-muted-foreground">— {l.note}</span></div>
            <ul className="flex flex-col gap-1">
              {entries.map((e) => <Row key={e.id} e={e} lastTurn={loadedLast && e.state === 'loaded' ? loadedLast.has(e.path) : null} />)}
            </ul>
          </div>
        );
      })}
    </section>
  );
}
