// Ported from packages/agent-client/test/sse.test.ts (old project, MIT).
import { describe, expect, it } from 'vitest';
import { SseParser, type SseItem } from '../src/client/sse.ts';

const enc = new TextEncoder();
function feedAll(chunks: (string | Uint8Array)[]): { items: SseItem[]; truncated: boolean } {
  const p = new SseParser();
  const items: SseItem[] = [];
  for (const c of chunks) items.push(...p.push(typeof c === 'string' ? enc.encode(c) : c));
  const e = p.end();
  return { items: [...items, ...e.items], truncated: e.truncated };
}
const msgs = (items: SseItem[]) => items.flatMap((i) => (i.kind === 'message' ? [i.message] : []));

describe('SseParser', () => {
  const stream = '﻿id: 1\r\ndata: {"type":"a"}\r\n\r\n: ping\n\nevent: custom\ndata: line1\ndata: line2\rid: 2\r\r' + 'data: naïve 🚀\n\n';
  const expected = [
    { event: 'message', data: '{"type":"a"}', id: '1', hasOwnId: true, retry: null },
    { event: 'custom', data: 'line1\nline2', id: '2', hasOwnId: true, retry: null },
    { event: 'message', data: 'naïve 🚀', id: '2', hasOwnId: false, retry: null },
  ];
  it('parses LF/CR/CRLF, BOM, comments, multi-line data and ids', () => {
    const r = feedAll([stream]);
    expect(msgs(r.items)).toEqual(expected);
    expect(r.items.filter((i) => i.kind === 'comment')).toEqual([{ kind: 'comment', comment: 'ping' }]);
    expect(r.truncated).toBe(false);
  });
  it('is invariant to every byte split point (including inside UTF-8 and CRLF)', () => {
    const bytes = enc.encode(stream);
    for (let i = 0; i <= bytes.length; i++) {
      expect(msgs(feedAll([bytes.subarray(0, i), bytes.subarray(i)]).items)).toEqual(expected);
    }
    // one byte at a time
    expect(msgs(feedAll([...bytes].map((b) => new Uint8Array([b]))).items)).toEqual(expected);
  });
  it('does not dispatch a truncated final event and reports it', () => {
    const r = feedAll(['data: complete\n\n', 'data: partial']);
    expect(msgs(r.items).map((m) => m.data)).toEqual(['complete']);
    expect(r.truncated).toBe(true);
  });
  it('ignores events without data and unknown fields; parses retry', () => {
    const r = feedAll(['event: x\n\nfoo: bar\nretry: 15\ndata: y\n\nretry: nope\ndata: z\n\n']);
    expect(msgs(r.items).map((m) => [m.data, m.retry])).toEqual([['y', 15], ['z', null]]);
  });
  it('field without colon and value without space', () => {
    const r = feedAll(['data\ndata:x\n\n']);
    expect(msgs(r.items)[0]!.data).toBe('\nx');
  });
  it('drops oversize events but keeps parsing', () => {
    const p = new SseParser({ maxEventBytes: 10 });
    const items = [...p.push('data: 0123456789ABC\n\ndata: ok\n\n'), ...p.end().items];
    expect(msgs(items).map((m) => m.data)).toEqual(['ok']);
    expect(p.oversizeEvents).toBe(1);
  });
  it('handles a large payload fast', () => {
    const big = `data: ${'x'.repeat(2_000_000)}\n\n`;
    const t = performance.now();
    expect(msgs(feedAll([big]).items)[0]!.data.length).toBe(2_000_000);
    expect(performance.now() - t).toBeLessThan(2000);
  });
});
