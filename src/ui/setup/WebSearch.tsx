// Settings, Web search (roadmap 0.8 milestone 19): the address of the user's SearXNG, a Test that
// runs one query through `docker-agent-desktop-bridge search-test`, and Save, which restarts the runtimes so that
// `docker-agent-desktop-mcp web-search` gets the new DOCKER_AGENT_DESKTOP_SEARCH_URL.
import { Search } from 'lucide-react';
import { useState } from 'react';
import { searchTest } from '../../runtime/agent-ops.ts';
import { searchUrlProblem } from '../../runtime/websearch.ts';
import { useAgents } from '../../stores/agents.ts';
import { errText } from '../../stores/conversations.ts';
import { useSettings } from '../../stores/settings.ts';
import { Button } from '../kit/button.tsx';
import { Input, Label } from '../kit/input.tsx';

type Status = { kind: 'idle' } | { kind: 'busy'; what: string } | { kind: 'ok'; text: string } | { kind: 'error'; text: string };

export function WebSearch({ onSave }: { onSave(url: string): Promise<'done' | 'cancelled'> }) {
  const saved = useSettings((s) => s.settings.searchUrl);
  const app = useAgents((s) => s.app);
  const [url, setUrl] = useState(saved);
  const [status, setStatus] = useState<Status>({ kind: 'idle' });
  const problem = searchUrlProblem(url);
  const busy = status.kind === 'busy';

  const test = async () => {
    if (!app || !url.trim()) return;
    setStatus({ kind: 'busy', what: 'Searching…' });
    try {
      const n = await searchTest(app.bridge, url.trim());
      setStatus({ kind: 'ok', text: `SearXNG answered with ${n} result${n === 1 ? '' : 's'}.` });
    } catch (e) {
      setStatus({ kind: 'error', text: errText(e) });
    }
  };
  const save = async () => {
    setStatus({ kind: 'busy', what: 'Saving…' });
    try {
      const r = await onSave(url.trim());
      setStatus(r === 'done' ? { kind: 'ok', text: url.trim() ? 'Saved. The agents search through this address.' : 'Saved. Web search is off.' } : { kind: 'idle' });
    } catch (e) {
      setStatus({ kind: 'error', text: errText(e) });
    }
  };

  return (
    <section className="flex flex-col gap-2" aria-label="Web search">
      <h3 className="flex items-center gap-2 text-[13px] font-semibold">
        <Search className="size-4 text-muted-foreground" /> Web search
      </h3>
      <p className="text-xs text-muted-foreground">
        The built-in agents search the web through your own SearXNG instance. Its JSON format must be on (<code>json</code> in <code>search.formats</code>). Leave the address empty to turn web search off.
      </p>
      <Label htmlFor="searchUrl">SearXNG address</Label>
      <Input id="searchUrl" placeholder="https://search.example.org" value={url} autoComplete="off" spellCheck={false}
        aria-invalid={problem ? true : undefined} onChange={(e) => { setUrl(e.target.value); setStatus({ kind: 'idle' }); }} />
      {problem ? <p className="text-xs text-destructive">{problem}</p> : null}
      <div className="flex items-center gap-2">
        <Button variant="outline" size="sm" disabled={busy || !!problem || !url.trim() || !app} onClick={() => void test()}>Test</Button>
        <Button size="sm" disabled={busy || !!problem || url.trim() === saved} onClick={() => void save()}>Save</Button>
        <span role="status" className={status.kind === 'error' ? 'text-xs text-destructive' : status.kind === 'ok' ? 'text-xs text-success' : 'text-xs text-muted-foreground'}>
          {status.kind === 'busy' ? status.what : status.kind === 'ok' || status.kind === 'error' ? status.text : ''}
        </span>
      </div>
    </section>
  );
}
