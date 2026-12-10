// Chat search (roadmap 0.3 milestone 4): titles as you type; message text by loading sessions on
// demand, the 200 most recent at most.
import type { SessionResponse } from '../sdk/index.ts';
import { searchText } from './openui-text.ts';

export const MESSAGE_SEARCH_CAP = 200;

/** Lower-cased text of all user and assistant messages of a stored session; interfaces in replies
 * count with the text they show (milestone 14). */
export function sessionText(s: SessionResponse): string {
  const parts: string[] = [];
  for (const m of s.messages ?? []) {
    const msg = m.message;
    if (!msg || (msg.role !== 'user' && msg.role !== 'assistant')) continue;
    const shown = msg.role === 'assistant' ? searchText : (t: string) => t;
    if (msg.content) parts.push(shown(msg.content));
    for (const p of msg.multi_content ?? []) if (p.type === 'text' && p.text) parts.push(shown(p.text));
  }
  return parts.join('\n').toLowerCase();
}

/** Every word of the query appears (case-insensitive). */
export function matchesQuery(text: string, query: string): boolean {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return words.length > 0 && words.every((w) => text.includes(w));
}
