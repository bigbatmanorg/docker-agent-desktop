// Roadmap 0.5 milestone 6: agent slash commands against the real docker-agent. Fact check: only the
// root agent's command names in GET /api/agents, unexpanded definitions in GET /api/agents/:id, an
// agent command switches the agent (for later turns, until the runtime restarts) and is resolved by
// the server, any other
// command reaches the model as typed (so Docker Agent resolves it and sends the result).
import { mkdtempSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { agentCommands, resolveSlashCommand } from '../../src/client/commands.ts';
import { TurnController } from '../../src/client/turn.ts';
import { haveRuntime, startHarness, type Harness } from './harness.ts';
import { startMockModelServer, type MockModelServer } from './mock-model-server.ts';

type Req = { messages?: { role: string; content?: unknown }[] };

describe.skipIf(!haveRuntime)('agent slash commands', () => {
  let h: Harness;
  const db = () => join(mkdtempSync(join(resolve('.work'), 'it-cmd-db-')), 'sessions.db');
  let sessionDb: string;
  let model: MockModelServer;
  beforeAll(async () => {
    sessionDb = db();
    model = await startMockModelServer();
    h = await startHarness({ name: 'commands', sessionDb, model, agentsFrom: 'test/integration/fixtures/command-agents' });
  }, 30_000);
  afterAll(async () => {
    await h?.close();
    await model?.close();
  }, 30_000);

  /** Runs one turn and returns the chat requests (not title requests) the model received. */
  async function turn(sessionId: string, text: string): Promise<{ system: string; user: string }[]> {
    const before = h.model.requests.length;
    const t = new TurnController(h.api, sessionId);
    await t.start({ agentId: 'cmd', messages: [{ role: 'user', content: text }] });
    await t.finished;
    return h.model.requests.slice(before).map((r) => {
      const m = (r.body as Req).messages ?? [];
      return { system: String(m.find((x) => x.role === 'system')?.content ?? ''), user: String(m.filter((x) => x.role === 'user').pop()?.content ?? '') };
    }).filter((r) => !r.system.includes('generates concise, descriptive titles'));
  }

  it('lists and resolves as Docker Agent expects', async () => {
    const listed = (await h.api.listAgents()).find((a) => a.name === 'cmd') as { commands?: string[] } | undefined;
    expect(listed?.commands).toEqual(['all', 'ask-helper', 'docs', 'fix', 'greet', 'js', 'review', 'tool']);
    const config = await h.api.getAgentConfig('cmd');
    const root = agentCommands(config, null);
    expect(root.find((c) => c.name === 'fix')?.instruction).toBe('Fix issue ${args[0]} in ${args[1]}.');
    expect(agentCommands(config, 'helper').map((c) => c.name)).toEqual(['only-helper']);

    // A command without agent: reaches the model as typed unless Docker Agent resolves it.
    const s1 = await h.api.createSession({ working_dir: h.project });
    expect((await turn(s1.id!, '/fix 12 main.go'))[0]!.user).toBe('/fix 12 main.go');
    const r = resolveSlashCommand('/fix 12 main.go', root, s1.id!);
    expect(r).toMatchObject({ kind: 'prompt', text: 'Fix issue 12 in main.go.' });
    expect((await turn(s1.id!, r.kind === 'prompt' ? r.text : ''))[0]!.user).toBe('Fix issue 12 in main.go.');

    // An agent command: the server switches to helper and sends the resolved instruction.
    const s2 = await h.api.createSession({ working_dir: h.project });
    const sw = await turn(s2.id!, '/review the diff');
    expect(sw[0]).toEqual({ system: expect.stringContaining('You are the command helper.'), user: '[[hello]] Review this: the diff' });
    // The switch lasts: the next turn runs on helper, and helper's own command arrives as typed.
    expect((await turn(s2.id!, '[[hello]] next'))[0]!.system).toContain('You are the command helper.');
    expect((await turn(s2.id!, '/only-helper x'))[0]!.user).toBe('/only-helper x');
    // The stored replies name the agent.
    const hist = await h.api.getSession(s2.id!);
    expect(hist.messages?.filter((m) => m.message.role === 'assistant').map((m) => m.agent_name)).toContain('helper');

    // Agent-only command: the arguments go to the target agent.
    const s3 = await h.api.createSession({ working_dir: h.project });
    expect((await turn(s3.id!, '/ask-helper [[hello]] please'))[0]).toEqual({ system: expect.stringContaining('You are the command helper.'), user: '[[hello]] please' });

    // The switch is kept in the runtime's memory only: after a restart the chat runs on root again.
    await h.close();
    h = await startHarness({ name: 'commands2', sessionDb, model, agentsFrom: 'test/integration/fixtures/command-agents' });
    expect((await turn(s2.id!, '[[hello]] after restart'))[0]!.system).not.toContain('You are the command helper.');
  }, 120_000);
});
