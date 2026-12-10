// Chat header: token usage (the model and permission menus are in ChatMenus.tsx).
import { storedUsage } from '../../client/usage.ts';
import type { TokenUsage } from '../../sdk/index.ts';
import type { ConversationEntry } from '../../stores/conversations.ts';
import { Tooltip } from '../kit/menu.tsx';
import { formatTokens } from '../utils.ts';

/**
 * Latest token_usage of the root session seen in this window, or null ("unknown"). Its cost is
 * null when docker-agent did not price the model (it reports $0 then).
 */
export function latestUsage(entry: ConversationEntry): (Omit<TokenUsage, 'cost'> & { cost: number | null }) | null {
  const states = [...entry.pastStates, ...(entry.turn ? [entry.turn.state] : [])];
  for (let i = states.length - 1; i >= 0; i--) {
    const { root, costKnown } = states[i]!.usageSummary();
    if (root) return { ...root, cost: costKnown ? root.cost : null };
  }
  return null;
}

export function TokenUsageLabel({ entry }: { entry: ConversationEntry }) {
  const live = latestUsage(entry);
  // After reopening a chat: the totals stored with the session, until a live report arrives.
  const u = live ?? storedUsage(entry.session);
  const cost = u?.cost === null || u?.cost === undefined ? '' : ` · $${u.cost.toFixed(4)}`;
  const text = u ? `In ${formatTokens(u.input_tokens)} · Out ${formatTokens(u.output_tokens)}${cost}` : 'Usage unknown';
  const tip = live
    ? 'Session totals from the latest usage report of this chat'
    : u
      ? 'Session totals stored with this chat'
      : 'No usage has been recorded for this chat yet';
  return (
    <Tooltip content={tip}>
      <span className="whitespace-nowrap text-[11px] tabular-nums text-muted-foreground" aria-label="Token usage">
        {text}
      </span>
    </Tooltip>
  );
}
