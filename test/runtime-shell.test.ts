// Roadmap milestone 25: docker-agent's shell tool runs $SHELL on Linux (fish broke a real canvas
// build); Docker Agent gives the runtime bash, else /bin/sh, and leaves Windows alone.
import { expect, test } from 'vitest';
import { runtimeShell } from '../src/runtime/engine-config.ts';

test('Linux gets bash when it exists, else /bin/sh; Windows gets nothing', async () => {
  expect(await runtimeShell(false, async (p) => p === '/bin/bash')).toEqual({ SHELL: '/bin/bash' });
  expect(await runtimeShell(false, async () => false)).toEqual({ SHELL: '/bin/sh' });
  expect(await runtimeShell(true, async () => true)).toEqual({});
});
