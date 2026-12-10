import { expect, test } from 'vitest';
import { lastLines, stripAnsi } from '../src/runtime/diagnostics.ts';

test('stripAnsi removes colour codes from docker-agent messages', () => {
  expect(stripAnsi('\x1b[91m[5:5] bad\x1b[0m \x1b[1;97m   2 | \x1b[;;22;0m')).toBe('[5:5] bad    2 | ');
});

test('lastLines keeps the last n lines', () => {
  const text = Array.from({ length: 30 }, (_, i) => `line ${i}`).join('\n') + '\n';
  expect(lastLines(text, 20).split('\n')).toHaveLength(20);
  expect(lastLines(text, 20).split('\n')[0]).toBe('line 10');
  expect(lastLines('a\r\nb\r\n', 5)).toBe('a\nb');
});
