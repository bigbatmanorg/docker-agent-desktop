// Ported from apps/desktop/src/stores/conversations.ts (old project, MIT), reduced to v0.2:
// list, select, create (with an agent), history, send, cancel, approve, answer, rename, remove.
// Native session storage is authoritative; this store caches what the runtime returned and the
// live RunState of turns started from this window. Re-renders are batched per animation frame.
// Since 0.4 milestone 4 everything is kept per folder: each folder has its sessions, chats.json and
// changed files; each open chat records its folder, so its turn uses that folder's runtime.
import { create } from 'zustand';
import { useBuilder } from './builder.ts';
import { AgentClientError } from '../client/errors/index.ts';
import { historyToItems } from '../client/history.ts';
import type { RunState, TimelineItem } from '../client/reducer.ts';
import { TurnController } from '../client/turn.ts';
import { isActiveRun, isManagedApi, type ManagedRun } from '../client/managed.ts';
import { useRuns } from './runs.ts';
import type { DockerAgentApi, ResumeConfirmation } from '../client/api.ts';
import { log } from '../log.ts';
import { cleanTags, loadChats, titleUpdates, updateChat, updateChats, type ChatInfo, type Chats } from '../runtime/chats.ts';
import { engineEnv, engineSetup } from '../runtime/engine-config.ts';
import { stagedAgentsDir } from '../runtime/staging.ts';
import { join } from '../platform/paths.ts';
import { hostPid } from '../platform/env.ts';
import type { APIMessage, MessagePart, SafetyPolicy, SessionResponse, SessionsResponse } from '../sdk/index.ts';
import type { PreparedAttachment } from '../client/attachments.ts';
import { useRuntime } from './runtime.ts';
import { useAgents } from './agents.ts';
import { useSettings } from './settings.ts';
import { agentModel, newChatModel } from '../runtime/models.ts';
import { engineRun, generateTitle, gitChanges } from '../runtime/agent-ops.ts';
import { changedFiles, type ChangedFile } from '../runtime/git-changes.ts';

export interface ConversationEntry {
  sessionId: string;
  /** The folder the chat belongs to; its turns use that folder's runtime. */
  folder: string;
  history: TimelineItem[];
  historyLoaded: boolean;
  historyError: string | null;
  session: SessionResponse | null;
  /** Live turn (if any) started from this window. */
  turn: TurnController | null;
  /** Completed turns of this window, shown until the history is reloaded. */
  pastStates: RunState[];
  version: number;
  lastError: string | null;
  /** Steering and follow-up messages sent during the running turn, shown until the turn picks them up. */
  pending: PendingMessage[];
  /** When the chat was last shown (chats not shown for a while are evicted, review U16). */
  lastViewed?: number;
  /**
   * The model to send once to undo an earlier override after the user chose "Default" (a model
   * override stays on the session in docker-agent; an empty model does not reset it).
   */
  resetModel: string | null;
}

export type ComposeMode = 'run' | 'steer' | 'queue';

/**
 * idle: docker-agent answered `queued_idle` (the turn had already ended); the message goes with
 * the next message the user sends (review U6).
 */
export interface PendingMessage { id: string; kind: 'steer' | 'queue'; text: string; parts: MessagePart[] | null; idle?: boolean }

/** Unsent text and attachments of a chat (review U7). */
export interface Draft { text: string; files: PreparedAttachment[] }

/** What the window knows about one folder's chats. */
export interface FolderChats {
  /** Sessions from the folder's runtime (empty until it ran). */
  sessions: SessionsResponse[];
  sessionsError: string | null;
  /** chats.json: agent, model, title and last change per chat; readable without a runtime. */
  chats: Chats;
  /** Git changes in the folder after the last turn; null outside a repository. */
  changes: ChangedFile[] | null;
}

export interface Selection { folder: string; sessionId: string }

interface ConversationsStore {
  folders: Record<string, FolderChats>;
  createError: string | null;
  selected: Selection | null;
  open: Record<string, ConversationEntry>;
  /** Unsent composer content per chat; a branched chat starts with its message. */
  drafts: Record<string, Draft>;
  refreshChanges(folder: string): Promise<void>;
  /** New chat with the stored history before this user message; its text goes to the composer. */
  branch(id: string, item: { id?: string; text: string; userOrdinal?: number | null; messageId?: string | null }, run?: string): Promise<void>;
  /** "Edit and run again": a branch before the message that sends the edited text at once (0.5 milestone 7). */
  editAndRun(id: string, item: { id?: string; text: string; userOrdinal?: number | null; messageId?: string | null }, text: string): Promise<void>;
  /** A new title from `docker-agent debug title` (through `docker-agent-desktop-bridge title`), stored with PATCH /title. */
  regenerateTitle(id: string): Promise<void>;
  /** As docker-agent's /clear: a new empty chat with the same folder, agent, model and permission mode. */
  clear(id: string): Promise<string | null>;
  /** Stores a user message without running it (POST /messages); the next run sees it. */
  appendMessage(id: string, text: string): Promise<boolean>;
  /** Deletes several chats of one folder at once; chats with a running turn are skipped and returned. */
  removeMany(folder: string, ids: string[]): Promise<{ deleted: number; skipped: string[]; failed: string[] }>;
  /** Favourite and tags: Docker Agent's own data in chats.json. */
  setFavourite(id: string, on: boolean): Promise<void>;
  setTags(id: string, tags: string[]): Promise<void>;
  /** Busy actions of the chat header (title), per chat. */
  titleBusy: Record<string, boolean>;
  setDraft(id: string, draft: Draft | null): void;
  /** Reads chats.json, and the sessions when the folder's runtime runs. */
  refreshSessions(folder: string): Promise<void>;
  select(sel: Selection | null): void;
  /**
   * A new chat with its agent and its model: the one picked (null = the default model), or when
   * none was picked (undefined) the agent's own model (0.5 milestone 3).
   */
  createSession(folder: string, agent: string, model?: string | null): Promise<string | null>;
  setAgent(id: string, agent: string): Promise<void>;
  loadHistory(id: string): Promise<void>;
  /** run starts a turn; steer and queue go to the running turn (POST /steer, POST /followup). */
  send(id: string, text: string, opts?: { mode?: ComposeMode; parts?: MessagePart[] }): Promise<void>;
  /** Model for the next runs of the chat; null = Default (resetTo: the ref that undoes an override). */
  setModel(id: string, model: string | null, resetTo?: string | null): Promise<void>;
  /** PATCH /safety-policy and re-read the session. */
  setPolicy(id: string, policy: SafetyPolicy): Promise<void>;
  cancel(id: string): Promise<void>;
  approve(id: string, confirmation: ResumeConfirmation, opts?: { reason?: string; toolName?: string; sessionId?: string }): Promise<void>;
  answerElicitation(id: string, key: string, action: 'accept' | 'decline' | 'cancel', content: Record<string, unknown> | null): Promise<void>;
  answerLimit(id: string, decision: 'continue' | 'stop'): Promise<void>;
  /** Asks the runtime again about a turn whose state is unknown. */
  recheck(id: string): Promise<void>;
  rename(id: string, title: string): Promise<void>;
  remove(id: string): Promise<void>;
  /** Forgets the open chats and sessions of one folder (its runtime restarted or stopped). */
  reset(folder: string): void;
  /** Forgets a folder removed from the sidebar. */
  removeFolder(folder: string): void;
}

const emptyEntry = (sessionId: string, folder: string): ConversationEntry => ({ sessionId, folder, history: [], historyLoaded: false, historyError: null, session: null, turn: null, pastStates: [], version: 0, lastError: null, pending: [], resetModel: null });
export const emptyFolder = (): FolderChats => ({ sessions: [], sessionsError: null, chats: {}, changes: null });

/** Live states of earlier turns kept per chat before the history is reloaded instead (U16). */
export const MAX_PAST_STATES = 10;
/** Chats not shown for this long are evicted from memory (their history reloads when opened). */
export const EVICT_AFTER_MS = 30 * 60_000;

/** Drops chats not shown for a while, except the ones listed and those with a running turn. */
export function evict(open: Record<string, ConversationEntry>, keep: (string | null | undefined)[], now: number): Record<string, ConversationEntry> {
  let changed = false;
  const out: Record<string, ConversationEntry> = {};
  for (const [id, e] of Object.entries(open)) {
    if (keep.includes(id) || e.turn?.active || now - (e.lastViewed ?? now) < EVICT_AFTER_MS) out[id] = e;
    else {
      e.turn?.dispose();
      changed = true;
    }
  }
  return changed ? out : open;
}

const newId = () => (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`);

export function errText(e: unknown): string {
  return e instanceof AgentClientError ? `${e.message}${e.status ? ` (HTTP ${e.status})` : ''}` : e instanceof Error ? e.message : String(e);
}

/** The folder a chat belongs to: its open entry, else the folder that lists it. */
export function folderOf(id: string): string | null {
  const s = useConversations.getState();
  const open = s.open[id]?.folder;
  if (open) return open;
  for (const [f, c] of Object.entries(s.folders)) if (c.chats[id] || c.sessions.some((x) => x.id === id)) return f;
  return null;
}

/** chats.json entry of a chat. */
export function chatInfo(id: string): ChatInfo | undefined {
  const f = folderOf(id);
  return f ? useConversations.getState().folders[f]?.chats[id] : undefined;
}

/** The agent recorded for a chat, if it still exists in its folder's runtime. */
export function chatAgent(id: string): string | null {
  const f = folderOf(id);
  const name = f ? useConversations.getState().folders[f]?.chats[id]?.agent : undefined;
  return name && f && (useRuntime.getState().projects[f]?.agents ?? []).some((a) => a.name === name) ? name : null;
}

/** Whether a turn runs in a chat of this folder, or (no folder) of any folder of this window. */
export function anyTurnRunning(folder?: string): boolean {
  return Object.values(useConversations.getState().open).some((e) => e.turn?.active && (!folder || e.folder === folder));
}

export const useConversations = create<ConversationsStore>((set, get) => {
  const pending = new Set<string>();
  let raf = 0;
  const bump = (id: string) => {
    pending.add(id);
    if (raf) return;
    raf = requestAnimationFrame(() => {
      raf = 0;
      const open = { ...get().open };
      for (const sid of pending) if (open[sid]) open[sid] = { ...open[sid]!, version: open[sid]!.version + 1 };
      pending.clear();
      set({ open });
    });
  };
  const folderFor = (id: string): string => {
    const f = folderOf(id);
    if (!f) throw new Error('This chat belongs to no open folder.');
    return f;
  };
  const patch = (id: string, p: Partial<ConversationEntry>) => {
    const cur = get().open[id] ?? emptyEntry(id, p.folder ?? folderOf(id) ?? '');
    set({ open: { ...get().open, [id]: { ...cur, ...p } } });
  };
  const patchFolder = (folder: string, p: Partial<FolderChats>) => set({ folders: { ...get().folders, [folder]: { ...(get().folders[folder] ?? emptyFolder()), ...p } } });
  const apiOf = (folder: string): DockerAgentApi => {
    const a = useRuntime.getState().projects[folder]?.api;
    if (!a) throw new AgentClientError({ category: 'unavailable', domain: 'runtime', message: 'The runtime of this folder is not running.', operation: 'ui' });
    return a;
  };
  const api = (id: string) => apiOf(folderFor(id));
  const projectDir = (folder: string) => {
    const p = useRuntime.getState().projects[folder]?.projectDir;
    if (!p) throw new Error('This folder is not open in this window.');
    return p;
  };
  const writeChat = async (folder: string, id: string, p: Partial<ChatInfo> | null) => patchFolder(folder, { chats: await updateChat(projectDir(folder), id, p) });

  /** A turn controller whose changes reach the chat. `mine`: the chat entry still holds this turn. */
  const newTurn = (id: string, folder: string): { turn: TurnController; mine: () => boolean } => {
    let lastTitle: string | null = null;
    const askedFor = new Set<string>();
    // This turn may outlive its chat entry (reset() after a restart, remove()): its callbacks
    // touch the store only while the entry still holds this turn (review U10).
    const mine = () => get().open[id]?.turn === turn;
    const turn: TurnController = new TurnController(api(id), id, () => {
      if (!mine()) return;
      bump(id);
      // A steering or follow-up message is picked up when its user_message arrives in the stream.
      const cur = get().open[id];
      if (cur?.pending.length) {
        const seen = new Set(turn.state.items.filter((i) => i.kind === 'user').slice(1).map((i) => (i as { text: string }).text));
        const left = cur.pending.filter((p) => !seen.has(p.text));
        if (left.length !== cur.pending.length) patch(id, { pending: left });
      }
      const t = turn.state.title;
      if (t && t !== lastTitle) {
        lastTitle = t;
        void get().refreshSessions(folder);
      }
      for (const a of turn.state.approvals.values()) {
        if (!askedFor.has(a.toolCallId)) {
          askedFor.add(a.toolCallId);
          void log(`chat: approval requested tool=${a.toolName}`);
        }
      }
      if (isManagedApi(apiOf(folder))) useRuns.getState().noteTurn(folder);
    });
    return { turn, mine };
  };

  /** What happens when a turn has ended (started here or attached to). Call right after start()/attach(). */
  const afterTurn = (id: string, folder: string, turn: TurnController, mine: () => boolean) => {
    void turn.finished.then(async () => {
      await log(`chat: turn ended status=${turn.state.status}`);
      if (useRuntime.getState().projects[folder]?.api && isManagedApi(useRuntime.getState().projects[folder]!.api)) void useRuns.getState().refresh(folder);
      if (!mine()) return;
      // Messages this turn did not pick up are gone, except a follow-up queued while idle (U6).
      patch(id, { pending: (get().open[id]?.pending ?? []).filter((p) => p.idle) });
      void get().refreshChanges(folder);
      // A turn may have staged changes: the builder's (0.8 milestone 16) or a rule from any built-in
      // agent (milestone 24). The Apply card shows them.
      void useBuilder.getState().refresh(folder);
      bump(id);
      await writeChat(folder, id, { updated: new Date().toISOString(), ...(turn.state.title ? { title: turn.state.title } : {}) }).catch(() => {});
      await get().refreshSessions(folder);
      // After many turns the timeline comes from the runtime again instead of keeping every
      // turn's live state (U16).
      if ((get().open[id]?.pastStates.length ?? 0) >= MAX_PAST_STATES && !get().open[id]?.turn?.active) await get().loadHistory(id);
    });
  };

  const attaching = new Set<string>();
  /**
   * Managed service: when the chat has an open run (started by an earlier window, or still going
   * after this window was closed), the stored history up to the run is shown and the run's journal
   * is replayed once and then followed live. Nothing is submitted again.
   */
  const attachOpenRun = async (id: string, session: SessionResponse): Promise<boolean> => {
    const folder = folderOf(id);
    const a = folder ? useRuntime.getState().projects[folder]?.api : null;
    if (!folder || !isManagedApi(a) || get().open[id]?.turn?.active) return false;
    // A second history load of the chat (selected while the first load still waits for the
    // service) must not follow the same run twice; the first load shows it.
    if (attaching.has(id)) return true;
    attaching.add(id);
    let run: ManagedRun | undefined;
    try {
      run = (await a.listRuns(id)).find(isActiveRun);
    } finally {
      if (!run) attaching.delete(id);
    }
    if (!run) return false;
    const open = run;
    const { turn, mine } = newTurn(id, folder);
    const stored = (session.messages ?? []).slice(0, run.baseMessages);
    patch(id, { session, history: historyToItems(id, stored), historyLoaded: true, historyError: null, pastStates: [], turn, pending: [] });
    await log(`chat: attached to run ${run.id} state=${run.state} session=${id}`);
    const attached = turn.attach(() => a.follow(open)).finally(() => attaching.delete(id));
    afterTurn(id, folder, turn, mine);
    await attached;
    return true;
  };

  return {
    folders: {},
    createError: null,
    selected: null,
    open: {},
    drafts: {},
    titleBusy: {},
    async refreshChanges(folder) {
      const bridge = useAgents.getState().app?.bridge;
      if (!bridge) return;
      try {
        const r = await gitChanges(bridge, folder);
        patchFolder(folder, { changes: r ? changedFiles(r.status, r.numstat) : null });
      } catch (e) {
        await log(`git: ${errText(e)}`);
      }
    },
    async branch(id, item, run) {
      try {
        const folder = folderFor(id);
        let ordinal = item.userOrdinal;
        if (ordinal === undefined || ordinal === null) {
          // A message of a turn from this window: find the same message in the stored history, by
          // message id, else by its position among the user messages (review U8), never by text alone.
          const stored = historyToItems(id, (await api(id).getSession(id)).messages).filter((i): i is Extract<TimelineItem, { kind: 'user' }> => i.kind === 'user');
          let match = item.messageId ? stored.find((u) => u.messageId === item.messageId) : undefined;
          const entry = get().open[id];
          if (!match && entry && item.id) {
            const shown = visibleItems(entry).filter((i) => i.kind === 'user' && i.sessionId === id);
            const k = shown.findIndex((u) => u.id === item.id);
            const at = k >= 0 ? stored[k] : undefined;
            if (at && at.text === item.text) match = at;
          }
          ordinal = match?.userOrdinal ?? null;
        }
        if (ordinal === null || ordinal === undefined) throw new Error('This message is not in the stored history yet.');
        const forked = await api(id).forkSession(id, ordinal);
        const from = get().folders[folder]?.chats[id];
        await writeChat(folder, forked.id, { agent: from?.agent ?? '', model: from?.model ?? null, updated: new Date().toISOString() });
        if (run === undefined) set({ drafts: { ...get().drafts, [forked.id]: { text: item.text, files: [] } } });
        await log(`chat: branched session=${id} at=${ordinal} new=${forked.id}${run === undefined ? '' : ' (edited, run)'}`);
        await get().refreshSessions(folder);
        get().select({ folder, sessionId: forked.id });
        if (run !== undefined) {
          await get().loadHistory(forked.id);
          await get().send(forked.id, run);
        }
      } catch (e) {
        patch(id, { lastError: `Could not branch: ${errText(e)}` });
      }
    },
    async editAndRun(id, item, text) {
      const t = text.trim();
      if (!t) return;
      await get().branch(id, item, t);
    },
    async regenerateTitle(id) {
      const folder = folderOf(id);
      const app = useAgents.getState().app;
      const dir = folder ? useRuntime.getState().projects[folder]?.projectDir : undefined;
      if (!folder || !app || !dir || get().titleBusy[id]) return;
      if (get().open[id]?.turn?.active) return;
      set({ titleBusy: { ...get().titleBusy, [id]: true } });
      try {
        const agent = chatAgent(id);
        if (!agent) throw new Error('This chat has no agent of this folder.');
        const entry = get().open[id];
        const users = (entry ? visibleItems(entry) : []).filter((i): i is Extract<TimelineItem, { kind: 'user' }> => i.kind === 'user' && i.sessionId === id);
        const text = users.slice(-3).map((u) => u.text).join('\n').trim();
        if (!text) throw new Error('The chat has no message yet.');
        const settings = useSettings.getState().settings;
        const title = await generateTitle(app.bridge, {
          ...(await engineRun(app.home, app.runtime, engineEnv(app.home, engineSetup(settings)), folder)),
          file: join(stagedAgentsDir(dir, hostPid()), `${agent}.yaml`),
          model: get().folders[folder]?.chats[id]?.model ?? '',
          text,
        });
        await log(`chat: title regenerated session=${id}`);
        await get().rename(id, title);
      } catch (e) {
        patch(id, { lastError: `Could not make a title: ${errText(e)}` });
      } finally {
        const busy = { ...get().titleBusy };
        delete busy[id];
        set({ titleBusy: busy });
      }
    },
    async clear(id) {
      const folder = folderOf(id);
      const info = chatInfo(id);
      if (!folder || !info?.agent) return null;
      const policy = get().open[id]?.session?.safety_policy;
      // The model is copied as it is (null = Default), never re-derived from the agent.
      const created = await get().createSession(folder, info.agent, info.model);
      if (!created) return null;
      if (policy) await get().setPolicy(created, policy as SafetyPolicy);
      await log(`chat: cleared session=${id} new=${created}`);
      return created;
    },
    async appendMessage(id, text) {
      const t = text.trim();
      if (!t) return false;
      patch(id, { lastError: null });
      try {
        if (get().open[id]?.turn?.active) throw new Error('A turn is running in this chat.');
        await api(id).addMessage(id, { agent_name: '', message: { role: 'user', content: t } } as never);
        await log(`chat: message added without running session=${id}`);
        await get().loadHistory(id);
        return true;
      } catch (e) {
        patch(id, { lastError: `Could not add the message: ${errText(e)}` });
        return false;
      }
    },
    async removeMany(folder, ids) {
      const running = ids.filter((i) => get().open[i]?.turn?.active);
      const go = ids.filter((i) => !running.includes(i));
      if (!go.length) return { deleted: 0, skipped: running, failed: [] };
      try {
        const r = await apiOf(folder).batchDelete(go);
        const failed = r.failed_ids ?? [];
        const gone = go.filter((i) => !failed.includes(i));
        await updateChats(projectDir(folder), (c) => {
          const next = { ...c };
          for (const i of gone) delete next[i];
          return next;
        });
        const open = { ...get().open };
        for (const i of gone) {
          open[i]?.turn?.dispose();
          delete open[i];
        }
        set({ open, selected: gone.includes(get().selected?.sessionId ?? '') ? null : get().selected });
        await log(`chat: deleted ${gone.length} chats${running.length ? `, skipped ${running.length} with a running turn` : ''}${failed.length ? `, ${failed.length} failed` : ''}`);
        await get().refreshSessions(folder);
        return { deleted: gone.length, skipped: running, failed };
      } catch (e) {
        patchFolder(folder, { sessionsError: errText(e) });
        return { deleted: 0, skipped: running, failed: go };
      }
    },
    async setFavourite(id, on) {
      const folder = folderOf(id);
      if (folder) await writeChat(folder, id, { favourite: on }).catch((e) => patchFolder(folder, { sessionsError: errText(e) }));
    },
    async setTags(id, tags) {
      const folder = folderOf(id);
      if (folder) await writeChat(folder, id, { tags: cleanTags(tags) }).catch((e) => patchFolder(folder, { sessionsError: errText(e) }));
    },
    setDraft(id, draft) {
      const drafts = { ...get().drafts };
      if (draft && (draft.text || draft.files.length)) drafts[id] = draft;
      else if (drafts[id]) delete drafts[id];
      else return;
      set({ drafts });
    },
    async refreshSessions(folder) {
      const dir = useRuntime.getState().projects[folder]?.projectDir;
      if (!dir) return;
      try {
        let chats = await loadChats(dir);
        const a = useRuntime.getState().projects[folder]?.api;
        if (!a) {
          // The runtime-stopped banner explains why the sessions are missing.
          patchFolder(folder, { chats });
          return;
        }
        const sessions = await a.listSessions();
        sessions.sort((x, y) => Date.parse(y.created_at) - Date.parse(x.created_at));
        // Titles go into chats.json so the folder can list its chats while its runtime is stopped.
        const updates = titleUpdates(chats, sessions);
        if (updates) {
          chats = await updateChats(dir, (c) => {
            const next = { ...c };
            for (const [id, p] of Object.entries(updates)) if (next[id]) next[id] = { ...next[id]!, ...p };
            return next;
          }).catch(async (e) => {
            await log(`chats: could not record titles ${errText(e)}`);
            return chats;
          });
        }
        patchFolder(folder, { sessions, chats, sessionsError: null });
      } catch (e) {
        patchFolder(folder, { sessionsError: errText(e) });
      }
    },
    select(sel) {
      const prev = get().selected;
      const id = sel?.sessionId ?? null;
      set({ selected: sel, open: evict(get().open, [id, prev?.sessionId], Date.now()) });
      if (prev && get().open[prev.sessionId]) patch(prev.sessionId, { lastViewed: Date.now() });
      if (sel && !get().open[sel.sessionId]) {
        patch(sel.sessionId, { folder: sel.folder, lastViewed: Date.now() });
        // A folder whose runtime is not running yet loads the history once it has started.
        if (useRuntime.getState().projects[sel.folder]?.api) void get().loadHistory(sel.sessionId);
      } else if (sel) patch(sel.sessionId, { lastViewed: Date.now() });
    },
    async createSession(folder, agent, picked) {
      set({ createError: null });
      try {
        const model = newChatModel(picked, agent, useSettings.getState().settings);
        const s = await apiOf(folder).createSession({ working_dir: folder });
        await writeChat(folder, s.id!, { agent, model, title: null, updated: new Date().toISOString() });
        await log(`chat: created session=${s.id} agent=${agent}${model ? ` model=${model}` : ''}`);
        await get().refreshSessions(folder);
        get().select({ folder, sessionId: s.id! });
        return s.id!;
      } catch (e) {
        set({ createError: errText(e) });
        return null;
      }
    },
    async setAgent(id, agent) {
      // A chat that gets its agent now and has no model of its own starts on the agent's model.
      const folder = folderFor(id);
      const own = get().folders[folder]?.chats[id]?.model ?? null;
      const m = own ?? agentModel(agent, useSettings.getState().settings);
      await writeChat(folder, id, { agent, ...(m && !own ? { model: m } : {}) });
    },
    async setModel(id, model, resetTo) {
      try {
        await writeChat(folderFor(id), id, { model });
        patch(id, { resetModel: model === null ? resetTo ?? null : null });
        await log(`chat: model ${model ?? 'default'} session=${id}`);
      } catch (e) {
        patch(id, { lastError: errText(e) });
      }
    },
    async setPolicy(id, policy) {
      try {
        await api(id).updateSafetyPolicy(id, policy);
        patch(id, { session: await api(id).getSession(id) });
        await log(`chat: safety policy ${policy || 'default'} session=${id}`);
      } catch (e) {
        patch(id, { lastError: errText(e) });
      }
    },
    async loadHistory(id) {
      try {
        const session = await api(id).getSession(id);
        if (await attachOpenRun(id, session)) return;
        const turn = get().open[id]?.turn;
        patch(id, { session, history: historyToItems(id, session.messages), historyLoaded: true, historyError: null, pastStates: [], turn: turn?.active ? turn : null });
      } catch (e) {
        patch(id, { historyLoaded: true, historyError: errText(e) });
      }
    },
    async send(id, text, opts = {}) {
      const folder = folderOf(id) ?? '';
      const entry = get().open[id] ?? emptyEntry(id, folder);
      const mode = opts.mode ?? 'run';
      const parts = opts.parts?.length ? [...(text ? [{ type: 'text' as const, text }] : []), ...opts.parts] : null;
      const message: APIMessage = { role: 'user', content: text, ...(parts ? { multi_content: parts } : {}) };
      patch(id, { lastError: null });
      try {
        if (mode !== 'run') {
          if (!entry.turn?.active) throw new AgentClientError({ category: 'conflict', domain: 'application', message: 'No turn is running in this chat.', operation: 'send' });
          let idle = false;
          if (mode === 'steer') await api(id).steer(id, [message]);
          else idle = (await api(id).followUp(id, [message], newId()))?.status === 'queued_idle';
          const cur = get().open[id] ?? entry;
          patch(id, { pending: [...cur.pending, { id: newId(), kind: mode, text, parts: opts.parts?.length ? opts.parts : null, ...(idle ? { idle: true } : {}) }] });
          await log(`chat: ${mode === 'steer' ? 'steering message sent' : 'follow-up queued'} session=${id}`);
          return;
        }
        const agent = chatAgent(id);
        // Never fall back to a default agent silently: the UI shows the agent picker instead.
        if (!agent) throw new AgentClientError({ category: 'validation', domain: 'application', message: 'Choose the agent for this chat first.', operation: 'send' });
        if (entry.turn?.active) throw new AgentClientError({ category: 'conflict', domain: 'application', message: 'A turn is already running in this chat.', operation: 'send' });
        const prev = entry.turn;
        const { turn, mine } = newTurn(id, folder);
        const model = get().folders[folder]?.chats[id]?.model ?? entry.resetModel ?? undefined;
        prev?.dispose();
        // The raw event log is kept for the latest turn only (activity panel, 0.5 milestone 8):
        // it can hold large tool output (U16).
        prev?.state.releaseLog();
        // A follow-up queued while idle rides with this message: it is no longer waiting (U6).
        const carried = entry.pending.filter((p) => p.idle).map((p) => ({ ...p, idle: false }));
        patch(id, { folder, turn, pastStates: prev ? [...entry.pastStates, prev.state] : entry.pastStates, pending: carried });
        await log(`chat: turn started session=${id} agent=${agent}${model ? ` model=${model}` : ''}${parts ? ` attachments=${opts.parts!.length}` : ''}`);
        // start() replaces `finished` synchronously, so the handler below sees this turn's end.
        const started = turn.start({ agentId: agent, messages: [message], ...(model ? { model } : {}) });
        afterTurn(id, folder, turn, mine);
        await started;
        // The override reset reached docker-agent only once the run is open (review U11).
        if (entry.resetModel && mine() && turn.state.transport !== 'error') patch(id, { resetModel: null });
      } catch (e) {
        patch(id, { lastError: errText(e) });
      }
    },
    async cancel(id) {
      const t = get().open[id]?.turn;
      if (!t) return;
      try {
        await t.cancel();
      } catch (e) {
        patch(id, { lastError: errText(e) });
      }
      bump(id);
    },
    async approve(id, confirmation, opts) {
      const t = get().open[id]?.turn;
      if (!t) return;
      try {
        await t.approve(confirmation, opts ?? {});
      } catch (e) {
        patch(id, { lastError: errText(e) });
      }
      bump(id);
    },
    async answerElicitation(id, key, action, content) {
      const t = get().open[id]?.turn;
      if (!t) return;
      try {
        await t.answerElicitation(key, action, content);
      } catch (e) {
        patch(id, { lastError: errText(e) });
      }
      bump(id);
    },
    async answerLimit(id, decision) {
      const t = get().open[id]?.turn;
      if (!t) return;
      try {
        await t.answerIterationLimit(decision);
      } catch (e) {
        patch(id, { lastError: errText(e) });
      }
      bump(id);
    },
    async recheck(id) {
      const t = get().open[id]?.turn;
      if (!t) return;
      await t.recheck();
      bump(id);
    },
    async rename(id, title) {
      const folder = folderOf(id);
      if (!folder) return;
      try {
        await api(id).updateTitle(id, title);
        await log(`chat: renamed session=${id}`);
        await writeChat(folder, id, { title }).catch(() => {});
        const e = get().open[id];
        if (e) for (const st of [...e.pastStates, ...(e.turn ? [e.turn.state] : [])]) st.title = title;
        await get().refreshSessions(folder);
        // Refresh only the session data: reloading the history would drop this window's live items.
        if (get().open[id]) patch(id, { session: await api(id).getSession(id) });
      } catch (e) {
        patchFolder(folder, { sessionsError: errText(e) });
      }
    },
    async remove(id) {
      const folder = folderOf(id);
      if (!folder) return;
      try {
        await api(id).deleteSession(id, { wait: true, timeout: '10s' });
        await log(`chat: deleted session=${id}`);
        await writeChat(folder, id, null);
        const open = { ...get().open };
        open[id]?.turn?.dispose();
        delete open[id];
        set({ open, selected: get().selected?.sessionId === id ? null : get().selected });
        await get().refreshSessions(folder);
      } catch (e) {
        patchFolder(folder, { sessionsError: errText(e) });
      }
    },
    reset(folder) {
      const open: Record<string, ConversationEntry> = {};
      for (const [id, e] of Object.entries(get().open)) {
        if (e.folder === folder) e.turn?.dispose();
        else open[id] = e;
      }
      const cur = get().folders[folder];
      set({
        open,
        createError: null,
        selected: get().selected?.folder === folder ? null : get().selected,
        folders: { ...get().folders, [folder]: { ...emptyFolder(), chats: cur?.chats ?? {} } },
      });
    },
    removeFolder(folder) {
      get().reset(folder);
      const folders = { ...get().folders };
      delete folders[folder];
      set({ folders });
    },
  };
});

/** Hook: what the window knows about one folder's chats. */
export function useFolderChats(folder: string | null | undefined): FolderChats {
  return useConversations((s) => (folder ? s.folders[folder] : undefined)) ?? EMPTY;
}
const EMPTY = emptyFolder();

/** Items to render: native history plus live items of turns started in this window. */
export function visibleItems(entry: ConversationEntry): TimelineItem[] {
  const live = [...entry.pastStates, ...(entry.turn ? [entry.turn.state] : [])];
  if (!live.length) return entry.history;
  return [...entry.history, ...live.flatMap((s) => s.items)];
}
