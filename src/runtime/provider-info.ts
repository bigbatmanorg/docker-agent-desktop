// What the provider gallery shows for each provider (roadmap 0.8 milestone 23): name, group, a
// one-line description, where a key is made, the upstream docs page, how it is set up and how its
// models are listed. Hand-written next to the generated catalog; test/provider-info.test.ts fails
// when a catalog entry has no info. Descriptions and links come from docker-agent's
// docs/providers/<name>/index.md at the pinned tag (docs/PROVIDERS.md lists the sources).
import { CATALOG_PROVIDERS } from './providers.generated.ts';

export type ProviderGroup = 'makers' | 'subscriptions' | 'routers' | 'hosts' | 'cloud' | 'local';
export const GROUPS: { id: ProviderGroup; label: string }[] = [
  { id: 'makers', label: 'Model makers' },
  { id: 'subscriptions', label: 'Subscriptions' },
  { id: 'routers', label: 'Routers and gateways' },
  { id: 'hosts', label: 'Fast and open-model hosts' },
  { id: 'cloud', label: 'Cloud platforms' },
  { id: 'local', label: 'On this computer' },
];

/** key: a key only; fields: a key (or cloud login) plus plain values; sign-in: a browser sign-in; cloud: the computer's cloud login; local: a server on this computer. */
export type SetupKind = 'key' | 'fields' | 'sign-in' | 'cloud' | 'local';
export const SETUP_BADGE: Record<SetupKind, string> = { key: 'Key', fields: 'Key', 'sign-in': 'Sign in', cloud: 'Cloud account', local: 'Local' };

/** How the models of a provider are listed: OpenAI-compatible GET /models, a provider's own list API, or not at all. */
export type ListKind = 'openai' | 'anthropic' | 'google' | 'none';

/** Plain values a provider needs besides its key; stored in settings.json, written into config.yaml. */
export type FieldName = 'baseUrl' | 'apiVersion' | 'accountId' | 'gatewayId' | 'region' | 'profile' | 'project' | 'location';

export interface ProviderInfo {
  label: string;
  group: ProviderGroup;
  description: string;
  /** The page where a key (or account) is made. */
  keyUrl: string | null;
  docsUrl: string;
  setup: SetupKind;
  list: ListKind;
  fields?: FieldName[];
}

const docs = (dir: string) => `https://docs.docker.com/ai/docker-agent/providers/${dir}/`;
const key = (label: string, group: ProviderGroup, description: string, keyUrl: string, dir: string, list: ListKind = 'openai'): ProviderInfo =>
  ({ label, group, description, keyUrl, docsUrl: docs(dir), setup: 'key', list });

/** Every catalog provider of the pinned docker-agent. */
export const PROVIDER_INFO: Record<string, ProviderInfo> = {
  anthropic: key('Anthropic', 'makers', 'Claude models from Anthropic.', 'https://platform.claude.com/', 'anthropic', 'anthropic'),
  openai: key('OpenAI', 'makers', 'GPT models from OpenAI.', 'https://platform.openai.com/api-keys', 'openai'),
  chatgpt: { label: 'ChatGPT', group: 'subscriptions', description: 'Your ChatGPT Plus, Pro or Business plan, by signing in. No API key.', keyUrl: null, docsUrl: docs('chatgpt'), setup: 'sign-in', list: 'none' },
  'github-copilot': key('GitHub Copilot', 'subscriptions', 'Copilot’s hosted models through your GitHub subscription; a token with the copilot scope.', 'https://github.com/settings/tokens', 'github-copilot', 'none'),
  google: key('Google Gemini', 'makers', 'Gemini models with a Gemini API key.', 'https://aistudio.google.com/apikey', 'google', 'google'),
  mistral: key('Mistral AI', 'makers', 'Mistral’s own models.', 'https://console.mistral.ai/', 'mistral'),
  openrouter: key('OpenRouter', 'routers', 'Hundreds of models from many makers behind one key.', 'https://openrouter.ai/settings/keys', 'openrouter'),
  'api-route': key('API Route', 'routers', 'Models from several makers behind one key.', 'https://api-route.com', 'api-route'),
  lunaroute: key('Lunaroute', 'routers', 'A gateway to models from several makers.', 'https://lunaroute.com/', 'lunaroute'),
  orcarouter: key('OrcaRouter', 'routers', 'A router that can pick the model for you.', 'https://www.orcarouter.ai', 'orcarouter'),
  atlascloud: key('Atlas Cloud', 'hosts', 'Hosted open and closed models.', 'https://www.atlascloud.ai/docs/api-keys', 'atlascloud'),
  popnow: key('PopNow', 'routers', 'A gateway to models from several makers.', 'https://popnow.ai/api/console/keys', 'popnow'),
  opper: key('Opper', 'routers', 'A gateway to models from several makers.', 'https://platform.opper.ai', 'opper'),
  runcrate: key('Runcrate', 'hosts', 'Hosted open models.', 'https://www.runcrate.ai/dashboard/api-keys', 'runcrate'),
  cloudgpu: key('CloudGPU', 'hosts', 'Hosted open models.', 'https://cloudgpu.app/', 'cloudgpu'),
  obscurify: key('Obscurify.ai', 'routers', 'A gateway to models from several makers.', 'https://obscurify.ai/account', 'obscurify'),
  hopbase: key('HopBase', 'routers', 'A gateway to models from several makers.', 'https://api.hop-base.com/login', 'hopbase'),
  straitly: key('Straitly', 'hosts', 'Hosted open models.', 'https://straitly.ai/app/keys', 'straitly'),
  morse: key('Morse', 'hosts', 'Hosted open models.', 'https://console.trymorse.ai', 'morse'),
  baseten: key('Baseten', 'hosts', 'Hosted open models.', 'https://www.baseten.co/', 'baseten'),
  ovhcloud: key('OVHcloud AI Endpoints', 'hosts', 'Open models hosted in Europe.', 'https://endpoints.ai.cloud.ovh.net/', 'ovhcloud'),
  daoxe: key('DaoXE', 'routers', 'A gateway to models from several makers.', 'https://daoxe.com', 'daoxe'),
  groq: key('Groq', 'hosts', 'Very fast inference of open models.', 'https://console.groq.com/keys', 'groq'),
  'fireworks-ai': key('Fireworks AI', 'hosts', 'Fast inference of open models.', 'https://fireworks.ai/account/api-keys', 'fireworks'),
  deepseek: key('DeepSeek', 'makers', 'DeepSeek’s own models.', 'https://platform.deepseek.com/api_keys', 'deepseek'),
  cerebras: key('Cerebras', 'hosts', 'Very fast inference of open models.', 'https://cloud.cerebras.ai/', 'cerebras'),
  togetherai: key('Together AI', 'hosts', 'Many open models.', 'https://api.together.ai/settings/api-keys', 'together'),
  huggingface: key('Hugging Face', 'hosts', 'Inference Providers: open models from many hosts with a Hugging Face token.', 'https://huggingface.co/settings/tokens', 'huggingface'),
  moonshotai: key('Moonshot AI', 'makers', 'Kimi models.', 'https://platform.moonshot.ai/console/api-keys', 'moonshot'),
  vercel: key('Vercel AI Gateway', 'routers', 'Models from many makers through Vercel.', 'https://vercel.com/docs/ai-gateway', 'vercel'),
  'amazon-bedrock': {
    label: 'Amazon Bedrock', group: 'cloud', description: 'Claude, Nova, Llama and more in your AWS account.', keyUrl: 'https://console.aws.amazon.com/bedrock/',
    docsUrl: docs('bedrock'), setup: 'fields', list: 'none', fields: ['region', 'profile'],
  },
  opencode: key('OpenCode Zen', 'routers', 'Models picked and tested by OpenCode.', 'https://opencode.ai/auth', 'opencode-zen'),
  'opencode-go': key('OpenCode Go', 'subscriptions', 'OpenCode’s subscription for open models.', 'https://opencode.ai/auth', 'opencode-go'),
  azure: {
    label: 'Azure OpenAI', group: 'cloud', description: 'OpenAI models deployed in your Azure resource.', keyUrl: 'https://portal.azure.com/',
    docsUrl: docs('custom'), setup: 'fields', list: 'none', fields: ['baseUrl', 'apiVersion'],
  },
  'cloudflare-ai-gateway': {
    label: 'Cloudflare AI Gateway', group: 'routers', description: 'Your own Cloudflare gateway in front of Workers AI and other providers.', keyUrl: 'https://dash.cloudflare.com/profile/api-tokens',
    docsUrl: docs('cloudflare-ai-gateway'), setup: 'fields', list: 'none', fields: ['accountId', 'gatewayId'],
  },
  'cloudflare-workers-ai': {
    label: 'Cloudflare Workers AI', group: 'cloud', description: 'Open models on Cloudflare’s network.', keyUrl: 'https://dash.cloudflare.com/profile/api-tokens',
    docsUrl: docs('cloudflare-workers-ai'), setup: 'fields', list: 'none', fields: ['accountId'],
  },
  minimax: key('MiniMax', 'makers', 'MiniMax’s own models.', 'https://www.minimaxi.com/', 'minimax'),
  nebius: key('Nebius Token Factory', 'hosts', 'Hosted open models.', 'https://tokenfactory.nebius.com/project/api-keys', 'nebius'),
  nvidia: key('NVIDIA NIM', 'hosts', 'Open models hosted by NVIDIA.', 'https://build.nvidia.com/', 'nvidia'),
  ollama: { label: 'Ollama', group: 'local', description: 'Models you run with Ollama on this computer.', keyUrl: 'https://ollama.com/', docsUrl: docs('local'), setup: 'local', list: 'openai', fields: ['baseUrl'] },
  requesty: key('Requesty', 'routers', 'A router to models from many makers.', 'https://www.requesty.ai/', 'custom'),
  xai: key('xAI', 'makers', 'Grok models.', 'https://console.x.ai/', 'xai'),
  dmr: { label: 'Docker Model Runner', group: 'local', description: 'Models Docker Desktop runs on this computer. No key.', keyUrl: 'https://www.docker.com/products/docker-desktop/', docsUrl: docs('dmr'), setup: 'local', list: 'none' },
};

/**
 * Routes that are not catalog names. `vertex` is the catalog's `google` with a project and location
 * (Application Default Credentials, no key); the local servers become custom endpoints with their
 * usual address.
 */
export interface ExtraRoute { id: string; info: ProviderInfo; provider?: string; localUrl?: string }
export const EXTRA_ROUTES: ExtraRoute[] = [
  {
    id: 'vertex', provider: 'google',
    info: {
      label: 'Google Vertex AI', group: 'cloud', description: 'Gemini and partner models in your Google Cloud project; uses the login of `gcloud auth application-default login`.',
      keyUrl: 'https://console.cloud.google.com/vertex-ai', docsUrl: docs('google'), setup: 'cloud', list: 'none', fields: ['project', 'location'],
    },
  },
  { id: 'lmstudio', localUrl: 'http://localhost:1234/v1', info: { label: 'LM Studio', group: 'local', description: 'Models served by LM Studio on this computer.', keyUrl: 'https://lmstudio.ai/', docsUrl: docs('local'), setup: 'local', list: 'openai' } },
  { id: 'vllm', localUrl: 'http://localhost:8000/v1', info: { label: 'vLLM', group: 'local', description: 'A vLLM server on this computer.', keyUrl: 'https://docs.vllm.ai/', docsUrl: docs('local'), setup: 'local', list: 'openai' } },
  { id: 'localai', localUrl: 'http://localhost:8080/v1', info: { label: 'LocalAI', group: 'local', description: 'A LocalAI server on this computer.', keyUrl: 'https://localai.io/', docsUrl: docs('local'), setup: 'local', list: 'openai' } },
];

/** Extra route ids that are kept as a provider id (config.yaml block name). */
export const ROUTE_IDS: ReadonlySet<string> = new Set(EXTRA_ROUTES.filter((r) => r.provider).map((r) => r.id));

/** The info of a catalog name or route id, or null. */
export function providerInfo(id: string): ProviderInfo | null {
  return PROVIDER_INFO[id] ?? EXTRA_ROUTES.find((r) => r.id === id)?.info ?? null;
}

/** The address list-models calls for a provider: its own value, else the catalog's, unless that is a template. */
export function listBaseUrl(id: string, options?: { baseUrl?: string }): string | null {
  if (options?.baseUrl) return options.baseUrl;
  const c = CATALOG_PROVIDERS.find((p) => p.name === id);
  const u = c?.baseUrl ?? null;
  return u && !u.includes('${') && !u.includes('{') ? u : null;
}

export interface GalleryTile { id: string; info: ProviderInfo; kind: 'catalog' | 'route' | 'local' | 'custom' | 'environment' }

/** Every tile of the gallery in group order: catalog entries, extra routes, then Custom endpoint and Advanced. */
export function galleryTiles(): GalleryTile[] {
  const tiles: GalleryTile[] = [
    ...CATALOG_PROVIDERS.flatMap((p) => (PROVIDER_INFO[p.name] ? [{ id: p.name, info: PROVIDER_INFO[p.name]!, kind: 'catalog' as const }] : [])),
    ...EXTRA_ROUTES.map((r) => ({ id: r.id, info: r.info, kind: r.provider ? ('route' as const) : ('local' as const) })),
  ];
  const order = (g: ProviderGroup) => GROUPS.findIndex((x) => x.id === g);
  tiles.sort((a, b) => order(a.info.group) - order(b.info.group) || a.info.label.localeCompare(b.info.label));
  return [
    ...tiles,
    { id: 'custom', kind: 'custom', info: { label: 'Custom endpoint', group: 'local', description: 'Any OpenAI-compatible address, on this computer or elsewhere.', keyUrl: null, docsUrl: docs('custom'), setup: 'key', list: 'openai' } },
    { id: 'environment', kind: 'environment', info: { label: 'Advanced: environment', group: 'local', description: 'Let docker-agent use keys from your environment variables.', keyUrl: null, docsUrl: docs('overview'), setup: 'key', list: 'none' } },
  ];
}

/** Tiles whose name, description or group contains the query (case ignored). */
export function searchTiles(tiles: GalleryTile[], query: string): GalleryTile[] {
  const q = query.trim().toLowerCase();
  if (!q) return tiles;
  return tiles.filter((t) => {
    // Custom endpoint and Advanced sit apart from the groups: a group name does not find them.
    const group = t.kind === 'custom' || t.kind === 'environment' ? '' : GROUPS.find((g) => g.id === t.info.group)?.label ?? '';
    return [t.info.label, t.id, t.info.description, group].some((s) => s.toLowerCase().includes(q));
  });
}
