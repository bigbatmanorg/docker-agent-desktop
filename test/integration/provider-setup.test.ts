// Roadmap 0.8 milestone 23: providers that need more than a key, on the real runtime. Azure-,
// Cloudflare- and Ollama-shaped fake servers are added the way the forms add them
// (saveProviderDraft, then engineSetup's config.yaml), tested with the real `docker-agent-desktop-bridge
// list-models` (list, test request), and one chat turn reaches each: Azure with its api-version
// query and key, Cloudflare at its account path with its token, Ollama without a key. Bedrock and
// Vertex blocks start, and a turn on them fails on the missing cloud login, not on the config
// (fact check, step 1).
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TurnController } from '../../src/client/turn.ts';
import { engineSetup } from '../../src/runtime/engine-config.ts';
import { saveProviderDraft, type ProviderEntry, type ProviderSettings } from '../../src/runtime/providers.ts';
import { haveRuntime, startHarness, waitFor, type Harness } from './harness.ts';
import { startMockModelServer, type MockModelServer } from './mock-model-server.ts';

function helper(req: object): Promise<Record<string, unknown>[]> {
  return new Promise((ok) => {
    const p = spawn(resolve(process.env.DOCKER_AGENT_DESKTOP_BRIDGE!), ['list-models'], { stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    p.stdout!.on('data', (d) => (out += String(d)));
    p.on('exit', () => ok(out.trim().split('\n').filter(Boolean).map((l) => JSON.parse(l))));
    p.stdin!.end(JSON.stringify(req) + '\n');
  });
}

/** The entry the form saves for this draft (the same pure function the form calls). */
function added(s: ProviderSettings, name: string, options: Record<string, string>, key: string, model: string, extra: { cloudLogin?: boolean } = {}): { next: ProviderSettings; entry: ProviderEntry } {
  const r = saveProviderDraft(s, null, { kind: 'catalog', name, options, ...extra }, key, model);
  if ('error' in r) throw new Error(r.error);
  return { next: r.next, entry: r.next.providers.at(-1)! };
}

describe.skipIf(!haveRuntime)('providers with plain values on the real runtime', () => {
  let h: Harness;
  let azure: MockModelServer;
  let cloudflare: MockModelServer;
  let ollama: MockModelServer;
  let dir: string;
  const azureKey = 'it-azure-key-0123456789';
  const cfToken = 'it-cf-token-0123456789';
  let settings: ProviderSettings = { providers: [], defaultModel: null };

  beforeAll(async () => {
    azure = await startMockModelServer({ requireKey: azureKey });
    cloudflare = await startMockModelServer({ requireKey: cfToken });
    ollama = await startMockModelServer({ models: ['llama3.2', 'qwen3'] });
    let a = added(settings, 'azure', { baseUrl: `${new URL(azure.url).origin}/openai/v1`, apiVersion: '2025-04-01-preview' }, azureKey, 'my-deployment');
    settings = a.next;
    a = added(settings, 'cloudflare-workers-ai', { accountId: 'acc123' }, cfToken, '');
    // The form fills Cloudflare's own address from the account id; the fake stands in for that
    // host at the same path shape (the one override in this test).
    const cf = a.entry as Extract<ProviderEntry, { kind: 'catalog' }>;
    settings = { ...a.next, providers: a.next.providers.map((p) => (p === cf ? { ...cf, options: { ...cf.options, baseUrl: `${new URL(cloudflare.url).origin}/client/v4/accounts/acc123/ai/v1` } } : p)) };
    settings = added(settings, 'ollama', { baseUrl: ollama.url }, '', '').next;
    settings = added(settings, 'amazon-bedrock', { region: 'eu-central-1', profile: 'docker-agent-desktop-it-none' }, '', '', { cloudLogin: true }).next;
    settings = added(settings, 'vertex', { project: 'docker-agent-desktop-it-project', location: 'us-central1' }, '', '').next;
    const setup = engineSetup(settings);
    mkdirSync(resolve('.work'), { recursive: true });
    dir = mkdtempSync(join(resolve('.work'), 'it-provider-setup-'));
    const empty = join(dir, 'empty');
    writeFileSync(empty, '');
    h = await startHarness({
      name: 'provider-setup', model: ollama, configYaml: setup.configYaml, defaultModel: setup.defaultModel!,
      // The keys as write-private stores them; the account id is not among them.
      envText: `AZURE_API_KEY=${azureKey}\nCLOUDFLARE_API_TOKEN=${cfToken}\n`,
      // No cloud login of this computer can be used: Bedrock and Vertex must fail on that.
      env: { AWS_CONFIG_FILE: empty, AWS_SHARED_CREDENTIALS_FILE: empty, AWS_ACCESS_KEY_ID: '', AWS_PROFILE: '', GOOGLE_APPLICATION_CREDENTIALS: join(dir, 'missing.json'), CLOUDSDK_CONFIG: join(dir, 'gcloud') },
    });
  }, 60_000);
  afterAll(async () => {
    await h?.close();
    for (const m of [azure, cloudflare, ollama]) await m?.close();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }, 30_000);

  it('config.yaml holds a block per provider, with no key and no ${VAR}', () => {
    const yaml = engineSetup(settings).configYaml;
    for (const id of ['azure', 'cloudflare-workers-ai', 'ollama', 'amazon-bedrock', 'vertex']) expect(yaml).toContain(`  ${id}:\n`);
    expect(yaml).toContain('    provider: google\n');
    expect(yaml).not.toContain(azureKey);
    expect(yaml).not.toContain(cfToken);
    expect(yaml).not.toContain('${');
  });

  it('Test: Ollama lists its models; Azure and Cloudflare answer a test request with the saved key', async () => {
    const envFile = join(h.home, '.env');
    expect(await helper({ baseUrl: ollama.url, keyVar: null, envFile: '' })).toEqual([{ event: 'models', ids: ['llama3.2', 'qwen3'] }]);
    expect(await helper({ baseUrl: `${new URL(azure.url).origin}/openai/v1`, keyVar: 'AZURE_API_KEY', envFile, request: 'my-deployment' })).toEqual([{ event: 'answered', model: 'my-deployment' }]);
    const cfBase = `${new URL(cloudflare.url).origin}/client/v4/accounts/acc123/ai/v1`;
    expect(await helper({ baseUrl: cfBase, keyVar: 'CLOUDFLARE_API_TOKEN', envFile, request: '@cf/meta/llama-3.1-8b-instruct' })).toEqual([{ event: 'answered', model: '@cf/meta/llama-3.1-8b-instruct' }]);
    // A wrong key is named in words and not echoed.
    const wrong = await helper({ baseUrl: cfBase, keyVar: null, envFile: '', key: 'wrong-token', request: 'm' });
    expect(wrong[0]).toMatchObject({ event: 'error' });
    expect(String(wrong[0]!.message)).toContain('401 Unauthorized: the key was refused');
    expect(JSON.stringify(wrong)).not.toContain('wrong-token');
  });

  const turn = async (model: string) => {
    const s = await h.api.createSession({ working_dir: h.project });
    const t = new TurnController(h.api, s.id!);
    await t.start({ agentId: 'mock', model, messages: [{ role: 'user', content: `hello ${model}` }] });
    await waitFor(() => !t.active, 30_000, `turn on ${model}`);
    return t;
  };
  const chats = (m: MockModelServer) => m.requests.filter((r) => r.path.split('?')[0]!.endsWith('/chat/completions') && !JSON.stringify(r.body).includes('generates concise, descriptive titles'));

  it('a chat turn reaches each fake server the way its provider sends it', async () => {
    let t = await turn('azure/my-deployment');
    expect(t.state.status).toBe('finished');
    const az = chats(azure).at(-1)!;
    expect(az.path).toBe('/openai/v1/chat/completions?api-version=2025-04-01-preview');
    expect(az.authorization).toBe(`Bearer ${azureKey}`);
    expect((az.body as { model: string }).model).toBe('my-deployment');

    t = await turn('cloudflare-workers-ai/@cf/meta/llama-3.1-8b-instruct');
    expect(t.state.status).toBe('finished');
    const cf = chats(cloudflare).at(-1)!;
    expect(cf.path).toBe('/client/v4/accounts/acc123/ai/v1/chat/completions');
    expect(cf.authorization).toBe(`Bearer ${cfToken}`);
    expect((cf.body as { model: string }).model).toBe('@cf/meta/llama-3.1-8b-instruct');

    t = await turn('ollama/qwen3');
    expect(t.state.status).toBe('finished');
    const ol = chats(ollama).at(-1)!;
    expect(ol.authorization).toBeUndefined();
    expect((ol.body as { model: string }).model).toBe('qwen3');
  }, 120_000);

  it('Bedrock and Vertex: the blocks load, and a turn fails on the missing cloud login', async () => {
    const before = [azure, cloudflare, ollama].map((m) => m.requests.length);
    for (const [model, words] of [['amazon-bedrock/global.anthropic.claude-sonnet-5', /app-it-none|profile|credential/i], ['vertex/gemini-4-hydrogen', /credential|default/i]] as const) {
      // docker-agent may refuse the run when it builds the model (Bedrock: "failed to get shared
      // config profile") or report it as an error event of the turn.
      let errors = '';
      try {
        const t = await turn(model);
        errors = t.state.items.filter((i) => i.kind === 'notice' && i.level === 'error').map((i) => (i as { text: string }).text).join('\n');
      } catch (e) {
        errors = e instanceof Error ? e.message : String(e);
      }
      if (process.env.DOCKER_AGENT_DESKTOP_IT_SHOW) console.log(`FACT ${model}: ${errors}`);
      expect(errors, `${model}: ${errors}`).toMatch(words);
      expect(errors).not.toMatch(/yaml|unknown provider|unmarshal/i);
    }
    // Nothing went to the fakes.
    expect([azure, cloudflare, ollama].map((m) => m.requests.length)).toEqual(before);
  }, 120_000);
});
