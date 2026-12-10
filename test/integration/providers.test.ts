// Roadmap 0.5 milestone 2: several providers at once. Two custom providers in config.yaml (one with
// a key from .env) plus a catalog key in .env; one chat switches between `local-a/m1`,
// `local-b/m2` and the default by run override, with no restart, and each request reaches the
// right mock (fact check, step 1, and the milestone's integration test).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TurnController } from '../../src/client/turn.ts';
import { engineSetup } from '../../src/runtime/engine-config.ts';
import { haveRuntime, startHarness, waitFor, type Harness } from './harness.ts';
import { startMockModelServer, type MockModelServer } from './mock-model-server.ts';

describe.skipIf(!haveRuntime)('several providers in one runtime', () => {
  let h: Harness;
  let a: MockModelServer;
  let b: MockModelServer;
  const keyA = 'it-key-a-0123456789';
  beforeAll(async () => {
    a = await startMockModelServer({ requireKey: keyA });
    b = await startMockModelServer();
    // The config.yaml and default model Docker Agent writes for this list of providers.
    const setup = engineSetup({
      providers: [
        { id: 'local-a', kind: 'custom', label: 'Local A', baseUrl: a.url, keyVar: 'DOCKER_AGENT_DESKTOP_KEY_LOCAL_A' },
        { id: 'local-b', kind: 'custom', label: 'Local B', baseUrl: b.url, keyVar: null },
        { id: 'anthropic', kind: 'catalog', keyVar: 'ANTHROPIC_API_KEY' },
      ],
      defaultModel: 'local-a/m-default',
    });
    h = await startHarness({
      name: 'providers', model: a, configYaml: setup.configYaml, defaultModel: setup.defaultModel!,
      envText: `DOCKER_AGENT_DESKTOP_KEY_LOCAL_A=${keyA}\nANTHROPIC_API_KEY=sk-ant-not-a-real-key\n`,
    });
  }, 60_000);
  afterAll(async () => {
    await h?.close();
    await a?.close();
    await b?.close();
  }, 30_000);

  const modelsSeen = (m: MockModelServer, from: number) => m.requests.slice(from)
    .filter((r) => r.path.endsWith('/chat/completions') && !JSON.stringify(r.body).includes('generates concise, descriptive titles'))
    .map((r) => (r.body as { model?: string }).model);

  it('one chat runs on a/m1, then b/m2, then the default, each on the right endpoint', async () => {
    const s = await h.api.createSession({ working_dir: h.project });
    const t = new TurnController(h.api, s.id!);
    const turn = async (model: string | undefined, text: string) => {
      const [na, nb] = [a.requests.length, b.requests.length];
      await t.start({ agentId: 'mock', ...(model ? { model } : {}), messages: [{ role: 'user', content: text }] });
      await waitFor(() => !t.active, 20_000, 'turn end');
      expect(t.state.status).toBe('finished');
      return { a: modelsSeen(a, na), b: modelsSeen(b, nb) };
    };
    expect(await turn('local-a/m1', 'one')).toEqual({ a: ['m1'], b: [] });
    expect(await turn('local-b/m2', 'two')).toEqual({ a: [], b: ['m2'] });
    // An empty model keeps the last override on the session (DOCKER-AGENT-FACTS "Model per chat").
    expect(await turn(undefined, 'three')).toEqual({ a: [], b: ['m2'] });
    // Back to the default: Docker Agent sends the default model once.
    expect(await turn('local-a/m-default', 'four')).toEqual({ a: ['m-default'], b: [] });
    // Requests to A carried its key; B got none.
    expect(a.requests.filter((r) => r.path.endsWith('/chat/completions')).every((r) => r.authorization === `Bearer ${keyA}`)).toBe(true);
    expect(b.requests.every((r) => !r.authorization)).toBe(true);
  });

  it('a new chat without an override runs on the default model', async () => {
    const s = await h.api.createSession({ working_dir: h.project });
    const t = new TurnController(h.api, s.id!);
    const na = a.requests.length;
    await t.start({ agentId: 'mock', messages: [{ role: 'user', content: 'default' }] });
    await waitFor(() => !t.active, 20_000, 'turn end');
    expect(modelsSeen(a, na)).toEqual(['m-default']);
  });
});

describe.skipIf(!haveRuntime)('a key file whose last key was removed', () => {
  it('a .env with only an empty line does not stop the start', async () => {
    const h = await startHarness({ name: 'emptyenv', envText: '\n' });
    try {
      const s = await h.api.createSession({ working_dir: h.project });
      const t = new TurnController(h.api, s.id!);
      await t.start({ agentId: 'mock', messages: [{ role: 'user', content: 'hi' }] });
      await waitFor(() => !t.active, 20_000, 'turn end');
      expect(t.state.status).toBe('finished');
    } finally {
      await h.close();
    }
  }, 60_000);
});
