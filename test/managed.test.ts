// The managed (background) service on the client side: ManagedApi (submit with a client key, follow,
// cancel), TurnController.attach (replay once, no submission), ManagedSupervisor (attach, launch,
// detach, explicit shutdown) and the Runs view grouping. The service itself is tested in Go
// (bridge/managed) and end to end in test/integration/managed.test.ts.
import { describe, expect, it } from 'vitest';
import { ManagedApi, isActiveRun, type ManagedRun } from '../src/client/managed.ts';
import { PlatformError, type HttpRequest, type HttpResponse, type HttpStream, type Transport } from '../src/client/transport.ts';
import { TurnController } from '../src/client/turn.ts';
import { ManagedSupervisor, endpointFileOf, type ManagedDeps } from '../src/runtime/managed-supervisor.ts';
import { runErrorText, runGroup } from '../src/ui/RunsScreen.tsx';

Object.assign(globalThis, { NL_OS: 'Linux' });

const enc = new TextEncoder();
const sse = (o: Record<string, unknown>) => `data: ${JSON.stringify({ timestamp: 't', ...o })}\n\n`;
const json = (status: number, v: unknown): HttpResponse => ({ status, statusText: '', headers: { 'content-type': 'application/json' }, body: enc.encode(JSON.stringify(v)) });

const run = (p: Partial<ManagedRun> = {}): ManagedRun => ({ id: 'a'.repeat(32), sessionId: 's1', agentId: 'assistant', state: 'running', created: '2026-12-09T10:00:00Z', updated: '2026-12-09T10:00:00Z', baseMessages: 2, bytes: 0, ...p });

/** An in-memory service: answers the run API, records requests, streams a journal. */
function fakeService(opts: { journal?: string[]; failFirstSubmit?: boolean; cancelStatus?: number; record?: ManagedRun } = {}) {
  const requests: HttpRequest[] = [];
  const submitted: Record<string, unknown>[] = [];
  let failed = false;
  const transport: Transport = {
    async request(req) {
      requests.push(req);
      if (req.method === 'POST' && req.path === '/desktop/v1/runs') {
        const body = JSON.parse(req.body!);
        submitted.push(body);
        if (opts.failFirstSubmit && !failed) {
          failed = true;
          throw new PlatformError('connect_failed', 'connection reset');
        }
        return json(submitted.length > 1 ? 200 : 202, run({ clientKey: body.clientKey }));
      }
      if (req.method === 'POST' && req.path.endsWith('/cancel')) return json(opts.cancelStatus ?? 202, run({ state: 'cancelling' }));
      if (req.path === '/desktop/v1/service') return json(200, { pid: 7, runtimePid: 8, started: 'x', version: 'v', sessionDb: '/home/p/sessions.db', activeRuns: 1 });
      if (req.path.startsWith('/desktop/v1/runs?session=')) return json(200, [run()]);
      if (req.method === 'GET' && req.path === `/desktop/v1/runs/${'a'.repeat(32)}`) return json(200, opts.record ?? run());
      return json(404, {});
    },
    async stream(req): Promise<HttpStream> {
      requests.push(req);
      const chunks = opts.journal ?? [];
      let settle!: (e: Awaited<HttpStream['done']>) => void;
      const done = new Promise<Awaited<HttpStream['done']>>((r) => (settle = r));
      return {
        status: 200, statusText: 'OK', headers: { 'content-type': 'text/event-stream' },
        body: (async function* () {
          for (const c of chunks) yield enc.encode(c);
          settle({ kind: 'eof' });
        })(),
        async cancel() { settle({ kind: 'cancelled' }); },
        done,
      };
    },
  };
  return { api: new ManagedApi(transport), requests, submitted };
}

describe('ManagedApi', () => {
  it('submits through the run API with a client key and follows the journal; never opens a raw run stream', async () => {
    const svc = fakeService({ journal: [sse({ type: 'stream_started', session_id: 's1' }), sse({ type: 'stream_stopped', session_id: 's1' })] });
    const h = await svc.api.run('s1', { agentId: 'assistant', messages: [{ role: 'user', content: 'hi' }] });
    const types: string[] = [];
    for await (const e of h.events) types.push(e.type);
    expect(types).toEqual(['stream_started', 'stream_stopped']);
    expect(svc.submitted).toHaveLength(1);
    expect(svc.submitted[0]).toMatchObject({ sessionId: 's1', agentId: 'assistant', messages: [{ role: 'user', content: 'hi' }] });
    expect(String(svc.submitted[0]!.clientKey)).toMatch(/^[a-zA-Z0-9_.-]{8,128}$/);
    expect(svc.requests.some((r) => r.path.startsWith('/api/sessions/') && r.path.includes('/agent/'))).toBe(false);
    expect(svc.requests.at(-1)!.path).toBe(`/desktop/v1/runs/${'a'.repeat(32)}/events?follow=1`);
  });

  it('asks again with the same key when the answer was lost (no second run)', async () => {
    const svc = fakeService({ failFirstSubmit: true });
    await svc.api.run('s1', { agentId: 'assistant', messages: [{ role: 'user', content: 'hi' }] });
    expect(svc.submitted).toHaveLength(2);
    expect(svc.submitted[0]!.clientKey).toBe(svc.submitted[1]!.clientKey);
  });

  it('cancel asks the service to stop the run (closing the stream would only detach)', async () => {
    const svc = fakeService();
    const h = await svc.api.run('s1', { agentId: 'assistant', messages: [] });
    await h.cancel();
    expect(svc.requests.at(-1)).toMatchObject({ method: 'POST', path: `/desktop/v1/runs/${'a'.repeat(32)}/cancel` });
  });

  it('a run docker-agent refused (empty journal, failed record) ends with docker-agent\'s answer', async () => {
    const svc = fakeService({ record: run({ state: 'failed', error: 'docker-agent refused the run: 500: Could not initialize the auto-selected model' }) });
    const h = await svc.api.run('s1', { agentId: 'assistant', messages: [{ role: 'user', content: 'hi' }] });
    for await (const _ of h.events) { /* none */ }
    expect((await h.done).end).toEqual({ kind: 'transport-error', code: null, message: 'docker-agent refused the run: 500: Could not initialize the auto-selected model' });
    (svc.api as unknown as { getStatus: () => Promise<{ streaming: boolean }> }).getStatus = async () => ({ streaming: false });
    const turn = new TurnController(svc.api, 's1');
    await turn.start({ agentId: 'assistant', messages: [{ role: 'user', content: 'hi' }] }).catch(() => {});
    await turn.finished;
    expect(JSON.stringify(turn.state.items)).toContain('Could not initialize the auto-selected model');
  });

  it('a followed run that streamed events keeps its own ending (no lookup)', async () => {
    const svc = fakeService({ journal: [sse({ type: 'stream_started', session_id: 's1' })], record: run({ state: 'failed', error: 'x' }) });
    const h = await svc.api.follow(run());
    for await (const _ of h.events) { /* one */ }
    expect((await h.done).end).toEqual({ kind: 'eof' });
    expect(svc.requests.some((r) => r.method === 'GET' && r.path === `/desktop/v1/runs/${'a'.repeat(32)}`)).toBe(false);
  });
});

describe('TurnController.attach', () => {
  it('replays the journal once into a fresh state and submits nothing', async () => {
    const S = 's1';
    const svc = fakeService({
      journal: [
        sse({ type: 'stream_started', session_id: S }),
        sse({ type: 'user_message', session_id: S, message: 'do the task' }),
        // An SSE event split across chunks is joined by the parser.
        sse({ type: 'agent_choice', session_id: S, content: 'working ' }).slice(0, 20),
        sse({ type: 'agent_choice', session_id: S, content: 'working ' }).slice(20),
        sse({ type: 'agent_choice', session_id: S, content: 'done' }),
        sse({ type: 'stream_stopped', session_id: S }),
      ],
    });
    let status = { streaming: false };
    (svc.api as unknown as { getStatus: () => Promise<typeof status> }).getStatus = async () => status;
    const turn = new TurnController(svc.api, S);
    await turn.attach(() => svc.api.follow(run()));
    await turn.finished;
    expect(turn.state.status).toBe('finished');
    const users = turn.state.items.filter((i) => i.kind === 'user');
    expect(users).toHaveLength(1);
    const text = turn.state.items.filter((i) => i.kind === 'assistant').map((i) => (i as { text: string }).text).join('');
    expect(text).toBe('working done');
    expect(svc.submitted).toHaveLength(0);
    status = { streaming: false };
  });

  it('an attach that cannot open reports the error and ends', async () => {
    const svc = fakeService();
    (svc.api as unknown as { getStatus: () => Promise<{ streaming: boolean }> }).getStatus = async () => ({ streaming: false });
    const turn = new TurnController(svc.api, 's1');
    await expect(turn.attach(async () => { throw new Error('gone'); })).rejects.toThrow('gone');
    expect(turn.active).toBe(false);
  });
});

describe('ManagedSupervisor', () => {
  const projectDir = '/home/p';
  const endpointText = JSON.stringify({ version: 1, url: 'http://127.0.0.1:4100', token: 'tok', pid: 7 });
  function deps(o: { files?: Record<string, string>; launchLine?: string; onLaunch?: (files: Record<string, string>) => void; shutdownState?: string; differs?: string[]; activeRuns?: number } = {}) {
    const files: Record<string, string> = { ...(o.files ?? {}) };
    const calls = { launch: 0, launchedWith: '', shutdown: [] as boolean[], logs: [] as string[], compared: [] as Record<string, unknown>[] };
    const d: ManagedDeps = {
      async launch(line) {
        calls.launch++;
        calls.launchedWith = line;
        o.onLaunch?.(files);
        return o.launchLine ?? '{"event":"ready","attached":false,"detached":true,"pid":7}';
      },
      readText: async (p) => files[p]!,
      exists: async (p) => p in files,
      api: () => ({
        serviceInfo: async () => {
          if (!files[endpointFileOf(projectDir)]) throw new Error('down');
          return { pid: 7, runtimePid: 8, started: 's', version: 'v', sessionDb: '/home/p/sessions.db', activeRuns: 0 };
        },
        configDiffers: async (c: Record<string, unknown>) => {
          calls.compared.push(c);
          return { differs: o.differs ?? [], activeRuns: o.activeRuns ?? 0 };
        },
        shutdownService: async (force: boolean) => {
          calls.shutdown.push(force);
          if ((o.shutdownState ?? 'stopping') === 'stopping') delete files[endpointFileOf(projectDir)];
          return { state: o.shutdownState ?? 'stopping', message: 'open runs' };
        },
      }) as never,
      log: async (m) => void calls.logs.push(m),
      sleep: async () => {},
    };
    return { d, calls, files };
  }
  const make = (d: ManagedDeps, launch = true) => new ManagedSupervisor({ projectDir, launch, deps: d, config: async () => ({ sessionDb: '/home/p/sessions.db', allowedOrigin: 'http://127.0.0.1:1', hostPid: 99 }) });

  it('attaches to a service that answers, without launching', async () => {
    const { d, calls } = deps({ files: { [endpointFileOf(projectDir)]: endpointText } });
    const sv = make(d);
    await sv.start();
    expect(sv.state).toBe('running');
    expect(sv.endpoint).toEqual({ baseUrl: 'http://127.0.0.1:4100', token: 'tok', managed: true });
    expect(calls.launch).toBe(0);
    expect(sv.launched).toBe(false);
    await sv.stop();
  });


  it('attach compares the configuration; a service with older settings and no runs is restarted', async () => {
    const same = deps({ files: { [endpointFileOf(projectDir)]: endpointText } });
    await make(same.d).start();
    expect(same.calls.compared[0]).toMatchObject({ sessionDb: '/home/p/sessions.db', allowedOrigin: 'loopback', hostPid: 0 });
    expect(same.calls.shutdown).toEqual([]);
    expect(same.calls.launch).toBe(0);

    const stale = deps({ files: { [endpointFileOf(projectDir)]: endpointText }, differs: ['configDir', 'env'], onLaunch: (f) => (f[endpointFileOf(projectDir)] = endpointText) });
    const sv = make(stale.d);
    await sv.start();
    expect(stale.calls.shutdown).toEqual([false]);
    expect(stale.calls.launch).toBe(1);
    expect(sv.state).toBe('running');
    expect(sv.launched).toBe(true);
    expect(stale.calls.logs).toContain('service: restarting pid=7 for changed settings (configDir, env)');
  });

  it('a service with older settings and open runs is kept (its runs are not stopped)', async () => {
    const busy = deps({ files: { [endpointFileOf(projectDir)]: endpointText }, differs: ['env'], activeRuns: 2 });
    const sv = make(busy.d);
    await sv.start();
    expect(busy.calls.shutdown).toEqual([]);
    expect(busy.calls.launch).toBe(0);
    expect(sv.state).toBe('running');
    expect(busy.calls.logs).toContain('service: runs with older settings (env); kept until its 2 open run(s) end');
  });

  it('a service of an older version (no compare route) and no runs is restarted', async () => {
    const old = deps({ files: { [endpointFileOf(projectDir)]: endpointText }, onLaunch: (f) => (f[endpointFileOf(projectDir)] = endpointText) });
    const api = old.d.api;
    old.d.api = (e) => ({ ...(api(e) as object), configDiffers: async () => { throw Object.assign(new Error('404 page not found'), { status: 404 }); } }) as never;
    await make(old.d).start();
    expect(old.calls.shutdown).toEqual([false]);
    expect(old.calls.launch).toBe(1);
    expect(old.calls.logs).toContain('service: restarting pid=7 for changed settings (service version)');
  });

  it('attach-only windows never restart a service', async () => {
    const ro = deps({ files: { [endpointFileOf(projectDir)]: endpointText }, differs: ['configDir'] });
    await make(ro.d, false).start();
    expect(ro.calls.compared).toEqual([]);
    expect(ro.calls.shutdown).toEqual([]);
  });

  it('launches when none answers; the config allows loopback windows and names no host pid', async () => {
    const { d, calls } = deps({ onLaunch: (f) => (f[endpointFileOf(projectDir)] = endpointText) });
    const sv = make(d);
    await sv.start();
    expect(calls.launch).toBe(1);
    expect(JSON.parse(calls.launchedWith)).toMatchObject({ allowedOrigin: 'loopback', hostPid: 0, sessionDb: '/home/p/sessions.db' });
    expect(sv.launched).toBe(true);
    await sv.stop();
  });

  it('a stale endpoint file is not trusted', async () => {
    const { d, calls } = deps({ files: { [endpointFileOf(projectDir)]: '{"version":1,"url":"http://evil.test:1","token":"t"}' }, onLaunch: (f) => (f[endpointFileOf(projectDir)] = endpointText) });
    await make(d).start();
    expect(calls.launch).toBe(1);
  });

  it('attach-only mode does not start a service', async () => {
    const { d, calls } = deps();
    await expect(make(d, false).start()).rejects.toThrow(/No background service/);
    expect(calls.launch).toBe(0);
  });

  it('reports the launcher error', async () => {
    const { d } = deps({ launchLine: '{"event":"error","message":"managed-launch: the service stopped during startup: s.db is already in use by a desktop window"}' });
    const sv = make(d);
    await expect(sv.start()).rejects.toThrow(/already in use by a desktop window/);
    expect(sv.state).toBe('failed');
  });

  it('stop() detaches: the service is not asked to shut down', async () => {
    const { d, calls, files } = deps({ files: { [endpointFileOf(projectDir)]: endpointText } });
    const sv = make(d);
    await sv.start();
    await sv.stop();
    expect(calls.shutdown).toEqual([]);
    expect(files[endpointFileOf(projectDir)]).toBeDefined();
  });

  it('shutdown() stops it and waits for the endpoint file to go; a refusal keeps it running', async () => {
    const ok = deps({ files: { [endpointFileOf(projectDir)]: endpointText } });
    const sv = make(ok.d);
    await sv.start();
    await sv.shutdown(true);
    expect(ok.calls.shutdown).toEqual([true]);
    expect(sv.state).toBe('stopped');

    const no = deps({ files: { [endpointFileOf(projectDir)]: endpointText }, shutdownState: 'running' });
    const sv2 = make(no.d);
    await sv2.start();
    await expect(sv2.shutdown(false)).rejects.toThrow('open runs');
    expect(sv2.state).toBe('running');
    await sv2.stop();
  });

  it('discard() after a failed start stops only a service this window launched', async () => {
    const attached = deps({ files: { [endpointFileOf(projectDir)]: endpointText } });
    const a = make(attached.d);
    await a.start();
    await a.discard();
    expect(attached.calls.shutdown).toEqual([]);
    const launched = deps({ onLaunch: (f) => (f[endpointFileOf(projectDir)] = endpointText) });
    const b = make(launched.d);
    await b.start();
    await b.discard();
    expect(launched.calls.shutdown).toEqual([false]);
  });
});

describe('Runs view grouping', () => {
  it('maps every state to one filter and only open states count as active', () => {
    expect(['running', 'cancelling'].map((s) => runGroup({ state: s as never }))).toEqual(['active', 'active']);
    expect(runGroup({ state: 'waiting' })).toBe('waiting');
    expect(runGroup({ state: 'completed' })).toBe('completed');
    expect(runGroup({ state: 'failed' })).toBe('failed');
    expect(['cancelled', 'interrupted'].map((s) => runGroup({ state: s as never }))).toEqual(['interrupted', 'interrupted']);
    expect(['running', 'waiting', 'cancelling'].every((s) => isActiveRun({ state: s as never }))).toBe(true);
    expect(['completed', 'failed', 'cancelled', 'interrupted'].some((s) => isActiveRun({ state: s as never }))).toBe(false);
  });
});

describe('runErrorText', () => {
  it("shows docker-agent's message from a refused run's JSON answer", () => {
    const raw = 'docker-agent refused the run: 500 Internal Server Error: {"message":"failed to run session: load \\"assistant\\": No model is currently available.\\n\\nTo fix this"}';
    expect(runErrorText(raw)).toBe('docker-agent refused the run: 500 Internal Server Error: failed to run session: load "assistant": No model is currently available.\n\nTo fix this');
  });
  it('leaves other errors as they are', () => {
    expect(runErrorText('Stopped on request; docker-agent reports the session idle.')).toBe('Stopped on request; docker-agent reports the session idle.');
    expect(runErrorText('x: {"message": broken')).toBe('x: {"message": broken');
  });
});
