// Model choice per chat (roadmap 0.3 milestone 2, several providers since 0.5 milestone 2): what
// "Default" means for the providers in settings, and how a typed model name becomes a model
// reference for the run request.
import type { SafetyPolicy } from '../sdk/index.ts';
import { parseDefaultModel, providerRemoved, refProvider, type ProviderSettings } from './providers.ts';

/** Settings as the model menus read them: with `cliConfig` on, the CLI configuration is used. */
export type ModelSettings = ProviderSettings & { cliConfig?: boolean };

/**
 * The model "Default" stands for, or null (docker-agent chooses). Without the CLI configuration it
 * is what DOCKER_AGENT_DEFAULT_MODEL is set to; with it, the CLI `default_model` (`cliDefault`),
 * since the desktop's default is not passed then (1.2 M3).
 */
export function defaultModelRef(s: ModelSettings, cliDefault: string | null = null): string | null {
  return s.cliConfig ? cliDefault : s.defaultModel;
}

/** "Default (<name>)" label: the default model's name. */
export function defaultModelName(s: ModelSettings, cliDefault: string | null = null): string {
  const ref = defaultModelRef(s, cliDefault);
  return ref ? modelLabel(ref) : 'chosen by docker-agent';
}

/**
 * Why a provider set up here cannot be used while the CLI configuration is, or null (1.2 M3).
 * docker-agent knows the catalog providers itself (their keys come from the CLI `.env` or the
 * environment, which Docker Agent never reads); an endpoint defined only here is unknown to it
 * unless the CLI `config.yaml` names a provider of that name.
 */
export function cliProviderBlock(p: ProviderSettings['providers'][number], s: ModelSettings, cli: { providers: string[]; error?: string | null } | null): string | null {
  if (!s.cliConfig || !cli || p.kind !== 'custom' || cli.providers.includes(p.id)) return null;
  // An unreadable config.yaml is not one that "names no providers" (1.2 review finding 5).
  if (cli.error) return `the Docker Agent CLI configuration could not be read: ${cli.error}`;
  return `not in the Docker Agent CLI configuration (its config.yaml names ${cli.providers.length ? cli.providers.join(', ') : 'no providers'})`;
}

/**
 * A typed model: "provider/name" is used as is; a bare name gets the prefix of the default
 * model's provider, else of the first custom or catalog provider. Returns null for text that
 * cannot be a model reference.
 */
export function modelRefFromInput(input: string, s: ProviderSettings): string | null {
  const t = input.trim();
  if (!t || /\s/.test(t) || !/^[\w./:@+-]{1,200}$/.test(t)) return null;
  if (t.includes('/')) return t;
  const id = (s.defaultModel ? refProvider(s.defaultModel) : '') || s.providers.find((p) => p.kind !== 'environment')?.id;
  return id ? `${id}/${t}` : null;
}

/** settings.json `agentModels` (0.5 milestone 3): agent name -> model ref. */
export type AgentModels = Record<string, string>;

/** The valid entries of an `agentModels` value. */
export function parseAgentModels(v: unknown): AgentModels {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return {};
  const out: AgentModels = {};
  for (const [agent, ref] of Object.entries(v as Record<string, unknown>)) {
    const r = parseDefaultModel(ref);
    if (agent && r) out[agent] = r;
  }
  return out;
}

/** The members of the built-in team that can have their own model (1.1 M4); the lead uses `agentModels.team`. */
export const TEAM_ROLES = ['coder', 'reviewer', 'tester', 'researcher'] as const;
export type TeamRole = (typeof TEAM_ROLES)[number];

/** settings.json `roleModels` (1.1 M4): `{ team: { coder?: ref, reviewer?: ref, tester?: ref, researcher?: ref } }`. */
export type RoleModels = { team?: Partial<Record<TeamRole, string>> };

/** The valid entries of a `roleModels` value: only the built-in team's roles, only model refs. */
export function parseRoleModels(v: unknown): RoleModels {
  const team = v && typeof v === 'object' && !Array.isArray(v) ? (v as { team?: unknown }).team : undefined;
  if (!team || typeof team !== 'object' || Array.isArray(team)) return {};
  const out: Partial<Record<TeamRole, string>> = {};
  for (const role of TEAM_ROLES) {
    const r = parseDefaultModel((team as Record<string, unknown>)[role]);
    if (r) out[role] = r;
  }
  return Object.keys(out).length ? { team: out } : {};
}

/** The team roles whose chosen model is written into the staged team file: a removed provider's is left out. */
export function teamRoleRefs(s: ProviderSettings & { roleModels?: RoleModels }): Partial<Record<TeamRole, string>> {
  const out: Partial<Record<TeamRole, string>> = {};
  for (const role of TEAM_ROLES) {
    const ref = s.roleModels?.team?.[role];
    if (ref && !providerRemoved(ref, s)) out[role] = ref;
  }
  return out;
}

/** An agent's own default model; null when it has none or its provider was removed. */
export function agentModel(agent: string, s: ProviderSettings & { agentModels?: AgentModels }): string | null {
  const ref = s.agentModels?.[agent];
  return ref && !providerRemoved(ref, s) ? ref : null;
}

/**
 * The model a new chat stores when it is created (docs/ARCHITECTURE.md): the model chosen in the
 * "+" picker (null = the default model), else the agent's model, else null (the default model).
 * A chat keeps it afterwards, so changing the agent's model does not change existing chats; the
 * run sends the chat's model (an empty one leaves docker-agent on DOCKER_AGENT_DEFAULT_MODEL).
 */
export function newChatModel(picked: string | null | undefined, agent: string, s: ProviderSettings & { agentModels?: AgentModels }): string | null {
  if (picked !== undefined) return picked;
  return agentModel(agent, s);
}

/** The model a run of a chat uses: the chat's own choice, else the agent's model, else the default. */
export function effectiveModel(chatModel: string | null, agent: string, s: ProviderSettings & { agentModels?: AgentModels }): string | null {
  return chatModel ?? agentModel(agent, s) ?? s.defaultModel;
}

/** The model name part of a reference, for display. */
export const modelLabel = (ref: string) => ref.slice(ref.indexOf('/') + 1) || ref;

/**
 * docker-agent's safety policies (pkg/session/session.go, pkg/runtime/toolexec/permissions.go;
 * checked against the mock in test/integration/composer.test.ts). '' is the policy of a chat that
 * never chose one.
 */
export const POLICIES: { value: SafetyPolicy | ''; label: string; description: string }[] = [
  { value: 'strict', label: 'Ask for everything', description: 'Every tool call waits for your approval, also reading files.' },
  { value: '', label: 'Ask before changes', description: 'Read-only tools run; writes, commands and other tools wait for your approval.' },
  { value: 'balanced', label: 'Allow safe commands', description: 'Read-only tools and commands docker-agent classifies as safe run; the rest asks.' },
  { value: 'restricted', label: 'Safe only, never ask', description: 'Read-only tools and safe commands run; everything else is refused without asking.' },
  { value: 'autonomous', label: 'Allow everything', description: 'Every tool call runs without asking, including writes and shell commands.' },
];

/** The effective policy of a session: a chat that never chose one but has auto-approve on is autonomous. */
export function sessionPolicy(s: { safety_policy?: string; tools_approved?: boolean } | null): SafetyPolicy | '' {
  const p = s?.safety_policy ?? '';
  if (!p) return s?.tools_approved ? 'autonomous' : '';
  // Legacy values as docker-agent normalises them; anything unknown counts as strict.
  if (p === 'unsafe') return 'autonomous';
  if (p === 'safer' || p === 'safe-auto') return 'balanced';
  return POLICIES.some((x) => x.value === p) ? (p as SafetyPolicy) : 'strict';
}
