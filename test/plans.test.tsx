// @vitest-environment jsdom
// 1.2 M4: the read-only plans browser. Fixture recorded from the pinned engine
// (`plans list|get --json`, and the stderr JSON of a missing plan).
import { readFileSync } from 'node:fs';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const REC = JSON.parse(readFileSync('test/fixtures/plans-v1.168.1.json', 'utf8')) as { list: unknown; get: unknown; not_found: { error: { code: string; message: string } } };
const calls: string[] = [];
let listAnswer: () => Promise<string> = async () => JSON.stringify(REC.list);
let getAnswer: (name: string) => Promise<string> = async () => JSON.stringify(REC.get);
vi.mock('../src/runtime/agent-ops.ts', async (orig) => ({
  ...(await orig<typeof import('../src/runtime/agent-ops.ts')>()),
  engineRun: async () => ({ runtime: '/r', configDir: '/c', dataDir: '/d', cacheDir: '/k', envFile: '', env: {}, dir: '/f' }),
  readPlans: async (_b: string, req: { action: string; name?: string; dataDir: string }) => {
    calls.push(req.action === 'get' ? `get ${req.name}` : `list ${req.dataDir}`);
    return req.action === 'get' ? getAnswer(req.name!) : listAnswer();
  },
}));
vi.mock('@neutralinojs/lib', () => {
  const fail = new Proxy({}, { get: () => async () => { throw new Error('no native host in tests'); } });
  return { filesystem: fail, os: fail, app: fail, events: fail, init: () => {}, window: fail, computer: fail, clipboard: fail };
});

import { RunState } from '../src/client/reducer.ts';
import { EventDecoder } from '../src/client/decode.ts';
import { parsePlan, parsePlanList, planErrorText } from '../src/runtime/plans.ts';
import { PLANS_REFRESH_MS, usePlans } from '../src/stores/plans.ts';
import { PlansNavItem, PlansPanel } from '../src/ui/agents/PlansPanel.tsx';

const control = { home: '/h', folder: '/f', projectDir: '/p', bridge: 'b', runtime: 'r', restart: async () => null } as never;
const fail = (code: string, message: string) => Object.assign(new Error(message), { reason: code });

beforeEach(() => {
  calls.length = 0;
  listAnswer = async () => JSON.stringify(REC.list);
  getAnswer = async () => JSON.stringify(REC.get);
  usePlans.setState({ list: null, error: null, loading: false, changes: 0, readAt: 0, loadedAt: 0 });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('plans parser', () => {
  test('the recorded list and plan', () => {
    expect(parsePlanList(JSON.stringify(REC.list))).toEqual([
      expect.objectContaining({ name: 'notes', title: '', status: null, version: 1, scope: 'shared' }),
      expect.objectContaining({ name: 'release', title: 'Release plan', status: 'in_progress', version: 2 }),
    ]);
    const p = parsePlan(JSON.stringify(REC.get));
    expect(p).toMatchObject({ name: 'release', version: 2 });
    expect(p.content).toContain('- [x] tests');
  });
  test('not JSON, another schema, no list, no plan, nameless entries', () => {
    expect(() => parsePlanList('Error: boom')).toThrow(/did not print JSON/);
    expect(() => parsePlanList('{"schema_version":"2","plans":[]}')).toThrow(/unknown schema version "2"/);
    expect(() => parsePlanList('{"schema_version":"1"}')).toThrow(/no list/);
    expect(() => parsePlan('{"schema_version":"1","plan":{}}')).toThrow(/no plan/);
    expect(parsePlanList('{"schema_version":"1","plans":[{"title":"x"},{"name":"a"}]}').map((p) => p.name)).toEqual(['a']);
  });
  test('error texts: not found, timeout, anything else as given', () => {
    expect(planErrorText({ reason: REC.not_found.error.code, message: REC.not_found.error.message })).toBe('Not found: shared plan "nope" not found. It may have been deleted; refresh the list.');
    expect(planErrorText({ reason: 'timeout', message: 'x' })).toMatch(/within 30 s/);
    expect(planErrorText({ reason: null, message: 'cannot open the plan store' })).toBe('cannot open the plan store');
  });
  test('the reducer counts plan_changed events', () => {
    const dec = new EventDecoder();
    const st = new RunState('r');
    st.apply(dec.decode({ event: 'message', data: JSON.stringify({ type: 'plan_changed', timestamp: 't', scope: 'shared', name: 'release', action: 'updated', version: 3 }), id: null, hasOwnId: false, retry: null }));
    expect(st.planChanges).toBe(1);
  });
});

describe('Plans page', () => {
  test('the nav item shows only with plans or an error, and reads the list from the runtime data folder', async () => {
    listAnswer = async () => '{"schema_version":"1","plans":[]}';
    const view = render(<PlansNavItem control={control} active={false} onClick={() => {}} />);
    await waitFor(() => expect(calls).toEqual(['list /d']));
    expect(screen.queryByRole('button')).toBeNull();
    act(() => usePlans.setState({ list: parsePlanList(JSON.stringify(REC.list)) }));
    expect(screen.getByRole('button').textContent).toBe('Plans (2)');
    act(() => usePlans.setState({ list: [], error: { reason: 'timeout', message: 'x' } }));
    expect(screen.getByRole('button').textContent).toBe('Plans (0)');
    view.unmount();
  });

  test('list, select, content as Markdown; a missing plan says so', async () => {
    render(<PlansPanel control={control} />);
    act(() => void usePlans.getState().load(async () => JSON.stringify(REC.list)));
    const list = await screen.findByRole('list', { name: 'Plan list' });
    expect(within(list).getByRole('button', { name: 'Plan release' }).textContent).toMatch(/Release plan.*release.*in progress.*v2/);
    fireEvent.click(within(list).getByRole('button', { name: 'Plan release' }));
    const content = await screen.findByRole('region', { name: 'Plan content release' });
    await waitFor(() => expect(within(content).getByRole('heading', { name: 'Release' })).toBeTruthy());
    expect(within(content).getAllByRole('checkbox')).toHaveLength(2);
    getAnswer = async () => { throw fail('not_found', REC.not_found.error.message); };
    fireEvent.click(within(list).getByRole('button', { name: 'Plan notes' }));
    expect((await screen.findByRole('alert', { name: 'Plan could not be read' })).textContent).toContain('Not found: shared plan "nope" not found');
  });

  test('a list error is shown as an error, not as an empty list', async () => {
    listAnswer = async () => { throw fail('', 'cannot open the plan store: permission denied'); };
    render(<PlansPanel control={control} />);
    await act(async () => usePlans.getState().load(listAnswer));
    expect(screen.getByRole('alert', { name: 'Plans could not be read' }).textContent).toContain('permission denied');
    expect(screen.queryByText(/No plans yet/)).toBeNull();
  });

  test('a plan_changed reads the list again, at most once per few seconds, and the open plan when its version changed', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    render(<PlansPanel control={control} />);
    await act(async () => usePlans.getState().load(async () => JSON.stringify(REC.list)));
    fireEvent.click(screen.getByRole('button', { name: 'Plan release' }));
    await waitFor(() => expect(calls).toContain('get release'));
    calls.length = 0;
    const bumped = JSON.parse(JSON.stringify(REC.list)) as { plans: { name: string; version: number }[] };
    bumped.plans.find((p) => p.name === 'release')!.version = 3;
    listAnswer = async () => JSON.stringify(bumped);
    act(() => { usePlans.getState().markChanged(); usePlans.getState().markChanged(); });
    expect(calls).toEqual([]);
    await act(async () => { await vi.advanceTimersByTimeAsync(PLANS_REFRESH_MS + 50); });
    await waitFor(() => expect(calls).toEqual(['list /d', 'get release']));
    expect(screen.getByRole('button', { name: 'Plan release' }).textContent).toContain('v3');
  });
});
