// Ported from packages/agent-client/src/events/history.ts (old project, MIT).
// Converts persisted native history (GET /api/sessions/:id → SessionMessage[])
// into timeline items, so reopened sessions render with the same components
// as live streams. History is authoritative; nothing is inferred beyond what
// the stored messages say (no timestamps are fabricated: missing created_at
// stays 0 and is shown as "unknown").

import type { SessionMessage, ToolCall } from '../sdk/index.ts';
import type { TimelineItem } from './reducer.ts';

export function historyToItems(sessionId: string, messages: SessionMessage[] | null | undefined): TimelineItem[] {
  const items: TimelineItem[] = [];
  const toolIdx = new Map<string, number>();
  let n = 0;
  const id = () => `h${++n}`;
  // Fork/branch ordinals count every stored user message, implicit ones included
  // (pkg/server/session_manager.go userMessageOrdinalToItemIndex over GetAllMessages order).
  let userOrdinal = 0;
  for (const sm of messages ?? []) {
    const m = sm.message;
    if (!m) continue;
    const at = m.created_at ? Date.parse(m.created_at) || 0 : 0;
    const base = { sessionId, attribution: 'explicit' as const, agent: sm.agent_name || null, receivedAt: at };
    if (m.role === 'user') {
      const ordinal = userOrdinal++;
      if (sm.implicit) continue; // runtime-injected context, not typed by the user
      items.push({ ...base, id: id(), kind: 'user', text: m.content, parts: m.multi_content ?? null, messageId: m.message_id ?? null, position: null, userOrdinal: ordinal });
    } else if (m.role === 'assistant') {
      if (m.content || m.reasoning_content || m.multi_content?.length) {
        items.push({ ...base, id: id(), kind: 'assistant', messageId: m.message_id ?? null, text: m.content ?? '', reasoning: m.reasoning_content ?? '', done: true, parts: m.multi_content?.length ? m.multi_content : null });
      }
      for (const tc of (m.tool_calls ?? []) as ToolCall[]) {
        const key = tc.id ?? id();
        let args: unknown;
        let valid = false;
        try {
          args = JSON.parse(tc.function?.arguments ?? '');
          valid = true;
        } catch {
          args = undefined;
        }
        const def = m.tool_definitions?.find((d) => d.name === tc.function?.name) ?? null;
        toolIdx.set(key, items.length);
        items.push({
          ...base,
          id: id(),
          kind: 'tool',
          toolCallId: key,
          name: tc.function?.name ?? '(unknown tool)',
          category: def?.category ?? null,
          definition: def,
          argsText: tc.function?.arguments ?? '',
          args,
          argsValid: valid,
          output: '',
          outputTruncated: false,
          response: null,
          result: undefined,
          isError: false,
          status: 'running',
          confirmationMetadata: null,
          blockedMessage: null,
        });
      }
    } else if (m.role === 'tool') {
      const idx = m.tool_call_id ? toolIdx.get(m.tool_call_id) : undefined;
      const it = idx !== undefined ? items[idx] : undefined;
      if (idx !== undefined && it && it.kind === 'tool') {
        items[idx] = { ...it, response: m.content, isError: !!m.is_error, status: m.is_error ? 'error' : 'done', result: m.tool_result_meta };
      } else {
        items.push({ ...base, id: id(), kind: 'notice', level: m.is_error ? 'error' : 'info', eventType: 'tool_result', text: m.content, raw: { tool_call_id: m.tool_call_id } });
      }
    } else if (m.role === 'system') {
      // System prompts are configuration, not conversation; omitted from the timeline.
    }
  }
  // Tool calls without a stored result were interrupted (e.g. cancelled turn).
  for (let i = 0; i < items.length; i++) {
    const it = items[i]!;
    if (it.kind === 'tool' && it.status === 'running') items[i] = { ...it, status: 'error', response: '(no result stored — the call did not complete)' };
  }
  return items;
}
