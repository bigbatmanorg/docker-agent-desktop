// Server-level **[run]** facts of docs/DOCKER-AGENT-FACTS.md, checked against a docker-agent binary
// (DOCKER_AGENT_DESKTOP_RUNTIME) and the mock model, without the helper. Bundled and run by scripts/verify-facts.mjs.
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { startMockModelServer, type MockModelServer } from '../../test/integration/mock-model-server.ts';

type Result = { fact: string; ok: boolean; detail: string };
const results: Result[] = [];
function check(fact: string, ok: boolean, detail = ''): void {
  results.push({ fact, ok, detail });
}

const runtime = resolve(process.env.DOCKER_AGENT_DESKTOP_RUNTIME ?? '');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const token = 'facts-token-0123456789';

interface Server { proc: ChildProcess; base: string; stdout: string; exited: Promise<number | null> }

async function startServer(dir: string, agentsDir: string, model: MockModelServer, extra: string[] = [], env: Record<string, string> = {}): Promise<Server> {
  const cfgDir = join(dir, 'config');
  mkdirSync(cfgDir, { recursive: true });
  mkdirSync(join(dir, 'proj'), { recursive: true });
  writeFileSync(join(cfgDir, 'config.yaml'), `version: v1\nproviders:\n  endpoint:\n    api_type: openai_chatcompletions\n    base_url: ${JSON.stringify(model.url)}\n${env.WITH_KEY ? '    token_key: DOCKER_AGENT_DESKTOP_ENDPOINT_KEY\n' : ''}`);
  const proc = spawn(runtime, ['serve', 'api', agentsDir, '--listen', '127.0.0.1:0', '--auth-token', token, '--working-dir', join(dir, 'proj'),
    '--session-db', join(dir, 'sessions.db'), '--config-dir', cfgDir, '--data-dir', join(dir, 'data'), '--cache-dir', join(dir, 'cache'), ...extra], {
    env: { ...process.env, TELEMETRY_ENABLED: 'false', DOCKER_AGENT_HIDE_TELEMETRY_BANNER: '1', DOCKER_AGENT_DEFAULT_MODEL: 'endpoint/mock-model', ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const s: Server = { proc, base: '', stdout: '', exited: new Promise((r) => proc.on('exit', (c) => r(c))) };
  proc.stdout!.on('data', (d) => (s.stdout += String(d)));
  for (let i = 0; i < 300 && !/Listening on (\S+)/.test(s.stdout); i++) await sleep(100);
  const m = /Listening on (\S+)/.exec(s.stdout);
  if (!m) throw new Error(`docker-agent did not print "Listening on": ${s.stdout}`);
  s.base = `http://${m[1]}`;
  for (let i = 0; i < 100; i++) {
    if ((await fetch(`${s.base}/health`).catch(() => null))?.ok) break;
    await sleep(100);
  }
  return s;
}

const api = (s: Server, path: string, init: RequestInit = {}) =>
  fetch(s.base + path, { ...init, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...(init.headers ?? {}) } });

async function events(res: Response): Promise<Record<string, unknown>[]> {
  const text = await res.text();
  return text.split('\n').filter((l) => l.startsWith('data: ')).map((l) => JSON.parse(l.slice(6)) as Record<string, unknown>);
}

async function main(): Promise<void> {
  if (!process.env.DOCKER_AGENT_DESKTOP_RUNTIME) throw new Error('set DOCKER_AGENT_DESKTOP_RUNTIME');
  const model = await startMockModelServer();
  mkdirSync(resolve('.work'), { recursive: true });
  const dir = mkdtempSync(join(resolve('.work'), 'facts-'));
  const agents = join(dir, 'agents');
  mkdirSync(join(agents, 'nested'), { recursive: true });
  mkdirSync(join(dir, 'proj'), { recursive: true });
  const agent = (desc: string) => `agents:\n  root:\n    model: auto\n    description: ${desc}\n    instruction: You are a test agent.\n    add_prompt_files: [AGENTS.md]\n    toolsets:\n      - type: filesystem\n`;
  writeFileSync(join(agents, 'mock.yaml'), agent('Fact agent'));
  writeFileSync(join(agents, 'nested', 'deep.yaml'), agent('Nested agent'));
  writeFileSync(join(agents, 'broken.yaml'), 'agents:\n  root:\n    model: auto\n    descripton: typo\n');
  writeFileSync(join(dir, 'proj', 'AGENTS.md'), 'FACT-AGENTS-MD-7c1\n');
  writeFileSync(join(dir, '.env'), 'DOCKER_AGENT_DESKTOP_ENDPOINT_KEY=fact-key-42\n');
  const s = await startServer(dir, agents, model, ['--env-from-file', join(dir, '.env')], { WITH_KEY: '1' });
  try {
    check('--listen 127.0.0.1:0 prints "Listening on 127.0.0.1:<port>"', /Listening on 127\.0\.0\.1:\d+/.test(s.stdout), s.stdout.trim().split('\n')[0] ?? '');
    const foreign = await fetch(`${s.base}/api/agents`, { headers: { Authorization: `Bearer ${token}`, Origin: 'http://127.0.0.1:5555' } });
    check('a foreign Origin header gets 403', foreign.status === 403, `HTTP ${foreign.status}`);
    const noToken = await fetch(`${s.base}/api/agents`);
    check('without the token: 401', noToken.status === 401, `HTTP ${noToken.status}`);
    check('/health needs no token', (await fetch(`${s.base}/health`)).status === 200);
    const list = (await (await api(s, '/api/agents')).json()) as { name: string; description: string; multi: boolean }[];
    check('GET /api/agents: [{name, description, multi}], by file name', list.some((a) => a.name === 'mock' && a.description === 'Fact agent' && a.multi === false), JSON.stringify(list));
    check('a folder contributes its top-level files only', !list.some((a) => a.name === 'deep'));
    check('an agent file that does not parse is left out of the list', !list.some((a) => a.name === 'broken'));
    const broken = await api(s, '/api/agents/broken');
    const brokenText = await broken.text();
    check('GET /api/agents/<invalid> answers with the load error', broken.status >= 400 && /descripton|unknown field/.test(brokenText), `HTTP ${broken.status}`);
    const sess = (await (await api(s, '/api/sessions', { method: 'POST', body: JSON.stringify({ working_dir: join(dir, 'proj') }) })).json()) as { id: string };
    check('POST /api/sessions {working_dir} creates a session', !!sess.id);
    const st0 = await api(s, `/api/sessions/${sess.id}/status`);
    check('status is 404 before the session ran on this server', st0.status === 404, `HTTP ${st0.status}`);
    const m0 = await api(s, `/api/sessions/${sess.id}/models`);
    check('/models is 404 before the first run', m0.status === 404, `HTTP ${m0.status}`);
    const before = model.requests.length;
    const run = await api(s, `/api/sessions/${sess.id}/agent/mock`, { method: 'POST', body: JSON.stringify({ messages: [{ role: 'user', content: '[[hello]] facts' }] }) });
    check('the run response is text/event-stream', (run.headers.get('content-type') ?? '').startsWith('text/event-stream'));
    const evs = await events(run);
    const types = evs.map((e) => e.type);
    const text = evs.filter((e) => e.type === 'agent_choice').map((e) => e.content).join('');
    check('agent_choice content deltas build the reply', text === 'Hello, naïve wörld 🚀!', text);
    for (const t of ['stream_started', 'session_title', 'token_usage', 'stream_stopped']) check(`the stream has ${t}`, types.includes(t));
    check('the stream ends with stream_stopped', types.at(-1) === 'stream_stopped', String(types.at(-1)));
    const usage = evs.find((e) => e.type === 'token_usage') as { usage?: Record<string, unknown> } | undefined;
    check('token_usage.usage has input_tokens, output_tokens, context_length, context_limit, cost', !!usage?.usage && ['input_tokens', 'output_tokens', 'context_length', 'context_limit', 'cost'].every((k) => k in usage.usage!));
    const reqs = model.requests.slice(before);
    const chat = reqs.filter((r) => !JSON.stringify(r.body).includes('generates concise, descriptive titles'));
    check('the endpoint provider gets the model name from DOCKER_AGENT_DEFAULT_MODEL', (chat[0]?.body as { model?: string })?.model === 'mock-model');
    check('title generation is a second model request', reqs.length - chat.length === 1, `${reqs.length - chat.length}`);
    check('--env-from-file: the key reaches the endpoint as Bearer', chat[0]?.authorization === 'Bearer fact-key-42', chat[0]?.authorization ?? 'none');
    check('AGENTS.md of --working-dir reaches the model', JSON.stringify(chat[0]?.body).includes('FACT-AGENTS-MD-7c1'));
    const st1 = (await (await api(s, `/api/sessions/${sess.id}/status`)).json()) as { streaming?: boolean };
    check('status {streaming} after the run', st1.streaming === false);
    const sl = (await (await api(s, '/api/sessions')).json()) as Record<string, unknown>[];
    check('GET /api/sessions has id, title, working_dir, num_messages', ['id', 'title', 'working_dir', 'num_messages'].every((k) => k in (sl[0] ?? {})));
    const m1 = await api(s, `/api/sessions/${sess.id}/models`);
    check('/models answers after a run', m1.status === 200, `HTTP ${m1.status}`);
    // 409 and cancel
    const slow = await api(s, `/api/sessions/${sess.id}/agent/mock`, { method: 'POST', body: JSON.stringify({ messages: [{ role: 'user', content: '[[slow]] facts' }] }) });
    const reader = slow.body!.getReader();
    await reader.read();
    const second = await api(s, `/api/sessions/${sess.id}/agent/mock`, { method: 'POST', body: JSON.stringify({ messages: [{ role: 'user', content: 'again' }] }) });
    check('a second run while streaming gets 409', second.status === 409, `HTTP ${second.status}`);
    await reader.cancel();
    let streaming = true;
    for (let i = 0; i < 30 && streaming; i++) {
      await sleep(100);
      streaming = ((await (await api(s, `/api/sessions/${sess.id}/status`)).json()) as { streaming?: boolean }).streaming ?? false;
    }
    check('closing the connection cancels the run (streaming false)', !streaming);
    // batching
    const flood = await api(s, `/api/sessions/${sess.id}/agent/mock`, { method: 'POST', body: JSON.stringify({ messages: [{ role: 'user', content: '[[flood]] facts' }] }) });
    const fe = (await events(flood)).filter((e) => e.type === 'agent_choice');
    check('model deltas are batched (1,000 chunks → fewer events)', fe.length > 10 && fe.length < 1000, `${fe.length} events`);
  } finally {
    const t0 = Date.now();
    s.proc.kill('SIGTERM');
    await s.exited;
    if (process.platform !== 'win32') check('SIGTERM stops the server within about a second', Date.now() - t0 < 2000, `${Date.now() - t0} ms`);
    await model.close();
  }
  // the built-in agent files of resources/agents load on this version
  const model2 = await startMockModelServer();
  const b = await startServer(join(dir, 'builtin'), resolve('resources/agents'), model2);
  try {
    const bl = (await (await api(b, '/api/agents')).json()) as { name: string; multi: boolean }[];
    check('the built-in agents load: assistant (single) and team (multi)', bl.some((a) => a.name === 'assistant' && !a.multi) && bl.some((a) => a.name === 'team' && a.multi), JSON.stringify(bl));
    const tc = (await (await api(b, '/api/agents/team')).json()) as { agents?: { Name?: string; sub_agents?: string[] }[] };
    const names = (tc.agents ?? []).map((a) => a.Name).sort().join(',');
    check('team reports root, coder, reviewer, researcher', names === 'coder,researcher,reviewer,root', names);
  } finally {
    b.proc.kill('SIGTERM');
    await b.exited;
    await model2.close();
  }
  // debug config
  const dbg = (file: string) => new Promise<{ code: number | null; err: string }>((ok) => {
    const p = spawn(runtime, ['debug', 'config', file, '--config-dir', join(dir, 'config'), '--data-dir', join(dir, 'data'), '--cache-dir', join(dir, 'cache')], { env: { ...process.env, TELEMETRY_ENABLED: 'false' } });
    let err = '';
    p.stderr!.on('data', (d) => (err += String(d)));
    p.on('exit', (code) => ok({ code, err }));
  });
  const typo = await dbg(join(agents, 'broken.yaml'));
  check('debug config: exit 1 with "unknown field" for a typo', typo.code === 1 && /unknown field "descripton"/.test(typo.err), `exit ${typo.code}`);
  writeFileSync(join(dir, 'tool.yaml'), 'agents:\n  root:\n    model: auto\n    description: x\n    instruction: x\n    toolsets:\n      - type: no_such_toolset\n');
  const tool = await dbg(join(dir, 'tool.yaml'));
  check('debug config accepts an unknown toolset type', tool.code === 0, `exit ${tool.code}`);
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}

main().then(
  () => {
    for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.fact}${r.detail && !r.ok ? `  (${r.detail})` : ''}`);
    process.exit(results.every((r) => r.ok) ? 0 : 1);
  },
  (e) => {
    for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.fact}`);
    console.error(`ERROR ${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  },
);
