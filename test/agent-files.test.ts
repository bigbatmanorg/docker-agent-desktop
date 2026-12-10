import { describe, expect, test } from 'vitest';
import { agentNameProblem, agentTemplate, customizeTargets, descriptionOf, effectiveDefault, parseProjectDefault } from '../src/runtime/agent-files.ts';

describe('agent files (milestone 3)', () => {
  test('names: file-name safe, not reserved, not taken', () => {
    expect(agentNameProblem('my-agent_2', ['assistant'])).toBeNull();
    for (const bad of ['', '-x', 'a b', 'a/b', 'a\\b', '..', 'x.yaml', 'é', 'a'.repeat(65)]) expect(agentNameProblem(bad, [])).toMatch(/letters, digits/);
    expect(agentNameProblem('CON', [])).toMatch(/reserved/);
    expect(agentNameProblem('Assistant', ['assistant'])).toMatch(/already exists/);
  });
  test('templates: single and team, description quoted, model auto', () => {
    const single = agentTemplate('helper', 'Says "hi": with colons\nand a newline', 'single');
    expect(single).toContain('description: "Says \\"hi\\": with colons and a newline"');
    expect(single).toContain('model: auto');
    expect(single).not.toContain('sub_agents');
    const team = agentTemplate('crew', 'A crew', 'team');
    expect(team).toMatch(/sub_agents:\n {6}- worker\n {6}- reviewer/);
    expect(team).toContain('  worker:\n');
    expect(team).toContain('  reviewer:\n');
    expect(descriptionOf(team)).toBe('A crew');
  });
  test('customize targets per layer', () => {
    expect(customizeTargets('built-in')).toEqual(['project', 'global']);
    expect(customizeTargets('global')).toEqual(['project']);
    expect(customizeTargets('project')).toEqual([]);
  });
  test('folder default agent', () => {
    expect(parseProjectDefault('{"defaultAgent":"team"}')).toBe('team');
    expect(parseProjectDefault('nope')).toBeNull();
    expect(effectiveDefault('team', 'assistant', ['assistant', 'team'])).toBe('team');
    expect(effectiveDefault('gone', 'assistant', ['assistant'])).toBe('assistant');
    expect(effectiveDefault(null, 'assistant', ['assistant'])).toBe('assistant');
  });
});

describe("a folder's own agents (S2)", () => {
  test('the stored choice is read from project.json', async () => {
    const { parseProjectAgents } = await import('../src/runtime/agent-files.ts');
    expect(parseProjectAgents('{"projectAgents":"allow"}')).toBe('allow');
    expect(parseProjectAgents('{"projectAgents":"deny","defaultAgent":"x"}')).toBe('deny');
    expect(parseProjectAgents('{"projectAgents":"yes"}')).toBeNull();
    expect(parseProjectAgents('{}')).toBeNull();
    expect(parseProjectAgents('broken')).toBeNull();
    expect(parseProjectAgents(null)).toBeNull();
  });
  test('ask only when the folder has agent files and nothing is stored', async () => {
    const { projectAgentsStep } = await import('../src/runtime/agent-files.ts');
    expect(projectAgentsStep([], null)).toBe('none');
    expect(projectAgentsStep([], 'deny')).toBe('none');
    expect(projectAgentsStep(['assistant'], null)).toBe('ask');
    expect(projectAgentsStep(['assistant'], 'allow')).toBe('use');
    expect(projectAgentsStep(['assistant'], 'deny')).toBe('skip');
  });
  test('agent names of a layer folder', async () => {
    const { agentNamesOf } = await import('../src/runtime/agent-files.ts');
    expect(agentNamesOf(['assistant.yaml', 'b.YML', 'notes.txt', '.hidden'])).toEqual(['assistant', 'b']);
  });
});
