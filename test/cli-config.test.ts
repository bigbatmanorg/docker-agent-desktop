// @vitest-environment jsdom
// The shared Docker Agent CLI configuration (settings.cliConfig): Docker Agent reads ~/.config/cagent only to
// show it, never writes it, and hands docker-agent that folder instead of DOCKER_AGENT_DESKTOP_HOME/engine/config.
import { describe, expect, test, vi } from 'vitest';

vi.mock('../src/log.ts', () => ({ log: async () => {} }));
vi.mock('../src/platform/env.ts', () => ({ hostPid: () => 1 }));
vi.mock(import('../src/platform/fs.ts'), async (orig) => ({ ...(await orig()), mkdirp: async () => {}, exists: async (p: string) => p === '/bin/bash', readText: async () => '', writeText: async () => { throw new Error('nothing is written'); } }));

const { cliConfigInfo, parseCliConfig } = await import('../src/runtime/cli-config.ts');
const { sharedEngineConfig } = await import('../src/runtime/engine-config.ts');
const { modelsReady } = await import('../src/runtime/engine-config.ts');
const { cliConfigDirFrom } = await import('../src/platform/paths.ts');
const { Supervisor } = await import('../src/runtime/supervisor.ts');

// The shape of a real CLI config.yaml (names and address replaced).
const CONFIG = `version: v1
default_model: gw/model-high
providers:
  gw:
    api_type: openai_chatcompletions
    base_url: http://llm.example.test:4000/v1
    token_key: GATEWAY_API_KEY
  other: # second
    provider: openai
settings:
  hide_tool_results: false
`;

describe('parseCliConfig', () => {
  test('reads the default model and the provider names', () => {
    expect(parseCliConfig(CONFIG)).toEqual({ defaultModel: 'gw/model-high', providers: ['gw', 'other'] });
  });
  test('quoted values, comments, no default model, no providers', () => {
    expect(parseCliConfig('# c\ndefault_model: "a/b" # note\n')).toEqual({ defaultModel: 'a/b', providers: [] });
    expect(parseCliConfig('version: v1\nproviders: {}\n')).toEqual({ defaultModel: null, providers: [] });
    expect(parseCliConfig('')).toEqual({ defaultModel: null, providers: [] });
  });
});

describe('cliConfigInfo', () => {
  const fs = (files: Record<string, string | Error>) => ({
    exists: async (p: string) => p in files,
    readText: async (p: string) => {
      const v = files[p];
      if (v instanceof Error) throw v;
      return v!;
    },
  });
  test('found, with .env present (its text is never read)', async () => {
    const files: Record<string, string | Error> = { '/h/.config/cagent/config.yaml': CONFIG, '/h/.config/cagent/.env': new Error('must not be read') };
    expect(await cliConfigInfo('/h/.config/cagent', fs(files))).toEqual({
      dir: '/h/.config/cagent', found: true, defaultModel: 'gw/model-high', providers: ['gw', 'other'], envFile: true, error: null,
    });
  });
  test('missing folder', async () => {
    expect(await cliConfigInfo('/h/.config/cagent', fs({}))).toMatchObject({ found: false, envFile: false, error: null });
  });
  test('unreadable config.yaml is reported', async () => {
    const r = await cliConfigInfo('/c', fs({ '/c/config.yaml': new Error('permission denied') }));
    expect(r.found).toBe(true);
    expect(r.error).toBe('Could not read /c/config.yaml: permission denied');
  });
});

test('the CLI folder is HOME/.config/cagent', () => {
  expect(cliConfigDirFrom({ HOME: '/home/u/' })).toBe('/home/u/.config/cagent');
  expect(() => cliConfigDirFrom({})).toThrow('HOME is not set');
});

test('modelsReady: the shared configuration counts without providers set up here', () => {
  expect(modelsReady({ providers: [], defaultModel: null })).toBe(false);
  expect(modelsReady({ providers: [], defaultModel: null, cliConfig: true })).toBe(true);
});

describe('Supervisor configDir', () => {
  const base = { bridge: '/b', runtime: '/r', home: '/app', projectDir: '/app/projects/k', folder: '/w', agentsDir: '/app/projects/k/agents-1', env: {}, envFile: '' };
  test('default: DOCKER_AGENT_DESKTOP_HOME/engine/config', async () => {
    expect((await new Supervisor(base).helperConfig()).configDir).toBe('/app/engine/config');
  });
  test('shared: the CLI folder, data and cache stay under DOCKER_AGENT_DESKTOP_HOME', async () => {
    const c = await new Supervisor({ ...base, configDir: '/home/u/.config/cagent' }).helperConfig();
    expect(c).toMatchObject({ configDir: '/home/u/.config/cagent', dataDir: '/app/engine/data', cacheDir: '/app/engine/cache', envFile: '' });
  });
});

test('sharedEngineConfig: no default model variable, no env file, nothing written', async () => {
  const r = await sharedEngineConfig('/app', '/home/u/.config/cagent');
  expect(r).toEqual({ env: { DOCKER_AGENT_DESKTOP_MEMORY_DB: '/app/memory/memory.db', SHELL: '/bin/bash' }, envFile: '', configDir: '/home/u/.config/cagent' });
});
