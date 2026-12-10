// @vitest-environment jsdom
// Roadmap 0.5 milestone 11: the MCP servers panel of the Agents screen.
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const calls: { what: string; arg?: unknown }[] = [];
vi.mock('../src/platform/fs.ts', async (orig) => ({ ...(await orig<typeof import('../src/platform/fs.ts')>()), exists: async () => true, readText: async () => 'agents: {}\n' }));
vi.mock('../src/runtime/agent-ops.ts', async (orig) => {
  const real = await orig<typeof import('../src/runtime/agent-ops.ts')>();
  return {
    ...real,
    engineRun: async () => ({ runtime: '/r', configDir: '/c', dataDir: '/d', cacheDir: '/k', envFile: '', env: {}, dir: '/f' }),
    listToolsets: async (_b: string, req: { file: string }) => {
      calls.push({ what: 'toolsets', arg: req.file });
      return JSON.stringify([{ agent: 'root', tools: [
        { name: 'fixture_echo', category: 'mcp', description: 'Echo it', annotations: { readOnlyHint: true } },
        { name: 'read_file', category: 'filesystem', description: '' },
      ] }]);
    },
    oauthList: async () => [{ resource_url: 'https://api.example.com/mcp', expired: false, has_refresh_token: true }],
    oauthRemove: async (_b: string, _r: unknown, url: string) => void calls.push({ what: 'remove', arg: url }),
  };
});
vi.mock('../src/runtime/secrets.ts', async (orig) => ({
  ...(await orig<typeof import('../src/runtime/secrets.ts')>()),
  saveKey: async (_b: string, _h: string, name: string, value: string) => void calls.push({ what: 'key', arg: [name, value] }),
}));
vi.mock('@neutralinojs/lib', () => {
  const fail = new Proxy({}, { get: () => async () => { throw new Error('no native host in tests'); } });
  return { filesystem: fail, os: fail, app: fail, events: fail, init: () => {}, window: fail, computer: fail, clipboard: fail };
});

import { McpPanel } from '../src/ui/agents/McpPanel.tsx';
import { ConfirmHost } from '../src/ui/kit/confirm.tsx';

const config = { agents: [{ Name: 'root', toolsets: [
  { type: 'mcp', name: 'fixture', command: 'node', args: ['/x/s.mjs'], env: { FIXTURE_TOKEN: 'super-secret-value' } },
  { type: 'mcp', name: 'gh', remote: { url: 'https://api.example.com/mcp', headers: { Authorization: 'Bearer abc-secret' } } },
] }] };
const control = { home: '/h', folder: '/f', projectDir: '/p', bridge: '/b', runtime: '/r', restart: async () => null };

beforeEach(() => {
  calls.length = 0;
  Object.assign(window, { NL_PID: '7', NL_OS: 'Linux' });
});
afterEach(cleanup);

describe('MCP servers panel', () => {
  test('servers without secret values; tools on request; signed-in state and sign out', async () => {
    render(<><McpPanel agent="mine" config={config} control={control} /><ConfirmHost /></>);
    const panel = screen.getByRole('region', { name: 'MCP servers' });
    expect(panel.textContent).toContain('FIXTURE_TOKEN');
    expect(panel.textContent).toContain('Authorization');
    expect(panel.textContent).not.toMatch(/super-secret-value|abc-secret/);
    expect(panel.textContent).not.toContain('Signed in');
    await act(async () => {});
    expect(calls).toEqual([]);
    await act(async () => fireEvent.click(screen.getByRole('button', { name: /Show tools and sign-ins/ })));
    await waitFor(() => expect(panel.textContent).toContain('Signed in'));
    await waitFor(() => expect(screen.getByRole('list', { name: 'Tools of fixture' }).textContent).toContain('fixture_echo'));
    expect(String(calls[0]!.arg)).toMatch(/mine\.yaml$/);
    expect(screen.getByRole('list', { name: 'Tools of fixture' }).textContent).not.toContain('read_file');
    fireEvent.click(screen.getByRole('button', { name: /Sign out/ }));
    await act(async () => fireEvent.click(await screen.findByRole('button', { name: 'Sign out' })));
    await waitFor(() => expect(calls.find((c) => c.what === 'remove')?.arg).toBe('https://api.example.com/mcp'));
  });
  test('no add form; an agent without servers points to the builder', () => {
    render(<McpPanel agent="assistant" config={{ agents: [{ Name: 'root', toolsets: [] }] }} control={control} />);
    expect(screen.queryByRole('button', { name: /Add a server/ })).toBeNull();
    expect(screen.getByText(/uses no MCP server. To add one, use Change with builder/)).toBeTruthy();
  });
});
