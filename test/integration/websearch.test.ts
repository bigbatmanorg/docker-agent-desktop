// Roadmap 0.8 milestone 19: web search through the built-in `assistant` file with the real
// docker-agent, `docker-agent-desktop-mcp web-search` and a fake SearXNG on 127.0.0.1 that answers with the trimmed
// real response in bridge/testdata. web_search runs without asking and its result text reaches the
// next model request; with no address set the model is told to ask the user to add one in Settings.
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TurnController } from '../../src/client/turn.ts';
import { searchEnv } from '../../src/runtime/websearch.ts';
import { haveRuntime, startHarness, waitFor, type Harness } from './harness.ts';
import { lastToolText, startMockModelServer, type MockModelServer } from './mock-model-server.ts';

function builtInAgents(root: string): string {
  const agents = join(root, 'agents');
  mkdirSync(join(agents, '_desktop'), { recursive: true });
  cpSync(resolve('resources/agents/assistant.yaml'), join(agents, 'assistant.yaml'));
  for (const f of readdirSync(resolve('resources/agents/_desktop'))) cpSync(resolve('resources/agents/_desktop', f), join(agents, '_desktop', f));
  return agents;
}

type ToolRow = { name: string; status: string; response: string | null; isError: boolean };

describe.skipIf(!haveRuntime)('web search', () => {
  let model: MockModelServer;
  let searx: http.Server;
  let queries: URLSearchParams[] = [];
  let withUrl: Harness;
  let without: Harness;
  let fixtures = '';

  beforeAll(async () => {
    const answer = readFileSync(resolve('bridge/testdata/searxng.json'));
    searx = http.createServer((req, res) => {
      const u = new URL(req.url!, 'http://x');
      if (u.pathname !== '/searx/search') return void res.writeHead(404).end();
      queries.push(u.searchParams);
      res.writeHead(200, { 'content-type': 'application/json' }).end(answer);
    });
    await new Promise<void>((r) => searx.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${(searx.address() as AddressInfo).port}/searx`;
    model = await startMockModelServer({
      scenarios: {
        search: { steps: [
          { kind: 'tools', calls: [{ name: 'web_search', args: { query: 'python programming language', time_range: 'month', page: null } }] },
          { kind: 'text', chunks: ['Found it.'] },
        ] },
      },
    });
    fixtures = mkdtempSync(join(resolve('.work'), 'it-search-fixture-'));
    const agents = builtInAgents(fixtures);
    // docker-agent-desktop-mcp: a copy of the helper, as the app makes it.
    const mcpDir = join(fixtures, 'mcp');
    mkdirSync(mcpDir);
    execFileSync(resolve(process.env.DOCKER_AGENT_DESKTOP_BRIDGE!), ['copy-self', '--out', join(mcpDir, process.platform === 'win32' ? 'docker-agent-desktop-mcp.exe' : 'docker-agent-desktop-mcp')]);
    const prepare = (url: string) => (p: { home: string }) => ({ ...searchEnv(url), DOCKER_AGENT_DESKTOP_MCP_DIR: mcpDir, DOCKER_AGENT_DESKTOP_MEMORY_DB: join(p.home, 'memory', 'memory.db') });
    withUrl = await startHarness({ name: 'search', model, agentsFrom: agents, envText: '', prepare: prepare(base) });
    without = await startHarness({ name: 'nosearch', model, agentsFrom: agents, envText: '', prepare: prepare('') });
  }, 300_000);

  afterAll(async () => {
    await withUrl?.close();
    await without?.close();
    await model?.close();
    searx?.close();
    if (fixtures) rmSync(fixtures, { recursive: true, force: true });
  });

  /** One turn; fails if any approval is asked. Returns the tool rows and the last model request's tool text. */
  async function searchTurn(h: Harness): Promise<{ rows: ToolRow[]; seen: string }> {
    const s = await h.api.createSession({ working_dir: h.project });
    const t = new TurnController(h.api, s.id!);
    const before = model.requests.length;
    await t.start({ agentId: 'assistant', messages: [{ role: 'user', content: '[[search]] what is python' }] });
    await waitFor(() => t.state.status === 'waiting-approval' || !t.active, 120_000, 'end of turn');
    expect(t.state.status).not.toBe('waiting-approval');
    await t.finished;
    const last = model.requests.slice(before).at(-1)!.body as { messages: { role: string; content?: unknown }[] };
    return { rows: t.state.items.filter((i) => i.kind === 'tool') as unknown as ToolRow[], seen: lastToolText(last.messages) };
  }

  it('runs without asking and the results reach the next model request', async () => {
    queries = [];
    const { rows, seen } = await searchTurn(withUrl);
    expect(rows.map((r) => r.name)).toEqual(['web_search']);
    expect(rows[0]!.isError).toBe(false);
    expect(seen).toContain('Welcome to Python.org');
    expect(seen).toContain('https://www.python.org/');
    expect(queries).toHaveLength(1);
    expect(queries[0]!.get('q')).toBe('python programming language');
    expect(queries[0]!.get('format')).toBe('json');
    expect(queries[0]!.get('time_range')).toBe('month');
  }, 180_000);

  it('with no address the model is told to ask for one in Settings', async () => {
    queries = [];
    const { rows, seen } = await searchTurn(without);
    expect(rows[0]!.isError).toBe(true);
    expect(seen).toContain('Settings, under Web search');
    expect(queries).toHaveLength(0);
  }, 180_000);
});
