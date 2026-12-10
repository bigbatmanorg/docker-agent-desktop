// @vitest-environment jsdom
// Roadmap 0.5 milestone 8: per-agent and per-model usage sums, and the tabs of the activity panel.
import { readFileSync } from 'node:fs';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
vi.mock('@neutralinojs/lib', () => {
  const fail = new Proxy({}, { get: () => async () => { throw new Error('no native host in tests'); } });
  return { filesystem: fail, os: fail, app: fail, events: fail, init: () => {}, window: fail, computer: fail, clipboard: fail };
});
import { RunState } from '../src/client/reducer.ts';
import { EventDecoder } from '../src/client/decode.ts';
import { contextFill, usageByAgent, usageRows, usageTotal } from '../src/client/usage.ts';
import type { ConversationEntry } from '../src/stores/conversations.ts';
import { useRuntime } from '../src/stores/runtime.ts';
import { ActivityPanel, AgentsTab, EventsTab, QueueTab, UsageTab } from '../src/ui/chat/ActivityPanel.tsx';

const msg = (agent: string, role: string, model?: string, usage?: object, cost?: number) => ({ agent_name: agent, message: { role, content: 'x', ...(model ? { model } : {}), ...(usage ? { usage } : {}), ...(cost !== undefined ? { cost } : {}) } });
const u = (i: number, o: number, extra: object = {}) => ({ input_tokens: i, output_tokens: o, cached_input_tokens: 0, cached_write_tokens: 0, ...extra });

// A team: the lead's primary failed, so the fallback model answered twice; the helper used its own
// model once; one stored response without usage; user and tool messages.
const team = [
  msg('', 'user'),
  msg('lead', 'assistant', 'endpoint/fallback', u(100, 5, { cached_input_tokens: 40 }), 0.001),
  msg('', 'user'),
  msg('helper', 'assistant', 'endpoint/small', u(50, 7, { reasoning_tokens: 3 })),
  msg('lead', 'tool'),
  msg('lead', 'assistant', 'endpoint/fallback', u(120, 2), 0.002),
  msg('helper', 'assistant', 'endpoint/small'),
];

describe('usage sums', () => {
  test('per agent and model: responses, tokens, cost only where reported', () => {
    const rows = usageRows(team as never);
    expect(rows).toEqual([
      { agent: 'lead', model: 'endpoint/fallback', responses: 2, withoutUsage: 0, input: 220, output: 7, cachedInput: 40, reasoning: 0, cost: 0.003 },
      { agent: 'helper', model: 'endpoint/small', responses: 2, withoutUsage: 1, input: 50, output: 7, cachedInput: 0, reasoning: 3, cost: null },
    ]);
    const total = usageTotal(rows);
    expect(total).toMatchObject({ responses: 4, withoutUsage: 1, input: 270, output: 14, cost: 0.003 });
    expect(usageByAgent(rows).map((g) => [g.agent, g.total.responses])).toEqual([['lead', 2], ['helper', 2]]);
  });
  test('one agent on two models (a fallback after the primary answered earlier) gives two rows', () => {
    const rows = usageRows([msg('a', 'assistant', 'p/primary', u(1, 1)), msg('a', 'assistant', 'p/fallback', u(2, 2))] as never);
    expect(rows.map((r) => r.model)).toEqual(['p/primary', 'p/fallback']);
    expect(usageByAgent(rows)).toHaveLength(1);
  });
  test('no messages, missing names, no cost anywhere', () => {
    expect(usageRows(undefined)).toEqual([]);
    expect(usageTotal([]).cost).toBeNull();
    expect(usageRows([msg('', 'assistant')] as never)[0]).toMatchObject({ agent: '(unknown agent)', model: '(unknown model)', withoutUsage: 1 });
  });
  test('context fill: a limit of 0 is unknown', () => {
    expect(contextFill({ context_length: 500, context_limit: 1000 })).toEqual({ used: 500, limit: 1000, percent: 50 });
    expect(contextFill({ context_length: 500, context_limit: 0 })).toEqual({ used: 500, limit: null, percent: null });
    expect(contextFill(null)).toBeNull();
  });
});

const dec = new EventDecoder();
const ev = (o: Record<string, unknown>) => dec.decode({ event: 'message', data: JSON.stringify({ timestamp: 't', ...o }), id: null, hasOwnId: false, retry: null });

function liveState(): RunState {
  const s = new RunState('root1');
  s.apply(ev({ type: 'stream_started', session_id: 'root1', agent_name: 'lead' }));
  s.apply(ev({ type: 'token_usage', session_id: 'root1', agent_name: 'lead', usage: { input_tokens: 100, output_tokens: 5, context_length: 105, context_limit: 1000, cost: 0 } }));
  s.apply(ev({ type: 'stream_started', session_id: 'sub1', agent_name: 'helper' }));
  s.apply(ev({ type: 'token_usage', session_id: 'sub1', agent_name: 'helper', usage: { input_tokens: 50, output_tokens: 7, context_length: 57, context_limit: 0, cost: 0, last_message: { input_tokens: 50, output_tokens: 7, Model: 'endpoint/small', api_key: 'sk-secret-should-not-show' } } }));
  return s;
}
const entry = (p: Partial<ConversationEntry> = {}): ConversationEntry => ({
  sessionId: 'root1', folder: '/f', history: [], historyLoaded: true, historyError: null, session: null, turn: null,
  pastStates: [], version: 0, lastError: null, pending: [], resetModel: null, ...p,
});
const activeTurn = (state: RunState) => ({ active: true, state, dispose() {} }) as unknown as ConversationEntry['turn'];

beforeEach(() => {
  const api = { getSession: vi.fn(async () => ({ id: 'root1', messages: team, input_tokens: 120, output_tokens: 2 })) };
  useRuntime.setState({ folder: '/f', projects: { '/f': { state: 'running', api: api as never, agents: [], projectDir: '/p', stopped: null } } });
});
afterEach(cleanup);

describe('activity panel', () => {
  test('Usage: totals, per agent and model, unknown cost, context fill per session', async () => {
    render(<UsageTab entry={entry({ pastStates: [liveState()] })} />);
    await screen.findByLabelText('Usage of lead');
    expect(screen.getByLabelText('Usage of this chat').textContent).toContain('$0.0030');
    expect(screen.getByLabelText('helper on endpoint/small').textContent).toContain('unknown');
    expect(screen.getByLabelText('lead on endpoint/fallback').textContent).toMatch(/2 ×.*220 in · 7 out · 40 cached/);
    expect(screen.getByText(/1 responses reported no usage/)).toBeTruthy();
    expect(screen.getByLabelText('Context of lead').textContent).toContain('105 / 1000 (11%)');
    expect(screen.getByLabelText('Context of helper').textContent).toContain('limit unknown');
  });
  test('Usage: nothing stored yet, no live state', async () => {
    useRuntime.getState().setProject('/f', { api: { getSession: async () => ({ id: 'root1', messages: [] }) } as never });
    render(<UsageTab entry={entry()} />);
    await waitFor(() => expect(screen.getByText('No response stored yet.')).toBeTruthy());
    expect(screen.getByText('Unknown until a turn runs in this window.')).toBeTruthy();
  });
  test('Agents: delegation tree, who works now, who waits; agents that answered', async () => {
    const st = liveState();
    render(<AgentsTab entry={entry({ turn: activeTurn(st) })} />);
    expect(screen.getByText(/Working now:/).textContent).toContain('helper');
    expect(screen.getByLabelText('agent lead')).toBeTruthy();
    expect(screen.getByLabelText('agent helper').textContent).toContain('↳');
    expect(screen.getAllByText('working').length).toBeGreaterThan(0);
    // The panel reads the stored chat only after a turn; here it shows the agents of the entry's session.
    expect(screen.getByText('Agents that answered in this chat')).toBeTruthy();
  });
  test('Agents (1.2 M3): the model each agent reported and the fallbacks, from real events', async () => {
    const st = new RunState('root1');
    // Recorded from the pinned engine (test/integration/usage.test.ts with DUMP_EVENTS).
    const recorded = JSON.parse(readFileSync('test/fixtures/agent-models-events-v1.168.1.json', 'utf8')) as Record<string, unknown>[];
    for (const e of recorded) st.apply(ev(e));
    expect(Object.fromEntries(st.agentModels)).toEqual({ root: 'endpoint/mock-model', helper: 'endpoint/mock-model-2' });
    expect(st.fallbacks).toEqual([{ agent: 'root', failed: 'endpoint/rate-limited', fallback: 'endpoint/mock-model', reason: 'error receiving from stream: HTTP 429: rate limited (mock)', attempt: 1, maxAttempts: 3 }]);
    const api = { getSession: vi.fn(async () => ({ id: 'root1', messages: [msg('root', 'assistant', 'endpoint/mock-model', u(1, 1)), msg('other', 'assistant', 'x/y', u(1, 1))] })) };
    useRuntime.setState({ projects: { '/f': { state: 'running', api: api as never, agents: [], projectDir: '/p', stopped: null } } });
    render(<AgentsTab entry={entry({ pastStates: [st] })} />);
    await waitFor(() => expect(screen.getByLabelText('answered root').textContent).toContain('endpoint/mock-model'));
    expect(screen.getByLabelText('answered other').textContent).toContain('model not reported');
    const fb = screen.getByRole('region', { name: 'Model fallbacks' }).textContent!;
    expect(fb).toMatch(/root: endpoint\/rate-limited → endpoint\/mock-model \(attempt 1 of 3\)/);
    expect(fb).toContain('HTTP 429');
  });
  test('team_info alone gives each member provider/model; a later agent_info wins', () => {
    const st = new RunState('r');
    st.apply(ev({ type: 'agent_info', agent_name: 'a', model: 'p/after' }));
    st.apply(ev({ type: 'team_info', available_agents: [{ name: 'a', provider: 'p', model: 'before' }, { name: 'b', provider: 'p', model: 'm' }, { name: 'c', provider: '', model: '' }] }));
    expect(Object.fromEntries(st.agentModels)).toEqual({ a: 'p/after', b: 'p/m' });
  });
  test('Queue: steered and queued messages', () => {
    render(<QueueTab entry={entry({ pending: [{ id: '1', kind: 'steer', text: 'look at b.go', parts: null }, { id: '2', kind: 'queue', text: 'then run tests', parts: null }] } as never)} />);
    expect(screen.getByLabelText('steering message').textContent).toContain('look at b.go');
    expect(screen.getByLabelText('queued message').textContent).toContain('then run tests');
  });
  test('Events: the latest turn, filter, redacted detail', () => {
    render(<EventsTab entry={entry({ pastStates: [liveState()] })} />);
    expect(screen.getAllByRole('option')).toHaveLength(4);
    fireEvent.change(screen.getByLabelText('Filter events'), { target: { value: 'token' } });
    expect(screen.getAllByRole('option')).toHaveLength(2);
    fireEvent.click(screen.getAllByRole('option')[1]!);
    const detail = screen.getByLabelText('Event').textContent!;
    expect(detail).toContain('endpoint/small');
    expect(detail).not.toContain('sk-secret-should-not-show');
  });
  test('header label: a live report with $0 for tokens is an unknown cost, not $0', async () => {
    const { TokenUsageLabel } = await import('../src/ui/chat/ChatHeaderExtras.tsx');
    const { TooltipProvider } = await import('../src/ui/kit/menu.tsx');
    render(<TooltipProvider><TokenUsageLabel entry={entry({ pastStates: [liveState()] })} /></TooltipProvider>);
    expect(screen.getByLabelText('Token usage').textContent).toBe('In 100 · Out 5');
    cleanup();
    const priced = new RunState('root1');
    priced.apply(ev({ type: 'token_usage', session_id: 'root1', usage: { input_tokens: 10, output_tokens: 2, context_length: 12, context_limit: 0, cost: 0.5 } }));
    render(<TooltipProvider><TokenUsageLabel entry={entry({ pastStates: [priced] })} /></TooltipProvider>);
    expect(screen.getByLabelText('Token usage').textContent).toBe('In 10 · Out 2 · $0.5000');
  });
  test('the panel switches tabs and closes', () => {
    const onClose = vi.fn();
    render(<ActivityPanel entry={entry({ pastStates: [liveState()] })} onClose={onClose} />);
    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Events' }));
    expect(screen.getAllByRole('option').length).toBe(4);
    fireEvent.click(screen.getByLabelText('Close activity panel'));
    expect(onClose).toHaveBeenCalled();
  });
});
