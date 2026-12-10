// Roadmap 0.4 milestone 5: expanding starts a folder's runtime, collapsing keeps it, removing asks
// while a turn runs.
import { describe, expect, test } from 'vitest';
import { removeFromSidebar, setFolderCollapsed, type FolderOps } from '../src/runtime/folder-ops.ts';
import type { Workspace } from '../src/stores/settings.ts';

function ops(o: { running?: boolean; answer?: boolean } = {}) {
  let ws: Workspace = { folders: ['/a', '/b'], collapsed: ['/b'] };
  const calls: string[] = [];
  const f: FolderOps = {
    async save(change) {
      ws = change(ws);
    },
    async ensureStarted(x) {
      calls.push(`start ${x}`);
    },
    async stop(x) {
      calls.push(`stop ${x}`);
    },
    forget(x) {
      calls.push(`forget ${x}`);
    },
    turnRunning: () => o.running ?? false,
    async ask(x) {
      calls.push(`ask ${x}`);
      return o.answer ?? false;
    },
  };
  return { f, calls, ws: () => ws };
}

describe('folder operations', () => {
  test('expanding starts the runtime; collapsing keeps it', async () => {
    const t = ops();
    await setFolderCollapsed(t.f, '/b', false);
    expect(t.ws().collapsed).toEqual([]);
    expect(t.calls).toEqual(['start /b']);
    await setFolderCollapsed(t.f, '/a', true);
    expect(t.ws().collapsed).toEqual(['/a']);
    expect(t.calls).toEqual(['start /b']); // no stop
  });
  test('removing without a running turn stops the runtime and takes the folder off the list', async () => {
    const t = ops();
    expect(await removeFromSidebar(t.f, '/a')).toBe(true);
    expect(t.calls).toEqual(['stop /a', 'forget /a']);
    expect(t.ws()).toEqual({ folders: ['/b'], collapsed: ['/b'] });
  });
  test('removing while a turn runs asks; no keeps everything', async () => {
    const t = ops({ running: true, answer: false });
    expect(await removeFromSidebar(t.f, '/a')).toBe(false);
    expect(t.calls).toEqual(['ask /a']);
    expect(t.ws().folders).toEqual(['/a', '/b']);
    const y = ops({ running: true, answer: true });
    expect(await removeFromSidebar(y.f, '/a')).toBe(true);
    expect(y.calls).toEqual(['ask /a', 'stop /a', 'forget /a']);
  });
});
