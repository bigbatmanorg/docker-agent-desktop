// Ported from packages/test-fixtures/src/mcp-server.ts (old project, MIT).
// DEV/CI ONLY. A small deterministic MCP server speaking newline-delimited
// JSON-RPC 2.0 over stdio (the MCP stdio transport), launched by the REAL
// docker-agent runtime through an agent `type: mcp` toolset with `command:`
// (spec 06 E15). It is never shipped in the desktop app and has no
// dependencies, so it can be started with plain `node mcp-server.ts`.
//
// Surface (deterministic):
//  * tools
//      echo           readOnlyHint → returns "echo: <text>"
//      write_note     destructive  → appends the note to MCP_FIXTURE_NOTES (real side effect)
//      ask_choice     sends an `elicitation/create` request to the client and
//                     returns the user's answer ("elicitation <action>: <json>")
//      add_late_tool  registers `late_tool` and emits notifications/tools/list_changed
//  * prompts: greeting(name)          (the runtime only consumes prompts from the TUI)
//  * resources: fixture://readme      (advertised; used to prove whether the
//                                     runtime lists/reads/subscribes to resources)
//
// Every received JSON-RPC message (method or response) is appended as one JSON
// line to $MCP_FIXTURE_LOG when set, so tests can assert exactly what the
// runtime asked of the server (e.g. a second tools/list after list_changed).

import { appendFileSync, realpathSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

type Json = null | boolean | number | string | Json[] | { [k: string]: Json };
interface Msg {
  jsonrpc: '2.0';
  id?: number | string;
  method?: string;
  params?: Record<string, unknown>;
  result?: unknown;
  error?: { code: number; message: string };
}

export const FIXTURE_SERVER_NAME = 'docker-agent-desktop-mcp-fixture';
const SUPPORTED_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];

const logFile = process.env.MCP_FIXTURE_LOG;
const notesFile = process.env.MCP_FIXTURE_NOTES;
const log = (dir: 'in' | 'out', m: Msg) => {
  if (logFile) appendFileSync(logFile, `${JSON.stringify({ dir, t: Date.now(), method: m.method ?? null, id: m.id ?? null, ...(m.method === 'tools/call' ? { tool: (m.params as { name?: string }).name } : {}) })}\n`);
};

const send = (m: Msg) => {
  log('out', m);
  process.stdout.write(`${JSON.stringify(m)}\n`);
};

const tools: Record<string, unknown>[] = [
  {
    name: 'echo',
    title: 'Echo',
    description: 'Echo the given text back (fixture, read-only).',
    inputSchema: { type: 'object', properties: { text: { type: 'string', description: 'Text to echo' } }, required: ['text'] },
    annotations: { readOnlyHint: true, title: 'Echo' },
  },
  {
    name: 'write_note',
    title: 'Write note',
    description: 'Append a note to the fixture notes file (fixture, side effect; requires approval).',
    inputSchema: { type: 'object', properties: { note: { type: 'string', description: 'Note text' } }, required: ['note'] },
    annotations: { readOnlyHint: false, destructiveHint: true, title: 'Write note' },
  },
  {
    name: 'ask_choice',
    title: 'Ask choice',
    description: 'Ask the user to pick a flavour through an MCP elicitation and return the answer.',
    inputSchema: { type: 'object', properties: { question: { type: 'string' } } },
    annotations: { readOnlyHint: true, title: 'Ask choice' },
  },
  {
    name: 'add_late_tool',
    title: 'Add late tool',
    description: 'Register an extra tool and notify the client with notifications/tools/list_changed.',
    inputSchema: { type: 'object', properties: {} },
    annotations: { readOnlyHint: true },
  },
];
const lateTool = { name: 'late_tool', description: 'Registered after add_late_tool ran.', inputSchema: { type: 'object', properties: {} }, annotations: { readOnlyHint: true } };
let lateAdded = false;

let nextServerId = 1;
const pendingClient = new Map<number, (m: Msg) => void>();
/** Server → client request (e.g. elicitation/create); resolves with the client's response. */
function request(method: string, params: Record<string, unknown>): Promise<Msg> {
  const id = nextServerId++;
  return new Promise((resolve) => {
    pendingClient.set(id, resolve);
    send({ jsonrpc: '2.0', id: `srv-${id}`, method, params });
  });
}

const text = (t: string, isError = false) => ({ content: [{ type: 'text', text: t }], ...(isError ? { isError: true } : {}) });

async function callTool(name: string, args: Record<string, unknown>): Promise<unknown> {
  switch (name) {
    case 'echo':
      return text(`echo: ${String(args.text ?? '')}`);
    case 'write_note': {
      const note = String(args.note ?? '');
      if (notesFile) appendFileSync(notesFile, `${note}\n`);
      return text(`note stored: ${note}`);
    }
    case 'ask_choice': {
      const r = await request('elicitation/create', {
        message: String(args.question ?? 'Pick a flavour'),
        requestedSchema: { type: 'object', properties: { flavour: { type: 'string', title: 'Flavour', enum: ['vanilla', 'chocolate', 'mint'] } }, required: ['flavour'] },
      });
      if (r.error) return text(`elicitation error: ${r.error.message}`, true);
      const res = (r.result ?? {}) as { action?: string; content?: Json };
      return text(`elicitation ${res.action ?? 'unknown'}: ${JSON.stringify(res.content ?? null)}`);
    }
    case 'add_late_tool':
      lateAdded = true;
      // Notify first and give the client time to re-list before the call returns.
      send({ jsonrpc: '2.0', method: 'notifications/tools/list_changed' });
      await new Promise((r) => setTimeout(r, 500));
      return text('late_tool registered');
    case 'late_tool':
      if (lateAdded) return text('late tool ran');
      break;
  }
  return text(`unknown tool: ${name}`, true);
}

async function handle(m: Msg): Promise<void> {
  log('in', m);
  // Response to a server → client request.
  if (m.method === undefined && m.id !== undefined) {
    const n = Number(String(m.id).replace(/^srv-/, ''));
    const r = pendingClient.get(n);
    pendingClient.delete(n);
    r?.(m);
    return;
  }
  if (m.id === undefined) return; // client notification (initialized, cancelled, ...)
  const reply = (result: unknown) => send({ jsonrpc: '2.0', id: m.id!, result });
  const fail = (code: number, message: string) => send({ jsonrpc: '2.0', id: m.id!, error: { code, message } });
  const p = m.params ?? {};
  switch (m.method) {
    case 'initialize': {
      const asked = String(p.protocolVersion ?? '');
      reply({
        protocolVersion: SUPPORTED_VERSIONS.includes(asked) ? asked : SUPPORTED_VERSIONS[1],
        capabilities: { tools: { listChanged: true }, prompts: { listChanged: false }, resources: { subscribe: true, listChanged: true } },
        serverInfo: { name: FIXTURE_SERVER_NAME, version: '1.0.0' },
        instructions: 'Deterministic Docker Agent Desktop MCP test fixture.',
      });
      return;
    }
    case 'ping':
      return reply({});
    case 'tools/list':
      return reply({ tools: lateAdded ? [...tools, lateTool] : tools });
    case 'tools/call':
      return reply(await callTool(String(p.name), (p.arguments ?? {}) as Record<string, unknown>));
    case 'prompts/list':
      return reply({ prompts: [{ name: 'greeting', description: 'Greets someone (fixture prompt).', arguments: [{ name: 'name', required: true }] }] });
    case 'prompts/get':
      return reply({ messages: [{ role: 'user', content: { type: 'text', text: `Say hello to ${String((p.arguments as { name?: string } | undefined)?.name ?? 'nobody')}.` } }] });
    case 'resources/list':
      return reply({ resources: [{ uri: 'fixture://readme', name: 'readme', mimeType: 'text/plain' }] });
    case 'resources/read':
      return reply({ contents: [{ uri: 'fixture://readme', mimeType: 'text/plain', text: 'Fixture readme.' }] });
    case 'resources/subscribe':
    case 'resources/unsubscribe':
    case 'logging/setLevel':
      return reply({});
    default:
      return fail(-32601, `Method not found: ${m.method}`);
  }
}

/** Absolute path of this fixture (for agent YAML `args:`). */
export const MCP_FIXTURE_PATH = fileURLToPath(import.meta.url);

/** Agent YAML toolset block (indented for `agents.<name>.toolsets`) launching this fixture with the current node. */
export function mcpFixtureToolsetYaml(opts: { name?: string; log?: string; notes?: string; indent?: string } = {}): string {
  const i = opts.indent ?? '      ';
  const env = { ...(opts.log ? { MCP_FIXTURE_LOG: opts.log } : {}), ...(opts.notes ? { MCP_FIXTURE_NOTES: opts.notes } : {}) };
  return [
    `${i}- type: mcp`,
    `${i}  name: ${opts.name ?? 'fixture'}`,
    `${i}  command: ${JSON.stringify(process.execPath)}`,
    `${i}  args: [${JSON.stringify(MCP_FIXTURE_PATH)}]`,
    ...(Object.keys(env).length ? [`${i}  env:`, ...Object.entries(env).map(([k, v]) => `${i}    ${k}: ${JSON.stringify(v)}`)] : []),
  ].join('\n');
}

const isMain = (() => {
  try {
    return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(MCP_FIXTURE_PATH);
  } catch {
    return false;
  }
})();

if (isMain) {
  const rl = createInterface({ input: process.stdin });
  rl.on('line', (line) => {
    if (!line.trim()) return;
    let m: Msg;
    try {
      m = JSON.parse(line) as Msg;
    } catch {
      send({ jsonrpc: '2.0', id: 0, error: { code: -32700, message: 'Parse error' } });
      return;
    }
    void handle(m).catch((e: unknown) => {
      if (m.id !== undefined) send({ jsonrpc: '2.0', id: m.id, error: { code: -32603, message: String(e) } });
    });
  });
  rl.on('close', () => process.exit(0));
}
