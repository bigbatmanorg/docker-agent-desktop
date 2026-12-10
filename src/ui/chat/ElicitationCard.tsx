// Ported from apps/desktop/src/features/conversations/ElicitationCard.tsx (old project, MIT).
// The address of a URL-mode request is copied instead of opened (links are not opened in v0.2).
// Native elicitation (MCP / user_prompt): schema-driven form, validation,
// accept / decline / cancel are distinct actions (E06). URL-mode requests
// (e.g. OAuth) open the provider page externally after explicit user action.
import { Copy, MessageCircleQuestion } from 'lucide-react';
import { useState } from 'react';
import type { TimelineItem } from '../../client/reducer.ts';
import { useConversations } from '../../stores/conversations.ts';
import { Badge } from '../kit/badge.tsx';
import { Button } from '../kit/button.tsx';
import { SchemaForm, validateSchemaValue, type Schema } from './SchemaForm.tsx';
import { copyText } from '../../platform/clipboard.ts';
import { useToasts } from '../../stores/toasts.ts';

export function ElicitationCard({ item, sessionId }: { item: Extract<TimelineItem, { kind: 'elicitation' }>; sessionId: string }) {
  const [value, setValue] = useState<unknown>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const answer = useConversations((s) => s.answerElicitation);
  const key = item.elicitationId ?? `${item.sessionId}|pending`;
  const schema = (item.schema && typeof item.schema === 'object' ? item.schema : null) as Schema | null;
  const title = (item.meta?.['cagent/title'] as string | undefined) ?? (item.meta?.['docker-agent/title'] as string | undefined);
  const pending = item.status === 'pending';
  const submit = async (action: 'accept' | 'decline' | 'cancel') => {
    if (action === 'accept' && schema) {
      const errs = validateSchemaValue(schema, value);
      setErrors(errs);
      if (Object.keys(errs).length) return;
    }
    setBusy(true);
    await answer(sessionId, key, action, action === 'accept' ? ((value ?? {}) as Record<string, unknown>) : null);
    setBusy(false);
  };
  return (
    <div className="rounded-lg border border-primary/50 p-3" role="group" aria-label="Input requested by the agent">
      <div className="mb-2 flex items-center gap-2 text-xs">
        <MessageCircleQuestion className="size-4 text-primary" />
        <span className="font-semibold">{title ?? 'Input requested'}</span>
        {item.mode ? <Badge variant="outline">{item.mode}</Badge> : null}
        <Badge className="ml-auto" variant={pending ? 'warning' : item.status === 'answered' ? 'success' : 'outline'}>
          {pending ? 'waiting for you' : item.status === 'answered' ? `answered: ${item.answer}` : 'closed'}
        </Badge>
      </div>
      <div className="mb-2 whitespace-pre-wrap text-[13px]">{item.message}</div>
      {item.url ? (
        <div className="mb-2 flex items-center gap-2 text-xs">
          <span className="truncate font-mono">{item.url}</span>
          <Button size="sm" variant="outline" disabled={!pending} onClick={() => void copyText(item.url!).then(() => useToasts.getState().push({ level: 'info', title: 'Address copied', body: item.url! }))}>
            <Copy /> Copy address
          </Button>
        </div>
      ) : null}
      {pending && schema ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void submit('accept');
          }}
          className="flex flex-col gap-3"
        >
          <SchemaForm schema={schema} value={value} onChange={setValue} errors={errors} />
          <div className="flex gap-2">
            <Button type="submit" disabled={busy}>
              Submit
            </Button>
            <Button variant="outline" disabled={busy} onClick={() => void submit('decline')}>
              Decline
            </Button>
            <Button variant="ghost" disabled={busy} onClick={() => void submit('cancel')}>
              Cancel
            </Button>
          </div>
        </form>
      ) : pending ? (
        <div className="flex gap-2">
          <Button disabled={busy} onClick={() => void submit('accept')}>
            {item.url ? 'I have completed it' : 'Accept'}
          </Button>
          <Button variant="outline" disabled={busy} onClick={() => void submit('decline')}>
            Decline
          </Button>
          <Button variant="ghost" disabled={busy} onClick={() => void submit('cancel')}>
            Cancel
          </Button>
        </div>
      ) : null}
    </div>
  );
}
