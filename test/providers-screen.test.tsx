// @vitest-environment jsdom
// Roadmap 0.5 milestone 2: the Providers screen (list, key state, Remove, Add with Test, default model).
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
vi.mock('@neutralinojs/lib', () => {
  const fail = new Proxy({}, { get: () => async () => { throw new Error('no native host in tests'); } });
  return { filesystem: fail, os: fail, app: fail, events: fail, init: () => {}, window: fail, computer: fail, clipboard: fail };
});
vi.mock('../src/platform/env.ts', async (orig) => ({ ...(await orig<typeof import('../src/platform/env.ts')>()), getEnv: async (n: string) => (n === 'OPENAI_API_KEY' ? 'from-env' : '') }));
import { useEndpointModels } from '../src/runtime/endpoint-models.ts';
import type { KeyChanges, ProviderSettings } from '../src/runtime/providers.ts';
import { useAgents } from '../src/stores/agents.ts';
import { DEFAULT_SETTINGS, useSettings } from '../src/stores/settings.ts';
import { ConfirmHost } from '../src/ui/kit/confirm.tsx';
import { Providers } from '../src/ui/setup/Providers.tsx';

const settings: ProviderSettings = {
  providers: [
    { id: 'local', kind: 'custom', label: 'Local', baseUrl: 'http://h/v1', keyVar: 'DOCKER_AGENT_DESKTOP_KEY_LOCAL' },
    { id: 'second', kind: 'custom', label: 'Second', baseUrl: 'http://s/v1', keyVar: 'DOCKER_AGENT_DESKTOP_KEY_SECOND' },
    { id: 'openai', kind: 'catalog', keyVar: 'OPENAI_API_KEY' },
    { id: 'anthropic', kind: 'catalog', keyVar: 'ANTHROPIC_API_KEY' },
  ],
  defaultModel: 'local/brain',
};
const runner = vi.fn(async (req: { key?: string }) => (req.key === 'typed-key' ? ['x', 'y', 'z'] : ['brain']));
let onSave: ReturnType<typeof vi.fn<(next: ProviderSettings, keys: KeyChanges) => Promise<void>>>;

beforeEach(() => {
  onSave = vi.fn(async (_n: ProviderSettings, _k: KeyChanges) => {});
  runner.mockClear();
  useEndpointModels.setState({ lists: {}, runner });
  useAgents.setState({ app: { home: '/home', bridge: '/b', runtime: '/r' } });
  useSettings.setState({ settings: { ...DEFAULT_SETTINGS, ...settings } });
});
afterEach(cleanup);

describe('Providers screen', () => {
  test('lists providers with kind and key state', async () => {
    render(<Providers settings={settings} savedKeys={new Set(['DOCKER_AGENT_DESKTOP_KEY_LOCAL'])} onSave={onSave} />);
    const row = (n: string) => screen.getByLabelText(`Provider ${n}`).textContent;
    expect(row('Local')).toContain('custom endpoint');
    expect(row('Local')).toContain('key saved');
    expect(row('Local')).toContain('default model');
    expect(row('Second')).toContain('no key');
    await waitFor(() => expect(row('openai')).toContain('key from environment'));
  });
  test('Remove asks, then saves without the provider and removes its key line', async () => {
    render(<><Providers settings={settings} savedKeys={new Set()} onSave={onSave} /><ConfirmHost /></>);
    fireEvent.click(screen.getByLabelText('Remove Second'));
    fireEvent.click(await screen.findByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(onSave).toHaveBeenCalledWith({ providers: [settings.providers[0], settings.providers[2], settings.providers[3]], defaultModel: 'local/brain' }, { set: [], remove: ['DOCKER_AGENT_DESKTOP_KEY_SECOND'] }));
  });
  test("the default model's provider cannot be removed", async () => {
    render(<Providers settings={settings} savedKeys={new Set()} onSave={onSave} />);
    fireEvent.click(screen.getByLabelText('Remove Local'));
    expect((await screen.findByRole('alert')).textContent).toMatch(/Choose another default model first/);
    expect(onSave).not.toHaveBeenCalled();
  });
  test('Add provider: a custom endpoint with Test (typed key on stdin), saved with its own key variable', async () => {
    render(<Providers settings={settings} savedKeys={new Set()} onSave={onSave} />);
    fireEvent.click(screen.getByText('Add provider'));
    fireEvent.click(screen.getByRole('button', { name: 'Choose Custom endpoint' }));
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'GPU box' } });
    fireEvent.change(screen.getByLabelText('Base URL'), { target: { value: 'http://gpu:8000/v1' } });
    fireEvent.change(screen.getByLabelText(/API key/), { target: { value: 'typed-key' } });
    fireEvent.click(screen.getByLabelText('Test'));
    expect((await screen.findByText('Found 3 models.')).textContent).toBe('Found 3 models.');
    expect(runner).toHaveBeenCalledWith({ baseUrl: 'http://gpu:8000/v1', keyVar: null, envFile: expect.stringMatching(/home[\\/]\.env$/), key: 'typed-key' });
    fireEvent.click(screen.getByText('Save'));
    await waitFor(() => expect(onSave).toHaveBeenCalled());
    const [next, keys] = onSave.mock.calls[0]!;
    expect(next.providers.at(-1)).toEqual({ id: 'gpu-box', kind: 'custom', label: 'GPU box', baseUrl: 'http://gpu:8000/v1', keyVar: 'DOCKER_AGENT_DESKTOP_KEY_GPU_BOX' });
    expect(next.defaultModel).toBe('local/brain');
    expect(keys).toEqual({ set: [{ name: 'DOCKER_AGENT_DESKTOP_KEY_GPU_BOX', value: 'typed-key' }], remove: [] });
  });
  test('Default model: chosen from all providers\' models', async () => {
    render(<Providers settings={settings} savedKeys={new Set()} onSave={onSave} />);
    fireEvent.click(screen.getByLabelText('Default model'));
    fireEvent.click(await screen.findByText('anthropic/claude-sonnet-5'));
    await waitFor(() => expect(onSave).toHaveBeenCalledWith({ ...settings, defaultModel: 'anthropic/claude-sonnet-5' }, { set: [], remove: [] }));
  });
  test('first run: the add form alone, with the default model field', async () => {
    const empty = { providers: [], defaultModel: null };
    render(<Providers settings={empty} savedKeys={new Set()} onSave={onSave} />);
    expect(screen.getByText('Choose a model provider')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Choose Custom endpoint' }));
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Local' } });
    fireEvent.change(screen.getByLabelText('Base URL'), { target: { value: 'http://h/v1' } });
    fireEvent.change(screen.getByLabelText('Default model'), { target: { value: 'brain' } });
    fireEvent.click(screen.getByText('Save'));
    await waitFor(() => expect(onSave).toHaveBeenCalledWith({ providers: [{ id: 'local', kind: 'custom', label: 'Local', baseUrl: 'http://h/v1', keyVar: null }], defaultModel: 'local/brain' }, { set: [], remove: [] }));
  });
  test('custom endpoint: the name starts filled in and example hints are marked "e.g." (GUI check 2026-12-09: a grey "Local" looked filled, then Save asked for a name)', async () => {
    render(<Providers settings={{ providers: [], defaultModel: null }} savedKeys={new Set()} onSave={onSave} />);
    fireEvent.click(screen.getByRole('button', { name: 'Choose Custom endpoint' }));
    expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('Local');
    expect((screen.getByLabelText('Base URL') as HTMLInputElement).placeholder).toMatch(/^e\.g\. /);
    expect((screen.getByLabelText('Default model') as HTMLInputElement).placeholder).toMatch(/^e\.g\. /);
    fireEvent.change(screen.getByLabelText('Base URL'), { target: { value: 'http://h/v1' } });
    fireEvent.change(screen.getByLabelText('Default model'), { target: { value: 'brain' } });
    fireEvent.click(screen.getByText('Save'));
    await waitFor(() => expect(onSave).toHaveBeenCalledWith({ providers: [{ id: 'local', kind: 'custom', label: 'Local', baseUrl: 'http://h/v1', keyVar: null }], defaultModel: 'local/brain' }, { set: [], remove: [] }));
  });
});

describe('Providers screen with the Docker Agent CLI configuration on (KDE check finding 2026-12-09)', () => {
  test('no provider here: the list view with the other settings, not the first-run gallery', () => {
    render(<Providers settings={{ providers: [], defaultModel: null }} savedKeys={new Set()} onSave={onSave} cliConfig onCancel={() => {}} more={<p>Background service section</p>} />);
    expect(screen.queryByRole('heading', { name: 'Choose a model provider' })).toBeNull();
    expect(screen.getByText('No providers set up here.')).toBeTruthy();
    expect(screen.getByText(/Not used while the Docker Agent CLI configuration is on/)).toBeTruthy();
    expect(screen.getByText('Background service section')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Add provider' })).toBeTruthy();
  });
  test('off and no provider: the first-run gallery as before', () => {
    render(<Providers settings={{ providers: [], defaultModel: null }} savedKeys={new Set()} onSave={onSave} more={<p>Background service section</p>} />);
    expect(screen.getByRole('heading', { name: 'Choose a model provider' })).toBeTruthy();
    expect(screen.queryByText('Background service section')).toBeNull();
  });
});
