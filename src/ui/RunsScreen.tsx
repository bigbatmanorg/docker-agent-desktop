// The Runs view (docs/COMPLETION.md P1): every run of the folders' background services, also those
// started by a window that was closed since. Active, waiting, completed, failed, stopped and
// interrupted runs, newest first; open a run's chat, or stop a run that is still going.
import { ListChecks, Square } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { isActiveRun, type ManagedRun } from '../client/managed.ts';
import { basename } from '../platform/paths.ts';
import { useAgents } from '../stores/agents.ts';
import { errText, useConversations } from '../stores/conversations.ts';
import { useRuns } from '../stores/runs.ts';
import { useRuntime } from '../stores/runtime.ts';
import { Badge } from './kit/badge.tsx';
import { Button } from './kit/button.tsx';
import { EmptyState } from './kit/misc.tsx';

export type RunFilter = 'all' | 'active' | 'waiting' | 'completed' | 'failed' | 'interrupted';

const LABEL: Record<ManagedRun['state'], string> = {
  running: 'Running', waiting: 'Waiting for you', cancelling: 'Stopping', completed: 'Completed', failed: 'Failed', cancelled: 'Stopped', interrupted: 'Interrupted',
};

const WAITING: Record<string, string> = {
  tool_call_confirmation: 'an approval', elicitation_request: 'an answer', max_iterations_reached: 'a decision at the step limit',
};

/** Which filter a run belongs to. Stopped (cancelled) runs are listed with the interrupted ones. */
/**
 * A run's error for the list: docker-agent's own message when the error carries its JSON answer
 * ("docker-agent refused the run: 500 …: {"message":"…"}"), else the error as it is.
 */
export function runErrorText(error: string): string {
  const at = error.indexOf('{"message"');
  if (at < 0) return error;
  try {
    const m = (JSON.parse(error.slice(at)) as { message?: unknown }).message;
    return typeof m === 'string' && m ? `${error.slice(0, at).replace(/:\s*$/, '')}: ${m}` : error;
  } catch {
    return error;
  }
}

export function runGroup(r: Pick<ManagedRun, 'state'>): Exclude<RunFilter, 'all'> {
  switch (r.state) {
    case 'running': case 'cancelling': return 'active';
    case 'waiting': return 'waiting';
    case 'completed': return 'completed';
    case 'failed': return 'failed';
    default: return 'interrupted';
  }
}

const variantOf = (r: ManagedRun): 'default' | 'primary' | 'success' | 'warning' | 'destructive' | 'outline' =>
  r.state === 'failed' ? 'destructive' : r.state === 'waiting' ? 'warning' : r.state === 'completed' ? 'success' : isActiveRun(r) ? 'primary' : 'outline';

function since(iso: string, now: number): string {
  const s = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  if (s < 60) return `${s} s`;
  if (s < 3600) return `${Math.floor(s / 60)} min`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} min`;
  return `${Math.floor(s / 86400)} d`;
}

export function RunsScreen() {
  const byFolder = useRuns((s) => s.byFolder);
  const projects = useRuntime((s) => s.projects);
  const folders = useConversations((s) => s.folders);
  const [filter, setFilter] = useState<RunFilter>('all');
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now());

  useEffect(() => {
    void useRuns.getState().refreshAll();
    const t = setInterval(() => {
      setNow(Date.now());
      void useRuns.getState().refreshAll();
    }, 2000);
    return () => clearInterval(t);
  }, []);

  const rows = useMemo(() => Object.entries(byFolder).flatMap(([folder, f]) => f.runs.map((run) => ({ folder, run }))).sort((a, b) => Date.parse(b.run.created) - Date.parse(a.run.created)), [byFolder]);
  const counts = useMemo(() => {
    const c: Record<RunFilter, number> = { all: rows.length, active: 0, waiting: 0, completed: 0, failed: 0, interrupted: 0 };
    for (const r of rows) c[runGroup(r.run)]++;
    return c;
  }, [rows]);
  const shown = filter === 'all' ? rows : rows.filter((r) => runGroup(r.run) === filter);
  const managedFolders = Object.keys(byFolder);
  const errors = Object.entries(byFolder).filter(([, f]) => f.error);

  const title = (folder: string, r: ManagedRun) =>
    folders[folder]?.chats[r.sessionId]?.title || folders[folder]?.sessions.find((s) => s.id === r.sessionId)?.title || r.title || `Chat ${r.sessionId.slice(0, 8)}`;

  const open = (folder: string, r: ManagedRun) => {
    useConversations.getState().select({ folder, sessionId: r.sessionId });
    useAgents.getState().setView('chats');
  };
  const stop = async (folder: string, r: ManagedRun) => {
    setBusy(r.id);
    setProblem(null);
    try {
      await useRuns.getState().cancel(folder, r.id);
    } catch (e) {
      setProblem(errText(e));
    } finally {
      setBusy(null);
    }
  };

  if (!managedFolders.length) {
    const anyRunning = Object.values(projects).some((p) => p.state === 'running');
    return (
      <EmptyState icon={<ListChecks />} title="No background service">
        {anyRunning ? 'Runs are listed here when agents run in the background service. Turn it on in Settings, under “Background service”.' : 'No folder runtime is running.'}
      </EmptyState>
    );
  }

  return (
    <div className="flex h-full flex-col gap-3 overflow-auto p-4" aria-label="Runs">
      <div className="flex items-center gap-2">
        <ListChecks className="size-4 text-muted-foreground" />
        <h2 className="text-[15px] font-semibold">Runs</h2>
        <span className="text-xs text-muted-foreground">Agents keep running in the background service when this window is closed.</span>
      </div>
      <div className="flex flex-wrap gap-1" role="tablist" aria-label="Filter runs">
        {(['all', 'active', 'waiting', 'completed', 'failed', 'interrupted'] as const).map((f) => (
          <Button key={f} size="sm" role="tab" aria-selected={filter === f} variant={filter === f ? 'secondary' : 'ghost'} onClick={() => setFilter(f)}>
            {f === 'all' ? 'All' : f === 'active' ? 'Active' : f === 'waiting' ? 'Waiting' : f === 'completed' ? 'Completed' : f === 'failed' ? 'Failed' : 'Interrupted / stopped'} ({counts[f]})
          </Button>
        ))}
      </div>
      {errors.map(([folder, f]) => <div key={folder} role="alert" className="rounded bg-destructive/10 px-2 py-1 text-xs text-destructive">{basename(folder) || folder}: {f.error}</div>)}
      {problem ? <div role="alert" className="rounded bg-destructive/10 px-2 py-1 text-xs text-destructive">{problem}</div> : null}
      {shown.length === 0 ? <p className="text-xs text-muted-foreground">No runs here.</p> : (
        <ul className="flex flex-col divide-y rounded border">
          {shown.map(({ folder, run }) => (
            <li key={run.id} className="flex items-start gap-3 px-3 py-2" data-run={run.id} data-state={run.state}>
              <Badge variant={variantOf(run)} className="mt-0.5 shrink-0">{LABEL[run.state]}</Badge>
              <div className="min-w-0 flex-1">
                <div className="truncate text-[13px] font-medium">{title(folder, run)}</div>
                <div className="text-xs text-muted-foreground">
                  {basename(folder) || folder} · {run.agentName ? `${run.agentId}/${run.agentName}` : run.agentId} · started {since(run.created, now)} ago
                  {run.ended ? ` · took ${since(run.created, Date.parse(run.ended))}` : ''}
                </div>
                {run.state === 'waiting' && run.waiting ? <div className="text-xs">Waits for {WAITING[run.waiting] ?? run.waiting}. Open the chat to answer.</div> : null}
                {run.error && !isActiveRun(run) ? <div className="line-clamp-3 whitespace-pre-line text-xs text-muted-foreground" title={runErrorText(run.error)}>{runErrorText(run.error)}</div> : null}
              </div>
              <div className="flex shrink-0 gap-1">
                <Button size="sm" variant="outline" onClick={() => open(folder, run)}>Open chat</Button>
                {isActiveRun(run) && run.state !== 'cancelling' ? (
                  <Button size="sm" variant="ghost" aria-label="Stop run" disabled={busy === run.id} onClick={() => void stop(folder, run)}><Square /> Stop</Button>
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
