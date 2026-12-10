// The models a custom endpoint serves (roadmap 0.5 milestone 1), listed by `docker-agent-desktop-bridge list-models`
// (docs/ARCHITECTURE.md). The list is kept in memory per window and refreshed on demand; the
// key is read by the helper from DOCKER_AGENT_DESKTOP_HOME/.env and never passes through here.
import { create } from 'zustand';
import { join } from '../platform/paths.ts';
import { spawnHelper } from '../platform/proc.ts';
import { listBaseUrl, providerInfo, type ListKind } from './provider-info.ts';
import type { ProviderEntry, ProviderSettings } from './providers.ts';

export interface EndpointRequest {
  baseUrl: string;
  keyVar: string | null;
  /** DOCKER_AGENT_DESKTOP_HOME/.env; the helper reads keyVar from it (else from the environment). */
  envFile: string;
  /** A key typed but not saved yet ("Test" in the provider form); travels only on stdin. */
  key?: string;
  /** The list API (milestone 23); absent means OpenAI-compatible. */
  api?: Exclude<ListKind, 'none' | 'openai'>;
  /** A shorter timeout (local server discovery). */
  timeoutMs?: number;
}

/** Lists an endpoint's model ids; throws with the helper's message. */
export type ListModels = (req: EndpointRequest) => Promise<string[]>;

/** The other questions `docker-agent-desktop-bridge list-models` answers (milestone 23). */
export type ProviderCheckRequest =
  | (EndpointRequest & { request: string })
  | { credentials: 'aws' | 'gcp'; profile?: string };
export type ProviderCheckResult = { event: 'answered' } | { event: 'credentials'; found: boolean; source: string };
export type ProviderCheck = (req: ProviderCheckRequest) => Promise<ProviderCheckResult>;

export interface EndpointList {
  ids: string[] | null;
  error: string | null;
  loading: boolean;
}

export const endpointKey = (r: EndpointRequest) => `${r.baseUrl.replace(/\/+$/, '')}\n${r.keyVar ?? ''}\n${r.api ?? ''}`;

/** The request that lists one custom endpoint's models. */
export function requestFor(p: Extract<ProviderEntry, { kind: 'custom' }>, home: string): EndpointRequest {
  return { baseUrl: p.baseUrl, keyVar: p.keyVar, envFile: join(home, '.env') };
}

/** The request that lists a catalog provider's models, or null when its list cannot be read (milestone 23). */
export function catalogRequestFor(p: Extract<ProviderEntry, { kind: 'catalog' }>, home: string): EndpointRequest | null {
  const info = providerInfo(p.id);
  const baseUrl = listBaseUrl(p.id, p.options);
  if (!info || info.list === 'none' || !baseUrl) return null;
  return { baseUrl, keyVar: p.keyVar, envFile: join(home, '.env'), ...(info.list !== 'openai' ? { api: info.list } : {}) };
}

/** Every provider in settings whose models can be listed, with the request that lists them. */
export function endpointRequests(s: ProviderSettings, home: string | null | undefined): { provider: Exclude<ProviderEntry, { kind: 'environment' }>; req: EndpointRequest }[] {
  if (!home) return [];
  const out: { provider: Exclude<ProviderEntry, { kind: 'environment' }>; req: EndpointRequest }[] = [];
  for (const p of s.providers) {
    if (p.kind === 'custom') out.push({ provider: p, req: requestFor(p, home) });
    else if (p.kind === 'catalog') {
      const req = catalogRequestFor(p, home);
      if (req) out.push({ provider: p, req });
    }
  }
  return out;
}

/** Runs `docker-agent-desktop-bridge list-models` with one JSON line on stdin and returns its last event. */
async function helperEvent(bridge: string, line: object): Promise<Record<string, unknown>> {
  const proc = await spawnHelper(bridge, ['list-models']);
  let last: Record<string, unknown> | null = null;
  let error: string | null = null;
  proc.onLine((l) => {
    try {
      const ev = JSON.parse(l) as Record<string, unknown>;
      if (ev.event === 'error') error = typeof ev.message === 'string' ? ev.message : 'unknown error';
      else last = ev;
    } catch {
      // not JSON: ignore
    }
  });
  await proc.writeLine(JSON.stringify(line));
  await proc.closeStdin();
  const code = await proc.exited;
  if (last && code === 0) return last;
  throw new Error(error ?? (proc.stderrText().trim() || `docker-agent-desktop-bridge list-models exited with ${code}`));
}

export function helperListModels(bridge: string): ListModels {
  return async (req) => {
    const ev = await helperEvent(bridge, req);
    if (ev.event !== 'models' || !Array.isArray(ev.ids)) throw new Error('docker-agent-desktop-bridge list-models gave no model list');
    return ev.ids.filter((x): x is string => typeof x === 'string');
  };
}

export function helperProviderCheck(bridge: string): ProviderCheck {
  return async (req) => {
    const ev = await helperEvent(bridge, req);
    if (ev.event === 'answered') return { event: 'answered' };
    if (ev.event === 'credentials') return { event: 'credentials', found: ev.found === true, source: typeof ev.source === 'string' ? ev.source : '' };
    throw new Error('docker-agent-desktop-bridge list-models gave no answer');
  };
}

/** A local server answering on one of the usual ports (milestone 23 "Find servers on this computer"). */
export interface LocalServer { id: string; label: string; baseUrl: string; models: string[] }

/** The usual loopback addresses: Ollama, LM Studio, vLLM, LocalAI and Docker Model Runner's host port. */
export const LOCAL_CANDIDATES: { id: string; label: string; baseUrl: string }[] = [
  { id: 'ollama', label: 'Ollama', baseUrl: 'http://localhost:11434/v1' },
  { id: 'lmstudio', label: 'LM Studio', baseUrl: 'http://localhost:1234/v1' },
  { id: 'vllm', label: 'vLLM', baseUrl: 'http://localhost:8000/v1' },
  { id: 'localai', label: 'LocalAI', baseUrl: 'http://localhost:8080/v1' },
  { id: 'dmr', label: 'Docker Model Runner', baseUrl: 'http://localhost:12434/engines/v1' },
];

/** Asks each candidate for its models at once, 500 ms each; returns those that answered, in candidate order. */
export async function discoverLocal(list: ListModels, candidates = LOCAL_CANDIDATES): Promise<LocalServer[]> {
  const found = await Promise.all(candidates.map(async (c) => {
    try {
      return { ...c, models: await list({ baseUrl: c.baseUrl, keyVar: null, envFile: '', timeoutMs: 500 }) };
    } catch {
      return null;
    }
  }));
  return found.filter((x): x is LocalServer => x !== null);
}

interface EndpointModelsStore {
  lists: Record<string, EndpointList>;
  runner: ListModels | null;
  /** Test requests and cloud login checks (milestone 23). */
  check: ProviderCheck | null;
  setRunner(r: ListModels | null, check?: ProviderCheck | null): void;
  /** Lists the endpoint's models once; `force` lists them again (the refresh button). */
  load(req: EndpointRequest, force?: boolean): Promise<void>;
}

const inFlight = new Map<string, Promise<void>>();

export const useEndpointModels = create<EndpointModelsStore>((set, get) => ({
  lists: {},
  runner: null,
  check: null,
  setRunner: (runner, check = null) => set({ runner, check }),
  async load(req, force = false) {
    const key = endpointKey(req);
    const cur = get().lists[key];
    if (inFlight.has(key)) return inFlight.get(key);
    if (cur?.ids && !force) return;
    const runner = get().runner;
    if (!runner) return;
    const put = (l: EndpointList) => set({ lists: { ...get().lists, [key]: l } });
    put({ ids: cur?.ids ?? null, error: null, loading: true });
    const p = runner(req).then(
      (ids) => put({ ids, error: null, loading: false }),
      (e: unknown) => put({ ids: null, error: e instanceof Error ? e.message : String(e), loading: false }),
    ).finally(() => inFlight.delete(key));
    inFlight.set(key, p);
    return p;
  },
}));
