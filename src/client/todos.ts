// Todo list of a chat (roadmap 0.5 milestone 5). Todo part of
// apps/desktop/src/features/plans/activity.ts (old project, MIT); tasks, plans, background jobs,
// scheduler and webhooks are not ported.
//
// Derived only from tool results in the timeline (live or loaded history). Nothing is invented:
// a list exists only once a tool result carrying the whole list was seen; a call without a result
// is "pending" and changes nothing.
//
// Upstream shapes (docker-agent v1.168.1, pkg/tools/builtin/todo/todo.go):
//  - create_todo / create_todos / update_todos return `{ …, all_todos: Todo[] }`,
//    list_todos returns `{ todos: Todo[] }`; the result Meta is the full Todo[] (storage.All).
//  - update_todos with only unknown ids returns `{ not_found: [...] }` with isError and no list.
//  - Todo = { id, description, status }, status pending | in-progress | completed.
//  - One list per toolset, i.e. per agent unless the toolset says `shared: true`.
import type { TimelineItem } from './reducer.ts';

type ToolItem = Extract<TimelineItem, { kind: 'tool' }>;

export const TODO_TOOLS: readonly string[] = ['create_todo', 'create_todos', 'update_todos', 'list_todos'];

export interface TodoItem {
  id: string;
  description: string;
  /** Upstream status string: pending | in-progress | completed (others kept as given). */
  status: string;
}

export interface TodoList {
  /** Agent whose toolset holds the list; null when the event did not name one. */
  agent: string | null;
  /** null until a tool result carrying the full list was seen. */
  todos: TodoItem[] | null;
  /** Calls without a result yet (requested, waiting for approval, running). */
  pending: number;
  /** Ids an update_todos call did not find (latest call only). */
  notFound: string[];
  /** Results that could not be read as a todo list. */
  problems: string[];
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

function toTodos(v: unknown): TodoItem[] | null {
  if (!Array.isArray(v)) return null;
  const out: TodoItem[] = [];
  for (const t of v) {
    if (!isObj(t) || typeof t.id !== 'string') return null;
    out.push({ id: t.id, description: typeof t.description === 'string' ? t.description : '', status: typeof t.status === 'string' ? t.status : '' });
  }
  return out;
}

function parseJson(s: string | null): unknown {
  if (s === null) return undefined;
  try {
    return JSON.parse(s);
  } catch {
    return undefined;
  }
}

/** Result meta: a live tool_call_response carries ToolCallResult{output, meta}; history carries tool_result_meta itself. */
function metaOf(it: ToolItem): unknown {
  const r = it.result;
  if (isObj(r) && 'output' in r) return r.meta;
  return r;
}

export function isTodoTool(name: string): boolean {
  return TODO_TOOLS.includes(name);
}

/** The todo lists of a chat, one per agent, in the order the agents first used the toolset. */
export function deriveTodos(items: readonly TimelineItem[]): TodoList[] {
  const lists = new Map<string, TodoList>();
  for (const it of items) {
    if (it.kind !== 'tool' || !isTodoTool(it.name)) continue;
    const key = it.agent ?? '\u0000';
    let st = lists.get(key);
    if (!st) lists.set(key, (st = { agent: it.agent, todos: null, pending: 0, notFound: [], problems: [] }));
    if (it.status === 'rejected' || it.status === 'blocked' || it.status === 'retracted') continue; // the tool did not run
    if (it.response === null) {
      st.pending++;
      continue;
    }
    const out = parseJson(it.response);
    if (isObj(out) && Array.isArray(out.not_found)) st.notFound = out.not_found.filter((x): x is string => typeof x === 'string');
    else if (!it.isError) st.notFound = [];
    if (it.isError) continue;
    const snap = (isObj(out) ? (toTodos(out.all_todos) ?? toTodos(out.todos)) : null) ?? toTodos(metaOf(it));
    if (snap) st.todos = snap;
    else st.problems.push(`${it.name}: the result could not be read as a todo list`);
  }
  return [...lists.values()];
}

export function todoCounts(lists: readonly TodoList[]): { done: number; total: number } {
  let done = 0;
  let total = 0;
  for (const l of lists) {
    for (const t of l.todos ?? []) {
      total++;
      if (t.status === 'completed') done++;
    }
  }
  return { done, total };
}
