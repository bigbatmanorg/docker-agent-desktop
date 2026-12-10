import { describe, expect, test } from 'vitest';
import { engineSetup } from '../src/runtime/engine-config.ts';
import { catalogKeyVar, migrateProvider, parseProviders, saveProviderDraft, SIGN_IN_PROVIDERS } from '../src/runtime/providers.ts';
import { CATALOG_PROVIDERS } from '../src/runtime/providers.generated.ts';
import { validateBaseUrl, validateKey, validateModel } from '../src/runtime/provider-input.ts';
import { envNames, setEnvLine } from '../src/runtime/secrets.ts';

describe('setEnvLine', () => {
  test('appends to an empty file', () => {
    expect(setEnvLine('', 'A_KEY', 'v1')).toBe('A_KEY=v1\n');
  });
  test('replaces only that variable and keeps the rest', () => {
    const old = '# keys\nOTHER=x\nA_KEY=old\nexport B=2\n';
    expect(setEnvLine(old, 'A_KEY', 'new')).toBe('# keys\nOTHER=x\nA_KEY=new\nexport B=2\n');
  });
  test('duplicate lines collapse to one', () => {
    expect(setEnvLine('K=1\nK=2\n', 'K', '3')).toBe('K=3\n');
  });
  test('CRLF input is normalised', () => {
    expect(setEnvLine('X=1\r\nY=2\r\n', 'Y', '3')).toBe('X=1\nY=3\n');
  });
  test('envNames lists non-empty variables only', () => {
    expect([...envNames('A=1\nB=\n# C=3\nexport D=4\n')]).toEqual(['A', 'D']);
  });
});

describe('provider input', () => {
  test('base URL', () => {
    expect(validateBaseUrl('http://localhost:11434/v1')).toBeNull();
    expect(validateBaseUrl('https://api.example.com/v1')).toBeNull();
    expect(validateBaseUrl('ftp://x')).toMatch(/http/);
    expect(validateBaseUrl('not a url')).toMatch(/valid/);
    expect(validateBaseUrl('http://user:pw@h/v1')).toMatch(/credentials/);
  });
  test('model', () => {
    expect(validateModel('claude-sonnet-5')).toBeNull();
    expect(validateModel('meta-llama/Llama-3.3-70B-Instruct')).toBeNull();
    expect(validateModel('')).not.toBeNull();
    expect(validateModel('a b')).not.toBeNull();
  });
  test('key', () => {
    expect(validateKey('sk-abc_123')).toBeNull();
    expect(validateKey('')).toBeNull();
    for (const bad of ['a b', 'a"b', "a'b", 'a`b', 'a$b', 'a\\b', 'a\nb']) expect(validateKey(bad)).not.toBeNull();
  });
});

describe('every catalog provider (A7: never run with a real key)', () => {
  const withKey = CATALOG_PROVIDERS.filter((p) => p.envVars.length > 0 && !SIGN_IN_PROVIDERS.has(p.name) && !p.requiresConfiguration && !String(p.baseUrl).includes("${"));
  test.each(withKey.map((p) => [p.name, p] as const))('%s: config, default model and .env line are well-formed', (_n, p) => {
    const keyVar = p.envVars[0]!;
    const model = p.defaultModel ?? 'some-model';
    const migrated = migrateProvider({ kind: 'catalog', name: p.name, model, keyVar });
    const setup = engineSetup(migrated);
    expect(setup.configYaml).toBe('version: v1\n');
    expect(setup.defaultModel).toBe(`${p.name}/${model}`);
    expect(migrated.providers).toEqual([{ id: p.name, kind: 'catalog', keyVar }]);
    expect(catalogKeyVar(p.name)).toBe(keyVar);
    expect(setup.defaultModel).toMatch(/^[a-z0-9-]+\/[\w./:@+-]+$/);
    expect(validateModel(model)).toBeNull();
    expect(keyVar).toMatch(/^[A-Z_][A-Z0-9_]*$/);
    const env = setEnvLine('', keyVar, 'sk-test_123');
    expect(env).toBe(`${keyVar}=sk-test_123\n`);
    expect([...envNames(env)]).toEqual([keyVar]);
  });
  test('the catalog has the main providers', () => {
    expect(withKey.map((p) => p.name)).toEqual(expect.arrayContaining(['anthropic', 'openai', 'google', 'mistral']));
  });
  test('every catalog entry is kept (milestone 23), with its address template and configuration flag', () => {
    const names = CATALOG_PROVIDERS.map((p) => p.name);
    expect(names).toHaveLength(43);
    expect(names).toEqual(expect.arrayContaining(['xai', 'requesty', 'chatgpt', 'github-copilot', 'azure', 'ollama', 'dmr', 'cloudflare-ai-gateway', 'cloudflare-workers-ai']));
    expect(CATALOG_PROVIDERS.find((p) => p.name === 'xai')?.defaultModel).toBeNull();
    expect(CATALOG_PROVIDERS.find((p) => p.name === 'azure')).toMatchObject({ requiresConfiguration: true, baseUrl: null, envVars: ['AZURE_API_KEY'] });
    expect(CATALOG_PROVIDERS.find((p) => p.name === 'cloudflare-workers-ai')?.baseUrl).toContain('${CLOUDFLARE_ACCOUNT_ID}');
    expect(CATALOG_PROVIDERS.find((p) => p.name === 'ollama')).toMatchObject({ envVars: [], baseUrl: 'http://localhost:11434/v1' });
  });
  test('chatgpt signs in instead of taking a key', () => {
    expect(catalogKeyVar('chatgpt')).toBeNull();
    const r = saveProviderDraft({ providers: [], defaultModel: null }, null, { kind: 'catalog', name: 'chatgpt' }, '', 'gpt-5.6');
    expect(r).toEqual({ next: { providers: [{ id: 'chatgpt', kind: 'catalog', keyVar: null }], defaultModel: 'chatgpt/gpt-5.6' }, keys: { set: [], remove: ['CHATGPT_OAUTH_TOKEN'] } });
    expect(saveProviderDraft({ providers: [], defaultModel: null }, null, { kind: 'catalog', name: 'chatgpt' }, 'pasted-token', 'gpt-5.6')).toEqual({ error: 'This provider takes no key.' });
    // A 0.7.0 entry that saved CHATGPT_OAUTH_TOKEN loses the key variable.
    expect(parseProviders([{ id: 'chatgpt', kind: 'catalog', keyVar: 'CHATGPT_OAUTH_TOKEN' }])).toEqual([{ id: 'chatgpt', kind: 'catalog', keyVar: null }]);
  });
});

describe('providers with plain values (milestone 23)', () => {
  const empty = { providers: [], defaultModel: null };
  const save = (name: string, options: Record<string, string>, key = '', extra: { cloudLogin?: boolean } = {}) =>
    saveProviderDraft(empty, null, { kind: 'catalog', name, options, ...extra }, key, 'm1');

  test('Azure: address and API version in the block, key by token_key', () => {
    const r = save('azure', { baseUrl: 'https://res.example.test/openai/v1/', apiVersion: '2025-04-01-preview' }, 'az-key');
    if ('error' in r) throw new Error(r.error);
    expect(r.next.providers).toEqual([{ id: 'azure', kind: 'catalog', keyVar: 'AZURE_API_KEY', options: { baseUrl: 'https://res.example.test/openai/v1/', apiVersion: '2025-04-01-preview' } }]);
    expect(r.keys.set).toEqual([{ name: 'AZURE_API_KEY', value: 'az-key' }]);
    expect(engineSetup(r.next).configYaml).toBe([
      'version: v1', 'providers:', '  azure:', '    provider: azure', '    base_url: "https://res.example.test/openai/v1"',
      '    token_key: AZURE_API_KEY', '    provider_opts:', '      api_version: "2025-04-01-preview"', '',
    ].join('\n'));
    expect(save('azure', {})).toEqual({ error: 'Enter the address.' });
    expect(save('azure', { baseUrl: 'https://u:p@res.example.test' })).toEqual({ error: expect.stringMatching(/credentials/) });
  });

  test('Cloudflare: the account and gateway fill the catalog template; nothing needs the environment', () => {
    const r = save('cloudflare-ai-gateway', { accountId: 'abc123', gatewayId: 'my-gw' }, 'cf-token');
    if ('error' in r) throw new Error(r.error);
    const yaml = engineSetup(r.next).configYaml;
    expect(yaml).toContain('    base_url: "https://gateway.ai.cloudflare.com/v1/abc123/my-gw/compat"');
    expect(yaml).toContain('    token_key: CLOUDFLARE_API_TOKEN');
    expect(yaml).not.toContain('${');
    expect(save('cloudflare-ai-gateway', { accountId: 'abc123' })).toEqual({ error: 'Enter the gateway id.' });
    expect(save('cloudflare-workers-ai', { accountId: 'a/b' })).toEqual({ error: expect.stringMatching(/account id/) });
  });

  test('Bedrock: region and profile as provider_opts; the computer’s AWS login has no key', () => {
    const r = save('amazon-bedrock', { region: 'eu-central-1', profile: 'work' }, '', { cloudLogin: true });
    if ('error' in r) throw new Error(r.error);
    expect(r.next.providers[0]).toEqual({ id: 'amazon-bedrock', kind: 'catalog', keyVar: null, options: { region: 'eu-central-1', profile: 'work' } });
    expect(engineSetup(r.next).configYaml).toContain('  amazon-bedrock:\n    provider: amazon-bedrock\n    provider_opts:\n      region: "eu-central-1"\n      profile: "work"\n');
    const k = save('amazon-bedrock', { region: 'us-east-1' }, 'bedrock-key');
    if ('error' in k) throw new Error(k.error);
    expect(engineSetup(k.next).configYaml).toContain('    token_key: AWS_BEARER_TOKEN_BEDROCK');
    expect(save('amazon-bedrock', { region: 'Mars' })).toEqual({ error: 'Enter an AWS region such as us-east-1.' });
  });

  test('Vertex AI: a route on google with project and location, no key; refs use vertex/', () => {
    const r = save('vertex', { project: 'my-project-1', location: 'us-central1' });
    if ('error' in r) throw new Error(r.error);
    expect(r.next).toEqual({ providers: [{ id: 'vertex', kind: 'catalog', keyVar: null, options: { project: 'my-project-1', location: 'us-central1' } }], defaultModel: 'vertex/m1' });
    expect(engineSetup(r.next).configYaml).toBe('version: v1\nproviders:\n  vertex:\n    provider: google\n    provider_opts:\n      project: "my-project-1"\n      location: "us-central1"\n');
    expect(save('vertex', { project: 'my-project-1', location: 'us-central1' }, 'a-key')).toEqual({ error: 'This provider takes no key.' });
    expect(save('vertex', { project: 'x' })).toEqual({ error: expect.stringMatching(/project/) });
  });

  test('Ollama: no block at the usual address, a block with another one', () => {
    const plain = save('ollama', {});
    if ('error' in plain) throw new Error(plain.error);
    expect(engineSetup(plain.next).configYaml).toBe('version: v1\n');
    const other = save('ollama', { baseUrl: 'http://192.0.2.5:11434/v1' });
    if ('error' in other) throw new Error(other.error);
    expect(engineSetup(other.next).configYaml).toBe('version: v1\nproviders:\n  ollama:\n    provider: ollama\n    base_url: "http://192.0.2.5:11434/v1"\n');
  });

  test('settings keep valid options and drop invalid ones; a route id is not a custom id', () => {
    expect(parseProviders([{ id: 'vertex', kind: 'catalog', keyVar: 'X', options: { project: 'my-project-1', location: 'us-central1', region: 'us-east-1' } }]))
      .toEqual([{ id: 'vertex', kind: 'catalog', keyVar: null, options: { project: 'my-project-1', location: 'us-central1' } }]);
    expect(parseProviders([{ id: 'ollama', kind: 'catalog', keyVar: null, options: { baseUrl: 'ftp://x' } }])).toEqual([{ id: 'ollama', kind: 'catalog', keyVar: null }]);
    const c = saveProviderDraft(empty, null, { kind: 'custom', label: 'vertex', baseUrl: 'http://h.example.test/v1' }, '', 'm');
    if ('error' in c) throw new Error(c.error);
    expect(c.next.providers[0]!.id).toBe('vertex-2');
  });
});
