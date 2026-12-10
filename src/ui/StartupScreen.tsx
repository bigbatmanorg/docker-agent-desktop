import { FolderOpen, RefreshCw, Settings as Gear } from 'lucide-react';
import type { KeyChanges, ProviderSettings } from '../runtime/providers.ts';
import { useSettings } from '../stores/settings.ts';
import { useStartup } from '../stores/startup.ts';
import { Badge } from './kit/badge.tsx';
import { Button } from './kit/button.tsx';
import { Providers } from './setup/Providers.tsx';
import { CliConfig, type CliConfigProps } from './setup/CliConfig.tsx';

function mb(n: number): string {
  return (n / 1e6).toFixed(1);
}

export interface StartupScreenProps {
  version: string;
  onRetry(): void;
  onOpenFolder(): void;
  onOpenRecent(folder: string): void;
  onSaveProviders(next: ProviderSettings, keys: KeyChanges): Promise<void>;
  onReloadAgents(): void;
  onOpenSetup(): void;
  onCloseSetup(): void;
  cliConfig: CliConfigProps;
}

const sourceLabel = { 'built-in': 'built-in', global: 'global', project: 'project' } as const;

export function StartupScreen(props: StartupScreenProps) {
  const s = useStartup();
  const settings = useSettings((x) => x.settings);
  const pct = s.progress && s.progress.total > 0 ? Math.min(100, (100 * s.progress.received) / s.progress.total) : null;
  const showSetup = s.phase === 'provider' || (s.phase === 'running' && s.setupOpen);
  return (
    <main className="h-full overflow-auto">
     <div className="mx-auto flex min-h-full max-w-2xl flex-col justify-center gap-5 p-8">
      <header className="flex items-start justify-between">
        <div>
          <h1 className="text-2xl font-semibold">
            Docker Agent <span className="text-sm font-normal text-muted-foreground">v{props.version}</span>
          </h1>
          <p className="text-muted-foreground">Docker Agent Desktop</p>
        </div>
        {s.phase === 'running' && !s.setupOpen && (
          <Button variant="ghost" size="icon" aria-label="Settings" title="Settings" onClick={props.onOpenSetup}>
            <Gear />
          </Button>
        )}
      </header>

      {s.folder && s.phase !== 'folder' && (
        <section>
          <div className="text-xs uppercase tracking-wide text-muted-foreground">Folder</div>
          <code className="break-all">{s.folder}</code>
        </section>
      )}

      {s.phase === 'folder' && (
        <section className="flex flex-col items-start gap-3">
          {s.folderProblem && <p className="text-destructive">{s.folderProblem}</p>}
          <p>Choose the folder to work in.</p>
          <Button size="lg" onClick={props.onOpenFolder}>
            <FolderOpen /> Open folder…
          </Button>
          {s.recentFolders.length > 0 && (
            <div className="flex w-full flex-col gap-1">
              <div className="text-xs uppercase tracking-wide text-muted-foreground">Recent folders</div>
              {s.recentFolders.map((f) => (
                <button
                  key={f}
                  className="truncate rounded-md px-2 py-1 text-left font-mono text-xs hover:bg-accent"
                  title={f}
                  onClick={() => props.onOpenRecent(f)}
                >
                  {f}
                </button>
              ))}
            </div>
          )}
        </section>
      )}

      {(s.phase === 'provision' || s.phase === 'starting') && (
        <section className="flex flex-col gap-2" aria-live="polite">
          <p>{s.step}</p>
          {s.progress && (
            <>
              <div className="h-2 w-full overflow-hidden rounded bg-muted">
                <div className="h-full bg-primary transition-[width]" style={{ width: `${pct ?? 0}%` }} />
              </div>
              <p className="text-xs text-muted-foreground">
                {mb(s.progress.received)} MB{s.progress.total ? ` of ${mb(s.progress.total)} MB` : ''}
              </p>
            </>
          )}
        </section>
      )}

      {showSetup && (
        <>
        {s.phase === 'provider' && <CliConfig {...props.cliConfig} />}
        <Providers
          settings={settings}
          savedKeys={s.savedKeys}
          onSave={props.onSaveProviders}
          {...(s.phase === 'running' ? { onCancel: props.onCloseSetup } : {})}
        />
        </>
      )}

      {s.phase === 'error' && (
        <section className="flex flex-col items-start gap-3 rounded-md border border-destructive/50 p-4">
          <p className="font-medium text-destructive">Start-up failed</p>
          <pre className="max-h-64 w-full overflow-auto whitespace-pre-wrap text-xs">{s.error}</pre>
          <Button onClick={props.onRetry}>Retry</Button>
        </section>
      )}

      {s.phase === 'running' && !s.setupOpen && (
        <section className="flex flex-col gap-2">
          <div className="flex items-center justify-between">
            <p className="font-medium text-success">Runtime ready · docker-agent {s.tag}</p>
            <Button variant="outline" size="sm" onClick={props.onReloadAgents}>
              <RefreshCw /> Reload agents
            </Button>
          </div>
          <div className="text-xs uppercase tracking-wide text-muted-foreground">Agents</div>
          <ul className="flex flex-col gap-1">
            {s.agents.map((a) => (
              <li key={a.name} className="rounded-md border border-border p-2">
                <div className="flex items-center gap-2 font-medium">
                  {a.name} <Badge variant={a.source === 'built-in' ? 'default' : 'primary'}>{sourceLabel[a.source]}</Badge>
                </div>
                <div className="text-muted-foreground">{a.description}</div>
              </li>
            ))}
          </ul>
        </section>
      )}

     </div>
    </main>
  );
}
