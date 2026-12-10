// Roadmap milestone 15: "Sign in with ChatGPT". `docker-agent-desktop-bridge chatgpt login` signs in against a fake
// auth.openai.com and writes DOCKER_AGENT_DESKTOP_HOME/engine/config/chatgpt-auth.json; the real docker-agent then
// runs a turn on the `chatgpt` provider (base URL pointed at a mock Codex backend) with that
// sign-in, without a restart. After `logout` docker-agent refuses the next run.
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TurnController } from '../../src/client/turn.ts';
import { haveRuntime, startHarness, waitFor, type Harness } from './harness.ts';

const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
const jwt = (claims: object) => `${b64({ alg: 'none' })}.${b64(claims)}.sig`;
const ACCESS = jwt({ exp: Math.floor(Date.now() / 1000) + 3600, 'https://api.openai.com/auth': { chatgpt_account_id: 'acc-it' } });

function listen(handler: Parameters<typeof createServer>[1]): Promise<{ server: Server; url: string }> {
  const server = createServer(handler);
  return new Promise((ok) => server.listen(0, '127.0.0.1', () => {
    const a = server.address() as { port: number };
    ok({ server, url: `http://127.0.0.1:${a.port}` });
  }));
}

async function freePort(): Promise<number> {
  const { server } = await listen(() => {});
  const port = (server.address() as { port: number }).port;
  await new Promise((r) => server.close(r));
  return port;
}

/** Runs `docker-agent-desktop-bridge chatgpt` with one request line; returns its events. */
function bridge(req: object, env: Record<string, string>, onEvent?: (ev: Record<string, unknown>) => void): Promise<{ code: number | null; events: Record<string, unknown>[]; raw: string }> {
  const p = spawn(resolve(process.env.DOCKER_AGENT_DESKTOP_BRIDGE!), ['chatgpt'], { env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'pipe'] });
  const events: Record<string, unknown>[] = [];
  let raw = '';
  let buf = '';
  p.stdout!.on('data', (d) => {
    raw += String(d);
    buf += String(d);
    let i: number;
    while ((i = buf.indexOf('\n')) >= 0) {
      const ev = JSON.parse(buf.slice(0, i)) as Record<string, unknown>;
      buf = buf.slice(i + 1);
      events.push(ev);
      onEvent?.(ev);
    }
  });
  p.stdin!.end(JSON.stringify(req) + '\n');
  return new Promise((ok) => p.on('exit', (code) => ok({ code, events, raw })));
}

describe.skipIf(!haveRuntime)('ChatGPT sign-in and a turn on the chatgpt provider', () => {
  let h: Harness;
  let auth: { server: Server; url: string };
  let codex: { server: Server; url: string };
  const codexSeen: { path: string; headers: IncomingHttpHeaders; body: Record<string, unknown> }[] = [];
  let agents: string;
  let env: Record<string, string>;

  beforeAll(async () => {
    auth = await listen((req, res) => {
      let body = '';
      req.on('data', (d) => (body += String(d)));
      req.on('end', () => {
        // The test "browser" (DOCKER_AGENT_DESKTOP_TEST_CHATGPT_BROWSER=fetch) opens the sign-in address; the user
        // "approves" at once and is sent back to the callback.
        if (req.url?.startsWith('/oauth/authorize?')) {
          const q = new URL(req.url, auth.url).searchParams;
          return void res.writeHead(302, { location: `${q.get('redirect_uri')}?code=it-code&state=${q.get('state')}` }).end();
        }
        if (req.url !== '/oauth/token') return void res.writeHead(404).end();
        const form = new URLSearchParams(body);
        if (form.get('code') !== 'it-code' || !form.get('code_verifier')) return void res.writeHead(400).end('{"error":"invalid_grant"}');
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
          access_token: ACCESS, refresh_token: 'it-refresh', expires_in: 3600,
          id_token: jwt({ email: 'it@example.com', 'https://api.openai.com/auth': { chatgpt_plan_type: 'plus' } }),
        }));
      });
    });
    codex = await listen((req, res) => {
      let body = '';
      req.on('data', (d) => (body += String(d)));
      req.on('end', () => {
        codexSeen.push({ path: req.url ?? '', headers: req.headers, body: body ? JSON.parse(body) : {} });
        if (req.headers.authorization !== `Bearer ${ACCESS}`) return void res.writeHead(401, { 'content-type': 'application/json' }).end('{"error":{"message":"not signed in"}}');
        if (req.url?.startsWith('/models?')) {
          return void res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ models: [
            { slug: 'gpt-5.6-luna', display_name: 'GPT-5.6 Luna', visibility: 'list', priority: 2 },
            { slug: 'gpt-5.6-terra', display_name: 'GPT-5.6 Terra', visibility: 'list', priority: 1 },
            { slug: 'codex-internal', visibility: 'hide', priority: 0 },
          ] }));
        }
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        const send = (o: object) => res.write(`data: ${JSON.stringify(o)}\n\n`);
        send({ type: 'response.created', response: { id: 'resp_1', status: 'in_progress', output: [] } });
        send({ type: 'response.output_text.delta', item_id: 'msg_1', output_index: 0, content_index: 0, delta: 'Hello from the plan' });
        send({ type: 'response.output_item.done', output_index: 0, item: { id: 'msg_1', type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: 'Hello from the plan', annotations: [] }] } });
        send({ type: 'response.completed', response: { id: 'resp_1', status: 'completed', output: [], usage: { input_tokens: 5, output_tokens: 4, total_tokens: 9 } } });
        res.end('data: [DONE]\n\n');
      });
    });
    mkdirSync(resolve('.work'), { recursive: true });
    agents = mkdtempSync(join(resolve('.work'), 'it-chatgpt-agents-'));
    writeFileSync(join(agents, 'cg.yaml'), `agents:\n  root:\n    model: plan\n    description: ChatGPT plan agent\n    instruction: You answer briefly.\nmodels:\n  plan:\n    provider: chatgpt\n    model: gpt-5.6\n    base_url: ${JSON.stringify(codex.url)}\n`);
    h = await startHarness({ name: 'chatgpt', agentsFrom: agents });
    env = {
      DOCKER_AGENT_DESKTOP_TEST_CHATGPT_AUTH_URL: auth.url,
      DOCKER_AGENT_DESKTOP_TEST_CHATGPT_CALLBACK: `127.0.0.1:${await freePort()}`,
      DOCKER_AGENT_DESKTOP_TEST_CHATGPT_BROWSER: 'fetch',
      DOCKER_AGENT_DESKTOP_TEST_CHATGPT_CODEX_URL: codex.url,
    };
  }, 60_000);
  afterAll(async () => {
    await h?.close();
    auth?.server.close();
    codex?.server.close();
    if (agents) rmSync(agents, { recursive: true, force: true });
  }, 30_000);

  const configDir = () => join(h.home, 'engine', 'config');
  const turn = async () => {
    const s = await h.api.createSession({ working_dir: h.project });
    const t = new TurnController(h.api, s.id!);
    await t.start({ agentId: 'cg', messages: [{ role: 'user', content: 'hi' }] });
    await waitFor(() => !t.active, 30_000, 'turn end');
    return t;
  };

  it('signs in through the browser callback and writes an owner-only file; no secret in the output', async () => {
    let shown = '';
    const r = await bridge({ action: 'login', configDir: configDir() }, env, (ev) => {
      if (ev.event === 'url') shown = String(ev.url);
    });
    expect(shown.startsWith(`${auth.url}/oauth/authorize?`)).toBe(true);
    expect(r.code, r.raw).toBe(0);
    expect(r.events.at(-1)).toEqual({ event: 'done', email: 'it@example.com', plan: 'plus' });
    expect(r.raw).not.toContain('it-refresh');
    expect(r.raw).not.toContain(ACCESS);
    if (process.platform !== 'win32') expect(statSync(join(configDir(), 'chatgpt-auth.json')).mode & 0o777).toBe(0o600);
    const st = await bridge({ action: 'status', configDir: configDir() }, env);
    expect(st.events[0]).toMatchObject({ event: 'done', signedIn: true, email: 'it@example.com', plan: 'plus' });
  });

  it('lists the models the account offers, as Codex CLI does', async () => {
    const n = codexSeen.length;
    const r = await bridge({ action: 'models', configDir: configDir() }, env);
    expect(r.code, r.raw).toBe(0);
    expect(r.events.at(-1)).toEqual({ event: 'done', models: [{ id: 'gpt-5.6-terra', name: 'GPT-5.6 Terra' }, { id: 'gpt-5.6-luna', name: 'GPT-5.6 Luna' }] });
    const req = codexSeen.slice(n).find((x) => x.path.startsWith('/models?'))!;
    expect(new URLSearchParams(req.path.split('?')[1]).get('client_version')).toMatch(/^\d+\.\d+\.\d+$/);
    expect(req.headers['chatgpt-account-id']).toBe('acc-it');
    expect(req.headers.originator).toBe('codex_cli_rs');
    expect(r.raw).not.toContain(ACCESS);
  });

  it('the running docker-agent uses the sign-in without a restart', async () => {
    const n = codexSeen.length;
    const t = await turn();
    expect(t.state.status, JSON.stringify(t.state)).toBe('finished');
    const req = codexSeen.slice(n).find((r) => r.path.endsWith('/responses'));
    expect(req, JSON.stringify(codexSeen.slice(n).map((r) => r.path))).toBeTruthy();
    expect(req!.headers.authorization).toBe(`Bearer ${ACCESS}`);
    expect(req!.headers['chatgpt-account-id']).toBe('acc-it');
    expect(req!.headers.originator).toBe('codex_cli_rs');
    expect(req!.body.model).toBe('gpt-5.6');
    expect(JSON.stringify(t.state)).toContain('Hello from the plan');
  }, 60_000);

  it('after logout the next turn fails and status says signed out', async () => {
    const r = await bridge({ action: 'logout', configDir: configDir() }, env);
    expect(r.events[0]).toEqual({ event: 'done', removed: true });
    const st = await bridge({ action: 'status', configDir: configDir() }, env);
    expect(st.events[0]).toEqual({ event: 'done', signedIn: false });
    // docker-agent refuses the run before it starts.
    await expect(turn()).rejects.toThrow(/not signed in with a ChatGPT account/);
  }, 60_000);
});
