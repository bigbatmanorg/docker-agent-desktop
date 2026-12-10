// The Tools section of an agent on the Agents screen (1.2 M1): every toolset the agent file
// configures, of every type, grouped by team member, and — after the user asks for a discovery —
// the tools docker-agent gives each member, searchable, with their details. Opening or switching
// the view starts nothing.
// Since 1.2 M2 the app's own agent files can get and lose toolsets here (ToolsetEdit.tsx).
import { ListChecks, Plus, Search, Trash2, Wrench } from 'lucide-react';
import { useState } from 'react';
import type { AgentFileConfig } from '../../client/api.ts';
import { planAdd, planRemove } from '../../runtime/toolset-edit.ts';
import { toolGroups, toolMatches, type MemberTools, type ToolInfo, type ToolsetGroup } from '../../runtime/tools.ts';
import { AddToolsetPicker, ReviewDialog, type Review, type ToolsetEditor } from './ToolsetEdit.tsx';
import type { AgentControl } from '../../stores/agents.ts';
import { Badge } from '../kit/badge.tsx';
import { Button } from '../kit/button.tsx';
import { Input } from '../kit/input.tsx';
import { Spinner } from '../kit/misc.tsx';
import { cn } from '../utils.ts';
import { discoveryLine, ToolRow, useStagedDiscovery } from './tool-ui.tsx';

function ToolList({ tools, label }: { tools: ToolInfo[]; label: string }) {
  return (
    <ul aria-label={label} className="mt-0.5 flex flex-col">
      {tools.map((t) => <ToolRow key={t.name} t={t} />)}
    </ul>
  );
}

function ToolsetCard({ g, query, onRemove, onOpenPlans }: { g: ToolsetGroup; query: string; onRemove: (() => void) | null; onOpenPlans: (() => void) | null }) {
  const shown = g.tools?.filter((t) => toolMatches(t, query)) ?? null;
  if (query && !shown?.length) return null;
  const label = g.name || g.type || '(no type)';
  return (
    <div className="flex flex-col rounded-md border px-2 py-1.5 text-xs" role="group" aria-label={`Toolset ${label}`}>
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant="outline">{g.type || 'unknown type'}</Badge>
        {g.name ? <span className="font-medium">{g.name}</span> : null}
        {g.tools ? <span className="text-muted-foreground">{g.tools.length} {g.tools.length === 1 ? 'tool' : 'tools'}</span> : null}
        {g.type === 'plan' && onOpenPlans ? (
          <Button size="sm" variant="ghost" className={cn('h-6', !onRemove && 'ml-auto')} onClick={onOpenPlans}>
            <ListChecks /> Open plans
          </Button>
        ) : null}
        {onRemove ? (
          <Button size="sm" variant="ghost" className={cn('h-6', !(g.type === 'plan' && onOpenPlans) && 'ml-auto')} aria-label={`Remove toolset ${label}`} onClick={onRemove}>
            <Trash2 /> Remove
          </Button>
        ) : null}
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

interface MemberEdit { onRemove(g: ToolsetGroup): void; onAdd(): void; picker: React.ReactNode }

function MemberSection({ m, team, query, edit, onOpenPlans }: { m: MemberTools; team: boolean; query: string; edit: MemberEdit | null; onOpenPlans: (() => void) | null }) {
  const other = m.other?.filter((t) => toolMatches(t, query)) ?? [];
  // While searching, a member without a matching tool is left out (GUI check finding).
  if (query && !other.length && !m.toolsets.some((g) => g.tools?.some((t) => toolMatches(t, query)))) return null;
  const body = (
    <>
      {m.toolsets.map((g, i) => <ToolsetCard key={`${g.type}|${g.name}|${i}`} g={g} query={query} onRemove={edit ? () => edit.onRemove(g) : null} onOpenPlans={onOpenPlans} />)}
      {other.length ? (
        <div className="flex flex-col rounded-md border border-dashed px-2 py-1.5 text-xs" role="group" aria-label={`Other tools of ${m.member}`}>
          <span className="font-medium">Other tools</span>
          <span className="text-[11px] text-muted-foreground">docker-agent gives these without a toolset of their own in the file (for example handing work to a sub-agent), or Docker Agent cannot tell which toolset they belong to.</span>
          <ToolList tools={other} label={`Other tools of ${m.member}`} />
        </div>
      ) : null}
      {!m.toolsets.length && !other.length && !query ? <p className="text-xs text-muted-foreground">No toolsets.</p> : null}
      {edit && !query ? (
        edit.picker ?? (
          <Button size="sm" variant="ghost" className="self-start" aria-label={`Add a toolset to ${m.member}`} onClick={edit.onAdd}>
            <Plus /> Add toolset
          </Button>
        )
      ) : null}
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

export function ToolsPanel({ agent, config, control, file = null, editor = null, editNote = null, onOpenPlans = null }: {
  agent: string; config: AgentFileConfig | null; control: AgentControl | null;
  /** A native configuration loaded in place: docker-agent reads it, not a staged copy. */
  file?: string | null;
  /** Set for the app's own agent files (1.2 M2). */
  editor?: ToolsetEditor | null;
  /** Where toolsets of this agent are changed instead, when it cannot be edited here. */
  editNote?: string | null;
  /** Opens the Plans page (shown on a plan toolset, 1.2 M4). */
  onOpenPlans?: (() => void) | null;
}) {
  const { discovery, running, blocked, discover } = useStagedDiscovery(control, agent, config, file);
  const [query, setQuery] = useState('');
  const [adding, setAdding] = useState<string | null>(null);
  const [review, setReview] = useState<Review | null>(null);
  const [editError, setEditError] = useState<string | null>(null);
  const plan = (fn: () => Review) => {
    setEditError(null);
    try {
      setReview(fn());
    } catch (e) {
      setEditError(e instanceof Error ? e.message : String(e));
    }
  };
  const memberEdit = (m: MemberTools): MemberEdit | null => (editor && control ? {
    onRemove: (g) => plan(() => ({
      title: `Remove the ${g.name || g.type} toolset from ${m.member}?`,
      reason: `Removed the ${g.name || g.type} toolset from “${agent}”.`,
      after: planRemove(editor.text, m.member, g.index, { type: g.type, name: g.name }),
      confirmLabel: 'Remove',
      destructive: true,
    })),
    onAdd: () => setAdding(m.member),
    picker: adding === m.member ? (
      <AddToolsetPicker
        member={m.member}
        control={control}
        present={m.toolsets.map((g) => g.type)}
        onClose={() => setAdding(null)}
        onPick={(type) => plan(() => ({
          title: `Add a ${type} toolset to ${m.member}?`,
          reason: `Added a ${type} toolset to “${agent}”.`,
          after: planAdd(editor.text, config, m.member, type),
          confirmLabel: 'Apply',
        }))}
      />
    ) : null,
  } : null);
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
      {editNote ? <p className="text-[11px] text-muted-foreground">{editNote}</p> : null}
      {editError ? <pre role="alert" aria-label="Toolset change refused" className="max-h-40 overflow-auto whitespace-pre-wrap rounded-md bg-destructive/10 p-2 text-xs text-destructive">{editError}</pre> : null}
      {members.map((m) => <MemberSection key={m.member} m={m} team={team} query={query} edit={memberEdit(m)} onOpenPlans={onOpenPlans} />)}
      {query && tools && !tools.some((a) => a.tools.some((t) => toolMatches(t, query))) ? <p className="text-xs text-muted-foreground">No tool matches “{query}”.</p> : null}
      {review && editor ? <ReviewDialog review={review} editor={editor} onClose={() => { setReview(null); setAdding(null); }} /> : null}
    </section>
  );
}
