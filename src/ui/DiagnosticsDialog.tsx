// Logs and doctor (roadmap 0.5 milestone 9): the last lines of docker-agent-desktop.log and of a folder runtime's
// runtime.log with a problems filter and Copy (secrets redacted as in "Copy diagnostics"), and
// `docker-agent doctor` run through `docker-agent-desktop-bridge doctor` in the folder runtime's environment.
// Opened from the About dialog and from a folder's menu.
import { ClipboardCopy, RefreshCw, Stethoscope } from 'lucide-react';
import { useEffect, useState } from 'react';
import { create } from 'zustand';
import { redactText } from '../client/errors/redact.ts';
import { log } from '../log.ts';
import { copyText } from '../platform/clipboard.ts';
import { hostPid } from '../platform/env.ts';
import { exists, readText } from '../platform/fs.ts';
import { basename, join } from '../platform/paths.ts';
import { effectiveDefault } from '../runtime/agent-files.ts';
import { engineRun, runDoctor } from '../runtime/agent-ops.ts';
import { logLines } from '../runtime/diagnostics.ts';
import { browserHome, desktopHome } from '../runtime/computer-use.ts';
import { engineEnv, engineSetup } from '../runtime/engine-config.ts';
import { pinnedToolPath } from '../provision/tools.ts';
import { stagedAgentsDir } from '../runtime/staging.ts';
import { useAgents } from '../stores/agents.ts';
import { errText } from '../stores/conversations.ts';
import { useRuntime } from '../stores/runtime.ts';
import { useSettings } from '../stores/settings.ts';
import { useToasts } from '../stores/toasts.ts';
import { Button } from './kit/button.tsx';
import { Dialog, DialogContent, DialogTitle } from './kit/dialog.tsx';
import { Select, Spinner, Tabs, TabsContent, TabsList, TabsTrigger } from './kit/misc.tsx';

type Tab = 'logs' | 'doctor';
export const useDiagnostics = create<{ open: boolean; folder: string | null; tab: Tab; appLog: boolean }>(() => ({ open: false, folder: null, tab: 'logs', appLog: false }));

/**
 * Opens the dialog. From a folder's menu: that folder's runtime log and doctor. From About
 * (`appLog`): docker-agent-desktop.log first, the focused folder for the doctor.
 */
export function openDiagnostics(folder: string | null, tab: Tab = 'logs', appLog = false) {
  useDiagnostics.setState({ open: true, folder: folder ?? useRuntime.getState().folder, tab, appLog });
}

/** docker-agent-desktop.log in the install folder; NL_PATH is relative ('.') under `neu run`. */
export const appLogPath = () => {
  const dir = /^([a-zA-Z]:[\\/]|\/)/.test(window.NL_PATH) ? window.NL_PATH : window.NL_PATH === '.' ? window.NL_CWD : join(window.NL_CWD, window.NL_PATH);
  // "/./" appears when Docker Agent was started by a relative path; docker-agent-desktop-bridge open wants a clean path.
  const clean = dir.replace(/[\\/]\.(?=[\\/]|$)/g, '').replace(/\//g, window.NL_OS === 'Windows' ? '\\' : '/').replace(/[\\/]+$/, '');
  return join(clean, 'docker-agent-desktop.log');
};

const APP = 'app';

async function readLog(path: string): Promise<string | null> {
  return (await exists(path)) ? await readText(path) : null;
}

function LogsTab({ folder, appLog }: { folder: string | null; appLog: boolean }) {
  const folders = useSettings((s) => s.settings.workspace.folders);
  const projects = useRuntime((s) => s.projects);
  const [source, setSource] = useState<string>(appLog ? APP : (folder ?? APP));
  const [problemsOnly, setProblemsOnly] = useState(false);
  const [text, setText] = useState<string | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [n, setN] = useState(0);
  const path = source === APP ? appLogPath() : projects[source]?.projectDir ? join(projects[source]!.projectDir!, 'runtime.log') : null;
  useEffect(() => {
    let stop = false;
    setText(undefined);
    setError(null);
    if (!path) {
      setText(null);
      return;
    }
    readLog(path).then(
      (t) => !stop && setText(t),
      (e) => !stop && setError(errText(e)),
    );
    return () => {
      stop = true;
    };
  }, [path, n]);
  const lines = text ? logLines(text, { n: 500, problemsOnly, redact: redactText }) : [];
  const copy = async () => {
    await copyText(lines.join('\n') + '\n');
    await log(`diagnostics: copied ${source === APP ? 'docker-agent-desktop.log' : 'runtime.log'} lines`);
    useToasts.getState().push({ level: 'success', title: `Copied ${lines.length} lines`, body: 'Secrets are redacted.' });
  };
  const options = [{ value: APP, label: 'Docker Agent (docker-agent-desktop.log)' }, ...folders.map((f) => ({ value: f, label: `Runtime of ${basename(f) || f}` }))];
  return (
    <div className="flex min-h-0 flex-col gap-2 text-xs">
      <div className="flex flex-wrap items-center gap-2">
        <Select value={source} onValueChange={setSource} options={options} ariaLabel="Log" className="w-56" />
        <label className="flex items-center gap-1.5">
          <input type="checkbox" className="accent-primary" checked={problemsOnly} onChange={(e) => setProblemsOnly(e.target.checked)} aria-label="Only problems" />
          Only problems
        </label>
        <Button size="sm" variant="ghost" aria-label="Read the log again" onClick={() => setN(n + 1)}>
          <RefreshCw />
        </Button>
        <Button size="sm" variant="outline" className="ml-auto" disabled={!lines.length} onClick={() => void copy()}>
          <ClipboardCopy /> Copy
        </Button>
      </div>
      {path ? <div className="break-all font-mono text-[11px] text-muted-foreground" aria-label="Log file">{path}</div> : null}
      {source !== APP ? (
        <div className="text-[11px] text-muted-foreground">
          docker-agent runs without <span className="font-mono">--debug</span>, so this log holds only its start messages, warnings and crashes; the chat itself is not logged here.
        </div>
      ) : null}
      <pre aria-label="Log lines" className="max-h-[50vh] min-h-32 overflow-auto whitespace-pre-wrap break-all rounded-md border bg-code p-2 font-mono text-[11px]">
        {error
          ? `Could not read the log: ${error}`
          : text === undefined
            ? 'Reading…'
            : text === null
              ? source === APP
                ? 'There is no docker-agent-desktop.log yet.'
                : 'This folder has no runtime log yet (its runtime has not run).'
              : lines.length
                ? lines.join('\n')
                : problemsOnly
                  ? 'No problems in the last 500 lines.'
                  : 'The log is empty.'}
      </pre>
      <div className="text-[11px] text-muted-foreground">The last 500 lines; secrets are redacted.</div>
    </div>
  );
}

function DoctorTab({ folder: initial }: { folder: string | null }) {
  const folders = useSettings((s) => s.settings.workspace.folders);
  const [folder, setFolder] = useState<string | null>(initial ?? folders[0] ?? null);
  const project = useRuntime((s) => (folder ? s.projects[folder] : undefined));
  const folderDefault = useAgents((s) => (folder ? s.folderDefaults[folder] : undefined) ?? null);
  const globalDefault = useSettings((s) => s.settings.defaultAgent);
  const names = (project?.agents ?? []).map((a) => a.name);
  const agent = names.length ? effectiveDefault(folderDefault, globalDefault, names) : null;
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ output: string; stderr: string; code: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const run = async () => {
    const app = useAgents.getState().app;
    if (!app || !folder) return;
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      const settings = useSettings.getState().settings;
      // The folder's default agent as staged for its runtime: docker-agent checks what it needs too.
      const file = agent && project?.projectDir ? join(stagedAgentsDir(project.projectDir, hostPid()), `${agent}.yaml`) : '';
      const r = await runDoctor(app.bridge, { ...(await engineRun(app.home, app.runtime, engineEnv(app.home, engineSetup(settings)), folder)), file: file && (await exists(file)) ? file : '', computer: {
        agentBrowser: pinnedToolPath(app.home, 'agent-browser'), agentDesktop: pinnedToolPath(app.home, 'agent-desktop'),
        browserHome: browserHome(app.home), desktopHome: desktopHome(app.home),
      } });
      setResult(r);
      await log(`diagnostics: doctor ran for ${folder} exit=${r.code}`);
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  };
  const text = result ? `${result.output.trimEnd()}${result.code !== 0 && result.stderr.trim() ? `\n\n${result.stderr.trim()}` : ''}` : '';
  const copy = async () => {
    await copyText(redactText(text) + '\n');
    useToasts.getState().push({ level: 'success', title: 'Doctor report copied', body: 'docker-agent never prints key values.' });
  };
  return (
    <div className="flex min-h-0 min-w-0 flex-col gap-2 text-xs">
      <p className="text-muted-foreground">
        <span className="font-mono">docker-agent doctor</span> checks which providers have keys (from Docker Agent's key file; values are never shown), whether Docker Model
        Runner answers, which model "auto" picks{agent ? `, and what the agent ${agent} needs` : ''}.
      </p>
      <div className="flex flex-wrap items-center gap-2">
        {folders.length > 1 ? (
          <Select value={folder ?? undefined} onValueChange={(f) => { setFolder(f); setResult(null); }} options={folders.map((f) => ({ value: f, label: basename(f) || f }))} ariaLabel="Folder" className="w-48" />
        ) : null}
        <Button size="sm" onClick={() => void run()} disabled={busy || !folder}>
          {busy ? <Spinner /> : <Stethoscope />} Run doctor
        </Button>
        {result ? (
          <span role="status" className={result.code === 0 ? 'text-success' : 'text-warning'}>
            {result.code === 0 ? 'No issues found.' : 'Issues found (see the end of the report).'}
          </span>
        ) : null}
        <Button size="sm" variant="outline" className="ml-auto" disabled={!result} onClick={() => void copy()}>
          <ClipboardCopy /> Copy
        </Button>
      </div>
      {error ? <div role="alert" className="rounded-md bg-destructive/10 px-2 py-1 text-destructive">{error}</div> : null}
      {result ? (
        <pre aria-label="Doctor report" className="max-h-[50vh] overflow-auto whitespace-pre rounded-md border bg-code p-2 font-mono text-[11px]">
          {text}
        </pre>
      ) : null}
    </div>
  );
}

export function DiagnosticsDialog() {
  const { open, folder, tab, appLog } = useDiagnostics();
  return (
    <Dialog open={open} onOpenChange={(o) => useDiagnostics.setState({ open: o })}>
      <DialogContent wide aria-describedby={undefined}>
        <DialogTitle>Logs and doctor</DialogTitle>
        <Tabs value={tab} onValueChange={(t) => useDiagnostics.setState({ tab: t as Tab })} className="flex min-h-0 min-w-0 flex-col gap-2">
          <TabsList>
            <TabsTrigger value="logs">Logs</TabsTrigger>
            <TabsTrigger value="doctor">Doctor</TabsTrigger>
          </TabsList>
          <TabsContent value="logs" className="min-w-0">{open ? <LogsTab key={`${folder}|${appLog}`} folder={folder} appLog={appLog} /> : null}</TabsContent>
          <TabsContent value="doctor" className="min-w-0">{open ? <DoctorTab key={folder ?? ''} folder={folder} /> : null}</TabsContent>
        </Tabs>
      </DialogContent>
    </Dialog>
  );
}
