import { expect, test } from 'vitest';
import { guardedRestart } from '../src/runtime/restart.ts';

test('guardedRestart asks only while a turn runs and restarts only on yes (U3)', async () => {
  const calls: string[] = [];
  const steps = (running: boolean, yes: boolean) => ({
    running: () => running,
    ask: async () => (calls.push('ask'), yes),
    restart: async () => (calls.push('restart'), 'bad.yaml rejected'),
  });
  expect(await guardedRestart(steps(false, false))).toBe('bad.yaml rejected');
  expect(calls).toEqual(['restart']);
  calls.length = 0;
  expect(await guardedRestart(steps(true, false))).toBe('cancelled');
  expect(calls).toEqual(['ask']);
  calls.length = 0;
  expect(await guardedRestart(steps(true, true))).toBe('bad.yaml rejected');
  expect(calls).toEqual(['ask', 'restart']);
});
