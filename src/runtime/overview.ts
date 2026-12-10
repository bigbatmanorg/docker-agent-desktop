// The Agents overview (roadmap 0.8 milestone 16): a resolved agent file (GET /api/agents/:id) as a
// team tree from the root through `sub_agents`, each member with its built-in toolsets as chips.
// MCP servers are listed by McpPanel and skills by SkillsPanel, so they are not chips here.
import type { AgentFileConfig } from '../client/api.ts';
import { computerUseOf } from './computer-use.ts';

export interface TeamNode {
  name: string;
  description: string;
  model: string;
  /** Built-in toolset types in file order, without duplicates (filesystem, shell, memory, …). */
  tools: string[];
  /** Number of MCP toolsets of this member, browser/desktop not counted. */
  mcp: number;
  /** Browser use and computer use (milestone 18), in that order. */
  computer: ('browser' | 'desktop')[];
  children: TeamNode[];
}

/**
 * The tree from `root` (or the first agent) through `sub_agents`. A member reached twice is shown
 * once, so a cycle in a file cannot loop; members no path reaches are added after the root.
 */
export function teamTree(config: AgentFileConfig | null | undefined): TeamNode[] {
  const members = (config?.agents ?? []).map((a) => ({ ...a, id: a.Name ?? a.name ?? '?' }));
  if (!members.length) return [];
  const byName = new Map(members.map((m) => [m.id, m]));
  const seen = new Set<string>();
  const node = (id: string): TeamNode | null => {
    const m = byName.get(id);
    if (!m || seen.has(id)) return null;
    seen.add(id);
    const types = (m.toolsets ?? []).map((t) => t.type ?? '').filter((t) => t && t !== 'mcp');
    return {
      name: id,
      description: m.description ?? '',
      model: m.model ?? '',
      tools: [...new Set(types)],
      mcp: (m.toolsets ?? []).filter((t) => t.type === 'mcp' && !computerUseOf(t)).length,
      computer: (['browser', 'desktop'] as const).filter((k) => (m.toolsets ?? []).some((t) => computerUseOf(t) === k)),
      children: (m.sub_agents ?? []).map(node).filter((n): n is TeamNode => !!n),
    };
  };
  const root = byName.has('root') ? 'root' : members[0]!.id;
  const out = [node(root)!];
  for (const m of members) {
    const n = node(m.id);
    if (n) out.push(n);
  }
  return out;
}

/** The one line a "Change with builder" chat starts with. */
export function builderPrompt(agent: { name: string; source: 'built-in' | 'global' | 'project' } | null): string {
  if (!agent) return 'Create a new agent: ';
  const where = agent.source === 'built-in' ? 'built-in' : agent.source === 'global' ? 'global layer' : 'this folder';
  return `Change agent \`${agent.name}\` (${where}): `;
}
