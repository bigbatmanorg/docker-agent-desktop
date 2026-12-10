// Roadmap 0.4 milestone 4: ProjectRuntime with a fake supervisor and API.
import { describe, expect, test } from 'vitest';
import { ProjectRuntime, StartError, type ProjectRuntimeDeps, type RuntimeState } from '../src/runtime/project-runtime.ts';

function harness(o: { listed?: string[]; staged?: string[]; startFails?: string; turnRunning?: boolean; answer?: boolean; nativeFile?: string } = {}) {
  const calls: string[] = [];
  let port = 0;
  const sups: { onState(s: RuntimeState, e: string | null): void }[] = [];
  const deps: ProjectRuntimeDeps = {
    async stage() {
      calls.push('stage');
      if (o.nativeFile) return { staged: [], agentsDir: o.nativeFile, nativeFile: o.nativeFile };
      return { staged: (o.staged ?? ['assistant', 'team']).map((n) => ({ name: n, source: 'built-in' as const, path: `/agents/${n}.yaml` })), agentsDir: '/p/agents-1' };
    },
    async engine() {
      return { env: {}, envFile: '' };
    },
    supervisor(opts) {
      const n = ++port;
      const sup = {
        endpoint: null as { baseUrl: string; token: string } | null,
        async start() {
          calls.push(`start ${n}`);
          if (o.startFails) throw new Error(o.startFails);
          sup.endpoint = { baseUrl: `http://127.0.0.1:${n}`, token: 't' };
        },
        async stop() {
          calls.push(`stop ${n}`);
        },
      };
      sups.push({ onState: opts.onState });
      return sup;
    },
    api: () => ({
      async listAgents() {
        return (o.listed ?? ['assistant', 'team']).map((name) => ({ name, description: `${name} agent` })) as never;
      },
      async getAgentConfig(name: string) {
        throw new Error(`\x1b[31m${name}.yaml: unknown field "modle"\x1b[0m`);
      },
    }),
    async log(m) {
      calls.push(`log ${m}`);
    },
    changed() {},
    turnRunning: () => o.turnRunning ?? false,
    async ask() {
      calls.push('ask');
      return o.answer ?? false;
    },
  };
  return { rt: new ProjectRuntime('/f', '/p', deps), calls, sups };
}

describe('ProjectRuntime', () => {
  test('start stages, starts and lists the agents', async () => {
    const { rt, calls } = harness();
    expect(await rt.start()).toBeNull();
    expect(rt.state).toBe('running');
    expect(rt.agents.map((a) => a.name)).toEqual(['assistant', 'team']);
    expect(rt.api).not.toBeNull();
    expect(calls.filter((c) => !c.startsWith('log'))).toEqual(['stage', 'start 1']);
  });

  test('restart stops the old supervisor before the new one starts', async () => {
    const { rt, calls } = harness();
    await rt.start();
    expect(await rt.restart('Reload agents.')).toBeNull();
    expect(calls.filter((c) => !c.startsWith('log'))).toEqual(['stage', 'start 1', 'stage', 'stop 1', 'start 2']);
    expect(rt.endpoint?.baseUrl).toBe('http://127.0.0.1:2');
  });

  test('restart asks while a turn runs in the folder; no means nothing happens', async () => {
    const { rt, calls } = harness({ turnRunning: true, answer: false });
    await rt.start();
    expect(await rt.restart('Reload agents.')).toBe('cancelled');
    expect(calls.filter((c) => !c.startsWith('log'))).toEqual(['stage', 'start 1', 'ask']);
    expect(rt.state).toBe('running');
  });

  test('a rejected agent file fails a strict start and is reported by a tolerant one', async () => {
    const strict = harness({ listed: ['assistant'], staged: ['assistant', 'broken'] });
    await expect(strict.rt.start()).rejects.toMatchObject({ agentCheck: true, message: expect.stringContaining('unknown field "modle"') });
    expect(strict.rt.state).toBe('failed');
    expect(strict.calls).toContain('stop 1');
    const tolerant = harness({ listed: ['assistant'], staged: ['assistant', 'broken'] });
    const r = await tolerant.rt.start({ tolerateAgentErrors: true });
    expect(r).toContain('broken.yaml (built-in) is invalid');
    expect(r).not.toContain('\x1b');
    expect(tolerant.rt.state).toBe('running');
    expect(tolerant.rt.agents.map((a) => a.name)).toEqual(['assistant']);
  });

  test('a failed start is a StartError with agentCheck false', async () => {
    const { rt } = harness({ startFails: 'The helper could not be started.' });
    const e = await rt.start().catch((x) => x);
    expect(e).toBeInstanceOf(StartError);
    expect(e.agentCheck).toBe(false);
    expect(rt.state).toBe('failed');
    expect(rt.api).toBeNull();
  });

  test('a second start while one runs answers busy', async () => {
    const { rt } = harness();
    const first = rt.start();
    expect(await rt.start()).toBe('busy');
    await first;
  });

  test('the runtime dying while running marks the folder failed; stop clears it', async () => {
    const { rt, sups, calls } = harness();
    await rt.start();
    sups[0]!.onState('failed', 'docker-agent exited unexpectedly (code 2).');
    expect(rt.state).toBe('failed');
    expect(rt.error).toMatch(/exited unexpectedly/);
    expect(rt.api).toBeNull();
    await rt.stop();
    expect(rt.state).toBe('stopped');
    expect(calls).toContain('stop 1');
  });
});

describe('ProjectRuntime with a native file', () => {
  test('a loaded native file lists its agent as the project file', async () => {
    const { rt } = harness({ nativeFile: '/w/docker-agent.yaml', listed: ['docker-agent'] });
    expect(await rt.start()).toBeNull();
    expect(rt.agents).toEqual([{ name: 'docker-agent', description: 'docker-agent agent', source: 'project', path: '/w/docker-agent.yaml', native: true }]);
  });
  test('a rejected native file reports the runtime\'s reason, not only "no agents"', async () => {
    const { rt } = harness({ nativeFile: '/w/ext/bad.yaml', listed: [] });
    const e = await rt.start().catch((x: unknown) => x);
    expect(e).toBeInstanceOf(StartError);
    expect((e as StartError).agentCheck).toBe(true);
    expect((e as StartError).message).toBe('The agent file /w/ext/bad.yaml is invalid:\nbad.yaml: unknown field "modle"');
    expect(rt.state).toBe('failed');
  });
});

describe('ProjectRuntime with the background service', () => {
  function managedHarness(o: { listed?: string[] } = {}) {
    const calls: string[] = [];
    let n = 0;
    const deps: ProjectRuntimeDeps = {
      stage: async () => ({ staged: [{ name: 'assistant', source: 'built-in' as const, path: '/a.yaml' }], agentsDir: '/p/agents-managed' }),
      engine: async () => ({ env: {}, envFile: '' }),
      supervisor() {
        const k = ++n;
        const sup = {
          endpoint: null as { baseUrl: string; token: string } | null,
          async start() { calls.push(`start ${k}`); sup.endpoint = { baseUrl: `http://127.0.0.1:${k}`, token: 't' }; },
          async stop() { calls.push(`detach ${k}`); },
          async shutdown() { calls.push(`shutdown ${k}`); },
          async discard() { calls.push(`discard ${k}`); },
        };
        return sup;
      },
      api: () => ({ listAgents: async () => (o.listed ?? ['assistant']).map((name) => ({ name, description: '' })) as never, getAgentConfig: async () => { throw new Error('bad'); } }),
      log: async () => {},
      changed() {},
      turnRunning: () => false,
      ask: async () => true,
    };
    return { rt: new ProjectRuntime('/f', '/p', deps), calls };
  }

  test('a restart replaces the service (shutdown), closing the window only detaches', async () => {
    const { rt, calls } = managedHarness();
    await rt.start();
    await rt.restart('new providers');
    await rt.stop();
    expect(calls).toEqual(['start 1', 'shutdown 1', 'start 2', 'detach 2']);
  });

  test('a start that fails after the service started discards it', async () => {
    const { rt, calls } = managedHarness({ listed: [] });
    await expect(rt.start()).rejects.toThrow();
    expect(calls).toEqual(['start 1', 'discard 1']);
  });
});
