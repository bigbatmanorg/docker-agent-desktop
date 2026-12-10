// The managed (background) service end to end (docs/COMPLETION.md P1, docs/ACCEPTANCE.md "Service"):
// the real helper started with `managed-launch`, the real docker-agent, the mock model. A "window" is
// a ManagedApi client; closing it drops its stream. Checked: the run goes on without any client, an
// approval waits while no client is attached, a new client attaches to the same run and sees every
// event once, the prompt is never submitted twice, cancellation after reconnecting is verified
// against docker-agent, a service restart marks an open run interrupted and does not resubmit it.
import { spawn } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DockerAgentApi } from '../../src/client/api.ts';
import { historyToItems } from '../../src/client/history.ts';
import { ManagedApi, isActiveRun, type ManagedRun } from '../../src/client/managed.ts';
import { fetchTransport } from '../../src/client/transport.ts';
import { TurnController } from '../../src/client/turn.ts';
import { haveRuntime, waitFor } from './harness.ts';
import { startMockModelServer, type MockModelServer } from './mock-model-server.ts';

const AGENT = 'mock';

interface Service { root: string; home: string; project: string; projectDir: string; config: Record<string, unknown> }

function launch(config: Record<string, unknown>): Promise<Record<string, unknown>> {
  return new Promise((ok, fail) => {
    const p = spawn(resolve(process.env.DOCKER_AGENT_DESKTOP_BRIDGE!), ['managed-launch'], { stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    p.stdout!.on('data', (d) => (out += String(d)));
    p.on('exit', () => {
      try {
        ok(JSON.parse(out.trim().split('\n')[0]!));
      } catch {
        fail(new Error(`managed-launch printed ${out}`));
      }
    });
    p.stdin!.end(JSON.stringify(config) + '\n');
  });
}

/** A new "window": reads the endpoint file like the desktop and makes a client. */
function client(s: Service): ManagedApi {
  const e = JSON.parse(readFileSync(join(s.projectDir, 'managed-endpoint.json'), 'utf8')) as { url: string; token: string };
  return new ManagedApi(fetchTransport({ baseUrl: e.url, token: e.token }, { streamWith: 'fetch' }));
}

async function waitRun(api: ManagedApi, id: string, pred: (r: ManagedRun) => boolean, ms = 30_000, what = 'run state'): Promise<ManagedRun> {
  const until = Date.now() + ms;
  for (;;) {
    const r = await api.getRun(id);
    if (pred(r)) return r;
    if (Date.now() > until) throw new Error(`timed out waiting for ${what}; state ${r.state} ${r.error ?? ''}`);
    await new Promise((res) => setTimeout(res, 100));
  }
}

const userTexts = (messages: unknown[] | null | undefined) =>
  (messages ?? []).map((m) => (m as { message?: { role?: string; content?: string } }).message).filter((m) => m?.role === 'user').map((m) => m!.content ?? '');

describe.skipIf(!haveRuntime)('managed service against docker-agent', () => {
  let model: MockModelServer;
  let s: Service;
  let pid = 0;

  beforeAll(async () => {
    model = await startMockModelServer();
    mkdirSync(resolve('.work'), { recursive: true });
    const root = mkdtempSync(join(resolve('.work'), 'it-managed-'));
    const home = join(root, 'home');
    const project = join(root, 'proj');
    const projectDir = join(home, 'projects', 'proj');
    const agentsDir = join(projectDir, 'agents-managed');
    const configDir = join(home, 'engine', 'config');
    for (const d of [project, agentsDir, configDir, join(home, 'engine', 'data'), join(home, 'engine', 'cache')]) mkdirSync(d, { recursive: true });
    cpSync(resolve('test/integration/fixtures/agents'), agentsDir, { recursive: true });
    writeFileSync(join(configDir, 'config.yaml'), `version: v1\nproviders:\n  endpoint:\n    api_type: openai_chatcompletions\n    base_url: ${JSON.stringify(model.url)}\n`);
    const config = {
      runtime: resolve(process.env.DOCKER_AGENT_DESKTOP_RUNTIME!), agentsDir, workingDir: project, sessionDb: join(projectDir, 'sessions.db'), configDir,
      dataDir: join(home, 'engine', 'data'), cacheDir: join(home, 'engine', 'cache'), envFile: '',
      env: { DOCKER_AGENT_DEFAULT_MODEL: 'endpoint/mock-model' }, allowedOrigin: 'loopback', logFile: join(projectDir, 'runtime.log'), hostPid: 0,
    };
    s = { root, home, project, projectDir, config };
    const ev = await launch(config);
    expect(ev).toMatchObject({ event: 'ready', attached: false, detached: true });
    pid = ev.pid as number;
  }, 90_000);

  afterAll(async () => {
    try {
      await client(s).shutdownService(true);
      await waitFor(() => !existsSync(join(s.projectDir, 'managed-endpoint.json')), 20_000, 'service stop');
    } catch {
      if (pid) try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ }
    }
    await model?.close();
    rmSync(s.root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }, 40_000);

  it('a second launch attaches to the same service', async () => {
    const ev = await launch(s.config);
    expect(ev).toMatchObject({ event: 'ready', attached: true, pid });
  }, 30_000);

  it('the run goes on without a window, an approval waits, a new window attaches to the same run and approves; nothing is submitted twice', async () => {
    const w1 = client(s);
    const session = await w1.createSession({ working_dir: s.project });
    const sid = session.id!;
    const key = 'k-' + Date.now();
    const run = await w1.submit({ sessionId: sid, agentId: AGENT, messages: [{ role: 'user', content: '[[bgtask]] do the background task' }], clientKey: key });
    expect(run.state).toBe('running');
    // Window 1 follows a little, then is closed (its stream dropped; nothing is cancelled).
    const ac = new AbortController();
    const h = await w1.follow(run, ac.signal);
    const it1 = h.events[Symbol.asyncIterator]();
    expect((await it1.next()).value?.type).toBeDefined();
    ac.abort();
    const requestsAtClose = model.requests.length;

    // No window: the run continues to the approval and waits there.
    const waiting = await waitRun(w1, run.id, (r) => r.state === 'waiting', 30_000, 'waiting for approval');
    expect(waiting.waiting).toBe('tool_call_confirmation');
    expect(model.requests.length).toBeGreaterThan(requestsAtClose);
    expect(existsSync(join(s.project, 'bg-result.txt'))).toBe(false);

    // The same submission again (a client that lost the answer): the same run, nothing new.
    const again = await w1.submit({ sessionId: sid, agentId: AGENT, messages: [{ role: 'user', content: '[[bgtask]] do the background task' }], clientKey: key });
    expect(again.id).toBe(run.id);
    expect((await w1.listRuns(sid))).toHaveLength(1);

    // Window 2 opens: stored history up to the run, then the journal replayed once and followed.
    const w2 = client(s);
    const open = (await w2.listRuns(sid)).find(isActiveRun)!;
    expect(open.id).toBe(run.id);
    const stored = await w2.getSession(sid);
    const before = historyToItems(sid, (stored.messages ?? []).slice(0, open.baseMessages));
    expect(before.filter((i) => i.kind === 'user')).toHaveLength(0);
    const turn = new TurnController(w2, sid);
    await turn.attach(() => w2.follow(open));
    await waitFor(() => turn.state.approvals.size === 1, 15_000, 'approval card after attach');
    expect(turn.state.items.filter((i) => i.kind === 'user').map((i) => (i as { text: string }).text)).toEqual(['[[bgtask]] do the background task']);

    // A second window can observe the same run at the same time.
    const w3 = client(s);
    const watch = new TurnController(w3, sid);
    await watch.attach(() => w3.follow(open));

    await turn.approve('approve');
    await turn.finished;
    await watch.finished;
    expect(turn.state.status).toBe('finished');
    expect(watch.state.status).toBe('finished');
    const done = await waitRun(w2, run.id, (r) => !isActiveRun(r), 30_000, 'completed');
    expect(done.state).toBe('completed');
    expect(readFileSync(join(s.project, 'bg-result.txt'), 'utf8')).toBe('written by a background run\n');
    const text = turn.state.items.filter((i) => i.kind === 'assistant' && i.sessionId === sid).map((i) => (i as { text: string }).text).join('');
    expect(text).toContain('step0 ');
    expect(text).toContain('after29 ');
    // Each event once: the replayed part is not doubled.
    expect(text.split('step0 ').length - 1).toBe(1);
    // The stored session holds the prompt exactly once.
    expect(userTexts((await w2.getSession(sid)).messages).filter((t) => t.includes('[[bgtask]]'))).toHaveLength(1);
  }, 90_000);

  it('cancellation after reconnecting is verified against docker-agent', async () => {
    const w1 = client(s);
    const sid = (await w1.createSession({ working_dir: s.project })).id!;
    const run = await w1.submit({ sessionId: sid, agentId: AGENT, messages: [{ role: 'user', content: '[[slow]] tick' }], clientKey: 'c-' + Date.now() });
    await waitRun(w1, run.id, (r) => r.bytes > 500, 20_000, 'some output');
    // "Close" window 1 (no client), open window 2 and stop the run there.
    const w2 = client(s);
    const turn = new TurnController(w2, sid);
    await turn.attach(() => w2.follow(run));
    await waitFor(() => turn.state.items.some((i) => i.kind === 'assistant'), 10_000, 'replayed text');
    await turn.cancel();
    expect(['cancelled', 'finished']).toContain(turn.state.status);
    const done = await waitRun(w2, run.id, (r) => !isActiveRun(r), 30_000, 'cancelled');
    expect(done.state).toBe('cancelled');
    expect((await w2.getStatus(sid)).streaming).toBe(false);
    // A raw run stream on the service is refused (one owner of runs per session database).
    const e = JSON.parse(readFileSync(join(s.projectDir, 'managed-endpoint.json'), 'utf8')) as { url: string; token: string };
    const raw = new DockerAgentApi(fetchTransport({ baseUrl: e.url, token: e.token }, { streamWith: 'fetch' }));
    await expect(raw.run(sid, { agentId: AGENT, messages: [{ role: 'user', content: 'x' }] })).rejects.toMatchObject({ status: 409 });
  }, 60_000);

  it('a service restart marks an open run interrupted and never resubmits it', async () => {
    const w1 = client(s);
    const sid = (await w1.createSession({ working_dir: s.project })).id!;
    const run = await w1.submit({ sessionId: sid, agentId: AGENT, messages: [{ role: 'user', content: '[[slow]] long' }], clientKey: 'r-' + Date.now() });
    await waitRun(w1, run.id, (r) => r.bytes > 200, 20_000, 'output');
    // Without force the service refuses to stop while a run is open.
    expect(await w1.shutdownService(false)).toMatchObject({ state: 'running', activeRuns: 1 });
    expect(await w1.shutdownService(true)).toMatchObject({ state: 'stopping' });
    await waitFor(() => !existsSync(join(s.projectDir, 'managed-endpoint.json')), 20_000, 'service stop');
    const runsOnDisk = JSON.parse(readFileSync(join(s.projectDir, 'managed-runs', `${run.id}.json`), 'utf8')) as ManagedRun;
    expect(runsOnDisk.state).toBe('interrupted');
    const ev = await launch(s.config);
    expect(ev).toMatchObject({ event: 'ready', attached: false });
    pid = ev.pid as number;
    const requestsAfter = model.requests.length;
    const w2 = client(s);
    const r = await w2.getRun(run.id);
    expect(r.state).toBe('interrupted');
    expect(r.error).toMatch(/Nothing was resubmitted/);
    await new Promise((res) => setTimeout(res, 1500));
    expect(model.requests.length).toBe(requestsAfter);
    expect((await w2.getStatus(sid).catch(() => ({ streaming: false }))).streaming).toBe(false);
  }, 90_000);
});
