// Settings, Background service (docs/COMPLETION.md P1): run agents in a per-folder service that
// keeps running when this window closes, see each folder's service, and stop one explicitly.
import { Server } from 'lucide-react';
import { useEffect, useState } from 'react';
import { isActiveRun } from '../../client/managed.ts';
import { basename } from '../../platform/paths.ts';
import { errText } from '../../stores/conversations.ts';
import { useRuns } from '../../stores/runs.ts';
import { useSettings } from '../../stores/settings.ts';
import { Button } from '../kit/button.tsx';
import { confirmAction } from '../kit/confirm.tsx';
import { SettingsSection, Switch } from '../kit/misc.tsx';

export function BackgroundService() {
  const managed = useSettings((s) => s.settings.execution.managed);
  const byFolder = useRuns((s) => s.byFolder);
  const actions = useRuns((s) => s.actions);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    void useRuns.getState().refreshAll();
  }, [managed]);

  const toggle = async (on: boolean) => {
    if (!actions) return;
    const open = Object.values(byFolder).reduce((n, f) => n + f.runs.filter(isActiveRun).length, 0);
    if (!on && open > 0 && !(await confirmAction({
      title: 'Stop the background service?',
      body: `${open} run(s) are still going in the background service. Turning it off stops the service and these runs; they are marked interrupted and are not run again.`,
      confirmLabel: 'Turn off and stop runs', destructive: true,
    }))) return;
    setBusy(true);
    setStatus(null);
    try {
      await actions.saveExecution(on);
      setStatus({ ok: true, text: on ? 'On. New turns run in the background service.' : 'Off. Turns run in this window again.' });
    } catch (e) {
      setStatus({ ok: false, text: errText(e) });
    } finally {
      setBusy(false);
    }
  };

  const stop = async (folder: string) => {
    if (!actions) return;
    const open = (byFolder[folder]?.runs ?? []).filter(isActiveRun).length;
    if (!(await confirmAction({
      title: 'Stop this background service?',
      body: `${folder}\n\n${open ? `${open} run(s) are still going; they are stopped and marked interrupted. ` : ''}The folder's runtime stops until you start it again.`,
      confirmLabel: 'Stop service', destructive: true,
    }))) return;
    setBusy(true);
    setStatus(null);
    try {
      await actions.stopService(folder);
      setStatus({ ok: true, text: `The service of ${basename(folder) || folder} stopped.` });
    } catch (e) {
      setStatus({ ok: false, text: errText(e) });
    } finally {
      setBusy(false);
    }
  };

  const services = Object.entries(byFolder).filter(([, f]) => f.service);
  return (
    <SettingsSection icon={<Server />} title="Background service">
      <label className="flex items-start gap-3 text-[13px]">
        <Switch checked={managed} disabled={busy || !actions} onCheckedChange={(v) => void toggle(v)} aria-label="Run agents in the background service" />
        <span>
          Run agents in the background service
          <span className="block text-xs text-muted-foreground">
            Each folder gets its own service on this computer (loopback only). Agents keep working when this window is closed; reopening the chat shows the run again. Approvals wait until you answer. Off by default while this is new.
          </span>
        </span>
      </label>
      {services.length ? (
        <ul className="flex flex-col gap-1 text-xs">
          {services.map(([folder, f]) => (
            <li key={folder} className="flex items-center gap-2">
              <span className="min-w-0 flex-1 truncate" title={folder}>
                {basename(folder) || folder}: running since {new Date(f.service!.started).toLocaleString()}, process {f.service!.pid}, {f.service!.activeRuns} open run(s)
              </span>
              <Button size="sm" variant="outline" disabled={busy} onClick={() => void stop(folder)}>Stop service</Button>
            </li>
          ))}
        </ul>
      ) : managed ? <p className="text-xs text-muted-foreground">No service runs yet; it starts with the folder's runtime.</p> : null}
      {status ? <p role="status" className={status.ok ? 'text-xs text-success' : 'text-xs text-destructive'}>{status.text}</p> : null}
    </SettingsSection>
  );
}
