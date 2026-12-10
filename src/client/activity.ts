// The compact activity view (roadmap 0.5 milestone 13, spec docs/ACTIVITY-VIEW.md): a pure
// projection of timeline items into rows. User messages and assistant text stay rows of their own;
// reasoning, tool calls, delegations and info notices between them become activity groups of
// subgroups (runs of one category) with labels such as "Read 8 files" or "12 tools used". Nothing
// is dropped: every input item is in exactly one row (an assistant item with reasoning and text
// is in two places: its reasoning in a group, its text as a row). Plain TypeScript, no React.

import { hasActions } from './openui-split.ts';
import type { TimelineItem } from './reducer.ts';

export type Category = 'thinking' | 'read' | 'search' | 'explore' | 'edit' | 'create' | 'delete' | 'command' | 'web' | 'plan' | 'skill' | 'memory' | 'delegate' | 'ask' | 'generic';

type Of<K extends TimelineItem['kind']> = Extract<TimelineItem, { kind: K }>;
export type ToolItem = Of<'tool'>;
export type AssistantItem = Of<'assistant'>;
export type DelegationItem = Of<'delegation'>;
export type NoticeItem = Of<'notice'>;

const NAMES: Record<string, Category> = {
  think: 'thinking',
  read_file: 'read', read_multiple_files: 'read', read_skill_file: 'read',
  search_files_content: 'search', lsp_references: 'search', lsp_workspace_symbols: 'search', lsp_document_symbols: 'search', lsp_definition: 'search', lsp_implementations: 'search',
  directory_tree: 'explore', list_directory: 'explore',
  edit_file: 'edit', lsp_rename: 'edit', lsp_format: 'edit', lsp_code_actions: 'edit',
  write_file: 'create', create_directory: 'create',
  remove_directory: 'delete',
  shell: 'command',
  fetch: 'web', open_url: 'web',
  create_todo: 'plan', create_todos: 'plan', update_todos: 'plan', list_todos: 'plan',
  read_skill: 'skill', run_skill: 'skill',
  add_memory: 'memory', get_memories: 'memory', search_memories: 'memory', update_memory: 'memory', delete_memory: 'memory',
  transfer_task: 'delegate', handoff: 'delegate',
  user_prompt: 'ask',
  lsp_hover: 'generic', lsp_diagnostics: 'generic',
};
const CATEGORIES: Record<string, Category> = {
  think: 'thinking', lsp: 'search', shell: 'command', background_jobs: 'command', fetch: 'web', open_url: 'web',
  todo: 'plan', tasks: 'plan', plan: 'plan', skills: 'skill', memory: 'memory', transfer: 'delegate', handoff: 'delegate', user_prompt: 'ask',
};

/** The category of a timeline item: the tool name first, then the definition's category (spec 4.2). */
export function classify(item: TimelineItem): Category {
  if (item.kind === 'assistant') return 'thinking';
  if (item.kind === 'delegation') return 'delegate';
  if (item.kind !== 'tool') return 'generic';
  const category = item.category ?? item.definition?.category ?? null;
  // Every MCP tool is generic: its name is the server's, not docker-agent's.
  if (category === 'mcp' || category === 'mcp_catalog') return 'generic';
  const byName = NAMES[item.name];
  if (byName) return byName;
  if (/_background_jobs?$/.test(item.name)) return 'command';
  if (/_background_agents?$/.test(item.name)) return 'delegate';
  if (item.name.startsWith('git_')) return 'generic';
  return (category && CATEGORIES[category]) || 'generic';
}

const TERMINAL = new Set(['done', 'error', 'rejected', 'retracted', 'blocked']);

/**
 * docker-agent's shell tool reports a failing command as a normal result whose text starts with
 * "Error executing command:" (or a timeout / cancel notice), possibly after a [shell-hint]
 * paragraph (pkg/tools/builtin/shell/shell.go; docs/DOCKER-AGENT-FACTS.md "Activity view").
 */
export function shellFailed(response: string | null): boolean {
  if (!response) return false;
  const text = response.startsWith('[shell-hint]') ? response.slice(response.indexOf('\n\n') + 2) : response;
  return /^(Error executing command|Command timed out after|Command cancelled)/.test(text);
}

export function toolFailed(t: ToolItem): boolean {
  return t.status === 'error' || t.status === 'rejected' || t.status === 'blocked' || t.isError || (t.name === 'shell' && t.status === 'done' && shellFailed(t.response));
}

export type Activity =
  | { kind: 'reasoning'; key: string; item: AssistantItem }
  | { kind: 'tool'; key: string; item: ToolItem; category: Category }
  | { kind: 'delegation'; key: string; item: DelegationItem }
  | { kind: 'note'; key: string; item: NoticeItem }
  /** An assistant item with no text and no reasoning yet: kept in the group, not shown. */
  | { kind: 'empty'; key: string; item: AssistantItem };

export interface ActivitySubgroup { key: string; category: Category; entries: Activity[]; running: number; failed: number; waiting: number }

export interface ActivityGroup {
  key: string;
  sessionId: string | null;
  agent: string | null;
  subgroups: ActivitySubgroup[];
  entries: Activity[];
  state: 'live' | 'settled';
  running: number;
  failed: number;
  waiting: number;
  /** Index of the current subgroup while live (the last one), else -1. */
  current: number;
  /** The collapsed line: "Read 8 files", "12 tools used", "Reading 2 files… · 1 more running". */
  label: string;
}

export type Row =
  | { kind: 'item'; key: string; item: TimelineItem }
  | { kind: 'text'; key: string; item: AssistantItem }
  | { kind: 'activity'; key: string; group: ActivityGroup }
  | { kind: 'fold'; key: string; turn: FoldedTurn };

export interface FoldedTurn { userKey: string; label: string; rows: Row[] }

/** The key of an item that is the same live and after "Reload history" where docker-agent allows it (spec 4.5). */
export function itemKey(item: TimelineItem): string {
  if (item.kind === 'tool') return `t:${item.sessionId ?? ''}:${item.toolCallId}`;
  if ((item.kind === 'assistant' || item.kind === 'user') && item.messageId) return `m:${item.messageId}`;
  if (item.kind === 'delegation') return `d:${item.childSessionId}`;
  return item.id;
}

/** Whether a member is still at work (only while the chat's turn is active). */
function memberRunning(a: Activity, active: boolean): boolean {
  if (!active) return false;
  switch (a.kind) {
    case 'tool': return !TERMINAL.has(a.item.status);
    case 'delegation': return a.item.status === 'running';
    case 'reasoning': return !a.item.done && !a.item.text;
    default: return false;
  }
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const SETTLED: Record<Category, (n: number) => string> = {
  thinking: () => 'Thought',
  read: (n) => `Read ${plural(n, 'file', 'files')}`,
  search: (n) => plural(n, 'search', 'searches'),
  explore: (n) => `Explored ${plural(n, 'directory', 'directories')}`,
  edit: (n) => `Edited ${plural(n, 'file', 'files')}`,
  create: (n) => `Created ${plural(n, 'file', 'files')}`,
  delete: (n) => `Removed ${plural(n, 'item', 'items')}`,
  command: (n) => `Ran ${plural(n, 'command', 'commands')}`,
  web: (n) => plural(n, 'web request', 'web requests'),
  plan: () => 'Updated the plan',
  skill: (n) => `Used ${plural(n, 'skill', 'skills')}`,
  memory: (n) => `Used memory ${plural(n, 'time', 'times')}`,
  delegate: (n) => (n === 1 ? 'Delegated a task' : `Delegated ${n} tasks`),
  ask: () => 'Asked you',
  generic: (n) => `Used ${plural(n, 'tool', 'tools')}`,
};
const LIVE: Record<Category, (n: number) => string> = {
  thinking: () => 'Thinking…',
  read: (n) => `Reading ${plural(n, 'file', 'files')}…`,
  search: () => 'Searching the codebase…',
  explore: () => 'Exploring directories…',
  edit: (n) => `Editing ${plural(n, 'file', 'files')}…`,
  create: (n) => `Creating ${plural(n, 'file', 'files')}…`,
  delete: () => 'Removing…',
  command: (n) => (n === 1 ? 'Running a command…' : `Running ${n} commands…`),
  web: () => 'Browsing the web…',
  plan: () => 'Updating the plan…',
  skill: () => 'Reading a skill…',
  memory: () => 'Using memory…',
  delegate: () => 'Delegating…',
  ask: () => 'Asking you…',
  generic: (n) => `Using ${plural(n, 'tool', 'tools')}…`,
};

const FILE_CATEGORIES = new Set<Category>(['read', 'edit', 'create']);

/** Tool calls of a subgroup that count (retracted calls are shown, not counted). */
function counted(entries: Activity[]): ToolItem[] {
  return entries.flatMap((a) => (a.kind === 'tool' && a.item.status !== 'retracted' ? [a.item] : []));
}

/** "N files": distinct paths when every call names one, else the number of calls (spec 4.4). */
function fileCount(tools: ToolItem[]): number {
  const paths = tools.map((t) => (t.argsValid && t.args && typeof t.args === 'object' ? (t.args as { path?: unknown }).path : undefined));
  return paths.length && paths.every((p) => typeof p === 'string') ? new Set(paths).size : tools.length;
}

function delegateName(entries: Activity[]): string | null {
  for (const a of entries) {
    if (a.kind === 'delegation') return a.item.childAgent;
    if (a.kind === 'tool' && a.item.name === 'transfer_task' && a.item.args && typeof a.item.args === 'object') {
      const agent = (a.item.args as { agent?: unknown }).agent;
      if (typeof agent === 'string') return agent;
    }
  }
  return null;
}

/** How many delegations a set of members stands for: delegation items when there are any, else the calls. */
function delegations(entries: Activity[]): number {
  const items = entries.filter((a) => a.kind === 'delegation').length;
  return items || counted(entries).filter((t) => classify(t) === 'delegate').length;
}

export function subgroupLabel(s: ActivitySubgroup, live: boolean): string {
  const tools = counted(s.entries);
  if (s.category === 'delegate') {
    const name = delegateName(s.entries);
    const n = delegations(s.entries);
    const base = live ? `Delegating to ${name ?? 'a sub-agent'}…` : n === 1 && name ? `Delegated to ${name}` : SETTLED.delegate(n);
    return s.failed && !live ? `${base} · ${s.failed} failed` : base;
  }
  const n = live && s.running ? (s.category === 'command' ? s.running : tools.length) : FILE_CATEGORIES.has(s.category) ? fileCount(tools) : tools.length;
  const base = live ? LIVE[s.category](n) : SETTLED[s.category](n);
  return s.failed && !live ? `${base} · ${s.failed} failed` : base;
}

function groupLabel(g: Omit<ActivityGroup, 'label'>): string {
  const cats = new Set(g.subgroups.map((s) => s.category));
  if (g.state === 'live' && g.current >= 0) {
    const cur = g.subgroups[g.current]!;
    const rest = g.running - cur.running;
    return `${subgroupLabel(cur, true)}${rest > 0 ? ` · ${rest} more running` : ''}`;
  }
  const failed = g.failed ? ` · ${g.failed} failed` : '';
  if (cats.size === 1) {
    const only = g.subgroups[0]!;
    if (only.category === 'delegate' && g.subgroups.length > 1) return `${SETTLED.delegate(delegations(g.entries))}${failed}`;
    return subgroupLabel({ ...only, entries: g.subgroups.flatMap((s) => s.entries), failed: g.failed }, false);
  }
  const nonThinking = [...cats].filter((c) => c !== 'thinking');
  if (!nonThinking.length) return 'Thought';
  const tools = counted(g.entries);
  const transfers = tools.filter((t) => classify(t) === 'delegate').length;
  const extra = Math.max(0, g.entries.filter((a) => a.kind === 'delegation').length - transfers);
  return `${plural(tools.length + extra, 'tool used', 'tools used')}${failed}`;
}

interface Builder { sessionId: string | null; agent: string | null; entries: Activity[]; active: boolean }

/**
 * Projects one session's items (after groupDelegations) into rows (spec 4.3). `active`: the chat's
 * turn runs; only items after the last user message belong to it (earlier turns are settled).
 */
export function projectActivity(items: readonly TimelineItem[], opts: { active: boolean }): Row[] {
  const rows: Row[] = [];
  let open: Builder | null = null;
  // Read through a function: TypeScript does not see the closures below assign `open`.
  const current = (): Builder | null => open;
  let notes: Of<'notice'>[] = [];
  let lastUser = -1;
  items.forEach((it, i) => it.kind === 'user' && (lastUser = i));
  let index = -1;

  const flushNotes = () => {
    for (const n of notes) rows.push({ kind: 'item', key: itemKey(n), item: n });
    notes = [];
  };
  const close = () => {
    if (open) rows.push({ kind: 'activity', key: `g:${open.entries[0]!.key}`, group: finish(open, open.active) });
    open = null;
    flushNotes();
  };
  const add = (item: TimelineItem, a: Activity) => {
    if (open && (open.sessionId !== item.sessionId || open.agent !== item.agent)) close();
    if (!open) {
      open = { sessionId: item.sessionId, agent: item.agent, entries: [], active: opts.active && index > lastUser };
      // Info notes seen just before the group's first member belong to it.
      const same = notes.filter((n) => n.sessionId === item.sessionId && n.agent === item.agent);
      const other = notes.filter((n) => !same.includes(n));
      for (const n of other) rows.push({ kind: 'item', key: itemKey(n), item: n });
      notes = [];
      open.entries.push(a);
      for (const n of same) open.entries.push({ kind: 'note', key: itemKey(n), item: n });
      return;
    }
    open.entries.push(a);
  };

  for (const item of items) {
    index++;
    switch (item.kind) {
      case 'tool':
        add(item, { kind: 'tool', key: itemKey(item), item, category: classify(item) });
        break;
      case 'delegation':
        add(item, { kind: 'delegation', key: itemKey(item), item });
        break;
      case 'assistant': {
        const k = itemKey(item);
        const text = item.text.trim() !== '' || !!item.parts?.length;
        const reasoning = item.reasoning.trim() !== '';
        if (!text && !reasoning) {
          // Empty while the model starts (or a stored message with tool calls only): it does not split a group.
          const o = current();
          if (o && o.sessionId === item.sessionId && o.agent === item.agent) o.entries.push({ kind: 'empty', key: `${k}:empty`, item });
          else {
            close();
            rows.push({ kind: 'item', key: k, item });
          }
          break;
        }
        if (reasoning) add(item, { kind: 'reasoning', key: `${k}:reasoning`, item });
        if (text) {
          close();
          rows.push({ kind: 'text', key: `${k}:text`, item });
        }
        break;
      }
      case 'notice':
        if (item.level === 'info' && item.eventType !== 'agent_switching') {
          const o = current();
          if (o && o.sessionId === item.sessionId && o.agent === item.agent) o.entries.push({ kind: 'note', key: itemKey(item), item });
          else {
            if (o) close();
            notes.push(item);
          }
          break;
        }
        close();
        rows.push({ kind: 'item', key: itemKey(item), item });
        break;
      default:
        close();
        rows.push({ kind: 'item', key: itemKey(item), item });
    }
  }
  close();
  return rows;
}

function finish(b: Builder, active: boolean): ActivityGroup {
  const subgroups: ActivitySubgroup[] = [];
  const leading: Activity[] = [];
  for (const a of b.entries) {
    if (a.kind === 'note' || a.kind === 'empty') {
      const last = subgroups.at(-1);
      if (last) last.entries.push(a);
      else leading.push(a);
      continue;
    }
    const category = a.kind === 'tool' ? a.category : a.kind === 'delegation' ? 'delegate' : 'thinking';
    const last = subgroups.at(-1);
    // A delegation item joins the transfer_task call just before it; any other delegation starts its own subgroup.
    const joinsTransfer = a.kind === 'delegation' && last?.category === 'delegate' && last.entries.at(-1)?.kind === 'tool' && !last.entries.some((e) => e.kind === 'delegation');
    if (last && last.category === category && (a.kind !== 'delegation' || joinsTransfer) && !(a.kind === 'tool' && category === 'delegate' && last.entries.some((e) => e.kind === 'delegation'))) {
      last.entries.push(a);
    } else {
      subgroups.push({ key: `g:${b.entries[0]!.key}/${a.key}`, category, entries: [...(subgroups.length ? [] : leading), a], running: 0, failed: 0, waiting: 0 });
    }
  }
  for (const s of subgroups) {
    for (const a of s.entries) {
      if (memberRunning(a, active)) s.running++;
      if (a.kind === 'tool' && toolFailed(a.item)) s.failed++;
      if (a.kind === 'tool' && active && a.item.status === 'awaiting-approval') s.waiting++;
    }
  }
  const running = subgroups.reduce((n, s) => n + s.running, 0);
  const g = {
    key: `g:${b.entries[0]!.key}`,
    sessionId: b.sessionId,
    agent: b.agent,
    subgroups,
    entries: b.entries,
    state: running > 0 ? ('live' as const) : ('settled' as const),
    running,
    failed: subgroups.reduce((n, s) => n + s.failed, 0),
    waiting: subgroups.reduce((n, s) => n + s.waiting, 0),
    current: running > 0 ? subgroups.length - 1 : -1,
  };
  return { ...g, label: groupLabel(g) };
}

/** Item ids held by a row (a group: all its members), for tests and lookups. */
export function rowItemIds(row: Row): string[] {
  switch (row.kind) {
    case 'item':
    case 'text':
      return [row.item.id];
    case 'activity':
      return row.group.entries.map((a) => a.item.id);
    case 'fold':
      return row.turn.rows.flatMap(rowItemIds);
  }
}

// ---- Completed-turn fold (spec 4.8) ----

/** "<1s", "42s", "3m 5s". */
export function formatDuration(ms: number): string {
  if (ms < 1000) return '<1s';
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`;
}

const stored = (item: TimelineItem) => item.id.startsWith('h');

function lastItemOf(rows: Row[]): TimelineItem | null {
  for (let i = rows.length - 1; i >= 0; i--) {
    const r = rows[i]!;
    if (r.kind === 'activity') return r.group.entries.at(-1)!.item;
    if (r.kind === 'item' || r.kind === 'text') return r.item;
  }
  return null;
}

/** The fold label from the user message's time to the turn's last item, when both are of one kind. */
export function foldLabel(user: TimelineItem, last: TimelineItem | null, stopped: boolean): string {
  if (!last || !user.receivedAt || !last.receivedAt || stored(user) !== stored(last)) return 'Show activity';
  const d = formatDuration(Math.max(0, last.receivedAt - user.receivedAt));
  return stopped ? `Stopped after ${d}` : `Worked for ${d}`;
}

/** Rows that stay visible in a folded turn: attention, the unfinished, the user's own shell commands,
 * and text with an interface that has buttons (milestone 14). */
function neverFolded(row: Row): boolean {
  if (row.kind === 'text') return hasActions(row.item.text);
  if (row.kind === 'activity') return row.group.state === 'live' || row.group.waiting > 0;
  if (row.kind !== 'item') return false;
  const it = row.item;
  if (it.kind === 'notice') return it.level !== 'info';
  if (it.kind === 'tool') return !TERMINAL.has(it.status);
  return it.kind !== 'assistant' && it.kind !== 'delegation';
}

/**
 * Folds every finished turn into: the user row, one fold row (its activity groups, text rows except
 * the last one, info notes), then what is never folded and the final text, in their order. The
 * running turn (the last one while `active`) and a turn with nothing to fold stay as they are.
 * `stoppedUsers`: keys of user rows whose turn was stopped.
 */
export function foldTurns(rows: Row[], opts: { active: boolean; stoppedUsers?: ReadonlySet<string> }): Row[] {
  const starts: number[] = [];
  rows.forEach((r, i) => r.kind === 'item' && r.item.kind === 'user' && starts.push(i));
  const out: Row[] = rows.slice(0, starts[0] ?? rows.length);
  starts.forEach((start, n) => {
    const end = starts[n + 1] ?? rows.length;
    const user = rows[start] as Extract<Row, { kind: 'item' }>;
    const turn = rows.slice(start + 1, end);
    let finalText = -1;
    for (let i = turn.length - 1; i >= 0; i--) if (turn[i]!.kind === 'text') { finalText = i; break; }
    const folded = turn.filter((r, i) => i !== finalText && !neverFolded(r));
    if ((opts.active && n === starts.length - 1) || !folded.length) {
      out.push(user, ...turn);
      return;
    }
    const label = foldLabel(user.item, lastItemOf(turn), opts.stoppedUsers?.has(user.key) ?? false);
    out.push(user, { kind: 'fold', key: `f:${user.key}`, turn: { userKey: user.key, label, rows: folded } }, ...turn.filter((r) => !folded.includes(r)));
  });
  return out;
}
