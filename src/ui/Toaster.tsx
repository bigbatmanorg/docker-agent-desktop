import { X } from 'lucide-react';
import { useToasts } from '../stores/toasts.ts';
import { cn } from './utils.ts';

export function Toaster() {
  const toasts = useToasts((s) => s.toasts);
  const dismiss = useToasts((s) => s.dismiss);
  return (
    <div className="pointer-events-none fixed bottom-3 right-3 z-50 flex w-80 flex-col gap-2" aria-live="polite">
      {toasts.map((t) => (
        <div
          key={t.id}
          role={t.level === 'error' ? 'alert' : 'status'}
          className={cn('pointer-events-auto flex items-start gap-2 rounded-md border bg-popover p-2.5 text-xs shadow-md', t.level === 'error' && 'border-destructive/60')}
        >
          <div className="min-w-0 flex-1">
            <div className="font-medium">{t.title}</div>
            {t.body ? <div className="break-all text-muted-foreground">{t.body}</div> : null}
          </div>
          <button aria-label="Dismiss" onClick={() => dismiss(t.id)} className="text-muted-foreground hover:text-foreground">
            <X className="size-3.5" />
          </button>
        </div>
      ))}
    </div>
  );
}
