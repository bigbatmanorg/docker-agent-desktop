// MCP servers of an agent (roadmap 0.5 milestone 11): the servers configured in a resolved agent
// file (GET /api/agents/:id) without any env or header value, their tools as `docker-agent debug
// toolsets --json` lists them, and adding a server to an agent file as text. Facts
// (docs/DOCKER-AGENT-FACTS.md "MCP servers"): a toolset with a `name` prefixes its tools with
// `<name>_`, and its `tools:` filter takes the prefixed names.

import type { ToolsetConfig } from '../client/api.ts';
import type { AgentTools, ToolInfo } from './tools.ts';

export type { ToolsetConfig };

export interface McpServer {
  /** The agent of the file (team member) that uses it. */
  agent: string;
  /** Toolset name, or "" when the file gives none. */
  name: string;
  kind: 'local' | 'remote' | 'catalog';
  /** Local: the command and its arguments; remote: the address; catalog: the ref. */
  command?: string;
  args?: string[];
  url?: string;
  transport?: string;
  ref?: string;
  /** Names only: values are never kept (they may be secrets). */
  envNames: string[];
  headerNames: string[];
  filter: string[];
}

export function mcpServers(config: { agents?: { Name?: string; name?: string; toolsets?: ToolsetConfig[] }[] } | null | undefined): McpServer[] {
  const out: McpServer[] = [];
  for (const a of config?.agents ?? []) {
    for (const t of a.toolsets ?? []) {
      if (t.type !== 'mcp') continue;
      const base = { agent: a.Name ?? a.name ?? '?', name: t.name ?? '', envNames: Object.keys(t.env ?? {}).sort(), filter: t.tools ?? [] };
      if (t.remote?.url) out.push({ ...base, kind: 'remote', url: t.remote.url, transport: t.remote.transport_type || 'streamable', headerNames: Object.keys(t.remote.headers ?? {}).sort() });
      else if (t.ref) out.push({ ...base, kind: 'catalog', ref: t.ref, headerNames: [] });
      else out.push({ ...base, kind: 'local', command: t.command ?? '', args: t.args ?? [], headerNames: [] });
    }
  }
  return out;
}

export { parseToolsets, type AgentTools, type ToolInfo } from './tools.ts';

/**
 * The MCP tools of one server: by its name prefix when it has a name; a server without a name gets
 * the MCP tools no named server of the same agent claims.
 */
export function toolsOf(server: McpServer, all: AgentTools[], servers: McpServer[]): ToolInfo[] {
  const tools = (all.find((a) => a.agent === server.agent)?.tools ?? []).filter((t) => t.category === 'mcp');
  if (server.name) return tools.filter((t) => t.name.startsWith(`${server.name}_`));
  const prefixes = servers.filter((s) => s.agent === server.agent && s.name).map((s) => `${s.name}_`);
  return tools.filter((t) => !prefixes.some((p) => t.name.startsWith(p)));
}

export interface NewServer {
  name: string;
  kind: 'local' | 'remote';
  command: string;
  args: string[];
  url: string;
  transport: 'streamable' | 'sse';
  /** Tool names as the server calls them; written with the `<name>_` prefix. */
  tools: string[];
  /** A variable in DOCKER_AGENT_DESKTOP_HOME/.env the server needs: an env variable (local) or a Bearer header (remote). */
  secretVar: string;
}

export const SERVER_NAME = /^[A-Za-z][A-Za-z0-9_-]{0,39}$/;
export const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;

/** What is wrong with the form, or null. */
export function serverProblem(s: NewServer, taken: string[]): string | null {
  if (!SERVER_NAME.test(s.name)) return 'The name starts with a letter and has only letters, digits, - and _ (40 at most).';
  if (taken.includes(s.name)) return `This agent already has a server named ${s.name}.`;
  if (s.kind === 'local' && !s.command.trim()) return 'Give the command that starts the server.';
  if (s.kind === 'remote') {
    let u: URL;
    try {
      u = new URL(s.url);
    } catch {
      return 'Give the server address (http or https).';
    }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return 'Give the server address (http or https).';
  }
  if (s.secretVar && !ENV_NAME.test(s.secretVar)) return 'The secret name has only letters, digits and _ and does not start with a digit.';
  if (s.tools.some((t) => !/^[A-Za-z0-9_.-]+$/.test(t))) return 'Tool names have only letters, digits, ., - and _.';
  return null;
}

const q = (s: string) => JSON.stringify(s);

/** The toolset as YAML lines, the first starting with "- " (JSON strings are YAML double-quoted scalars). */
export function toolsetLines(s: NewServer): string[] {
  const lines = ['- type: mcp', `  name: ${q(s.name)}`];
  if (s.kind === 'local') {
    lines.push(`  command: ${q(s.command.trim())}`);
    if (s.args.length) lines.push(`  args: [${s.args.map(q).join(', ')}]`);
    if (s.secretVar) lines.push('  env:', `    ${s.secretVar}: ${q('${' + s.secretVar + '}')}`);
  } else {
    lines.push('  remote:', `    url: ${q(s.url.trim())}`, `    transport_type: ${q(s.transport)}`);
    if (s.secretVar) lines.push('    headers:', `      Authorization: ${q('Bearer ${' + s.secretVar + '}')}`);
  }
  if (s.tools.length) lines.push(`  tools: [${s.tools.map((t) => q(`${s.name}_${t}`)).join(', ')}]`);
  return lines;
}

const indentOf = (l: string) => l.length - l.trimStart().length;
const isContent = (l: string) => l.trim() !== '' && !l.trimStart().startsWith('#');
const keyRe = (key: string) => new RegExp(`^\\s*(["']?)${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\1\\s*:(.*)$`);

/** Where an agent's toolsets are in the lines of an agent file (block style only). */
interface ToolsetsBlock {
  /** The agent's key line and the end of its block. */
  at: number;
  end: number;
  childIndent: number;
  /** The `toolsets:` line, or -1; its list ends before tsEnd. */
  tsAt: number;
  tsEnd: number;
  itemIndent: number;
  /** The last line of lines[from, to) that belongs to the block (see below). */
  lastContent(from: number, to: number): number;
}

function toolsetsBlock(lines: string[], agent: string, cannot: (why: string) => Error): ToolsetsBlock {
  const agentsAt = lines.findIndex((l) => /^agents\s*:/.test(l));
  if (agentsAt < 0) throw cannot('no top-level "agents:" block');
  if (isContent(lines[agentsAt]!.replace(/^agents\s*:/, '')) ) throw cannot('"agents:" is not a block');
  // The agents block: until the next top-level key.
  let agentsEnd = lines.length;
  for (let i = agentsAt + 1; i < lines.length; i++) if (isContent(lines[i]!) && indentOf(lines[i]!) === 0) { agentsEnd = i; break; }
  const first = lines.slice(agentsAt + 1, agentsEnd).find(isContent);
  if (!first) throw cannot('no agents');
  const agentIndent = indentOf(first);
  const re = keyRe(agent);
  let at = -1;
  for (let i = agentsAt + 1; i < agentsEnd; i++) {
    const l = lines[i]!;
    if (isContent(l) && indentOf(l) === agentIndent && re.test(l)) { at = i; break; }
  }
  if (at < 0) throw cannot(`no agent "${agent}"`);
  if (isContent(re.exec(lines[at]!)![2]!)) throw cannot(`"${agent}" is not a block`);
  let end = agentsEnd;
  for (let i = at + 1; i < agentsEnd; i++) if (isContent(lines[i]!) && indentOf(lines[i]!) <= agentIndent) { end = i; break; }
  const body = lines.slice(at + 1, end);
  const firstChild = body.find(isContent);
  const childIndent = firstChild ? indentOf(firstChild) : agentIndent + 2;
  // The last line that belongs to the block: content, or a comment indented deeper than the keys
  // (a comment at the key indent belongs to the key after it).
  const lastContent = (from: number, to: number) => {
    for (let i = to - 1; i >= from; i--) if (isContent(lines[i]!) || (lines[i]!.trim() !== '' && indentOf(lines[i]!) > childIndent)) return i;
    return from - 1;
  };
  const tsAt = lines.findIndex((l, i) => i > at && i < end && isContent(l) && indentOf(l) === childIndent && /^\s*toolsets\s*:/.test(l));
  let tsEnd = end;
  let itemIndent = childIndent + 2;
  if (tsAt >= 0) {
    const rest = lines[tsAt]!.replace(/^\s*toolsets\s*:/, '').trim();
    if (rest && rest !== '[]' && !rest.startsWith('#')) throw cannot('"toolsets" is written in flow style');
    for (let i = tsAt + 1; i < end; i++) {
      const l = lines[i]!;
      if (!isContent(l)) continue;
      if (indentOf(l) < childIndent || (indentOf(l) === childIndent && !l.trimStart().startsWith('-'))) { tsEnd = i; break; }
    }
    const item = lines.slice(tsAt + 1, tsEnd).find((l) => isContent(l) && l.trimStart().startsWith('-'));
    if (item) itemIndent = indentOf(item);
  }
  return { at, end, childIndent, tsAt, tsEnd, itemIndent, lastContent };
}

const splitLines = (text: string) => ({ crlf: text.includes('\r\n'), lines: text.replace(/\r\n/g, '\n').split('\n') });
const joinLines = (lines: string[], crlf: boolean) => (crlf ? lines.join('\r\n') : lines.join('\n'));
const pad = (n: number) => ' '.repeat(n);

/**
 * Adds a toolset to `agents.<agent>.toolsets` of an agent file in block style, keeping every other
 * line as it is (comments, order, CRLF). Throws when the file is written in a way this cannot
 * edit safely (flow style); the user then edits the YAML.
 */
export function addToolset(text: string, agent: string, toolset: string[]): string {
  const { crlf, lines } = splitLines(text);
  const cannot = (why: string) => new Error(`Docker Agent cannot add the toolset to this file (${why}); add it in the YAML with Edit.`);
  const b = toolsetsBlock(lines, agent, cannot);
  let insertAt: number;
  let head: string[] = [];
  if (b.tsAt >= 0) {
    if (lines[b.tsAt]!.replace(/^\s*toolsets\s*:/, '').trim() === '[]') lines[b.tsAt] = `${pad(b.childIndent)}toolsets:`;
    insertAt = Math.max(b.lastContent(b.tsAt + 1, b.tsEnd), b.tsAt) + 1;
  } else {
    insertAt = Math.max(b.lastContent(b.at + 1, b.end), b.at) + 1;
    head = [`${pad(b.childIndent)}toolsets:`];
  }
  lines.splice(insertAt, 0, ...head, ...toolset.map((l) => pad(b.itemIndent) + l));
  return joinLines(lines, crlf);
}

/** The value of `key:` in one YAML line of a list item (`- type: x` or `  type: "x"`), unquoted. */
function itemValue(line: string, key: string): string | null {
  const m = new RegExp(`^\\s*(?:-\\s+)?${key}\\s*:\\s*(.*?)\\s*(?:#.*)?$`).exec(line);
  if (!m) return null;
  return m[1]!.replace(/^(["'])(.*)\1$/, '$2');
}

/**
 * Removes the `index`-th toolset (file order) of `agents.<agent>.toolsets`: exactly the lines of
 * that list item, after checking it is the expected type and name. When it was the last one, the
 * `toolsets:` line goes too. Other lines stay as they are (comments, order, CRLF). Throws for flow
 * style, a one-line `- {…}` item, or an item that is not the expected one.
 */
export function removeToolset(text: string, agent: string, index: number, expect: { type: string; name?: string }): string {
  const { crlf, lines } = splitLines(text);
  const cannot = (why: string) => new Error(`Docker Agent cannot remove the toolset from this file (${why}); remove it in the YAML with Edit.`);
  const b = toolsetsBlock(lines, agent, cannot);
  if (b.tsAt < 0) throw cannot(`"${agent}" has no toolsets list`);
  const starts: number[] = [];
  for (let i = b.tsAt + 1; i < b.tsEnd; i++) {
    const l = lines[i]!;
    if (isContent(l) && indentOf(l) === b.itemIndent && l.trimStart().startsWith('-')) starts.push(i);
  }
  const from = starts[index];
  if (from === undefined) throw cannot(`it has no toolset number ${index + 1}`);
  const next = starts[index + 1] ?? b.tsEnd;
  // The item's last line: content, or a comment indented deeper than the dash (a comment at the
  // dash's indent belongs to the item after it).
  let to = from + 1;
  for (let i = next - 1; i > from; i--) {
    const l = lines[i]!;
    if (isContent(l) || (l.trim() !== '' && indentOf(l) > b.itemIndent)) { to = i + 1; break; }
  }
  const item = lines.slice(from, to);
  if (/^\s*-\s*[{[]/.test(item[0]!)) throw cannot('the toolset is written in flow style');
  const own = item.filter((l, i) => i === 0 || indentOf(l) === b.itemIndent + 2);
  const value = (key: string) => own.map((l) => itemValue(l, key)).find((v) => v !== null) ?? null;
  if (value('type') !== expect.type || (value('name') ?? '') !== (expect.name ?? '')) {
    throw cannot('the file changed: that toolset is not where it was');
  }
  lines.splice(from, to - from);
  if (starts.length === 1) {
    // Nothing is left in the list: the key goes too, with the lines between it and the item.
    const tsTo = from;
    if (lines.slice(b.tsAt + 1, tsTo).every((l) => l.trim() === '')) lines.splice(b.tsAt, tsTo - b.tsAt);
    else lines[b.tsAt] = `${pad(b.childIndent)}toolsets: []`;
  }
  return joinLines(lines, crlf);
}
