// @vitest-environment jsdom
// Roadmap 0.8 milestone 23 step 4–5: the provider gallery (search, groups, added marker), the
// setup form of each kind (fields, Get a key, Test, Test with a request, Check credentials, model
// list), keys only in the key changes Docker Agent writes with write-private, local server discovery, and
// the configured list's states.
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
vi.mock('@neutralinojs/lib', () => {
  const fail = new Proxy({}, { get: () => async () => { throw new Error('no native host in tests'); } });
  return { filesystem: fail, os: fail, app: fail, events: fail, init: () => {}, window: fail, computer: fail, clipboard: fail };
});
vi.mock('../src/platform/env.ts', async (orig) => ({ ...(await orig<typeof import('../src/platform/env.ts')>()), getEnv: async () => '' }));
const opened: string[] = [];
vi.mock('../src/ui/links.tsx', async (orig) => ({ ...(await orig<object>()), openLink: async (url: string) => void opened.push(url) }));
import { discoverLocal, LOCAL_CANDIDATES, useEndpointModels, type EndpointRequest, type ProviderCheckRequest } from '../src/runtime/endpoint-models.ts';
import type { KeyChanges, ProviderSettings } from '../src/runtime/providers.ts';
import { useAgents } from '../src/stores/agents.ts';
import { DEFAULT_SETTINGS, useSettings } from '../src/stores/settings.ts';
import { Providers } from '../src/ui/setup/Providers.tsx';

const runner = vi.fn(async (_req: EndpointRequest): Promise<string[]> => []);
const check = vi.fn(async (_req: ProviderCheckRequest) => ({ event: 'answered' as const }) as { event: 'answered' } | { event: 'credentials'; found: boolean; source: string });
let onSave: ReturnType<typeof vi.fn<(next: ProviderSettings, keys: KeyChanges) => Promise<void>>>;
const none: ProviderSettings = { providers: [], defaultModel: null };

beforeEach(() => {
  opened.length = 0;
  onSave = vi.fn(async () => {});
  runner.mockReset();
  runner.mockImplementation(async () => []);
  check.mockReset();
  check.mockImplementation(async () => ({ event: 'answered' }));
  useEndpointModels.setState({ lists: {}, runner, check });
  useAgents.setState({ app: { home: '/home', bridge: '/b', runtime: '/r' } });
  useSettings.setState({ settings: { ...DEFAULT_SETTINGS, ...none } });
});
afterEach(cleanup);

const choose = (label: string) => fireEvent.click(screen.getByRole('button', { name: `Choose ${label}` }));
const field = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

describe('gallery', () => {
  test('groups in order, a setup badge per tile, search by description, Custom endpoint and Advanced last', () => {
    render(<Providers settings={none} savedKeys={new Set()} onSave={onSave} />);
    const sections = screen.getAllByRole('region').map((s) => s.getAttribute('aria-label'));
    expect(sections).toEqual(['Choose a model provider', 'Model makers', 'Subscriptions', 'Routers and gateways', 'Fast and open-model hosts', 'Cloud platforms', 'On this computer', 'Other']);
    expect(within(screen.getByRole('region', { name: 'Cloud platforms' })).getByRole('button', { name: 'Choose Google Vertex AI' }).textContent).toContain('Cloud account');
    expect(screen.getByRole('button', { name: 'Choose Ollama' }).textContent).toContain('Local');
    expect(screen.getByRole('button', { name: 'Choose ChatGPT' }).textContent).toContain('Sign in');
    expect(screen.getAllByRole('button', { name: /^Choose / })).toHaveLength(43 + 4 + 2);
    field('Search providers', 'kimi');
    expect(screen.getAllByRole('button', { name: /^Choose / }).map((b) => b.getAttribute('aria-label'))).toEqual(['Choose Moonshot AI']);
    field('Search providers', 'zzz');
    expect(screen.getByRole('status').textContent).toContain('No provider matches');
  });

  test('providers already added are marked and cannot be chosen again', () => {
    const s: ProviderSettings = { providers: [{ id: 'groq', kind: 'catalog', keyVar: 'GROQ_API_KEY' }], defaultModel: 'groq/m' };
    render(<Providers settings={s} savedKeys={new Set(['GROQ_API_KEY'])} onSave={onSave} />);
    fireEvent.click(screen.getByText('Add provider'));
    const groq = screen.getByRole('button', { name: 'Choose Groq' }) as HTMLButtonElement;
    expect(groq.disabled).toBe(true);
    expect(groq.textContent).toContain('added');
  });

  test('Find servers on this computer: what answers is offered with its models; choosing Ollama opens its form with them', async () => {
    runner.mockImplementation(async (r) => {
      if (r.baseUrl === 'http://localhost:11434/v1') return ['llama3.2', 'qwen3'];
      throw new Error('could not reach');
    });
    render(<Providers settings={none} savedKeys={new Set()} onSave={onSave} />);
    fireEvent.click(screen.getByRole('button', { name: 'Find servers on this computer' }));
    const found = await screen.findByRole('list', { name: 'Servers found' });
    expect(within(found).getByRole('button', { name: 'Use Ollama found at http://localhost:11434/v1' }).textContent).toContain('Found at http://localhost:11434/v1 · 2 models');
    expect(runner.mock.calls.map(([r]) => [r.baseUrl, r.timeoutMs])).toEqual(LOCAL_CANDIDATES.map((c) => [c.baseUrl, 500]));
    fireEvent.click(within(found).getByRole('button', { name: 'Use Ollama found at http://localhost:11434/v1' }));
    expect(screen.getByRole('status').textContent).toBe('Found 2 models.');
    expect((screen.getByLabelText('Default model') as HTMLInputElement).value).toBe('llama3.2');
    expect(screen.queryByLabelText(/API key/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(onSave).toHaveBeenCalledWith({ providers: [{ id: 'ollama', kind: 'catalog', keyVar: null }], defaultModel: 'ollama/llama3.2' }, { set: [], remove: [] }));
  });

  test('nothing answers: the ports tried are named', async () => {
    runner.mockImplementation(async () => { throw new Error('no'); });
    render(<Providers settings={none} savedKeys={new Set()} onSave={onSave} />);
    fireEvent.click(screen.getByRole('button', { name: 'Find servers on this computer' }));
    expect((await screen.findByText(/No server answered/)).textContent).toContain('11434, 1234, 8000, 8080, 12434');
  });
});

describe('setup forms', () => {
  test('a key provider: Get a key, Test lists models with the typed key and the provider’s list API, the key only in the key changes', async () => {
    runner.mockImplementation(async () => ['claude-x', 'claude-sonnet-5']);
    render(<Providers settings={none} savedKeys={new Set()} onSave={onSave} />);
    choose('Anthropic');
    fireEvent.click(screen.getByRole('button', { name: 'Get a key' }));
    expect(opened).toEqual(['https://platform.claude.com/']);
    field('API key', 'sk-ant-typed');
    fireEvent.click(screen.getByRole('button', { name: 'Test' }));
    expect((await screen.findByText('Found 2 models.')).textContent).toBeTruthy();
    expect(runner).toHaveBeenCalledWith({ baseUrl: 'https://api.anthropic.com', keyVar: 'ANTHROPIC_API_KEY', envFile: expect.stringMatching(/home.\.env$/), key: 'sk-ant-typed', api: 'anthropic' });
    // The catalog default first.
    expect([...document.querySelectorAll('#docker-agent-desktop-test-models option')].map((o) => (o as HTMLOptionElement).value)).toEqual(['claude-sonnet-5', 'claude-x']);
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(onSave).toHaveBeenCalledWith(
      { providers: [{ id: 'anthropic', kind: 'catalog', keyVar: 'ANTHROPIC_API_KEY' }], defaultModel: 'anthropic/claude-sonnet-5' },
      { set: [{ name: 'ANTHROPIC_API_KEY', value: 'sk-ant-typed' }], remove: [] },
    ));
    expect(JSON.stringify(onSave.mock.calls[0]![0])).not.toContain('sk-ant-typed');
  });

  test('Test with a request sends one request with the typed model; errors show in words', async () => {
    render(<Providers settings={none} savedKeys={new Set()} onSave={onSave} />);
    choose('Groq');
    field('API key', 'gsk-typed');
    fireEvent.click(screen.getByRole('button', { name: 'Test with a request' }));
    expect((await screen.findByText(/The key was accepted: llama-3.3-70b-versatile answered/)).textContent).toBeTruthy();
    expect(check).toHaveBeenCalledWith(expect.objectContaining({ baseUrl: 'https://api.groq.com/openai/v1', key: 'gsk-typed', request: 'llama-3.3-70b-versatile' }));
    check.mockRejectedValueOnce(new Error('https://api.groq.com/openai/v1/chat/completions answered 401 Unauthorized: the key was refused'));
    fireEvent.click(screen.getByRole('button', { name: 'Test with a request' }));
    expect((await screen.findByText(/the key was refused/)).className).toContain('text-destructive');
  });

  test('Azure: address and API version fields, no list but a test request; saved into options', async () => {
    render(<Providers settings={none} savedKeys={new Set()} onSave={onSave} />);
    choose('Azure OpenAI');
    expect(screen.queryByRole('button', { name: 'Test' })).toBeNull();
    field('Address', 'https://res.example.test/openai/v1');
    field('API version', '2025-04-01-preview');
    field('API key', 'az-typed');
    field('Default model', 'my-deployment');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(onSave).toHaveBeenCalledWith(
      { providers: [{ id: 'azure', kind: 'catalog', keyVar: 'AZURE_API_KEY', options: { baseUrl: 'https://res.example.test/openai/v1', apiVersion: '2025-04-01-preview' } }], defaultModel: 'azure/my-deployment' },
      { set: [{ name: 'AZURE_API_KEY', value: 'az-typed' }], remove: [] },
    ));
  });

  test('Cloudflare AI Gateway: a missing gateway id is named; the test request goes to the filled-in address', async () => {
    render(<Providers settings={none} savedKeys={new Set()} onSave={onSave} />);
    choose('Cloudflare AI Gateway');
    field('Account id', 'abc123');
    field('API key', 'cf-typed');
    field('Default model', 'workers-ai/@cf/meta/llama-3.1-8b-instruct');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect((await screen.findByRole('alert')).textContent).toContain('Enter the gateway id.');
    field('Gateway id', 'gw1');
    fireEvent.click(screen.getByRole('button', { name: 'Test with a request' }));
    await waitFor(() => expect(check).toHaveBeenCalledWith(expect.objectContaining({ baseUrl: 'https://gateway.ai.cloudflare.com/v1/abc123/gw1/compat' })));
  });

  test('Bedrock with the AWS credentials of this computer: profile field, Check credentials, no key field', async () => {
    check.mockImplementation(async () => ({ event: 'credentials', found: true, source: 'the profile work in /h/.aws/config' }));
    render(<Providers settings={none} savedKeys={new Set()} onSave={onSave} />);
    choose('Amazon Bedrock');
    expect(screen.getByLabelText('API key')).toBeTruthy();
    expect(screen.queryByLabelText('AWS profile')).toBeNull();
    fireEvent.click(screen.getByLabelText(/AWS credentials of this computer/));
    expect(screen.queryByLabelText('API key')).toBeNull();
    expect((screen.getByLabelText('Region') as HTMLInputElement).value).toBe('us-east-1');
    field('AWS profile', 'work');
    fireEvent.click(screen.getByRole('button', { name: 'Check credentials' }));
    expect((await screen.findByText('Credentials found: the profile work in /h/.aws/config'))).toBeTruthy();
    expect(check).toHaveBeenCalledWith({ credentials: 'aws', profile: 'work' });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(onSave).toHaveBeenCalledWith(
      { providers: [{ id: 'amazon-bedrock', kind: 'catalog', keyVar: null, options: { region: 'us-east-1', profile: 'work' } }], defaultModel: 'amazon-bedrock/global.anthropic.claude-sonnet-5' },
      { set: [], remove: [] },
    ));
  });

  test('Vertex AI: project and location, gcloud named, credentials not found is shown as an error', async () => {
    check.mockImplementation(async () => ({ event: 'credentials', found: false, source: 'no /h/.config/gcloud/application_default_credentials.json; run gcloud auth application-default login' }));
    render(<Providers settings={none} savedKeys={new Set()} onSave={onSave} />);
    choose('Google Vertex AI');
    expect(screen.queryByLabelText('API key')).toBeNull();
    expect(screen.getByText(/Docker Agent never runs gcloud itself/).textContent).toContain('gcloud auth application-default login');
    fireEvent.click(screen.getByRole('button', { name: 'Check credentials' }));
    expect((await screen.findByText(/No credentials found/)).className).toContain('text-destructive');
    field('Project id', 'my-project-1');
    field('Location', 'us-central1');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(onSave).toHaveBeenCalledWith(
      { providers: [{ id: 'vertex', kind: 'catalog', keyVar: null, options: { project: 'my-project-1', location: 'us-central1' } }], defaultModel: 'vertex/gemini-4-hydrogen' },
      { set: [], remove: [] },
    ));
  });

  test('LM Studio becomes a custom endpoint with its usual address', async () => {
    render(<Providers settings={none} savedKeys={new Set()} onSave={onSave} />);
    choose('LM Studio');
    expect((screen.getByLabelText('Base URL') as HTMLInputElement).value).toBe('http://localhost:1234/v1');
    expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('LM Studio');
    field('Default model', 'qwen3');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(onSave).toHaveBeenCalledWith(
      { providers: [{ id: 'lm-studio', kind: 'custom', label: 'LM Studio', baseUrl: 'http://localhost:1234/v1', keyVar: null }], defaultModel: 'lm-studio/qwen3' },
      { set: [], remove: [] },
    ));
  });

  test('Back returns to the gallery', () => {
    render(<Providers settings={none} savedKeys={new Set()} onSave={onSave} />);
    choose('Mistral AI');
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(screen.getByLabelText('Search providers')).toBeTruthy();
  });
});

describe('configured list', () => {
  test('group, state and Test again per provider', async () => {
    runner.mockImplementation(async (r) => {
      if (r.baseUrl.includes('11434')) return ['llama3.2'];
      if (r.api === 'anthropic') throw new Error('https://api.anthropic.com/v1/models answered 401 Unauthorized: the key was refused');
      return ['a'];
    });
    check.mockImplementation(async () => ({ event: 'credentials', found: true, source: '/h/.config/gcloud/application_default_credentials.json' }));
    const s: ProviderSettings = {
      providers: [
        { id: 'anthropic', kind: 'catalog', keyVar: 'ANTHROPIC_API_KEY' },
        { id: 'ollama', kind: 'catalog', keyVar: null },
        { id: 'vertex', kind: 'catalog', keyVar: null, options: { project: 'my-project-1', location: 'us-central1' } },
      ],
      defaultModel: 'anthropic/claude-sonnet-5',
    };
    render(<Providers settings={s} savedKeys={new Set(['ANTHROPIC_API_KEY'])} onSave={onSave} />);
    const row = (n: string) => screen.getByLabelText(`Provider ${n}`);
    expect(row('anthropic').textContent).toContain('Model makers · key saved');
    await waitFor(() => expect(row('ollama').textContent).toContain('On this computer · local server reachable'));
    await waitFor(() => expect(row('vertex').textContent).toContain('Cloud platforms · credentials found'));
    expect(row('vertex').textContent).not.toContain('key');
    fireEvent.click(screen.getByRole('button', { name: 'Test anthropic again' }));
    expect((await within(row('anthropic')).findByRole('status')).textContent).toContain('the key was refused');
    fireEvent.click(screen.getByRole('button', { name: 'Test ollama again' }));
    expect((await within(row('ollama')).findByRole('status')).textContent).toBe('1 model listed');
  });

  test('a local server that does not answer is shown so', async () => {
    runner.mockImplementation(async () => { throw new Error('could not reach'); });
    render(<Providers settings={{ providers: [{ id: 'dmr', kind: 'catalog', keyVar: null }], defaultModel: 'dmr/ai/qwen3' }} savedKeys={new Set()} onSave={onSave} />);
    await waitFor(() => expect(screen.getByLabelText('Provider dmr').textContent).toContain('local server not reachable'));
  });
});

describe('discoverLocal', () => {
  test('asks every candidate at once and keeps the order of those that answered', async () => {
    const order: string[] = [];
    const list = async (r: EndpointRequest) => {
      order.push(r.baseUrl);
      if (r.baseUrl.includes('1234')) return ['m'];
      if (r.baseUrl.includes('12434')) return [];
      throw new Error('no');
    };
    expect((await discoverLocal(list)).map((s) => [s.id, s.models])).toEqual([['lmstudio', ['m']], ['dmr', []]]);
    expect(order).toHaveLength(LOCAL_CANDIDATES.length);
  });
});

describe('GUI findings (milestone 23)', () => {
  test('Test without any key asks for the key and calls nothing', async () => {
    render(<Providers settings={none} savedKeys={new Set()} onSave={onSave} />);
    choose('Anthropic');
    fireEvent.click(screen.getByRole('button', { name: 'Test' }));
    expect((await screen.findByRole('status')).textContent).toBe('Enter the API key first.');
    fireEvent.click(screen.getByRole('button', { name: 'Test with a request' }));
    expect(screen.getByRole('status').textContent).toBe('Enter the API key first.');
    expect(runner).not.toHaveBeenCalled();
    expect(check).not.toHaveBeenCalled();
  });

  test('a found server has its own name, apart from the tile of the same provider', async () => {
    runner.mockImplementation(async (r) => (r.baseUrl.includes(':1234/') ? ['m'] : Promise.reject(new Error('no'))));
    render(<Providers settings={none} savedKeys={new Set()} onSave={onSave} />);
    fireEvent.click(screen.getByRole('button', { name: 'Find servers on this computer' }));
    await screen.findByRole('list', { name: 'Servers found' });
    expect(screen.getAllByRole('button', { name: 'Choose LM Studio' })).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Use LM Studio found at http://localhost:1234/v1' })).toBeTruthy();
    expect(screen.getByText('Found on this computer')).toBeTruthy();
  });
});
