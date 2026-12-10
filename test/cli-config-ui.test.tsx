// @vitest-environment jsdom
// Settings, "Use the Docker Agent CLI configuration": shown when the CLI folder has a config.yaml,
// shows its default model and providers, saves through onSave, and reports a refused save.
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';

vi.mock('@neutralinojs/lib', () => {
  const fail = new Proxy({}, { get: () => async () => { throw new Error('no native host in tests'); } });
  return { filesystem: fail, os: fail, app: fail, events: fail, init: () => {}, window: fail, computer: fail, clipboard: fail };
});

import type { CliConfigInfo } from '../src/runtime/cli-config.ts';
import { DEFAULT_SETTINGS, useSettings } from '../src/stores/settings.ts';
import { CliConfig } from '../src/ui/setup/CliConfig.tsx';

const FOUND: CliConfigInfo = { dir: '/home/u/.config/cagent', found: true, defaultModel: 'gw/model-high', providers: ['gw'], envFile: true, error: null };

afterEach(() => {
  cleanup();
  useSettings.setState({ settings: { ...DEFAULT_SETTINGS } });
});

test('hidden when the CLI has no configuration and it is off', async () => {
  const info = vi.fn(async () => ({ ...FOUND, found: false, defaultModel: null, providers: [], envFile: false }));
  const { container } = render(<CliConfig info={info} onSave={async () => {}} />);
  await waitFor(() => expect(info).toHaveBeenCalled());
  await waitFor(() => expect(container.textContent).toBe(''));
});

test('shows what will be used and turns on through onSave', async () => {
  useSettings.setState({ settings: { ...DEFAULT_SETTINGS } });
  const onSave = vi.fn(async (on: boolean) => { useSettings.setState({ settings: { ...DEFAULT_SETTINGS, cliConfig: on } }); });
  render(<CliConfig info={async () => FOUND} onSave={onSave} />);
  await screen.findByText(/Default model: gw\/model-high; providers: gw; \.env: present\./);
  const sw = screen.getByRole('switch', { name: 'Use the Docker Agent CLI configuration' });
  expect(sw.getAttribute('aria-checked')).toBe('false');
  fireEvent.click(sw);
  await screen.findByText('On. Runtimes use the Docker Agent CLI configuration.');
  expect(onSave).toHaveBeenCalledWith(true);
  expect(screen.getByRole('switch', { name: 'Use the Docker Agent CLI configuration' }).getAttribute('aria-checked')).toBe('true');
});

test('a refused save is shown and the setting stays off', async () => {
  render(<CliConfig info={async () => FOUND} onSave={async () => { throw new Error('Not saved: a turn is still running.'); }} />);
  await screen.findByText(/Default model/);
  fireEvent.click(screen.getByRole('switch', { name: 'Use the Docker Agent CLI configuration' }));
  await screen.findByText('Not saved: a turn is still running.');
  expect(useSettings.getState().settings.cliConfig).toBe(false);
});

test('on but the configuration is gone: says so and can be turned off', async () => {
  useSettings.setState({ settings: { ...DEFAULT_SETTINGS, cliConfig: true } });
  render(<CliConfig info={async () => ({ ...FOUND, found: false, defaultModel: null, providers: [], envFile: false })} onSave={async () => {}} />);
  await screen.findByText('No config.yaml in /home/u/.config/cagent. Runtimes start with docker-agent\'s built-in defaults.');
  expect((screen.getByRole('switch', { name: 'Use the Docker Agent CLI configuration' }) as HTMLButtonElement).disabled).toBe(false);
});
