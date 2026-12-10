// Ported from apps/desktop/src/features/conversations/TimelineItems.tsx (old project, MIT).
// Attachments, generated media, fork and edit actions removed (not in v0.2).
import { RowErrorBoundary } from '../ErrorBoundary.tsx';
import { AlertTriangle, Bot, Brain, ChevronDown, ChevronRight, CircleAlert, CircleCheck, CircleDashed, CircleSlash, CircleX, Copy, GitBranch, Pencil, HelpCircle, Info, Link2Off, ShieldQuestion, Terminal, User, Wrench } from 'lucide-react';
import { shownAttachments } from '../../client/attachments.ts';
import { AttachmentChips } from './AttachmentChips.tsx';
import { memo, useEffect, useMemo, useState } from 'react';
import { toolImages } from '../../client/tool-images.ts';
import { Dialog, DialogContent, DialogTitle } from '../kit/dialog.tsx';
import { MEMORY_TOOLS, memorySummary, useMemory } from '../../runtime/memory.ts';
import type { TimelineItem } from '../../client/reducer.ts';
import { copyText } from '../../platform/clipboard.ts';
import { useToasts } from '../../stores/toasts.ts';
import { useConversations } from '../../stores/conversations.ts';
import { openLink } from '../links.tsx';
import { Badge } from '../kit/badge.tsx';
import { Button } from '../kit/button.tsx';
import { Tooltip } from '../kit/menu.tsx';
import { CodeBlock, Markdown } from '../Markdown.tsx';
import { ResponseText } from './ResponseText.tsx';
import { cn, formatTime } from '../utils.ts';
import { ElicitationCard } from './ElicitationCard.tsx';

/** Links in model output open in the system browser (src/ui/links.tsx). */
export function linkClicked(href: string): void {
  void openLink(href);
}

type ItemOf<K extends TimelineItem['kind']> = Extract<TimelineItem, { kind: K }>;
const MAX_INLINE = 20_000;

/**
 * A disclosure that is local state, or controlled by the compact view's store (open / onOpen given:
 * the state survives remounts there, spec docs/ACTIVITY-VIEW.md 4.5).
 */
export interface Disclosure { open?: boolean; onOpen?(open: boolean): void }
function useDisclosure(initial: boolean, d: Disclosure): [boolean, (open: boolean) => void] {
  const [local, setLocal] = useState(initial);
  return d.onOpen ? [d.open ?? initial, d.onOpen] : [local, setLocal];
}

function AttributionBadge({ item }: { item: TimelineItem }) {
  if (item.attribution === 'explicit') return null;
  return item.attribution === 'inferred' ? (
    <Tooltip content="This event carried no session id; it was attributed to the active stream of its agent.">
      <Badge variant="outline">inferred</Badge>
    </Tooltip>
  ) : (
    <Tooltip content="This event could not be correlated to a session or agent and is shown as received.">
      <Badge variant="warning">
        <Link2Off className="size-3" /> uncorrelated
      </Badge>
    </Tooltip>
  );
}

function Meta({ item, label, icon }: { item: TimelineItem; label: string; icon: React.ReactNode }) {
  return (
    <div className="mb-1 flex items-center gap-1.5 text-[11px] text-muted-foreground">
      <span className="[&_svg]:size-3.5">{icon}</span>
      <span className="font-medium text-foreground/80">{label}</span>
      {item.agent ? <span>· {item.agent}</span> : null}
      <AttributionBadge item={item} />
      {item.receivedAt ? (
        <Tooltip content="Local arrival time (not an upstream timestamp)">
          <span className="ml-auto tabular-nums">{formatTime(item.receivedAt)}</span>
        </Tooltip>
      ) : null}
    </div>
  );
}

export function CopyButton({ text, label = 'Copy' }: { text: string; label?: string }) {
  return (
    <Button size="icon-sm" variant="ghost" aria-label={label} title={label} onClick={() => void copyText(text)}>
      <Copy />
    </Button>
  );
}

export function Bounded({ text, mono = true }: { text: string; mono?: boolean }) {
  const [all, setAll] = useState(false);
  const shown = all || text.length <= MAX_INLINE ? text : text.slice(0, MAX_INLINE);
  return (
    <div className="relative">
      <pre className={cn('max-h-96 overflow-auto whitespace-pre-wrap break-words rounded-md border bg-code p-2 text-xs', mono && 'font-mono')}>{shown}</pre>
      {text.length > MAX_INLINE && !all ? (
        <div className="mt-1 flex items-center gap-2 text-[11px] text-muted-foreground">
          Showing {MAX_INLINE.toLocaleString()} of {text.length.toLocaleString()} characters.
          <Button size="sm" variant="link" onClick={() => setAll(true)}>
            Show all
          </Button>
        </div>
      ) : null}
    </div>
  );
}

const UserItem = memo(function UserItem({ item, chatId }: { item: ItemOf<'user'>; chatId: string }) {
  const files = shownAttachments(item.parts);
  const branch = useConversations((s) => s.branch);
  const editAndRun = useConversations((s) => s.editAndRun);
  const busy = useConversations((s) => !!s.open[chatId]?.turn?.active);
  const own = item.sessionId === chatId || item.sessionId === null;
  const [edit, setEdit] = useState<string | null>(null);
  const run = () => {
    if (edit === null || !edit.trim()) return;
    const t = edit;
    setEdit(null);
    void editAndRun(chatId, item, t);
  };
  return (
    <div className="group/user relative rounded-lg bg-accent/60 px-3 py-2">
      <Meta item={item} label="You" icon={<User />} />
      {own && edit === null ? (
        <div className="absolute bottom-1 right-2 flex gap-1 opacity-0 focus-within:opacity-100 group-hover/user:opacity-100">
          <Button
            size="sm"
            variant="ghost"
            className="h-6 bg-accent px-1.5 text-[11px]"
            aria-label="Edit and run again"
            title="Edit this message and run it again in a new chat with the history before it"
            disabled={busy}
            onClick={() => setEdit(item.text)}
          >
            <Pencil /> Edit
          </Button>
          <Button
            size="sm"
            variant="ghost"
            className="h-6 bg-accent px-1.5 text-[11px]"
            aria-label="Branch from here"
            title="New chat with the history before this message; the message goes to its composer"
            disabled={busy}
            onClick={() => void branch(chatId, item)}
          >
            <GitBranch /> Branch from here
          </Button>
        </div>
      ) : null}
      {edit !== null ? (
        <div className="flex flex-col gap-1.5">
          <textarea
            aria-label="Edited message"
            className="min-h-16 w-full rounded-md border border-input bg-background px-2 py-1.5 text-[13px] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
            value={edit}
            autoFocus
            onChange={(e) => setEdit(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                run();
              } else if (e.key === 'Escape') {
                e.preventDefault();
                setEdit(null);
              }
            }}
          />
          <div className="flex justify-end gap-1.5 text-[11px] text-muted-foreground">
            <span className="mr-auto self-center">Runs in a new chat with the history before this message; this chat stays.</span>
            <Button size="sm" variant="ghost" onClick={() => setEdit(null)}>
              Cancel
            </Button>
            <Button size="sm" onClick={run} disabled={!edit.trim() || busy}>
              Run
            </Button>
          </div>
        </div>
      ) : item.text ? (
        <div className="whitespace-pre-wrap break-words">{item.text}</div>
      ) : null}
      {files.length ? <div className="mt-1.5"><AttachmentChips items={files} /></div> : null}
    </div>
  );
});

const AssistantItem = memo(function AssistantItem({ item, textOnly = false }: { item: ItemOf<'assistant'>; textOnly?: boolean }) {
  const [showReasoning, setShowReasoning] = useState(false);
  return (
    <div className="px-1">
      <Meta item={item} label="Assistant" icon={<Bot />} />
      {item.reasoning && !textOnly ? (
        <div className="mb-1.5">
          <button className="flex items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground" onClick={() => setShowReasoning((v) => !v)} aria-expanded={showReasoning}>
            {showReasoning ? <ChevronDown className="size-3" /> : <ChevronRight className="size-3" />}
            <Brain className="size-3" /> Reasoning ({item.reasoning.length.toLocaleString()} chars)
          </button>
          {showReasoning ? <div className="mt-1 whitespace-pre-wrap border-l-2 pl-2 text-xs text-muted-foreground">{item.reasoning}</div> : null}
        </div>
      ) : null}
      {item.text ? <ResponseText item={item} /> : !item.done ? <span className="text-xs text-muted-foreground">…</span> : null}
      {item.text && item.done ? (
        <div className="mt-0.5 flex justify-end opacity-60 hover:opacity-100">
          <CopyButton text={item.text} label="Copy message" />
        </div>
      ) : null}
    </div>
  );
});

const statusView: Record<ItemOf<'tool'>['status'], { label: string; variant: 'default' | 'primary' | 'success' | 'warning' | 'destructive' | 'outline'; icon: React.ReactNode }> = {
  'streaming-args': { label: 'preparing', variant: 'outline', icon: <CircleDashed className="size-3" /> },
  'awaiting-approval': { label: 'needs approval', variant: 'warning', icon: <ShieldQuestion className="size-3" /> },
  approved: { label: 'approved', variant: 'primary', icon: <CircleCheck className="size-3" /> },
  rejected: { label: 'rejected', variant: 'destructive', icon: <CircleSlash className="size-3" /> },
  running: { label: 'running', variant: 'primary', icon: <CircleDashed className="size-3 animate-spin" /> },
  done: { label: 'done', variant: 'success', icon: <CircleCheck className="size-3" /> },
  error: { label: 'error', variant: 'destructive', icon: <CircleX className="size-3" /> },
  retracted: { label: 'retracted', variant: 'outline', icon: <CircleSlash className="size-3" /> },
  blocked: { label: 'blocked by hook', variant: 'destructive', icon: <CircleAlert className="size-3" /> },
};

/** A value from tool arguments shown as text: strings as they are, anything else as JSON. */
function asText(v: unknown): string {
  if (typeof v === 'string') return v;
  if (v === undefined || v === null) return '';
  try {
    return JSON.stringify(v);
  } catch {
    return String(v);
  }
}

/** `pending`: the call waits for approval (a canvas write then diffs against the file as it is now). */
export function ToolArgs({ item }: { item: Pick<ItemOf<'tool'>, 'name' | 'args' | 'argsText' | 'argsValid'>; pending?: boolean }) {
  if (!item.argsValid) return item.argsText ? <Bounded text={item.argsText} /> : <div className="text-xs text-muted-foreground">No arguments yet.</div>;
  const a = (item.args && typeof item.args === 'object' ? item.args : {}) as Record<string, unknown>;
  if (MEMORY_TOOLS.has(item.name)) return <MemoryArgs name={item.name} a={a} />;
  if (item.name === 'shell' && typeof a.cmd === 'string') {
    return (
      <div className="flex flex-col gap-1">
        <CodeBlock code={a.cmd} lang="bash" />
        {typeof a.cwd === 'string' ? <div className="text-[11px] text-muted-foreground">cwd: {a.cwd}</div> : null}
      </div>
    );
  }
  if ((item.name === 'write_file' || item.name === 'create_file') && typeof a.path === 'string') {
    return (
      <div className="flex flex-col gap-1">
        <div className="font-mono text-xs">{a.path}</div>
        {typeof a.content === 'string' ? <Bounded text={a.content} /> : null}
      </div>
    );
  }
  if (item.name === 'edit_file' && typeof a.path === 'string' && Array.isArray(a.edits)) {
    // Model output: any element may be of any type (review U4).
    const edits = (a.edits as unknown[]).filter((ed): ed is Record<string, unknown> => !!ed && typeof ed === 'object' && !Array.isArray(ed));
    return (
      <div className="flex flex-col gap-1">
        <div className="font-mono text-xs">{a.path}</div>
        {edits.map((ed, i) => (
          <DiffView key={i} oldText={asText(ed.oldText ?? ed.old_text)} newText={asText(ed.newText ?? ed.new_text)} />
        ))}
        {edits.length !== a.edits.length ? <div className="text-[11px] text-muted-foreground">{a.edits.length - edits.length} malformed edit(s) not shown.</div> : null}
      </div>
    );
  }
  return <CodeBlock code={JSON.stringify(item.args, null, 2)} lang="json" />;
}

/** The arguments of a memory tool as text (the approval card of delete_memory shows the entry). */
function MemoryArgs({ name, a }: { name: string; a: Record<string, unknown> }) {
  const entries = useMemory((s) => s.entries);
  const load = useMemory((s) => s.load);
  useEffect(() => {
    if (name === 'delete_memory' && entries === null) void load();
  }, [name, entries, load]);
  const summary = memorySummary(name, a, entries);
  return (
    <div className="flex flex-col gap-0.5 text-xs">
      <div className="whitespace-pre-wrap break-words">{summary}</div>
      {typeof a.id === 'string' ? <div className="font-mono text-[11px] text-muted-foreground">id {a.id}</div> : null}
    </div>
  );
}

export function DiffView({ oldText, newText }: { oldText: string; newText: string }) {
  const o = asText(oldText).split('\n');
  const n = asText(newText).split('\n');
  return (
    <pre className="overflow-x-auto rounded-md border bg-code p-2 font-mono text-xs">
      {o.map((l, i) => (
        <div key={`o${i}`} className="bg-destructive/10 text-destructive">- {l}</div>
      ))}
      {n.map((l, i) => (
        <div key={`n${i}`} className="bg-success/10 text-success">+ {l}</div>
      ))}
    </pre>
  );
}

/** `failed`: a finished call whose result says it failed (a shell command's exit status), shown as an error. */
export const ToolStatusBadge = ({ item, className, failed }: { item: ItemOf<'tool'>; className?: string; failed?: boolean }) => {
  const s = failed && item.status === 'done' ? { ...statusView.error, label: 'failed' } : statusView[item.status];
  return (
    <Badge variant={s.variant} className={className}>
      {s.icon} {s.label}
    </Badge>
  );
};

export const ToolItem = memo(function ToolItem({ item, ...d }: { item: ItemOf<'tool'> } & Disclosure) {
  const [open, setOpen] = useDisclosure(item.status === 'awaiting-approval' || item.status === 'error', d);
  const s = statusView[item.status];
  const annotations = item.definition?.annotations;
  // Memory calls are one compact line ("Remembered: …"), so nothing is stored unseen.
  const memory = item.argsValid ? memorySummary(item.name, item.args) : null;
  return (
    <div className={cn('rounded-lg border', item.status === 'awaiting-approval' && 'border-warning')}>
      <button className="flex w-full items-center gap-2 px-2.5 py-1.5 text-left" onClick={() => setOpen(!open)} aria-expanded={open}>
        {open ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
        {item.category === 'shell' ? <Terminal className="size-3.5" /> : memory ? <Brain className="size-3.5" /> : <Wrench className="size-3.5" />}
        {memory ? (
          <span className="min-w-0 truncate text-xs" title={`${item.name}: ${memory}`}>{memory}</span>
        ) : (
          <span className="truncate font-mono text-xs font-medium">{item.name}</span>
        )}
        {item.agent ? <span className="whitespace-nowrap text-[11px] text-muted-foreground">· {item.agent}</span> : null}
        <AttributionBadge item={item} />
        {annotations?.readOnlyHint ? <Badge variant="outline">read-only</Badge> : null}
        {annotations?.destructiveHint ? <Badge variant="destructive">destructive</Badge> : null}
        <Badge variant={s.variant} className="ml-auto">
          {s.icon} {s.label}
        </Badge>
      </button>
      {open ? <ToolBody item={item} /> : null}
    </div>
  );
});

/** Screenshots a tool returned (milestone 18): thumbnails, full size in a dialog on click. */
function ToolImages({ item }: { item: ItemOf<'tool'> }) {
  const images = useMemo(() => toolImages(item.result), [item.result]);
  const [open, setOpen] = useState<number | null>(null);
  if (!images.length) return null;
  const name = item.name || 'the tool';
  return (
    <div>
      <div className="mb-1 text-[11px] font-medium text-muted-foreground">{images.length === 1 ? 'Image' : `Images (${images.length})`}</div>
      <div className="flex flex-wrap gap-1.5">
        {images.map((src, i) => (
          <button key={i} type="button" className="overflow-hidden rounded border hover:ring-2 hover:ring-ring" aria-label={`Open image ${i + 1} of ${name}`} onClick={() => setOpen(i)}>
            <img src={src} alt={`Image ${i + 1} from ${name}`} className="max-h-32 max-w-48 object-contain" />
          </button>
        ))}
      </div>
      <Dialog open={open !== null} onOpenChange={(o) => !o && setOpen(null)}>
        <DialogContent wide className="max-w-[90vw]">
          <DialogTitle>Image {open === null ? '' : open + 1} from {name}</DialogTitle>
          {open !== null ? <img src={images[open]} alt={`Image ${open + 1} from ${name}`} className="max-h-[75vh] w-auto max-w-full object-contain" /> : null}
        </DialogContent>
      </Dialog>
    </div>
  );
}

/** The details of a tool call: arguments, blocked message, live output, result, images. */
export function ToolBody({ item }: { item: ItemOf<'tool'> }) {
  return (
        <div className="flex flex-col gap-2 border-t px-2.5 py-2">
          <div>
            <div className="mb-1 text-[11px] font-medium text-muted-foreground">Arguments</div>
            <ToolArgs item={item} />
          </div>
          {item.blockedMessage ? <div className="text-xs text-destructive">{item.status === 'blocked' ? 'Blocked: ' : ''}{item.blockedMessage}</div> : null}
          {item.output ? (
            <div>
              <div className="mb-1 text-[11px] font-medium text-muted-foreground">Live output{item.outputTruncated ? ' (oldest output dropped)' : ''}</div>
              <Bounded text={item.output} />
            </div>
          ) : null}
          {item.response !== null ? (
            <div>
              <div className="mb-1 flex items-center text-[11px] font-medium text-muted-foreground">
                {item.isError ? 'Error' : 'Result'}
                <span className="ml-auto">
                  <CopyButton text={item.response} label="Copy result" />
                </span>
              </div>
              <Bounded text={item.response} />
            </div>
          ) : null}
          <ToolImages item={item} />
        </div>
  );
}

function NoticeItem({ item }: { item: ItemOf<'notice'> }) {
  const Icon = item.level === 'error' ? CircleX : item.level === 'warning' ? AlertTriangle : Info;
  return (
    <div className={cn('flex items-start gap-2 rounded-md px-2.5 py-1.5 text-xs', item.level === 'error' ? 'bg-destructive/10 text-destructive' : item.level === 'warning' ? 'bg-warning/15' : 'text-muted-foreground')} role={item.level === 'error' ? 'alert' : undefined}>
      <Icon className="mt-0.5 size-3.5 shrink-0" />
      <span className="min-w-0 flex-1 break-words">{item.text}</span>
      <span className="font-mono text-[10px]">{item.eventType}</span>
      <AttributionBadge item={item} />
    </div>
  );
}

/**
 * Splits items into top-level rows and, per delegated child session, the items produced in it, so a
 * delegation (transfer_task) renders as one collapsible group.
 */
export function groupDelegations(items: TimelineItem[]): { top: TimelineItem[]; children: Map<string, TimelineItem[]> } {
  const childIds = new Set(items.filter((i) => i.kind === 'delegation').map((i) => (i as ItemOf<'delegation'>).childSessionId));
  const children = new Map<string, TimelineItem[]>();
  const top: TimelineItem[] = [];
  for (const it of items) {
    if (it.sessionId && childIds.has(it.sessionId)) {
      const list = children.get(it.sessionId) ?? [];
      list.push(it);
      children.set(it.sessionId, list);
    } else top.push(it);
  }
  return { top, children };
}

export function DelegationItem({ item, sessionId, groups, renderChildren, ...d }: {
  item: ItemOf<'delegation'>; sessionId: string; groups?: Map<string, TimelineItem[]>;
  /** The compact view renders the child's items as its own activity rows. */
  renderChildren?(items: TimelineItem[]): React.ReactNode;
} & Disclosure) {
  const [open, setOpen] = useDisclosure(true, d);
  const inner = groups?.get(item.childSessionId) ?? [];
  return (
    <div className="rounded-md border border-dashed">
      <button className="flex w-full items-center gap-2 px-2.5 py-1.5 text-left text-xs" onClick={() => setOpen(!open)} aria-expanded={open}>
        {open ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
        <GitBranch className="size-3.5" />
        Delegated to <span className="font-medium">{item.childAgent}</span>
        <span className="text-muted-foreground">({inner.length} item{inner.length === 1 ? '' : 's'})</span>
        <Badge variant={item.status === 'completed' ? 'success' : 'primary'} className="ml-auto">
          {item.status}
        </Badge>
      </button>
      {open && inner.length ? (
        <div className="flex flex-col gap-1.5 border-t py-1.5 pl-4 pr-1.5">
          {renderChildren
            ? renderChildren(inner)
            : inner.map((it) => <TimelineRow key={it.id} item={it} sessionId={sessionId} {...(groups ? { groups } : {})} />)}
        </div>
      ) : null}
    </div>
  );
}

function ShellItem({ item }: { item: ItemOf<'shell'> }) {
  return (
    <div className="rounded-lg border">
      <div className="flex items-center gap-2 px-2.5 py-1.5 text-xs">
        <Terminal className="size-3.5" />
        <span className="font-mono">{item.command}</span>
        <Badge className="ml-auto" variant={item.error ? 'destructive' : item.done ? 'success' : 'primary'}>
          {item.error ? 'error' : item.done ? 'done' : 'running'}
        </Badge>
      </div>
      <div className="border-t p-2">
        <Bounded text={item.output + (item.error ? `\n${item.error}` : '')} />
      </div>
    </div>
  );
}

function UnknownItem({ item, ...d }: { item: ItemOf<'unknown'> } & Disclosure) {
  const [open, setOpen] = useDisclosure(false, d);
  return (
    <div className="rounded-md border border-dashed px-2.5 py-1.5 text-xs">
      <button className="flex w-full items-center gap-2 text-left" onClick={() => setOpen(!open)} aria-expanded={open}>
        <HelpCircle className="size-3.5" />
        Unrecognised event <span className="font-mono">{item.eventType}</span>
        <span className="text-muted-foreground">— {item.reason}</span>
      </button>
      {open ? <CodeBlock code={typeof item.raw === 'string' ? item.raw : JSON.stringify(item.raw, null, 2)} lang="json" className="mt-1 overflow-x-auto rounded border bg-code p-2 font-mono text-xs" /> : null}
    </div>
  );
}

function GapItem({ item }: { item: ItemOf<'gap'> }) {
  return (
    <div role="status" className="flex items-center gap-2 rounded-md border border-warning/60 bg-warning/10 px-2.5 py-1.5 text-xs">
      <AlertTriangle className="size-3.5 shrink-0 text-warning" />
      {item.text}
    </div>
  );
}

/** One timeline row; a rendering error stays inside the row (review U4). */
export const TimelineRow = memo(function TimelineRow(props: { item: TimelineItem; sessionId: string; groups?: Map<string, TimelineItem[]>; textOnly?: boolean }) {
  return (
    <RowErrorBoundary>
      <TimelineRowInner {...props} />
    </RowErrorBoundary>
  );
});

function TimelineRowInner({ item, sessionId, groups, textOnly }: { item: TimelineItem; sessionId: string; groups?: Map<string, TimelineItem[]>; textOnly?: boolean }) {
  switch (item.kind) {
    case 'user':
      return <UserItem item={item} chatId={sessionId} />;
    case 'assistant':
      return <AssistantItem item={item} textOnly={!!textOnly} />;
    case 'tool':
      return <ToolItem item={item} />;
    case 'notice':
      return <NoticeItem item={item} />;
    case 'delegation':
      return <DelegationItem item={item} sessionId={sessionId} {...(groups ? { groups } : {})} />;
    case 'shell':
      return <ShellItem item={item} />;
    case 'elicitation':
      return <ElicitationCard item={item} sessionId={sessionId} />;
    case 'unknown':
      return <UnknownItem item={item} />;
    case 'gap':
      return <GapItem item={item} />;
  }
}
