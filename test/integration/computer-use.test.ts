// Roadmap 0.8 milestone 18: browser use and computer use through the built-in `assistant` file with
// the real docker-agent, the pinned agent-browser and agent-desktop, and the mock model scripted
// to call their tools.
// - Browser: the deferred tools are found and added; opening a page asks; the look-only snapshot
//   and get_text run without asking; a click on the ref from the snapshot asks and changes the
//   page; `read` with a URL is refused by the deny rule; a rejected open does not load the page;
//   the browser session is gone after the runtime stops.
// - Desktop (Linux, needs Xvfb, openbox, D-Bus, AT-SPI and GTK): the snapshot of a test window lists
//   its button; a click on its ref after approval changes the label.
// The programs and Chrome for Testing are downloaded once into .work/it-tools (sha256 checked).
import { execFileSync, spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { dirname, join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { toolImages } from '../../src/client/tool-images.ts';
import { TurnController } from '../../src/client/turn.ts';
import { computerUseEnv } from '../../src/runtime/computer-use.ts';
import lock from '../../src/tools.lock.json';
import { haveRuntime, startHarness, waitFor, type Harness } from './harness.ts';
import { startMockModelServer, type MockModelServer, type MockScenario } from './mock-model-server.ts';

const win = process.platform === 'win32';
const key = win ? 'win_x64' : 'linux_x64';
const TOOLS = resolve('.work/it-tools');

/**
 * Runs a docker-agent-desktop-bridge command that stops when its stdin closes (it is Docker Agent's child): the input stays
 * open until the command ends. Returns its JSON event lines.
 */
function helper(args: string[], ms: number): { event: string; executable?: string; message?: string }[] {
  const script = `const c=require('child_process').spawn(process.argv[1],process.argv.slice(2),{stdio:['pipe','inherit','inherit']});c.on('exit',(x)=>process.exit(x??1));`;
  const out = execFileSync(process.execPath, ['-e', script, resolve(process.env.DOCKER_AGENT_DESKTOP_BRIDGE!), ...args], { encoding: 'utf8', timeout: ms });
  const events = out.split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l) as { event: string; executable?: string; message?: string });
  const err = events.find((e) => e.event === 'error');
  if (err) throw new Error(`docker-agent-desktop-bridge ${args[0]}: ${err.message}`);
  return events;
}

type Asset = { name: string; url: string; sha256: string; extract?: string; program: string };
function pinned(tool: 'agent-browser' | 'agent-desktop'): string {
  const entry = (lock as unknown as Record<string, { tag: string; assets: Record<string, Asset> }>)[tool]!;
  const a = entry.assets[key]!;
  const dir = join(TOOLS, `${tool}-${entry.tag}`);
  const program = join(dir, a.program);
  if (!existsSync(program)) {
    mkdirSync(dir, { recursive: true });
    helper(['fetch', '--url', a.url, '--sha256', a.sha256, '--out', join(dir, a.name), '--mode', '755', ...(a.extract ? ['--extract', a.extract] : [])], 600_000);
  }
  return program;
}

function chromeFor(agentBrowser: string): string {
  return helper(['browser-install', '--bin', agentBrowser, '--home', join(TOOLS, 'browser')], 1_200_000).find((e) => e.event === 'done')!.executable!;
}

/** The built-in assistant file and its _desktop/ folder, as Docker Agent stages them. */
function builtInAgents(root: string): string {
  const agents = join(root, 'agents');
  mkdirSync(join(agents, '_desktop'), { recursive: true });
  cpSync(resolve('resources/agents/assistant.yaml'), join(agents, 'assistant.yaml'));
  for (const f of readdirSync(resolve('resources/agents/_desktop'))) cpSync(resolve('resources/agents/_desktop', f), join(agents, '_desktop', f));
  return agents;
}

type ToolRow = { name: string; status: string; response: string | null; isError: boolean };
const toolRows = (t: TurnController) => t.state.items.filter((i) => i.kind === 'tool') as unknown as ToolRow[];

/** Runs a turn, answering each approval with `decide(tool name)`; returns the tool names asked. */
async function runTurn(t: TurnController, agentId: string, text: string, decide: (tool: string) => 'approve' | 'reject'): Promise<string[]> {
  await t.start({ agentId, messages: [{ role: 'user', content: text }] });
  const asked: string[] = [];
  while (t.active) {
    await waitFor(() => t.state.status === 'waiting-approval' || !t.active, 240_000, 'approval or end');
    if (!t.active) break;
    const [sessionId, pending] = [...t.state.approvals.entries()][0]!;
    const tool = pending.toolName;
    asked.push(tool);
    await t.approve(decide(tool), { sessionId });
    await waitFor(() => t.state.status !== 'waiting-approval' || !t.active, 60_000, 'resumed');
  }
  await t.finished;
  return asked;
}

const PAGE = '<!doctype html><title>Docker Agent test page</title><p id="out">Before</p>'
  + '<button onclick="document.getElementById(\'out\').textContent=\'After click\'">Change it</button>';

describe.skipIf(!haveRuntime)('browser use', () => {
  let model: MockModelServer;
  let h: Harness;
  let site: http.Server;
  let siteUrl = '';
  let hits = 0;
  let agentBrowser = '';
  let session = '';

  beforeAll(async () => {
    agentBrowser = pinned('agent-browser');
    const chrome = chromeFor(agentBrowser);
    site = http.createServer((_req, res) => {
      hits++;
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end(PAGE);
    });
    await new Promise<void>((r) => site.listen(0, '127.0.0.1', r));
    siteUrl = `http://127.0.0.1:${(site.address() as AddressInfo).port}/`;
    const browse: MockScenario = {
      steps: [
        { kind: 'tools', calls: [{ name: 'search_tool', args: { query: 'browser' } }] },
        { kind: 'tools', calls: ['open', 'snapshot', 'click', 'get_text', 'read', 'screenshot'].map((n) => ({ name: 'add_tool', args: { name: `agent_browser_${n}` } })) },
        { kind: 'tools', calls: [{ name: 'agent_browser_open', args: { url: siteUrl } }] },
        { kind: 'tools', calls: [{ name: 'agent_browser_snapshot', args: { interactive: true } }] },
        { kind: 'tools', calls: [{ name: 'agent_browser_click', args: {}, fromLastResult: { arg: 'selector', pattern: String.raw`Change it\\?" \[ref=(e\d+)\]`, format: '@$1' } }] },
        { kind: 'tools', calls: [{ name: 'agent_browser_get_text', args: { selector: '#out' } }] },
        { kind: 'tools', calls: [{ name: 'agent_browser_read', args: { url: siteUrl } }] },
        // Models send unused arguments as null: that must not trip the deny rule on `path`.
        { kind: 'tools', calls: [{ name: 'agent_browser_screenshot', args: { path: null, screenshotDir: null, format: 'png' } }] },
        { kind: 'tools', calls: [{ name: 'agent_browser_screenshot', args: { path: join(resolve('.work'), 'it-shot.png') } }] },
        { kind: 'text', chunks: ['Browsed.'] },
      ],
    };
    const deny: MockScenario = {
      steps: [
        { kind: 'tools', calls: [{ name: 'search_tool', args: { query: 'browser open' } }] },
        { kind: 'tools', calls: [{ name: 'add_tool', args: { name: 'agent_browser_open' } }] },
        { kind: 'tools', calls: [{ name: 'agent_browser_open', args: { url: `${siteUrl}?denied` } }] },
        { kind: 'text', chunks: ['Not opened.'] },
      ],
    };
    model = await startMockModelServer({ scenarios: { browse, denyopen: deny } });
    const fixtures = mkdtempSync(join(resolve('.work'), 'it-cu-fixture-'));
    const agents = builtInAgents(fixtures);
    h = await startHarness({
      name: 'browser', model, agentsFrom: agents, envText: '',
      prepare: (p) => {
        const env = computerUseEnv({ home: p.home, pid: process.pid, projectDir: dirname(p.agentsDir), agentBrowser, chrome });
        session = env.AGENT_BROWSER_SESSION!;
        return { ...env, DOCKER_AGENT_DESKTOP_MCP_DIR: dirname(agentBrowser), DOCKER_AGENT_DESKTOP_MEMORY_DB: join(p.home, 'memory', 'memory.db') };
      },
    });
    rmSync(fixtures, { recursive: true, force: true });
  }, 1_500_000);

  afterAll(async () => {
    await h?.close();
    await model?.close();
    site?.close();
  });

  it('finds the tools, asks to open and click, looks without asking, refuses read with a URL', async () => {
    const s = await h.api.createSession({ working_dir: h.project });
    const t = new TurnController(h.api, s.id!);
    const asked = await runTurn(t, 'assistant', '[[browse]] change the page', () => 'approve');
    const rows = toolRows(t);
    expect(rows.map((r) => r.name)).toEqual(['search_tool', 'add_tool', 'add_tool', 'add_tool', 'add_tool', 'add_tool', 'add_tool',
      'agent_browser_open', 'agent_browser_snapshot', 'agent_browser_click', 'agent_browser_get_text', 'agent_browser_read',
      'agent_browser_screenshot', 'agent_browser_screenshot']);
    expect(asked).toEqual(['agent_browser_open', 'agent_browser_click']);
    const by = (n: string) => rows.find((r) => r.name === n)!;
    expect(by('agent_browser_snapshot').response).toMatch(/Change it/);
    expect(by('agent_browser_click').isError).toBe(false);
    expect(by('agent_browser_get_text').response).toContain('After click');
    const read = by('agent_browser_read');
    // The deny rule (agent_browser_read:url=*) refuses it before it runs (pkg/runtime/toolexec).
    expect(read.isError).toBe(true);
    expect(read.response).toMatch(/Tool 'agent_browser_read' is denied by/);
    // A screenshot with null arguments runs without asking and brings an image; one with a path is refused.
    const [shot, shotWithPath] = rows.filter((r) => r.name === 'agent_browser_screenshot');
    expect(shot!.isError).toBe(false);
    expect(toolImages((shot as unknown as { result: unknown }).result)[0]).toMatch(/^data:image\/png;base64,/);
    expect(shotWithPath!.response).toMatch(/Tool 'agent_browser_screenshot' is denied by/);
    expect(existsSync(join(resolve('.work'), 'it-shot.png'))).toBe(false);
  }, 600_000);

  it('a rejected open does not load the page', async () => {
    const before = hits;
    const s = await h.api.createSession({ working_dir: h.project });
    const t = new TurnController(h.api, s.id!);
    const asked = await runTurn(t, 'assistant', '[[denyopen]] open it', () => 'reject');
    expect(asked).toEqual(['agent_browser_open']);
    expect(toolRows(t).find((r) => r.name === 'agent_browser_open')!.status).toBe('rejected');
    expect(hits).toBe(before);
  }, 300_000);

  it.skipIf(win)('the browser session is gone after the runtime stops', async () => {
    await h.close();
    const left = spawnSync('pgrep', ['-af', session], { encoding: 'utf8' }).stdout.split('\n').filter((l) => l && !l.includes('pgrep'));
    expect(left).toEqual([]);
    h = undefined as unknown as Harness;
  }, 60_000);
});

// ---------------------------------------------------------------------------------------------

function have(cmd: string): boolean {
  return spawnSync('sh', ['-c', `command -v ${cmd}`]).status === 0;
}
const ATSPI = '/usr/libexec/at-spi-bus-launcher';
const desktopReady = !win && haveRuntime && ['Xvfb', 'openbox', 'dbus-daemon', 'python3'].every(have) && existsSync(ATSPI)
  && spawnSync('python3', ['-c', 'import gi; gi.require_version("Gtk", "3.0"); from gi.repository import Gtk']).status === 0;

describe.skipIf(!desktopReady)('computer use (Linux)', () => {
  let model: MockModelServer;
  let h: Harness;
  const procs: ChildProcess[] = [];
  let display = '';
  let bus = '';
  let busPid = 0;

  const start = (cmd: string, args: string[], env: NodeJS.ProcessEnv) => {
    const p = spawn(cmd, args, { env, stdio: 'ignore', detached: true });
    procs.push(p);
    return p;
  };

  beforeAll(async () => {
    const agentDesktop = pinned('agent-desktop');
    // A private X display, D-Bus session and AT-SPI bus, never the user's.
    for (let n = 91; n < 120; n++) if (!existsSync(`/tmp/.X11-unix/X${n}`) && !existsSync(`/tmp/.X${n}-lock`)) { display = `:${n}`; break; }
    const base: NodeJS.ProcessEnv = { ...process.env, DISPLAY: display, GDK_BACKEND: 'x11', XDG_SESSION_TYPE: 'x11', WAYLAND_DISPLAY: '' };
    start('Xvfb', [display, '-screen', '0', '1024x768x24', '-nolisten', 'tcp'], base);
    await waitFor(() => existsSync(`/tmp/.X11-unix/X${display.slice(1)}`), 15_000, 'Xvfb');
    const out = execFileSync('dbus-daemon', ['--session', '--fork', '--print-address=1', '--print-pid=1'], { encoding: 'utf8' }).trim().split('\n');
    bus = out[0]!.trim();
    busPid = Number(out[1]);
    base.DBUS_SESSION_BUS_ADDRESS = bus;
    start(ATSPI, ['--launch-immediately'], base);
    start('openbox', ['--sm-disable'], base);
    await new Promise((r) => setTimeout(r, 1500));
    start('python3', ['-I', resolve('test/integration/fixtures/desktop/gtk_window.py')], { ...base, NO_AT_BRIDGE: '0' });
    await new Promise((r) => setTimeout(r, 2500));

    const desk: MockScenario = {
      steps: [
        { kind: 'tools', calls: [{ name: 'search_tool', args: { query: 'desktop' } }] },
        { kind: 'tools', calls: ['list_apps', 'snapshot', 'click', 'get'].map((n) => ({ name: 'add_tool', args: { name: `desktop_${n}` } })) },
        { kind: 'tools', calls: [{ name: 'desktop_list_apps', args: {} }] },
        { kind: 'tools', calls: [{ name: 'desktop_snapshot', args: { interactive_only: true }, fromLastResult: { arg: 'app', pattern: String.raw`name\\?"\s*:\s*\\?"(python3[.0-9]*)` } }] },
        { kind: 'tools', calls: [{ name: 'desktop_click', args: {}, fromLastResult: { arg: 'ref_id', pattern: String.raw`Press me\\?"\s*,\s*\\?"ref_id\\?"\s*:\s*\\?"(@[A-Za-z0-9]+:e\d+)` } }] },
        { kind: 'tools', calls: [{ name: 'desktop_list_apps', args: {} }] },
        { kind: 'tools', calls: [{ name: 'desktop_snapshot', args: {}, fromLastResult: { arg: 'app', pattern: String.raw`name\\?"\s*:\s*\\?"(python3[.0-9]*)` } }] },
        { kind: 'text', chunks: ['Pressed it.'] },
      ],
    };
    model = await startMockModelServer({ scenarios: { desk } });
    const fixtures = mkdtempSync(join(resolve('.work'), 'it-cu-fixture-'));
    const agents = builtInAgents(fixtures);
    h = await startHarness({
      name: 'desktop', model, agentsFrom: agents, envText: '',
      prepare: (p) => ({
        ...computerUseEnv({ home: p.home, pid: process.pid, projectDir: dirname(p.agentsDir), agentBrowser: null, chrome: null }),
        DOCKER_AGENT_DESKTOP_MCP_DIR: dirname(agentDesktop), DOCKER_AGENT_DESKTOP_MEMORY_DB: join(p.home, 'memory', 'memory.db'),
        DISPLAY: display, DBUS_SESSION_BUS_ADDRESS: bus, XDG_SESSION_TYPE: 'x11', GDK_BACKEND: 'x11',
      }),
    });
    rmSync(fixtures, { recursive: true, force: true });
  }, 900_000);

  afterAll(async () => {
    await h?.close();
    await model?.close();
    for (const p of procs.reverse()) {
      try {
        process.kill(-p.pid!, 'SIGTERM');
      } catch {
        // already gone
      }
    }
    if (busPid) {
      try {
        process.kill(busPid, 'SIGTERM');
      } catch {
        // already gone
      }
    }
  });

  it('the snapshot lists the button; a click on its ref asks and presses it', async () => {
    const s = await h.api.createSession({ working_dir: h.project });
    const t = new TurnController(h.api, s.id!);
    const asked = await runTurn(t, 'assistant', '[[desk]] press the button', () => 'approve');
    const rows = toolRows(t);
    expect(asked).toEqual(['desktop_click']);
    const snaps = rows.filter((r) => r.name === 'desktop_snapshot');
    expect(snaps[0]!.response).toContain('Press me');
    expect(rows.find((r) => r.name === 'desktop_click')!.isError).toBe(false);
    expect(snaps[1]!.response).toContain('Pressed');
    expect(readFileSync(join(h.home, 'projects', 'proj', 'runtime.log'), 'utf8')).not.toContain('NOT-FOUND');
  }, 600_000);
});
