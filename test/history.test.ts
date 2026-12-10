// Ported from packages/agent-client/test/history.test.ts (old project, MIT).
import { describe, expect, it } from 'vitest';
import { historyToItems } from '../src/client/history.ts';

describe('historyToItems', () => {
  it('maps user/assistant/tool messages and pairs tool results by id', () => {
    const items = historyToItems('s', [
      { agent_name: '', message: { role: 'system', content: 'sys' } },
      { agent_name: 'root', implicit: true, message: { role: 'user', content: 'injected' } },
      { agent_name: 'root', message: { role: 'user', content: 'hi' } },
      { agent_name: 'root', message: { role: 'assistant', content: 'calling', reasoning_content: 'r', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'read_file', arguments: '{"path":"a"}' } }, { id: 'c2', type: 'function', function: { name: 'shell', arguments: '{bad' } }] } },
      { agent_name: 'root', message: { role: 'tool', content: 'file body', tool_call_id: 'c1' } },
    ] as never);
    expect(items.map((i) => i.kind)).toEqual(['user', 'assistant', 'tool', 'tool']);
    expect(items[2]).toMatchObject({ name: 'read_file', args: { path: 'a' }, status: 'done', response: 'file body' });
    expect(items[3]).toMatchObject({ name: 'shell', argsValid: false, status: 'error' });
    expect(items[1]).toMatchObject({ text: 'calling', reasoning: 'r' });
  });
});
