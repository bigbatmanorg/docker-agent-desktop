// Roadmap 0.5 milestone 1: the endpoint's model list, kept per window and refreshed on demand.
import { beforeEach, describe, expect, test, vi } from 'vitest';
vi.mock('@neutralinojs/lib', () => {
  const fail = new Proxy({}, { get: () => async () => { throw new Error('no native host in tests'); } });
  return { filesystem: fail, os: fail, app: fail, events: fail, init: () => {}, window: fail, computer: fail, clipboard: fail };
});
import { endpointKey, endpointRequests, useEndpointModels, type EndpointRequest } from '../src/runtime/endpoint-models.ts';

const req: EndpointRequest = { baseUrl: 'http://h:1/v1/', keyVar: null, envFile: '/home/.env' };

beforeEach(() => useEndpointModels.setState({ lists: {}, runner: null }));

describe('endpointRequests', () => {
  test('one per custom endpoint and per listable catalog provider; the key variable as saved', () => {
    const s = {
      providers: [
        { id: 'anthropic', kind: 'catalog' as const, keyVar: 'ANTHROPIC_API_KEY' },
        { id: 'a', kind: 'custom' as const, label: 'A', baseUrl: 'http://x/v1', keyVar: 'DOCKER_AGENT_DESKTOP_KEY_A' },
        { id: 'b', kind: 'custom' as const, label: 'B', baseUrl: 'http://y/v1', keyVar: null },
      ],
      defaultModel: 'a/m',
    };
    expect(endpointRequests(s, null)).toEqual([]);
    const r = endpointRequests(s, '/h');
    expect(r.map((x) => [x.provider.id, x.req.baseUrl, x.req.keyVar, x.req.api])).toEqual([
      ['anthropic', 'https://api.anthropic.com', 'ANTHROPIC_API_KEY', 'anthropic'], ['a', 'http://x/v1', 'DOCKER_AGENT_DESKTOP_KEY_A', undefined], ['b', 'http://y/v1', null, undefined],
    ]);
    expect(r[1]!.req.envFile.replace(/\\/g, '/')).toBe('/h/.env');
  });
});

describe('useEndpointModels', () => {
  test('lists once, keeps the list, and lists again on refresh', async () => {
    const runner = vi.fn(async () => ['a', 'b']);
    useEndpointModels.getState().setRunner(runner);
    await useEndpointModels.getState().load(req);
    await useEndpointModels.getState().load(req);
    expect(runner).toHaveBeenCalledTimes(1);
    expect(useEndpointModels.getState().lists[endpointKey(req)]).toEqual({ ids: ['a', 'b'], error: null, loading: false });
    runner.mockResolvedValueOnce(['c']);
    await useEndpointModels.getState().load(req, true);
    expect(runner).toHaveBeenCalledTimes(2);
    expect(useEndpointModels.getState().lists[endpointKey(req)]?.ids).toEqual(['c']);
  });
  test('two loads at the same time run the helper once', async () => {
    let release!: () => void;
    const runner = vi.fn(() => new Promise<string[]>((r) => (release = () => r(['x']))));
    useEndpointModels.getState().setRunner(runner);
    const a = useEndpointModels.getState().load(req);
    const b = useEndpointModels.getState().load(req, true);
    expect(useEndpointModels.getState().lists[endpointKey(req)]?.loading).toBe(true);
    release();
    await Promise.all([a, b]);
    expect(runner).toHaveBeenCalledTimes(1);
  });
  test('an error is kept with its message and the next load tries again', async () => {
    const runner = vi.fn(async (): Promise<string[]> => { throw new Error('http://h:1/v1/models answered 401 Unauthorized'); });
    useEndpointModels.getState().setRunner(runner);
    await useEndpointModels.getState().load(req);
    expect(useEndpointModels.getState().lists[endpointKey(req)]).toEqual({ ids: null, error: 'http://h:1/v1/models answered 401 Unauthorized', loading: false });
    runner.mockResolvedValueOnce(['m']);
    await useEndpointModels.getState().load(req);
    expect(useEndpointModels.getState().lists[endpointKey(req)]?.ids).toEqual(['m']);
  });
  test('a different key variable is a different list', () => {
    expect(endpointKey(req)).toBe(endpointKey({ ...req, baseUrl: 'http://h:1/v1' }));
    expect(endpointKey(req)).not.toBe(endpointKey({ ...req, keyVar: 'K' }));
  });
});
