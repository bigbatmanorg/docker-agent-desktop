// @vitest-environment jsdom
// Update check and Update button in the window (docs/DISTRIBUTION-PLAN.md, M5 and M6): version order,
// when the window checks, the notice, Skip, the switch, and the update flow against a fake helper.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { availableUpdate, compareVersions, installerPath, installerProgress, parseUpdateState, startupAction, type UpdateState } from '../src/runtime/updates.ts';
import { parseSettings } from '../src/stores/settings.ts';
import { useUpdates, type UpdateDeps } from '../src/stores/updates.ts';
import { UpdateDialog, UpdateNotice, UpdateSettings } from '../src/ui/UpdateNotice.tsx';

afterEach(cleanup);

const NOW = Date.parse('2026-12-10T12:00:00Z');
const state = (o: Partial<UpdateState> & { checkedAt?: string } = {}) => ({ schema: 1, checkedAt: '2026-12-10T11:00:00Z', latest: '1.1.0', url: 'https://github.com/bigbatmanorg/docker-agent-desktop/releases/tag/v1.1.0', notes: '## Fixed\n- a bug', ...o });

describe('versions', () => {
  it.each([
    ['1.0.0', '1.0.0', 0],
    ['1.0.1', '1.0.0', 1],
    ['1.10.0', '1.9.9', 1],
    ['2.0.0', '10.0.0', -1],
    ['1.0.0-rc.1', '1.0.0', -1],
    ['1.0.0-rc.2', '1.0.0-rc.10', -1],
    ['1.0.0-alpha', '1.0.0-1', 1],
    ['1.0.0-rc.1.1', '1.0.0-rc.1', 1],
  ])('%s vs %s', (a, b, want) => {
    expect(compareVersions(a, b)).toBe(want);
  });
  it('rejects anything that is not x.y.z', () => {
    expect(compareVersions('1.0', '1.0.0')).toBeNull();
    expect(compareVersions('v1.0.0', '1.0.0')).toBeNull();
  });
});

describe('update-check.json', () => {
  it('parses the helper file and drops invalid fields', () => {
    expect(parseUpdateState(JSON.stringify(state()))).toMatchObject({ latest: '1.1.0', lastError: null });
    expect(parseUpdateState(JSON.stringify(state({ latest: 'garbage' })))?.latest).toBeNull();
    expect(parseUpdateState('{')).toBeNull();
    expect(parseUpdateState(JSON.stringify({ schema: 2, checkedAt: '2026-12-10T11:00:00Z' }))).toBeNull();
    expect(parseUpdateState(JSON.stringify({ latest: '1.0.0' }))).toBeNull();
  });

  it('offers only a newer, not skipped version', () => {
    const s = parseUpdateState(state())!;
    expect(availableUpdate(s, '1.0.0', null)?.version).toBe('1.1.0');
    expect(availableUpdate(s, '1.1.0', null)).toBeNull();
    expect(availableUpdate(s, '1.2.0', null)).toBeNull();
    expect(availableUpdate(s, '1.0.0', '1.1.0')).toBeNull();
    expect(availableUpdate(s, '1.0.0', '1.0.5')?.version).toBe('1.1.0');
  });

  it('settings: updates default on, skip only a version', () => {
    expect(parseSettings(null).updates).toEqual({ check: true, skip: null });
    expect(parseSettings(JSON.stringify({ updates: { check: false, skip: '1.1.0' } })).updates).toEqual({ check: false, skip: '1.1.0' });
    expect(parseSettings(JSON.stringify({ updates: { check: 'no', skip: '../x' } })).updates).toEqual({ check: true, skip: null });
  });
});

describe('when the window checks', () => {
  const fresh = parseUpdateState(state())!;
  const old = parseUpdateState(state({ checkedAt: '2026-12-09T11:00:00Z' }))!;
  it('without the background service: at every start', () => {
    expect(startupAction({ check: true, managed: false, state: fresh, now: NOW })).toBe('check');
  });
  it('with the background service: reads its result, checks only when nobody checked for a day', () => {
    expect(startupAction({ check: true, managed: true, state: fresh, now: NOW })).toBe('read');
    expect(startupAction({ check: true, managed: true, state: old, now: NOW })).toBe('check');
    expect(startupAction({ check: true, managed: true, state: null, now: NOW })).toBe('check');
  });
  it('a failed check is tried again after an hour, not a day (found in review)', () => {
    const failed = (checkedAt: string) => parseUpdateState(state({ checkedAt, lastError: 'offline' }))!;
    expect(startupAction({ check: true, managed: true, state: failed('2026-12-10T11:30:00Z'), now: NOW })).toBe('read');
    expect(startupAction({ check: true, managed: true, state: failed('2026-12-10T10:00:00Z'), now: NOW })).toBe('check');
  });
  it('switched off: never', () => {
    expect(startupAction({ check: false, managed: false, state: null, now: NOW })).toBe('none');
    expect(startupAction({ check: false, managed: true, state: old, now: NOW })).toBe('none');
  });
});

describe('installer log', () => {
  it('reads READY, DONE and ERROR lines; the last one wins', () => {
    expect(installerProgress('')).toEqual({ phase: 'working', message: 'Starting the installer…' });
    expect(installerProgress('update to 1.1.0 started\nDocker Agent installer: downloading Docker Agent 1.1.0\n')).toEqual({ phase: 'working', message: 'downloading Docker Agent 1.1.0' });
    expect(installerProgress('Docker Agent installer: READY: waiting for Docker Agent (pid 5) to close\n').phase).toBe('ready');
    expect(installerProgress('Docker Agent installer: DONE: installed Docker Agent 1.1.0 (/x)\r\n').phase).toBe('done');
    expect(installerProgress('Docker Agent installer: downloading\nERROR: Checksum mismatch for x\n')).toEqual({ phase: 'failed', message: 'Checksum mismatch for x' });
  });
  it('installer path beside the executable', () => {
    expect(installerPath('/home/u/.local/opt/docker-agent-desktop/', false)).toBe('/home/u/.local/opt/docker-agent-desktop/install.sh');
    expect(installerPath('C:\\Users\\u\\AppData\\Local\\Programs\\Docker Agent Desktop', true)).toBe('C:\\Users\\u\\AppData\\Local\\Programs\\Docker Agent Desktop\\install.ps1');
  });
});

// ---- the store and the UI with a fake helper and file system ----

interface Fake {
  deps: UpdateDeps;
  files: Map<string, string>;
  calls: string[];
  settings: { check: boolean; skip: string | null; managed: boolean };
  checkResult: () => unknown;
  startResult: () => Promise<{ log: string }>;
  closed: boolean;
  confirm: boolean;
  toasts: string[];
}

function fake(o: { installed?: boolean; managed?: boolean; file?: object | null } = {}): Fake {
  const files = new Map<string, string>();
  const f: Fake = {
    files,
    calls: [],
    settings: { check: true, skip: null, managed: o.managed ?? false },
    checkResult: () => state(),
    startResult: async () => ({ log: '/home/u/.docker-agent-desktop/updates/update.log' }),
    closed: false,
    confirm: true,
    toasts: [],
    deps: null as unknown as UpdateDeps,
  };
  if (o.installed ?? true) {
    files.set('/app/install.sh', '#!/bin/sh');
    files.set('/app/install-info.json', '{}');
  }
  if (o.file) files.set('/home/u/.docker-agent-desktop/update-check.json', JSON.stringify(o.file));
  let clock = NOW;
  f.deps = {
    home: '/home/u/.docker-agent-desktop',
    current: '1.0.0',
    appDir: '/app',
    windows: false,
    pid: () => 4242,
    readText: async (p) => files.get(p) ?? null,
    exists: async (p) => files.has(p),
    move: async (a, b) => {
      files.set(b, files.get(a) ?? '');
      files.delete(a);
    },
    remove: async (p) => void files.delete(p),
    join: (...p) => p.join('/'),
    check: async () => {
      f.calls.push('check');
      const r = f.checkResult();
      if (r instanceof Error) throw r;
      files.set('/home/u/.docker-agent-desktop/update-check.json', JSON.stringify(r));
      return r;
    },
    start: async (req) => {
      f.calls.push(`start ${req.version} ${req.script} ${req.waitPid}`);
      return f.startResult();
    },
    settings: () => f.settings,
    saveUpdates: async (patch) => {
      f.settings = { ...f.settings, ...patch };
    },
    confirmClose: async () => f.confirm,
    close: async () => {
      f.closed = true;
    },
    notify: (_l, title, body) => f.toasts.push(`${title}: ${body}`),
    log: async () => {},
    sleep: async () => {
      clock += 500;
    },
    now: () => clock,
  };
  return f;
}

beforeEach(() => {
  useUpdates.setState({ deps: null, info: null, available: null, checking: false, installable: false, dialogOpen: false, applying: null });
});

describe('update store', () => {
  it('checks at start without the service and shows the notice', async () => {
    const f = fake();
    await useUpdates.getState().setup(f.deps);
    expect(f.calls).toEqual(['check']);
    expect(useUpdates.getState().available?.version).toBe('1.1.0');
    expect(useUpdates.getState().installable).toBe(true);
  });

  it('with the service on, reads its fresh result and makes no request', async () => {
    const f = fake({ managed: true, file: { ...state(), by: 'service' } });
    await useUpdates.getState().setup(f.deps);
    expect(f.calls).toEqual([]);
    expect(useUpdates.getState().available?.version).toBe('1.1.0');
  });

  it('switched off: no request and no notice, even with a known newer release', async () => {
    const f = fake({ file: state() });
    f.settings.check = false;
    await useUpdates.getState().setup(f.deps);
    expect(f.calls).toEqual([]);
    expect(useUpdates.getState().available).toBeNull();
  });

  it('a failed check is shown, not thrown, and keeps the known release', async () => {
    const f = fake({ file: state({ checkedAt: '2026-12-01T00:00:00Z' }) });
    f.checkResult = () => state({ lastError: 'could not reach GitHub: timeout' });
    await useUpdates.getState().setup(f.deps);
    expect(useUpdates.getState().info?.lastError).toContain('could not reach GitHub');
    f.checkResult = () => new Error('helper exited with 1');
    await useUpdates.getState().checkNow();
    expect(useUpdates.getState().info?.lastError).toBe('helper exited with 1');
    expect(useUpdates.getState().available?.version).toBe('1.1.0');
  });

  it('Skip this version hides it until a newer one comes', async () => {
    const f = fake();
    await useUpdates.getState().setup(f.deps);
    await useUpdates.getState().skip();
    expect(f.settings.skip).toBe('1.1.0');
    expect(useUpdates.getState().available).toBeNull();
    f.checkResult = () => state({ latest: '1.2.0' });
    await useUpdates.getState().checkNow();
    expect(useUpdates.getState().available?.version).toBe('1.2.0');
  });

  it('Update starts the installer, waits for READY, then closes the window', async () => {
    const f = fake();
    await useUpdates.getState().setup(f.deps);
    let reads = 0;
    const log = '/home/u/.docker-agent-desktop/updates/update.log';
    const readText = f.deps.readText;
    f.deps.readText = async (p) => {
      if (p !== log) return readText(p);
      reads++;
      return reads < 3 ? 'Docker Agent installer: downloading Docker Agent 1.1.0\n' : 'Docker Agent installer: READY: waiting for Docker Agent (pid 4242) to close\n';
    };
    await useUpdates.getState().apply();
    expect(f.calls).toContain('start 1.1.0 /app/install.sh 4242');
    expect(f.closed).toBe(true);
    expect(useUpdates.getState().applying?.phase).toBe('ready');
  });

  it('Update shows the installer error and keeps the window', async () => {
    const f = fake();
    await useUpdates.getState().setup(f.deps);
    f.files.set('/home/u/.docker-agent-desktop/updates/update.log', 'ERROR: Another Docker Agent window is open (pid 77). Close it and try the update again.\n');
    await useUpdates.getState().apply();
    expect(f.closed).toBe(false);
    expect(useUpdates.getState().applying).toEqual({ phase: 'failed', message: 'Another Docker Agent window is open (pid 77). Close it and try the update again.' });

    // "Try again" starts a new attempt (found in the GUI check: it did nothing).
    f.startResult = async () => {
      f.files.set('/l2', 'Docker Agent installer: READY: waiting\n');
      return { log: '/l2' };
    };
    // The error shown here is not reported again at the next start (found in review).
    expect(f.files.has('/home/u/.docker-agent-desktop/updates/update.log')).toBe(false);
    expect(f.files.has('/home/u/.docker-agent-desktop/updates/update.log.old')).toBe(true);
    await useUpdates.getState().apply();
    expect(f.calls.filter((c) => c.startsWith('start'))).toHaveLength(2);
    expect(f.closed).toBe(true);
  });

  it('a window that cannot close shows why instead of a stuck dialog (found in review)', async () => {
    const f = fake();
    await useUpdates.getState().setup(f.deps);
    f.files.set('/home/u/.docker-agent-desktop/updates/update.log', 'Docker Agent installer: READY: waiting for Docker Agent (pid 4242) to close\n');
    f.deps.close = async () => {
      throw new Error('stopping the runtime failed');
    };
    await useUpdates.getState().apply();
    expect(useUpdates.getState().applying?.phase).toBe('failed');
    expect(useUpdates.getState().applying?.message).toContain('Close Docker Agent yourself');
    useUpdates.getState().closeDialog();
    expect(useUpdates.getState().dialogOpen).toBe(false);
  });

  it('a refusal from the helper (an update already running) is shown', async () => {
    const f = fake();
    await useUpdates.getState().setup(f.deps);
    f.startResult = async () => {
      throw new Error('update-start: an update is already running (installer pid 9); wait for it to finish');
    };
    await useUpdates.getState().apply();
    expect(useUpdates.getState().applying).toEqual({ phase: 'failed', message: 'update-start: an update is already running (installer pid 9); wait for it to finish' });
  });

  it('Update does nothing when the user keeps a running turn, or without an installer', async () => {
    const f = fake();
    await useUpdates.getState().setup(f.deps);
    f.confirm = false;
    await useUpdates.getState().apply();
    expect(f.calls.filter((c) => c.startsWith('start'))).toEqual([]);

    useUpdates.setState({ deps: null, applying: null });
    const g = fake({ installed: false });
    await useUpdates.getState().setup(g.deps);
    expect(useUpdates.getState().installable).toBe(false);
    await useUpdates.getState().apply();
    expect(g.calls.filter((c) => c.startsWith('start'))).toEqual([]);
  });

  it('gives up when the installer never gets ready', async () => {
    const f = fake();
    await useUpdates.getState().setup(f.deps);
    f.files.set('/home/u/.docker-agent-desktop/updates/update.log', 'Docker Agent installer: downloading\n');
    await useUpdates.getState().apply();
    expect(useUpdates.getState().applying?.phase).toBe('failed');
    expect(useUpdates.getState().applying?.message).toContain('did not get ready within 10 minutes');
    expect(f.closed).toBe(false);
  });

  it('reports an update that failed after the window had closed, once', async () => {
    const f = fake();
    f.files.set('/home/u/.docker-agent-desktop/updates/update.log', 'ERROR: Could not put the new version in place; the previous install was restored.\n');
    await useUpdates.getState().setup(f.deps);
    expect(f.toasts).toHaveLength(1);
    expect(f.toasts[0]).toContain('The last update failed: Could not put the new version in place');
    expect(f.files.has('/home/u/.docker-agent-desktop/updates/update.log')).toBe(false);
    expect(f.files.has('/home/u/.docker-agent-desktop/updates/update.log.old')).toBe(true);
  });
});

describe('update UI', () => {
  it('notice, dialog with notes, Update and restart', async () => {
    const f = fake();
    f.startResult = async () => {
      f.files.set('/l', 'Docker Agent installer: READY: waiting\n');
      return { log: '/l' };
    };
    await act(() => useUpdates.getState().setup(f.deps));
    render(<><UpdateNotice /><UpdateDialog /></>);
    fireEvent.click(screen.getByText('Docker Agent 1.1.0 is available'));
    expect(screen.getByLabelText('Release notes').textContent).toContain('a bug');
    expect(screen.getByText(/You have 1.0.0/)).toBeTruthy();
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Update and restart' })));
    expect(f.closed).toBe(true);
  });

  it('a copy without the installer shows the install command instead of Update', async () => {
    const f = fake({ installed: false });
    await act(() => useUpdates.getState().setup(f.deps));
    render(<UpdateDialog />);
    act(() => useUpdates.getState().openDialog());
    expect(screen.queryByRole('button', { name: 'Update and restart' })).toBeNull();
    expect(screen.getByText(/releases\/latest\/download\/install.sh \| sh/)).toBeTruthy();
  });

  it('About: switch, status and Check now', async () => {
    const f = fake();
    f.checkResult = () => state({ latest: '1.0.0' });
    await act(() => useUpdates.getState().setup(f.deps));
    const { rerender } = render(<UpdateSettings checkOn={f.settings.check} />);
    expect(screen.getByRole('status').textContent).toMatch(/^Up to date/);
    await act(async () => fireEvent.click(screen.getByRole('switch', { name: 'Check for updates' })));
    expect(f.settings.check).toBe(false);
    rerender(<UpdateSettings checkOn={f.settings.check} />);
    expect(screen.getByRole('status').textContent).toBe('Update check is off.');
    await act(async () => fireEvent.click(screen.getByRole('button', { name: /Check now/ })));
    expect(f.calls.filter((c) => c === 'check')).toHaveLength(2);
  });
});
