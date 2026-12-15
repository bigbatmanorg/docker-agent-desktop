// Settings and first setup: one Docker Agent for this app and the command line (src/provision/cli.ts).
import { SquareTerminal } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { CliStatus } from '../../provision/cli.ts';
import { errText } from '../../stores/conversations.ts';
import { useSettings } from '../../stores/settings.ts';
import { SettingsSection, Switch } from '../kit/misc.tsx';

export interface CliShareProps {
  status(): Promise<{ on: boolean } & Partial<CliStatus>>;
  onSave(on: boolean): Promise<void>;
}

export function CliShare({ status, onSave }: CliShareProps) {
  const chosen = useSettings((s) => s.settings.cliShare);
  const cliConfig = useSettings((s) => s.settings.cliConfig);
  const [st, setSt] = useState<({ on: boolean } & Partial<CliStatus>) | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    status().then((x) => live && setSt(x), (e) => live && setError(errText(e)));
    return () => { live = false; };
  }, [status, chosen]);

  const toggle = async (v: boolean) => {
    setBusy(true);
    setError(null);
    try {
      await onSave(v);
      setSt(await status());
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  };

  const on = st?.on ?? false;
  return (
    <SettingsSection icon={<SquareTerminal />} title="Docker Agent on the command line">
      <label className="flex items-start gap-3 text-[13px]">
        <Switch checked={on} disabled={busy || !st} onCheckedChange={(v) => void toggle(v)} aria-label="Set up the command line too" />
        <span>
          Set up the command line too
          <span className="block text-xs text-muted-foreground">
            The app and the terminal use one docker-agent, and your providers, API keys, default model and agents are copied to <code className="break-all">{st?.configDir || '~/.config/cagent'}</code>. What you set up there yourself is never changed. Turning this off stops the updates and keeps what is there; the app switches to its own docker-agent at the next start.
          </span>
        </span>
      </label>
      {on && st?.version ? <p className="text-xs text-muted-foreground">Program: <code className="break-all">{st.program ?? "the app's own copy"}</code> ({st.version})</p> : null}
      {on && st?.agents?.length ? (
        <p className="text-xs text-muted-foreground">In a project folder: <code>docker agent run {st.agents.includes('team') ? 'team' : st.agents[0]}</code>. Agents: {st.agents.join(', ')}.</p>
      ) : null}
      {on && st?.kept?.length ? <p className="text-xs text-muted-foreground">Left as they are, because the command line has its own: {st.kept.join(', ')}.</p> : null}
      {on && cliConfig ? <p className="text-xs text-muted-foreground">Nothing is copied while the app uses the command line's configuration (below).</p> : null}
      {on && st?.note ? <p className="text-xs text-warning">{st.note}</p> : null}
      {error ? <p className="text-xs text-destructive" role="alert">{error}</p> : null}
    </SettingsSection>
  );
}
