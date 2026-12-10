import { describe, expect, it } from 'vitest';
import { swapIntoPlace } from '../src/runtime/staging.ts';

/** A tiny in-memory folder set; `other` simulates another window recreating the target. */
function fakeFs(opts: { recreateBeforeMove?: number } = {}) {
  const dirs = new Set<string>(['/p/agents', '/p/agents.new-1']);
  let moves = 0;
  return {
    dirs,
    ops: {
      async remove(p: string) {
        dirs.delete(p);
      },
      async move(from: string, to: string) {
        moves++;
        // Another window staged at the same moment: its folder appeared again before our rename.
        if (moves <= (opts.recreateBeforeMove ?? 0)) dirs.add(to);
        if (dirs.has(to)) throw new Error(`Cannot perform move: ${from} -> ${to}`);
        if (!dirs.has(from)) throw new Error(`missing ${from}`);
        dirs.delete(from);
        dirs.add(to);
      },
      async sleep() {},
    },
  };
}

describe('swapIntoPlace', () => {
  it('replaces the target with the freshly staged folder', async () => {
    const f = fakeFs();
    await swapIntoPlace(f.ops, '/p/agents.new-1', '/p/agents');
    expect([...f.dirs]).toEqual(['/p/agents']);
  });
  it('retries when another window recreates the target at the same time', async () => {
    const f = fakeFs({ recreateBeforeMove: 2 });
    await swapIntoPlace(f.ops, '/p/agents.new-1', '/p/agents');
    expect([...f.dirs]).toEqual(['/p/agents']);
  });
  it('gives up after the retries with the last error', async () => {
    const f = fakeFs({ recreateBeforeMove: 99 });
    await expect(swapIntoPlace(f.ops, '/p/agents.new-1', '/p/agents')).rejects.toThrow(/Cannot perform move/);
  });
});
