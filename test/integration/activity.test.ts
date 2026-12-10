// Roadmap 0.5 milestone 13 (compact activity view): the [[activity]] scenario with the real
// docker-agent. Step 1 answers the open questions of docs/ACTIVITY-VIEW.md section 6 from what
// docker-agent actually sends and stores; the later steps check the compact projection on it.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { itemKey, projectActivity, rowItemIds, type ActivityGroup } from '../../src/client/activity.ts';
import { exportMarkdown } from '../../src/client/export.ts';
import { historyToItems } from '../../src/client/history.ts';
import { matchesQuery, sessionText } from '../../src/client/search.ts';
import { usageRows, usageTotal } from '../../src/client/usage.ts';
import type { TimelineItem } from '../../src/client/reducer.ts';
import { TurnController } from '../../src/client/turn.ts';
import { haveRuntime, startHarness, waitFor, type Harness } from './harness.ts';

export const ACTIVITY_AGENT = [
  'agents:',
  '  root:',
  '    model: endpoint/mock-model',
  '    description: Works on files and delegates',
  '    instruction: Work on the files.',
  '    sub_agents: [helper]',
  '    toolsets:',
  '      - type: filesystem',
  '      - type: shell',
  '  helper:',
  '    model: endpoint/mock-model',
  '    description: Reads files',
  '    instruction: Read files.',
  '    toolsets:',
  '      - type: filesystem',
  '',
].join('\n');

/** Runs [[activity]] to the end, approving every call it asks for; returns the approvals asked. */
export async function runActivity(t: TurnController, agentId: string): Promise<string[]> {
  const asked: string[] = [];
  await t.start({ agentId, messages: [{ role: 'user', content: '[[activity]] work on the files' }] });
  for (let i = 0; i < 40; i++) {
    await waitFor(() => t.state.status === 'waiting-approval' || !t.active, 30_000, 'approval or end');
    if (!t.active) break;
    for (const a of [...t.state.approvals.values()]) asked.push(a.toolName);
    await t.approve('approve', { sessionId: [...t.state.approvals.keys()][0]! });
  }
  await t.finished;
  return asked;
}

describe.skipIf(!haveRuntime)('activity scenario', () => {
  let h: Harness;
  let fixtures: string;
  let t: TurnController;
  let asked: string[] = [];
  beforeAll(async () => {
    mkdirSync(resolve('.work'), { recursive: true });
    fixtures = mkdtempSync(join(resolve('.work'), 'it-activity-fixture-'));
    mkdirSync(join(fixtures, 'agents'));
    writeFileSync(join(fixtures, 'agents', 'worker.yaml'), ACTIVITY_AGENT);
    h = await startHarness({ name: 'activity', agentsFrom: join(fixtures, 'agents') });
    for (let n = 1; n <= 8; n++) writeFileSync(join(h.project, `f${n}.txt`), `line ${n}\n`);
    const s = await h.api.createSession({ working_dir: h.project });
    t = new TurnController(h.api, s.id!);
    asked = await runActivity(t, 'worker');
  }, 180_000);
  afterAll(async () => {
    await h?.close();
    if (fixtures) rmSync(fixtures, { recursive: true, force: true });
  }, 30_000);

  it('runs to the end; approvals are asked in the default mode', () => {
    expect(t.state.status).toBe('finished');
    // Read-only tools and the delegation to a sub-agent run without asking; the rest asked.
    expect(asked).toEqual(['edit_file', 'write_file', 'shell', 'shell']);
    expect(asked).not.toContain('read_file');
    const tools = t.state.items.filter((i) => i.kind === 'tool') as Extract<TimelineItem, { kind: 'tool' }>[];
    expect(tools.find((i) => i.name === 'no_such_tool')?.status).toBe('error');
    console.log('[shell]', JSON.stringify(tools.filter((i) => i.name === 'shell').map((i) => [i.isError, i.status, i.response])));
  });

  it('facts: message ids, sub-agent history, created_at, parallel event order', async () => {
    const live = t.state.items;
    const history = historyToItems(t.sessionId, (await h.api.getSession(t.sessionId)).messages);
    // (1) Every live assistant item of the root session has the message_id that history stores.
    const liveAssistant = live.filter((i) => i.kind === 'assistant' && i.sessionId === t.sessionId) as Extract<TimelineItem, { kind: 'assistant' }>[];
    const histAssistant = history.filter((i) => i.kind === 'assistant') as Extract<TimelineItem, { kind: 'assistant' }>[];
    const liveIds = liveAssistant.map((i) => i.messageId);
    const histIds = new Set(histAssistant.map((i) => i.messageId));
    const facts = {
      liveAssistantWithId: liveIds.filter(Boolean).length,
      liveAssistant: liveIds.length,
      liveIdsInHistory: liveIds.filter((id) => id && histIds.has(id)).length,
      historyAgents: [...new Set(history.map((i) => i.agent))],
      historyHasHelperItems: history.some((i) => i.agent === 'helper'),
      historyToolNames: history.filter((i) => i.kind === 'tool').map((i) => (i as { name: string }).name),
    };
    // (3) created_at of the user message vs. the first assistant message.
    const user = history.find((i) => i.kind === 'user')!;
    const lastItem = history.at(-1)!;
    // (4) The raw events of the parallel batch: all tool_call events before any response?
    const types = t.state.log.filter((e) => e.kind === 'known').map((e) => ({ type: e.type, name: ((e.raw as { tool_call?: { function?: { name?: string } } }).tool_call?.function?.name) ?? '' }));
    const calls = types.filter((e) => e.type === 'tool_call' || e.type === 'tool_call_response');
    // The three calls of the batch and their three responses, in six events; docker-agent may send a
    // response before the last call event when a tool finishes fast (seen on CI), so the interleaving
    // is not asserted.
    const BATCH = ['list_directory', 'read_file', 'search_files_content'];
    const j = calls.findIndex((e) => e.type === 'tool_call' && (e.name === 'search_files_content' || e.name === 'list_directory'));
    let batch: typeof calls = [];
    for (let k = Math.max(0, j - 2); k <= j && !batch.length; k++) {
      const w = calls.slice(k, k + 6);
      if (w[0]?.type === 'tool_call' && JSON.stringify(w.filter((e) => e.type === 'tool_call').map((e) => e.name).sort()) === JSON.stringify(BATCH) && w.filter((e) => e.type === 'tool_call_response').length === 3) batch = w;
    }
    // The unknown tool: a response without a tool_call event.
    const unknown = t.state.items.find((i) => i.kind === 'tool' && (i as { name: string }).name === 'no_such_tool') ?? t.state.items.find((i) => i.kind === 'notice' && /no_such_tool/.test((i as { text: string }).text));
    console.log('[unknown tool item]', JSON.stringify(unknown && { kind: unknown.kind, status: (unknown as { status?: string }).status, eventType: (unknown as { eventType?: string }).eventType }));
    const firstLive = live.find((i) => i.kind === 'assistant' && i.sessionId === t.sessionId)!;
    const firstStored = histAssistant[0]!;
    console.log('[activity facts]', JSON.stringify({ ...facts, userAt: user.receivedAt, lastAt: lastItem.receivedAt, firstAssistantLive: firstLive.receivedAt, firstAssistantStored: firstStored.receivedAt, liveUser: live.find((i) => i.kind === 'user')?.receivedAt }));
    expect(facts.liveIdsInHistory).toBe(facts.liveAssistant);
    expect(facts.historyHasHelperItems).toBe(true);
    expect(user.receivedAt % 1000).toBe(0);
    expect(batch.length).toBe(6);
    expect(batch.filter((e) => e.type === 'tool_call').map((e) => e.name).sort()).toEqual(BATCH);
  });

  /** The top-level items as the chat shows them (delegated children go under their delegation). */
  const top = (items: TimelineItem[]) => {
    const children = new Set(items.flatMap((i) => (i.kind === 'delegation' ? [i.childSessionId] : [])));
    return items.filter((i) => !(i.sessionId && children.has(i.sessionId)));
  };
  const rootGroups = (items: TimelineItem[]) =>
    projectActivity(top(items), { active: false }).flatMap((r) => (r.kind === 'activity' && r.group.agent === 'root' ? [r.group] : [])) as ActivityGroup[];

  it('compact rows: few groups, every item once; the same group keys after Reload history', async () => {
    const live = top(t.state.items);
    const rows = projectActivity(live, { active: false });
    const ids = rows.flatMap(rowItemIds);
    for (const i of live) expect(ids).toContain(i.id);
    console.log('[activity rows]', JSON.stringify({ items: live.length, rows: rows.length, labels: rows.map((r) => (r.kind === 'activity' ? r.group.label : r.kind === 'item' ? `item:${r.item.kind}:${(r.item as { eventType?: string }).eventType ?? ''}:${r.item.agent}` : r.kind)) }));
    expect(rows.length).toBeLessThan(live.length / 2);
    const failedShell = rootGroups(t.state.items).find((g) => g.entries.some((a) => a.kind === 'tool' && a.item.name === 'shell'));
    expect(failedShell?.failed).toBeGreaterThanOrEqual(1);
    const history = historyToItems(t.sessionId, (await h.api.getSession(t.sessionId)).messages);
    const liveKeys = rootGroups(t.state.items).map((g) => g.key);
    const histKeys = rootGroups(history).map((g) => g.key);
    expect(histKeys).toEqual(liveKeys);
    // Tool keys of the root session agree too (so open tool cards stay open after a reload).
    const toolKeys = (items: TimelineItem[]) => items.filter((i) => i.kind === 'tool' && i.agent === 'root').map(itemKey);
    expect(toolKeys(history)).toEqual(toolKeys(live).filter((k) => toolKeys(history).includes(k)));
    expect(toolKeys(history).length).toBe(toolKeys(live).length);
  });

  it('export and search read the items, not the view: every call is in the export', async () => {
    const history = historyToItems(t.sessionId, (await h.api.getSession(t.sessionId)).messages);
    const md = exportMarkdown('activity', history);
    for (const name of ['read_file', 'search_files_content', 'list_directory', 'edit_file', 'write_file', 'shell', 'no_such_tool', 'transfer_task']) expect(md).toContain(name);
  });

  it('search, Branch from here and usage read the stored session and the user item, never the rows', async () => {
    const session = await h.api.getSession(t.sessionId);
    // Chat search: the sub-agent's text and the final answer are found, as in detailed mode.
    expect(matchesQuery(sessionText(session), 'one line each')).toBe(true);
    expect(matchesQuery(sessionText(session), 'summary written')).toBe(true);
    // Branch from here acts on the user item; compact rows hand on the same object.
    const history = historyToItems(t.sessionId, session.messages);
    const users = history.filter((i) => i.kind === 'user');
    const rowUsers = projectActivity(history, { active: false }).flatMap((r) => (r.kind === 'item' && r.item.kind === 'user' ? [r.item] : []));
    expect(rowUsers).toEqual(users);
    expect(rowUsers[0]).toBe(users[0]);
    // The usage label comes from the stored messages.
    expect(usageTotal(usageRows(session.messages)).input).toBeGreaterThan(0);
  });
});
