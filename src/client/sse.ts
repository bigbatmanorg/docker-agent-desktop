// Ported from packages/agent-client/src/events/sse.ts (old project, MIT).
// Incremental Server-Sent Events parser (WHATWG HTML §9.2.6 semantics) that
// operates on raw bytes. Handles LF / CRLF / CR line endings split across
// chunks, a leading BOM, comments, multi-line data, event/id/retry fields,
// blank-line dispatch, and reports a truncated final event at EOF instead of
// dispatching it. It never parses JSON: that belongs to the event layer.

export interface SseMessage {
  /** SSE `event:` field ("message" when absent). Not the upstream event `type`. */
  event: string;
  data: string;
  /** Last event ID in effect for this message (SSE `id:`), or null if never set. */
  id: string | null;
  /** True when this message itself carried an `id:` line. */
  hasOwnId: boolean;
  retry: number | null;
}

export interface SseComment {
  comment: string;
}

export type SseItem = { kind: 'message'; message: SseMessage } | { kind: 'comment'; comment: string };

export interface SseParserOptions {
  /** Maximum bytes of one event's data; excess data is dropped and `truncatedData` is flagged. */
  maxEventBytes?: number;
}

export class SseParser {
  private readonly decoder = new TextDecoder('utf-8', { fatal: false });
  private line = '';
  private sawCR = false;
  private bomChecked = false;
  private dataBuf: string[] = [];
  private dataLen = 0;
  private eventType = '';
  private lastId: string | null = null;
  private ownId = false;
  private retry: number | null = null;
  private hasFields = false;
  /** Count of events whose data exceeded maxEventBytes (data truncated). */
  oversizeEvents = 0;
  private readonly maxEventBytes: number;

  constructor(opts: SseParserOptions = {}) {
    this.maxEventBytes = opts.maxEventBytes ?? 16 * 1024 * 1024;
  }

  /** Current last-event-id (for reconnect via Last-Event-ID / ?since=). */
  get lastEventId(): string | null {
    return this.lastId;
  }

  push(chunk: Uint8Array | string): SseItem[] {
    let text = typeof chunk === 'string' ? chunk : this.decoder.decode(chunk, { stream: true });
    return this.consume(text);
  }

  /** Flush at EOF. Returns items plus whether a partially received event was discarded. */
  end(): { items: SseItem[]; truncated: boolean } {
    const items = this.consume(this.decoder.decode());
    // A final line without terminator is still a line per spec; process it.
    if (this.line.length > 0) {
      this.processLine(this.line, items);
      this.line = '';
    }
    const truncated = this.hasFields;
    this.resetEvent();
    return { items, truncated };
  }

  private consume(text: string): SseItem[] {
    const out: SseItem[] = [];
    if (!this.bomChecked && text.length > 0) {
      this.bomChecked = true;
      if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
    }
    let start = 0;
    for (let i = 0; i < text.length; i++) {
      const c = text.charCodeAt(i);
      if (c === 0x0a) {
        if (this.sawCR) {
          // LF completing a CRLF that straddled the previous position.
          this.sawCR = false;
          start = i + 1;
          continue;
        }
        this.line += text.slice(start, i);
        this.processLine(this.line, out);
        this.line = '';
        start = i + 1;
      } else if (c === 0x0d) {
        this.line += text.slice(start, i);
        this.processLine(this.line, out);
        this.line = '';
        this.sawCR = true;
        start = i + 1;
      } else if (this.sawCR) {
        this.sawCR = false;
      }
    }
    if (start < text.length) {
      this.line += text.slice(start);
      this.sawCR = false;
    }
    return out;
  }

  private processLine(line: string, out: SseItem[]): void {
    if (line === '') {
      this.dispatch(out);
      return;
    }
    if (line.charCodeAt(0) === 0x3a) {
      out.push({ kind: 'comment', comment: line.slice(1).replace(/^ /, '') });
      return;
    }
    const colon = line.indexOf(':');
    const field = colon < 0 ? line : line.slice(0, colon);
    let value = colon < 0 ? '' : line.slice(colon + 1);
    if (value.charCodeAt(0) === 0x20) value = value.slice(1);
    switch (field) {
      case 'event':
        this.eventType = value;
        this.hasFields = true;
        break;
      case 'data':
        this.hasFields = true;
        if (this.dataLen + value.length > this.maxEventBytes) {
          this.oversizeEvents++;
          this.dataLen = this.maxEventBytes + 1;
        } else {
          this.dataBuf.push(value);
          this.dataLen += value.length + 1;
        }
        break;
      case 'id':
        if (!value.includes('\0')) {
          this.lastId = value;
          this.ownId = true;
        }
        this.hasFields = true;
        break;
      case 'retry':
        if (/^\d+$/.test(value)) this.retry = Number(value);
        this.hasFields = true;
        break;
      default:
        // Unknown field: ignored per spec.
        break;
    }
  }

  private dispatch(out: SseItem[]): void {
    if (this.dataBuf.length > 0 && this.dataLen <= this.maxEventBytes) {
      out.push({
        kind: 'message',
        message: {
          event: this.eventType || 'message',
          data: this.dataBuf.join('\n'),
          id: this.lastId,
          hasOwnId: this.ownId,
          retry: this.retry,
        },
      });
    }
    this.resetEvent();
  }

  private resetEvent(): void {
    this.dataBuf = [];
    this.dataLen = 0;
    this.eventType = '';
    this.ownId = false;
    this.retry = null;
    this.hasFields = false;
  }
}
