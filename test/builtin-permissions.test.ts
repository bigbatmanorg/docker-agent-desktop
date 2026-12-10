// Roadmap 0.8 milestone 18 and rule 9: the built-in agent files let only memory saving, web search,
// staging a rule (decided by the user on 2026-12-04) and the look-only browser and desktop tools
// run without asking, named one by one (no wildcard), and refuse
// the arguments that would make those tools fetch or write.
import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import { LOOK_ONLY_DENY, LOOK_ONLY_TOOLS } from '../src/runtime/computer-use.ts';

function rules(file: string): { allow: string[]; deny: string[] } {
  const text = readFileSync(`resources/agents/${file}`, 'utf8');
  const block = text.slice(text.indexOf('\npermissions:\n'));
  const list = (key: string) => {
    const m = block.match(new RegExp(`\\n  ${key}:\\n((?: {4}- .*\\n)+)`));
    return m ? m[1]!.trim().split('\n').map((l) => l.replace(/^\s*- /, '').replace(/^"(.*)"$/, '$1')) : [];
  };
  return { allow: list('allow'), deny: list('deny') };
}

const NEVER = /click|fill|type|press|open|launch|close|clipboard|eval|cookie|storage|wait|scroll|select|set_value|batch|sandbox|tab_new|tab_switch/;

describe.each(['assistant.yaml', 'team.yaml'])('%s', (file) => {
  test('allows memory saving, web search, staging a rule and exactly the look-only tools', () => {
    const { allow } = rules(file);
    // check_canvas: milestone 25, decided by the user on 2026-12-04 (it runs only a canvas's own Query scripts).
    expect(allow).toEqual(['add_memory', 'update_memory', 'web_search', 'stage_instruction', ...LOOK_ONLY_TOOLS]);
    for (const name of allow) {
      expect(name).not.toMatch(/[*?[]/);
      expect(name).not.toMatch(NEVER);
    }
  });
  test('refuses the arguments that would fetch or write, and file-tool writes into a canvas (milestone 25)', () => {
    expect(rules(file).deny).toEqual([...LOOK_ONLY_DENY]);
  });
});

test.each([['assistant.yaml', 1], ['team.yaml', 2]])('%s: web search next to the agents that read the web (milestone 19)', (file, n) => {
  const text = readFileSync(`resources/agents/${file}`, 'utf8');
  expect(text.match(/- type: mcp\n {8}command: docker-agent-desktop-mcp\n {8}args: \[web-search\]\n/g)).toHaveLength(n);
});

test('the builder file allows nothing of the browser or the desktop', () => {
  expect(readFileSync('resources/agents/builder.yaml', 'utf8')).not.toMatch(/agent_browser_|desktop_/);
});

test('bundled agents do not expose canvas or script tools', () => {
  for (const file of ['assistant.yaml', 'team.yaml', 'builder.yaml']) {
    expect(readFileSync(`resources/agents/${file}`, 'utf8')).not.toMatch(/args: \[canvas-tools\]|args: \[script-tools|check_canvas/);
  }
});

describe.each(['assistant.yaml', 'team.yaml'])('%s browser and desktop entries', (file) => {
  test('run only the pinned copies and keep their tool names', () => {
    const text = readFileSync(`resources/agents/${file}`, 'utf8');
    const entries = [...text.matchAll(/- type: mcp\n((?: {8}.*\n)+)/g)].map((m) => m[1]!).filter((e) => /command: agent-(browser|desktop)/.test(e));
    expect(entries.length).toBeGreaterThan(0);
    for (const e of entries) {
      expect(e).toMatch(/version: "false"/); // docker-agent never downloads its own copy
      expect(e).not.toMatch(/^ {8}name:/m); // a toolset name would prefix every tool name
      expect(e).toMatch(/defer: true/);
    }
  });
});

