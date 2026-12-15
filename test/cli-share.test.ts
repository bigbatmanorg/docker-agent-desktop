// One Docker Agent for the app and the command line: what is written into the CLI's configuration,
// and above all what is not (src/runtime/cli-share.ts).
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { describe, expect, test, vi } from 'vitest';

vi.mock('@neutralinojs/lib', () => ({ filesystem: {}, os: {}, events: {} }));

import { aliasNameOk, cliAgentText, DESKTOP_ONLY, EMPTY_RECORD, mergeCliConfig, mergeCliEnv, parseBlock, parseRecord, versionFits, type CliAgentPaths, type ShareWanted } from '../src/runtime/cli-share.ts';
import { engineSetup, providerBlocks } from '../src/runtime/engine-config.ts';
import { BUILT_IN_AGENTS } from '../src/runtime/staging.ts';

const PROVIDERS = [{ id: 'gw', kind: 'custom' as const, label: 'GW', baseUrl: 'http://gw.test/v1/', keyVar: 'GW_KEY' }];
const wanted = (over: Partial<ShareWanted> = {}): ShareWanted => ({ providers: providerBlocks({ providers: PROVIDERS }), aliases: { team: '/h/cli/agents/team.yaml' }, defaultModel: 'gw/m', ...over });

describe('config.yaml', () => {
  test('a new file gets the provider, the alias and the default model', () => {
    const r = mergeCliConfig('', wanted(), EMPTY_RECORD);
    expect(r.text).toBe('version: v1\nproviders:\n  gw:\n    api_type: openai_chatcompletions\n    base_url: "http://gw.test/v1"\n    token_key: GW_KEY\naliases:\n  team:\n    path: "/h/cli/agents/team.yaml"\ndefault_model: "gw/m"\n');
    expect(r.kept).toEqual([]);
    expect(mergeCliConfig(r.text, wanted(), r.record)).toEqual(r);
  });

  const OWN = '# mine\nversion: v1\nsettings:\n  theme: dark # nice\nproviders:\n    gw:\n        base_url: http://other.test\n\n    local:\n        base_url: http://local.test\naliases:\n    team:\n        path: /me/team.yaml\n        yolo: true\ndefault_model: local/x\n';
  test("the user's entries, comments and default model stay; only missing ones are added", () => {
    const r = mergeCliConfig(OWN, wanted({ aliases: { team: '/h/team.yaml', audit: '/h/audit.yaml' } }), EMPTY_RECORD);
    expect(r.kept).toEqual(['provider gw', 'agent team', 'default model']);
    expect(r.text).toBe(OWN.replace('        yolo: true\n', '        yolo: true\n    audit:\n      path: "/h/audit.yaml"\n'));
    expect(Object.keys(r.record.aliases)).toEqual(['audit']);
    expect(r.record.providers).toEqual({});
  });

  test('own entries follow a change and go when removed, also after the CLI rewrote the file', () => {
    const first = mergeCliConfig('', wanted(), EMPTY_RECORD);
    const rewritten = 'aliases:\n    mine:\n        path: /me/a.yaml\n    team:\n        path: /h/cli/agents/team.yaml\ndefault_model: gw/m\nproviders:\n    gw:\n        token_key: GW_KEY\n        base_url: http://gw.test/v1\n        api_type: openai_chatcompletions\nversion: v1\n';
    const changed = mergeCliConfig(rewritten, wanted({ providers: providerBlocks({ providers: [{ ...PROVIDERS[0]!, baseUrl: 'http://new.test' }] }), defaultModel: 'gw/n' }), first.record);
    expect(changed.kept).toEqual([]);
    expect(changed.text).toContain('base_url: "http://new.test"');
    expect(changed.text).toContain('default_model: "gw/n"');
    const gone = mergeCliConfig(changed.text, { providers: {}, aliases: {}, defaultModel: null }, changed.record);
    expect(gone.text).toBe('aliases:\n    mine:\n        path: /me/a.yaml\nversion: v1\n');
  });

  test('an own entry the user edited is theirs from then on', () => {
    const first = mergeCliConfig('', wanted(), EMPTY_RECORD);
    const edited = first.text.replace('    path: "/h/cli/agents/team.yaml"', '    path: "/h/cli/agents/team.yaml"\n    safety: balanced').replace('"gw/m"', 'gw/better');
    const r = mergeCliConfig(edited, wanted({ aliases: { team: '/h/new.yaml' }, defaultModel: 'gw/z' }), first.record);
    expect(r.text).toBe(edited);
    expect(r.kept).toEqual(['agent team', 'default model']);
    expect(mergeCliConfig(edited, { providers: {}, aliases: {}, defaultModel: null }, r.record).text).toContain('safety: balanced');
  });

  test('forms it cannot edit safely are refused, never guessed', () => {
    for (const t of ['providers: {gw: {base_url: x}}\n', '{version: v1}\n', 'providers:\n\tgw:\n', 'aliases:\n  - team\n', 'version: v1\n---\nversion: v1\n']) {
      expect(() => mergeCliConfig(t, wanted(), EMPTY_RECORD), t).toThrow(/does not edit|tabs/);
    }
    expect(mergeCliConfig('version: v1\naliases: {}\n', wanted({ providers: {}, defaultModel: null }), EMPTY_RECORD).text).toBe('version: v1\naliases:\n  team:\n    path: "/h/cli/agents/team.yaml"\n');
    // A value it cannot read is the user's.
    expect(mergeCliConfig('aliases:\n  team:\n    path: &p /x\n', wanted({ providers: {}, defaultModel: null }), EMPTY_RECORD).kept).toEqual(['agent team']);
    expect(mergeCliConfig('default_model:\n  provider: a\n  model: b\n', wanted({ providers: {}, aliases: {} }), EMPTY_RECORD)).toMatchObject({ text: 'default_model:\n  provider: a\n  model: b\n', kept: ['default model'] });
  });

  test('Windows line ends stay', () => {
    const r = mergeCliConfig('version: v1\r\nsettings:\r\n  theme: dark\r\n', wanted(), EMPTY_RECORD);
    expect(r.text.replace(/\r\n/g, '')).not.toContain('\n');
  });

  test('the app writes the same blocks for its own engine', () => {
    expect(engineSetup({ providers: PROVIDERS, defaultModel: null }).configYaml).toBe('version: v1\nproviders:\n' + providerBlocks({ providers: PROVIDERS }).gw!.join('\n') + '\n');
    expect(parseBlock(['a:', '  b: "x: y" # c', "  c: 'it''s'"])).toEqual({ a: { b: 'x: y', c: "it's" } });
  });
});

describe('.env', () => {
  const hash = async (v: string) => createHash('sha256').update(v).digest('hex');
  test('copies only provider keys, follows a change, keeps the user\'s, and records no value', async () => {
    const source = 'GW_KEY=s3cret\nMCP_TOKEN=other\n';
    const a = await mergeCliEnv('# mine\nFOO=1\n', source, ['GW_KEY', 'MISSING'], EMPTY_RECORD, hash);
    expect(a.text).toBe('# mine\nFOO=1\nGW_KEY=s3cret\n');
    expect(JSON.stringify(a.record)).not.toContain('s3cret');
    const b = await mergeCliEnv(a.text, 'GW_KEY=new\n', ['GW_KEY'], a.record, hash);
    expect(b.text).toContain('GW_KEY=new\n');
    const mine = await mergeCliEnv('GW_KEY=mine\n', 'GW_KEY=new\n', ['GW_KEY'], b.record, hash);
    expect(mine).toMatchObject({ text: 'GW_KEY=mine\n', kept: ['key GW_KEY'] });
    expect(mine.record.keys).toEqual({});
    expect((await mergeCliEnv(b.text, '', [], b.record, hash)).text).toBe('# mine\nFOO=1\n');
  });
});

const PATHS: CliAgentPaths = { mcp: '/h/bin/mcp', memoryDb: '/h/memory.db', browserHome: '/h/browser', desktopHome: '/h/desktop', agentBrowser: '/h/agent-browser', agentDesktop: '/h/agent-desktop', chrome: null, searchUrl: 'http://s.test' };

describe('agent files for the command line', () => {
  test.each(BUILT_IN_AGENTS.filter((n) => !DESKTOP_ONLY.includes(n)))('%s names nothing that only the app provides', (name) => {
    const text = readFileSync(`resources/agents/${name}.yaml`, 'utf8');
    for (const paths of [PATHS, { ...PATHS, agentBrowser: null, agentDesktop: null }]) {
      const out = cliAgentText(text, paths);
      const code = out.split('\n').filter((l) => !l.trim().startsWith('#')).join('\n');
      expect(code).not.toMatch(/command: (docker-agent-desktop-mcp|agent-browser|agent-desktop)\b/);
      expect(code).not.toMatch(/\$\{env\.DOCKER_AGENT_DESKTOP|instruction-tools|- stage_instruction|turn_start/);
      expect((code.match(/add_prompt_files: \[AGENTS\.md\]/g) ?? []).length).toBe((text.match(/turn_start:/g) ?? []).length);
      expect((code.match(/args: \[web-search\]/g) ?? []).length).toBe((text.match(/args: \[web-search\]/g) ?? []).length);
      if (!paths.agentBrowser) expect(code).not.toContain('args: [mcp]');
    }
  });
  test('a file without anything of the app stays as it is', () => {
    const own = 'agents:\n  root:\n    model: auto\n    instruction: x\n';
    expect(cliAgentText(own, PATHS)).toBe(own);
  });
  test('alias names', () => {
    expect(['team', 'spec-kit', 'a_1'].every(aliasNameOk)).toBe(true);
    expect(['default', 'my agent', '-x', ''].some(aliasNameOk)).toBe(false);
  });
});

test('versions: the pinned one or later of the same major version', () => {
  for (const v of ['v1.168.1', 'v1.171.0', '1.168.2']) expect(versionFits(v, 'v1.168.1'), v).toBe(true);
  for (const v of ['v1.168.0', 'v1.99.9', 'v2.0.0', null, 'dev', 'v1.171.0-rc1']) expect(versionFits(v, 'v1.168.1'), String(v)).toBe(false);
});

test('a broken record counts as none', () => {
  for (const t of [null, '', '[]', '{"aliases":[1],"engine":{"path":1}}']) expect(parseRecord(t)).toEqual(EMPTY_RECORD);
});
