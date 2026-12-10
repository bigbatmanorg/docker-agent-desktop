// Ported from packages/agent-client/src/events/decode.ts (old project, MIT).
// Decodes SSE messages into runtime events. Known types are typed with the
// official SDK union; anything else is kept as an UnknownEvent with bounded,
// redacted raw JSON — a stream never fails because of an unrecognised type.

import type { AgentStreamingEvent } from '../sdk/index.ts';
import { redactValue } from './errors/redact.ts';
import { CONTROL_EVENT_TYPES, KNOWN_EVENT_TYPES, type KnownEventType } from './known-types.generated.ts';
import type { SseMessage } from './sse.ts';

const KNOWN = new Set<string>(KNOWN_EVENT_TYPES);
const CONTROL = new Set<string>(CONTROL_EVENT_TYPES);

export interface EventEnvelope {
  /** Monotonic local arrival sequence (per decoder). Not an upstream id. */
  localSeq: number;
  /** Local arrival time (ms since epoch) — labelled local in the UI. */
  receivedAt: number;
  /** SSE id (server sequence) when the message carried one. */
  sseId: string | null;
}

export type DecodedEvent =
  | (EventEnvelope & { kind: 'known'; type: KnownEventType; event: AgentStreamingEvent; raw: Record<string, unknown> })
  | (EventEnvelope & { kind: 'control'; type: 'gap' | 'session_exited'; raw: Record<string, unknown> })
  | (EventEnvelope & { kind: 'unknown'; type: string; raw: Record<string, unknown>; note: string })
  | (EventEnvelope & { kind: 'malformed'; type: '(malformed)'; data: string; error: string });

export const MAX_RAW_EVENT_BYTES = 256 * 1024;

export class EventDecoder {
  private seq = 0;

  decode(msg: SseMessage, now: number = Date.now()): DecodedEvent {
    const env: EventEnvelope = { localSeq: ++this.seq, receivedAt: now, sseId: msg.hasOwnId ? msg.id : null };
    let parsed: unknown;
    try {
      parsed = JSON.parse(msg.data);
    } catch (e) {
      return { ...env, kind: 'malformed', type: '(malformed)', data: msg.data.slice(0, 4096), error: (e as Error).message };
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ...env, kind: 'malformed', type: '(malformed)', data: msg.data.slice(0, 4096), error: 'event is not a JSON object' };
    }
    const raw = parsed as Record<string, unknown>;
    const type = typeof raw.type === 'string' ? raw.type : '';
    if (KNOWN.has(type)) {
      return { ...env, kind: 'known', type: type as KnownEventType, event: raw as unknown as AgentStreamingEvent, raw };
    }
    if (CONTROL.has(type)) {
      return { ...env, kind: 'control', type: type as 'gap' | 'session_exited', raw };
    }
    const bounded = msg.data.length > MAX_RAW_EVENT_BYTES ? { type, truncated: true, preview: msg.data.slice(0, MAX_RAW_EVENT_BYTES) } : raw;
    return { ...env, kind: 'unknown', type: type || '(no type)', raw: redactValue(bounded) as Record<string, unknown>, note: 'Event type not in the pinned SDK; shown raw.' };
  }
}

/** Narrow helper for reducers. */
export function isEvent<T extends KnownEventType>(e: DecodedEvent, type: T): e is Extract<DecodedEvent, { kind: 'known' }> & { event: Extract<AgentStreamingEvent, { type: T }> } {
  return e.kind === 'known' && e.type === type;
}
