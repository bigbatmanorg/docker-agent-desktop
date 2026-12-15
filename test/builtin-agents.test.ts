// The built-in agents beside assistant, builder and team (spec-kit, research, audit, architect,
// infrastructure, ai-models): what their files must keep so that staging and docker-agent can use them.
// docker-agent itself loads them in test/integration/builtin-agents.test.ts.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import { BUILT_IN_AGENTS, SHARED_FILES } from '../src/runtime/staging.ts';

const read = (name: string) => readFileSync(`resources/agents/${name}.yaml`, 'utf8');
const NEW = BUILT_IN_AGENTS.filter((n) => !['assistant', 'builder', 'team'].includes(n));

/** `  name:` blocks under `agents:`. */
function agentBlocks(text: string): Map<string, string> {
  const body = text.slice(text.indexOf('\nagents:\n') + 9).split(/\n(?=[a-z#])/)[0]!;
  const out = new Map<string, string>();
  for (const part of `\n${body}`.split(/\n(?= {2}[a-z-]+:\n)/)) {
    const m = /^ {2}([a-z-]+):\n/.exec(part);
    if (m) out.set(m[1]!, part);
  }
  return out;
}

/** The inline skills of a file: name and full text. */
function skills(text: string): [string, string][] {
  return [...text.matchAll(/^ {6}- name: ([a-z-]+)\n((?: {8}.*\n|\n(?= {8}))+)/gm)].map((m) => [m[1]!, m[2]!.trimEnd()]);
}

test('every shipped file is in the lists, and every listed file is shipped', () => {
  expect(readdirSync('resources/agents').filter((f) => f.endsWith('.yaml')).sort()).toEqual(BUILT_IN_AGENTS.map((n) => `${n}.yaml`).sort());
  expect(readdirSync('resources/agents/_desktop').sort()).toEqual([...SHARED_FILES].sort());
});

test('every role text is used by an agent, and every named one exists', () => {
  const named = new Set(BUILT_IN_AGENTS.flatMap((n) => [...read(n).matchAll(/_desktop\/([a-z-]+\.md)/g)].map((m) => m[1]!)));
  expect([...named].sort()).toEqual([...SHARED_FILES].sort());
});

test('a skill used by several agents is the same text everywhere', () => {
  const seen = new Map<string, string>();
  for (const n of BUILT_IN_AGENTS) {
    for (const [name, text] of skills(read(n))) {
      if (seen.has(name)) expect(text, `${name} in ${n}`).toBe(seen.get(name));
      seen.set(name, text);
      expect(text, name).not.toMatch(/!`/); // docker-agent would run it as a command when the skill is read
    }
  }
  expect([...seen.keys()]).toEqual(expect.arrayContaining(['speckit-guide', 'speckit-tasks-guide', 'run-tests', 'code-review', 'reproduce-bug', 'audit-findings', 'decision-record', 'technical-specification', 'docker', 'linux-administration', 'network-troubleshooting', 'proxmox', 'deploy-model-server', 'benchmark-model', 'model-fit']));
});

describe.each(NEW)('%s', (name) => {
  const text = read(name);
  const agents = agentBlocks(text);

  test('every agent has a model, a description and an instruction file, and every delegate exists', () => {
    expect(agents.has('root')).toBe(true);
    for (const [agent, block] of agents) {
      expect(block, agent).toMatch(/^ {2}[a-z-]+:\n {4}model: auto\n {4}description: \S/);
      expect(block, agent).toMatch(/\n {4}instruction_file: \[_desktop\//);
      expect(block, agent).toContain('max_consecutive_tool_calls: 3');
    }
    const subs = /\n {4}sub_agents:\n((?: {6}- .*\n)+)/.exec(agents.get('root')!)?.[1]?.trim().split(/\n\s*/).map((l) => l.slice(2)) ?? [];
    expect([...agents.keys()].filter((a) => a !== 'root').sort()).toEqual([...subs].sort());
  });

  test('only memories, web search and staging a rule run without asking', () => {
    const allow = /\n {2}allow:\n((?: {4}- .*\n)+)/.exec(text)![1]!.trim().split(/\n\s*/).map((l) => l.slice(2));
    for (const a of allow) expect(['add_memory', 'update_memory', 'web_search', 'stage_instruction']).toContain(a);
  });

  test('an agent that opens web pages is not `readonly` (docker-agent would take fetch away) and cannot write', () => {
    for (const [agent, block] of agents) {
      if (agent === 'root' || !block.includes('- type: fetch')) continue;
      expect(block, agent).not.toContain('readonly: true\n    add');
      expect(block, agent).toContain('tools: [read_file, read_multiple_files, list_directory, directory_tree, search_files_content]');
      expect(block, agent).not.toContain('- type: shell');
    }
  });
});

test('spec-kit has a command for every step of Spec Kit', () => {
  for (const step of ['init', 'constitution', 'specify', 'clarify', 'plan', 'tasks', 'analyze', 'checklist', 'implement', 'converge']) {
    expect(read('spec-kit')).toContain(`\n      speckit-${step}:\n`);
  }
  expect(existsSync('resources/agents/_desktop/implementer.md')).toBe(true);
});
