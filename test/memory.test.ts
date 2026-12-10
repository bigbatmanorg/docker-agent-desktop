// Roadmap 0.5 milestone 4: the shared memory's path in every runtime start, and the built-in
// agent files that use it.
import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import { engineEnv, engineSetup, memoryDbPath } from '../src/runtime/engine-config.ts';

const P = { providers: [{ id: 'local', kind: 'custom' as const, label: 'L', baseUrl: 'http://h/v1', keyVar: null }], defaultModel: 'local/m' };
const norm = (p: string) => p.replace(/\\/g, '/');

describe('DOCKER_AGENT_DESKTOP_MEMORY_DB', () => {
  test('every runtime start sets it under DOCKER_AGENT_DESKTOP_HOME, also with spaces in the path', () => {
    for (const home of ['/home/u/.docker-agent-desktop', '/home/u/my app home', 'C:\\Users\\A B\\.docker-agent-desktop']) {
      const env = engineEnv(home, engineSetup(P));
      expect(norm(env.DOCKER_AGENT_DESKTOP_MEMORY_DB!)).toBe(norm(home) + '/memory/memory.db');
      expect(env.DOCKER_AGENT_DEFAULT_MODEL).toBe('local/m');
    }
    const envOnly = engineEnv('/h', engineSetup({ providers: [{ id: 'environment', kind: 'environment' }], defaultModel: null }));
    expect(envOnly).toEqual({ DOCKER_AGENT_DESKTOP_MEMORY_DB: memoryDbPath('/h') });
  });
});

describe('built-in agent files', () => {
  const file = (n: string) => readFileSync(`resources/agents/${n}.yaml`, 'utf8');
  test('every agent declares the memory toolset with the shared path, once', () => {
    for (const [name, agents] of [['assistant', 1], ['team', 4]] as const) {
      const text = file(name);
      expect(text.match(/- type: memory\n {8}path: \$\{env\.DOCKER_AGENT_DESKTOP_MEMORY_DB\}\n/g)?.length).toBe(agents);
      // The canvas team (milestone 26) has the canvas tools only: it never talks to the user.
      expect(text.match(/^ {4}toolsets:$/gm)?.length).toBe(agents);
    }
  });
  test('saving and updating run without asking; deleting is not allowed here (it asks)', () => {
    for (const name of ['assistant', 'team']) {
      const text = file(name);
      expect(text).toMatch(/^permissions:\n {2}allow:\n {4}- add_memory\n {4}- update_memory\n/m);
      expect(text).not.toMatch(/delete_memory/);
    }
  });
});
