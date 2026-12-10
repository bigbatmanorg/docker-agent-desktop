// @vitest-environment jsdom
// The configuration source picker of the Agents screen (COMPLETION P0.2): what is loaded, how it
// was chosen, switching, and the error of a failed switch (GUI check findings, 2026-12-09).
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';

vi.mock('@neutralinojs/lib', () => {
  const fail = new Proxy({}, { get: () => async () => { throw new Error('no native host in tests'); } });
  return { filesystem: fail, os: fail, app: fail, events: fail, init: () => {}, window: fail, computer: fail, clipboard: fail };
});

import type { AgentControl } from '../src/stores/agents.ts';
import { useAgents } from '../src/stores/agents.ts';
import { NativeSourcePicker } from '../src/ui/agents/NativeSourcePicker.tsx';

function show(c: Partial<AgentControl>) {
  const control = { home: '/h', folder: '/w', projectDir: '/p', bridge: '/b', runtime: '/r', restart: async () => null, ...c } as AgentControl;
  useAgents.setState({ folder: '/w', controls: { '/w': control } });
  render(<NativeSourcePicker />);
}

afterEach(() => {
  cleanup();
  useAgents.setState({ folder: null, controls: {} });
});

describe('NativeSourcePicker', () => {
  test('bundled fallback is named once and the discovery notes are listed', () => {
    show({ nativeSelection: { mode: 'auto' }, nativeFile: null, nativeOrigin: 'bundled', nativeNotes: ['No "default" alias in the Docker Agent CLI configuration.'], setNativeSelection: async () => {} });
    const box = screen.getByRole('region', { name: 'Agent configuration source' });
    expect(box.textContent).toContain('Bundled agents (fallback)');
    expect(box.textContent).not.toContain('Bundled agents:');
    expect(screen.getByRole('list', { name: 'Discovery notes' }).textContent).toContain('No "default" alias');
  });
  test('a loaded file shows where it came from', () => {
    show({ nativeSelection: { mode: 'auto' }, nativeFile: '/w/docker-agent.yaml', nativeOrigin: 'project', nativeNotes: [], setNativeSelection: async () => {} });
    expect(screen.getByRole('region', { name: 'Agent configuration source' }).textContent).toContain('Project file: /w/docker-agent.yaml');
  });
  test('Bundled switches; a failed switch shows the reason and the recovery', async () => {
    const chosen: unknown[] = [];
    show({
      nativeSelection: { mode: 'auto' }, nativeFile: null, nativeOrigin: 'bundled', nativeNotes: [],
      setNativeSelection: async (s) => {
        chosen.push(s);
        throw new Error('The agent file /x.yaml is invalid:\nbad\n\nThe previous configuration source was restored and is running.');
      },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Bundled' }));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('previous configuration source was restored'));
    expect(chosen).toEqual([{ mode: 'bundled' }]);
  });
});

describe('agent badge', () => {
  test('a native agent is labelled as a native file, not as a project agent (GUI check 2026-12-09: alias file showed "project")', async () => {
    const { AgentRow } = await import('../src/ui/chat/AgentPicker.tsx');
    render(<AgentRow a={{ name: 'team', description: 'd', source: 'project', path: '/x/team.yaml', native: true }} isDefault={false} />);
    expect(screen.getByText('native file')).toBeTruthy();
    expect(screen.queryByText('project')).toBeNull();
    cleanup();
    render(<AgentRow a={{ name: 'dev', description: 'd', source: 'project', path: '/w/.docker-agent-desktop/agents/dev.yaml' }} isDefault={false} />);
    expect(screen.getByText('project')).toBeTruthy();
  });
});

describe('NativeSourcePicker CLI aliases', () => {
  test('lists the aliases; a local one is chosen by name, a registry one cannot be chosen', async () => {
    const chosen: unknown[] = [];
    show({
      nativeSelection: { mode: 'auto' }, nativeFile: null, nativeOrigin: 'bundled', nativeNotes: [],
      setNativeSelection: async (s) => void chosen.push(s),
      listAliases: async () => [{ name: 'team', path: '/a/team.yaml', local: true }, { name: 'hub', path: 'org/agent:latest', local: false }],
    });
    fireEvent.click(screen.getByRole('button', { name: 'CLI alias' }));
    const list = await screen.findByLabelText('CLI aliases');
    expect(list.textContent).toContain('/a/team.yaml');
    expect(list.textContent).toContain('registry reference: use the CLI');
    expect((screen.getByRole('button', { name: 'hub' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'team' }));
    await waitFor(() => expect(chosen).toEqual([{ mode: 'alias', name: 'team' }]));
  });
  test('an alias list that cannot be read says why', async () => {
    show({ nativeSelection: { mode: 'auto' }, nativeFile: null, setNativeSelection: async () => {}, listAliases: async () => { throw new Error('docker-agent not found'); } });
    fireEvent.click(screen.getByRole('button', { name: 'CLI alias' }));
    expect((await screen.findByRole('alert')).textContent).toContain('Could not read the CLI aliases: docker-agent not found');
  });
});
