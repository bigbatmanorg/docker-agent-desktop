// Ported from apps/desktop/src/features/conversations/ConversationView.tsx (old project, MIT).
// Tabs and session actions removed; the composer is replaced by the agent picker while the chat
// has no (existing) agent recorded.
import { useVirtualizer } from '@tanstack/react-virtual';
import { AlertTriangle, Clock, Eraser, FolderClosed, MessagesSquare, PanelRight, RefreshCw, Sparkles } from 'lucide-react';
import { ActivityPanel } from './ActivityPanel.tsx';
import { basename } from '../../platform/paths.ts';
import { useRuntime } from '../../stores/runtime.ts';
import { workspaceActions } from '../../stores/workspace.ts';
import { shownAttachments } from '../../client/attachments.ts';
import { AttachmentChips } from './AttachmentChips.tsx';
import { useEffect, useMemo, useRef, useState } from 'react';
import { chatAgent, useConversations, visibleItems } from '../../stores/conversations.ts';
import { Badge } from '../kit/badge.tsx';
import { Button } from '../kit/button.tsx';
import { EmptyState, Spinner } from '../kit/misc.tsx';
import { ApprovalPanel, JointApprovalPanel } from './ApprovalPanel.tsx';
import { ApplyCard } from './ApplyCard.tsx';
import { ChooseAgent } from './AgentPicker.tsx';
import { Composer } from './Composer.tsx';
import { TokenUsageLabel } from './ChatHeaderExtras.tsx';
import { ModelMenu, PolicyMenu } from './ChatMenus.tsx';
import { ChangedFiles, ExportButton } from './ChatTools.tsx';
import { TodoChip } from './TodoChip.tsx';
import { IterationLimitPanel } from './IterationLimitPanel.tsx';
import { groupDelegations, TimelineRow } from './TimelineItems.tsx';
import { ActivityProvider, CompactRow, rowKeys, ViewMenu } from './ActivityView.tsx';
import { foldTurns, itemKey, projectActivity, rowItemIds, type Row } from '../../client/activity.ts';
import { useSettings } from '../../stores/settings.ts';
import { useActivityView } from '../../stores/activity-view.ts';
import { ReplyContext, type ReplyInfo } from '../../openui/Renderer.tsx';

const STATUS_LABEL: Record<string, { text: string; variant: 'default' | 'primary' | 'success' | 'warning' | 'destructive' | 'outline' }> = {
  idle: { text: 'idle', variant: 'outline' },
  starting: { text: 'starting', variant: 'primary' },
  running: { text: 'running', variant: 'primary' },
  'waiting-approval': { text: 'waiting for approval', variant: 'warning' },
  'waiting-input': { text: 'waiting for input', variant: 'warning' },
  cancelling: { text: 'stopping', variant: 'warning' },
  cancelled: { text: 'stopped', variant: 'outline' },
  finished: { text: 'finished', variant: 'success' },
  failed: { text: 'failed', variant: 'destructive' },
  disconnected: { text: 'disconnected', variant: 'destructive' },
  unknown: { text: 'state unknown', variant: 'warning' },
};

export function RunStatusBadge({ status }: { status: string }) {
  const s = STATUS_LABEL[status] ?? { text: status, variant: 'outline' as const };
  return <Badge variant={s.variant}>{s.text}</Badge>;
}

export function ConversationView({ sessionId }: { sessionId: string }) {
  const entry = useConversations((s) => s.open[sessionId]);
  const loadHistory = useConversations((s) => s.loadHistory);
  const all = useMemo(() => (entry ? visibleItems(entry) : []), [entry]);
  const { top: items, children } = useMemo(() => groupDelegations(all), [all]);
  const view = useSettings((s) => s.settings.chatView);
  const turnActive = !!entry?.turn?.active;
  // Compact view (0.5 milestone 13): activity groups between messages; detailed: one row per item.
  const stoppedUsers = useMemo(() => {
    const out = new Set<string>();
    for (const st of entry?.pastStates ?? []) {
      const u = st.status === 'cancelled' ? st.items.find((i) => i.kind === 'user') : undefined;
      if (u) out.add(itemKey(u));
    }
    return out;
  }, [entry?.pastStates]);
  const rows: Row[] = useMemo(() => {
    if (view.mode === 'detailed') return items.map((item) => ({ kind: 'item' as const, key: item.id, item }));
    const projected = projectActivity(items, { active: turnActive });
    return view.foldTurns ? foldTurns(projected, { active: turnActive, stoppedUsers }) : projected;
  }, [items, view.mode, view.foldTurns, turnActive, stoppedUsers]);
  // The latest assistant reply of the chat: only its interface actions send directly (milestone 14).
  const reply: ReplyInfo = useMemo(() => {
    let latest: string | null = null;
    for (let i = items.length - 1; i >= 0; i--) {
      const it = items[i]!;
      if (it.kind === 'assistant' && it.text.trim()) {
        latest = itemKey(it);
        break;
      }
    }
    return { chatId: sessionId, latestReply: latest, turnActive };
  }, [items, sessionId, turnActive]);
  const parentRef = useRef<HTMLDivElement>(null);
  const [follow, setFollow] = useState(true);
  const v = useVirtualizer({ count: rows.length, getScrollElement: () => parentRef.current, estimateSize: () => 80, overscan: 8, getItemKey: (i) => rows[i]!.key });
  // A row above the viewport that grows or shrinks (a group opening, a live group settling) keeps
  // what the reader sees in place; rows that span the top edge do not shift it (spec 4.12).
  v.shouldAdjustScrollPositionOnItemSizeChange = (item, _delta, inst) => item.end <= (inst.scrollOffset ?? 0) && inst.scrollDirection !== 'backward';
  useEffect(() => {
    if (follow && rows.length) v.scrollToIndex(rows.length - 1, { align: 'end' });
  }, [rows, follow, v]);
  // Switching compact <-> detailed keeps the item at the top of the view on screen (spec 4.11).
  const anchor = useRef<{ mode: string; id: string | null }>({ mode: view.mode, id: null });
  const first = v.getVirtualItems().find((vi) => vi.end > (v.scrollOffset ?? 0));
  if (anchor.current.mode === view.mode && first && rows[first.index]) anchor.current.id = rowItemIds(rows[first.index]!)[0] ?? null;
  useEffect(() => {
    if (anchor.current.mode === view.mode) return;
    anchor.current.mode = view.mode;
    if (follow || !anchor.current.id) return;
    const idx = rows.findIndex((r) => rowItemIds(r).includes(anchor.current.id!));
    if (idx >= 0) v.scrollToIndex(idx, { align: 'start' });
  }, [view.mode, rows, follow, v]);
  // The fold of a turn that just ended stays open when the user opened something in it (spec 4.8).
  const wasActive = useRef(turnActive);
  useEffect(() => {
    const ended = wasActive.current && !turnActive;
    wasActive.current = turnActive;
    if (!ended || view.mode !== 'compact' || !view.foldTurns) return;
    const fold = [...rows].reverse().find((r) => r.kind === 'fold');
    if (!fold || fold.kind !== 'fold') return;
    const opened = useActivityView.getState().expanded[sessionId] ?? {};
    if (rowKeys(fold.turn.rows).some((k) => opened[k] === true)) useActivityView.getState().set(sessionId, [fold.key], true);
  }, [turnActive, rows, view.mode, view.foldTurns, sessionId]);
  // Subscribing to chatAgents re-renders when the agent is chosen. All hooks run before the early
  // return below (review U9).
  useConversations((s) => (entry ? s.folders[entry.folder]?.chats[sessionId]?.agent : undefined));
  const recheck = useConversations((s) => s.recheck);
  const regenerateTitle = useConversations((s) => s.regenerateTitle);
  const clear = useConversations((s) => s.clear);
  const titleBusy = useConversations((s) => !!s.titleBusy[sessionId]);
  const [activity, setActivity] = useState(false);
  const stopped = useRuntime((s) => (entry ? s.projects[entry.folder]?.stopped : null) ?? null);
  if (!entry) return null;
  const state = entry.turn?.state;
  // Approval, step-limit and question panels only while the turn runs (review U2).
  const live = !!entry.turn?.active;
  const approvals = state && live ? [...state.approvals.values()] : [];
  // Everything answered through POST /resume; several at once can only be answered together.
  const waiting = state && live ? state.waitingKeys() : [];
  const joint = waiting.length > 1;
  const title = state?.title ?? entry.session?.title ?? 'Untitled chat';
  const agent = chatAgent(sessionId);
  return (
    <div className="relative flex h-full min-h-0">
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        {/* Two fixed rows (milestone 22, UI-REVIEW H1): title and state, then the chat's controls; the
            labels truncate instead of wrapping the bar. */}
        <div className="flex flex-col gap-1.5 border-b px-3 py-2">
          <div className="flex min-w-0 items-center gap-2">
            <MessagesSquare className="size-4 shrink-0 text-muted-foreground" />
            <h2 className="min-w-0 flex-1 truncate text-[13px] font-semibold" title={title}>
              {title || 'Untitled chat'}
            </h2>
            <ChangedFiles folder={entry.folder} />
            <TodoChip items={all} />
            {state ? <RunStatusBadge status={state.status} /> : null}
            {state?.status === 'unknown' && !live ? (
              <Button size="sm" variant="outline" onClick={() => void recheck(sessionId)} title="Ask the runtime whether this turn still runs">
                Check again
              </Button>
            ) : null}
            {state && state.transport === 'error' ? <Badge variant="destructive">transport error</Badge> : null}
            <Badge variant="outline" title={entry.folder} className="min-w-0 shrink">
              <FolderClosed className="mr-1 size-3 shrink-0" />
              <span className="max-w-32 truncate">{basename(entry.folder) || entry.folder}</span>
            </Badge>
            {agent ? <Badge variant="outline" className="max-w-32 truncate">{agent}</Badge> : null}
          </div>
          <div className="@container flex min-w-0 items-center gap-2">
            <ModelMenu entry={entry} />
            <PolicyMenu entry={entry} />
            <span className="hidden min-w-0 @lg:inline"><TokenUsageLabel entry={entry} /></span>
            <div className="ml-auto flex shrink-0 items-center gap-1">
            <ExportButton entry={entry} title={title || 'Untitled chat'} />
            <ViewMenu />
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label="Regenerate title"
              title={titleBusy ? 'Making a title…' : 'Regenerate the title with the chat\'s model'}
              onClick={() => void regenerateTitle(sessionId)}
              disabled={live || titleBusy || !agent || !all.some((i) => i.kind === 'user')}
            >
              {titleBusy ? <Spinner /> : <Sparkles />}
            </Button>
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label="Clear"
              title="Clear: a new empty chat with the same folder, agent, model and permission mode (this chat stays in the list)"
              onClick={() => void clear(sessionId)}
              disabled={!agent}
            >
              <Eraser />
            </Button>
            <Button size="icon-sm" variant={activity ? 'secondary' : 'ghost'} aria-label="Activity" aria-pressed={activity} title="Usage, agents, queue and events of this chat" onClick={() => setActivity(!activity)}>
              <PanelRight />
            </Button>
            <Button size="icon-sm" variant="ghost" aria-label="Reload history from the runtime" title="Reload history from the runtime" onClick={() => void loadHistory(sessionId)} disabled={!!entry.turn?.active}>
              <RefreshCw />
            </Button>
            </div>
          </div>
        </div>
        {stopped ? (
          <div className="flex items-center gap-2 border-b border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive" role="alert">
            <AlertTriangle className="size-4 shrink-0" />
            <span className="min-w-0 flex-1">
              <span className="font-semibold">The runtime of {basename(entry.folder) || entry.folder} stopped.</span> {stopped}
            </span>
            <Button size="sm" onClick={() => void workspaceActions().reloadAgents(entry.folder)}>
              <RefreshCw /> Restart
            </Button>
          </div>
        ) : null}
        {entry.historyError ? (
          <div className="m-3 flex items-center gap-2 rounded-md bg-destructive/10 px-3 py-2 text-xs text-destructive" role="alert">
            <AlertTriangle className="size-4" /> Could not load history: {entry.historyError}
            <Button size="sm" variant="outline" className="ml-auto" onClick={() => void loadHistory(sessionId)}>
              Retry
            </Button>
          </div>
        ) : null}
        <div
          ref={parentRef}
          className="min-h-0 flex-1 overflow-y-auto"
          onScroll={(e) => {
            const el = e.currentTarget;
            setFollow(el.scrollHeight - el.scrollTop - el.clientHeight < 60);
          }}
          role="log"
          aria-label="Conversation"
          aria-live="polite"
          data-rows={rows.length}
        >
          {!entry.historyLoaded ? (
            <div className="flex h-full items-center justify-center">
              <Spinner />
            </div>
          ) : rows.length === 0 ? (
            <EmptyState icon={<MessagesSquare />} title="No messages yet">
              Write a message below to start a turn{agent ? ` with ${agent}` : ''}.
            </EmptyState>
          ) : (
            <ReplyContext.Provider value={reply}>
            <ActivityProvider value={{ chatId: sessionId, groups: children, active: turnActive, collapse: view.collapse }}>
              <div style={{ height: v.getTotalSize(), position: 'relative' }} className="mx-auto max-w-4xl">
                {v.getVirtualItems().map((vi) => {
                  const row = rows[vi.index]!;
                  return (
                    <div key={vi.key} data-index={vi.index} ref={v.measureElement} className="absolute left-0 right-0 px-3 py-1.5" style={{ transform: `translateY(${vi.start}px)` }}>
                      {view.mode === 'detailed' && row.kind === 'item' ? <TimelineRow item={row.item} sessionId={sessionId} groups={children} /> : <CompactRow row={row} />}
                    </div>
                  );
                })}
              </div>
            </ActivityProvider>
            </ReplyContext.Provider>
          )}
          {entry.pending.length ? (
            <div className="mx-auto flex max-w-4xl flex-col gap-1 px-3 pb-2" aria-label="Pending messages">
              {entry.pending.map((p) => (
                <div key={p.id} className="rounded-lg border border-dashed px-3 py-1.5 text-[13px]">
                  <div className="mb-0.5 flex items-center gap-1.5 text-[11px] text-muted-foreground">
                    <Clock className="size-3" />
                    {p.kind === 'steer' ? 'Steering — the agent reads this at its next step' : p.idle ? 'Queued — the turn had already ended; goes with your next message' : 'Queued — runs after this turn'}
                  </div>
                  <div className="whitespace-pre-wrap break-words">{p.text}</div>
                  {p.parts ? <div className="mt-1"><AttachmentChips items={shownAttachments(p.parts)} /></div> : null}
                </div>
              ))}
            </div>
          ) : null}
        </div>
        {!follow ? (
          <div className="flex justify-center">
            <Button size="sm" variant="secondary" className="-mt-10 shadow" onClick={() => setFollow(true)}>
              Jump to latest
            </Button>
          </div>
        ) : null}
        {entry.lastError ? (
          <div className="mx-3 mb-2 flex items-start gap-2 rounded-md bg-destructive/10 px-3 py-2 text-xs text-destructive" role="alert">
            <AlertTriangle className="mt-0.5 size-4 shrink-0" /> <span className="min-w-0 break-words">{entry.lastError}</span>
          </div>
        ) : null}
        {live && state?.iterationLimit && !joint ? <IterationLimitPanel sessionId={sessionId} max={state.iterationLimit.max} /> : null}
        <ApplyCard folder={entry.folder} />
        {joint ? (
          <JointApprovalPanel sessionId={sessionId} approvals={approvals} limit={state?.iterationLimit ?? null} keys={waiting} />
        ) : (
          approvals.map((a) => <ApprovalPanel key={a.toolCallId} sessionId={sessionId} approval={a} />)
        )}
        {agent ? <Composer entry={entry} /> : <ChooseAgent sessionId={sessionId} folder={entry.folder} />}
      </div>
      {activity ? <ActivityPanel entry={entry} onClose={() => setActivity(false)} /> : null}
    </div>
  );
}
