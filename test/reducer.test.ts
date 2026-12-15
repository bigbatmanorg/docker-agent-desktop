// Ported from packages/agent-client/test/reducer.test.ts (old project, MIT).
import { describe, expect, it } from 'vitest';
import { EventDecoder } from '../src/client/decode.ts';
import { RunState } from '../src/client/reducer.ts';

const dec = new EventDecoder();
const ev = (o: Record<string, unknown>) => dec.decode({ event: 'message', data: JSON.stringify({ timestamp: 't', ...o }), id: null, hasOwnId: false, retry: null });
const R = 'root';

describe('RunState reducer', () => {
  it('appends text/reasoning deltas to the right message and does not invent completion on transport loss', () => {
    const s = new RunState(R);
    s.markStarting();
    s.apply(ev({ type: 'stream_started', session_id: R, agent_name: 'a' }));
    s.apply(ev({ type: 'agent_choice_reasoning', content: 'th', session_id: R, message_id: 'm1', agent_name: 'a' }));
    s.apply(ev({ type: 'agent_choice', content: 'He', session_id: R, message_id: 'm1', agent_name: 'a' }));
    s.apply(ev({ type: 'agent_choice', content: 'llo', session_id: R, message_id: 'm1', agent_name: 'a' }));
    expect(s.items).toHaveLength(1);
    expect(s.items[0]).toMatchObject({ kind: 'assistant', text: 'Hello', reasoning: 'th' });
    s.markTransportEnded('eof');
    expect(s.status).toBe('disconnected');
    expect(s.items.some((i) => i.kind === 'gap')).toBe(true);
    s.reconcile(false);
    expect(s.status).toBe('disconnected');
  });
  it('partial tool args: raw while incomplete, parsed only when valid', () => {
    const s = new RunState(R);
    s.apply(ev({ type: 'partial_tool_call', tool_call: { id: 'c1', type: 'function', function: { name: 'write_file', arguments: '{"path":"a' } }, agent_name: 'a' }));
    expect(s.items[0]).toMatchObject({ kind: 'tool', argsText: '{"path":"a', argsValid: false });
    s.apply(ev({ type: 'partial_tool_call', tool_call: { id: 'c1', type: 'function', function: { arguments: '.txt"}' } }, agent_name: 'a' }));
    expect(s.items[0]).toMatchObject({ argsValid: true, args: { path: 'a.txt' }, name: 'write_file' });
  });
  it('approvals: keyed by tool call, stale duplicates ignored, decision survives event races', () => {
    const s = new RunState(R);
    const conf = (id: string) => ev({ type: 'tool_call_confirmation', tool_call: { id, type: 'function', function: { name: 'shell', arguments: '{"cmd":"ls"}' } }, tool_definition: { name: 'shell', category: 'shell', parameters: {}, annotations: {}, outputSchema: {} }, agent_name: 'a' });
    s.apply(conf('c1'));
    expect(s.status).toBe('waiting-approval');
    expect(s.approvals.get('c1')?.sessionId).toBe(R);
    const pending = s.noteApprovalDecision('c1', 'reject');
    expect(pending?.toolCallId).toBe('c1');
    expect(s.noteApprovalDecision('c1', 'approve')).toBeNull(); // stale second answer
    s.apply(ev({ type: 'tool_call_response', tool_call_id: 'c1', tool_definition: { name: 'shell' }, response: 'rejected by user', result: { output: 'x', isError: true } }));
    expect(s.items[0]).toMatchObject({ status: 'rejected' });
  });
  it('usage: snapshot replace per session, children never summed into root, $0 with tokens is unknown cost', () => {
    const s = new RunState(R);
    const usage = (sid: string, i: number, o: number, cost: number) => ev({ type: 'token_usage', session_id: sid, usage: { input_tokens: i, output_tokens: o, context_length: i + o, context_limit: 1000, cost } });
    s.apply(usage(R, 100, 10, 0));
    s.apply(usage(R, 250, 30, 0));
    s.apply(ev({ type: 'stream_started', session_id: 'child', agent_name: 'helper' }));
    s.apply(usage('child', 40, 4, 0));
    const u = s.usageSummary();
    expect(u.root).toMatchObject({ input_tokens: 250, output_tokens: 30 });
    expect(u.children).toHaveLength(1);
    expect(u.costKnown).toBe(false);
    s.apply(usage(R, 300, 40, 0.0123));
    expect(s.usageSummary().costKnown).toBe(true);
  });
  it('events without session_id from a foreign agent are uncorrelated, not misassigned', () => {
    const s = new RunState(R);
    s.apply(ev({ type: 'stream_started', session_id: R, agent_name: 'root' }));
    s.apply(ev({ type: 'warning', message: 'from elsewhere', agent_name: 'stranger' }));
    expect(s.items[0]).toMatchObject({ attribution: 'uncorrelated', sessionId: null });
    expect(s.counts.uncorrelated).toBe(1);
  });
  it('elicitation duplicates (stream + event log mirror) are de-duplicated by id', () => {
    const s = new RunState(R);
    const e = { type: 'elicitation_request', message: 'q?', elicitation_id: 'e1', session_id: R };
    s.apply(ev(e));
    s.apply(ev(e));
    expect(s.items.filter((i) => i.kind === 'elicitation')).toHaveLength(1);
    s.apply(ev({ type: 'elicitation_closed', elicitation_id: 'e1', session_id: R }));
    expect(s.elicitations.size).toBe(0);
  });
  it('bounded raw log', () => {
    const s = new RunState(R, { maxLog: 5 });
    for (let i = 0; i < 12; i++) s.apply(ev({ type: 'hook_started', session_id: R }));
    expect(s.log).toHaveLength(5);
    expect(s.droppedLogEvents).toBe(7);
  });
  it('10k events reduce quickly (no O(n^2) per token)', () => {
    const s = new RunState(R);
    const t = performance.now();
    for (let i = 0; i < 10_000; i++) s.apply(ev({ type: 'agent_choice', content: 'x', session_id: R, message_id: `m${i % 50}`, agent_name: 'a' }));
    expect(performance.now() - t).toBeLessThan(2000);
  });
  it('per-model attribution sums per-response deltas once and ignores snapshot-only refreshes', () => {
    const s = new RunState(R);
    const u = (snap: boolean, model: string, i: number, o: number, cost: number) => ev({ type: 'token_usage', session_id: R, agent_name: 'a', usage: { input_tokens: 999, output_tokens: 999, context_length: 0, context_limit: 0, cost: 0, ...(snap ? { snapshot_only: true } : {}), last_message: { input_tokens: i, output_tokens: o, cached_input_tokens: 0, cached_write_tokens: 0, Cost: cost, Model: model } } });
    s.apply(u(false, 'm1', 10, 2, 0.01));
    s.apply(u(true, 'm1', 10, 2, 0.01)); // refresh of the same totals: not a new response
    s.apply(u(false, 'm2', 5, 1, 0));
    s.apply(u(false, 'm1', 3, 3, 0.02));
    expect(s.perModel.get('m1')).toMatchObject({ input: 13, output: 5, responses: 2 });
    expect(s.perModel.get('m1')!.cost).toBeCloseTo(0.03);
    expect(s.perModel.get('m2')).toMatchObject({ input: 5, output: 1, responses: 1 });
  });
  it('budget_usage replaces the budget readings; budget_exceeded becomes an error notice', () => {
    const s = new RunState(R);
    s.apply(ev({ type: 'budget_usage', session_id: R, budgets: [{ name: 'run', cost: 0.01, max_cost: 1, tokens: 10, elapsed_seconds: 1 }] } as never));
    s.apply(ev({ type: 'budget_usage', session_id: R, budgets: [{ name: 'run', cost: 0.5, max_cost: 1, tokens: 900, max_tokens: 1000, elapsed_seconds: 3 }] } as never));
    expect(s.budgets).toEqual([{ name: 'run', cost: 0.5, max_cost: 1, tokens: 900, max_tokens: 1000, elapsed_seconds: 3 }]);
    s.apply(ev({ type: 'budget_exceeded', session_id: R, budget: 'run', limit: 'max_tokens', used: 1001, message: '' } as never));
    expect(s.items.at(-1)).toMatchObject({ kind: 'notice', level: 'error' });
  });
});

describe('raw event log cap', () => {
  it('parallel transfers: each sub-session hangs under the session that transferred to it (milestone 26 finding G1)', () => {
    // The canvas lead sent two transfer_task calls in one batch; the frontend's session showed up
    // inside the backend's, because a new session took the top of the stack as its parent.
    const s = new RunState(R);
    const transfer = (id: string, agent: string, sid: string) => ev({ type: 'tool_call', tool_call: { id, type: 'function', function: { name: 'transfer_task', arguments: JSON.stringify({ agent, task: 't' }) } }, session_id: sid, agent_name: 'lead' });
    s.apply(ev({ type: 'stream_started', session_id: R, agent_name: 'root' }));
    s.apply(ev({ type: 'tool_call', tool_call: { id: 't0', type: 'function', function: { name: 'transfer_task', arguments: '{"agent":"lead","task":"x"}' } }, session_id: R, agent_name: 'root' }));
    s.apply(ev({ type: 'stream_started', session_id: 'L', agent_name: 'lead' }));
    s.apply(transfer('t1', 'back', 'L'));
    s.apply(transfer('t2', 'front', 'L'));
    s.apply(ev({ type: 'stream_started', session_id: 'B', agent_name: 'back' }));
    s.apply(ev({ type: 'stream_started', session_id: 'F', agent_name: 'front' }));
    const parent = (child: string) => s.items.find((i) => i.kind === 'delegation' && i.childSessionId === child)?.sessionId;
    expect([parent('L'), parent('B'), parent('F')]).toEqual([R, 'L', 'L']);
  });
  it('keeps at most maxLog (2000) raw events however long the stream is', () => {
    const s = new RunState(R);
    s.apply(ev({ type: 'stream_started', session_id: R, agent_name: 'a' }));
    for (let i = 0; i < 5000; i++) s.apply(ev({ type: 'agent_choice', content: `w${i} `, session_id: R, message_id: 'm1', agent_name: 'a' }));
    expect(s.maxLog).toBe(2000);
    expect(s.log.length).toBe(2000);
    expect(s.droppedLogEvents).toBe(3001);
    expect((s.items[0] as { text: string }).text.endsWith('w4999 ')).toBe(true);
  });
});
