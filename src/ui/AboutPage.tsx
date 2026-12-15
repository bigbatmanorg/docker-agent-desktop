// About and logs (roadmap 0.3 milestone 5): versions, where Docker Agent keeps its files and logs, "Open log
// folder" and "Copy diagnostics" (versions, system, last 50 log lines with secrets redacted).
import { ClipboardCopy, FileText, FolderOpen } from 'lucide-react';
import { appLogPath, openDiagnostics } from './DiagnosticsDialog.tsx';
import { useEffect, useState } from 'react';
import { log } from '../log.ts';
import { copyText } from '../platform/clipboard.ts';
import { exists, readText } from '../platform/fs.ts';
import { join } from '../platform/paths.ts';
import { redactText } from '../client/errors/redact.ts';
import { diagnosticsText, type AboutInfo } from '../runtime/about.ts';
import { helperVersion, openWithSystem } from '../runtime/agent-ops.ts';
import { RUNTIME_TAG } from '../provision/runtime.ts';
import { useAgents } from '../stores/agents.ts';
import { useConversations } from '../stores/conversations.ts';
import { useRuntime } from '../stores/runtime.ts';
import { useSettings } from '../stores/settings.ts';
import { UpdateSettings } from './UpdateNotice.tsx';
import { useToasts } from '../stores/toasts.ts';
import { Button } from './kit/button.tsx';


export async function collect(): Promise<AboutInfo> {
  const c = useAgents.getState().app;
  // The runtime log of the folder the window shows (the selected chat's folder).
  const folder = useConversations.getState().selected?.folder ?? useRuntime.getState().folder;
  const projectDir = folder ? useRuntime.getState().projects[folder]?.projectDir : undefined;
  return {
    app: window.NL_APPVERSION,
    helper: c ? await helperVersion(c.bridge) : 'not started',
    dockerAgent: c ? `${c.tag ?? RUNTIME_TAG} (${c.runtime})` : RUNTIME_TAG,
    neutralino: window.NL_VERSION,
    system: `${window.NL_OS} ${window.NL_ARCH}`,
    appHome: c?.home ?? 'unknown',
    appLog: appLogPath(),
    runtimeLog: projectDir ? join(projectDir, 'runtime.log') : null,
  };
}

/** Versions, paths and the last log lines (secrets removed); `extra` is appended redacted. */
export async function diagnosticsFor(info: AboutInfo, extra?: string): Promise<string> {
  const text = (await exists(info.appLog)) ? await readText(info.appLog).catch(() => '') : '';
  return diagnosticsText(info, text) + (extra ? `\n${redactText(extra)}\n` : '');
}

/** The About page (1.1 M1; a dialog before): versions, paths, logs, diagnostics and the update check. */
export function AboutPage() {
  const [info, setInfo] = useState<AboutInfo | null>(null);
  const checkOn = useSettings((s) => s.settings.updates.check);
  useEffect(() => {
    let live = true;
    void collect().then((i) => live && setInfo(i));
    return () => {
      live = false;
    };
  }, []);
  const openFolder = async (path: string) => {
    const c = useAgents.getState().app;
    if (!c) return;
    try {
      await openWithSystem(c.bridge, path);
      await log(`about: opened ${path}`);
    } catch (e) {
      useToasts.getState().push({ level: 'error', title: 'Could not open the folder', body: e instanceof Error ? e.message : String(e) });
    }
  };
  const copy = async () => {
    if (!info) return;
    await copyText(await diagnosticsFor(info));
    await log('about: diagnostics copied');
    useToasts.getState().push({ level: 'success', title: 'Diagnostics copied', body: 'Versions, paths and the last 50 log lines (secrets removed).' });
  };
  const rows: [string, string | null | undefined][] = info
    ? [['Docker Agent Desktop', info.app], ['Helper', info.helper], ['docker-agent', info.dockerAgent], ['Neutralino', info.neutralino], ['System', info.system], ['DOCKER_AGENT_DESKTOP_HOME', info.appHome], ['App log', info.appLog], ['Runtime log', info.runtimeLog]]
    : [];
  const dirOf = (p: string) => p.slice(0, Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\')));
  return (
    <div className="h-full overflow-y-auto" aria-label="About">
      <div className="mx-auto flex max-w-3xl flex-col gap-4 p-6">
        <h1 className="text-lg font-semibold">About Docker Agent</h1>
        {info ? (
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs" aria-label="Versions and paths">
            {rows.filter(([, v]) => v).map(([k, v]) => (
              <div key={k} className="contents">
                <dt className="text-muted-foreground">{k}</dt>
                <dd className="min-w-0 truncate font-mono" title={v ?? undefined}>{v}</dd>
              </div>
            ))}
          </dl>
        ) : (
          <div className="text-xs text-muted-foreground">Collecting…</div>
        )}
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="outline" disabled={!info} onClick={() => info && void openFolder(dirOf(info.appLog))}>
            <FolderOpen /> Open log folder
          </Button>
          {info?.runtimeLog ? (
            <Button size="sm" variant="outline" onClick={() => void openFolder(dirOf(info.runtimeLog!))}>
              <FolderOpen /> Open runtime log folder
            </Button>
          ) : null}
          <Button size="sm" variant="outline" onClick={() => openDiagnostics(useConversations.getState().selected?.folder ?? useRuntime.getState().folder, 'logs', true)}>
            <FileText /> Logs and doctor…
          </Button>
          <Button size="sm" disabled={!info} onClick={() => void copy()}>
            <ClipboardCopy /> Copy diagnostics
          </Button>
        </div>
        <UpdateSettings checkOn={checkOn} />
      </div>
    </div>
  );
}
