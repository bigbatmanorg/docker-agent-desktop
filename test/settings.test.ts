import { describe, expect, test } from 'vitest';
import { engineSetup } from '../src/runtime/engine-config.ts';
import { mergeAgentLayers } from '../src/runtime/staging.ts';
import { providersConfigured } from '../src/runtime/providers.ts';
import { addRecentFolder, parseSettings } from '../src/stores/settings.ts';

describe('settings', () => {
  test('missing or broken file gives defaults', () => {
    for (const t of [null, '', 'not json', '[1]']) {
      expect(parseSettings(t)).toEqual({ schemaVersion: 1, providers: [], defaultModel: null, agentModels: {}, roleModels: {}, defaultAgent: 'assistant', recentFolders: [], theme: 'system', accent: 'blue', workspace: { folders: [], collapsed: [] }, chatView: { mode: 'compact', collapse: true, foldTurns: false }, genUi: { render: 'rich', instructions: true }, searchUrl: '', instructionSources: {}, execution: { managed: false }, cliConfig: false, cliShare: null, updates: { check: true, skip: null }, newChat: { folder: null, agent: null } });
    }
  });
  test('unknown fields are kept, invalid ones replaced', () => {
    const s = parseSettings(JSON.stringify({ future: { x: 1 }, providers: [{ kind: 'nope' }], theme: 'dark', recentFolders: ['/a', 3] }));
    expect(s.future).toEqual({ x: 1 });
    expect(s.providers).toEqual([]);
    expect(s.theme).toBe('dark');
    expect(s.recentFolders).toEqual(['/a']);
  });
  test('providers round-trip', () => {
    const v = { providers: [{ id: 'local', kind: 'custom', label: 'Local', baseUrl: 'http://h/v1', keyVar: 'DOCKER_AGENT_DESKTOP_KEY_LOCAL' }, { id: 'anthropic', kind: 'catalog', keyVar: 'ANTHROPIC_API_KEY' }], defaultModel: 'local/m' };
    const s = parseSettings(JSON.stringify(v));
    expect({ providers: s.providers, defaultModel: s.defaultModel }).toEqual(v);
    expect(parseSettings(JSON.stringify(s))).toEqual(s);
  });
  test('recent folders: most recent first, unique, at most 10', () => {
    let l: string[] = [];
    for (let i = 0; i < 12; i++) l = addRecentFolder(l, `/f${i}`, false);
    l = addRecentFolder(l, '/f5', false);
    expect(l[0]).toBe('/f5');
    expect(l).toHaveLength(10);
    expect(new Set(l).size).toBe(10);
    expect(addRecentFolder(['C:\\A'], 'c:\\a', true)).toEqual(['c:\\a']);
  });
});

describe('migration of the 0.4 provider', () => {
  const read = (provider: unknown, more: Record<string, unknown> = {}) => parseSettings(JSON.stringify({ provider, theme: 'dark', ...more }));
  test('catalog: one catalog entry and its model as the default', () => {
    const s = read({ kind: 'catalog', name: 'anthropic', model: 'claude-sonnet-5', keyVar: 'ANTHROPIC_API_KEY' });
    expect(s.providers).toEqual([{ id: 'anthropic', kind: 'catalog', keyVar: 'ANTHROPIC_API_KEY' }]);
    expect(s.defaultModel).toBe('anthropic/claude-sonnet-5');
    expect('provider' in s).toBe(false);
    expect(s.theme).toBe('dark');
  });
  test('catalog without a key variable (ollama-like)', () => {
    const s = read({ kind: 'catalog', name: 'ollama', model: 'qwen3', keyVar: null });
    expect(s.providers).toEqual([{ id: 'ollama', kind: 'catalog', keyVar: null }]);
    expect(s.defaultModel).toBe('ollama/qwen3');
  });
  test('custom with a key keeps the id "endpoint" and DOCKER_AGENT_DESKTOP_ENDPOINT_KEY, so chats.json refs stay valid', () => {
    const s = read({ kind: 'custom', baseUrl: 'http://gateway.example.test:4000/v1', model: 'brain', hasKey: true });
    expect(s.providers).toEqual([{ id: 'endpoint', kind: 'custom', label: 'Endpoint', baseUrl: 'http://gateway.example.test:4000/v1', keyVar: 'DOCKER_AGENT_DESKTOP_ENDPOINT_KEY' }]);
    expect(s.defaultModel).toBe('endpoint/brain');
  });
  test('custom without a key', () => {
    const s = read({ kind: 'custom', baseUrl: 'http://localhost:11434/v1', model: 'qwen3', hasKey: false });
    expect(s.providers).toEqual([{ id: 'endpoint', kind: 'custom', label: 'Endpoint', baseUrl: 'http://localhost:11434/v1', keyVar: null }]);
  });
  test('environment', () => {
    const s = read({ kind: 'environment' });
    expect(s.providers).toEqual([{ id: 'environment', kind: 'environment' }]);
    expect(s.defaultModel).toBeNull();
    expect(providersConfigured(s)).toBe(true);
  });
  test('none and invalid 0.4 shapes need the setup', () => {
    for (const p of [null, { kind: 'nope' }, { kind: 'catalog', name: 'anthropic' }, { kind: 'custom', baseUrl: 'ftp://x', model: 'm' }]) {
      const s = read(p);
      expect(s.providers).toEqual([]);
      expect(providersConfigured(s)).toBe(false);
    }
  });
  test('a providers list wins over an old provider field, which is dropped', () => {
    const s = read({ kind: 'catalog', name: 'openai', model: 'gpt', keyVar: 'OPENAI_API_KEY' }, { providers: [{ id: 'anthropic', kind: 'catalog', keyVar: null }], defaultModel: 'anthropic/x' });
    expect(s.providers.map((p) => p.id)).toEqual(['anthropic']);
    expect('provider' in s).toBe(false);
  });
});

describe('invalid provider entries', () => {
  test('are left out: unknown catalog, catalog name as custom id, bad id, bad URL, duplicates', () => {
    const s = parseSettings(JSON.stringify({
      providers: [
        { id: 'not-a-catalog', kind: 'catalog', keyVar: null },
        { id: 'openai', kind: 'custom', label: 'x', baseUrl: 'http://h/v1', keyVar: null },
        { id: 'Bad_Id', kind: 'custom', label: 'x', baseUrl: 'http://h/v1', keyVar: null },
        { id: 'ok', kind: 'custom', label: 'x', baseUrl: 'file:///etc', keyVar: null },
        { id: 'ok', kind: 'custom', label: 'OK', baseUrl: 'http://h/v1', keyVar: 'DOCKER_AGENT_DESKTOP_KEY_OK' },
        { id: 'ok', kind: 'custom', label: 'dup', baseUrl: 'http://h2/v1', keyVar: null },
        { id: 'local', kind: 'custom', label: 'L', baseUrl: 'http://h/v1', keyVar: 'bad var' },
        'junk',
      ],
      defaultModel: 'no slash',
    }));
    expect(s.providers).toEqual([
      { id: 'ok', kind: 'custom', label: 'OK', baseUrl: 'http://h/v1', keyVar: 'DOCKER_AGENT_DESKTOP_KEY_OK' },
      { id: 'local', kind: 'custom', label: 'L', baseUrl: 'http://h/v1', keyVar: null },
    ]);
    expect(s.defaultModel).toBeNull();
  });
});

describe('engineSetup', () => {
  const custom = (id: string, keyVar: string | null, baseUrl = `http://${id}.home:4000/v1/`) => ({ id, kind: 'custom' as const, label: id, baseUrl, keyVar });
  test('no custom provider: version only; the default model is passed on', () => {
    expect(engineSetup({ providers: [{ id: 'anthropic', kind: 'catalog', keyVar: 'ANTHROPIC_API_KEY' }], defaultModel: 'anthropic/claude-sonnet-5' }))
      .toEqual({ configYaml: 'version: v1\n', defaultModel: 'anthropic/claude-sonnet-5' });
  });
  test('one custom provider with a key', () => {
    expect(engineSetup({ providers: [custom('endpoint', 'DOCKER_AGENT_DESKTOP_ENDPOINT_KEY')], defaultModel: 'endpoint/brain' }).configYaml).toBe(
      'version: v1\nproviders:\n  endpoint:\n    api_type: openai_chatcompletions\n    base_url: "http://endpoint.home:4000/v1"\n    token_key: DOCKER_AGENT_DESKTOP_ENDPOINT_KEY\n',
    );
  });
  test('three custom providers, with and without keys, plus a catalog one', () => {
    const s = engineSetup({ providers: [custom('a', 'DOCKER_AGENT_DESKTOP_KEY_A'), { id: 'openai', kind: 'catalog', keyVar: 'OPENAI_API_KEY' }, custom('b', null), custom('c-2', 'DOCKER_AGENT_DESKTOP_KEY_C_2')], defaultModel: 'b/m' });
    expect(s.configYaml).toBe([
      'version: v1', 'providers:',
      '  a:', '    api_type: openai_chatcompletions', '    base_url: "http://a.home:4000/v1"', '    token_key: DOCKER_AGENT_DESKTOP_KEY_A',
      '  b:', '    api_type: openai_chatcompletions', '    base_url: "http://b.home:4000/v1"',
      '  c-2:', '    api_type: openai_chatcompletions', '    base_url: "http://c-2.home:4000/v1"', '    token_key: DOCKER_AGENT_DESKTOP_KEY_C_2',
      '',
    ].join('\n'));
    expect(s.defaultModel).toBe('b/m');
  });
  test('a quote in the base URL stays inside the YAML string', () => {
    const s = engineSetup({ providers: [custom('x', null, 'http://h/v1?a="b"\nx: 1')], defaultModel: 'x/m' });
    const line = s.configYaml.split('\n').find((l) => l.includes('base_url'))!;
    expect(line).toBe('    base_url: "http://h/v1?a=\\"b\\"\\nx: 1"');
    expect(s.configYaml.split('\n')).toHaveLength(6);
  });
  test('environment only and nothing set no default model', () => {
    expect(engineSetup({ providers: [{ id: 'environment', kind: 'environment' }], defaultModel: null })).toEqual({ configYaml: 'version: v1\n', defaultModel: null });
    expect(engineSetup({ providers: [], defaultModel: null }).defaultModel).toBeNull();
  });
});

describe('mergeAgentLayers', () => {
  const f = (file: string, dir: string) => ({ file, path: `${dir}/${file}` });
  test('project beats global beats built-in; .yml and .yaml accepted; other files ignored', () => {
    const merged = mergeAgentLayers([
      { source: 'built-in', files: [f('assistant.yaml', '/b'), f('team.yaml', '/b')] },
      { source: 'global', files: [f('assistant.yaml', '/g'), f('team.yml', '/g'), f('notes.txt', '/g'), f('x.yaml.bak', '/g')] },
      { source: 'project', files: [f('team.yaml', '/p'), f('local.yml', '/p'), f('README.md', '/p')] },
    ]);
    expect(merged).toEqual([
      { name: 'assistant', source: 'global', path: '/g/assistant.yaml' },
      { name: 'local', source: 'project', path: '/p/local.yml' },
      { name: 'team', source: 'project', path: '/p/team.yaml' },
    ]);
  });
  test('built-ins alone', () => {
    expect(mergeAgentLayers([{ source: 'built-in', files: [f('assistant.yaml', '/b')] }]).map((a) => a.source)).toEqual(['built-in']);
  });
});

describe('settings update inside the lock (B3)', () => {
  test('a corrupt settings.json makes update() fail and leaves the file as it was', async () => {
    const { mkdtempSync, readFileSync, writeFileSync, existsSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const { updateSettingsFile } = await import('../src/stores/settings.ts');
    const dir = mkdtempSync(join(tmpdir(), 'docker-agent-desktop-settings-'));
    const file = join(dir, 'settings.json');
    const io = {
      exists: async (p: string) => existsSync(p),
      readText: async (p: string) => readFileSync(p, 'utf8'),
      writeText: async (p: string, t: string) => writeFileSync(p, t),
      withLock: <T>(_p: string, fn: () => Promise<T>) => fn(),
      join,
    };
    // A missing file means defaults.
    const first = await updateSettingsFile(io, dir, { defaultAgent: 'team' });
    expect(first.defaultAgent).toBe('team');
    // Another window mid-write: half a file.
    const broken = '{"schemaVersion":1,"provider":{"kind":"custom","baseUrl":"http://h/v1","mo';
    writeFileSync(file, broken);
    await expect(updateSettingsFile(io, dir, { theme: 'dark' })).rejects.toThrow(/settings\.json/);
    expect(readFileSync(file, 'utf8')).toBe(broken);
    // An array or a read error fails too.
    writeFileSync(file, '[1]');
    await expect(updateSettingsFile(io, dir, { theme: 'dark' })).rejects.toThrow();
    const failingRead = { ...io, readText: async () => { throw new Error('EBUSY'); } };
    writeFileSync(file, '{"theme":"light"}');
    await expect(updateSettingsFile(failingRead, dir, { theme: 'dark' })).rejects.toThrow(/EBUSY/);
    expect(readFileSync(file, 'utf8')).toBe('{"theme":"light"}');
    // A valid file keeps its other fields.
    const ok = await updateSettingsFile(io, dir, { theme: 'dark' });
    expect(ok.theme).toBe('dark');
  });
});

describe('chatView (0.5 milestone 13)', () => {
  test('defaults, invalid values fall back, a 0.6.0 settings.json loads unchanged', () => {
    expect(parseSettings(null).chatView).toEqual({ mode: 'compact', collapse: true, foldTurns: false });
    expect(parseSettings('{"chatView":{"mode":"tiles","collapse":"yes","foldTurns":1}}').chatView).toEqual({ mode: 'compact', collapse: true, foldTurns: false });
    expect(parseSettings('{"chatView":[1]}').chatView).toEqual({ mode: 'compact', collapse: true, foldTurns: false });
    expect(parseSettings('{"chatView":{"mode":"detailed","collapse":false,"foldTurns":true}}').chatView).toEqual({ mode: 'detailed', collapse: false, foldTurns: true });
    const old = '{"schemaVersion":1,"providers":[],"defaultModel":null,"agentModels":{},"defaultAgent":"assistant","recentFolders":["/p"],"theme":"dark","workspace":{"folders":["/p"],"collapsed":[]},"custom":7}';
    const s = parseSettings(old);
    expect({ ...s, chatView: undefined, genUi: undefined, searchUrl: undefined, instructionSources: undefined, accent: undefined, execution: undefined, cliConfig: undefined, cliShare: undefined, updates: undefined, newChat: undefined, roleModels: undefined }).toEqual({ ...JSON.parse(old), chatView: undefined, genUi: undefined });
    expect(s.updates).toEqual({ check: true, skip: null }); // 1.0.0: update check on by default
    expect(s.searchUrl).toBe(''); // 0.8 milestone 19: no web search until the user adds an address
  });
});

describe('newChat (1.1 M2)', () => {
  test('the last New chat choice: strings or null; a 1.0.0 file without it gets nulls', () => {
    expect(parseSettings('{"newChat":{"folder":"/p","agent":"team"}}').newChat).toEqual({ folder: '/p', agent: 'team' });
    expect(parseSettings('{"newChat":{"folder":"","agent":7}}').newChat).toEqual({ folder: null, agent: null });
    expect(parseSettings('{"newChat":[1]}').newChat).toEqual({ folder: null, agent: null });
    expect(parseSettings('{"schemaVersion":1,"updates":{"check":false,"skip":null}}').newChat).toEqual({ folder: null, agent: null });
    const s = parseSettings('{"newChat":{"folder":"/p","agent":"team"}}');
    expect(parseSettings(JSON.stringify(s))).toEqual(s);
  });
});

describe('execution (background service, COMPLETION P1)', () => {
  test('off by default and for anything but true; on only when saved as true', () => {
    expect(parseSettings(null).execution).toEqual({ managed: false });
    expect(parseSettings('{"execution":{"managed":"yes"}}').execution).toEqual({ managed: false });
    expect(parseSettings('{"execution":[true]}').execution).toEqual({ managed: false });
    expect(parseSettings('{"execution":{"managed":true}}').execution).toEqual({ managed: true });
  });
});

describe('cliConfig (shared Docker Agent CLI configuration)', () => {
  test('off by default and for anything but true', () => {
    expect(parseSettings(null).cliConfig).toBe(false);
    expect(parseSettings('{"cliConfig":"true"}').cliConfig).toBe(false);
    expect(parseSettings('{"cliConfig":1}').cliConfig).toBe(false);
    expect(parseSettings('{"cliConfig":true}').cliConfig).toBe(true);
  });
});
