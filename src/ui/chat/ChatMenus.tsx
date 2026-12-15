// Chat header menus (roadmap 0.3 milestone 2): the model of the chat and its permission mode
// (docker-agent safety policy). Plain toggle buttons with an inline list, because UI Automation on
// Windows cannot open Radix dropdown triggers (seen in the 0.3 cycle on WebView2).
import { Check, ChevronDown, Cpu, RefreshCw, Shield, ShieldOff } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { cliProviderBlock, defaultModelName, defaultModelRef, modelLabel, modelRefFromInput, POLICIES, sessionPolicy, TEAM_ROLES, type ModelSettings, type TeamRole } from '../../runtime/models.ts';
import { useCliInfo } from '../../stores/cli-config.ts';
import type { ModelChoice, SafetyPolicy } from '../../sdk/index.ts';
import { useChatGPTModels } from '../../runtime/chatgpt-models.ts';
import { endpointKey, endpointRequests, useEndpointModels } from '../../runtime/endpoint-models.ts';
import { catalogDefaultModel, providerLabel, providerRemoved, refProvider, SIGN_IN_PROVIDERS, type ProviderSettings } from '../../runtime/providers.ts';
import { useAgents } from '../../stores/agents.ts';
import { useConversations, type ConversationEntry } from '../../stores/conversations.ts';
import { useFolderApi } from '../../stores/runtime.ts';
import { useSettings } from '../../stores/settings.ts';
import { Input } from '../kit/input.tsx';
import { cn } from '../utils.ts';

/** Closes on Escape and on a click outside. */
function usePopover(): [boolean, (v: boolean) => void, React.RefObject<HTMLDivElement | null>] {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);
  return [open, setOpen, ref];
}

export const triggerClass = 'flex h-6 max-w-full items-center gap-1 whitespace-nowrap rounded-md border px-1.5 text-[11px] hover:bg-accent';
export const itemClass = 'flex w-full items-start gap-2 rounded-sm px-2 py-1.5 text-left text-[12px] hover:bg-accent focus-visible:bg-accent';

interface ModelGroup { id: string; label: string; refs: string[]; loading: boolean; error: string | null; blocked?: string | null }

/**
 * The list of models to choose from (roadmap 0.5 milestones 1 and 2): "Default (<name>)", then one
 * group per provider: a custom endpoint's own list (listed by the helper, also before a chat's
 * first run), a catalog provider's models from docker-agent's list for the chat; models of the chat
 * that fit no group come last. Search filters the whole list; a typed name can be used too.
 */
export function ModelList({ chosen, onPick, chatModels, chatNote, noDefault }: {
  chosen: string | null;
  /** Leave out the "Default" row (choosing the default model itself). */
  noDefault?: boolean;
  onPick: (ref: string | null) => void;
  /** docker-agent's list for the chat (null while loading or when there is no chat yet). */
  chatModels?: ModelChoice[] | null;
  /** Why docker-agent's list is missing. */
  chatNote?: string | null;
}) {
  const settings = useSettings((s) => s.settings);
  const app = useAgents((s) => s.app);
  const home = app?.home;
  const endpoints = endpointRequests(settings, home);
  // A ChatGPT sign-in lists the account's own models (the catalog default may be refused).
  const hasChatGPT = settings.providers.some((p) => p.kind === 'catalog' && SIGN_IN_PROVIDERS.has(p.id));
  const chatgpt = useChatGPTModels();
  const keys = endpoints.map((e) => endpointKey(e.req)).join('\n\n');
  const lists = useEndpointModels((s) => s.lists);
  const load = useEndpointModels((s) => s.load);
  const [query, setQuery] = useState('');
  // Read again each time the list opens (it mounts on open).
  const cli = useCliInfo();
  useEffect(() => {
    for (const e of endpoints) void load(e.req);
    // Runs again only when the set of endpoints changes.
  }, [keys]);
  useEffect(() => {
    if (hasChatGPT && app) void chatgpt.load(app);
  }, [hasChatGPT, app]);
  const defName = defaultModelName(settings, cli?.defaultModel ?? null);
  const q = query.trim().toLowerCase();
  const match = (ref: string) => !q || ref.toLowerCase().includes(q);
  const chatRefs = (chatModels ?? []).map((m) => m.ref);
  const agentDefault = new Set((chatModels ?? []).filter((m) => m.is_default).map((m) => m.ref));
  const groups: ModelGroup[] = [];
  for (const p of settings.providers) {
    if (p.kind === 'environment') continue;
    const req = endpoints.find((e) => e.provider.id === p.id)?.req;
    const own = req ? lists[endpointKey(req)] : undefined;
    // A catalog provider offers its catalog default model first, then what its list API names
    // (milestone 23); without a list only the default.
    const starter = p.kind === 'catalog' ? catalogDefaultModel(p.id) : null;
    const signIn = p.kind === 'catalog' && SIGN_IN_PROVIDERS.has(p.id);
    const ownRefs = (own?.ids ?? []).map((id) => `${p.id}/${id}`);
    const listed = p.kind === 'custom' ? ownRefs
      // A sign-in provider offers only what the account lists, never a catalog guess.
      : signIn ? (chatgpt.ids ?? []).map((id) => `${p.id}/${id}`)
      : [...new Set([...(starter ? [`${p.id}/${starter}`] : []), ...ownRefs])];
    const fromChat = chatRefs.filter((r) => refProvider(r) === p.id && !listed.includes(r));
    groups.push({
      id: p.id, label: providerLabel(p), refs: [...listed, ...fromChat], blocked: cliProviderBlock(p, settings, cli),
      loading: own?.loading ?? (signIn && chatgpt.loading),
      error: own?.error ?? (signIn ? chatgpt.error ?? (chatgpt.expired && !chatgpt.ids ? 'the sign-in has expired; it is renewed with the next message, then refresh this list' : null) : null),
    });
  }
  const grouped = new Set(groups.flatMap((g) => g.refs));
  const others = chatRefs.filter((r) => !grouped.has(r));
  if (chosen && !grouped.has(chosen) && !others.includes(chosen)) others.unshift(chosen);
  if (others.length) groups.push({ id: '', label: 'Other', refs: others, loading: false, error: null });
  const shown = groups.map((g) => ({ ...g, refs: g.refs.filter(match) }));
  const typed = modelRefFromInput(query, settings);
  // A typed model of a provider the CLI configuration lacks would fail the same way.
  const offerTyped = typed && !shown.some((g) => g.refs.includes(typed)) && !groups.some((g) => g.blocked && g.id === refProvider(typed));
  // The note about docker-agent's list matters only for catalog providers: an endpoint lists its own.
  const note = settings.providers.some((p) => p.kind !== 'custom') ? chatNote : null;
  const several = groups.length > 1;
  return (
    <>
      <div className="flex items-center gap-1">
        <Input aria-label="Search or type a model" placeholder="Search or type a model…" className="h-7" value={query} autoFocus onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && typed && (offerTyped || shown.some((g) => !g.blocked && g.refs.includes(typed)))) onPick(typed); }} />
        {endpoints.length || hasChatGPT ? (
          <button className="flex size-7 shrink-0 items-center justify-center rounded-md hover:bg-accent" aria-label="Refresh models" title="List the models again" onClick={() => {
            for (const e of endpoints) void load(e.req, true);
            if (hasChatGPT && app) void chatgpt.load(app, true);
          }}>
            <RefreshCw className={cn('size-3.5', groups.some((g) => g.loading) && 'animate-spin')} />
          </button>
        ) : null}
      </div>
      <div className="max-h-72 overflow-auto">
        {noDefault ? null : (
          <button className={itemClass} onClick={() => onPick(null)}>
            <Check className={cn('mt-0.5 size-3.5 shrink-0', chosen ? 'invisible' : '')} />
            <span>Default ({defName})</span>
          </button>
        )}
        {shown.map((g) => (
          <div key={g.id || 'other'} role="group" aria-label={g.label}>
            {several && (g.refs.length || g.error || g.loading) ? <div className="px-2 pb-0.5 pt-1.5 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">{g.label}</div> : null}
            {g.refs.map((ref) => {
              const removed = providerRemoved(ref, settings);
              return (
                <button key={ref} className={cn(itemClass, g.blocked && 'cursor-not-allowed opacity-50 hover:bg-transparent')} disabled={!!g.blocked} title={g.blocked ? `${g.label}: ${g.blocked}` : undefined} aria-current={chosen === ref ? 'true' : undefined} onClick={() => onPick(ref)}>
                  <Check className={cn('mt-0.5 size-3.5 shrink-0', chosen === ref ? '' : 'invisible')} />
                  <span className="min-w-0 break-all">{ref}</span>
                  {agentDefault.has(ref) ? <span className="text-[11px] text-muted-foreground">(agent default)</span> : null}
                  {removed ? <span className="whitespace-nowrap text-[11px] text-destructive">(provider removed)</span> : null}
                </button>
              );
            })}
            {g.blocked && g.refs.length ? <div className="px-2 py-1 text-[11px] text-muted-foreground">{g.label} is {g.blocked}. Add it there, or turn the CLI configuration off in Settings.</div> : null}
            {g.loading && !g.refs.length ? <div className="px-2 py-1 text-[11px] text-muted-foreground">Listing the models of {g.label}…</div> : null}
            {g.error ? <div className="px-2 py-1 text-[11px] text-destructive">Couldn't list models{several ? ` of ${g.label}` : ''}: {g.error}</div> : null}
          </div>
        ))}
        {offerTyped ? (
          <button className={itemClass} onClick={() => onPick(typed)}>
            <Check className="invisible mt-0.5 size-3.5 shrink-0" />
            <span className="min-w-0 break-all">Use {typed}</span>
          </button>
        ) : null}
        {chatModels === null && !endpoints.length ? <div className="px-2 py-1 text-[11px] text-muted-foreground">Loading…</div> : null}
        {note ? <div className="px-2 py-1 text-[11px] text-muted-foreground">{note}</div> : null}
      </div>
    </>
  );
}

/** The trigger text of a model choice: the name, with the provider when it is not the default's. */
export function modelTriggerText(chosen: string | null, settings: ModelSettings, cliDefault: string | null = null): string {
  if (!chosen) return `Default (${defaultModelName(settings, cliDefault)})`;
  if (providerRemoved(chosen, settings)) return `${modelLabel(chosen)} (provider removed)`;
  const id = refProvider(chosen);
  const def = defaultModelRef(settings, cliDefault);
  if (def && id === refProvider(def)) return modelLabel(chosen);
  const p = settings.providers.find((x) => x.id === id);
  return `${p ? providerLabel(p) : id} · ${modelLabel(chosen)}`;
}

/** Sets (or with null clears) an agent's own default model in settings; no restart needed. */
export async function setAgentModel(agent: string, ref: string | null): Promise<void> {
  await useSettings.getState().update((cur) => {
    const next = { ...cur.agentModels };
    if (ref) next[agent] = ref;
    else delete next[agent];
    return { agentModels: next };
  });
}

/** Sets (or with null clears) the model of one member of the built-in team (1.1 M4). */
export async function setRoleModel(role: TeamRole, ref: string | null): Promise<void> {
  await useSettings.getState().update((cur) => {
    const team = { ...(cur.roleModels.team ?? {}) };
    if (ref) team[role] = ref;
    else delete team[role];
    return { roleModels: Object.keys(team).length ? { ...cur.roleModels, team } : {} };
  });
}

const ROLE_TEXT: Record<TeamRole, string> = {
  coder: 'Implements and tests changes',
  reviewer: 'Reviews the diff, read-only',
  tester: 'Runs tests and reproduces bugs',
  researcher: 'Searches the code and the web',
};

/** The model picker of one member of the built-in team. */
function RoleModelMenu({ role, onChanged }: { role: TeamRole; onChanged(): void }) {
  const settings = useSettings((s) => s.settings);
  const cliDefault = useCliInfo()?.defaultModel ?? null;
  const [open, setOpen, ref] = usePopover();
  const [error, setError] = useState<string | null>(null);
  const own = settings.roleModels.team?.[role] ?? null;
  const removed = own !== null && providerRemoved(own, settings);
  const pick = (r: string | null) => {
    setOpen(false);
    setError(null);
    setRoleModel(role, r).then(onChanged, (e: unknown) => setError(e instanceof Error ? e.message : String(e)));
  };
  return (
    <li>
      <div className="flex flex-col gap-1" ref={ref}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="w-24 font-mono text-[12px]">{role}</span>
        <button className={cn(triggerClass, 'h-7 w-fit')} aria-expanded={open} aria-label={`Model for ${role}`} onClick={() => setOpen(!open)}>
          <Cpu className="size-3.5 text-muted-foreground" />
          <span className="max-w-72 truncate">{own && !removed ? modelTriggerText(own, settings, cliDefault) : `Default (${defaultModelName(settings, cliDefault)})`}</span>
          <ChevronDown className="size-3 text-muted-foreground" />
        </button>
        <span className="text-[11px] text-muted-foreground">{ROLE_TEXT[role]}</span>
      </div>
      {open ? (
        <div role="group" aria-label={`Choose the model for ${role}`} className="flex w-80 flex-col gap-0.5 rounded-md border bg-popover p-1 shadow-md">
          <ModelList chosen={removed ? null : own} onPick={pick} />
        </div>
      ) : null}
      {removed ? <span className="text-[11px] text-destructive">The provider of {own} was removed; {role} uses the default model.</span> : null}
      {error ? <span className="text-[11px] text-destructive" role="alert">{error}</span> : null}
      </div>
    </li>
  );
}

/**
 * The Agents screen's "Models" of the built-in team (1.1 M4): one model per member, written into the
 * staged team file, so a change applies when the folder's runtime starts again.
 */
export function TeamRoleModels({ onReload }: { onReload: (() => void) | null }) {
  const [changed, setChanged] = useState(false);
  return (
    <section aria-label="Models" className="flex flex-col gap-1.5">
      <h3 className="text-[12px] font-semibold">Models</h3>
      <p className="text-[11px] text-muted-foreground">The team lead uses the model above (or the chat's). Each member can run on its own model; "Default" is the default model.</p>
      <ul className="flex flex-col gap-1.5">{TEAM_ROLES.map((r) => <RoleModelMenu key={r} role={r} onChanged={() => setChanged(true)} />)}</ul>
      {changed ? (
        <div role="status" className="flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
          Applies when this folder's agents are reloaded.
          {onReload ? (
            <button className={cn(triggerClass, 'h-6')} onClick={() => { setChanged(false); onReload(); }}>
              <RefreshCw className="size-3" /> Reload agents
            </button>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

/** The Agents screen's "Model" of one agent (0.5 milestone 3). */
export function AgentModelMenu({ agent, team, members = false }: { agent: string; team: boolean; /** The built-in team: its members have their own pickers. */ members?: boolean }) {
  const settings = useSettings((s) => s.settings);
  const cliDefault = useCliInfo()?.defaultModel ?? null;
  const [open, setOpen, ref] = usePopover();
  const [error, setError] = useState<string | null>(null);
  const own = settings.agentModels[agent] ?? null;
  const removed = own !== null && providerRemoved(own, settings);
  const pick = (r: string | null) => {
    setOpen(false);
    setError(null);
    setAgentModel(agent, r).catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)));
  };
  return (
    <div className="flex flex-col gap-1" ref={ref}>
      <button className={cn(triggerClass, 'h-7 w-fit')} aria-expanded={open} aria-label={`Model for ${agent}`} onClick={() => setOpen(!open)}>
        <Cpu className="size-3.5 text-muted-foreground" />
        <span className="max-w-72 truncate">{own && !removed ? modelTriggerText(own, settings, cliDefault) : `Default (${defaultModelName(settings, cliDefault)})`}</span>
        <ChevronDown className="size-3 text-muted-foreground" />
      </button>
      {open ? (
        <div role="group" aria-label={`Choose the model for ${agent}`} className="flex w-80 flex-col gap-0.5 rounded-md border bg-popover p-1 shadow-md">
          <ModelList chosen={removed ? null : own} onPick={pick} />
        </div>
      ) : null}
      <span className="text-[11px] text-muted-foreground">New chats with this agent start on it; existing chats keep their model.</span>
      {team && members ? <span className="text-[11px] text-muted-foreground">Applies to the team lead. The members' models are under Models.</span> : null}
      {team && !members ? <span className="text-[11px] text-muted-foreground">Applies to the team lead. Its sub-agents keep the models their file names.</span> : null}
      {removed ? <span className="text-[11px] text-destructive">The provider of {own} was removed; new chats with this agent use the default model.</span> : null}
      {error ? <span className="text-[11px] text-destructive" role="alert">{error}</span> : null}
    </div>
  );
}

export function ModelMenu({ entry }: { entry: ConversationEntry }) {
  const id = entry.sessionId;
  const chosen = useConversations((s) => s.folders[entry.folder]?.chats[id]?.model ?? null);
  const agent = useConversations((s) => s.folders[entry.folder]?.chats[id]?.agent ?? null);
  const setModel = useConversations((s) => s.setModel);
  const api = useFolderApi(entry.folder);
  const settings = useSettings((s) => s.settings);
  const cliDefault = useCliInfo()?.defaultModel ?? null;
  const [open, setOpen, ref] = usePopover();
  const [models, setModels] = useState<ModelChoice[] | null>(null);
  const [note, setNote] = useState<string | null>(null);

  useEffect(() => {
    if (!open || !api) return;
    setNote(null);
    // Listed by docker-agent only after the chat's first turn on this runtime (404 before).
    api.getSessionModels(id).then(
      (r) => setModels(r.models ?? []),
      () => {
        setModels([]);
        setNote('docker-agent lists models after the first message of this chat. You can type a model name.');
      },
    );
  }, [open, api, id]);

  const pick = (ref: string | null) => {
    setOpen(false);
    // Back to Default after an override: send the default once (docker-agent keeps an override).
    const reset = ref === null && chosen ? models?.find((m) => m.is_default)?.ref ?? defaultModelRef(settings, cliDefault) : null;
    void setModel(id, ref, reset);
  };

  return (
    <div className="relative min-w-0" ref={ref}>
      <button className={triggerClass} aria-expanded={open} aria-label="Model" title="Model for this chat" onClick={() => setOpen(!open)}>
        <Cpu className="size-3.5 shrink-0 text-muted-foreground" />
        <span className="max-w-44 truncate">{modelTriggerText(chosen, settings, cliDefault)}</span>
        <ChevronDown className="size-3 text-muted-foreground" />
      </button>
      {open ? (
        <div role="group" aria-label="Choose the model" className="absolute left-0 top-7 z-40 flex w-80 flex-col gap-0.5 rounded-md border bg-popover p-1 shadow-md">
          <ModelList chosen={chosen} onPick={pick} chatModels={models} chatNote={note} />
          {agent && chosen && settings.agentModels[agent] !== chosen ? (
            <button className={cn(itemClass, 'border-t text-muted-foreground')} onClick={() => { setOpen(false); void setAgentModel(agent, chosen); }}>
              <Check className="invisible mt-0.5 size-3.5 shrink-0" />
              <span>Use for {agent} by default</span>
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

export function PolicyMenu({ entry }: { entry: ConversationEntry }) {
  const setPolicy = useConversations((s) => s.setPolicy);
  const [open, setOpen, ref] = usePopover();
  const current = sessionPolicy(entry.session);
  const cur = POLICIES.find((p) => p.value === current) ?? POLICIES[0]!;
  const loose = current === 'autonomous';
  return (
    <div className="relative min-w-0" ref={ref}>
      <button className={cn(triggerClass, loose && 'border-destructive font-semibold text-destructive')} aria-expanded={open} aria-label="Permission mode" disabled={!entry.session} onClick={() => setOpen(!open)}>
        {loose ? <ShieldOff className="size-3.5 shrink-0" /> : <Shield className="size-3.5 shrink-0 text-muted-foreground" />}
        <span className="truncate">{cur.label}</span>
        <ChevronDown className="size-3 text-muted-foreground" />
      </button>
      {open ? (
        <div role="group" aria-label="Choose the permission mode" className="absolute left-0 top-7 z-40 flex w-80 flex-col gap-0.5 rounded-md border bg-popover p-1 shadow-md">
          {POLICIES.map((p) => (
            <button key={p.value || 'default'} className={itemClass} onClick={() => { setOpen(false); if (p.value !== current) void setPolicy(entry.sessionId, p.value as SafetyPolicy); }}>
              <Check className={cn('mt-0.5 size-3.5 shrink-0', p.value === current ? '' : 'invisible')} />
              <span className="flex min-w-0 flex-col">
                <span className={cn('font-medium', p.value === 'autonomous' && 'text-destructive')}>{p.label}</span>
                <span className="text-[11px] text-muted-foreground">{p.description}</span>
              </span>
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
