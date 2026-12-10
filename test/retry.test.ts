import { expect, test } from 'vitest';
import { retrying } from '../src/platform/retry.ts';

test('retrying returns the first success', async () => {
  let n = 0;
  const v = await retrying(async () => {
    n++;
    if (n < 3) throw new Error(`busy ${n}`);
    return 'ok';
  }, 5, async () => {});
  expect(v).toBe('ok');
  expect(n).toBe(3);
});

test('retrying rethrows the last error after the attempts', async () => {
  let n = 0;
  await expect(retrying(async () => {
    n++;
    throw new Error(`busy ${n}`);
  }, 4, async () => {})).rejects.toThrow('busy 4');
  expect(n).toBe(4);
});
