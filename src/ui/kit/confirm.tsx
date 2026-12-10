// Ported from apps/desktop/src/components/ui/confirm.tsx (old project, MIT).
// Explicit confirmation for destructive or side-effecting operations (spec 01/02).
import { create } from 'zustand';
import { Button } from './button.tsx';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from './dialog.tsx';

interface ConfirmRequest {
  title: string;
  body: React.ReactNode;
  confirmLabel: string;
  cancelLabel?: string;
  destructive?: boolean;
  resolve: (ok: boolean) => void;
}
const useConfirmStore = create<{ req: ConfirmRequest | null }>(() => ({ req: null }));

/** Ask the user; resolves true only on an explicit confirmation click. */
export function confirmAction(o: Omit<ConfirmRequest, 'resolve'>): Promise<boolean> {
  return new Promise((resolve) => {
    // Only one question at a time: an earlier one that is still open counts as cancelled (U15).
    useConfirmStore.getState().req?.resolve(false);
    useConfirmStore.setState({ req: { ...o, resolve } });
  });
}

export function ConfirmHost() {
  const req = useConfirmStore((s) => s.req);
  const close = (ok: boolean) => {
    req?.resolve(ok);
    useConfirmStore.setState({ req: null });
  };
  return (
    <Dialog open={!!req} onOpenChange={(o) => !o && close(false)}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{req?.title}</DialogTitle>
          <DialogDescription asChild>
            <div className="whitespace-pre-line break-words text-xs text-muted-foreground">{req?.body}</div>
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" onClick={() => close(false)} autoFocus>
            {req?.cancelLabel ?? 'Cancel'}
          </Button>
          <Button variant={req?.destructive ? 'destructive' : 'default'} onClick={() => close(true)}>
            {req?.confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
