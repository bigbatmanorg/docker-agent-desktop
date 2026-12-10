// @vitest-environment jsdom
// Review B7: after the helper is killed, stop() reports "stopped" only once the process has exited.
import { expect, test, vi } from 'vitest';

let exitAfterKillMs = 0;
const events: string[] = [];
vi.mock('../src/log.ts', () => ({ log: async () => {} }));
vi.mock('../src/platform/fs.ts', () => ({ mkdirp: async () => {} }));
vi.mock('../src/platform/env.ts', () => ({ hostPid: () => 1 }));
vi.mock('../src/platform/proc.ts', () => ({
  spawnHelper: async () => {
    let exit!: (c: number | null) => void;
    const exited = new Promise<number | null>((r) => (exit = r));
    let onLine: ((l: string) => void) | null = null;
    return {
      id: 1, pid: 42, exited,
      onLine(cb: (l: string) => void) {
        onLine = cb;
        return () => {};
      },
      stderrText: () => '',
      async writeLine() {
        setTimeout(() => onLine?.(JSON.stringify({ event: 'ready', port: 1, token: 't', pid: 42, runtimePid: 43 })), 0);
      },
      async closeStdin() {}, // the helper ignores it (hangs)
      async kill() {
        events.push('kill');
        setTimeout(() => {
          events.push('exited');
          exit(137);
        }, exitAfterKillMs);
      },
    };
  },
}));

test('stop() waits for the exit after killing the helper (B7)', async () => {
  const { Supervisor } = await import('../src/runtime/supervisor.ts');
  exitAfterKillMs = 150;
  const states: string[] = [];
  const s = new Supervisor({ bridge: 'b', runtime: 'r', home: '/h', projectDir: '/p', folder: '/f', agentsDir: '/p/agents-1', env: {}, envFile: '', stopLimitMs: 50, onChange: (x) => states.push(x.state) });
  await s.start();
  await s.stop();
  expect(events).toEqual(['kill', 'exited']);
  expect(states.at(-1)).toBe('stopped');
});
