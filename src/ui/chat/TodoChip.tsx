// Chat header: "Todo 2/5" chip that opens the agent's todo list (roadmap 0.5 milestone 5).
import { Check, Circle, CircleDot, ListTodo } from 'lucide-react';
import { useMemo, useState } from 'react';
import { deriveTodos, todoCounts, type TodoItem, type TodoList } from '../../client/todos.ts';
import type { TimelineItem } from '../../client/reducer.ts';

function StatusIcon({ status }: { status: string }) {
  if (status === 'completed') return <Check className="size-3.5 shrink-0 text-success" aria-hidden />;
  if (status === 'in-progress') return <CircleDot className="size-3.5 shrink-0 text-primary" aria-hidden />;
  return <Circle className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />;
}

const STATUS_TEXT: Record<string, string> = { pending: 'pending', 'in-progress': 'in progress', completed: 'completed' };

function Row({ t }: { t: TodoItem }) {
  const state = STATUS_TEXT[t.status] ?? (t.status || 'unknown');
  return (
    <li className="flex items-start gap-2 py-0.5" aria-label={`${t.description || t.id}: ${state}`}>
      <span className="mt-0.5"><StatusIcon status={t.status} /></span>
      <span className={`min-w-0 flex-1 break-words ${t.status === 'completed' ? 'text-muted-foreground line-through' : ''}`}>{t.description || t.id}</span>
    </li>
  );
}

function List({ list, labelled }: { list: TodoList; labelled: boolean }) {
  const name = list.agent ?? 'agent';
  return (
    <section aria-label={labelled ? `Todo list of ${name}` : 'Todo list'} className="mb-2 last:mb-0">
      {labelled ? <div className="mb-0.5 text-[11px] font-semibold text-muted-foreground">{name}</div> : null}
      {list.todos === null ? (
        <div className="text-[11px] text-muted-foreground">No list yet: the todo tool has not returned one.</div>
      ) : list.todos.length === 0 ? (
        <div className="text-[11px] text-muted-foreground">The list is empty.</div>
      ) : (
        <ul>{list.todos.map((t) => <Row key={t.id} t={t} />)}</ul>
      )}
      {list.pending ? <div className="mt-1 text-[11px] text-muted-foreground">{list.pending === 1 ? '1 change' : `${list.pending} changes`} waiting for a result</div> : null}
      {list.notFound.length ? <div className="mt-1 text-[11px] text-warning">{`Not found: ${list.notFound.join(', ')}`}</div> : null}
      {list.problems.length ? <div className="mt-1 text-[11px] text-warning">{list.problems[list.problems.length - 1]}</div> : null}
    </section>
  );
}

/** Shown only when an agent of this chat used the todo toolset. */
export function TodoChip({ items }: { items: readonly TimelineItem[] }) {
  const lists = useMemo(() => deriveTodos(items), [items]);
  // In a team (more than one agent in the chat) each list is labelled with its agent's name.
  const team = useMemo(() => new Set(items.map((i) => i.agent).filter((a) => a !== null)).size > 1, [items]);
  const [open, setOpen] = useState(false);
  if (!lists.length) return null;
  const { done, total } = todoCounts(lists);
  const label = `Todo ${done}/${total}`;
  const labelled = team || lists.length > 1;
  return (
    <div className="relative">
      <button className="flex h-6 items-center gap-1 whitespace-nowrap rounded-md border px-1.5 text-[11px] hover:bg-accent" aria-expanded={open} aria-label={`${label}, todo list`} onClick={() => setOpen(!open)}>
        <ListTodo className="size-3.5 text-muted-foreground" aria-hidden />
        {label}
      </button>
      {open ? (
        <div role="group" aria-label="Todo list" className="absolute left-0 top-7 z-40 max-h-96 w-80 overflow-auto rounded-md border bg-popover p-2 text-[12px] shadow-md">
          {lists.map((l) => <List key={l.agent ?? ''} list={l} labelled={labelled} />)}
        </div>
      ) : null}
    </div>
  );
}
