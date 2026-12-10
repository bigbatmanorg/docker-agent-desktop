// The Tools section of an agent on the Agents screen (1.2 M1): every toolset the agent file
// configures, of every type, grouped by team member, and — after the user asks for a discovery —
// the tools docker-agent gives each member, searchable, with their details. Opening or switching
// the view starts nothing.
import { Search, Wrench } from 'lucide-react';
import { useState } from 'react';
import type { AgentFileConfig } from '../../client/api.ts';
import { toolGroups, toolMatches, type MemberTools, type ToolInfo, type ToolsetGroup } from '../../runtime/tools.ts';
import type { AgentControl } from '../../stores/agents.ts';
import { Badge } from '../kit/badge.tsx';
import { Button } from '../kit/button.tsx';
import { Input } from '../kit/input.tsx';
import { Spinner } from '../kit/misc.tsx';
import { discoveryLine, ToolRow, useStagedDiscovery } from './tool-ui.tsx';

function ToolList({ tools, label }: { tools: ToolInfo[]; label: string }) {
  return (
    <ul aria-label={label} className="mt-0.5 flex flex-col">
      {tools.map((t) => <ToolRow key={t.name} t={t} />)}
    </ul>
  );
}

function ToolsetCard({ g, query }: { g: ToolsetGroup; query: string }) {
  const shown = g.tools?.filter((t) => toolMatches(t, query)) ?? null;
  if (query && !shown?.length) return null;
  const label = g.name || g.type || '(no type)';
  return (
    <div className="flex flex-col rounded-md border px-2 py-1.5 text-xs" role="group" aria-label={`Toolset ${label}`}>
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant="outline">{g.type || 'unknown type'}</Badge>
        {g.name ? <span className="font-medium">{g.name}</span> : null}
        {g.tools ? <span className="text-muted-foreground">{g.tools.length} {g.tools.length === 1 ? 'tool' : 'tools'}</span> : null}
      </div>
      {g.source ? <div className="break-all font-mono text-[11px] text-muted-foreground">{g.source}</div> : null}
      {g.filter.length ? <div>Only the tools: <span className="font-mono">{g.filter.join(', ')}</span></div> : null}
      {g.unattributed ? <div className="text-muted-foreground">{g.unattributed}</div> : null}
      {shown ? (
        shown.length ? <ToolList tools={shown} label={`Tools of ${label}`} />
          // docker-agent leaves out an MCP server that fails to start without any message
          // (v1.168.1, checked 2026-12-10), so no tools may mean a failure.
          : <div className="text-muted-foreground">{g.type === 'mcp' ? 'No tools: the server did not start, needs a sign-in, or offers none. The runtime log of a chat that uses it has details.' : 'No tools from this toolset.'}</div>
      ) : null}
    </div>
  );
}

function MemberSection({ m, team, query }: { m: MemberTools; team: boolean; query: string }) {
  const other = m.other?.filter((t) => toolMatches(t, query)) ?? [];
  // While searching, a member without a matching tool is left out (GUI check finding).
  if (query && !other.length && !m.toolsets.some((g) => g.tools?.some((t) => toolMatches(t, query)))) return null;
  const body = (
    <>
      {m.toolsets.map((g, i) => <ToolsetCard key={`${g.type}|${g.name}|${i}`} g={g} query={query} />)}
      {other.length ? (
        <div className="flex flex-col rounded-md border border-dashed px-2 py-1.5 text-xs" role="group" aria-label={`Other tools of ${m.member}`}>
          <span className="font-medium">Other tools</span>
          <span className="text-[11px] text-muted-foreground">docker-agent gives these without a toolset of their own in the file (for example handing work to a sub-agent), or Docker Agent cannot tell which toolset they belong to.</span>
          <ToolList tools={other} label={`Other tools of ${m.member}`} />
        </div>
      ) : null}
      {!m.toolsets.length && !other.length && !query ? <p className="text-xs text-muted-foreground">No toolsets.</p> : null}
    </>
  );
  if (!team) return body;
  return (
    <section aria-label={`Tools of member ${m.member}`} className="flex flex-col gap-1">
      <h4 className="text-[12px] font-medium">{m.member}</h4>
      {body}
    </section>
  );
}

export function ToolsPanel({ agent, config, control }: { agent: string; config: AgentFileConfig | null; control: AgentControl | null }) {
  const { discovery, running, blocked, discover } = useStagedDiscovery(control, agent, config);
  const [query, setQuery] = useState('');
  const tools = discovery?.state === 'done' ? discovery.tools : null;
  const members = toolGroups(config, tools);
  const team = members.length > 1;
  const total = tools ? tools.reduce((n, a) => n + a.tools.length, 0) : 0;
  if (!config) return null;
  return (
    <section aria-label="Tools" className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-[13px] font-semibold">Tools</h3>
        <Button size="sm" variant="outline" disabled={running || !!blocked} title={blocked ?? 'Starts the agent\'s toolsets once (MCP servers included) and lists their tools.'} onClick={() => void discover()}>
          {running ? <Spinner /> : <Wrench />} {discovery ? 'Discover again' : 'Discover tools'}
        </Button>
        {tools ? (
          <label className="ml-auto flex items-center gap-1">
            <Search className="size-3.5 text-muted-foreground" />
            <Input aria-label="Search tools" placeholder="Search tools" className="h-7 w-48 text-xs" value={query} onChange={(e) => setQuery(e.target.value)} />
          </label>
        ) : null}
      </div>
      <p className="text-[11px] text-muted-foreground" aria-live="polite">
        {running
          ? 'Starting the toolsets to list their tools (up to 90 s)…'
          : discovery
            ? `${discoveryLine(discovery)}${discovery.state === 'done' ? ` ${total} ${total === 1 ? 'tool' : 'tools'}. ` : ' '}The list is what docker-agent offered then; chats use the runtime's own toolsets.`
            : blocked ?? 'The toolsets in the agent file. Discover tools to see what each one offers; it starts MCP servers and may sign in to them.'}
      </p>
      {discovery && discovery.state !== 'done' ? (
        <pre role="alert" className="max-h-40 overflow-auto whitespace-pre-wrap rounded-md bg-destructive/10 p-2 text-xs text-destructive">{discovery.error}</pre>
      ) : null}
      {members.map((m) => <MemberSection key={m.member} m={m} team={team} query={query} />)}
      {query && tools && !tools.some((a) => a.tools.some((t) => toolMatches(t, query))) ? <p className="text-xs text-muted-foreground">No tool matches “{query}”.</p> : null}
    </section>
  );
}
