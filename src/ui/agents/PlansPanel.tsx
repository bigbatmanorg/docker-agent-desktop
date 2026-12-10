// The Agents screen's Plans page (1.2 M4): the plans agents share through docker-agent's `plan`
// toolset, read-only. The list is read when the screen opens, on Refresh, and — while the page is
// open — again after a chat reported a plan change (at most every few seconds).
import { ListChecks, RefreshCw } from 'lucide-react';
import { useEffect, useState } from 'react';
import { readPlans } from '../../runtime/agent-ops.ts';
import { parsePlan, planErrorText, type Plan, type PlanError } from '../../runtime/plans.ts';
import type { AgentControl } from '../../stores/agents.ts';
import { planError, PLANS_REFRESH_MS, usePlans } from '../../stores/plans.ts';
import { Badge } from '../kit/badge.tsx';
import { Button } from '../kit/button.tsx';
import { linkClicked } from '../chat/TimelineItems.tsx';
import { Markdown } from '../Markdown.tsx';
import { engine } from './engine.ts';

const listRun = (control: AgentControl) => async () => readPlans(control.bridge, { ...(await engine(control)), action: 'list' });

function when(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso || 'unknown time' : d.toLocaleString();
}

function ErrorBox({ e, label }: { e: PlanError; label: string }) {
  return <p role="alert" aria-label={label} className="whitespace-pre-wrap rounded-md bg-destructive/10 p-2 text-xs text-destructive">{planErrorText(e)}</p>;
}

/** Shown when there are plans, or the list could not be read (so the error is reachable). */
export function PlansNavItem({ control, active, onClick }: { control: AgentControl | null; active: boolean; onClick(): void }) {
  const list = usePlans((s) => s.list);
  const error = usePlans((s) => s.error);
  const load = usePlans((s) => s.load);
  useEffect(() => {
    if (control) void load(listRun(control));
  }, [control, load]);
  if (!active && !list?.length && !error) return null;
  return (
    <button className={`flex items-center gap-1.5 rounded-md px-2 py-1.5 text-left text-[13px] font-medium hover:bg-accent ${active ? 'bg-accent' : ''}`} aria-current={active ? 'page' : undefined} onClick={onClick}>
      <ListChecks className="size-4 text-muted-foreground" />
      Plans{list ? ` (${list.length})` : ''}
    </button>
  );
}

export function PlansPanel({ control }: { control: AgentControl | null }) {
  const list = usePlans((s) => s.list);
  const error = usePlans((s) => s.error);
  const loading = usePlans((s) => s.loading);
  const changes = usePlans((s) => s.changes);
  const readAt = usePlans((s) => s.readAt);
  const loadedAt = usePlans((s) => s.loadedAt);
  const load = usePlans((s) => s.load);
  const [selected, setSelected] = useState<string | null>(null);
  const [plan, setPlan] = useState<Plan | null>(null);
  const [planErr, setPlanErr] = useState<PlanError | null>(null);
  const stale = changes > readAt;

  const refresh = () => {
    if (control) void load(listRun(control));
  };
  // A plan changed in a chat: read the list again, at most once per PLANS_REFRESH_MS.
  useEffect(() => {
    if (!stale || loading || !control) return;
    const t = setTimeout(refresh, Math.max(0, loadedAt + PLANS_REFRESH_MS - Date.now()));
    return () => clearTimeout(t);
  }, [stale, loading, loadedAt, control]);

  // The selected plan is read again whenever its version in the list changes.
  const version = list?.find((p) => p.name === selected)?.version;
  useEffect(() => {
    if (!selected || !control) return;
    let live = true;
    setPlanErr(null);
    (async () => readPlans(control.bridge, { ...(await engine(control)), action: 'get', name: selected }))().then(
      (out) => {
        if (!live) return;
        try {
          setPlan(parsePlan(out));
        } catch (e) {
          setPlanErr(planError(e));
        }
      },
      (e) => live && setPlanErr(planError(e)),
    );
    return () => {
      live = false;
    };
  }, [selected, version, control]);

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-4" aria-label="Plans">
      <div className="flex items-center gap-2">
        <ListChecks className="size-5 text-muted-foreground" />
        <h2 className="text-[15px] font-semibold">Plans{list ? ` (${list.length})` : ''}</h2>
        <Button size="icon-sm" variant="ghost" aria-label="Refresh plans" className="ml-auto" disabled={loading || !control} onClick={refresh}>
          <RefreshCw className={loading ? 'animate-spin' : ''} />
        </Button>
      </div>
      <p className="text-[13px] text-muted-foreground">
        Plans that agents with the <span className="font-mono">plan</span> toolset keep and share across chats and folders. Read-only here; agents change them.
        {stale && !loading ? ' A chat changed a plan; reading the list again…' : ''}
      </p>
      {!control ? <p className="text-xs text-muted-foreground">The runtime of this folder is not running.</p> : null}
      {error ? <ErrorBox e={error} label="Plans could not be read" /> : null}
      {list && !list.length ? <p className="text-xs text-muted-foreground">No plans yet. An agent with the plan toolset creates one when asked to plan its work.</p> : null}
      {list?.length ? (
        <ul aria-label="Plan list" className="flex flex-col gap-1">
          {list.map((p) => (
            <li key={`${p.scope}/${p.name}`}>
              <button
                className={`flex w-full flex-wrap items-center gap-2 rounded-md border px-2 py-1.5 text-left text-xs hover:bg-accent ${selected === p.name ? 'bg-accent' : ''}`}
                aria-current={selected === p.name ? 'true' : undefined}
                aria-label={`Plan ${p.name}`}
                onClick={() => setSelected(p.name)}
              >
                <span className="font-medium">{p.title || p.name}</span>
                <span className="font-mono text-[11px] text-muted-foreground">{p.name}</span>
                {p.status ? <Badge variant="outline">{p.status.replace(/_/g, ' ')}</Badge> : null}
                <span className="ml-auto text-[11px] text-muted-foreground">v{p.version} · {when(p.updatedAt)}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {selected ? (
        <section aria-label={`Plan content ${selected}`} className="flex flex-col gap-2 rounded-md border p-3">
          {planErr ? <ErrorBox e={planErr} label="Plan could not be read" /> : null}
          {plan && plan.name === selected ? (
            <>
              <div className="text-[11px] text-muted-foreground">{plan.title || plan.name} · version {plan.version} · {when(plan.updatedAt)}</div>
              <div className="prose-sm text-[13px]"><Markdown text={plan.content} onLink={linkClicked} /></div>
            </>
          ) : !planErr ? <p className="text-xs text-muted-foreground">Reading…</p> : null}
        </section>
      ) : null}
    </div>
  );
}
