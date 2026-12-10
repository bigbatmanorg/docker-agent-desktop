// @vitest-environment jsdom
// Roadmap 0.8 milestone 19: Settings, Web search — the address check, Test and Save.
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
vi.mock('@neutralinojs/lib', () => {
  const fail = new Proxy({}, { get: () => async () => { throw new Error('no native host in tests'); } });
  return { filesystem: fail, os: fail, app: fail, events: fail, init: () => {}, window: fail, computer: fail, clipboard: fail };
});
const ops = vi.hoisted(() => ({ searchTest: vi.fn() }));
vi.mock('../src/runtime/agent-ops.ts', async (orig) => ({ ...(await orig<typeof import('../src/runtime/agent-ops.ts')>()), ...ops }));
import { useAgents } from '../src/stores/agents.ts';
import { DEFAULT_SETTINGS, useSettings } from '../src/stores/settings.ts';
import { WebSearch } from '../src/ui/setup/WebSearch.tsx';

let onSave: ReturnType<typeof vi.fn<(url: string) => Promise<'done' | 'cancelled'>>>;
beforeEach(() => {
  useSettings.setState({ settings: { ...DEFAULT_SETTINGS, searchUrl: '' } });
  useAgents.setState({ app: { bridge: '/b/docker-agent-desktop-bridge', home: '/home' } as never });
  onSave = vi.fn(async () => 'done' as const);
  ops.searchTest.mockReset();
});
afterEach(cleanup);

const field = () => screen.getByLabelText('SearXNG address');

test('a bad address shows why and disables Test and Save', () => {
  render(<WebSearch onSave={onSave} />);
  fireEvent.change(field(), { target: { value: 'https://me:secret@h/' } });
  expect(screen.getByText(/must not contain a user name or password/)).toBeTruthy();
  expect((screen.getByRole('button', { name: 'Test' }) as HTMLButtonElement).disabled).toBe(true);
  expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true);
});

test('Test shows the result count, or the bridge error', async () => {
  render(<WebSearch onSave={onSave} />);
  fireEvent.change(field(), { target: { value: ' https://search.example.org ' } });
  ops.searchTest.mockResolvedValueOnce(12);
  fireEvent.click(screen.getByRole('button', { name: 'Test' }));
  await waitFor(() => expect(screen.getByRole('status').textContent).toBe('SearXNG answered with 12 results.'));
  expect(ops.searchTest).toHaveBeenCalledWith('/b/docker-agent-desktop-bridge', 'https://search.example.org');
  ops.searchTest.mockRejectedValueOnce(new Error('SearXNG refused the JSON format (403): enable it by adding `json` to `search.formats`'));
  fireEvent.click(screen.getByRole('button', { name: 'Test' }));
  await waitFor(() => expect(screen.getByRole('status').textContent).toContain('search.formats'));
  expect(onSave).not.toHaveBeenCalled();
});

test('Save passes the trimmed address; empty turns search off', async () => {
  useSettings.setState({ settings: { ...DEFAULT_SETTINGS, searchUrl: 'https://old.example' } });
  render(<WebSearch onSave={onSave} />);
  expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true); // unchanged
  fireEvent.change(field(), { target: { value: '' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(screen.getByRole('status').textContent).toBe('Saved. Web search is off.'));
  expect(onSave).toHaveBeenCalledWith('');
});

test('a cancelled restart leaves no message', async () => {
  onSave.mockResolvedValueOnce('cancelled');
  render(<WebSearch onSave={onSave} />);
  fireEvent.change(field(), { target: { value: 'http://127.0.0.1:8888' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(onSave).toHaveBeenCalledWith('http://127.0.0.1:8888'));
  expect(screen.getByRole('status').textContent).toBe('');
});

test('in the Settings dialog the section sits in the providers list, above Close', async () => {
  const { Providers } = await import('../src/ui/setup/Providers.tsx');
  const settings = { providers: [{ id: 'openai', kind: 'catalog' as const, keyVar: 'OPENAI_API_KEY' }], defaultModel: 'openai/gpt-5' };
  render(<Providers settings={settings} savedKeys={new Set()} onSave={async () => {}} onCancel={() => {}} more={<WebSearch onSave={onSave} />} />);
  const section = screen.getByRole('region', { name: 'Web search' });
  const close = screen.getByRole('button', { name: 'Close' });
  expect(section.compareDocumentPosition(close) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});
