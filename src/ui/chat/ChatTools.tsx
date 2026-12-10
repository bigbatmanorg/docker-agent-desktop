// Chat header tools of roadmap 0.3 milestone 4: export to Markdown and the files changed in the
// folder (Git) after the last turn.
import { Download, FileDiff } from 'lucide-react';
import { useState } from 'react';
import { exportFileName, exportMarkdown } from '../../client/export.ts';
import { log } from '../../log.ts';
import { pickSaveFile } from '../../platform/dialogs.ts';
import { writeText } from '../../platform/fs.ts';
import { join } from '../../platform/paths.ts';
import { changedLabel } from '../../runtime/git-changes.ts';
import { openFiles } from '../FilesDialog.tsx';
import { chatAgent, useConversations, visibleItems, type ConversationEntry } from '../../stores/conversations.ts';
import { useToasts } from '../../stores/toasts.ts';
import { Button } from '../kit/button.tsx';

export function ExportButton({ entry, title }: { entry: ConversationEntry; title: string }) {
  const folder = entry.folder;
  const run = async () => {
    try {
      const path = await pickSaveFile('Export chat as Markdown', join(folder ?? '', exportFileName(title)));
      if (!path) return;
      await writeText(path, exportMarkdown(title, visibleItems(entry), { agent: chatAgent(entry.sessionId) }));
      await log(`chat: exported session=${entry.sessionId} to ${path}`);
      useToasts.getState().push({ level: 'success', title: 'Chat exported', body: path });
    } catch (e) {
      useToasts.getState().push({ level: 'error', title: 'Export failed', body: e instanceof Error ? e.message : String(e) });
    }
  };
  return (
    <Button size="icon-sm" variant="ghost" aria-label="Export as Markdown" title="Export as Markdown" onClick={() => void run()}>
      <Download />
    </Button>
  );
}

/** "N files changed" for one folder (the chat's folder). */
export function ChangedFiles({ folder }: { folder: string }) {
  const changes = useConversations((s) => s.folders[folder]?.changes ?? null);
  const [open, setOpen] = useState(false);
  if (!changes?.length) return null;
  return (
    <div className="relative">
      <button className="flex h-6 items-center gap-1 whitespace-nowrap rounded-md border px-1.5 text-[11px] hover:bg-accent" aria-expanded={open} aria-label={changedLabel(changes.length)} onClick={() => setOpen(!open)}>
        <FileDiff className="size-3.5 text-muted-foreground" />
        {changedLabel(changes.length)}
      </button>
      {open ? (
        <div role="group" aria-label="Changed files" className="absolute right-0 top-7 z-40 max-h-80 w-96 max-w-[calc(100vw-1rem)] overflow-auto rounded-md border bg-popover p-2 text-[12px] shadow-md">
          <div className="mb-1 text-[11px] text-muted-foreground">Uncommitted changes in this folder (git status); click a file for its diff</div>
          {changes.map((f) => (
            <button
              key={f.path}
              aria-label={`Diff of ${f.path}`}
              className="flex w-full items-center gap-2 rounded py-0.5 text-left font-mono hover:bg-accent"
              onClick={() => {
                setOpen(false);
                openFiles(folder, { change: f.path });
              }}
            >
              <span className="w-5 shrink-0 text-muted-foreground">{f.status}</span>
              <span className="min-w-0 flex-1 truncate" title={f.path}>{f.path}</span>
              {f.status === '??' ? <span className="text-[11px] text-muted-foreground">new</span> : null}
              {f.added !== null ? <span className="text-success">+{f.added}</span> : null}
              {f.removed !== null ? <span className="text-destructive">-{f.removed}</span> : null}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
