// max_iterations_reached: the agent waits until the user continues (10 more steps) or stops.
import { Gauge } from 'lucide-react';
import { useState } from 'react';
import { useConversations } from '../../stores/conversations.ts';
import { Button } from '../kit/button.tsx';

export function IterationLimitPanel({ sessionId, max }: { sessionId: string; max: number }) {
  const answer = useConversations((s) => s.answerLimit);
  const [busy, setBusy] = useState(false);
  const act = (d: 'continue' | 'stop') => {
    setBusy(true);
    void answer(sessionId, d).finally(() => setBusy(false));
  };
  return (
    <div role="alertdialog" aria-label="Step limit reached" className="mx-3 mb-2 shrink-0 rounded-lg border-2 border-warning bg-card p-3">
      <div className="mb-2 flex items-center gap-2 text-[13px] font-semibold">
        <Gauge className="size-4 text-warning" /> The agent reached its step limit{max ? ` (${max})` : ''}
      </div>
      <p className="mb-2 text-xs text-muted-foreground">Continue lets it take 10 more steps; Stop ends this turn.</p>
      <div className="flex gap-2">
        <Button variant="success" disabled={busy} onClick={() => act('continue')}>
          Continue
        </Button>
        <Button variant="outline" disabled={busy} onClick={() => act('stop')}>
          Stop
        </Button>
      </div>
    </div>
  );
}
