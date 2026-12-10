// The compact activity view (roadmap 0.5 milestone 13, spec docs/ACTIVITY-VIEW.md): rows from
// projectActivity() — activity groups that open level by level (group → subgroups → calls → the
// existing tool card), assistant text, attention rows as before — and the "View" menu. Open and
// closed state lives in the activity-view store so it survives remounts of virtual rows.
import { AlertTriangle, BookOpen, Brain, Check, ChevronDown, ChevronRight, CircleX, Database, FilePen, FilePlus, FileText, FileX, FolderTree, GitBranch, Globe, ListTodo, Loader2, MessageCircleQuestion, Rows3, Search, Terminal, Wrench, type LucideIcon } from 'lucide-react';
import { createContext, memo, useContext, useEffect, useRef, useState } from 'react';
import { projectActivity, subgroupLabel, toolFailed, type Activity, type ActivityGroup, type ActivitySubgroup, type Category, type FoldedTurn, type Row } from '../../client/activity.ts';
import type { TimelineItem } from '../../client/reducer.ts';
import { useActivityView, useExpanded } from '../../stores/activity-view.ts';
import { useSettings, type ChatView, type GenUi } from '../../stores/settings.ts';
import { useToasts } from '../../stores/toasts.ts';
import { RowErrorBoundary } from '../ErrorBoundary.tsx';
import { Button } from '../kit/button.tsx';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '../kit/menu.tsx';
import { cn } from '../utils.ts';
import { DelegationItem, TimelineRow, ToolBody, ToolStatusBadge } from './TimelineItems.tsx';

/** How long a finished group keeps its last label before it collapses, and the collapse itself (spec 4.7). */
export const HOLD_MS = 1600;
export const COLLAPSE_MS = 200;
const MEMBERS_SHOWN = 50;

const ICON: Record<Category, LucideIcon> = {
  thinking: Brain, read: FileText, search: Search, explore: FolderTree, edit: FilePen, create: FilePlus, delete: FileX, command: Terminal,
  web: Globe, plan: ListTodo, skill: BookOpen, memory: Database, delegate: GitBranch, ask: MessageCircleQuestion, generic: Wrench,
};

interface Ctx { chatId: string; groups: Map<string, TimelineItem[]>; active: boolean; collapse: boolean }
const ActivityCtx = createContext<Ctx>({ chatId: '', groups: new Map(), active: false, collapse: true });

export function ActivityProvider({ value, children }: { value: Ctx; children: React.ReactNode }) {
  return <ActivityCtx.Provider value={value}>{children}</ActivityCtx.Provider>;
}

function useOpen(key: string, auto: boolean, also: string[] = []): [boolean, (open: boolean) => void] {
  const { chatId } = useContext(ActivityCtx);
  const stored = useExpanded(chatId, key);
  const set = useActivityView((s) => s.set);
  // Opening something also opens what holds it; closing closes only itself.
  return [stored ?? auto, (open) => set(chatId, open ? [key, ...also] : [key], open)];
}

/** A short target of a call from its parsed arguments: path, command, address, query (plain text). */
export function shortTarget(item: Extract<TimelineItem, { kind: 'tool' }>): string {
  if (!item.argsValid || !item.args || typeof item.args !== 'object') return '';
  const a = item.args as Record<string, unknown>;
  const v = [a.path, a.cmd, a.url, a.query, a.name, a.agent, Array.isArray(a.paths) ? a.paths[0] : undefined].find((x) => typeof x === 'string' && x.trim());
  const s = typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '';
  return s.length > 80 ? `${s.slice(0, 79)}…` : s;
}

const Chevron = ({ open }: { open: boolean }) => (open ? <ChevronDown aria-hidden className="size-3.5 shrink-0" /> : <ChevronRight aria-hidden className="size-3.5 shrink-0" />);

function Status({ running, waiting, failed, live }: { running: number; waiting: number; failed: number; live: boolean }) {
  return (
    <span className="ml-auto flex shrink-0 items-center gap-1.5 text-[11px]">
      {waiting ? (
        <span className="flex items-center gap-1 text-warning">
          <AlertTriangle aria-hidden className="size-3.5" /> Waiting for approval
        </span>
      ) : null}
      {failed ? (
        <span className="flex items-center gap-1 text-destructive">
          <CircleX aria-hidden className="size-3.5" /> {live ? `${failed} failed` : null}
        </span>
      ) : null}
      {running && !waiting ? <Loader2 aria-hidden className="size-3.5 animate-spin text-primary motion-reduce:animate-none" /> : null}
    </span>
  );
}

/** One member line (level 3) and its body (level 4): a call, the reasoning, a delegation or a note. */
function MemberRow({ a, sub, group }: { a: Activity; sub: string; group: string }) {
  const { chatId, groups, active } = useContext(ActivityCtx);
  const failed = a.kind === 'tool' && (toolFailed(a.item) || a.item.status === 'awaiting-approval');
  const [open, setOpen] = useOpen(a.key, failed, [sub, group]);
  if (a.kind === 'empty') return null;
  if (a.kind === 'note') return <div className="truncate pl-6 text-[11px] text-muted-foreground" title={a.item.text}>{a.item.eventType}: {a.item.text}</div>;
  if (a.kind === 'delegation') {
    return (
      <DelegationItem
        item={a.item}
        sessionId={chatId}
        groups={groups}
        open={open}
        onOpen={setOpen}
        renderChildren={(items) => <CompactRows items={items} active={active && a.item.status === 'running'} />}
      />
    );
  }
  if (a.kind === 'reasoning') {
    return (
      <div>
        <button className="flex w-full items-center gap-1.5 rounded px-1.5 py-0.5 text-left text-[11px] text-muted-foreground hover:bg-accent" aria-expanded={open} onClick={() => setOpen(!open)}>
          <Chevron open={open} />
          <Brain aria-hidden className="size-3.5" /> Reasoning ({a.item.reasoning.length.toLocaleString()} chars)
        </button>
        {open ? <div className="ml-6 mt-0.5 whitespace-pre-wrap border-l-2 pl-2 text-xs text-muted-foreground">{a.item.reasoning}</div> : null}
      </div>
    );
  }
  const Icon = ICON[a.category];
  const target = shortTarget(a.item);
  return (
    <div className={cn(open && 'rounded-md border', a.item.status === 'awaiting-approval' && 'border-warning')}>
      <button
        className="flex w-full items-center gap-1.5 rounded px-1.5 py-0.5 text-left text-xs hover:bg-accent"
        aria-expanded={open}
        aria-label={`${a.item.name}${target ? ` ${target}` : ''}, ${toolFailed(a.item) && a.item.status === 'done' ? 'failed' : a.item.status}`}
        onClick={() => setOpen(!open)}
      >
        <Chevron open={open} />
        <Icon aria-hidden className={cn('size-3.5 shrink-0', toolFailed(a.item) ? 'text-destructive' : 'text-muted-foreground')} />
        <span className="shrink-0 font-mono font-medium">{a.item.name}</span>
        {target ? <span className="min-w-0 truncate text-muted-foreground">{target}</span> : null}
        {a.item.agent ? <span className="shrink-0 text-[11px] text-muted-foreground">· {a.item.agent}</span> : null}
        <ToolStatusBadge item={a.item} failed={toolFailed(a.item)} className="ml-auto shrink-0" />
      </button>
      {open ? <ToolBody item={a.item} /> : null}
    </div>
  );
}

function MemberList({ s, group }: { s: ActivitySubgroup; group: string }) {
  const [all, setAll] = useState(false);
  const shown = all ? s.entries : s.entries.slice(0, MEMBERS_SHOWN);
  return (
    <div className="flex flex-col gap-0.5">
      {shown.map((a) => <MemberRow key={a.key} a={a} sub={s.key} group={group} />)}
      {shown.length < s.entries.length ? (
        <Button size="sm" variant="link" className="self-start" onClick={() => setAll(true)}>
          Show {s.entries.length - shown.length} more
        </Button>
      ) : null}
    </div>
  );
}

const visibleMembers = (s: ActivitySubgroup) => s.entries.filter((a) => a.kind !== 'note' && a.kind !== 'empty');

/** A subgroup line (level 2) opening to its members; a subgroup of one member is that member's line. */
function SubgroupRow({ s, group, live, ownKey }: { s: ActivitySubgroup; group: string; live: boolean; ownKey?: string }) {
  const key = ownKey ?? s.key;
  const [open, setOpen] = useOpen(key, s.failed > 0 || s.waiting > 0, ownKey ? [] : [group]);
  const members = visibleMembers(s);
  if (members.length === 1 && !ownKey) return <MemberList s={s} group={group} />;
  const Icon = ICON[s.category];
  const label = subgroupLabel(s, live && s.running > 0);
  return (
    <div>
      <button className="flex w-full items-center gap-1.5 rounded px-1.5 py-0.5 text-left text-xs hover:bg-accent" aria-expanded={open} aria-label={label} onClick={() => setOpen(!open)}>
        <Chevron open={open} />
        <Icon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
        <span aria-hidden className="min-w-0 truncate">{label}</span>
        <Status running={s.running} waiting={s.waiting} failed={s.failed} live={live && s.running > 0} />
      </button>
      {open ? <div className="ml-4 border-l pl-1.5"><MemberList s={s} group={group} /></div> : null}
    </div>
  );
}

/** The small circles left of a group's label: the last five subgroups, "+N" for earlier ones. */
function IconStack({ g }: { g: ActivityGroup }) {
  const last = g.subgroups.slice(-5);
  const more = g.subgroups.length - last.length;
  return (
    <span aria-hidden className="flex shrink-0 items-center">
      {more ? <span className="mr-1 text-[10px] text-muted-foreground">+{more}</span> : null}
      {last.map((s, i) => {
        const Icon = ICON[s.category];
        const current = g.current === g.subgroups.length - last.length + i;
        return (
          <span
            key={s.key}
            className={cn(
              'relative -ml-1 flex size-5 items-center justify-center rounded-full border bg-background first:ml-0',
              current ? 'border-primary text-primary' : 'text-muted-foreground',
            )}
          >
            <Icon className="size-3" />
            {current && s.running ? <span className="absolute inset-[-2px] animate-spin rounded-full border-2 border-transparent border-t-primary motion-reduce:animate-none" /> : null}
          </span>
        );
      })}
    </span>
  );
}

/** What a live group shows under its line without a click: only the current subgroup (spec 4.4). */
function LiveBody({ g }: { g: ActivityGroup }) {
  const s = g.subgroups[g.current] ?? g.subgroups.at(-1);
  if (!s) return null;
  if (s.category === 'thinking') {
    const text = s.entries.flatMap((a) => (a.kind === 'reasoning' ? [a.item.reasoning] : [])).join('\n');
    return (
      <div className="flex max-h-64 flex-col-reverse overflow-auto rounded-md bg-muted/40 px-2 py-1 text-xs text-muted-foreground">
        <div className="whitespace-pre-wrap">{text}</div>
      </div>
    );
  }
  const command = s.category === 'command' ? [...s.entries].reverse().find((a) => a.kind === 'tool' && a.item.output) : undefined;
  const tail = command && command.kind === 'tool' ? command.item.output.split('\n').slice(-10).join('\n') : '';
  return (
    <div className="flex flex-col gap-0.5">
      <MemberList s={s} group={g.key} />
      {tail ? <pre className="max-h-48 overflow-auto whitespace-pre-wrap rounded-md border bg-code p-2 font-mono text-[11px]">{tail}</pre> : null}
    </div>
  );
}

/** An activity group (spec 4.4–4.7): live line and body, the settle hold, then one collapsed line. */
export const GroupRow = memo(function GroupRow({ g }: { g: ActivityGroup }) {
  const { collapse } = useContext(ActivityCtx);
  const { chatId } = useContext(ActivityCtx);
  const stored = useExpanded(chatId, g.key);
  const setStore = useActivityView((s) => s.set);
  const live = g.state === 'live';
  // Settling: the finished group keeps its last label HOLD_MS, then its live body collapses.
  const wasLive = useRef(live);
  const [phase, setPhase] = useState<'none' | 'hold' | 'closing'>('none');
  useEffect(() => {
    if (live) {
      wasLive.current = true;
      setPhase('none');
      return;
    }
    if (!wasLive.current) return;
    wasLive.current = false;
    if (!collapse) return;
    setPhase('hold');
    const t1 = setTimeout(() => setPhase('closing'), HOLD_MS);
    const t2 = setTimeout(() => setPhase('none'), HOLD_MS + COLLAPSE_MS);
    return () => {
      clearTimeout(t1);
      clearTimeout(t2);
    };
  }, [live, collapse]);

  const members = g.entries.filter((a) => a.kind !== 'note' && a.kind !== 'empty');
  // One call and nothing else: its own line, no group chevron.
  if (members.length === 1 && members[0]!.kind !== 'reasoning') {
    const s = g.subgroups[0]!;
    return <div className="text-xs"><MemberList s={s} group={g.key} /></div>;
  }
  // One subgroup: the subgroup is the group's disclosure.
  if (g.subgroups.length === 1) {
    return (
      <div className="flex flex-col gap-0.5 text-xs">
        <SubgroupRow s={g.subgroups[0]!} group={g.key} live={live} ownKey={g.key} />
        {stored === undefined && (live || phase !== 'none') ? <div className={cn('ml-4 grid transition-all duration-200 motion-reduce:transition-none', phase === 'closing' ? 'grid-rows-[0fr] opacity-0' : 'grid-rows-[1fr]')}><div className="min-h-0 overflow-hidden"><LiveBody g={g} /></div></div> : null}
      </div>
    );
  }
  const open = stored ?? false;
  const holding = phase === 'hold';
  const label = holding ? subgroupLabel(g.subgroups.at(-1)!, false) : g.label;
  const showLive = stored === undefined && (live || phase !== 'none');
  return (
    <div className="flex flex-col gap-0.5 text-xs" role="group" aria-label={`Activity: ${g.label}`}>
      <button
        className="flex w-full items-center gap-2 rounded px-1.5 py-1 text-left hover:bg-accent"
        aria-expanded={open}
        aria-label={label}
        onClick={() => setStore(chatId, [g.key], !open)}
      >
        <Chevron open={open} />
        <IconStack g={g} />
        <span aria-hidden className={cn('min-w-0 truncate', live && 'text-foreground')}>{label}</span>
        {g.agent && g.agent !== 'root' ? <span className="shrink-0 text-[11px] text-muted-foreground">· {g.agent}</span> : null}
        <Status running={g.running} waiting={g.waiting} failed={g.failed} live={live} />
      </button>
      {open ? (
        <div className="ml-4 flex flex-col gap-0.5 border-l pl-1.5">
          {g.subgroups.map((s) => <SubgroupRow key={s.key} s={s} group={g.key} live={live} />)}
        </div>
      ) : showLive ? (
        <div className={cn('ml-4 grid transition-all duration-200 motion-reduce:transition-none', phase === 'closing' ? 'grid-rows-[0fr] opacity-0' : 'grid-rows-[1fr]')}>
          <div className="min-h-0 overflow-hidden"><LiveBody g={g} /></div>
        </div>
      ) : null}
    </div>
  );
}, (a, b) => a.g.label === b.g.label && a.g.state === b.g.state && a.g.entries.length === b.g.entries.length && a.g.entries.every((e, i) => e.item === b.g.entries[i]!.item));

function FoldRow({ rowKey, turn }: { rowKey: string; turn: FoldedTurn }) {
  const [open, setOpen] = useOpen(rowKey, false);
  return (
    <div className="flex flex-col gap-1 text-xs">
      <button className="flex items-center gap-1.5 self-start rounded px-1.5 py-0.5 text-muted-foreground hover:bg-accent hover:text-foreground" aria-expanded={open} aria-label={turn.label} onClick={() => setOpen(!open)}>
        <Chevron open={open} />
        <span aria-hidden>{turn.label}</span>
      </button>
      {open ? <div className="flex flex-col gap-1.5 border-l pl-2">{turn.rows.map((r) => <CompactRow key={r.key} row={r} />)}</div> : null}
    </div>
  );
}

/** One row of the compact view; a rendering error stays inside the row. */
export const CompactRow = memo(function CompactRow({ row }: { row: Row }) {
  const { chatId, groups } = useContext(ActivityCtx);
  return (
    <RowErrorBoundary>
      {row.kind === 'item' ? (
        <TimelineRow item={row.item} sessionId={chatId} groups={groups} />
      ) : row.kind === 'text' ? (
        <TimelineRow item={row.item} sessionId={chatId} groups={groups} textOnly />
      ) : row.kind === 'activity' ? (
        <GroupRow g={row.group} />
      ) : (
        <FoldRow rowKey={row.key} turn={row.turn} />
      )}
    </RowErrorBoundary>
  );
});

/** A delegated child's items as compact rows (spec 4.9). */
function CompactRows({ items, active }: { items: TimelineItem[]; active: boolean }) {
  const rows = projectActivity(items, { active });
  return <>{rows.map((r) => <CompactRow key={r.key} row={r} />)}</>;
}

/** Every disclosure key inside rows (to see whether the user opened anything in a turn). */
export function rowKeys(rows: Row[]): string[] {
  return rows.flatMap((r) => (r.kind === 'activity' ? [r.key, ...r.group.subgroups.map((s) => s.key), ...r.group.entries.map((a) => a.key)] : r.kind === 'fold' ? rowKeys(r.turn.rows) : [r.key]));
}

/** The chat header's "View" menu: compact or detailed, collapse finished activity, fold finished turns (spec 4.11);
 * interfaces in replies rich or plain (milestone 14). */
export function ViewMenu() {
  const view = useSettings((s) => s.settings.chatView);
  const update = useSettings((s) => s.update);
  const set = (patch: Partial<ChatView>) =>
    void update((cur) => ({ chatView: { ...cur.chatView, ...patch } })).catch((e: unknown) =>
      useToasts.getState().push({ level: 'error', title: 'The view setting was not saved', body: e instanceof Error ? e.message : String(e) }),
    );
  const render = useSettings((s) => s.settings.genUi.render);
  const setRender = (r: GenUi['render']) =>
    void update((cur) => ({ genUi: { ...cur.genUi, render: r } })).catch((e: unknown) =>
      useToasts.getState().push({ level: 'error', title: 'The view setting was not saved', body: e instanceof Error ? e.message : String(e) }),
    );
  const mark = (on: boolean) => <Check aria-hidden className={cn('size-4', !on && 'invisible')} />;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button size="icon-sm" variant="ghost" aria-label="View" title="How the chat shows the agent's work">
          <Rows3 />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuLabel>Chat view</DropdownMenuLabel>
        <DropdownMenuItem role="menuitemradio" aria-checked={view.mode === 'compact'} onSelect={() => set({ mode: 'compact' })}>
          {mark(view.mode === 'compact')} Compact
        </DropdownMenuItem>
        <DropdownMenuItem role="menuitemradio" aria-checked={view.mode === 'detailed'} onSelect={() => set({ mode: 'detailed' })}>
          {mark(view.mode === 'detailed')} Detailed
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem role="menuitemcheckbox" aria-checked={view.collapse} disabled={view.mode !== 'compact'} onSelect={() => set({ collapse: !view.collapse })}>
          {mark(view.collapse)} Collapse finished activity
        </DropdownMenuItem>
        <DropdownMenuItem role="menuitemcheckbox" aria-checked={view.foldTurns} disabled={view.mode !== 'compact'} onSelect={() => set({ foldTurns: !view.foldTurns })}>
          {mark(view.foldTurns)} Fold finished turns
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuLabel>Interfaces in replies</DropdownMenuLabel>
        <DropdownMenuItem role="menuitemradio" aria-checked={render === 'rich'} onSelect={() => setRender('rich')}>
          {mark(render === 'rich')} Interfaces: Rich
        </DropdownMenuItem>
        <DropdownMenuItem role="menuitemradio" aria-checked={render === 'plain'} onSelect={() => setRender('plain')}>
          {mark(render === 'plain')} Interfaces: Plain
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
