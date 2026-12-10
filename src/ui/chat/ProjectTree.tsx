// The sidebar's chat list (roadmap 0.4 milestone 5; 1.1 M1): search across all folders, the
// Starred section (starred chats of every folder), and per folder a header (name, runtime state,
// collapse, menu) with its chats under it. A folder's chats come from its runtime when it runs and
// from chats.json otherwise, so a collapsed or stopped folder still lists them. New chats start on
// the New chat page; "New chat here" in a folder's menu opens it with that folder.
import { AlertTriangle, Bot, Check, ChevronDown, ChevronRight, Ellipsis, Files, FileText, FolderOpen, Loader2, MessageSquare, MessageSquarePlus, Pencil, RefreshCw, Search, ShieldAlert, SquareArrowOutUpRight, Star, Tag, TextSearch, Trash2, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { matchesQuery, MESSAGE_SEARCH_CAP, sessionText } from '../../client/search.ts';
import type { DockerAgentApi } from '../../client/api.ts';
import { basename } from '../../platform/paths.ts';
import { cachedChatList, parseTagInput } from '../../runtime/chats.ts';
import type { RuntimeState } from '../../runtime/project-runtime.ts';
import { useAgents } from '../../stores/agents.ts';
import { useConversations, useFolderChats, type FolderChats } from '../../stores/conversations.ts';
import { useProject, useRuntime } from '../../stores/runtime.ts';
import { useSettings } from '../../stores/settings.ts';
import { workspaceActions } from '../../stores/workspace.ts';
import { Button } from '../kit/button.tsx';
import { confirmAction } from '../kit/confirm.tsx';
import { Input } from '../kit/input.tsx';
import { cn, formatDate } from '../utils.ts';
import { openDiagnostics } from '../DiagnosticsDialog.tsx';
import { openFiles } from '../FilesDialog.tsx';

/** One chat in the tree: from the runtime's session list or from chats.json. */
export interface ChatItem { id: string; title: string; date: string | null; agent: string | null; favourite?: boolean; tags?: string[] }

/** The chats of a folder, newest first: the runtime's list when it has one, else chats.json. */
export function chatItems(f: FolderChats): ChatItem[] {
  if (f.sessions.length) {
    return f.sessions.map((s) => ({
      id: s.id, title: s.title || f.chats[s.id]?.title || '', date: s.created_at ?? null, agent: f.chats[s.id]?.agent ?? null,
      favourite: !!f.chats[s.id]?.favourite, tags: f.chats[s.id]?.tags ?? [],
    }));
  }
  return cachedChatList(f.chats).map((c) => ({ id: c.id, title: c.title ?? '', date: c.updated, agent: c.agent, favourite: c.favourite, tags: c.tags }));
}

/** The sidebar search: words match the title (or message text), `#tag` words match a chat's tags. */
export function parseTreeQuery(query: string): { text: string; tags: string[] } {
  const words = query.trim().split(/\s+/).filter(Boolean);
  const tags = words.filter((w) => w.startsWith('#') && w.length > 1).map((w) => w.slice(1).toLowerCase());
  return { text: words.filter((w) => !(w.startsWith('#') && w.length > 1)).join(' '), tags };
}

/** Whether a chat passes the search; `hit`: its message text matched. */
export function chatMatches(c: ChatItem, q: { text: string; tags: string[] }, hit: boolean): boolean {
  const own = (c.tags ?? []).map((t) => t.toLowerCase());
  if (!q.tags.every((t) => own.includes(t))) return false;
  return !q.text || matchesQuery((c.title || 'Untitled chat').toLowerCase(), q.text) || hit;
}

const folderName = (f: string) => basename(f) || f;

const STATE_DOT: Record<RuntimeState, { cls: string; label: string }> = {
  stopped: { cls: 'bg-muted-foreground/40', label: 'stopped' },
  starting: { cls: 'bg-primary animate-pulse', label: 'starting' },
  running: { cls: 'bg-success', label: 'running' },
  stopping: { cls: 'bg-warning', label: 'stopping' },
  failed: { cls: 'bg-destructive', label: 'failed' },
};

function usePopover(): [boolean, (v: boolean) => void, React.RefObject<HTMLDivElement | null>] {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => ref.current && !ref.current.contains(e.target as Node) && setOpen(false);
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);
  return [open, setOpen, ref];
}

/**
 * Moves focus off an inline field before React removes it: WebKitGTK with an AT-SPI client
 * attached hung when the focused input of the rename form was removed (0.5 milestone 7 GUI check).
 */
function blurActive() {
  const el = document.activeElement;
  if (el instanceof HTMLElement) el.blur();
}

/**
 * A chat row: open, star, tag, rename, delete; markers for a running turn and a waiting approval.
 * `withFolder`: the row names its folder (the Starred section lists chats of every folder).
 */
export function ChatRow({ folder, item, running, withFolder }: { folder: string; item: ChatItem; running: boolean; withFolder?: boolean }) {
  // Marked only while the chat is what the main panel shows (not behind a page or New chat).
  const isSelected = useConversations((x) => x.selected?.sessionId === item.id);
  const chatShown = useAgents((x) => x.view === 'chat');
  const selected = isSelected && chatShown;
  const rename = useConversations((x) => x.rename);
  const setFavourite = useConversations((x) => x.setFavourite);
  const setTags = useConversations((x) => x.setTags);
  const [tagging, setTagging] = useState<string | null>(null);
  const remove = useConversations((x) => x.remove);
  const marker = useConversations((x) => {
    const e = x.open[item.id];
    if (!e?.turn?.active) return null;
    return e.turn.state.approvals?.size || e.turn.state.status === 'waiting-approval' ? 'approval' : 'running';
  });
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState(item.title);
  const title0 = item.title || 'Untitled chat';
  const save = () => {
    const t = title.trim();
    blurActive();
    setEditing(false);
    if (t && t !== item.title) void rename(item.id, t);
  };
  const del = async () => {
    const ok = await confirmAction({
      title: 'Delete this chat?',
      body: `“${title0}” and its history are deleted from this folder. This cannot be undone.`,
      confirmLabel: 'Delete',
      destructive: true,
    });
    if (ok) await remove(item.id);
  };
  if (tagging !== null) {
    const saveTags = () => {
      blurActive();
      setTagging(null);
      void setTags(item.id, parseTagInput(tagging));
    };
    return (
      <form
        className="flex items-center gap-1 rounded-md bg-accent px-1 py-1"
        onSubmit={(e) => {
          e.preventDefault();
          saveTags();
        }}
      >
        <Input
          aria-label="Chat tags"
          placeholder="tags, separated by spaces"
          className="h-7 flex-1"
          value={tagging}
          autoFocus
          onChange={(e) => setTagging(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.preventDefault();
              blurActive();
              setTagging(null);
            }
          }}
        />
        <Button type="submit" size="icon-sm" variant="ghost" aria-label="Save tags">
          <Check />
        </Button>
        <Button size="icon-sm" variant="ghost" aria-label="Cancel tags" onClick={() => setTagging(null)}>
          <X />
        </Button>
      </form>
    );
  }
  if (editing) {
    return (
      <form
        className="flex items-center gap-1 rounded-md bg-accent px-1 py-1"
        onSubmit={(e) => {
          e.preventDefault();
          save();
        }}
      >
        <Input
          aria-label="Chat title"
          className="h-7 flex-1"
          value={title}
          autoFocus
          onChange={(e) => setTitle(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.preventDefault();
              blurActive();
              setEditing(false);
            }
          }}
        />
        <Button type="submit" size="icon-sm" variant="ghost" aria-label="Save title">
          <Check />
        </Button>
        <Button size="icon-sm" variant="ghost" aria-label="Cancel rename" onClick={() => setEditing(false)}>
          <X />
        </Button>
      </form>
    );
  }
  const needsRuntime = running ? undefined : 'Available while the folder’s runtime runs';
  return (
    <div className={cn('group relative flex items-center rounded-md hover:bg-accent', selected && 'bg-accent')}>
      <button className="flex min-w-0 flex-1 flex-col items-start py-1 pl-6 pr-1 text-left" aria-current={selected ? 'page' : undefined} onClick={() => void workspaceActions().openChat(folder, item.id)}>
        <span className="flex w-full items-center gap-1.5">
          {marker === 'approval' ? (
            <ShieldAlert className="size-3.5 shrink-0 text-warning" aria-label="waiting for approval" />
          ) : marker === 'running' ? (
            <Loader2 className="size-3.5 shrink-0 animate-spin text-primary" aria-label="turn running" />
          ) : (
            <MessageSquare className="size-3.5 shrink-0 text-muted-foreground" />
          )}
          <span className="truncate text-[13px]">{title0}</span>
          {item.favourite ? <Star className="size-3 shrink-0 fill-warning text-warning" aria-label="starred" /> : null}
        </span>
        <span className="w-full truncate pl-5 text-[11px] text-muted-foreground">
          {withFolder ? <span aria-label={`in folder ${folderName(folder)}`} title={folder}>{folderName(folder)} · </span> : null}
          {item.agent ?? 'no agent'}{item.date ? ` · ${formatDate(item.date)}` : ''}
        </span>
        {item.tags?.length ? (
          <span className="w-full truncate pl-5 text-[11px] text-primary/80" aria-label={`tags ${item.tags.join(' ')}`} title={item.tags.map((t) => `#${t}`).join(' ')}>
            {item.tags.map((t) => `#${t}`).join(' ')}
          </span>
        ) : null}
      </button>
      {/* Over the row's end, so a title uses the full width until the row is hovered (UI-REVIEW S1). */}
      <div className={cn('pointer-events-none absolute inset-y-0 right-0 flex items-center rounded-r-md bg-accent pl-1 pr-1 opacity-0 focus-within:pointer-events-auto focus-within:opacity-100 group-hover:pointer-events-auto group-hover:opacity-100')}>
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label={item.favourite ? `Unstar ${title0}` : `Star ${title0}`}
          aria-pressed={!!item.favourite}
          title={item.favourite ? 'Unstar' : 'Star (listed under Starred)'}
          onClick={() => void setFavourite(item.id, !item.favourite)}
        >
          <Star className={cn(item.favourite && 'fill-warning text-warning')} />
        </Button>
        <Button size="icon-sm" variant="ghost" aria-label={`Tags of ${title0}`} title="Tags (search with #tag)" onClick={() => setTagging((item.tags ?? []).join(' '))}>
          <Tag />
        </Button>
        <Button size="icon-sm" variant="ghost" aria-label={`Rename ${title0}`} title={needsRuntime} disabled={!running} onClick={() => { setTitle(item.title); setEditing(true); }}>
          <Pencil />
        </Button>
        <Button size="icon-sm" variant="ghost" aria-label={`Delete ${title0}`} title={needsRuntime} disabled={!running || !!marker} onClick={() => void del()}>
          <Trash2 />
        </Button>
      </div>
    </div>
  );
}

function FolderMenu({ folder }: { folder: string }) {
  const [open, setOpen, ref] = usePopover();
  const name = folderName(folder);
  const item = (icon: React.ReactNode, label: string, run: () => Promise<void>) => (
    <button
      className="flex items-center gap-2 rounded-sm px-2 py-1.5 text-left text-[12px] hover:bg-accent"
      onClick={() => {
        setOpen(false);
        void run();
      }}
    >
      {icon} {label}
    </button>
  );
  const a = workspaceActions();
  return (
    <div className="relative" ref={ref}>
      <Button size="icon-sm" variant="ghost" aria-label={`Folder menu ${name}`} title="Folder menu" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Ellipsis />
      </Button>
      {open ? (
        <div role="menu" aria-label={`Folder ${name}`} className="absolute right-0 top-7 z-40 flex w-56 flex-col gap-0.5 rounded-md border bg-popover p-1 shadow-md">
          {item(<MessageSquarePlus className="size-3.5" />, 'New chat here', async () => useAgents.getState().showNewChat(folder))}
          {item(<Bot className="size-3.5" />, 'Agents', () => a.showAgents(folder))}
          {item(<RefreshCw className="size-3.5" />, 'Reload agents', () => a.reloadAgents(folder))}
          {item(<FolderOpen className="size-3.5" />, 'Reveal folder', () => a.reveal(folder))}
          {item(<Files className="size-3.5" />, 'Files and changes', async () => openFiles(folder))}
          {item(<FileText className="size-3.5" />, 'Logs and doctor', async () => openDiagnostics(folder))}
          {item(<SquareArrowOutUpRight className="size-3.5" />, 'Open in new window', () => a.openInNewWindow(folder))}
          {item(<Trash2 className="size-3.5" />, 'Remove from sidebar', () => a.remove(folder))}
        </div>
      ) : null}
    </div>
  );
}

type ChatFilter = ((folder: string, c: ChatItem) => boolean) | null;

function FolderNode({ folder, collapsed, filter }: { folder: string; collapsed: boolean; filter: ChatFilter }) {
  const project = useProject(folder);
  const state: RuntimeState = project?.state ?? 'stopped';
  const chats = useFolderChats(folder);
  const items = useMemo(() => chatItems(chats), [chats]);
  const shown = filter ? items.filter((c) => filter(folder, c)) : items;
  const focused = useRuntime((s) => s.folder === folder);
  const name = folderName(folder);
  const dot = STATE_DOT[state];
  const expanded = !collapsed || !!filter;
  if (filter && !shown.length) return null;
  return (
    <section aria-label={`Folder ${name}`} className="flex flex-col">
      <div className={cn('group relative flex items-center gap-0.5 rounded-md pr-0.5 hover:bg-accent/60', focused && 'bg-accent/40')}>
        <button
          className="flex min-w-0 flex-1 items-center gap-1 px-1 py-1 text-left"
          aria-expanded={expanded}
          aria-label={`${name} folder`}
          title={folder}
          onClick={() => {
            useRuntime.getState().setFolder(folder);
            void workspaceActions().setCollapsed(folder, !collapsed);
          }}
        >
          {expanded ? <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" /> : <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" />}
          <span className="truncate text-[13px] font-semibold">{name}</span>
          <span className={cn('ml-1 inline-block size-2 shrink-0 rounded-full', dot.cls)} role="img" aria-label={`runtime ${dot.label}`} title={`Runtime ${dot.label}`} />
        </button>
        <FolderMenu folder={folder} />
      </div>
      {state === 'failed' && project?.stopped ? (
        <div className="mx-1 mb-1 flex items-start gap-1.5 rounded-md bg-destructive/10 px-2 py-1 text-[11px] text-destructive" role="alert">
          <AlertTriangle className="mt-0.5 size-3 shrink-0" />
          <span className="line-clamp-3 min-w-0 flex-1 break-words" title={project.stopped}>The runtime stopped. {project.stopped}</span>
          <Button size="sm" variant="outline" className="h-6 px-1.5 text-[11px]" onClick={() => void workspaceActions().reloadAgents(folder)}>
            Restart
          </Button>
        </div>
      ) : null}
      {expanded ? (
        <div className="flex flex-col gap-0.5" role="list" aria-label={`Chats in ${name}`}>
          {chats.sessionsError ? <div className="mx-1 rounded bg-destructive/10 px-2 py-1 text-xs text-destructive" role="alert">{chats.sessionsError}</div> : null}
          {shown.length === 0 && !filter ? <div className="py-1 pl-7 text-[11px] text-muted-foreground">No chats in this folder yet.</div> : null}
          {shown.map((c) => (
            <div role="listitem" key={c.id}>
              <ChatRow folder={folder} item={c} running={state === 'running'} />
            </div>
          ))}
        </div>
      ) : null}
    </section>
  );
}

/**
 * Text of stored sessions already loaded for a message search: id -> message count and text, per
 * runtime connection, so a restart drops it (review U16).
 */
const textCaches = new WeakMap<object, Map<string, { n: number; text: string }>>();
function textCacheFor(api: object): Map<string, { n: number; text: string }> {
  let c = textCaches.get(api);
  if (!c) textCaches.set(api, (c = new Map()));
  return c;
}

/**
 * Search: titles across every folder as you type; with "Messages" on, also the message text of the
 * chats of folders whose runtime runs (the most recent 200 in all), loaded one chat at a time.
 */
function useTreeSearch() {
  const folders = useConversations((s) => s.folders);
  const projects = useRuntime((s) => s.projects);
  const [query, setQuery] = useState('');
  const [inMessages, setInMessages] = useState(false);
  const [hits, setHits] = useState<Set<string> | null>(null);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const parsed = useMemo(() => parseTreeQuery(query), [query]);
  const q = parsed.text;
  const searchable = useMemo(() => {
    const out: { api: DockerAgentApi; id: string; n: number; created: number }[] = [];
    for (const [f, c] of Object.entries(folders)) {
      const api = projects[f]?.api;
      if (!api) continue;
      for (const s of c.sessions) out.push({ api, id: s.id, n: s.num_messages, created: Date.parse(s.created_at) || 0 });
    }
    return out.sort((a, b) => b.created - a.created);
  }, [folders, projects]);
  useEffect(() => {
    setHits(null);
    setProgress(null);
    if (!q || !inMessages) return;
    let stop = false;
    const timer = setTimeout(async () => {
      const list = searchable.slice(0, MESSAGE_SEARCH_CAP);
      const found = new Set<string>();
      for (let i = 0; i < list.length && !stop; i++) {
        const s = list[i]!;
        const cache = textCacheFor(s.api);
        let c = cache.get(s.id);
        if (!c || c.n !== s.n) {
          try {
            c = { n: s.n, text: sessionText(await s.api.getSession(s.id)) };
            cache.set(s.id, c);
          } catch {
            c = { n: -1, text: '' };
          }
        }
        if (matchesQuery(c.text, q)) found.add(s.id);
        if (!stop && (i % 5 === 4 || i === list.length - 1)) {
          setHits(new Set(found));
          setProgress({ done: i + 1, total: list.length });
        }
      }
      if (!stop) setProgress({ done: list.length, total: list.length });
    }, 250);
    return () => {
      stop = true;
      clearTimeout(timer);
    };
  }, [q, inMessages, searchable]);
  const filter: ChatFilter = q || parsed.tags.length ? (_folder: string, c: ChatItem) => chatMatches(c, parsed, !!hits?.has(c.id)) : null;
  const total = Object.values(folders).reduce((n, f) => n + chatItems(f).length, 0);
  const matched = filter ? Object.entries(folders).reduce((n, [f, c]) => n + chatItems(c).filter((x) => filter(f, x)).length, 0) : total;
  return { query, setQuery, inMessages, setInMessages, filter, progress, total, matched, capped: inMessages && searchable.length > MESSAGE_SEARCH_CAP };
}

/** A starred chat in the Starred section; its folder's runtime decides what the row allows. */
function StarredRow({ folder, item }: { folder: string; item: ChatItem }) {
  const running = useProject(folder)?.state === 'running';
  return <ChatRow folder={folder} item={item} running={running} withFolder />;
}

/**
 * Starred: the starred chats of every folder, in sidebar order, each naming its folder (1.1 M1).
 * The same chats stay listed in their folders. Hidden when nothing (or nothing that matches the
 * search) is starred.
 */
function Starred({ folders, filter }: { folders: string[]; filter: ChatFilter }) {
  const byFolder = useConversations((s) => s.folders);
  const [open, setOpen] = useState(true);
  const rows = useMemo(
    () => folders.flatMap((f) => (byFolder[f] ? chatItems(byFolder[f]!) : []).filter((c) => c.favourite && (!filter || filter(f, c))).map((c) => ({ folder: f, item: c }))),
    [folders, byFolder, filter],
  );
  if (!rows.length) return null;
  return (
    <section aria-label="Starred" className="flex flex-col">
      <button className="flex items-center gap-1 rounded-md px-1 py-1 text-left hover:bg-accent/60" aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" /> : <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" />}
        <Star className="size-3.5 shrink-0 fill-warning text-warning" />
        <span className="text-[13px] font-semibold">Starred</span>
        <span className="text-[11px] text-muted-foreground">{rows.length}</span>
      </button>
      {open ? (
        <div className="flex flex-col gap-0.5" role="list" aria-label="Starred chats">
          {rows.map((r) => (
            <div role="listitem" key={`${r.folder}\n${r.item.id}`}>
              <StarredRow folder={r.folder} item={r.item} />
            </div>
          ))}
        </div>
      ) : null}
    </section>
  );
}

export function ProjectTree() {
  const { folders, collapsed } = useSettings((s) => s.settings.workspace);
  const search = useTreeSearch();
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2">
      <div className="flex flex-col gap-1">
        <div className="flex items-center gap-1">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute left-2 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input aria-label="Search chats" placeholder="Search chats" className="h-7 pl-7 text-[12px]" value={search.query} onChange={(e) => search.setQuery(e.target.value)} />
          </div>
          <Button size="icon-sm" variant={search.inMessages ? 'secondary' : 'ghost'} aria-pressed={search.inMessages} aria-label="Search message text"
            title="Also search the text of the messages (folders whose runtime runs; the 200 most recent chats)" onClick={() => search.setInMessages(!search.inMessages)}>
            <TextSearch />
          </Button>
        </div>
        {search.filter ? (
          <div className="px-1 text-[11px] text-muted-foreground" role="status">
            {search.inMessages && search.progress && search.progress.done < search.progress.total
              ? `Searching ${search.progress.done} of ${search.progress.total} chats…`
              : `${search.matched} of ${search.total} chats`}
            {search.capped ? ' (message text: the 200 most recent)' : ''}
          </div>
        ) : null}
      </div>
      <nav aria-label="Folders" className="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto">
        <Starred folders={folders} filter={search.filter} />
        {folders.map((f) => (
          <FolderNode key={f} folder={f} collapsed={collapsed.includes(f)} filter={search.filter} />
        ))}
      </nav>
    </div>
  );
}
