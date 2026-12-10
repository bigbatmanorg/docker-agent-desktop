// The Apply card (roadmap 0.8 milestones 16 and 17): the changes the builder staged in this folder,
// each with its diff, a field for every key it needs, and Apply / Discard. Nothing reaches an agent
// file, skill, tool or DOCKER_AGENT_DESKTOP_HOME/.env before Apply.
import { ChevronDown, ChevronRight, Wand2 } from 'lucide-react';
import { useState } from 'react';
import { lineDiff, type PendingItem } from '../../runtime/builder.ts';
import { LAYERS } from '../../runtime/instructions.ts';
import { useBuilder, usePending } from '../../stores/builder.ts';
import { useToasts } from '../../stores/toasts.ts';
import { Badge } from '../kit/badge.tsx';
import { Button } from '../kit/button.tsx';
import { Input } from '../kit/input.tsx';

const KIND: Record<PendingItem['change']['kind'], string> = { agent: 'Agent', skill: 'Skill', 'skill-folder': 'Skill folder', tool: 'Tool', group: 'Tool group', instruction: 'Rule' };

function where(it: PendingItem): string {
  const c = it.change;
  if (c.kind === 'agent') return c.layer === 'project' ? 'this folder' : 'all folders';
  if (c.kind === 'skill' || c.kind === 'skill-folder') return c.layer === 'user' ? 'all folders' : 'this folder';
  if (c.kind === 'tool') return `group ${c.group}`;
  if (c.kind === 'instruction') return it.target;
  return 'tools';
}

function verb(it: PendingItem): { text: string; tone: 'success' | 'primary' | 'destructive' } {
  if (it.after === null) return { text: 'remove', tone: 'destructive' };
  return it.before === null ? { text: 'new', tone: 'success' } : { text: 'change', tone: 'primary' };
}

function Diff({ it }: { it: PendingItem }) {
  const lines = lineDiff(it.before, it.after);
  return (
    <pre aria-label={`Changes of ${it.change.name}`} className="max-h-64 overflow-auto rounded border bg-muted/40 p-2 font-mono text-[11px] leading-4">
      {lines.map((l, i) => (
        <div key={i} className={l.op === '+' ? 'bg-success/15 text-success' : l.op === '-' ? 'bg-destructive/10 text-destructive' : 'text-muted-foreground'}>
          {l.op} {l.text}
        </div>
      ))}
    </pre>
  );
}

/** The files a skill folder adds (1.1 M5); its SKILL.md follows as a diff. */
function TreeFiles({ it }: { it: PendingItem }) {
  const files = it.tree!.files;
  return (
    <div className="ml-5 flex flex-col gap-0.5 text-xs">
      <span className="text-muted-foreground">{files.length} {files.length === 1 ? 'file' : 'files'} into {it.target}; nothing in them is run.</span>
      <ul aria-label={`Files of ${it.change.name}`} className="max-h-40 overflow-auto rounded border bg-muted/40 p-1.5 font-mono text-[11px] leading-4">
        {files.map((f) => <li key={f}>{f}</li>)}
      </ul>
    </div>
  );
}

function Item({ it, folder }: { it: PendingItem; folder: string }) {
  const [open, setOpen] = useState(false);
  const v = verb(it);
  const label = it.change.kind === 'instruction' ? KIND.instruction : `${KIND[it.change.kind]} ${it.change.name}`;
  return (
    <li className="flex flex-col gap-1">
      <button type="button" className="flex items-center gap-1.5 text-left text-[13px]" aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? <ChevronDown className="size-3.5 shrink-0" /> : <ChevronRight className="size-3.5 shrink-0" />}
        <Badge variant={v.tone} className="text-[10px]">{v.text}</Badge>
        <span className="font-medium">{label}</span>
        <span className={it.change.kind === 'instruction' ? 'min-w-0 truncate text-muted-foreground' : 'text-muted-foreground'} title={it.change.kind === 'instruction' ? it.target : undefined}>· {where(it)}</span>
        {it.change.summary ? <span className="min-w-0 truncate text-muted-foreground">— {it.change.summary}</span> : null}
      </button>
      {it.change.kind === 'instruction' ? (
        <label className="ml-5 flex items-center gap-1.5 text-xs text-muted-foreground">
          Save in
          <select aria-label={`Where to save ${it.change.name}`} className="h-7 rounded-md border border-input bg-background px-1.5 text-xs text-foreground"
            value={it.change.layer} onChange={(e) => void useBuilder.getState().setRuleLayer(folder, it.change.name, e.target.value)}>
            {LAYERS.map((l) => <option key={l.id} value={l.id}>{l.label}</option>)}
          </select>
        </label>
      ) : null}
      {open && it.tree ? <TreeFiles it={it} /> : null}
      {open ? <Diff it={it} /> : null}
    </li>
  );
}

export function ApplyCard({ folder }: { folder: string }) {
  const pending = usePending(folder);
  const busy = useBuilder((s) => !!s.busy[folder]);
  const [keys, setKeys] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState<string | null>(null);
  if (!pending.items.length && !pending.secrets.length) return null;
  const apply = async () => {
    setProblem(null);
    try {
      const done = await useBuilder.getState().apply(folder, keys);
      setKeys({});
      useToasts.getState().push({ level: 'info', title: 'Changes applied', body: done });
    } catch (e) {
      setProblem(e instanceof Error ? e.message : String(e));
    }
  };
  const discard = async () => {
    setProblem(null);
    setKeys({});
    await useBuilder.getState().discard(folder);
  };
  const n = pending.items.length;
  return (
    <section aria-label="Staged changes" className="mx-3 mb-2 max-h-[55vh] shrink-0 overflow-auto rounded-lg border-2 border-primary/50 bg-card p-3 shadow-sm">
      <div className="mb-2 flex items-center gap-2 text-[13px] font-semibold">
        <Wand2 className="size-4 text-primary" />
        {n ? `${n} staged change${n === 1 ? '' : 's'}` : 'Keys needed'}
        <span className="text-[11px] font-normal text-muted-foreground">Nothing changes until you apply.</span>
      </div>
      <ul className="mb-2 flex flex-col gap-1.5">
        {pending.items.map((it) => <Item key={`${it.change.kind}|${it.change.group ?? ''}|${it.change.name}`} it={it} folder={folder} />)}
      </ul>
      {pending.secrets.length ? (
        <div className="mb-2 flex flex-col gap-1.5" role="group" aria-label="Keys">
          {pending.secrets.map((s) => (
            <label key={s.name} className="flex flex-col gap-0.5 text-xs">
              <span><span className="font-mono">{s.name}</span> <span className="text-muted-foreground">— {s.purpose}</span></span>
              <Input aria-label={s.name} type="password" autoComplete="off" value={keys[s.name] ?? ''} onChange={(e) => setKeys({ ...keys, [s.name]: e.target.value })} />
            </label>
          ))}
          <span className="text-[11px] text-muted-foreground">Saved in Docker Agent's key file only. The builder never sees them.</span>
        </div>
      ) : null}
      {pending.problems.length ? (
        <ul className="mb-2 text-[11px] text-warning" aria-label="Skipped changes">
          {pending.problems.map((p) => <li key={p}>Skipped: {p}</li>)}
        </ul>
      ) : null}
      {problem ? <div role="alert" className="mb-2 whitespace-pre-wrap rounded bg-destructive/10 px-2 py-1 text-xs text-destructive">{problem}</div> : null}
      <div className="flex gap-2">
        <Button size="sm" disabled={busy} onClick={() => void apply()}>{busy ? 'Applying…' : 'Apply'}</Button>
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => void discard()}>Discard</Button>
      </div>
    </section>
  );
}
