// Several providers at once (roadmap 0.5 milestone 2, docs/ARCHITECTURE.md): the entries of
// settings.json `providers`, their ids and key variables, and the migration of the 0.4 `provider`.
import { EXTRA_ROUTES, providerInfo, ROUTE_IDS, type FieldName } from './provider-info.ts';
import { CATALOG_PROVIDERS } from './providers.generated.ts';

/** Plain values of a catalog provider or route (milestone 23): never secrets. */
export type ProviderOptions = Partial<Record<FieldName, string>>;

export type ProviderEntry =
  | { id: string; kind: 'custom'; label: string; baseUrl: string; keyVar: string | null }
  | { id: string; kind: 'catalog'; keyVar: string | null; options?: ProviderOptions }
  | { id: 'environment'; kind: 'environment' };

/** The 0.4 `provider` field, read only to migrate it. */
export type LegacyProvider =
  | { kind: 'catalog'; name: string; model: string; keyVar: string | null }
  | { kind: 'custom'; baseUrl: string; model: string; hasKey: boolean }
  | { kind: 'environment' };

export interface ProviderSettings {
  providers: ProviderEntry[];
  /** `<id>/<model>`; null only when the list is [environment]. */
  defaultModel: string | null;
}

/** The variable of the endpoint migrated from 0.4. */
export const ENDPOINT_KEY_VAR = 'DOCKER_AGENT_DESKTOP_ENDPOINT_KEY';

/**
 * Every provider name of docker-agent's catalog at the pinned version (generated from
 * pkg/model/provider/catalog/providers.json), plus Docker Agent's routes such as `vertex`. A custom
 * endpoint must not take one of these names.
 */
export const CATALOG_IDS: ReadonlySet<string> = new Set([...CATALOG_PROVIDERS.map((p) => p.name), ...ROUTE_IDS]);

/** The catalog provider a route or catalog id runs on (`vertex` runs on `google`). */
export const underlyingProvider = (id: string) => EXTRA_ROUTES.find((r) => r.id === id)?.provider ?? id;

const FIELD_RULES: Record<FieldName, { re: RegExp; problem: string }> = {
  baseUrl: { re: /^https?:\/\/\S+$/, problem: 'The address must start with http:// or https:// and must not contain credentials.' },
  apiVersion: { re: /^[\w.-]{1,40}$/, problem: 'The API version is letters, digits, "." and "-" only.' },
  accountId: { re: /^[A-Za-z0-9]{1,64}$/, problem: 'The account id is letters and digits only.' },
  gatewayId: { re: /^[A-Za-z0-9_-]{1,64}$/, problem: 'The gateway id is letters, digits, "-" and "_" only.' },
  region: { re: /^[a-z]{2}(-[a-z]+)+-\d{1,2}$/, problem: 'Enter an AWS region such as us-east-1.' },
  profile: { re: /^[\w.+@-]{1,64}$/, problem: 'The profile name is letters, digits and . + @ - _ only.' },
  project: { re: /^[a-z][a-z0-9-]{4,61}[a-z0-9]$/, problem: 'Enter a Google Cloud project id (lower case letters, digits and "-").' },
  location: { re: /^[a-z0-9-]{1,40}$/, problem: 'Enter a location such as us-central1 or global.' },
};
/** Fields a provider cannot do without; the others are optional. */
const REQUIRED: Record<string, FieldName[]> = {
  azure: ['baseUrl'], 'cloudflare-workers-ai': ['accountId'], 'cloudflare-ai-gateway': ['accountId', 'gatewayId'],
  'amazon-bedrock': ['region'], vertex: ['project', 'location'],
};

/** The checked options of a provider: only its own fields, trimmed, empty ones left out. */
export function cleanOptions(id: string, raw: ProviderOptions | undefined): { options: ProviderOptions } | { error: string } {
  const fields = providerInfo(id)?.fields ?? [];
  const options: ProviderOptions = {};
  for (const f of fields) {
    const v = raw?.[f]?.trim() ?? '';
    if (!v) {
      if (REQUIRED[id]?.includes(f)) return { error: `Enter the ${FIELD_LABELS[f].toLowerCase()}.` };
      continue;
    }
    if (!FIELD_RULES[f].re.test(v) || (f === 'baseUrl' && !validBaseUrl(v))) return { error: FIELD_RULES[f].problem };
    options[f] = v;
  }
  return { options };
}

export const FIELD_LABELS: Record<FieldName, string> = {
  baseUrl: 'Address', apiVersion: 'API version', accountId: 'Account id', gatewayId: 'Gateway id',
  region: 'Region', profile: 'AWS profile', project: 'Project id', location: 'Location',
};

/**
 * The address docker-agent calls for a Cloudflare provider: the catalog's template with the
 * account (and gateway) id filled in, so config.yaml holds it and no `${VAR}` needs the environment.
 */
export function templateBaseUrl(id: string, o: ProviderOptions): string | null {
  const t = CATALOG_PROVIDERS.find((p) => p.name === id)?.baseUrl;
  if (!t?.includes('${')) return null;
  return t.replace('${CLOUDFLARE_ACCOUNT_ID}', o.accountId ?? '').replace('${CLOUDFLARE_GATEWAY_ID}', o.gatewayId ?? '');
}

const ID = /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/;
const VAR = /^[A-Za-z_][A-Za-z0-9_]*$/;
const MODEL_REF = /^[\w.:@+-]+\/[\w./:@+-]{1,200}$/;

/** Why `id` cannot be a custom endpoint's id among `taken`, or null. */
export function customIdProblem(id: string, taken: Iterable<string>): string | null {
  if (!ID.test(id)) return 'The id must be 1–40 characters of a–z, 0–9 and "-", not starting or ending with "-".';
  if (CATALOG_IDS.has(id)) return `"${id}" is the name of a catalog provider.`;
  if (id === 'environment') return '"environment" is reserved.';
  if ([...taken].includes(id)) return `A provider with the id "${id}" exists already.`;
  return null;
}

/** The id for a new custom endpoint, made from its label: lower case, [a-z0-9-], -2, -3… when taken. */
export function customIdFromLabel(label: string, taken: Iterable<string>): string {
  const t = new Set(taken);
  const base = label.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '').slice(0, 34).replace(/-$/, '') || 'endpoint';
  for (let n = 1; ; n++) {
    const id = n === 1 ? base : `${base}-${n}`;
    if (!customIdProblem(id, t)) return id;
  }
}

/** DOCKER_AGENT_DESKTOP_KEY_<ID>: upper case, "-" becomes "_". */
export const customKeyVar = (id: string) => `DOCKER_AGENT_DESKTOP_KEY_${id.toUpperCase().replace(/-/g, '_')}`;

/**
 * Catalog providers that take a browser sign-in instead of a key: docker-agent reads the login from
 * its config folder (`docker-agent-desktop-bridge chatgpt`, docs/ARCHITECTURE.md).
 */
export const SIGN_IN_PROVIDERS: ReadonlySet<string> = new Set(['chatgpt']);
const STALE_SIGN_IN_KEYS = ['CHATGPT_OAUTH_TOKEN'];

/**
 * The catalog default model of a provider name, or null. None for a sign-in provider: its models
 * come only from the signed-in account (`docker-agent-desktop-bridge chatgpt models`), because the catalog's
 * default can be one the account may not use (0.7.1: `gpt-5.6`).
 */
export const catalogDefaultModel = (name: string): string | null =>
  (SIGN_IN_PROVIDERS.has(name) ? null : CATALOG_PROVIDERS.find((p) => p.name === underlyingProvider(name))?.defaultModel ?? null);

/**
 * The catalog key variable of a provider name (first envVars entry), or null: also for sign-in
 * providers and routes that use the computer's cloud login (`vertex`).
 */
export const catalogKeyVar = (name: string) => (SIGN_IN_PROVIDERS.has(name) || ROUTE_IDS.has(name) ? null : CATALOG_PROVIDERS.find((p) => p.name === name)?.envVars[0] ?? null);

function validBaseUrl(u: unknown): u is string {
  if (typeof u !== 'string') return false;
  try {
    const x = new URL(u);
    return (x.protocol === 'http:' || x.protocol === 'https:') && !x.username && !x.password;
  } catch {
    return false;
  }
}

/** The valid entries of a `providers` value; invalid and duplicate entries are left out. */
export function parseProviders(v: unknown): ProviderEntry[] {
  if (!Array.isArray(v)) return [];
  const out: ProviderEntry[] = [];
  const ids = new Set<string>();
  for (const e of v) {
    if (!e || typeof e !== 'object') continue;
    const o = e as Record<string, unknown>;
    const keyVar = typeof o.keyVar === 'string' && VAR.test(o.keyVar) ? o.keyVar : null;
    let entry: ProviderEntry | null = null;
    if (o.kind === 'environment') entry = { id: 'environment', kind: 'environment' };
    // A sign-in provider never has a key (0.7.0 saved CHATGPT_OAUTH_TOKEN for chatgpt).
    else if (o.kind === 'catalog' && typeof o.id === 'string' && CATALOG_IDS.has(o.id)) {
      // Options that no longer pass the checks are dropped, not the provider.
      const opts = o.options && typeof o.options === 'object' ? cleanOptions(o.id, o.options as ProviderOptions) : null;
      const options = opts && 'options' in opts && Object.keys(opts.options).length ? opts.options : null;
      entry = { id: o.id, kind: 'catalog', keyVar: SIGN_IN_PROVIDERS.has(o.id) || ROUTE_IDS.has(o.id) ? null : keyVar, ...(options ? { options } : {}) };
    }
    else if (o.kind === 'custom' && typeof o.id === 'string' && !customIdProblem(o.id, []) && validBaseUrl(o.baseUrl)) {
      entry = { id: o.id, kind: 'custom', label: typeof o.label === 'string' && o.label.trim() ? o.label.trim() : o.id, baseUrl: o.baseUrl, keyVar };
    }
    if (!entry || ids.has(entry.id)) continue;
    ids.add(entry.id);
    out.push(entry);
  }
  return out;
}

/** The 0.4 `provider` as a list and a default model. */
export function migrateProvider(p: LegacyProvider | null): ProviderSettings {
  if (!p) return { providers: [], defaultModel: null };
  if (p.kind === 'environment') return { providers: [{ id: 'environment', kind: 'environment' }], defaultModel: null };
  if (p.kind === 'catalog') {
    if (!CATALOG_IDS.has(p.name)) return { providers: [], defaultModel: null };
    return { providers: [{ id: p.name, kind: 'catalog', keyVar: p.keyVar }], defaultModel: `${p.name}/${p.model}` };
  }
  if (!validBaseUrl(p.baseUrl)) return { providers: [], defaultModel: null };
  return {
    providers: [{ id: 'endpoint', kind: 'custom', label: 'Endpoint', baseUrl: p.baseUrl, keyVar: p.hasKey ? ENDPOINT_KEY_VAR : null }],
    defaultModel: `endpoint/${p.model}`,
  };
}

export function parseLegacyProvider(p: unknown): LegacyProvider | null {
  if (!p || typeof p !== 'object') return null;
  const o = p as Record<string, unknown>;
  if (o.kind === 'catalog' && typeof o.name === 'string' && typeof o.model === 'string') {
    return { kind: 'catalog', name: o.name, model: o.model, keyVar: typeof o.keyVar === 'string' ? o.keyVar : null };
  }
  if (o.kind === 'custom' && typeof o.baseUrl === 'string' && typeof o.model === 'string') {
    return { kind: 'custom', baseUrl: o.baseUrl, model: o.model, hasKey: o.hasKey === true };
  }
  if (o.kind === 'environment') return { kind: 'environment' };
  return null;
}

/** A model ref's provider id (the part before the first "/"). */
export const refProvider = (ref: string) => (ref.includes('/') ? ref.slice(0, ref.indexOf('/')) : '');

export const onlyEnvironment = (s: ProviderSettings) => s.providers.length === 1 && s.providers[0]!.kind === 'environment';

/** A default model that is a model ref, or null. */
export function parseDefaultModel(v: unknown): string | null {
  return typeof v === 'string' && MODEL_REF.test(v) ? v : null;
}

/** The setup screen is needed while there is no provider, or no default model outside [environment]. */
export const providersConfigured = (s: ProviderSettings) => s.providers.length > 0 && (s.defaultModel !== null || onlyEnvironment(s));

/** The label shown for a provider. */
export function providerLabel(p: ProviderEntry): string {
  if (p.kind === 'custom') return p.label;
  if (p.kind === 'environment') return 'Environment';
  return p.id;
}

/** True when the ref's provider is not in the list (a chat kept a ref of a removed provider). */
export function providerRemoved(ref: string, s: ProviderSettings): boolean {
  const id = refProvider(ref);
  if (!id) return false;
  if (s.providers.some((p) => p.id === id)) return false;
  // With [environment] in the list docker-agent may use any catalog provider from the environment.
  return !(s.providers.some((p) => p.kind === 'environment') && CATALOG_IDS.has(id));
}

/** Keys to write into or remove from DOCKER_AGENT_DESKTOP_HOME/.env with a provider change (names only for remove). */
export interface KeyChanges { set: { name: string; value: string }[]; remove: string[] }

export type ProviderDraft =
  /** `cloudLogin`: Amazon Bedrock with the computer's AWS credentials instead of a key. */
  | { kind: 'catalog'; name: string; options?: ProviderOptions; cloudLogin?: boolean }
  | { kind: 'custom'; label: string; baseUrl: string }
  | { kind: 'environment' };

export type ChangeResult = { next: ProviderSettings; keys: KeyChanges } | { error: string };

/**
 * Adds a provider (`editId` null) or changes one. `key` is a newly typed key ('' keeps the saved
 * one). `defaultModel` is used when the settings have no default model yet (the first provider);
 * a bare name gets the new provider's id as prefix.
 */
export function saveProviderDraft(s: ProviderSettings, editId: string | null, d: ProviderDraft, key: string, defaultModel: string): ChangeResult {
  const others = s.providers.filter((p) => p.id !== editId);
  const old = editId ? s.providers.find((p) => p.id === editId) : undefined;
  if (editId && !old) return { error: 'This provider no longer exists.' };
  let entry: ProviderEntry;
  if (d.kind === 'environment') {
    if (others.some((p) => p.kind === 'environment')) return { error: 'The environment is in the list already.' };
    entry = { id: 'environment', kind: 'environment' };
  } else if (d.kind === 'catalog') {
    const id = old?.kind === 'catalog' ? old.id : d.name;
    if (!CATALOG_IDS.has(id)) return { error: 'Choose a provider.' };
    if (others.some((p) => p.id === id)) return { error: `${id} is in the list already.` };
    const opts = cleanOptions(id, d.options);
    if ('error' in opts) return opts;
    const options = opts.options;
    const keyVar = SIGN_IN_PROVIDERS.has(id) || (id === 'amazon-bedrock' && d.cloudLogin) ? null : catalogKeyVar(id) ?? (old?.kind === 'catalog' ? old.keyVar : null);
    entry = { id, kind: 'catalog', keyVar, ...(Object.keys(options).length ? { options } : {}) };
  } else {
    const label = d.label.trim();
    if (!label) return { error: 'Enter a name for the endpoint.' };
    if (!validBaseUrl(d.baseUrl.trim())) return { error: 'The endpoint URL must start with http:// or https:// and must not contain credentials.' };
    // The id never changes once saved: chats store refs with it.
    const id = old?.kind === 'custom' ? old.id : customIdFromLabel(label, others.map((p) => p.id));
    const keyVar = old?.kind === 'custom' && old.keyVar ? old.keyVar : key ? customKeyVar(id) : null;
    entry = { id, kind: 'custom', label, baseUrl: d.baseUrl.trim(), keyVar };
  }
  const keyName = entry.kind === 'environment' ? null : entry.keyVar;
  const keys: KeyChanges = {
    set: key && keyName ? [{ name: keyName, value: key }] : [],
    // A token that 0.7.0 saved for chatgpt would win over the sign-in (the env file comes first).
    remove: entry.kind === 'catalog' && SIGN_IN_PROVIDERS.has(entry.id) ? STALE_SIGN_IN_KEYS : [],
  };
  if (key && !keyName) return { error: 'This provider takes no key.' };
  const providers = old ? s.providers.map((p) => (p.id === editId ? entry : p)) : [...s.providers, entry];
  let def = s.defaultModel;
  if (!def && entry.kind !== 'environment') {
    const m = defaultModel.trim();
    if (!m) return { error: 'Enter the default model.' };
    def = m.includes('/') ? m : `${entry.id}/${m}`;
    if (!MODEL_REF.test(def)) return { error: 'Enter a model name (letters, digits and . / : @ + - _ only).' };
  }
  const next = { providers, defaultModel: def };
  if (!providersConfigured(next)) return { error: 'Choose a default model.' };
  return { next, keys };
}

/**
 * Removes a provider and its key line (unless another provider uses the same variable). The last
 * provider and the default model's provider cannot be removed; chats that used it stay as they are.
 */
export function removeProvider(s: ProviderSettings, id: string): ChangeResult {
  const p = s.providers.find((x) => x.id === id);
  if (!p) return { error: 'This provider no longer exists.' };
  const providers = s.providers.filter((x) => x.id !== id);
  if (!providers.length) return { error: 'Add another provider before removing the last one.' };
  if (s.defaultModel && refProvider(s.defaultModel) === id) return { error: 'The default model uses this provider. Choose another default model first.' };
  const next = { providers, defaultModel: s.defaultModel };
  if (!providersConfigured(next)) return { error: 'Choose a default model first.' };
  const keyVar = p.kind === 'environment' ? null : p.keyVar;
  const shared = keyVar !== null && providers.some((x) => x.kind !== 'environment' && x.keyVar === keyVar);
  return { next, keys: { set: [], remove: keyVar && !shared ? [keyVar] : [] } };
}
