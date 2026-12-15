// Side panel of the open chat (roadmap 0.5 milestone 8), ported in part from
// apps/desktop/src/features/conversations/Inspector.tsx (old project, MIT): Usage, Agents, Queue
// and Events. Usage sums come from what docker-agent stored for each response (agent, model,
// tokens, cost when the model reports one); nothing is estimated: what is not reported is shown
// as unknown.
import { Clipboard, X } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { redactValue } from '../../client/errors/redact.ts';
import type { DecodedEvent } from '../../client/decode.ts';
import type { RunState } from '../../client/reducer.ts';
import { contextFill, usageByAgent, usageRows, usageTotal, type UsageRow } from '../../client/usage.ts';
import { copyText } from '../../platform/clipboard.ts';
import type { SessionResponse } from '../../sdk/index.ts';
import { errText, type ConversationEntry } from '../../stores/conversations.ts';
import { useRuntime } from '../../stores/runtime.ts';
import { useToasts } from '../../stores/toasts.ts';
import { Badge } from '../kit/badge.tsx';
import { Button } from '../kit/button.tsx';
import { Input } from '../kit/input.tsx';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../kit/misc.tsx';
import { cn, formatTime, formatTokens } from '../utils.ts';

const latest = (e: ConversationEntry): RunState | null => e.turn?.state ?? e.pastStates.at(-1) ?? null;
const money = (c: number | null) => (c === null ? 'unknown' : `$${c.toFixed(4)}`);

/** The stored session, read again after each turn (its messages carry each response's usage). */
function useStoredSession(entry: ConversationEntry): { session: SessionResponse | null; error: string | null } {
  const api = useRuntime((s) => s.projects[entry.folder]?.api ?? null);
  const active = !!entry.turn?.active;
  const [session, setSession] = useState<SessionResponse | null>(entry.session);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!api || active) return;
    let stop = false;
    api.getSession(entry.sessionId).then(
      (s) => !stop && (setSession(s), setError(null)),
      (e) => !stop && setError(errText(e)),
    );
    return () => {
      stop = true;
    };
  }, [api, active, entry.sessionId, entry.version]);
  return { session, error };
}

export function ActivityPanel({ entry, onClose }: { entry: ConversationEntry; onClose: () => void }) {
  const [tab, setTab] = useState('usage');
  return (
    // Beside the chat in a wide window; over it (from the right) when the window is narrow, so the
    // chat column is never squeezed to nothing.
    <aside aria-label="Activity" className="flex h-full min-h-0 w-80 max-w-full shrink-0 flex-col border-l bg-background max-lg:absolute max-lg:inset-y-0 max-lg:right-0 max-lg:z-30 max-lg:shadow-lg">
      <Tabs value={tab} onValueChange={setTab} className="flex min-h-0 flex-1 flex-col">
        <div className="flex items-center gap-1 border-b px-2 py-1.5">
          <TabsList>
            <TabsTrigger value="usage">Usage</TabsTrigger>
            <TabsTrigger value="agents">Agents</TabsTrigger>
            <TabsTrigger value="queue">Queue</TabsTrigger>
            <TabsTrigger value="events">Events</TabsTrigger>
          </TabsList>
          <Button size="icon-sm" variant="ghost" className="ml-auto" aria-label="Close activity panel" onClick={onClose}>
            <X />
          </Button>
        </div>
        <TabsContent value="usage" className="min-h-0 flex-1 overflow-auto p-3">
          <UsageTab entry={entry} />
        </TabsContent>
        <TabsContent value="agents" className="min-h-0 flex-1 overflow-auto p-3">
          <AgentsTab entry={entry} />
        </TabsContent>
        <TabsContent value="queue" className="min-h-0 flex-1 overflow-auto p-3">
          <QueueTab entry={entry} />
        </TabsContent>
        <TabsContent value="events" className="min-h-0 flex-1">
          <EventsTab entry={entry} />
        </TabsContent>
      </Tabs>
    </aside>
  );
}

function Tokens({ r }: { r: Omit<UsageRow, 'agent' | 'model'> }) {
  return (
    <span className="tabular-nums">
      {formatTokens(r.input)} in · {formatTokens(r.output)} out
      {r.cachedInput ? ` · ${formatTokens(r.cachedInput)} cached` : ''}
      {r.reasoning ? ` · ${formatTokens(r.reasoning)} reasoning` : ''}
    </span>
  );
}

export function UsageTab({ entry }: { entry: ConversationEntry }) {
  const { session, error } = useStoredSession(entry);
  const rows = useMemo(() => usageRows(session?.messages), [session]);
  const groups = useMemo(() => usageByAgent(rows), [rows]);
  const total = usageTotal(rows);
  const live = latest(entry);
  const contexts = live ? [...live.sessions.values()].filter((n) => n.usage) : [];
  return (
    <div className="flex flex-col gap-3 text-xs">
      <section aria-label="Usage of this chat">
        <h3 className="mb-1 font-semibold">This chat</h3>
        {rows.length ? (
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5">
            <dt className="text-muted-foreground">Responses</dt>
            <dd className="tabular-nums">{total.responses}</dd>
            <dt className="text-muted-foreground">Tokens</dt>
            <dd><Tokens r={total} /></dd>
            <dt className="text-muted-foreground">Cost</dt>
            <dd className="tabular-nums" title={total.cost === null ? 'No response reported a cost (the model is not priced by docker-agent)' : 'Sum of the costs docker-agent reported'}>
              {money(total.cost)}
            </dd>
          </dl>
        ) : (
          <div className="text-muted-foreground">{error ? `Could not read the stored chat: ${error}` : 'No response stored yet.'}</div>
        )}
        {total.withoutUsage ? <div className="mt-1 text-[11px] text-muted-foreground">{total.withoutUsage} responses reported no usage and are not in the sums.</div> : null}
      </section>
      {groups.map((g) => (
        <section key={g.agent} aria-label={`Usage of ${g.agent}`}>
          <h3 className="mb-0.5 flex items-baseline gap-2 font-semibold">
            {g.agent}
            <span className="font-normal text-muted-foreground">{g.total.responses} responses · {money(g.total.cost)}</span>
          </h3>
          {g.rows.map((r) => (
            <div key={r.model} className="flex flex-col pl-2" aria-label={`${g.agent} on ${r.model}`}>
              <span className="truncate font-mono text-[11px]" title={r.model}>{r.model}</span>
              <span className="text-muted-foreground">
                {r.responses} × · <Tokens r={r} /> · {money(r.cost)}
              </span>
            </div>
          ))}
        </section>
      ))}
      <section aria-label="Context">
        <h3 className="mb-1 font-semibold">Context</h3>
        {contexts.length ? (
          contexts.map((n) => {
            const f = contextFill(n.usage);
            const who = n.agent ?? (n.sessionId === live!.rootSessionId ? (live!.currentAgent ?? 'root') : '?');
            return (
              <div key={n.sessionId} className="mb-1" aria-label={`Context of ${who}`}>
                <div className="flex gap-2">
                  <span className="font-medium">{who}</span>
                  <span className="ml-auto tabular-nums">
                    {f ? (f.limit ? `${formatTokens(f.used)} / ${formatTokens(f.limit)} (${f.percent}%)` : `${formatTokens(f.used)} / limit unknown`) : 'unknown'}
                  </span>
                </div>
                {f?.percent !== null && f?.percent !== undefined ? (
                  <div className="mt-0.5 h-1 rounded bg-muted" role="meter" aria-valuenow={f.percent} aria-valuemin={0} aria-valuemax={100} aria-label={`Context of ${who} used`}>
                    <div className={cn('h-1 rounded', f.percent >= 80 ? 'bg-warning' : 'bg-primary')} style={{ width: `${f.percent}%` }} />
                  </div>
                ) : null}
              </div>
            );
          })
        ) : (
          <div className="text-muted-foreground">Unknown until a turn runs in this window.</div>
        )}
      </section>
      <p className="text-[11px] text-muted-foreground">
        From what docker-agent stored for each response; a sub-agent's responses are listed under its name, and a fallback model under the model that answered.
        {entry.turn?.active ? ' Updated when the turn ends.' : ''} docker-agent does not report what the context is made of.
      </p>
    </div>
  );
}

export function AgentsTab({ entry }: { entry: ConversationEntry }) {
  const { session } = useStoredSession(entry);
  const st = latest(entry);
  const live = !!entry.turn?.active;
  const answered = useMemo(() => usageByAgent(usageRows(session?.messages)).map((g) => ({ agent: g.agent, n: g.total.responses })), [session]);
  const nodes = st ? [...st.sessions.values()] : [];
  const nameOf = (sid: string, agent: string | null) => agent ?? (sid === st?.rootSessionId ? (st?.currentAgent ?? 'root') : '?');
  const tree = (parent: string | null, depth: number): React.ReactNode =>
    nodes
      .filter((n) => n.parentSessionId === parent)
      .map((n) => (
        <div key={n.sessionId}>
          <div style={{ paddingLeft: depth * 14 }} className="flex items-center gap-1.5 py-0.5" aria-label={`agent ${nameOf(n.sessionId, n.agent)}`}>
            {depth ? <span className="text-muted-foreground">↳</span> : null}
            <span className="font-medium">{nameOf(n.sessionId, n.agent)}</span>
            {st?.agentModels.get(nameOf(n.sessionId, n.agent)) ? <span className="break-all font-mono text-[11px] text-muted-foreground">{st.agentModels.get(nameOf(n.sessionId, n.agent))}</span> : null}
            {live && n.streaming ? <Badge variant="primary">working</Badge> : null}
            {live && [...st!.approvals.values()].some((a) => a.sessionId === n.sessionId) ? <Badge variant="warning">waits for approval</Badge> : null}
            {live && [...st!.elicitations.values()].some((e) => e.sessionId === n.sessionId) ? <Badge variant="warning">waits for input</Badge> : null}
          </div>
          {tree(n.sessionId, depth + 1)}
        </div>
      ));
  return (
    <div className="flex flex-col gap-3 text-xs">
      {st ? (
        <section aria-label="Latest turn">
          <h3 className="mb-1 font-semibold">{live ? 'This turn' : 'Last turn in this window'}</h3>
          {live ? (
            <div className="mb-1">
              Working now: <span className="font-medium">{nodes.filter((n) => n.streaming).map((n) => nameOf(n.sessionId, n.agent)).at(-1) ?? st.currentAgent ?? 'unknown'}</span>
            </div>
          ) : null}
          <div>{tree(null, 0)}</div>
          {nodes.length > 1 ? <div className="mt-1 text-[11px] text-muted-foreground">↳ marks a delegation: the agent above handed the task to it.</div> : null}
        </section>
      ) : null}
      <section aria-label="Agents that answered">
        <h3 className="mb-1 font-semibold">Agents that answered in this chat</h3>
        {answered.length ? (
          answered.map((a) => (
            <div key={a.agent} className="flex flex-wrap items-baseline gap-2" aria-label={`answered ${a.agent}`}>
              <span className="font-medium">{a.agent}</span>
              <span className="break-all font-mono text-[11px] text-muted-foreground">{st?.agentModels.get(a.agent) ?? 'model not reported'}</span>
              <span className="ml-auto tabular-nums text-muted-foreground">{a.n} responses</span>
            </div>
          ))
        ) : (
          <div className="text-muted-foreground">None yet.</div>
        )}
        {answered.length ? <div className="mt-1 text-[11px] text-muted-foreground">The model is the last one each agent reported in this window (after a fallback, the fallback model).</div> : null}
      </section>
      {st?.fallbacks.length ? (
        <section aria-label="Model fallbacks">
          <h3 className="mb-1 font-semibold">Model fallbacks</h3>
          <ul className="flex flex-col gap-1">
            {st.fallbacks.map((f, i) => (
              <li key={i} className="flex flex-col rounded border px-2 py-1">
                <span><span className="font-medium">{f.agent ?? 'unknown agent'}</span>: <span className="font-mono">{f.failed}</span> → <span className="font-mono">{f.fallback}</span> <span className="text-muted-foreground">(attempt {f.attempt} of {f.maxAttempts})</span></span>
                <span className="break-words text-[11px] text-muted-foreground">{f.reason}</span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {st?.team?.length ? (
        <div className="text-[11px] text-muted-foreground">Team: {(st.team as { name: string }[]).map((a) => a.name).join(', ')}</div>
      ) : null}
    </div>
  );
}

export function QueueTab({ entry }: { entry: ConversationEntry }) {
  const st = entry.turn?.active ? entry.turn.state : null;
  return (
    <div className="flex flex-col gap-2 text-xs">
      <div>
        Waiting approvals: {st?.approvals.size ?? 0} · Waiting questions: {st?.elicitations.size ?? 0}
      </div>
      <h3 className="font-semibold">Messages waiting</h3>
      {entry.pending.length ? (
        entry.pending.map((p) => (
          <div key={p.id} className="rounded border px-2 py-1" aria-label={`${p.kind === 'steer' ? 'steering' : 'queued'} message`}>
            <div className="text-[11px] text-muted-foreground">{p.kind === 'steer' ? 'Steering: read at the next step' : p.idle ? 'Queued: goes with your next message' : 'Queued: runs after this turn'}</div>
            <div className="whitespace-pre-wrap break-words">{p.text}</div>
          </div>
        ))
      ) : (
        <div className="text-muted-foreground">None. While a turn runs, Steer and Queue in the message box add messages here.</div>
      )}
      <p className="text-[11px] text-muted-foreground">docker-agent cannot take back a steered or queued message once sent.</p>
    </div>
  );
}

const eventJson = (e: DecodedEvent) => (e.kind === 'malformed' ? { data: e.data, error: e.error } : redactValue(e.raw));

export function EventsTab({ entry }: { entry: ConversationEntry }) {
  const [filter, setFilter] = useState('');
  const [selected, setSelected] = useState<DecodedEvent | null>(null);
  const st = latest(entry);
  const events = st ? st.log : [];
  const f = filter.trim().toLowerCase();
  const shown = (f ? events.filter((e) => e.type.toLowerCase().includes(f)) : events).slice(-500);
  const copyAll = async () => {
    const data = events.map((e) => ({ seq: e.localSeq, receivedAt: new Date(e.receivedAt).toISOString(), kind: e.kind, type: e.type, event: eventJson(e) }));
    await copyText(JSON.stringify(data, null, 2));
    useToasts.getState().push({ level: 'success', title: `Copied ${data.length} events`, body: 'Secrets are redacted.' });
  };
  if (!events.length) {
    return <div className="p-3 text-xs text-muted-foreground">The raw events of the latest turn run in this window appear here (for bug reports). A reopened chat has no event log.</div>;
  }
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex items-center gap-1.5 p-2">
        <Input placeholder="Filter by type" aria-label="Filter events" className="h-7 text-[12px]" value={filter} onChange={(e) => setFilter(e.target.value)} />
        <Button size="sm" variant="outline" className="h-7" onClick={() => void copyAll()} aria-label="Copy events">
          <Clipboard /> Copy
        </Button>
      </div>
      <div className="px-2 pb-1 text-[11px] text-muted-foreground">
        {events.length} events of the latest turn{st!.droppedLogEvents ? ` (${st!.droppedLogEvents} oldest dropped)` : ''}; secrets redacted.
      </div>
      <div className="min-h-0 flex-1 overflow-auto px-2" role="listbox" aria-label="Events">
        {shown.map((e) => (
          <button
            key={e.localSeq}
            role="option"
            aria-selected={selected === e}
            onClick={() => setSelected(e)}
            className={cn('flex w-full items-center gap-2 rounded px-1.5 py-0.5 text-left font-mono text-[11px] hover:bg-accent', selected === e && 'bg-accent')}
          >
            <span className="w-8 shrink-0 text-right text-muted-foreground">{e.localSeq}</span>
            <span className="truncate">{e.type}</span>
            {e.kind !== 'known' ? <Badge variant={e.kind === 'control' ? 'outline' : 'warning'}>{e.kind}</Badge> : null}
            <span className="ml-auto shrink-0 text-muted-foreground">{formatTime(e.receivedAt)}</span>
          </button>
        ))}
      </div>
      {selected ? (
        <pre aria-label="Event" className="max-h-[45%] min-h-0 overflow-auto whitespace-pre-wrap break-all border-t p-2 font-mono text-[11px]">
          {JSON.stringify(eventJson(selected), null, 2)}
        </pre>
      ) : null}
    </div>
  );
}
