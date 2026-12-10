// @vitest-environment jsdom
// 1.2 M3: with the Docker Agent CLI configuration on, the model menus use its default model and
// show endpoints defined only here as unusable, with the reason.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

let cli = { dir: '/h/.config/cagent', found: true, defaultModel: 'openai/gpt-5-mini' as string | null, providers: ['lab'], envFile: true, error: null };
const reads: string[] = [];
vi.mock('../src/runtime/cli-config.ts', async (orig) => ({
  ...(await orig<typeof import('../src/runtime/cli-config.ts')>()),
  cliConfigInfo: async (dir: string) => {
    reads.push(dir);
    return { ...cli };
  },
}));
vi.mock('../src/platform/paths.ts', async (orig) => ({ ...(await orig<typeof import('../src/platform/paths.ts')>()), cliConfigDir: async () => '/h/.config/cagent' }));
vi.mock('@neutralinojs/lib', () => {
  const fail = new Proxy({}, { get: () => async () => { throw new Error('no native host in tests'); } });
  return { filesystem: fail, os: fail, app: fail, events: fail, init: () => {}, window: fail, computer: fail, clipboard: fail };
});

import { cliProviderBlock, defaultModelName, defaultModelRef } from '../src/runtime/models.ts';
import { useEndpointModels } from '../src/runtime/endpoint-models.ts';
import { useAgents } from '../src/stores/agents.ts';
import { useCliConfig } from '../src/stores/cli-config.ts';
import { DEFAULT_SETTINGS, useSettings } from '../src/stores/settings.ts';
import { AgentModelMenu } from '../src/ui/chat/ChatMenus.tsx';

const endpoint = { id: 'endpoint', kind: 'custom' as const, label: 'Local', baseUrl: 'http://h/v1', keyVar: null };
const lab = { id: 'lab', kind: 'custom' as const, label: 'Lab', baseUrl: 'http://lab/v1', keyVar: null };
const openai = { id: 'openai', kind: 'catalog' as const, keyVar: 'OPENAI_API_KEY' };
const base = { ...DEFAULT_SETTINGS, providers: [endpoint, lab, openai], defaultModel: 'endpoint/brain' };

describe('default model and providers with the CLI configuration', () => {
  test('off: the desktop default; on: the CLI default_model, or docker-agent chooses', () => {
    expect(defaultModelRef(base, 'openai/gpt-5-mini')).toBe('endpoint/brain');
    expect(defaultModelRef({ ...base, cliConfig: true }, 'openai/gpt-5-mini')).toBe('openai/gpt-5-mini');
    expect(defaultModelName({ ...base, cliConfig: true }, null)).toBe('chosen by docker-agent');
  });
  test('only an endpoint the CLI configuration does not name is blocked', () => {
    const on = { ...base, cliConfig: true };
    expect(cliProviderBlock(endpoint, on, { providers: ['lab'] })).toMatch(/not in the Docker Agent CLI configuration \(its config.yaml names lab\)/);
    expect(cliProviderBlock(lab, on, { providers: ['lab'] })).toBeNull();
    expect(cliProviderBlock(openai, on, { providers: [] })).toBeNull();
    expect(cliProviderBlock(endpoint, base, { providers: [] })).toBeNull();
    expect(cliProviderBlock(endpoint, on, null)).toBeNull();
    expect(cliProviderBlock(endpoint, on, { providers: [] })).toMatch(/names no providers/);
  });
  test('an unreadable config.yaml says so, not "names no providers" (review finding 5)', () => {
    const r = cliProviderBlock(endpoint, { ...base, cliConfig: true }, { providers: [], error: 'Could not read config.yaml: bad indentation' });
    expect(r).toBe('the Docker Agent CLI configuration could not be read: Could not read config.yaml: bad indentation');
  });
});

describe('model menu with the CLI configuration on', () => {
  beforeEach(() => {
    reads.length = 0;
    cli = { ...cli, defaultModel: 'openai/gpt-5-mini', providers: ['lab'] };
    useCliConfig.setState({ info: null });
    useEndpointModels.setState({ lists: {}, runner: vi.fn(async (req: { baseUrl: string }) => (req.baseUrl.includes('lab') ? ['big'] : ['brain'])) });
    useAgents.setState({ app: { home: '/home', bridge: '/b', runtime: '/r' } });
    useSettings.setState({ settings: { ...base, cliConfig: true } });
  });
  afterEach(cleanup);

  test('Default names the CLI default; an endpoint only set up here is disabled with the reason', async () => {
    render(<AgentModelMenu agent="mine" team={false} />);
    const trigger = screen.getByRole('button', { name: 'Model for mine' });
    await waitFor(() => expect(trigger.textContent).toBe('Default (gpt-5-mini)'));
    fireEvent.click(trigger);
    const list = screen.getByRole('group', { name: 'Choose the model for mine' });
    const rows = within(list).getAllByRole('button').filter((b) => b.getAttribute('aria-label') !== 'Refresh models');
    expect(rows[0]!.textContent).toBe('Default (gpt-5-mini)');
    const local = await within(list).findByRole('button', { name: 'endpoint/brain' });
    expect((local as HTMLButtonElement).disabled).toBe(true);
    expect(within(screen.getByRole('group', { name: 'Local' })).getByText(/Local is not in the Docker Agent CLI configuration \(its config.yaml names lab\)/)).toBeTruthy();
    expect(((await within(list).findByRole('button', { name: 'lab/big' })) as HTMLButtonElement).disabled).toBe(false);
    for (const b of within(list).getAllByRole("button", { name: /^openai\// })) expect((b as HTMLButtonElement).disabled).toBe(false);
    expect(reads.length).toBeGreaterThanOrEqual(1);
  });

  test('a typed model of that endpoint is not offered either', async () => {
    render(<AgentModelMenu agent="mine" team={false} />);
    fireEvent.click(screen.getByRole('button', { name: 'Model for mine' }));
    const input = await screen.findByLabelText('Search or type a model');
    await waitFor(() => expect(useCliConfig.getState().info).not.toBeNull());
    fireEvent.change(input, { target: { value: 'endpoint/other' } });
    expect(screen.queryByRole('button', { name: 'Use endpoint/other' })).toBeNull();
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(useSettings.getState().settings.agentModels.mine).toBeUndefined();
    fireEvent.change(input, { target: { value: 'lab/other' } });
    expect(screen.getByRole('button', { name: 'Use lab/other' })).toBeTruthy();
  });

  test('off: nothing is read and the desktop default is shown', async () => {
    useSettings.setState({ settings: { ...base, cliConfig: false } });
    render(<AgentModelMenu agent="mine" team={false} />);
    await act(async () => {});
    expect(screen.getByRole('button', { name: 'Model for mine' }).textContent).toBe('Default (brain)');
    expect(reads).toEqual([]);
  });
});
