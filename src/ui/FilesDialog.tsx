// File browser and diff viewer (roadmap 0.5 milestone 10), read-only. "Files": a lazy tree of a
// workspace folder (dot names and git-ignored entries hidden unless asked for) and a preview of
// text with highlighting, Markdown through the sanitized renderer, and images. "Changes": the
// folder's uncommitted changes (as in the chat header) and the diff of one file through
// `docker-agent-desktop-bridge git` "diff". Opening a file or folder goes through `docker-agent-desktop-bridge open` with the folder
// as its root, which refuses programs and scripts.
import { ChevronDown, ChevronRight, ExternalLink, File, FileDiff, Folder, FolderOpen, RefreshCw } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { create } from 'zustand';
import { log } from '../log.ts';
import { fileSize, list, readBytes, type Entry } from '../platform/fs.ts';
import { basename, dirname } from '../platform/paths.ts';
import { gitDiff, gitIgnored, openInFolder } from '../runtime/agent-ops.ts';
import {
  bytesToBase64, compareEntries, decodeText, formatBytes, HIGHLIGHT_MAX, highlightLang, IMAGE_MAX, ignoredMatcher, imageMime, isBinary,
  isHiddenName, MAX_ENTRIES, parseDiff, previewKind, relPath, TEXT_MAX,
} from '../runtime/files.ts';
import type { ChangedFile } from '../runtime/git-changes.ts';
import { useAgents } from '../stores/agents.ts';
import { errText, useConversations } from '../stores/conversations.ts';
import { useToasts } from '../stores/toasts.ts';
import { Button } from './kit/button.tsx';
import { confirmAction } from './kit/confirm.tsx';
import { Dialog, DialogContent, DialogTitle } from './kit/dialog.tsx';
import { Spinner, Tabs, TabsContent, TabsList, TabsTrigger } from './kit/misc.tsx';
import { openLink } from './links.tsx';
import { CodeBlock, Markdown } from './Markdown.tsx';

type Tab = 'files' | 'changes';
export const useFiles = create<{ open: boolean; folder: string | null; tab: Tab; change: string | null }>(() => ({ open: false, folder: null, tab: 'files', change: null }));

/** Opens the dialog on a folder's files, or on its changes with one file's diff. */
export function openFiles(folder: string, opts: { tab?: Tab; change?: string } = {}) {
  useFiles.setState({ open: true, folder, tab: opts.tab ?? (opts.change ? 'changes' : 'files'), change: opts.change ?? null });
}

async function openPath(root: string, path: string, isDir: boolean) {
  const bridge = useAgents.getState().app?.bridge;
  if (!bridge) return;
  if (!isDir) {
    const ok = await confirmAction({
      title: `Open ${basename(path)}?`,
      body: (
        <>
          <p className="break-all font-mono">{path}</p>
          <p className="mt-1">It opens in the program your system uses for this file type. Docker Agent refuses programs and scripts.</p>
        </>
      ),
      confirmLabel: 'Open',
    });
    if (!ok) return;
  }
  try {
    await openInFolder(bridge, path, root);
    await log(`files: opened ${isDir ? 'a folder' : 'a file'} in ${root}`);
  } catch (e) {
    useToasts.getState().push({ level: 'error', title: isDir ? 'Could not open the folder' : 'Could not open the file', body: errText(e) });
  }
}

type Kids = Record<string, Entry[] | { error: string }>;

function FilesTab({ root }: { root: string }) {
  const [showAll, setShowAll] = useState(false);
  const [ignored, setIgnored] = useState<string[] | null>(null);
  const [kids, setKids] = useState<Kids>({});
  const [expanded, setExpanded] = useState<Set<string>>(new Set([root]));
  const [selected, setSelected] = useState<string | null>(null);
  const load = useCallback(async (dir: string) => {
    try {
      const entries = (await list(dir)).sort(compareEntries);
      setKids((k) => ({ ...k, [dir]: entries }));
    } catch (e) {
      setKids((k) => ({ ...k, [dir]: { error: errText(e) } }));
    }
  }, []);
  useEffect(() => {
    void load(root);
    const bridge = useAgents.getState().app?.bridge;
    if (bridge) gitIgnored(bridge, root).then(setIgnored, (e) => void log(`files: ignored list failed: ${errText(e)}`));
  }, [root, load]);
  const isIgnored = useMemo(() => ignoredMatcher(ignored), [ignored]);
  const toggle = (dir: string) => {
    const next = new Set(expanded);
    if (next.has(dir)) next.delete(dir);
    else {
      next.add(dir);
      if (!kids[dir]) void load(dir);
    }
    setExpanded(next);
  };
  const refresh = () => {
    setKids({});
    for (const d of expanded) void load(d);
  };
  const rows: React.ReactNode[] = [];
  const walk = (dir: string, depth: number) => {
    const k = kids[dir];
    if (!k) {
      rows.push(<div key={`${dir}|loading`} style={{ paddingLeft: depth * 12 + 20 }} className="py-0.5 text-muted-foreground">Reading…</div>);
      return;
    }
    if ('error' in k) {
      rows.push(<div key={`${dir}|error`} style={{ paddingLeft: depth * 12 + 20 }} className="py-0.5 text-destructive">{k.error}</div>);
      return;
    }
    const shown = k.filter((e) => {
      if (showAll) return true;
      if (isHiddenName(e.name)) return false;
      const rel = relPath(root, e.path);
      return rel === null || !isIgnored(rel, e.isDirectory);
    });
    for (const e of shown.slice(0, MAX_ENTRIES)) {
      const open = expanded.has(e.path);
      const rel = relPath(root, e.path);
      const dim = isHiddenName(e.name) || (rel !== null && isIgnored(rel, e.isDirectory));
      rows.push(
        <button
          key={e.path}
          role="treeitem"
          aria-label={e.name}
          aria-expanded={e.isDirectory ? open : undefined}
          aria-selected={selected === e.path}
          style={{ paddingLeft: depth * 12 + 4 }}
          className={`flex w-full items-center gap-1 rounded py-0.5 pr-1 text-left hover:bg-accent ${selected === e.path ? 'bg-accent' : ''} ${dim ? 'text-muted-foreground' : ''}`}
          onClick={() => (e.isDirectory ? toggle(e.path) : setSelected(e.path))}
        >
          {e.isDirectory ? open ? <ChevronDown className="size-3 shrink-0" /> : <ChevronRight className="size-3 shrink-0" /> : <span className="w-3 shrink-0" />}
          {e.isDirectory ? <Folder className="size-3.5 shrink-0 text-muted-foreground" /> : <File className="size-3.5 shrink-0 text-muted-foreground" />}
          <span className="truncate">{e.name}</span>
        </button>,
      );
      if (e.isDirectory && open) walk(e.path, depth + 1);
    }
    if (shown.length > MAX_ENTRIES) rows.push(<div key={`${dir}|more`} style={{ paddingLeft: depth * 12 + 20 }} className="py-0.5 text-muted-foreground">{shown.length - MAX_ENTRIES} more not shown</div>);
    if (!shown.length) rows.push(<div key={`${dir}|empty`} style={{ paddingLeft: depth * 12 + 20 }} className="py-0.5 text-muted-foreground">Empty</div>);
  };
  walk(root, 0);
  return (
    <div className="flex h-[65vh] min-h-0 min-w-0 gap-2 text-xs">
      <div className="flex w-60 shrink-0 flex-col gap-1 max-md:w-40">
        <div className="flex items-center gap-1">
          <label className="flex min-w-0 flex-1 items-center gap-1.5">
            <input type="checkbox" className="accent-primary" checked={showAll} onChange={(e) => setShowAll(e.target.checked)} aria-label="Show hidden and ignored" />
            <span className="truncate">Hidden and ignored</span>
          </label>
          <Button size="sm" variant="ghost" aria-label="Read the folder again" onClick={refresh}>
            <RefreshCw />
          </Button>
        </div>
        <div role="tree" aria-label="Folder tree" className="min-h-0 flex-1 overflow-auto rounded-md border p-1">
          {rows}
        </div>
      </div>
      <div className="min-w-0 flex-1 overflow-hidden rounded-md border">
        {selected ? <Preview key={selected} root={root} path={selected} /> : <div className="p-3 text-muted-foreground">Choose a file to see it here. Nothing in this view changes files.</div>}
      </div>
    </div>
  );
}

type Loaded =
  | { kind: 'image'; size: number; url: string }
  | { kind: 'text' | 'markdown'; size: number; text: string; crlf: boolean }
  | { kind: 'binary' | 'large'; size: number };

async function loadPreview(path: string): Promise<Loaded> {
  const size = await fileSize(path);
  const kind = previewKind(basename(path));
  if (kind === 'image') {
    if (size > IMAGE_MAX) return { kind: 'large', size };
    const bytes = await readBytes(path, IMAGE_MAX);
    return { kind: 'image', size, url: `data:${imageMime(basename(path))};base64,${bytesToBase64(bytes)}` };
  }
  if (size > TEXT_MAX) return { kind: 'large', size };
  const bytes = await readBytes(path, TEXT_MAX);
  if (isBinary(bytes)) return { kind: 'binary', size };
  return { kind, size, ...decodeText(bytes) };
}

function Preview({ root, path }: { root: string; path: string }) {
  const [f, setF] = useState<Loaded | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let stop = false;
    loadPreview(path).then(
      (x) => !stop && setF(x),
      (e) => !stop && setError(errText(e)),
    );
    return () => {
      stop = true;
    };
  }, [path]);
  const rel = relPath(root, path) ?? basename(path);
  const source = f && 'text' in f ? <CodeBlock code={f.text} lang={f.size <= HIGHLIGHT_MAX ? highlightLang(basename(path)) : undefined} className="m-0 min-h-full overflow-auto whitespace-pre bg-code p-2 font-mono text-[11px] leading-relaxed" /> : null;
  return (
    <div className="flex h-full min-h-0 flex-col" aria-label={`Preview of ${rel}`}>
      <div className="flex items-center gap-2 border-b px-2 py-1">
        <span className="min-w-0 flex-1 truncate font-mono" title={path}>{rel}</span>
        {f ? <span className="shrink-0 text-muted-foreground">{formatBytes(f.size)}{'crlf' in f && f.crlf ? ' · CRLF' : ''}</span> : null}
        <Button size="sm" variant="ghost" onClick={() => void openPath(root, path, false)}>
          <ExternalLink /> Open in editor
        </Button>
        <Button size="sm" variant="ghost" onClick={() => void openPath(root, dirname(path), true)}>
          <FolderOpen /> Reveal
        </Button>
      </div>
      <div className="min-h-0 flex-1 overflow-auto" aria-label="File content">
        {error ? (
          <div role="alert" className="p-3 text-destructive">Could not read the file: {error}</div>
        ) : !f ? (
          <div className="p-3 text-muted-foreground">Reading…</div>
        ) : f.kind === 'large' ? (
          <div className="p-3 text-muted-foreground">{formatBytes(f.size)} is more than the preview shows ({previewKind(basename(path)) === 'image' ? '10 MB for images' : '1 MB for text'}). Use "Open in editor".</div>
        ) : f.kind === 'binary' ? (
          <div className="p-3 text-muted-foreground">A binary file ({formatBytes(f.size)}); it is not shown as text.</div>
        ) : f.kind === 'image' ? (
          <div className="flex justify-center p-3">
            <img src={f.url} alt={`Image ${rel}`} className="max-h-[55vh] max-w-full rounded border" />
          </div>
        ) : f.kind === 'markdown' ? (
          <Tabs defaultValue="rendered" className="flex min-h-0 flex-col">
            <TabsList className="mx-2 mt-2 self-start">
              <TabsTrigger value="rendered">Rendered</TabsTrigger>
              <TabsTrigger value="source">Source</TabsTrigger>
            </TabsList>
            <TabsContent value="rendered" className="p-3">
              <Markdown text={f.text} onLink={(href) => void openLink(href)} />
            </TabsContent>
            <TabsContent value="source">{source}</TabsContent>
          </Tabs>
        ) : (
          source
        )}
      </div>
    </div>
  );
}

const STATUS: Record<string, string> = { M: 'modified', A: 'added', D: 'deleted', R: 'renamed', C: 'copied', U: 'conflict', T: 'type changed', '??': 'new' };

function ChangesTab({ root, initial }: { root: string; initial: string | null }) {
  const changes = useConversations((s) => s.folders[root]?.changes ?? null);
  const [selected, setSelected] = useState<string | null>(initial);
  const [busy, setBusy] = useState(false);
  const refresh = async () => {
    setBusy(true);
    await useConversations.getState().refreshChanges(root);
    setBusy(false);
  };
  useEffect(() => {
    void refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [root]);
  const file = changes?.find((c) => c.path === selected) ?? null;
  return (
    <div className="flex h-[65vh] min-h-0 min-w-0 gap-2 text-xs">
      <div className="flex w-60 shrink-0 flex-col gap-1 max-md:w-40">
        <div className="flex items-center gap-1">
          <span className="flex-1 text-muted-foreground">Uncommitted changes (git status)</span>
          <Button size="sm" variant="ghost" aria-label="Read the changes again" onClick={() => void refresh()} disabled={busy}>
            {busy ? <Spinner /> : <RefreshCw />}
          </Button>
        </div>
        <div role="listbox" aria-label="Changed files" className="min-h-0 flex-1 overflow-auto rounded-md border p-1">
          {changes === null ? (
            <div className="p-1 text-muted-foreground">{busy ? 'Reading…' : 'This folder is not a git repository.'}</div>
          ) : !changes.length ? (
            <div className="p-1 text-muted-foreground">No uncommitted changes.</div>
          ) : (
            changes.map((c) => (
              <button
                key={c.path}
                role="option"
                aria-selected={selected === c.path}
                aria-label={`Diff of ${c.path}`}
                title={c.oldPath ? `${c.oldPath} → ${c.path}` : c.path}
                className={`flex w-full items-center gap-1.5 rounded px-1 py-0.5 text-left font-mono hover:bg-accent ${selected === c.path ? 'bg-accent' : ''}`}
                onClick={() => setSelected(c.path)}
              >
                <span className="w-4 shrink-0 text-muted-foreground" title={STATUS[c.status] ?? c.status}>{c.status}</span>
                <span className="min-w-0 flex-1 truncate">{c.path}</span>
                {c.added !== null ? <span className="text-success">+{c.added}</span> : null}
                {c.removed !== null ? <span className="text-destructive">-{c.removed}</span> : null}
              </button>
            ))
          )}
        </div>
      </div>
      <div className="min-w-0 flex-1 overflow-hidden rounded-md border">
        {file ? <DiffView key={`${file.path}|${file.status}`} root={root} file={file} /> : <div className="p-3 text-muted-foreground">{selected ? `${selected} has no uncommitted change any more.` : 'Choose a changed file to see its diff.'}</div>}
      </div>
    </div>
  );
}

function DiffView({ root, file }: { root: string; file: ChangedFile }) {
  const [d, setD] = useState<{ diff: string; truncated: boolean } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const folderEntry = file.path.endsWith('/');
  useEffect(() => {
    const bridge = useAgents.getState().app?.bridge;
    if (!bridge || folderEntry) return;
    let stop = false;
    gitDiff(bridge, root, { path: file.path, ...(file.oldPath ? { oldPath: file.oldPath } : {}), untracked: file.status === '??' }).then(
      (x) => !stop && setD(x),
      (e) => !stop && setError(errText(e)),
    );
    return () => {
      stop = true;
    };
  }, [root, file, folderEntry]);
  const parsed = useMemo(() => (d ? parseDiff(d.diff) : null), [d]);
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex items-center gap-2 border-b px-2 py-1">
        <FileDiff className="size-3.5 shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1 truncate font-mono">{file.oldPath ? `${file.oldPath} → ${file.path}` : file.path}</span>
        <span className="shrink-0 text-muted-foreground">{STATUS[file.status] ?? file.status}{parsed?.crlf ? ' · CRLF' : ''}</span>
      </div>
      <div className="min-h-0 flex-1 overflow-auto" aria-label="Diff">
        {folderEntry ? (
          <div className="p-3 text-muted-foreground">A new folder that git does not track yet; see its files under Files.</div>
        ) : error ? (
          <div role="alert" className="p-3 text-destructive">Could not read the diff: {error}</div>
        ) : !parsed ? (
          <div className="p-3 text-muted-foreground">Reading…</div>
        ) : parsed.binary ? (
          <div className="p-3 text-muted-foreground">A binary file; its diff is not shown.</div>
        ) : !parsed.lines.some((l) => l.kind !== 'meta') ? (
          <div className="p-3 text-muted-foreground">{parsed.lines.length ? 'Only the file mode or name changed.' : 'No difference to the last commit.'}</div>
        ) : (
          <table className="w-full border-collapse font-mono text-[11px] leading-relaxed">
            <tbody>
              {parsed.lines
                .filter((l) => l.kind !== 'meta')
                .map((l, i) => (
                  <tr key={i} className={l.kind === 'add' ? 'bg-success/10' : l.kind === 'del' ? 'bg-destructive/10' : l.kind === 'hunk' ? 'bg-accent text-muted-foreground' : ''}>
                    <td className="w-10 select-none px-1 text-right align-top text-muted-foreground">{l.old ?? ''}</td>
                    <td className="w-10 select-none px-1 text-right align-top text-muted-foreground">{l.new ?? ''}</td>
                    <td className="w-3 select-none align-top text-muted-foreground">{l.kind === 'add' ? '+' : l.kind === 'del' ? '-' : ''}</td>
                    <td className="whitespace-pre-wrap break-all pr-2">{l.text}</td>
                  </tr>
                ))}
            </tbody>
          </table>
        )}
        {d?.truncated ? <div className="border-t p-2 text-muted-foreground">The diff is cut at 1 MB.</div> : null}
      </div>
    </div>
  );
}

export function FilesDialog() {
  const { open, folder, tab, change } = useFiles();
  return (
    <Dialog open={open} onOpenChange={(o) => useFiles.setState({ open: o })}>
      <DialogContent wide className="max-w-6xl" aria-describedby={undefined}>
        <DialogTitle>{folder ? `Files of ${basename(folder) || folder}` : 'Files'}</DialogTitle>
        {open && folder ? (
          <Tabs value={tab} onValueChange={(t) => useFiles.setState({ tab: t as Tab })} className="flex min-h-0 min-w-0 flex-col gap-2">
            <TabsList className="self-start">
              <TabsTrigger value="files">Files</TabsTrigger>
              <TabsTrigger value="changes">Changes</TabsTrigger>
            </TabsList>
            <TabsContent value="files" className="min-w-0">
              <FilesTab key={folder} root={folder} />
            </TabsContent>
            <TabsContent value="changes" className="min-w-0">
              <ChangesTab key={`${folder}|${change}`} root={folder} initial={change} />
            </TabsContent>
          </Tabs>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
