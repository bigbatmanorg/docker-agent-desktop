// Roadmap 0.5 milestone 11: MCP servers of an agent without env or header values, their tools,
// and adding a server to an agent file as text.
import { describe, expect, test } from 'vitest';
import { addToolset, mcpServers, parseToolsets, serverProblem, toolsetLines, toolsOf, type NewServer } from '../src/runtime/mcp.ts';

const config = {
  agents: [
    {
      Name: 'root',
      toolsets: [
        { type: 'filesystem' },
        { type: 'mcp', name: 'fixture', command: 'node', args: ['/x/mcp.mjs'], env: { SECRET_TOKEN: 's3cret-value', A: '1' } },
        { type: 'mcp', name: 'gh', remote: { url: 'https://api.example.com/mcp', headers: { Authorization: 'Bearer abc123' } } },
        { type: 'mcp', command: 'other' },
      ],
    },
    { Name: 'helper', toolsets: [{ type: 'mcp', ref: 'docker:duckduckgo' }] },
  ],
};

describe('servers of a resolved agent file', () => {
  test('kinds, names only for env and headers', () => {
    const s = mcpServers(config);
    expect(s.map((x) => [x.agent, x.name, x.kind])).toEqual([
      ['root', 'fixture', 'local'], ['root', 'gh', 'remote'], ['root', '', 'local'], ['helper', '', 'catalog'],
    ]);
    expect(s[0]!.envNames).toEqual(['A', 'SECRET_TOKEN']);
    expect(s[1]!.headerNames).toEqual(['Authorization']);
    expect(s[1]!.transport).toBe('streamable');
    expect(JSON.stringify(s)).not.toMatch(/s3cret-value|abc123/);
    expect(mcpServers(null)).toEqual([]);
  });
  test('tools by prefix; an unnamed server gets the rest', () => {
    const all = parseToolsets(JSON.stringify([{ agent: 'root', tools: [
      { name: 'fixture_echo', category: 'mcp', description: '' }, { name: 'gh_issues', category: 'mcp', description: '' },
      { name: 'plain', category: 'mcp', description: '' }, { name: 'read_file', category: 'filesystem', description: '' },
    ] }]));
    const s = mcpServers(config);
    expect(toolsOf(s[0]!, all, s).map((t) => t.name)).toEqual(['fixture_echo']);
    expect(toolsOf(s[2]!, all, s).map((t) => t.name)).toEqual(['plain']);
    expect(toolsOf(s[3]!, all, s)).toEqual([]);
    expect(parseToolsets('null')).toEqual([]);
  });
});

const local: NewServer = { name: 'notes', kind: 'local', command: 'node', args: ['C:\\My Tools\\srv.mjs', '--flag'], url: '', transport: 'streamable', tools: ['echo'], secretVar: 'NOTES_TOKEN' };
const remote: NewServer = { name: 'gh', kind: 'remote', command: '', args: [], url: 'https://api.example.com/mcp', transport: 'sse', tools: [], secretVar: 'GH_TOKEN' };

describe('the new toolset', () => {
  test('local and remote YAML; the secret is a reference; filters prefixed', () => {
    expect(toolsetLines(local)).toEqual([
      '- type: mcp', '  name: "notes"', '  command: "node"', '  args: ["C:\\\\My Tools\\\\srv.mjs", "--flag"]',
      '  env:', '    NOTES_TOKEN: "${NOTES_TOKEN}"', '  tools: ["notes_echo"]',
    ]);
    expect(toolsetLines(remote)).toEqual([
      '- type: mcp', '  name: "gh"', '  remote:', '    url: "https://api.example.com/mcp"', '    transport_type: "sse"',
      '    headers:', '      Authorization: "Bearer ${GH_TOKEN}"',
    ]);
  });
  test('form problems', () => {
    expect(serverProblem(local, [])).toBeNull();
    expect(serverProblem({ ...local, name: '1x' }, [])).toMatch(/starts with a letter/);
    expect(serverProblem(local, ['notes'])).toMatch(/already has/);
    expect(serverProblem({ ...local, command: ' ' }, [])).toMatch(/command/);
    expect(serverProblem({ ...remote, url: 'file:///etc' }, [])).toMatch(/address/);
    expect(serverProblem({ ...remote, secretVar: 'A-B' }, [])).toMatch(/secret name/);
  });
});

describe('adding to an agent file', () => {
  const lines = toolsetLines({ ...local, tools: [], secretVar: '' });
  test('an agent without toolsets, comments and other agents kept', () => {
    const before = 'version: "2"\n# my team\nagents:\n  root:\n    model: auto\n    instruction: |\n      Do it.\n\n  helper:\n    model: auto\nmodels: {}\n';
    expect(addToolset(before, 'root', lines)).toBe(
      'version: "2"\n# my team\nagents:\n  root:\n    model: auto\n    instruction: |\n      Do it.\n    toolsets:\n      - type: mcp\n        name: "notes"\n        command: "node"\n        args: ["C:\\\\My Tools\\\\srv.mjs", "--flag"]\n\n  helper:\n    model: auto\nmodels: {}\n',
    );
  });
  test('after the existing toolsets, items at the key indent, CRLF kept', () => {
    const before = 'agents:\r\n  helper:\r\n    toolsets:\r\n    - type: think\r\n    - type: shell\r\n      # shell\r\n    model: auto\r\n';
    expect(addToolset(before, 'helper', ['- type: mcp', '  name: "x"'])).toBe(
      'agents:\r\n  helper:\r\n    toolsets:\r\n    - type: think\r\n    - type: shell\r\n      # shell\r\n    - type: mcp\r\n      name: "x"\r\n    model: auto\r\n',
    );
  });
  test('empty flow list becomes a block; flow style and a missing agent are refused', () => {
    expect(addToolset('agents:\n  root:\n    toolsets: []\n', 'root', ['- type: mcp'])).toBe('agents:\n  root:\n    toolsets:\n      - type: mcp\n');
    expect(() => addToolset('agents:\n  root:\n    toolsets: [{type: shell}]\n', 'root', ['- type: mcp'])).toThrow(/flow style/);
    expect(() => addToolset('agents:\n  root:\n    model: auto\n', 'other', ['- type: mcp'])).toThrow(/no agent "other"/);
    expect(() => addToolset('agents: {root: {}}\n', 'root', ['- type: mcp'])).toThrow(/not a block/);
  });
  test('the last agent of the file, quoted key', () => {
    expect(addToolset('agents:\n  "root":\n    model: auto', 'root', ['- type: mcp'])).toBe('agents:\n  "root":\n    model: auto\n    toolsets:\n      - type: mcp');
  });
});
