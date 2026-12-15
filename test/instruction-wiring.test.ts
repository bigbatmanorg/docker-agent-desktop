// Roadmap 0.8 milestone 24: every built-in agent (and every agent "New agent" writes) reads the
// instruction stack through the turn_start hook `docker-agent-desktop-mcp instructions`, not add_prompt_files; the
// assistant and the team lead can stage a rule (stage_instruction, through `docker-agent-desktop-mcp
// instruction-tools`), the builder through its own server; and the `_desktop/` texts say how.
// The files are checked as text (no YAML parser is a dependency).
import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import { agentTemplate } from '../src/runtime/agent-files.ts';

const text = (file: string) => readFileSync(`resources/agents/${file}`, 'utf8');
const HOOK = '    hooks:\n      turn_start:\n        - type: command\n          command: docker-agent-desktop-mcp instructions\n          timeout: 10\n';

/** The agents of a file (two-space keys under `agents:`) with the text of each. */
function agents(t: string): Record<string, string> {
  const body = t.slice(t.indexOf('\nagents:\n') + 9).split(/\n(?=\S)/)[0]!;
  const out: Record<string, string> = {};
  for (const part of body.split(/\n(?= {2}[a-z_-]+:\n)/)) {
    const m = /^ {2}([a-z_-]+):\n/.exec(part.startsWith('  ') ? part : `\n${part}`.slice(1));
    if (m) out[m[1]!] = part;
  }
  return out;
}

describe('built-in agents', () => {
  test('every agent that read AGENTS.md now has the instructions hook, and none uses add_prompt_files', () => {
    const withHook: string[] = [];
    for (const file of ['assistant.yaml', 'team.yaml', 'builder.yaml']) {
      expect(text(file)).not.toContain('add_prompt_files');
      for (const [name, body] of Object.entries(agents(text(file)))) if (body.includes(HOOK)) withHook.push(`${file}:${name}`);
    }
    expect(withHook).toEqual(['assistant.yaml:root', 'team.yaml:root', 'team.yaml:coder', 'team.yaml:reviewer', 'team.yaml:tester', 'builder.yaml:root']);
  });

  test('stage_instruction: the assistant and the team lead through instruction-tools, the builder through agent-tools; it runs without asking in all three (rule 9, decided 2026-12-04)', () => {
    const server = (arg: string) => `      - type: mcp\n        command: docker-agent-desktop-mcp\n        args: [${arg}]\n`;
    expect(agents(text('assistant.yaml')).root).toContain(server('instruction-tools'));
    expect(agents(text('team.yaml')).root).toContain(server('instruction-tools'));
    expect(agents(text('team.yaml')).coder).not.toContain(server('instruction-tools'));
    expect(agents(text('builder.yaml')).root).toContain(server('agent-tools'));
    const allows = (file: string) => /\n {2}allow:\n(?: {4}- .*\n)* {4}- stage_instruction\n/.test(text(file).slice(text(file).indexOf('\npermissions:\n')));
    expect(allows('builder.yaml')).toBe(true);
    // It only stages; the file changes when the user clicks Apply (CLAUDE.md rule 9, 2026-12-04).
    expect(allows('assistant.yaml')).toBe(true);
    expect(allows('team.yaml')).toBe(true);
  });

  test('the _desktop texts give the order and where to save a rule', () => {
    for (const f of ['assistant.md', 'team-lead.md']) {
      const t = readFileSync(`resources/agents/_desktop/${f}`, 'utf8');
      expect(t).toContain('from the most general (Everywhere) to the most specific (Docker Agent in this project)');
      expect(t).toContain('stage it with `stage_instruction` for the narrowest layer that fits');
      expect(t).toContain('goes to memory (`add_memory`), not into an instruction file');
    }
    expect(readFileSync('resources/agents/_desktop/builder.md', 'utf8')).toContain('`command: docker-agent-desktop-mcp instructions`');
  });
});

describe('agents written by "New agent"', () => {
  test.each(['single', 'team'] as const)('%s: the root has the hook', (kind) => {
    const t = agentTemplate('x', 'd', kind);
    expect(agents(t).root).toContain(HOOK);
    expect(t).not.toContain('add_prompt_files');
  });
});

// 1.1 M3: the team upgrade. The integration test (test/integration/team.test.ts) checks what the
// engine makes of these entries; this pins them in the file and the texts.
describe('built-in team (1.1 M3)', () => {
  const team = agents(text('team.yaml'));
  const prompt = (f: string) => readFileSync(`resources/agents/_desktop/${f}`, 'utf8');

  test('git for the lead, the coder and the reviewer; the reviewer read-only without a shell; a loop limit of 3 everywhere', () => {
    for (const name of ['root', 'coder', 'reviewer']) expect(team[name]).toContain('      - type: git\n');
    expect(team.researcher).not.toContain('- type: git');
    expect(team.reviewer).toContain('\n    readonly: true\n');
    expect(team.reviewer).not.toContain('- type: shell');
    for (const name of ['root', 'coder', 'reviewer', 'tester', 'researcher']) expect(team[name]).toContain('\n    max_consecutive_tool_calls: 3\n');
  });

  test('the lead sizes the task, briefs with fixed parts, keeps one writer, reviews the diff and stops after two failed fixes', () => {
    const lead = prompt('team-lead.md');
    for (const s of ['**Quick**', '**Standard**', '**Complex**', '1. Goal:', '4. Done when:', 'One writer at a time', 'Review the actual diff', 'Stop after two failed attempts']) expect(lead).toContain(s);
  });

  test('every role reports in the same format', () => {
    for (const f of ['team-lead.md', 'coder.md', 'reviewer.md', 'researcher.md']) expect(prompt(f)).toMatch(/Status: done/);
    for (const f of ['team-lead.md', 'coder.md', 'researcher.md']) expect(prompt(f)).toContain('Open issues:');
    expect(prompt('reviewer.md')).toContain('You cannot modify files or run commands');
  });
});
