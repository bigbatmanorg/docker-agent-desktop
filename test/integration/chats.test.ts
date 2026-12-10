// Chat features of roadmap 0.3 milestone 4 against docker-agent: branching and the git helper.
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { historyToItems } from '../../src/client/history.ts';
import { TurnController } from '../../src/client/turn.ts';
import { haveRuntime, startHarness, type Harness } from './harness.ts';

function bridge(args: string[], line: string): Promise<{ code: number | null; out: string }> {
  return new Promise((ok, fail) => {
    const p = spawn(resolve(process.env.DOCKER_AGENT_DESKTOP_BRIDGE!), args, { stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    p.stdout!.on('data', (d) => (out += String(d)));
    p.on('error', fail);
    p.on('exit', (code) => ok({ code, out }));
    p.stdin!.end(line + '\n');
  });
}

describe.skipIf(!haveRuntime)('branching a chat', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await startHarness({ name: 'branch' });
  }, 60_000);
  afterAll(async () => {
    await h?.close();
  }, 30_000);

  it('the branch ends before the chosen user message and keeps what came before', async () => {
    const s = await h.api.createSession({ working_dir: h.project });
    for (const text of ['[[hello]] FIRST question', '[[hello]] SECOND question', '[[hello]] THIRD question']) {
      const t = new TurnController(h.api, s.id!);
      await t.start({ agentId: 'mock', messages: [{ role: 'user', content: text }] });
      await t.finished;
      expect(t.state.status).toBe('finished');
    }
    const items = historyToItems(s.id!, (await h.api.getSession(s.id!)).messages);
    const second = items.find((i) => i.kind === 'user' && (i as { text: string }).text.includes('SECOND')) as { userOrdinal?: number | null };
    expect(second.userOrdinal).toBe(1);
    const forked = await h.api.forkSession(s.id!, second.userOrdinal!);
    expect(forked.id).not.toBe(s.id);
    const texts = (await h.api.getSession(forked.id)).messages!.map((m) => m.message.content);
    expect(texts.some((t) => t.includes('FIRST'))).toBe(true);
    expect(texts.some((t) => t.includes('SECOND') || t.includes('THIRD'))).toBe(false);
    expect(texts.at(-1)).toBe('Hello, naïve wörld 🚀!');
    expect((await h.api.listSessions()).map((x) => x.id)).toContain(forked.id);
  }, 60_000);
});

describe.skipIf(!process.env.DOCKER_AGENT_DESKTOP_BRIDGE)('docker-agent-desktop-bridge git', () => {
  it('runs status in a folder and refuses any other request', async () => {
    // A repository of its own: the checkout this runs from need not be one.
    const dir = mkdtempSync(join(tmpdir(), 'docker-agent-desktop-git-'));
    execFileSync('git', ['init', '-q', dir]);
    const ok = await bridge(['git'], JSON.stringify({ dir, query: 'status' }));
    expect(ok.code).toBe(0);
    expect(JSON.parse(ok.out).event).toBe('done');
    for (const [args, line] of [
      [['git', 'log'], JSON.stringify({ dir, query: 'status' })],
      [['git'], JSON.stringify({ dir, query: 'log' })],
      [['git'], JSON.stringify({ dir, query: 'status', args: ['--exec=x'] })],
      [['git'], JSON.stringify({ dir: 'relative', query: 'numstat' })],
    ] as const) {
      const r = await bridge([...args], line);
      expect(r.code, `${args.join(' ')} ${line}`).toBe(1);
      expect(JSON.parse(r.out).event).toBe('error');
    }
  }, 30_000);
});
