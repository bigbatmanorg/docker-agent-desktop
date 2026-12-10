// Roadmap 0.5 milestone 11: MCP servers. The fixture server (mcp-server.ts, bundled to .mjs) runs
// as a local stdio server of a project agent. Fact checks against the real docker-agent: `debug
// toolsets --json` through `docker-agent-desktop-bridge toolsets` lists its tools prefixed with the toolset name,
// a secret from DOCKER_AGENT_DESKTOP_HOME/.env never appears in the output, a chat calls a
// destructive tool only after approval, and `oauth list` with Docker Agent's folders lists no token.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { buildSync } from 'esbuild';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TurnController } from '../../src/client/turn.ts';
import { haveRuntime, startHarness, waitFor, type Harness } from './harness.ts';

function helper(command: string, req: object): Promise<{ code: number | null; ev: Record<string, unknown>; all: string }> {
  return new Promise((ok) => {
    // No session bus: docker-agent then keeps OAuth tokens in its config folder (as on a headless CI machine).
    const p = spawn(resolve(process.env.DOCKER_AGENT_DESKTOP_BRIDGE!), [command], { stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, DBUS_SESSION_BUS_ADDRESS: 'unix:path=/nonexistent' } });
    let out = '';
    p.stdout!.on('data', (d) => (out += String(d)));
    p.on('exit', (code) => ok({ code, ev: JSON.parse(out.trim().split('\n').pop() || '{}'), all: out }));
    p.stdin!.end(JSON.stringify(req) + '\n');
  });
}

const SECRET = 'mcp-secret-value-0123456789';

describe.skipIf(!haveRuntime)('MCP servers', () => {
  let h: Harness;
  let fixtures: string;
  let notes: string;
  beforeAll(async () => {
    mkdirSync(resolve('.work'), { recursive: true });
    fixtures = mkdtempSync(join(resolve('.work'), 'it-mcp-fixture-'));
    const server = join(fixtures, 'mcp server.mjs');
    buildSync({ entryPoints: [resolve('test/integration/mcp-server.ts')], bundle: true, platform: 'node', format: 'esm', outfile: server, logLevel: 'silent' });
    notes = join(fixtures, 'notes.txt');
    const agents = join(fixtures, 'agents');
    mkdirSync(agents);
    writeFileSync(join(agents, 'mcp.yaml'), [
      'agents:',
      '  root:',
      '    model: endpoint/mock-model',
      '    description: Uses the MCP fixture',
      '    instruction: Use the fixture tools.',
      '    toolsets:',
      '      - type: mcp',
      '        name: fixture',
      `        command: ${JSON.stringify(process.execPath)}`,
      `        args: [${JSON.stringify(server)}]`,
      '        env:',
      `          MCP_FIXTURE_NOTES: ${JSON.stringify(notes)}`,
      '          FIXTURE_TOKEN: "${FIXTURE_TOKEN}"',
      '',
    ].join('\n'));
    h = await startHarness({ name: 'mcp', agentsFrom: agents, envText: `FIXTURE_TOKEN=${SECRET}\n` });
  }, 60_000);
  afterAll(async () => {
    await h?.close();
    if (fixtures) rmSync(fixtures, { recursive: true, force: true });
  }, 30_000);

  const engine = () => ({
    runtime: resolve(process.env.DOCKER_AGENT_DESKTOP_RUNTIME!), configDir: join(h.home, 'engine', 'config'), dataDir: join(h.home, 'engine', 'data'),
    cacheDir: join(h.home, 'engine', 'cache'), envFile: join(h.home, '.env'), env: { DOCKER_AGENT_DEFAULT_MODEL: 'endpoint/mock-model' }, dir: h.project,
  });

  it('docker-agent-desktop-bridge toolsets lists the fixture tools with the toolset name as prefix', async () => {
    const r = await helper('toolsets', { ...engine(), file: join(h.home, 'projects', 'proj', 'agents', 'mcp.yaml') });
    expect(r.ev.event).toBe('done');
    const list = JSON.parse(String(r.ev.output)) as { agent: string; tools: { name: string; category: string; annotations?: { readOnlyHint?: boolean } }[] }[];
    const tools = list.find((a) => a.agent === 'root')!.tools.filter((t) => t.category === 'mcp');
    expect(tools.map((t) => t.name).sort()).toEqual(['fixture_add_late_tool', 'fixture_ask_choice', 'fixture_echo', 'fixture_write_note']);
    expect(tools.find((t) => t.name === 'fixture_echo')?.annotations?.readOnlyHint).toBe(true);
    expect(r.all).not.toContain(SECRET);
  }, 120_000);

  it('the resolved config names the env variables; a chat calls write_note only after approval', async () => {
    const cfg = await h.api.getAgentConfig('mcp');
    const ts = cfg.agents?.[0]?.toolsets?.find((t) => t.type === 'mcp');
    expect(Object.keys(ts?.env ?? {}).sort()).toEqual(['FIXTURE_TOKEN', 'MCP_FIXTURE_NOTES']);
    const s = await h.api.createSession({ working_dir: h.project });
    const t = new TurnController(h.api, s.id!);
    await t.start({ agentId: 'mcp', messages: [{ role: 'user', content: '[[mcpnote]] store it' }] });
    await waitFor(() => t.state.status === 'waiting-approval', 30_000, 'waiting-approval');
    const approval = [...t.state.approvals.values()][0] as { toolName?: string; name?: string } | undefined;
    expect(JSON.stringify(approval)).toContain('fixture_write_note');
    expect(existsSync(notes) ? readFileSync(notes, 'utf8') : '').not.toContain('from Docker Agent');
    await t.approve('approve');
    await t.finished;
    expect(t.state.status).toBe('finished');
    expect(readFileSync(notes, 'utf8')).toContain('from Docker Agent');
  }, 90_000);

  it('oauth list with Docker Agent folders: no token, and remove of an unknown address is not an error', async () => {
    const r = await helper('oauth', { ...engine(), action: 'list' });
    expect(r.ev).toMatchObject({ event: 'done', tokens: [] });
    const rm = await helper('oauth', { ...engine(), action: 'remove', url: 'https://nothing.example/mcp' });
    expect(rm.ev.event).toBe('done');
  }, 60_000);
});
