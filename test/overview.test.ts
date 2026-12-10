// Roadmap 0.8 milestone 16: the Agents overview's team tree and the builder's first line.
import { describe, expect, test } from 'vitest';
import { builderPrompt, teamTree } from '../src/runtime/overview.ts';

describe('teamTree', () => {
  test('a team: root first, sub-agents as children, built-in tools as chips', () => {
    const t = teamTree({
      agents: [
        { Name: 'coder', description: 'writes code', toolsets: [{ type: 'filesystem' }, { type: 'shell' }, { type: 'filesystem' }] },
        { Name: 'root', description: 'leads', model: 'auto', sub_agents: ['coder', 'reviewer'], toolsets: [{ type: 'todo' }, { type: 'mcp', command: 'x' }] },
        { Name: 'reviewer', sub_agents: ['root'] },
      ],
    });
    expect(t).toHaveLength(1);
    expect(t[0]).toMatchObject({ name: 'root', tools: ['todo'], mcp: 1, model: 'auto' });
    expect(t[0]!.children.map((c) => c.name)).toEqual(['coder', 'reviewer']);
    expect(t[0]!.children[0]!.tools).toEqual(['filesystem', 'shell']);
    expect(t[0]!.children[1]!.children).toEqual([]);
  });

  test('an unreached member is listed after the root; empty config is empty', () => {
    expect(teamTree({ agents: [{ name: 'root' }, { name: 'loose' }] }).map((n) => n.name)).toEqual(['root', 'loose']);
    expect(teamTree(null)).toEqual([]);
  });
});

test('builderPrompt names the agent and its layer', () => {
  expect(builderPrompt({ name: 'team', source: 'built-in' })).toBe('Change agent `team` (built-in): ');
  expect(builderPrompt({ name: 'x', source: 'project' })).toBe('Change agent `x` (this folder): ');
  expect(builderPrompt(null)).toBe('Create a new agent: ');
});

test('a legacy script-tools entry is counted as an ordinary MCP toolset, not a chip', () => {
  const [root] = teamTree({ agents: [{ Name: 'root', toolsets: [
    { type: 'mcp', command: 'docker-agent-desktop-mcp', args: ['script-tools', '--group', 'web'] },
    { type: 'mcp', command: 'npx', args: ['x'] },
    { type: 'mcp', command: 'docker-agent-desktop-mcp', args: ['agent-tools'] },
  ] }] });
  expect(root).toMatchObject({ mcp: 3, computer: [] });
  expect(root).not.toHaveProperty('groups');
});

test('browser and desktop are chips, not MCP servers', () => {
  const [root] = teamTree({ agents: [{ Name: 'root', toolsets: [
    { type: 'mcp', command: 'agent-desktop', args: ['mcp'] },
    { type: 'mcp', command: 'C:\\x\\agent-browser.exe', args: ['mcp'] },
    { type: 'mcp', command: 'npx', args: ['x'] },
  ] }] });
  expect(root).toMatchObject({ computer: ['browser', 'desktop'], mcp: 1 });
});
