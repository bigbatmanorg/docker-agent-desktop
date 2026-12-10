// Token usage of a chat when no live usage report arrived in this window (after reopening).
// docker-agent's session object has the session totals input_tokens and output_tokens, but no
// cost field (pkg/api/types.go SessionResponse); the stored messages carry a cost each.
import type { SessionResponse } from '../sdk/index.ts';

export interface StoredUsage { input_tokens: number; output_tokens: number; cost: number | null }

/** Totals from GET /api/sessions/:id; null when the chat has no usage yet. */
export function storedUsage(s: SessionResponse | null): StoredUsage | null {
  if (!s || (!s.input_tokens && !s.output_tokens)) return null;
  let cost: number | null = null;
  for (const m of s.messages ?? []) {
    if (typeof m.message?.cost === 'number') cost = (cost ?? 0) + m.message.cost;
  }
  return { input_tokens: s.input_tokens, output_tokens: s.output_tokens, cost };
}

/** Sums of the stored responses of one agent on one model (roadmap 0.5 milestone 8). */
export interface UsageRow {
  agent: string;
  model: string;
  responses: number;
  /** Responses that carried no usage: their tokens are not in the sums. */
  withoutUsage: number;
  input: number;
  output: number;
  cachedInput: number;
  reasoning: number;
  /** null: no response of this row reported a cost ("unknown", never 0). */
  cost: number | null;
}

type StoredMessage = { agent_name?: string; message?: { role?: string; model?: string; cost?: number; usage?: { input_tokens?: number; output_tokens?: number; cached_input_tokens?: number; reasoning_tokens?: number } } };

/**
 * Per agent and model, from the stored messages of GET /api/sessions/:id. docker-agent stores each
 * model response as an assistant message with its agent, the model that answered (a fallback
 * model when the primary failed) and that response's usage; a sub-agent's responses are in the
 * same list. The session's own input/output fields are the latest snapshot, not a sum.
 */
export function usageRows(messages: readonly StoredMessage[] | null | undefined): UsageRow[] {
  const rows = new Map<string, UsageRow>();
  for (const m of messages ?? []) {
    const msg = m.message;
    if (msg?.role !== 'assistant') continue;
    const agent = m.agent_name || '(unknown agent)';
    const model = msg.model || '(unknown model)';
    const key = `${agent}\u0000${model}`;
    const r = rows.get(key) ?? { agent, model, responses: 0, withoutUsage: 0, input: 0, output: 0, cachedInput: 0, reasoning: 0, cost: null };
    r.responses++;
    const u = msg.usage;
    if (u) {
      r.input += u.input_tokens ?? 0;
      r.output += u.output_tokens ?? 0;
      r.cachedInput += u.cached_input_tokens ?? 0;
      r.reasoning += u.reasoning_tokens ?? 0;
    } else r.withoutUsage++;
    if (typeof msg.cost === 'number') r.cost = (r.cost ?? 0) + msg.cost;
    rows.set(key, r);
  }
  return [...rows.values()];
}

/** Sum of rows (all agents, or one agent's models). */
export function usageTotal(rows: readonly UsageRow[]): Omit<UsageRow, 'agent' | 'model'> {
  const t = { responses: 0, withoutUsage: 0, input: 0, output: 0, cachedInput: 0, reasoning: 0, cost: null as number | null };
  for (const r of rows) {
    t.responses += r.responses;
    t.withoutUsage += r.withoutUsage;
    t.input += r.input;
    t.output += r.output;
    t.cachedInput += r.cachedInput;
    t.reasoning += r.reasoning;
    if (r.cost !== null) t.cost = (t.cost ?? 0) + r.cost;
  }
  return t;
}

/** Rows grouped by agent, in the order the agents first answered. */
export function usageByAgent(rows: readonly UsageRow[]): { agent: string; rows: UsageRow[]; total: Omit<UsageRow, 'agent' | 'model'> }[] {
  const order: string[] = [];
  for (const r of rows) if (!order.includes(r.agent)) order.push(r.agent);
  return order.map((agent) => {
    const own = rows.filter((r) => r.agent === agent);
    return { agent, rows: own, total: usageTotal(own) };
  });
}

/** How full a session's context is, from its latest token_usage; null limit = unknown. */
export function contextFill(u: { context_length?: number; context_limit?: number } | null | undefined): { used: number; limit: number | null; percent: number | null } | null {
  if (!u || typeof u.context_length !== 'number') return null;
  const limit = u.context_limit && u.context_limit > 0 ? u.context_limit : null;
  return { used: u.context_length, limit, percent: limit ? Math.min(100, Math.round((100 * u.context_length) / limit)) : null };
}
