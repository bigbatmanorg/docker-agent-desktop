// @vitest-environment jsdom
// Roadmap 0.5 milestone 9: log lines (redaction, problems filter) and the Logs and Doctor tabs.
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const files: Record<string, string> = {};
vi.mock('../src/platform/fs.ts', async (orig) => {
  const real = await orig<typeof import('../src/platform/fs.ts')>();
  return { ...real, exists: async (p: string) => p in files, readText: async (p: string) => files[p] ?? '' };
});
const doctorCalls: Record<string, unknown>[] = [];
let doctorResult: { output: string; stderr: string; code: number } | Error = { output: 'No issues found.\n', stderr: '', code: 0 };
vi.mock('../src/runtime/agent-ops.ts', async (orig) => {
  const real = await orig<typeof import('../src/runtime/agent-ops.ts')>();
  return {
    ...real,
    runDoctor: async (_b: string, req: Record<string, unknown>) => {
      doctorCalls.push(req);
      if (doctorResult instanceof Error) throw doctorResult;
      return doctorResult;
    },
  };
});
vi.mock('@neutralinojs/lib', () => {
  const fail = new Proxy({}, { get: () => async () => { throw new Error('no native host in tests'); } });
  return { filesystem: fail, os: fail, app: fail, events: fail, init: () => {}, window: fail, computer: fail, clipboard: fail };
});

import { redactText } from '../src/client/errors/redact.ts';
import { isProblemLine, logLines } from '../src/runtime/diagnostics.ts';
import { useAgents } from '../src/stores/agents.ts';
import { useRuntime } from '../src/stores/runtime.ts';
import { DEFAULT_SETTINGS, useSettings } from '../src/stores/settings.ts';
import { DiagnosticsDialog, openDiagnostics, useDiagnostics } from '../src/ui/DiagnosticsDialog.tsx';
import { stagedAgentsDir } from '../src/runtime/staging.ts';
import { hostPid } from '../src/platform/env.ts';

describe('log lines', () => {
  test('a key in a log line is redacted', () => {
    const text = 'start\nprovider call failed: Authorization: Bearer sk-ant-abcdefghijklmnop1234\nOPENAI_API_KEY=sk-proj-1234567890abcdef ok\n';
    const out = logLines(text, { redact: redactText }).join('\n');
    expect(out).not.toContain('sk-ant-abcdefghijklmnop1234');
    expect(out).not.toContain('sk-proj-1234567890abcdef');
    expect(out).toContain('[REDACTED]');
  });
  test('problems: slog and JSON levels, and error words; colour codes removed', () => {
    expect(isProblemLine('time=x level=WARN msg="slow"')).toBe(true);
    expect(isProblemLine('{"level":"error","msg":"x"}')).toBe(true);
    expect(isProblemLine('[0.5.1] runtime: start failed')).toBe(true);
    expect(isProblemLine('time=x level=INFO msg="listening"')).toBe(false);
    expect(isProblemLine('[0.5.1] chat: turn ended status=finished')).toBe(false);
    expect(logLines('a\n\x1b[31mpanic: boom\x1b[0m\nb\n', { problemsOnly: true, redact: (s) => s })).toEqual(['panic: boom']);
  });
  test('only the last n lines; empty text gives none', () => {
    const text = Array.from({ length: 700 }, (_, i) => `line ${i}`).join('\n');
    const out = logLines(text, { n: 500, redact: (s) => s });
    expect(out).toHaveLength(500);
    expect(out[0]).toBe('line 200');
    expect(logLines('  \n', { redact: (s) => s })).toEqual([]);
  });
});

const F = '/work/my folder';
beforeEach(() => {
  useDiagnostics.setState({ open: false, folder: null, tab: 'logs', appLog: false });
  for (const k of Object.keys(files)) delete files[k];
  doctorCalls.length = 0;
  doctorResult = { output: 'No issues found.\n', stderr: '', code: 0 };
  Object.assign(window, { NL_PATH: '/opt/app', NL_CWD: '/', NL_OS: 'Linux' });
  useSettings.setState({ settings: { ...DEFAULT_SETTINGS, workspace: { folders: [F], collapsed: [] } } });
  useRuntime.setState({ folder: F, projects: { [F]: { state: 'running', api: null, agents: [{ name: 'assistant', description: '', source: 'built-in', path: '/a.yaml' }], projectDir: '/home/.docker-agent-desktop/projects/my-folder', stopped: null } } });
  useAgents.setState({ app: { home: '/home/.docker-agent-desktop', bridge: '/opt/app/docker-agent-desktop-bridge', runtime: '/opt/app/rt/docker-agent' } } as never);
});
afterEach(cleanup);

describe('Logs and doctor dialog', () => {
  test('Logs: docker-agent-desktop.log by default, redacted; a folder runtime log with the --debug note; problems filter', async () => {
    files['/opt/app/docker-agent-desktop.log'] = 'started\nfetch failed token=abcdef123456\n';
    files['/home/.docker-agent-desktop/projects/my-folder/runtime.log'] = 'level=INFO msg=listening\nlevel=ERROR msg="boom"\n';
    render(<DiagnosticsDialog />);
    act(() => openDiagnostics(null));
    useRuntime.setState({ folder: null });
    await waitFor(() => expect(screen.getByLabelText('Log lines').textContent).toContain('listening'));
    expect(screen.getByText(/runs without/)).toBeTruthy();
    fireEvent.click(screen.getByLabelText('Only problems'));
    expect(screen.getByLabelText('Log lines').textContent).toBe('level=ERROR msg="boom"');
  });
  test('Logs from About: docker-agent-desktop.log first, redacted', async () => {
    files['/opt/app/docker-agent-desktop.log'] = 'started\nfetch failed token=abcdef123456\n';
    render(<DiagnosticsDialog />);
    // From About: docker-agent-desktop.log first even though a folder is focused.
    useRuntime.setState({ folder: F });
    act(() => openDiagnostics(F, 'logs', true));
    await waitFor(() => expect(screen.getByLabelText('Log lines').textContent).toContain('started'));
    expect(screen.getByLabelText('Log lines').textContent).not.toContain('abcdef123456');
    expect(screen.getByLabelText('Log file').textContent).toBe('/opt/app/docker-agent-desktop.log');
  });
  test('Doctor: runs in the folder with its default agent file, shows the report and the result', async () => {
    files[stagedAgentsDir('/home/.docker-agent-desktop/projects/my-folder', hostPid()) + '/assistant.yaml'] = 'x';
    render(<DiagnosticsDialog />);
    act(() => openDiagnostics(F, 'doctor'));
    await act(async () => fireEvent.click(await screen.findByRole('button', { name: /Run doctor/ })));
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe('No issues found.'));
    expect(doctorCalls[0]).toMatchObject({ dir: F, runtime: '/opt/app/rt/docker-agent', envFile: '' });
    expect(String(doctorCalls[0]!.file)).toMatch(/assistant\.yaml$/);
    expect(screen.getByLabelText('Doctor report').textContent).toContain('No issues found.');
  });
  test('Doctor: issues and a failure of the helper', async () => {
    doctorResult = { output: 'Issues\n  - needs ANTHROPIC_API_KEY\n', stderr: 'Error: 1 issue(s) found', code: 1 };
    render(<DiagnosticsDialog />);
    act(() => openDiagnostics(F, 'doctor'));
    await act(async () => fireEvent.click(await screen.findByRole('button', { name: /Run doctor/ })));
    await waitFor(() => expect(screen.getByRole('status').textContent).toMatch(/Issues found/));
    expect(screen.getByLabelText('Doctor report').textContent).toContain('Error: 1 issue(s) found');
    doctorResult = new Error('docker-agent doctor did not finish within 60 s');
    await act(async () => fireEvent.click(screen.getByRole('button', { name: /Run doctor/ })));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('within 60 s'));
  });
});

