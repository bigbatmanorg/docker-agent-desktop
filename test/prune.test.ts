import { describe, expect, test } from 'vitest';
import { prunableHelpers } from '../src/provision/bridge.ts';

const day = 24 * 3600 * 1000;
const now = Date.UTC(2026, 11, 3);

describe('prunableHelpers (A4)', () => {
  test('old builds go; the current, recent and running ones stay', () => {
    const entries = [
      { name: 'docker-agent-desktop-bridge-aaaaaaaaaaaa', modifiedAt: now - 30 * day }, // current
      { name: 'docker-agent-desktop-bridge-bbbbbbbbbbbb', modifiedAt: now - 8 * day }, // old: goes
      { name: 'docker-agent-desktop-bridge-cccccccccccc', modifiedAt: now - 2 * day }, // recent: stays
      { name: 'docker-agent-desktop-bridge-dddddddddddd', modifiedAt: now - 9 * day }, // running: stays
      { name: 'docker-agent-desktop-bridge-eeeeeeeeeeee.exe', modifiedAt: now - 10 * day }, // old Windows build: goes
      { name: 'docker-agent-desktop-bridge-ffffffffffff.download-x1', modifiedAt: now - 2 * day }, // leftover download: goes
      { name: 'other-tool', modifiedAt: now - 100 * day }, // not ours: stays
    ];
    const running = ['/usr/bin/bash', '/home/u/.docker-agent-desktop/bin/docker-agent-desktop-bridge-dddddddddddd serve'];
    expect(prunableHelpers(entries, 'docker-agent-desktop-bridge-aaaaaaaaaaaa', running, now)).toEqual([
      'docker-agent-desktop-bridge-bbbbbbbbbbbb', 'docker-agent-desktop-bridge-eeeeeeeeeeee.exe', 'docker-agent-desktop-bridge-ffffffffffff.download-x1',
    ]);
  });
});
