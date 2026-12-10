import { expect, test } from 'vitest';
import { diffHunks, lineDiff } from '../src/client/line-diff.ts';

const show = (ops: { op: string; line: string }[]) => ops.map((o) => o.op + o.line).join('|');

test('a changed line in the middle', () => {
  expect(show(lineDiff('a\nb\nc', 'a\nB\nc'))).toBe(' a|-b|+B| c');
});
test('insertions and deletions', () => {
  expect(show(lineDiff('a\nb\nc\nd', 'a\nc\nd\ne'))).toBe(' a|-b| c| d|+e');
  expect(show(lineDiff('', 'x\ny'))).toBe('+x|+y');
  expect(show(lineDiff('x', ''))).toBe('-x');
});
test('CRLF and LF are the same lines', () => {
  expect(show(lineDiff('a\r\nb', 'a\nb'))).toBe(' a| b');
});
test('hunks keep context and mark gaps', () => {
  const old = Array.from({ length: 20 }, (_, i) => `l${i}`).join('\n');
  const neu = old.replace('l10', 'L10');
  const h = diffHunks(lineDiff(old, neu), 1);
  expect(h.map((o) => (o ? o.op + o.line : '…')).join('|')).toBe(' l9|-l10|+L10| l11');
  const two = diffHunks(lineDiff(old, neu.replace('l1\n', 'L1\n')), 1);
  expect(two.filter((x) => x === null)).toHaveLength(1);
});
