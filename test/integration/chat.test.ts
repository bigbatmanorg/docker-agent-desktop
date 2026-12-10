// Chat through src/client against the real docker-agent and the mock model (roadmap milestone 5).
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { historyToItems } from '../../src/client/history.ts';
import { TurnController } from '../../src/client/turn.ts';
import { storedUsage } from '../../src/client/usage.ts';
import { haveRuntime, startHarness, waitFor, type Harness } from './harness.ts';

const AGENT = 'mock';

/** status.streaming; a session that never ran on the server answers 404 (= not streaming). */
async function streaming(h: Harness, id: string): Promise<boolean> {
  try {
    return (await h.api.getStatus(id)).streaming ?? false;
  } catch (e) {
    if ((e as { category?: string }).category === 'not_found') return false;
    throw e;
  }
}

describe.skipIf(!haveRuntime)('chat against docker-agent', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await startHarness({ name: 'chat' });
  }, 60_000);
  afterAll(async () => {
    await h?.close();
  }, 30_000);

  async function newTurn(): Promise<TurnController> {
    const s = await h.api.createSession({ working_dir: h.project });
    return new TurnController(h.api, s.id!);
  }
  const say = (t: TurnController, text: string) => t.start({ agentId: AGENT, messages: [{ role: 'user', content: text }] });
  const assistantText = (t: TurnController) =>
    t.state.items.filter((i) => i.kind === 'assistant' && i.sessionId === t.sessionId).map((i) => (i as { text: string }).text).join('');

  it('[[hello]]: one assistant item with the full text, non-ASCII intact', async () => {
    const t = await newTurn();
    await say(t, '[[hello]] hi');
    await t.finished;
    expect(t.state.status).toBe('finished');
    const assistants = t.state.items.filter((i) => i.kind === 'assistant' && i.sessionId === t.sessionId);
    expect(assistants).toHaveLength(1);
    expect(assistantText(t)).toBe('Hello, naïve wörld 🚀!');
  }, 30_000);

  it('the stored session carries the token totals of the live usage report (A5)', async () => {
    const t = await newTurn();
    await say(t, '[[hello]] usage');
    await t.finished;
    const live = t.state.usageSummary().root;
    expect(live).not.toBeNull();
    const stored = await h.api.getSession(t.sessionId);
    expect(stored.input_tokens).toBe(live!.input_tokens);
    expect(stored.output_tokens).toBe(live!.output_tokens);
    expect(storedUsage(stored)).toMatchObject({ input_tokens: live!.input_tokens, output_tokens: live!.output_tokens });
  }, 30_000);

  it('cancel during [[slow]] ends cancelled and the session is not streaming', async () => {
    const t = await newTurn();
    await say(t, '[[slow]] go');
    await waitFor(() => assistantText(t).length > 0, 10_000, 'first text');
    await t.cancel();
    expect(t.state.status).toBe('cancelled');
    expect(await streaming(h, t.sessionId)).toBe(false);
  }, 30_000);

  it('cancel immediately after start() ends cancelled without hanging', async () => {
    const t = await newTurn();
    const started = say(t, '[[slow]] go');
    await t.cancel();
    await started;
    await t.finished;
    expect(t.state.status).toBe('cancelled');
    expect(await streaming(h, t.sessionId)).toBe(false);
  }, 5_000);

  it('a second send while streaming is refused cleanly', async () => {
    const t = await newTurn();
    await say(t, '[[slow]] go');
    await waitFor(() => assistantText(t).length > 0, 10_000, 'first text');
    await expect(say(t, 'again')).rejects.toMatchObject({ category: 'conflict' });
    const second = new TurnController(h.api, t.sessionId);
    await expect(say(second, 'again')).rejects.toMatchObject({ category: 'conflict' });
    expect(t.active).toBe(true);
    await t.cancel();
    expect(t.state.status).toBe('cancelled');
  }, 30_000);

  it('history: getSession + historyToItems gives the same user and assistant text', async () => {
    const t = await newTurn();
    await say(t, '[[hello]] history check');
    await t.finished;
    const s = await h.api.getSession(t.sessionId);
    const items = historyToItems(t.sessionId, s.messages);
    const user = items.find((i) => i.kind === 'user') as { text: string } | undefined;
    const assistant = items.filter((i) => i.kind === 'assistant').map((i) => (i as { text: string }).text).join('');
    expect(user?.text).toBe('[[hello]] history check');
    expect(assistant).toBe('Hello, naïve wörld 🚀!');
  }, 30_000);

  it('[[write]] + approve: waits for approval, then writes the file', async () => {
    const file = join(h.project, 'approved.txt');
    const t = await newTurn();
    await say(t, '[[write]] go');
    await waitFor(() => t.state.status === 'waiting-approval', 15_000, 'waiting-approval');
    await new Promise((r) => setTimeout(r, 300));
    expect(existsSync(file)).toBe(false);
    await t.approve('approve');
    await t.finished;
    expect(t.state.status).toBe('finished');
    expect(readFileSync(file, 'utf8')).toBe('written after approval');
  }, 30_000);

  it('[[write]] + reject: no file, the turn ends', async () => {
    const h2file = join(h.project, 'approved.txt');
    if (existsSync(h2file)) (await import('node:fs')).rmSync(h2file);
    const t = await newTurn();
    await say(t, '[[write]] go');
    await waitFor(() => t.state.status === 'waiting-approval', 15_000, 'waiting-approval');
    await t.approve('reject', { reason: 'not now' });
    await t.finished;
    expect(t.state.status).toBe('finished');
    expect(existsSync(h2file)).toBe(false);
  }, 30_000);

  it('[[shell]] + approve: the marker file exists', async () => {
    const t = await newTurn();
    await say(t, '[[shell]] go');
    await waitFor(() => t.state.status === 'waiting-approval', 15_000, 'waiting-approval');
    expect(existsSync(join(h.project, 'shell-marker.txt'))).toBe(false);
    await t.approve('approve');
    await t.finished;
    expect(t.state.status).toBe('finished');
    // Windows PowerShell 5.1 writes `>` output as UTF-16LE with a BOM.
    const raw = readFileSync(join(h.project, 'shell-marker.txt'));
    const text = raw[0] === 0xff && raw[1] === 0xfe ? raw.subarray(2).toString('utf16le') : raw.toString('utf8');
    expect(text).toMatch(/shell-ran/);
  }, 30_000);

  it('[[ask]] + answer: the turn completes', async () => {
    const t = await newTurn();
    await say(t, '[[ask]] go');
    await waitFor(() => t.state.elicitations.size > 0, 15_000, 'elicitation');
    expect(t.state.status).toBe('waiting-input');
    const [key] = [...t.state.elicitations.keys()];
    await t.answerElicitation(key!, 'accept', { colour: 'green' });
    await t.finished;
    expect(t.state.status).toBe('finished');
    expect(assistantText(t)).toContain('Thanks for answering.');
  }, 30_000);
});
