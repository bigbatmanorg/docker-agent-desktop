// About and logs (roadmap 0.3 milestone 5): versions, where Docker Agent keeps its files and logs, "Open log
// folder" and "Copy diagnostics" (versions, system, last 50 log lines with secrets redacted).
import { ClipboardCopy, FileText, FolderOpen, Info } from 'lucide-react';
import { appLogPath, openDiagnostics } from './DiagnosticsDialog.tsx';
import { useState } from 'react';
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
import { Dialog, DialogContent, DialogTitle } from './kit/dialog.tsx';


export async function collect(): Promise<AboutInfo> {
  const c = useAgents.getState().app;
  // The runtime log of the folder the window shows (the selected chat's folder).
  const folder = useConversations.getState().selected?.folder ?? useRuntime.getState().folder;
  const projectDir = folder ? useRuntime.getState().projects[folder]?.projectDir : undefined;
  return {
    app: window.NL_APPVERSION,
    helper: c ? await helperVersion(c.bridge) : 'not started',
    dockerAgent: RUNTIME_TAG,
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

export function AboutButton() {
  const [info, setInfo] = useState<AboutInfo | null>(null);
  const [open, setOpen] = useState(false);
  const checkOn = useSettings((s) => s.settings.updates.check);
  const show = async () => {
    setOpen(true);
    setInfo(await collect());
  };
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
    <>
      <Button size="icon-sm" variant="ghost" aria-label="About Docker Agent" title="About Docker Agent and logs" onClick={() => void show()}>
        <Info />
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogTitle>About Docker Agent</DialogTitle>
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
          <div className="mt-2 flex flex-wrap gap-2">
            <Button size="sm" variant="outline" disabled={!info} onClick={() => info && void openFolder(dirOf(info.appLog))}>
              <FolderOpen /> Open log folder
            </Button>
            {info?.runtimeLog ? (
              <Button size="sm" variant="outline" onClick={() => void openFolder(dirOf(info.runtimeLog!))}>
                <FolderOpen /> Open runtime log folder
              </Button>
            ) : null}
            <Button size="sm" variant="outline" onClick={() => { setOpen(false); openDiagnostics(useConversations.getState().selected?.folder ?? null, 'logs', true); }}>
              <FileText /> Logs and doctor…
            </Button>
            <Button size="sm" disabled={!info} onClick={() => void copy()}>
              <ClipboardCopy /> Copy diagnostics
            </Button>
          </div>
          <UpdateSettings checkOn={checkOn} />
        </DialogContent>
      </Dialog>
    </>
  );
}
