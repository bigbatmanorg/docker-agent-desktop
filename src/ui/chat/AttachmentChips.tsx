// Attachments of a message: file names, sizes and image thumbnails (data URLs only).
import { FileText, X } from 'lucide-react';

const kb = (n: number) => (n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);

export function AttachmentChips({ items, onRemove }: { items: { name: string; kind: string; url?: string; size?: number }[]; onRemove?: (i: number) => void }) {
  if (!items.length) return null;
  return (
    <div className="flex flex-wrap gap-1.5" aria-label="Attachments">
      {items.map((a, i) => (
        <span key={`${a.name}-${i}`} className="flex max-w-64 items-center gap-1 rounded-md border bg-card px-1.5 py-0.5 text-[11px]">
          {a.kind === 'image' && a.url ? <img src={a.url} alt="" className="size-6 rounded object-cover" /> : <FileText className="size-3.5 shrink-0 text-muted-foreground" />}
          <span className="truncate">{a.name}</span>
          {a.size !== undefined ? <span className="shrink-0 text-muted-foreground">{kb(a.size)}</span> : null}
          {onRemove ? (
            <button className="shrink-0 rounded hover:bg-accent" aria-label={`Remove ${a.name}`} onClick={() => onRemove(i)}>
              <X className="size-3" />
            </button>
          ) : null}
        </span>
      ))}
    </div>
  );
}
