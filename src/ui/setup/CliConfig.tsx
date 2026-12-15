// Settings and first setup: use the Docker Agent CLI configuration (~/.config/cagent) instead of the
// providers set up in Docker Agent. With this on, the app only reads that folder to show what it holds; the
// other direction (the CLI gets the providers set up here) is CliShare.tsx.
import { Terminal } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { CliConfigInfo } from '../../runtime/cli-config.ts';
import { errText } from '../../stores/conversations.ts';
import { useSettings } from '../../stores/settings.ts';
import { SettingsSection, Switch } from '../kit/misc.tsx';

export interface CliConfigProps {
  info(): Promise<CliConfigInfo>;
  onSave(on: boolean): Promise<void>;
}

export function CliConfig({ info, onSave }: CliConfigProps) {
  const on = useSettings((s) => s.settings.cliConfig);
  const [cfg, setCfg] = useState<CliConfigInfo | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    let live = true;
    info().then((i) => live && setCfg(i), (e) => live && setReadError(errText(e)));
    return () => { live = false; };
  }, [info]);

  const toggle = async (v: boolean) => {
    setBusy(true);
    setStatus(null);
    try {
      await onSave(v);
      setStatus({ ok: true, text: v ? 'On. Runtimes use the Docker Agent CLI configuration.' : 'Off. Runtimes use the providers set up here.' });
    } catch (e) {
      setStatus({ ok: false, text: errText(e) });
    } finally {
      setBusy(false);
    }
  };

  // Hidden when there is nothing to share and it is not on (it can always be turned off).
  if (!on && cfg && !cfg.found) return null;
  return (
    <SettingsSection icon={<Terminal />} title="Docker Agent CLI configuration">
      <label className="flex items-start gap-3 text-[13px]">
        <Switch checked={on} disabled={busy || (!on && !cfg?.found)} onCheckedChange={(v) => void toggle(v)} aria-label="Use the Docker Agent CLI configuration" />
        <span>
          Use the Docker Agent CLI configuration
          <span className="block text-xs text-muted-foreground">
            docker-agent reads the providers, default model and .env of <code className="break-all">{cfg?.dir ?? '~/.config/cagent'}</code>, as the CLI does. While this is on, the app writes nothing there; docker-agent itself may, as the CLI would (for example sign-in tokens). Agents with <code>model: auto</code> use its default model; the providers set up here are not used while this is on.
          </span>
        </span>
      </label>
      {readError ? <p className="text-xs text-destructive">{readError}</p> : null}
      {cfg?.error ? <p className="text-xs text-destructive">{cfg.error}</p> : null}
      {cfg?.found ? (
        <p className="text-xs text-muted-foreground">
          Default model: {cfg.defaultModel ?? 'not set (agents need their own model)'}; providers: {cfg.providers.length ? cfg.providers.join(', ') : 'none'}; .env: {cfg.envFile ? 'present' : 'none'}.
        </p>
      ) : cfg && on ? <p className="text-xs text-destructive">No config.yaml in {cfg.dir}. Runtimes start with docker-agent's built-in defaults.</p> : null}
      {status ? <p role="status" className={status.ok ? 'text-xs text-success' : 'text-xs text-destructive'}>{status.text}</p> : null}
    </SettingsSection>
  );
}
