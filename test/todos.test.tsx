// @vitest-environment jsdom
// Roadmap 0.5 milestone 5: the todo list of a chat, derived from tool results only.
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, test } from 'vitest';
import { historyToItems } from '../src/client/history.ts';
import type { TimelineItem } from '../src/client/reducer.ts';
import { deriveTodos, todoCounts } from '../src/client/todos.ts';
import { TodoChip } from '../src/ui/chat/TodoChip.tsx';
import type { SessionMessage } from '../src/sdk/index.ts';

afterEach(cleanup);

type Tool = Extract<TimelineItem, { kind: 'tool' }>;
let n = 0;
function tool(name: string, args: unknown, response: string | null, p: Partial<Tool> = {}): TimelineItem {
  n++;
  return {
    id: `t${n}`, sessionId: 's1', attribution: 'explicit', agent: 'root', receivedAt: 0, kind: 'tool', toolCallId: `c${n}`, name, category: null,
    definition: null, argsText: JSON.stringify(args), args, argsValid: true, output: '', outputTruncated: false, response, result: undefined,
    isError: false, status: response === null ? 'running' : 'done', confirmationMetadata: null, blockedMessage: null, ...p,
  };
}

// Outputs exactly as pkg/tools/builtin/todo/todo.go marshals them.
const created = JSON.stringify({
  created: [{ id: 'todo_1', description: 'Write tests', status: 'pending' }, { id: 'todo_2', description: 'Ship release', status: 'pending' }],
  all_todos: [{ id: 'todo_1', description: 'Write tests', status: 'pending' }, { id: 'todo_2', description: 'Ship release', status: 'pending' }],
  reminder: 'The following todos are still incomplete and MUST be completed: (pending) [todo_1] Write tests (pending) [todo_2] Ship release',
});
const updated = JSON.stringify({
  updated: [{ id: 'todo_1', status: 'completed' }, { id: 'todo_2', status: 'in-progress' }],
  all_todos: [{ id: 'todo_1', description: 'Write tests', status: 'completed' }, { id: 'todo_2', description: 'Ship release', status: 'in-progress' }],
});

describe('deriveTodos', () => {
  test('create_todos → update_todos uses the all_todos snapshots', () => {
    const lists = deriveTodos([tool('create_todos', { descriptions: ['Write tests', 'Ship release'] }, created), tool('update_todos', {}, updated)]);
    expect(lists).toHaveLength(1);
    expect(lists[0]!.agent).toBe('root');
    expect(lists[0]!.todos).toEqual([
      { id: 'todo_1', description: 'Write tests', status: 'completed' },
      { id: 'todo_2', description: 'Ship release', status: 'in-progress' },
    ]);
    expect(todoCounts(lists)).toEqual({ done: 1, total: 2 });
  });

  test('create_todo and list_todos', () => {
    const one = JSON.stringify({ created: { id: 'todo_1', description: 'A', status: 'pending' }, all_todos: [{ id: 'todo_1', description: 'A', status: 'pending' }] });
    const list = JSON.stringify({ todos: [{ id: 'todo_1', description: 'A', status: 'in-progress' }] });
    expect(deriveTodos([tool('create_todo', { description: 'A' }, one)])[0]!.todos).toEqual([{ id: 'todo_1', description: 'A', status: 'pending' }]);
    expect(deriveTodos([tool('create_todo', { description: 'A' }, one), tool('list_todos', {}, list)])[0]!.todos![0]!.status).toBe('in-progress');
    // list_todos on an empty list returns todos: [].
    expect(deriveTodos([tool('list_todos', {}, JSON.stringify({ todos: [] }))])[0]!.todos).toEqual([]);
  });

  test('a call without a result is pending and changes nothing', () => {
    const lists = deriveTodos([tool('create_todos', {}, created), tool('update_todos', { updates: [{ id: 'todo_1', status: 'completed' }] }, null, { status: 'awaiting-approval' })]);
    expect(lists[0]!.todos!.map((t) => t.status)).toEqual(['pending', 'pending']);
    expect(lists[0]!.pending).toBe(1);
  });

  test('a call before any result: the list is unknown, not empty', () => {
    const lists = deriveTodos([tool('create_todos', { descriptions: ['x'] }, null)]);
    expect(lists[0]!.todos).toBeNull();
    expect(todoCounts(lists)).toEqual({ done: 0, total: 0 });
  });

  test('rejected calls and not_found errors change no status', () => {
    const lists = deriveTodos([
      tool('create_todos', {}, created),
      tool('update_todos', {}, 'The user rejected the tool call.', { status: 'rejected', isError: true }),
      tool('update_todos', {}, JSON.stringify({ not_found: ['todo_9'], all_todos: null }), { status: 'error', isError: true }),
    ]);
    expect(lists[0]!.todos!.map((t) => t.status)).toEqual(['pending', 'pending']);
    expect(lists[0]!.notFound).toEqual(['todo_9']);
    expect(lists[0]!.pending).toBe(0);
    // A later successful call clears not_found.
    const after = deriveTodos([...([] as TimelineItem[]), tool('create_todos', {}, created), tool('update_todos', {}, JSON.stringify({ not_found: ['x'] }), { isError: true }), tool('update_todos', {}, updated)]);
    expect(after[0]!.notFound).toEqual([]);
  });

  test('partly unknown ids: the update applies and the unknown ids are named', () => {
    const out = JSON.stringify({ updated: [{ id: 'todo_1', status: 'completed' }], not_found: ['todo_7'], all_todos: [{ id: 'todo_1', description: 'Write tests', status: 'completed' }] });
    const lists = deriveTodos([tool('update_todos', {}, out)]);
    expect(lists[0]!.todos).toEqual([{ id: 'todo_1', description: 'Write tests', status: 'completed' }]);
    expect(lists[0]!.notFound).toEqual(['todo_7']);
  });

  test('the result meta is used when the output is not JSON (live and history meta shapes)', () => {
    const meta = [{ id: 'todo_1', description: 'A', status: 'in-progress' }];
    expect(deriveTodos([tool('update_todos', {}, 'not json', { result: { output: 'not json', meta } })])[0]!.todos).toEqual(meta);
    expect(deriveTodos([tool('update_todos', {}, 'not json', { result: meta })])[0]!.todos).toEqual(meta);
    const bad = deriveTodos([tool('update_todos', {}, 'not json')]);
    expect(bad[0]!.todos).toBeNull();
    expect(bad[0]!.problems[0]).toMatch(/could not be read/);
  });

  test('one list per agent; other tools are ignored', () => {
    const lists = deriveTodos([
      tool('read_file', { path: 'x' }, 'content'),
      tool('create_todos', {}, created),
      tool('create_todos', {}, JSON.stringify({ all_todos: [{ id: 'todo_1', description: 'Review', status: 'completed' }] }), { agent: 'reviewer' }),
    ]);
    expect(lists.map((l) => l.agent)).toEqual(['root', 'reviewer']);
    expect(todoCounts(lists)).toEqual({ done: 1, total: 3 });
  });

  test('history reload gives the same list as the live items', () => {
    const msgs = [
      { agent_name: 'root', message: { role: 'user', content: 'go' } },
      { agent_name: 'root', message: { role: 'assistant', content: '', tool_calls: [{ id: 'a', type: 'function', function: { name: 'create_todos', arguments: '{"descriptions":["Write tests","Ship release"]}' } }] } },
      { agent_name: 'root', message: { role: 'tool', tool_call_id: 'a', content: created, tool_result_meta: JSON.parse(created).all_todos } },
      { agent_name: 'root', message: { role: 'assistant', content: '', tool_calls: [{ id: 'b', type: 'function', function: { name: 'update_todos', arguments: '{}' } }] } },
      { agent_name: 'root', message: { role: 'tool', tool_call_id: 'b', content: updated } },
      // Interrupted call (no stored result): history marks it as an error; nothing changes.
      { agent_name: 'root', message: { role: 'assistant', content: '', tool_calls: [{ id: 'c', type: 'function', function: { name: 'update_todos', arguments: '{}' } }] } },
    ] as unknown as SessionMessage[];
    const lists = deriveTodos(historyToItems('s1', msgs));
    expect(lists[0]!.todos).toEqual(JSON.parse(updated).all_todos);
    expect(lists[0]!.pending).toBe(0);
  });
});

describe('TodoChip', () => {
  test('nothing without todo calls', () => {
    const { container } = render(<TodoChip items={[tool('read_file', {}, 'x')]} />);
    expect(container.textContent).toBe('');
  });
  test('"Todo 1/2" opens the list with each item\'s state', () => {
    render(<TodoChip items={[tool('create_todos', {}, created), tool('update_todos', {}, updated)]} />);
    const chip = screen.getByRole('button', { name: 'Todo 1/2, todo list' });
    expect(chip.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(chip);
    expect(chip.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByLabelText('Write tests: completed')).toBeTruthy();
    expect(screen.getByLabelText('Ship release: in progress')).toBeTruthy();
    expect(screen.queryByText('root')).toBeNull(); // one agent: no label
  });
  test('updates when new items arrive (live)', () => {
    const first = [tool('create_todos', {}, created)];
    const { rerender } = render(<TodoChip items={first} />);
    expect(screen.getByRole('button', { name: 'Todo 0/2, todo list' })).toBeTruthy();
    rerender(<TodoChip items={[...first, tool('update_todos', {}, updated)]} />);
    expect(screen.getByRole('button', { name: 'Todo 1/2, todo list' })).toBeTruthy();
  });
  test('in a team each list is labelled with its agent', () => {
    render(<TodoChip items={[tool('transfer_task', {}, 'ok'), tool('create_todos', {}, created, { agent: 'coder' })]} />);
    fireEvent.click(screen.getByRole('button', { name: 'Todo 0/2, todo list' }));
    expect(screen.getByRole('region', { name: 'Todo list of coder' })).toBeTruthy();
  });
});
