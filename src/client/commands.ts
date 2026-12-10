// Agent slash commands (roadmap 0.5 milestone 6). Ported from
// packages/agent-client/src/controller/commands.ts (old project, MIT); `${args…}` placeholders are
// now resolved by the client.
//
// docker-agent v1.168.1 (docs/DOCKER-AGENT-FACTS.md "Slash commands"):
//  - GET /api/agents lists only the root agent's command names; the definitions
//    ({description, instruction, agent, url}) come from GET /api/agents/:id, unexpanded.
//  - The runtime looks commands up on the session's CURRENT agent. The HTTP server resolves only
//    commands with `agent:` (it switches the current agent, for the following turns too until the
//    runtime restarts — the switch is kept in memory only — and sends
//    the resolved instruction, or only the arguments when there is none). Any other `/name` reaches
//    the model as typed, so the client resolves it as ResolveCommand (pkg/runtime/commands.go)
//    would: arguments appended with a space unless the instruction uses `${args…}`.
//  - Other `${…}` JavaScript and `!tool(…)` calls need the terminal UI: not supported.
//  - `url:` commands open a URL ({{session_id}} replaced, query-escaped).

export interface AgentCommand {
  name: string;
  description: string;
  instruction: string;
  agent: string;
  url: string;
}

export type CommandResolution =
  /** Not a command of the current agent: the text is sent as typed. */
  | { kind: 'none' }
  /** Resolved by Docker Agent: this text is sent instead of what was typed. */
  | { kind: 'prompt'; command: AgentCommand; text: string }
  /** Agent-switch command: sent as typed; the runtime switches the agent and resolves it. */
  | { kind: 'server'; command: AgentCommand; text: string; targetAgent: string }
  /** Opens a URL instead of sending a message. */
  | { kind: 'url'; command: AgentCommand; url: string }
  /** Cannot be run from Docker Agent: not sent. */
  | { kind: 'unsupported'; command: AgentCommand; reason: string };

interface RawCommand {
  description?: unknown;
  instruction?: unknown;
  agent?: unknown;
  url?: unknown;
}

const s = (v: unknown) => (typeof v === 'string' ? v : '');

/** The root agent of a config: the one named "root", else the first (upstream convention). */
function rootOf<T extends { Name?: string; name?: string }>(agents: T[]): T | undefined {
  return agents.find((a) => (a.Name ?? a.name) === 'root') ?? agents[0];
}

/** Commands of one agent of a resolved config (GET /api/agents/:id); the root agent when no name is given. */
export function agentCommands(config: unknown, agentName: string | null): AgentCommand[] {
  const list = (config as { agents?: unknown } | null)?.agents;
  const agents = Array.isArray(list) ? (list as { Name?: string; name?: string; commands?: unknown }[]) : [];
  const agent = agentName ? agents.find((a) => (a.Name ?? a.name) === agentName) : rootOf(agents);
  const raw = agent?.commands;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return [];
  const out: AgentCommand[] = [];
  for (const [name, v] of Object.entries(raw as Record<string, unknown>)) {
    const c: RawCommand = typeof v === 'string' ? { instruction: v } : v && typeof v === 'object' ? (v as RawCommand) : {};
    out.push({ name, description: s(c.description), instruction: s(c.instruction), agent: s(c.agent), url: s(c.url) });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/** Upstream Command.DisplayText. */
export function commandDisplayText(c: AgentCommand): string {
  return c.description || c.instruction || (c.url ? `Open ${c.url}` : '') || (c.agent ? `Switch to ${c.agent}` : '');
}

/** Upstream tokenize: split on spaces, quotes group and are removed. */
export function tokenize(input: string): string[] {
  const tokens: string[] = [];
  let cur = '';
  let quote = '';
  for (const ch of input) {
    if (!quote && (ch === '"' || ch === "'")) quote = ch;
    else if (ch === quote) quote = '';
    else if (ch === ' ' && !quote) {
      if (cur) tokens.push(cur);
      cur = '';
    } else cur += ch;
  }
  if (cur) tokens.push(cur);
  return tokens;
}

const ARGS_PLACEHOLDER = /\$\{args[^}]*\}/;
const EXPR = /\$\{([^}]*)\}/g;

/** One `${…}` expression Docker Agent can evaluate itself (JavaScript semantics), or null. */
function evalArgs(expr: string, args: string[]): string | null {
  const e = expr.trim();
  if (e === 'args') return args.join(',');
  if (e === 'args.length') return String(args.length);
  let m = /^args\[(\d+)\]$/.exec(e);
  if (m) return args[Number(m[1])] ?? 'undefined';
  m = /^args\.join\(\s*(?:"([^"\\]*)"|'([^'\\]*)')\s*\)$/.exec(e);
  if (m) return args.join(m[1] ?? m[2] ?? '');
  if (/^args\.join\(\s*\)$/.test(e)) return args.join(',');
  return null;
}

export function resolveSlashCommand(input: string, commands: readonly AgentCommand[], sessionId: string): CommandResolution {
  if (!input.startsWith('/')) return { kind: 'none' };
  const sp = input.indexOf(' ');
  const head = sp === -1 ? input : input.slice(0, sp);
  const rest = sp === -1 ? '' : input.slice(sp + 1);
  const command = commands.find((c) => c.name === head.slice(1));
  if (!command) return { kind: 'none' };
  if (command.agent) return { kind: 'server', command, text: input, targetAgent: command.agent };
  if (command.url) {
    const url = command.url.replaceAll('{{session_id}}', encodeURIComponent(sessionId));
    if (!/^https?:\/\//i.test(url)) return { kind: 'unsupported', command, reason: 'Docker Agent opens only http and https links.' };
    return { kind: 'url', command, url };
  }
  if (!command.instruction) return { kind: 'unsupported', command, reason: 'The command has no instruction, agent or URL.' };
  if (/![A-Za-z0-9_]+\(/.test(command.instruction)) {
    return { kind: 'unsupported', command, reason: 'This command runs a tool with !tool(…), which only docker-agent\'s terminal UI does. Docker Agent does not send it.' };
  }
  const args = tokenize(rest);
  let unsupported = false;
  let text = command.instruction.replace(EXPR, (all, expr: string) => {
    const v = evalArgs(expr, args);
    if (v === null) unsupported = true;
    return v ?? all;
  });
  if (unsupported) {
    return { kind: 'unsupported', command, reason: 'This command uses a ${…} expression other than the arguments, which only docker-agent\'s terminal UI evaluates. Docker Agent does not send it.' };
  }
  if (rest && !ARGS_PLACEHOLDER.test(command.instruction)) text += ` ${rest}`;
  return { kind: 'prompt', command, text };
}

/** Commands matching what was typed so far (for the palette): `/` then a name prefix, no space. */
export function matchCommands(input: string, commands: readonly AgentCommand[]): AgentCommand[] {
  if (!input.startsWith('/') || input.includes(' ') || input.includes('\n')) return [];
  const q = input.slice(1).toLowerCase();
  return commands.filter((c) => c.name.toLowerCase().startsWith(q));
}
