// Roadmap 0.5 milestone 5: the todo list of a chat. Fact check against the real docker-agent:
// the todo tools run without an approval in the default mode (ReadOnlyHint), their results carry
// the whole list, an update with only unknown ids is an error with `not_found`, and the list
// derived from the reloaded history equals the one derived from the live events.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { historyToItems } from '../../src/client/history.ts';
import { deriveTodos } from '../../src/client/todos.ts';
import { TurnController } from '../../src/client/turn.ts';
import { haveRuntime, startHarness, waitFor, type Harness } from './harness.ts';

describe.skipIf(!haveRuntime)('todo list of a chat', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await startHarness({ name: 'todo', agentsFrom: 'test/integration/fixtures/todo-agents' });
  }, 30_000);
  afterAll(async () => {
    await h?.close();
  }, 30_000);

  async function turn(sessionId: string, text: string) {
    const t = new TurnController(h.api, sessionId);
    let asked = false;
    await t.start({ agentId: 'todo', messages: [{ role: 'user', content: text }] });
    await waitFor(() => t.state.status === 'waiting-approval' || !t.active, 20_000, 'approval or end');
    if (t.active) {
      asked = true;
      await t.approve('reject', { sessionId: [...t.state.approvals.keys()][0]! });
    }
    await t.finished;
    return { t, asked };
  }

  it('live list, no approval, history reload gives the same list', async () => {
    const s = await h.api.createSession({ working_dir: h.project });
    const { t, asked } = await turn(s.id!, '[[todo]] fix the bug');
    expect(asked).toBe(false);
    expect(t.state.status).toBe('finished');
    const live = deriveTodos(t.state.items);
    expect(live).toHaveLength(1);
    expect(live[0]!.agent).toBe('root');
    expect(live[0]!.todos).toEqual([
      { id: 'todo_1', description: 'Read the code', status: 'completed' },
      { id: 'todo_2', description: 'Write the fix', status: 'in-progress' },
      { id: 'todo_3', description: 'Run the tests', status: 'pending' },
    ]);
    // todo_9 was unknown, the other two updates applied.
    expect(live[0]!.notFound).toEqual(['todo_9']);
    const history = deriveTodos(historyToItems(s.id!, (await h.api.getSession(s.id!)).messages));
    expect(history).toEqual(live);
  }, 60_000);

  it('only unknown ids: an error with not_found, the list stays as it was', async () => {
    const s = await h.api.createSession({ working_dir: h.project });
    await turn(s.id!, '[[todo]] start');
    const { t } = await turn(s.id!, '[[todobad]]');
    const call = t.state.items.find((i) => i.kind === 'tool' && i.name === 'update_todos');
    expect(call && call.kind === 'tool' ? [call.isError, JSON.parse(call.response ?? '{}').not_found] : null).toEqual([true, ['todo_42']]);
    const all = deriveTodos(historyToItems(s.id!, (await h.api.getSession(s.id!)).messages));
    expect(all[0]!.todos!.map((x) => x.status)).toEqual(['completed', 'in-progress', 'pending']);
    expect(all[0]!.notFound).toEqual(['todo_42']);
  }, 60_000);
});
