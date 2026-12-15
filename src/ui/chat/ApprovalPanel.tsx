// Ported from apps/desktop/src/features/conversations/ApprovalPanel.tsx (old project, MIT).
// Tool approval with the upstream resume verbs kept in v0.2: approve | approve-tool(+tool_name) |
// reject(+reason). Never auto-approves. Keyboard: Alt+Y approve once, Alt+N reject.
// JointApprovalPanel: while several requests wait at once (parallel sub-agents, or an approval and
// the step limit), Docker Agent cannot tell which one an answer is for, so they are shown together
// and only answered together (TurnController.approve).
import { Gauge, ShieldAlert } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { PendingApproval } from '../../client/reducer.ts';
import { useConversations } from '../../stores/conversations.ts';
import { Badge, Kbd } from '../kit/badge.tsx';
import { Button } from '../kit/button.tsx';
import { Input } from '../kit/input.tsx';
import { RowErrorBoundary } from '../ErrorBoundary.tsx';
import { ToolArgs } from './TimelineItems.tsx';

/** The approval panel that keyboard shortcuts act on: the one holding the focus, else the first. */
function shortcutTarget(): Element | null {
  const panels = [...document.querySelectorAll('[data-approval-panel]')];
  return panels.find((p) => p.contains(document.activeElement)) ?? panels[0] ?? null;
}

export function ApprovalPanel({ sessionId, approval }: { sessionId: string; approval: PendingApproval }) {
  const approve = useConversations((s) => s.approve);
  const [busy, setBusy] = useState(false);
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState('');
  const ref = useRef<HTMLDivElement>(null);
  const act = async (c: Parameters<typeof approve>[1], opts?: { reason?: string; toolName?: string }) => {
    setBusy(true);
    await approve(sessionId, c, { ...opts, shown: [approval.toolCallId] });
    setBusy(false);
  };
  // The key handler is registered once; it reads the latest values through refs.
  const latest = useRef({ busy, act });
  latest.current = { busy, act };
  // Focus once when the panel appears (review U1), unless another approval panel has it.
  useEffect(() => {
    const other = shortcutTarget();
    if (!other || other === ref.current || !other.contains(document.activeElement)) ref.current?.focus();
  }, []);
  // Alt+Y / Alt+N act on one panel only (review U13): one key press never answers two approvals.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!e.altKey || latest.current.busy || shortcutTarget() !== ref.current) return;
      if (e.key.toLowerCase() === 'y') {
        e.preventDefault();
        void latest.current.act('approve');
      } else if (e.key.toLowerCase() === 'n') {
        e.preventDefault();
        setRejecting(true);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  // When the panel goes away (answered), typing continues in the message box.
  useEffect(() => () => (document.querySelector('textarea[aria-label="Message"]') as HTMLTextAreaElement | null)?.focus(), []);
  const ann = approval.definition?.annotations;
  const safety = approval.metadata?.safety_label;
  return (
    <div ref={ref} data-approval-panel="" tabIndex={-1} role="alertdialog" aria-label={`Approve tool call ${approval.toolName}`} className="mx-3 mb-2 max-h-[50vh] shrink-0 overflow-auto rounded-lg border-2 border-warning bg-card p-3 shadow-sm outline-none">
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <ShieldAlert className="size-4 text-warning" />
        <span className="text-[13px] font-semibold">
          {approval.agent ?? 'The agent'} wants to run <span className="font-mono">{approval.toolName}</span>
        </span>
        {approval.definition?.category ? <Badge variant="outline">{approval.definition.category}</Badge> : null}
        {ann?.readOnlyHint ? <Badge variant="success">read-only hint</Badge> : null}
        {ann?.destructiveHint ? <Badge variant="destructive">destructive hint</Badge> : null}
        {safety ? <Badge variant="outline">safety: {safety}</Badge> : null}
        {approval.sessionId !== sessionId ? <Badge variant="primary">sub-agent session</Badge> : null}
      </div>
      {approval.definition?.description ? <div className="mb-2 text-xs text-muted-foreground">{approval.definition.description}</div> : null}
      <div className="mb-3 max-h-64 overflow-auto">
        <RowErrorBoundary>
          <ToolArgs item={{ name: approval.toolName, args: approval.args, argsText: approval.argsText, argsValid: approval.args !== undefined }} pending />
        </RowErrorBoundary>
      </div>
      {rejecting ? (
        <form
          className="flex items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void act('reject', reason.trim() ? { reason: reason.trim() } : {});
          }}
        >
          <Input autoFocus placeholder="Optional reason sent to the agent" value={reason} onChange={(e) => setReason(e.target.value)} aria-label="Rejection reason" />
          <Button type="submit" variant="destructive" disabled={busy}>
            Reject
          </Button>
          <Button variant="ghost" onClick={() => setRejecting(false)}>
            Back
          </Button>
        </form>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="success" disabled={busy} onClick={() => void act('approve')}>
            Approve once <Kbd className="bg-transparent text-current">Alt+Y</Kbd>
          </Button>
          <Button variant="outline" disabled={busy} onClick={() => setRejecting(true)}>
            Reject… <Kbd>Alt+N</Kbd>
          </Button>
          <Button variant="outline" disabled={busy} onClick={() => void act('approve-tool', { toolName: approval.toolName })}>
            Always allow this tool
          </Button>
        </div>
      )}
    </div>
  );
}

/** How long the joint panel's buttons stay off after it appears or its list changes: a click aimed at the old list does not answer a new one. */
export const JOINT_SETTLE_MS = 800;

function ApprovalSummary({ sessionId, approval }: { sessionId: string; approval: PendingApproval }) {
  const ann = approval.definition?.annotations;
  const safety = approval.metadata?.safety_label;
  return (
    <li className="rounded-md border bg-background p-2" aria-label={`${approval.agent ?? 'The agent'} wants to run ${approval.toolName}`}>
      <div className="mb-1 flex flex-wrap items-center gap-2 text-xs">
        <span className="font-semibold">
          {approval.agent ?? 'The agent'} wants to run <span className="font-mono">{approval.toolName}</span>
        </span>
        {approval.definition?.category ? <Badge variant="outline">{approval.definition.category}</Badge> : null}
        {ann?.readOnlyHint ? <Badge variant="success">read-only hint</Badge> : null}
        {ann?.destructiveHint ? <Badge variant="destructive">destructive hint</Badge> : null}
        {safety ? <Badge variant="outline">safety: {safety}</Badge> : null}
        {approval.sessionId !== sessionId ? <Badge variant="primary">sub-agent</Badge> : null}
      </div>
      <div className="max-h-48 overflow-auto">
        <RowErrorBoundary>
          <ToolArgs item={{ name: approval.toolName, args: approval.args, argsText: approval.argsText, argsValid: approval.args !== undefined }} pending />
        </RowErrorBoundary>
      </div>
    </li>
  );
}

/**
 * Several requests wait at once. Docker Agent's answer names no call, so a decision for one could be
 * applied to another: only "approve all shown" and "reject all shown" are offered. `keys` are the
 * waiting requests as shown (RunState.waitingKeys()); the store refuses the answer if they changed.
 */
export function JointApprovalPanel({ sessionId, approvals, limit, keys }: { sessionId: string; approvals: PendingApproval[]; limit: { max: number } | null; keys: string[] }) {
  const approve = useConversations((s) => s.approve);
  const [busy, setBusy] = useState(false);
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState('');
  const [settling, setSettling] = useState(true);
  const ref = useRef<HTMLDivElement>(null);
  const signature = keys.join('|');
  useEffect(() => {
    setSettling(true);
    const t = setTimeout(() => setSettling(false), JOINT_SETTLE_MS);
    return () => clearTimeout(t);
  }, [signature]);
  useEffect(() => {
    ref.current?.focus();
  }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!e.altKey || e.key.toLowerCase() !== 'n' || !ref.current?.isConnected) return;
      e.preventDefault();
      setRejecting(true);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  useEffect(() => () => (document.querySelector('textarea[aria-label="Message"]') as HTMLTextAreaElement | null)?.focus(), []);
  const n = keys.length;
  const act = async (c: 'approve' | 'reject', opts: { reason?: string } = {}) => {
    setBusy(true);
    await approve(sessionId, c, { ...opts, shown: keys });
    setBusy(false);
  };
  const off = busy || settling;
  return (
    <div ref={ref} data-approval-panel="" tabIndex={-1} role="alertdialog" aria-label={`Answer ${n} waiting requests`} className="mx-3 mb-2 max-h-[60vh] shrink-0 overflow-auto rounded-lg border-2 border-warning bg-card p-3 shadow-sm outline-none">
      <div className="mb-1 flex items-center gap-2 text-[13px] font-semibold">
        <ShieldAlert className="size-4 text-warning" /> {n} requests wait for your answer
      </div>
      <p className="mb-2 text-xs text-muted-foreground">
        Several agents ask at the same time. Docker Agent cannot tell which request an answer belongs to, so these can only be answered together.
      </p>
      <ul className="mb-3 flex flex-col gap-2">
        {approvals.map((a) => (
          <ApprovalSummary key={a.toolCallId} sessionId={sessionId} approval={a} />
        ))}
        {limit ? (
          <li className="flex items-center gap-2 rounded-md border bg-background p-2 text-xs" aria-label="Step limit reached">
            <Gauge className="size-4 text-warning" /> An agent reached its step limit{limit.max ? ` (${limit.max})` : ''}: approving lets it take 10 more steps, rejecting stops it.
          </li>
        ) : null}
      </ul>
      {rejecting ? (
        <form
          className="flex items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void act('reject', reason.trim() ? { reason: reason.trim() } : {});
          }}
        >
          <Input autoFocus placeholder="Optional reason sent with every rejection" value={reason} onChange={(e) => setReason(e.target.value)} aria-label="Rejection reason" />
          <Button type="submit" variant="destructive" disabled={off}>
            Reject all {n}
          </Button>
          <Button variant="ghost" onClick={() => setRejecting(false)}>
            Back
          </Button>
        </form>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="success" disabled={off} onClick={() => void act('approve')}>
            Approve all {n}
          </Button>
          <Button variant="outline" disabled={off} onClick={() => setRejecting(true)}>
            Reject all {n}… <Kbd>Alt+N</Kbd>
          </Button>
        </div>
      )}
    </div>
  );
}
