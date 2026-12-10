// @vitest-environment jsdom
// Fact check with the pinned @openuidev/react-lang and lang-core 1.2.0: how <Renderer> uses a
// function-map toolProvider. Chat blocks get no toolProvider, so the second test pins that a
// Query or Mutation in a reply calls nothing.
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Renderer } from '@openuidev/react-lang';
import { afterEach, expect, test, vi } from 'vitest';
import { appLibrary } from '../src/openui/components.tsx';
import { parseBlock } from '../src/client/openui-text.ts';

vi.mock('@neutralinojs/lib', () => {
  const fail = new Proxy({}, { get: () => async () => { throw new Error('no native host in tests'); } });
  return { filesystem: fail, os: fail, app: fail, events: fail, init: () => {}, window: fail, computer: fail, clipboard: fail };
});

const app = readFileSync(join(__dirname, 'fixtures', 'openui', 'app.openui'), 'utf8');
afterEach(cleanup);

test('the parser lists Query and Mutation statements with their tool names and intervals', () => {
  const r = parseBlock(app);
  expect(r.queryStatements.map((q) => [q.statementId, q.toolAST, q.refreshAST])).toEqual([['counts', { k: 'Str', v: 'text/word_count' }, { k: 'Num', v: 1 }]]);
  expect(r.mutationStatements.map((m) => [m.statementId, m.toolAST])).toEqual([['save', { k: 'Str', v: 'text/save_note' }]]);
});

test('Query runs without a click and again on its interval; Mutation runs on the click and @Run refetches', async () => {
  const calls: string[] = [];
  const tools = {
    'text/word_count': async (args: Record<string, unknown>) => {
      calls.push(`count ${JSON.stringify(args)}`);
      return { files: [{ path: 'a.md', words: 3 }, { path: 'b.md', words: 5 }] };
    },
    'text/save_note': async (args: Record<string, unknown>) => {
      calls.push(`save ${JSON.stringify(args)}`);
      return 'ok';
    },
  };
  render(<Renderer response={app} library={appLibrary} toolProvider={tools} />);
  await waitFor(() => expect(screen.getByText('Files: 2')).toBeTruthy());
  expect(screen.getByText('a.md')).toBeTruthy();
  expect(calls).toEqual(['count {"glob":"*.md"}']);
  // The 1 s interval calls again (no click).
  await waitFor(() => expect(calls.filter((c) => c.startsWith('count')).length).toBeGreaterThanOrEqual(2), { timeout: 3000 });
  expect(calls.some((c) => c.startsWith('save'))).toBe(false);
  const before = calls.length;
  fireEvent.click(screen.getByRole('button', { name: 'Save note' }));
  await waitFor(() => expect(calls.slice(before)).toContain('save {"text":"hello"}'));
  // @Run(counts) after the mutation fetches again.
  await waitFor(() => expect(calls.slice(calls.indexOf('save {"text":"hello"}')).some((c) => c.startsWith('count'))).toBe(true));
});

test('without a toolProvider nothing runs and the defaults show; a rejected call becomes an error on the block', async () => {
  const errors: unknown[] = [];
  const { unmount } = render(<Renderer response={app} library={appLibrary} />);
  expect(screen.getByText('Files: 0')).toBeTruthy();
  unmount();
  const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
  render(<Renderer response={app} library={appLibrary} toolProvider={{ 'text/word_count': async () => { throw new Error('boom'); } }} onError={(e) => errors.push(...e)} />);
  await waitFor(() => expect(errors.some((e) => (e as { message: string }).message === 'Query "text/word_count" failed: boom')).toBe(true));
  expect(screen.getByText('Files: 0')).toBeTruthy();
  spy.mockRestore();
});

test('an unlisted tool fails with tool-not-found naming the listed ones; a map is never treated as an MCP client', async () => {
  const errors: { code: string; message: string; hint?: string }[] = [];
  const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
  render(<Renderer response={app} library={appLibrary} toolProvider={{ 'web/web_search': async () => ({}) }} onError={(e) => errors.push(...(e as never[]))} />);
  await waitFor(() => expect(errors.find((e) => e.code === 'tool-not-found')).toBeTruthy());
  const e = errors.find((x) => x.code === 'tool-not-found')!;
  expect(e.message).toBe('Query tool "text/word_count" not found');
  expect(e.hint).toBe('Available tools: web/web_search');
  spy.mockRestore();
});
