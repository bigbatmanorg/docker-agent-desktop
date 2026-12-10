// The tools of an agent (1.2 M1): what `docker-agent debug toolsets --json` lists for each team
// member, and those tools placed under the toolsets the resolved agent file configures. Discovery
// starts the agent's toolsets (MCP servers included), so it only runs when the user asks; its last
// result is kept per staged agent file and its content, so an edited file needs a new discovery.
// Fact (probe 2026-12-10, v1.168.1, test/fixtures/debug-toolsets-v1.168.1.json): each tool has
// name, category, description, parameters (JSON Schema), annotations and outputSchema; a built-in
// tool's category is its toolset type, MCP tools have category "mcp", and tools no toolset gives
// (transfer_task for sub-agents) have their own category.
import type { AgentFileConfig, ToolsetConfig } from '../client/api.ts';

export interface ToolAnnotations { title?: string; readOnlyHint?: boolean; destructiveHint?: boolean; idempotentHint?: boolean; openWorldHint?: boolean }

export interface ToolInfo {
  name: string;
  category: string;
  description: string;
  annotations?: ToolAnnotations;
  /** The input JSON Schema, when docker-agent gives one and it is not too large to keep. */
  parameters?: Record<string, unknown>;
  outputSchema?: unknown;
  /** The schemas were larger than MAX_SCHEMA and were not kept. */
  schemaTooLarge?: boolean;
}
export interface AgentTools { agent: string; tools: ToolInfo[] }

/** Schemas over this size (JSON characters) are not kept: the view says "too large" instead. */
export const MAX_SCHEMA = 64 * 1024;

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown) => (typeof v === 'string' ? v : '');

function annotationsOf(v: unknown): ToolAnnotations | undefined {
  if (!isObj(v)) return undefined;
  const a: ToolAnnotations = {};
  if (typeof v.title === 'string') a.title = v.title;
  for (const k of ['readOnlyHint', 'destructiveHint', 'idempotentHint', 'openWorldHint'] as const) if (typeof v[k] === 'boolean') a[k] = v[k];
  return a;
}

function toolOf(v: unknown): ToolInfo | null {
  if (!isObj(v) || typeof v.name !== 'string' || !v.name) return null;
  const t: ToolInfo = { name: v.name, category: str(v.category), description: str(v.description) };
  const ann = annotationsOf(v.annotations);
  if (ann) t.annotations = ann;
  const size = JSON.stringify([v.parameters ?? null, v.outputSchema ?? null]).length;
  if (size > MAX_SCHEMA) t.schemaTooLarge = true;
  else {
    if (isObj(v.parameters)) t.parameters = v.parameters;
    if (v.outputSchema !== undefined) t.outputSchema = v.outputSchema;
  }
  return t;
}

/**
 * Parses `debug toolsets --json` output: an array of {agent, tools}, or null when no agent has
 * tools. Unknown fields are ignored and entries without a name are skipped; anything that is not
 * that array is an error, never an empty list.
 */
export function parseToolsets(json: string): AgentTools[] {
  let v: unknown;
  try {
    v = JSON.parse(json.trim() || 'null');
  } catch {
    throw new Error('docker-agent listed the tools in a form Docker Agent cannot read (not JSON).');
  }
  if (v === null) return [];
  if (!Array.isArray(v)) throw new Error('docker-agent listed the tools in a form Docker Agent cannot read (not a list).');
  return v.filter(isObj).filter((a) => typeof a.agent === 'string').map((a) => ({
    agent: a.agent as string,
    tools: (Array.isArray(a.tools) ? a.tools : []).map(toolOf).filter((t): t is ToolInfo => !!t),
  }));
}

export interface SchemaParam { name: string; type: string; required: boolean; description: string }

/** The top-level parameters of an input schema, in schema order. */
export function schemaParams(schema: Record<string, unknown> | undefined): SchemaParam[] {
  const props = schema && isObj(schema.properties) ? schema.properties : {};
  const required = new Set(Array.isArray(schema?.required) ? schema.required.filter((r): r is string => typeof r === 'string') : []);
  return Object.entries(props).map(([name, p]) => {
    const raw = isObj(p) ? p.type : undefined;
    const types = (Array.isArray(raw) ? raw : [raw]).filter((x): x is string => typeof x === 'string');
    const shown = types.filter((x) => x !== 'null');
    let type = shown.join(' or ') || (isObj(p) && (p.enum || p.anyOf || p.oneOf) ? 'one of several' : 'any');
    if (types.includes('null')) type += ', optional';
    return { name, type, required: required.has(name), description: isObj(p) ? str(p.description) : '' };
  });
}

export interface ToolsetGroup {
  /** Its position in the member's toolsets list of the resolved file. */
  index: number;
  type: string;
  /** Toolset name, or "" when the file gives none. */
  name: string;
  /** The `tools:` filter as written. */
  filter: string[];
  /** Where it comes from, when the file says (MCP command, address or catalog ref). */
  source?: string;
  /** Its tools from the last discovery; null when not discovered, or not attributable to this toolset. */
  tools: ToolInfo[] | null;
  /** Why discovered tools could not be placed under this toolset. */
  unattributed?: string;
}

export interface MemberTools {
  member: string;
  toolsets: ToolsetGroup[];
  /** Discovered tools no configured toolset can be matched to; null when not discovered. */
  other: ToolInfo[] | null;
}

function sourceOf(t: ToolsetConfig): string | undefined {
  if (t.remote?.url) return t.remote.url;
  if (t.ref) return t.ref;
  if (t.command) return [t.command, ...(t.args ?? [])].join(' ');
  return undefined;
}

/**
 * Each member's configured toolsets with the discovered tools placed under them. A tool is placed
 * only when its owner is certain: an MCP tool by its `<name>_` prefix, or under the one unnamed MCP
 * toolset; a built-in tool under the one toolset of its category. Everything else is "other".
 */
export function toolGroups(config: AgentFileConfig | null | undefined, discovered: AgentTools[] | null): MemberTools[] {
  return (config?.agents ?? []).map((a) => {
    const member = a.Name ?? a.name ?? '?';
    const sets = a.toolsets ?? [];
    const all = discovered ? discovered.find((d) => d.agent === member)?.tools ?? [] : null;
    const taken = new Set<string>();
    const mcpNamed = sets.filter((t) => t.type === 'mcp' && t.name).map((t) => `${t.name}_`);
    const unnamedMcp = sets.filter((t) => t.type === 'mcp' && !t.name).length;
    const toolsets: ToolsetGroup[] = sets.map((t, index) => {
      const type = t.type ?? '';
      const g: ToolsetGroup = { index, type, name: t.name ?? '', filter: t.tools ?? [], tools: null };
      const source = sourceOf(t);
      if (source) g.source = source;
      if (!all) return g;
      let mine: ToolInfo[] | null;
      if (type === 'mcp') {
        const mcp = all.filter((x) => x.category === 'mcp');
        if (t.name) mine = mcp.filter((x) => x.name.startsWith(`${t.name}_`));
        else if (unnamedMcp === 1) mine = mcp.filter((x) => !mcpNamed.some((p) => x.name.startsWith(p)));
        else {
          mine = null;
          g.unattributed = 'Several MCP servers without a name: their tools are listed under "Other tools".';
        }
      } else if (sets.filter((s) => s.type === type).length === 1) {
        mine = all.filter((x) => x.category === type);
      } else {
        mine = null;
        g.unattributed = `Several ${type} toolsets: their tools are listed under "Other tools".`;
      }
      if (mine) for (const x of mine) taken.add(x.name);
      g.tools = mine;
      return g;
    });
    return { member, toolsets, other: all ? all.filter((x) => !taken.has(x.name)) : null };
  });
}

/** Whether a tool matches a search (name, title or description, case-insensitive). */
export function toolMatches(t: ToolInfo, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return [t.name, t.annotations?.title ?? '', t.description].some((s) => s.toLowerCase().includes(q));
}

/** FNV-1a of a text, as hex: tells whether a staged agent file changed since a discovery. */
export function textHash(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

export type Discovery =
  | { state: 'done'; at: number; tools: AgentTools[] }
  | { state: 'failed' | 'timeout'; at: number; error: string };
