// "Docker Agent <v> is available" (docs/DISTRIBUTION-PLAN.md): a small notice under the sidebar
// header, the dialog with the release notes and Update / Later / Skip this version, and the Updates
// part of the About dialog (switch, last check, Check now).
import { CircleArrowUp, RefreshCw } from 'lucide-react';
import { openUrl } from '../runtime/agent-ops.ts';
import { useAgents } from '../stores/agents.ts';
import { useUpdates } from '../stores/updates.ts';
import { Button } from './kit/button.tsx';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from './kit/dialog.tsx';
import { Spinner, Switch } from './kit/misc.tsx';
import { Markdown } from './Markdown.tsx';

const INSTALL_COMMAND_LINUX = 'curl -fsSL https://github.com/bigbatmanorg/docker-agent-desktop/releases/latest/download/install.sh | sh';
const INSTALL_COMMAND_WINDOWS = 'irm https://github.com/bigbatmanorg/docker-agent-desktop/releases/latest/download/install.ps1 | iex';

function open(url: string) {
  const app = useAgents.getState().app;
  if (app && /^https:\/\//.test(url)) void openUrl(app.bridge, url);
}

export function UpdateNotice() {
  const available = useUpdates((s) => s.available);
  if (!available) return null;
  return (
    <button
      type="button"
      className="flex items-center gap-1.5 rounded-md bg-primary/10 px-2 py-1 text-left text-xs text-primary hover:bg-primary/15"
      onClick={() => useUpdates.getState().openDialog()}
    >
      <CircleArrowUp className="size-3.5 shrink-0" />
      <span className="truncate">Docker Agent {available.version} is available</span>
    </button>
  );
}

export function UpdateDialog() {
  const { available, dialogOpen, applying, installable, deps } = useUpdates();
  if (!available) return null;
  const busy = applying?.phase === 'working' || applying?.phase === 'ready';
  const windows = deps?.windows ?? false;
  return (
    <Dialog open={dialogOpen} onOpenChange={(o) => (o ? useUpdates.getState().openDialog() : useUpdates.getState().closeDialog())}>
      <DialogContent wide>
        <DialogTitle>Docker Agent {available.version} is available</DialogTitle>
        <DialogDescription>
          You have {deps?.current ?? 'an older version'}. Your settings, keys and chats are kept. Runs in the background service keep going.
        </DialogDescription>
        <div className="max-h-[45vh] overflow-auto rounded border p-3 text-sm" aria-label="Release notes">
          {available.notes ? <Markdown text={available.notes} onLink={open} /> : <span className="text-muted-foreground">No release notes.</span>}
        </div>
        {applying ? (
          <div role={applying.phase === 'failed' ? 'alert' : 'status'} className={applying.phase === 'failed' ? 'rounded bg-destructive/10 px-2 py-1 text-xs text-destructive' : 'flex items-center gap-2 text-xs text-muted-foreground'}>
            {applying.phase === 'failed' ? `Update failed: ${applying.message}` : (<><Spinner />{applying.message}</>)}
          </div>
        ) : null}
        {!installable ? (
          <div className="text-xs text-muted-foreground">
            This copy was not installed by the Docker Agent installer, so it cannot update itself. Close Docker Agent and run:
            <pre className="mt-1 select-all whitespace-pre-wrap break-all rounded bg-muted p-2 font-mono">{windows ? INSTALL_COMMAND_WINDOWS : INSTALL_COMMAND_LINUX}</pre>
          </div>
        ) : null}
        <DialogFooter>
          {available.url ? (
            <Button variant="ghost" size="sm" onClick={() => open(available.url!)}>Release page</Button>
          ) : null}
          <Button variant="ghost" size="sm" disabled={busy} onClick={() => void useUpdates.getState().skip()}>Skip this version</Button>
          <Button variant="outline" size="sm" disabled={busy} onClick={() => useUpdates.getState().closeDialog()}>Later</Button>
          {installable ? (
            <Button size="sm" disabled={busy} onClick={() => void useUpdates.getState().apply()}>
              {applying?.phase === 'failed' ? 'Try again' : 'Update and restart'}
            </Button>
          ) : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

const when = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString();
};

/** The Updates part of About: switch, last check, Check now. */
export function UpdateSettings({ checkOn }: { checkOn: boolean }) {
  const { info, available, checking, deps } = useUpdates();
  let status: string;
  if (!checkOn) status = 'Update check is off.';
  else if (checking) status = 'Checking…';
  else if (!info) status = 'Not checked yet.';
  else if (info.lastError) status = `Last check ${when(info.checkedAt)} failed: ${info.lastError}`;
  else if (available) status = `Version ${available.version} is available (checked ${when(info.checkedAt)}).`;
  else status = `Up to date (checked ${when(info.checkedAt)}${info.by === 'service' ? ' by the background service' : ''}).`;
  return (
    <div className="mt-3 border-t pt-3" aria-label="Updates">
      <div className="flex items-center gap-2 text-xs">
        <Switch id="update-check" checked={checkOn} disabled={!deps} onCheckedChange={(on) => void useUpdates.getState().setCheck(on)} aria-label="Check for updates" />
        <label htmlFor="update-check" className="flex-1">Check for updates (at start, or once a day by the background service)</label>
        <Button size="sm" variant="outline" disabled={!deps || checking} onClick={() => void useUpdates.getState().checkNow()}>
          <RefreshCw /> Check now
        </Button>
      </div>
      <div className="mt-1 text-xs text-muted-foreground" role="status">{status}</div>
      {available ? (
        <Button className="mt-2" size="sm" onClick={() => useUpdates.getState().openDialog()}>
          <CircleArrowUp /> Update to {available.version}…
        </Button>
      ) : null}
    </div>
  );
}
