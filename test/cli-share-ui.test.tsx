// @vitest-environment jsdom
// Settings, "Set up the command line too": what it shows and that it saves through onSave.
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';

vi.mock('@neutralinojs/lib', () => {
  const fail = new Proxy({}, { get: () => async () => { throw new Error('no native host in tests'); } });
  return { filesystem: fail, os: fail, app: fail, events: fail, init: () => {}, window: fail, computer: fail, clipboard: fail };
});

import { DEFAULT_SETTINGS, useSettings } from '../src/stores/settings.ts';
import { CliShare } from '../src/ui/setup/CliShare.tsx';

const STATUS = { on: true, program: '/home/u/.docker/cli-plugins/docker-agent', version: 'v1.171.0', note: null, agents: ['audit', 'team'], kept: ['provider gw'], configDir: '/home/u/.config/cagent' };

afterEach(() => {
  cleanup();
  useSettings.setState({ settings: { ...DEFAULT_SETTINGS } });
});

test('shows the program, the command to try and what was left alone; turns off through onSave', async () => {
  let on = true;
  const onSave = vi.fn(async (v: boolean) => { on = v; useSettings.setState({ settings: { ...DEFAULT_SETTINGS, cliShare: v } }); });
  const status = async () => ({ ...STATUS, on });
  render(<CliShare status={status} onSave={onSave} />);
  await screen.findByText('docker agent run team');
  expect(document.body.textContent).toContain('/home/u/.docker/cli-plugins/docker-agent (v1.171.0)');
  expect(document.body.textContent).toContain('the command line has its own: provider gw.');
  const sw = screen.getByRole('switch', { name: 'Set up the command line too' });
  expect(sw.getAttribute('aria-checked')).toBe('true');
  fireEvent.click(sw);
  await vi.waitFor(() => expect(sw.getAttribute('aria-checked')).toBe('false'));
  expect(onSave).toHaveBeenCalledWith(false);
  expect(screen.queryByText('docker agent run team')).toBeNull();
});

test('says why the app uses its own copy, and shows a failed save', async () => {
  const status = async () => ({ ...STATUS, program: null, version: 'v1.168.1', note: 'The installed one was left as it is.', agents: [], kept: [] });
  render(<CliShare status={status} onSave={async () => { throw new Error('disk full'); }} />);
  await screen.findByText('The installed one was left as it is.');
  expect(document.body.textContent).toContain("the app's own copy (v1.168.1)");
  fireEvent.click(screen.getByRole('switch'));
  await screen.findByText('disk full');
});
