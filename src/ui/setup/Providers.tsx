// The providers (roadmap 0.5 milestone 2, docs/ARCHITECTURE.md; gallery and setup by kind since
// 0.8 milestone 23): the list with each provider's group and state, Test again, Edit and Remove;
// "Add provider" opens a searchable gallery of every provider docker-agent can run, grouped, and
// choosing one opens the form its setup needs. The first-run setup is the same gallery. A typed key
// is kept only in the form's state until it is saved, then cleared.
import { ChevronDown, Cpu, ExternalLink, Search, Server } from 'lucide-react';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { getEnv } from '../../platform/env.ts';
import { join } from '../../platform/paths.ts';
import { useChatGPTModels } from '../../runtime/chatgpt-models.ts';
import { catalogRequestFor, discoverLocal, LOCAL_CANDIDATES, useEndpointModels, type EndpointRequest, type LocalServer } from '../../runtime/endpoint-models.ts';
import { EXTRA_ROUTES, galleryTiles, GROUPS, listBaseUrl, providerInfo, searchTiles, SETUP_BADGE, type GalleryTile, type ProviderInfo } from '../../runtime/provider-info.ts';
import { validateKey } from '../../runtime/provider-input.ts';
import {
  catalogDefaultModel, catalogKeyVar, FIELD_LABELS, providerLabel, removeProvider, saveProviderDraft, SIGN_IN_PROVIDERS, templateBaseUrl,
  type KeyChanges, type ProviderDraft, type ProviderEntry, type ProviderOptions, type ProviderSettings,
} from '../../runtime/providers.ts';
import { useAgents } from '../../stores/agents.ts';
import { Button } from '../kit/button.tsx';
import { confirmAction } from '../kit/confirm.tsx';
import { Input, Label } from '../kit/input.tsx';
import { openLink } from '../links.tsx';
import { cn } from '../utils.ts';
import { ModelList, modelTriggerText } from '../chat/ChatMenus.tsx';
import { ChatGPTSignIn, signInText, signOutChatGPT, useChatGPTStatus } from './ChatGPTSignIn.tsx';

type Kind = ProviderDraft['kind'];

export interface ProvidersProps {
  settings: ProviderSettings;
  /** Variables already saved in DOCKER_AGENT_DESKTOP_HOME/.env (names only). */
  savedKeys: Set<string>;
  /** Saves the providers and key changes; restarts the runtimes. */
  onSave(next: ProviderSettings, keys: KeyChanges): Promise<void>;
  onCancel?: () => void;
  /** More settings shown in the list view, above Close (Settings, Web search). */
  more?: ReactNode;
  /** The Docker Agent CLI configuration is used instead (settings.cliConfig): the list view shows even with no provider here. */
  cliConfig?: boolean;
}

const kindLabel: Record<Kind, string> = { catalog: 'catalog provider', custom: 'custom endpoint', environment: 'environment (advanced)' };
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** A tile's monogram in the accent colour (no brand images in the app). */
function Monogram({ label }: { label: string }) {
  const letters = label.replace(/[^A-Za-z0-9 ]/g, '').split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join('') || '?';
  return <span aria-hidden className="flex size-8 shrink-0 items-center justify-center rounded-md bg-primary/10 text-[12px] font-semibold text-primary">{letters}</span>;
}

/** "saved", "from environment" or "none" for a provider's key. */
function useKeyState(p: ProviderEntry, savedKeys: Set<string>): string | null {
  const keyVar = p.kind === 'environment' ? null : p.keyVar;
  const [inEnv, setInEnv] = useState(false);
  useEffect(() => {
    let live = true;
    if (keyVar && !savedKeys.has(keyVar)) void getEnv(keyVar).then((v) => live && setInEnv(v !== ''), () => {});
    return () => {
      live = false;
    };
  }, [keyVar, savedKeys]);
  if (p.kind === 'environment') return null;
  if (keyVar && savedKeys.has(keyVar)) return 'key saved';
  if (keyVar && inEnv) return 'key from environment';
  return 'no key';
}

function SignInState() {
  const [status] = useChatGPTStatus();
  return <>{` · ${signInText(status)}`}</>;
}

const isSignIn = (p: ProviderEntry) => p.kind === 'catalog' && SIGN_IN_PROVIDERS.has(p.id);

/** The cloud login a provider uses instead of a key, or null. */
function cloudCheck(p: ProviderEntry): { credentials: 'aws' | 'gcp'; profile?: string } | null {
  if (p.kind !== 'catalog') return null;
  if (p.id === 'vertex') return { credentials: 'gcp' };
  if (p.id === 'amazon-bedrock' && !p.keyVar) return { credentials: 'aws', ...(p.options?.profile ? { profile: p.options.profile } : {}) };
  return null;
}

/** The local address a provider on this computer answers on, or null. */
function localUrl(p: ProviderEntry): string | null {
  if (p.kind !== 'catalog') return null;
  if (p.id === 'ollama') return listBaseUrl('ollama', p.options);
  if (p.id === 'dmr') return LOCAL_CANDIDATES.find((c) => c.id === 'dmr')!.baseUrl;
  return null;
}

/** A provider's state beyond its key: local server reachable, credentials found; and Test again. */
function useProviderState(p: ProviderEntry) {
  const home = useAgents((s) => s.app?.home);
  const runner = useEndpointModels((s) => s.runner);
  const check = useEndpointModels((s) => s.check);
  const [state, setState] = useState<string | null>(null);
  const [test, setTest] = useState<{ text: string; error: boolean } | null>(null);
  const cloud = cloudCheck(p);
  const local = localUrl(p);
  useEffect(() => {
    let live = true;
    if (local && runner) {
      void runner({ baseUrl: local, keyVar: null, envFile: '', timeoutMs: 500 }).then(
        () => live && setState('local server reachable'), () => live && setState('local server not reachable'));
    } else if (cloud && check) {
      void check(cloud).then((r) => live && setState(r.event === 'credentials' && r.found ? 'credentials found' : 'no credentials found'), () => live && setState('credentials not checked'));
    }
    return () => {
      live = false;
    };
  }, [local, cloud?.credentials, cloud?.profile, runner, check]);
  const req: EndpointRequest | null = !home ? null
    : p.kind === 'custom' ? { baseUrl: p.baseUrl, keyVar: p.keyVar, envFile: join(home, '.env') }
    : p.kind === 'catalog' ? catalogRequestFor(p, home) : null;
  const canTest = !!((req && runner) || (cloud && check));
  const testAgain = async () => {
    setTest({ text: 'Testing…', error: false });
    try {
      if (req && runner) {
        const ids = await runner(req);
        setTest({ text: `${ids.length} model${ids.length === 1 ? '' : 's'} listed`, error: false });
      } else if (cloud && check) {
        const r = await check(cloud);
        setTest(r.event === 'credentials' ? { text: r.found ? `credentials found: ${r.source}` : r.source, error: !r.found } : null);
      }
    } catch (e) {
      setTest({ text: errText(e), error: true });
    }
  };
  return { state, test, canTest, testAgain };
}

function ProviderRow({ p, savedKeys, isDefault, onEdit, onRemove }: { p: ProviderEntry; savedKeys: Set<string>; isDefault: boolean; onEdit(): void; onRemove(): void }) {
  const keyState = useKeyState(p, savedKeys);
  const { state, test, canTest, testAgain } = useProviderState(p);
  const label = providerLabel(p);
  const info = p.kind === 'catalog' ? providerInfo(p.id) : null;
  const group = info ? GROUPS.find((g) => g.id === info.group)?.label : null;
  // A provider without a key (local, cloud login, sign-in) shows no key state.
  const showKey = keyState && !(p.kind === 'catalog' && !p.keyVar && (info?.setup === 'local' || info?.setup === 'cloud' || cloudCheck(p)));
  return (
    <li className="flex flex-col gap-1 rounded-md border px-3 py-2" aria-label={`Provider ${label}`}>
      <div className="flex items-center gap-3">
        <Monogram label={info?.label ?? label} />
        <div className="flex min-w-0 flex-1 flex-col">
          <span className="font-medium">{info?.label ?? label}{isDefault ? <span className="ml-2 text-[11px] font-normal text-muted-foreground">default model</span> : null}</span>
          <span className="truncate text-[12px] text-muted-foreground">
            {group ?? kindLabel[p.kind]}
            {p.kind === 'custom' ? ` · ${p.baseUrl} · id ${p.id}` : ''}
            {isSignIn(p) ? <SignInState /> : showKey ? ` · ${keyState}` : ''}
            {state ? ` · ${state}` : ''}
          </span>
        </div>
        {canTest ? <Button size="sm" variant="outline" aria-label={`Test ${label} again`} onClick={() => void testAgain()}>Test again</Button> : null}
        {p.kind !== 'environment' ? <Button size="sm" variant="outline" aria-label={`Edit ${label}`} onClick={onEdit}>Edit</Button> : null}
        <Button size="sm" variant="outline" aria-label={`Remove ${label}`} onClick={onRemove}>Remove</Button>
      </div>
      {test ? <p role="status" className={cn('pl-11 text-[12px]', test.error ? 'text-destructive' : 'text-muted-foreground')}>{test.text}</p> : null}
    </li>
  );
}

function Tile({ tile, added, onPick, note, name }: { tile: GalleryTile; added: boolean; onPick(): void; note?: string; name?: string }) {
  return (
    <li>
      <button type="button" aria-label={name ?? `Choose ${tile.info.label}`} disabled={added} onClick={onPick}
        className="flex w-full items-start gap-2 rounded-md border px-2.5 py-2 text-left hover:bg-accent disabled:opacity-50">
        <Monogram label={tile.info.label} />
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="flex items-center gap-1.5 text-[13px] font-medium">
            {tile.info.label}
            {tile.kind === 'catalog' || tile.kind === 'route' || tile.kind === 'local' ? <span className="rounded bg-muted px-1 text-[10px] font-normal text-muted-foreground">{SETUP_BADGE[tile.info.setup]}</span> : null}
            {added ? <span className="text-[10px] font-normal text-muted-foreground">added</span> : null}
          </span>
          <span className="line-clamp-2 text-[11px] text-muted-foreground">{note ?? tile.info.description}</span>
        </span>
      </button>
    </li>
  );
}

/** What a choice in the gallery opens: a tile, maybe with what local discovery found. */
interface Choice { tile: GalleryTile; found?: LocalServer }

function Gallery({ settings, first, onPick, onCancel }: { settings: ProviderSettings; first: boolean; onPick(c: Choice): void; onCancel?: (() => void) | undefined }) {
  const [query, setQuery] = useState('');
  const runner = useEndpointModels((s) => s.runner);
  const [found, setFound] = useState<LocalServer[] | 'searching' | null>(null);
  const tiles = useMemo(() => galleryTiles(), []);
  const shown = searchTiles(tiles, query);
  const taken = new Set(settings.providers.map((p) => p.id));
  const takenUrls = new Set(settings.providers.flatMap((p) => (p.kind === 'custom' ? [p.baseUrl.replace(/\/+$/, '')] : [])));
  const added = (t: GalleryTile) => (t.kind === 'catalog' || t.kind === 'route' ? taken.has(t.id) : t.kind === 'environment' ? taken.has('environment') : false);
  const find = async () => {
    if (!runner) return;
    setFound('searching');
    setFound(await discoverLocal(runner));
  };
  const tileFor = (s: LocalServer) => tiles.find((t) => t.id === s.id)!;
  return (
    <section className="flex flex-col gap-3" aria-label={first ? 'Choose a model provider' : 'Add provider'}>
      <div>
        <h2 className="text-lg font-semibold">{first ? 'Choose a model provider' : 'Add provider'}</h2>
        <p className="text-muted-foreground">{first ? "Docker Agent's agents use this provider. You can add more providers later with the gear button." : 'Every provider docker-agent can run. Choose one to set it up.'}</p>
      </div>
      <div className="relative">
        <Search aria-hidden className="absolute left-2 top-2 size-4 text-muted-foreground" />
        <Input aria-label="Search providers" placeholder="Search providers…" className="pl-8" value={query} autoFocus onChange={(e) => setQuery(e.target.value)} />
      </div>
      {GROUPS.map((g) => {
        const list = shown.filter((t) => t.info.group === g.id && t.kind !== 'custom' && t.kind !== 'environment');
        if (!list.length && !(g.id === 'local' && !query)) return null;
        return (
          <section key={g.id} aria-label={g.label} className="flex flex-col gap-1.5">
            <div className="flex items-center gap-2">
              <h3 className="text-[12px] font-semibold uppercase tracking-wide text-muted-foreground">{g.label}</h3>
              {g.id === 'local' ? (
                <Button size="sm" variant="outline" className="h-6 text-[11px]" disabled={!runner || found === 'searching'} onClick={() => void find()}>
                  {found === 'searching' ? 'Looking…' : 'Find servers on this computer'}
                </Button>
              ) : null}
            </div>
            {g.id === 'local' && Array.isArray(found) ? (
              found.length ? (
                <>
                <p className="text-[12px] font-medium">Found on this computer</p>
                <ul aria-label="Servers found" className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                  {found.map((s) => (
                    <Tile key={s.id} tile={tileFor(s)} name={`Use ${tileFor(s).info.label} found at ${s.baseUrl}`} added={s.id === 'ollama' || s.id === 'dmr' ? taken.has(s.id) : takenUrls.has(s.baseUrl)}
                      note={`Found at ${s.baseUrl} · ${s.models.length} model${s.models.length === 1 ? '' : 's'}`} onPick={() => onPick({ tile: tileFor(s), found: s })} />
                  ))}
                </ul>
                </>
              ) : <p role="status" className="text-[12px] text-muted-foreground">No server answered on the usual ports ({LOCAL_CANDIDATES.map((c) => c.baseUrl.split(':')[2]?.split('/')[0]).join(', ')}).</p>
            ) : null}
            {list.length ? (
              <ul className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                {list.map((t) => <Tile key={t.id} tile={t} added={added(t)} onPick={() => onPick({ tile: t })} />)}
              </ul>
            ) : null}
          </section>
        );
      })}
      {shown.some((t) => t.kind === 'custom' || t.kind === 'environment') ? (
        <section aria-label="Other" className="flex flex-col gap-1.5">
          <h3 className="text-[12px] font-semibold uppercase tracking-wide text-muted-foreground">Other</h3>
          <ul className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
            {shown.filter((t) => t.kind === 'custom' || t.kind === 'environment').map((t) => <Tile key={t.id} tile={t} added={added(t)} onPick={() => onPick({ tile: t })} />)}
          </ul>
        </section>
      ) : null}
      {!shown.length ? <p role="status" className="text-muted-foreground">No provider matches “{query}”.</p> : null}
      {onCancel ? <div><Button variant="outline" onClick={onCancel}>Cancel</Button></div> : null}
    </section>
  );
}

const PLACEHOLDERS: Partial<Record<keyof typeof FIELD_LABELS, string>> = {
  apiVersion: 'optional', profile: 'optional: the default profile', location: 'us-central1', region: 'us-east-1',
};

function ProviderForm({ settings, savedKeys, edit, choice, onSave, onCancel, onBack }: {
  settings: ProviderSettings;
  savedKeys: Set<string>;
  /** The provider being edited, or null for a new one. */
  edit: ProviderEntry | null;
  /** The gallery choice of a new provider. */
  choice: Choice | null;
  onSave: ProvidersProps['onSave'];
  onCancel?: (() => void) | undefined;
  onBack?: (() => void) | undefined;
}) {
  const tile = choice?.tile;
  const kind: Kind = edit?.kind ?? (tile?.kind === 'custom' || tile?.kind === 'local' ? 'custom' : tile?.kind === 'environment' ? 'environment' : 'catalog');
  const name = edit?.kind === 'catalog' ? edit.id : kind === 'catalog' ? tile!.id : '';
  const info: ProviderInfo | null = kind === 'catalog' ? providerInfo(name) : tile?.info ?? null;
  const localPreset = tile?.kind === 'local' ? EXTRA_ROUTES.find((r) => r.id === tile.id)?.localUrl ?? '' : '';
  const [label, setLabel] = useState(edit?.kind === 'custom' ? edit.label : tile?.kind === 'local' ? tile.info.label : kind === 'custom' ? 'Local' : '');
  const [baseUrl, setBaseUrl] = useState(edit?.kind === 'custom' ? edit.baseUrl : choice?.found && kind === 'custom' ? choice.found.baseUrl : localPreset);
  const [options, setOptions] = useState<ProviderOptions>(edit?.kind === 'catalog' ? edit.options ?? {} : {
    ...(name === 'amazon-bedrock' ? { region: 'us-east-1' } : {}),
    ...(name === 'ollama' && choice?.found && choice.found.baseUrl !== listBaseUrl('ollama') ? { baseUrl: choice.found.baseUrl } : {}),
  });
  const [cloudLogin, setCloudLogin] = useState(edit?.kind === 'catalog' && edit.id === 'amazon-bedrock' ? !edit.keyVar : false);
  const first = settings.providers.length === 0;
  const [model, setModel] = useState(edit ? '' : catalogDefaultModel(name) ?? choice?.found?.models[0] ?? '');
  const [key, setKey] = useState('');
  const [inEnv, setInEnv] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const [test, setTest] = useState<{ ids?: string[]; text?: string; error?: string; running?: boolean } | null>(choice?.found ? { ids: choice.found.models } : null);
  const home = useAgents((s) => s.app?.home);
  const runner = useEndpointModels((s) => s.runner);
  const check = useEndpointModels((s) => s.check);

  const keyVar = kind === 'catalog' ? (name === 'amazon-bedrock' && cloudLogin ? null : catalogKeyVar(name)) : kind === 'custom' ? (edit?.kind === 'custom' ? edit.keyVar : null) ?? 'new' : null;
  const keySaved = keyVar !== null && keyVar !== 'new' && savedKeys.has(keyVar);
  const needsModel = !settings.defaultModel && kind !== 'environment';
  const signIn = kind === 'catalog' && SIGN_IN_PROVIDERS.has(name);
  // ChatGPT: the account's own models replace the catalog default, which a plan may refuse.
  const chatgptIds = useChatGPTModels((s) => s.ids);
  const signInModels = signIn ? chatgptIds : null;
  useEffect(() => {
    if (needsModel && signInModels?.length && !signInModels.includes(model)) setModel(signInModels[0]!);
  }, [needsModel, signInModels]);

  useEffect(() => {
    let live = true;
    if (kind === 'catalog' && keyVar) void getEnv(keyVar).then((v) => live && setInEnv(v !== ''), () => {});
    else setInEnv(false);
    return () => {
      live = false;
    };
  }, [kind, keyVar]);

  // The address list-models and the test request call with what is typed now.
  const testBase = kind === 'custom' ? baseUrl.trim() : kind === 'catalog' ? listBaseUrl(name, options) ?? templateBaseUrl(name, options) : null;
  const canList = kind === 'custom' || (info?.list !== 'none' && !!testBase);
  const canRequest = kind === 'catalog' && !signIn && !!testBase && !['amazon-bedrock', 'vertex'].includes(name) && info?.setup !== 'local';
  const cloud = kind === 'catalog' ? (name === 'vertex' ? { credentials: 'gcp' as const } : name === 'amazon-bedrock' && cloudLogin ? { credentials: 'aws' as const, ...(options.profile ? { profile: options.profile } : {}) } : null) : null;
  const request = (): EndpointRequest => ({
    baseUrl: testBase ?? '',
    keyVar: kind === 'custom' ? (edit?.kind === 'custom' ? edit.keyVar : null) : keyVar,
    envFile: home ? join(home, '.env') : '',
    ...(key ? { key } : {}),
    ...(kind === 'catalog' && info && (info.list === 'anthropic' || info.list === 'google') ? { api: info.list } : {}),
  });

  // A catalog key provider with no key typed, saved or in the environment: nothing to test with.
  const noKey = kind === 'catalog' && !!keyVar && !key && !keySaved && !inEnv;
  async function runTest() {
    if (!runner || !home) return;
    if (noKey) return setTest({ error: 'Enter the API key first.' });
    setTest({ running: true });
    try {
      const ids = await runner(request());
      // The catalog default first, then the rest.
      const def = catalogDefaultModel(name);
      setTest({ ids: def && ids.includes(def) ? [def, ...ids.filter((m) => m !== def)] : ids });
    } catch (e) {
      setTest({ error: `Couldn't list models: ${errText(e)}` });
    }
  }
  async function runRequest() {
    if (!check || !home) return;
    if (noKey) return setTest({ error: 'Enter the API key first.' });
    if (!model.trim()) return setTest({ error: 'Enter a model to test with.' });
    setTest({ running: true });
    try {
      await check({ ...request(), request: model.trim() });
      setTest({ text: `The key was accepted: ${model.trim()} answered.` });
    } catch (e) {
      setTest({ error: errText(e) });
    }
  }
  async function runCloudCheck() {
    if (!check || !cloud) return;
    setTest({ running: true });
    try {
      const r = await check(cloud);
      if (r.event === 'credentials') setTest(r.found ? { text: `Credentials found: ${r.source}` } : { error: `No credentials found: ${r.source}` });
    } catch (e) {
      setTest({ error: errText(e) });
    }
  }

  async function save() {
    const draft: ProviderDraft = kind === 'catalog' ? { kind, name, options, ...(cloudLogin ? { cloudLogin } : {}) } : kind === 'custom' ? { kind, label, baseUrl } : { kind };
    const problems: string[] = [];
    const k = validateKey(key);
    if (k) problems.push(k);
    const r = saveProviderDraft(settings, edit?.id ?? null, draft, cloudLogin ? '' : key, model);
    if ('error' in r) problems.push(r.error);
    setErrors(problems);
    if (problems.length || 'error' in r) return;
    setSaving(true);
    try {
      await onSave(r.next, r.keys);
      setKey('');
    } catch (e) {
      setErrors([errText(e)]);
    } finally {
      setSaving(false);
    }
  }

  const title = edit ? `Edit ${info?.label ?? providerLabel(edit)}` : info?.label ?? 'Add provider';
  const models = test?.ids ?? signInModels ?? null;
  return (
    <section className="flex flex-col gap-4" aria-label={edit ? `Edit ${providerLabel(edit)}` : `Set up ${info?.label ?? 'provider'}`}>
      <div className="flex items-start gap-3">
        <Monogram label={info?.label ?? 'Custom'} />
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <h2 className="text-lg font-semibold">{title}</h2>
          {info ? <p className="text-muted-foreground">{info.description}</p> : null}
          {info ? (
            <div className="flex flex-wrap gap-2">
              {info.keyUrl && (info.setup === 'key' || info.setup === 'fields') ? (
                <Button size="sm" variant="outline" onClick={() => void openLink(info.keyUrl!)}><ExternalLink />Get a key</Button>
              ) : info.keyUrl ? <Button size="sm" variant="outline" onClick={() => void openLink(info.keyUrl!)}><ExternalLink />Website</Button> : null}
              <Button size="sm" variant="outline" onClick={() => void openLink(info.docsUrl)}><ExternalLink />Docs</Button>
            </div>
          ) : null}
        </div>
      </div>

      {signIn && (
        <ChatGPTSignIn onUseModel={settings.defaultModel ? (ref) => onSave({ ...settings, defaultModel: ref }, { set: [], remove: [] }) : undefined} />
      )}

      {kind === 'catalog' && name === 'amazon-bedrock' && (
        <div role="radiogroup" aria-label="Sign in to Bedrock with" className="flex flex-col gap-1 text-[13px]">
          <label className="flex items-center gap-2"><input type="radio" name="bedrock-auth" checked={!cloudLogin} onChange={() => setCloudLogin(false)} />A Bedrock API key</label>
          <label className="flex items-center gap-2"><input type="radio" name="bedrock-auth" checked={cloudLogin} onChange={() => setCloudLogin(true)} />The AWS credentials of this computer (profiles, SSO)</label>
        </div>
      )}

      {kind === 'catalog' && info?.fields?.length ? (
        <div className="grid grid-cols-[8rem_1fr] items-center gap-x-3 gap-y-2">
          {info.fields.filter((f) => f !== 'profile' || cloudLogin).map((f) => (
            <FieldRow key={f} id={`opt-${f}`} label={FIELD_LABELS[f]}>
              <Input id={`opt-${f}`} value={options[f] ?? ''} placeholder={f === 'baseUrl' ? (name === 'azure' ? 'https://<resource>.openai.azure.com/openai/v1' : listBaseUrl(name) ?? '') : PLACEHOLDERS[f] ?? ''}
                onChange={(e) => setOptions({ ...options, [f]: e.target.value })} />
            </FieldRow>
          ))}
        </div>
      ) : null}

      {kind === 'catalog' && name === 'vertex' ? (
        <p className="text-xs text-muted-foreground">Vertex AI uses the login of <code>gcloud auth application-default login</code> on this computer. Docker Agent never runs gcloud itself.</p>
      ) : null}
      {kind === 'catalog' && name === 'amazon-bedrock' && cloudLogin ? (
        <p className="text-xs text-muted-foreground">docker-agent uses the AWS credentials of this computer (environment, <code>~/.aws</code> profiles, SSO). Docker Agent never runs <code>aws</code> itself.</p>
      ) : null}
      {kind === 'catalog' && name === 'dmr' ? (
        <p className="text-xs text-muted-foreground">Docker Model Runner needs Docker Desktop with Model Runner switched on. No key.</p>
      ) : null}

      {kind === 'custom' && (
        <div className="grid grid-cols-[8rem_1fr] items-center gap-x-3 gap-y-2">
          <Label htmlFor="label">Name</Label>
          <Input id="label" value={label} onChange={(e) => setLabel(e.target.value)} />
          <Label htmlFor="baseUrl">Base URL</Label>
          <Input id="baseUrl" placeholder="e.g. http://localhost:11434/v1" value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} />
        </div>
      )}

      {keyVar && (
        <div className="grid grid-cols-[8rem_1fr] items-center gap-x-3 gap-y-1">
          <Label htmlFor="apiKey">API key{kind === 'custom' ? ' (optional)' : ''}</Label>
          <Input id="apiKey" type="password" autoComplete="off" value={key} onChange={(e) => setKey(e.target.value)} />
          <span />
          <p className="text-xs text-muted-foreground">
            {keySaved
              ? 'A key is saved. Leave the field empty to keep it.'
              : inEnv
                ? `Docker Agent will use ${keyVar} from your environment if you leave this empty.`
                : kind === 'custom' && keyVar === 'new' ? 'Stored in a private file in Docker Agent\'s folder.' : `Stored as ${keyVar} in a private file in Docker Agent's folder.`}
          </p>
        </div>
      )}

      {canList || canRequest || cloud ? (
        <div className="flex flex-col gap-1">
          <div className="flex flex-wrap gap-2">
            {canList ? <Button variant="outline" aria-label="Test" disabled={!testBase || !runner || test?.running} onClick={() => void runTest()}>Test</Button> : null}
            {canRequest ? <Button variant="outline" disabled={!check || test?.running} onClick={() => void runRequest()} title="Sends one short request; your provider may charge for it.">Test with a request</Button> : null}
            {cloud ? <Button variant="outline" disabled={!check || test?.running} onClick={() => void runCloudCheck()}>Check credentials</Button> : null}
          </div>
          {canRequest && !canList ? <p className="text-xs text-muted-foreground">This provider's models cannot be listed; a test request may cost a little.</p> : null}
          {test ? (
            <p className={cn('text-xs', test.error ? 'text-destructive' : 'text-muted-foreground')} role="status">
              {test.running ? 'Testing…' : test.error ?? test.text ?? `Found ${test.ids!.length} model${test.ids!.length === 1 ? '' : 's'}.`}
            </p>
          ) : null}
        </div>
      ) : null}

      {needsModel && (
        <div className="grid grid-cols-[8rem_1fr] items-center gap-x-3 gap-y-2">
          <Label htmlFor="defaultModel">Default model</Label>
          <Input id="defaultModel" list="docker-agent-desktop-test-models" placeholder={kind === 'custom' ? 'e.g. qwen3' : 'type or pick a model'} value={model} onChange={(e) => setModel(e.target.value)} />
          {models ? <datalist id="docker-agent-desktop-test-models">{models.map((m) => <option key={m} value={m} />)}</datalist> : null}
        </div>
      )}
      {!needsModel && canRequest ? (
        <div className="grid grid-cols-[8rem_1fr] items-center gap-x-3 gap-y-2">
          <Label htmlFor="testModel">Model to test</Label>
          <Input id="testModel" list="docker-agent-desktop-test-models" value={model} placeholder={catalogDefaultModel(name) ?? ''} onChange={(e) => setModel(e.target.value)} />
          {models ? <datalist id="docker-agent-desktop-test-models">{models.map((m) => <option key={m} value={m} />)}</datalist> : null}
        </div>
      ) : null}

      {kind === 'environment' && (
        <p className="text-muted-foreground">
          docker-agent may also use keys from the environment (for example ANTHROPIC_API_KEY or
          OPENAI_API_KEY). Alone in the list, docker-agent picks the first provider whose key it finds;
          with GITHUB_TOKEN set it picks GitHub Copilot.
        </p>
      )}

      {errors.length > 0 && (
        <ul className="text-destructive" role="alert">
          {errors.map((e) => <li key={e}>{e}</li>)}
        </ul>
      )}

      <div className="flex gap-2">
        <Button onClick={() => void save()} disabled={saving}>{saving ? 'Saving…' : 'Save'}</Button>
        {onBack ? <Button variant="outline" onClick={onBack} disabled={saving}>Back</Button> : null}
        {onCancel && <Button variant="outline" onClick={onCancel} disabled={saving}>Cancel</Button>}
      </div>
    </section>
  );
}

function FieldRow({ id, label, children }: { id: string; label: string; children: ReactNode }) {
  return (
    <>
      <Label htmlFor={id}>{label}</Label>
      {children}
    </>
  );
}

/** Adding a provider: the gallery, then the chosen provider's form. */
function AddProvider({ settings, savedKeys, onSave, onCancel }: { settings: ProviderSettings; savedKeys: Set<string>; onSave: ProvidersProps['onSave']; onCancel?: (() => void) | undefined }) {
  const [choice, setChoice] = useState<Choice | null>(null);
  if (!choice) return <Gallery settings={settings} first={settings.providers.length === 0} onPick={setChoice} onCancel={onCancel} />;
  return <ProviderForm key={choice.tile.id} settings={settings} savedKeys={savedKeys} edit={null} choice={choice} onSave={onSave} onCancel={onCancel} onBack={() => setChoice(null)} />;
}

function DefaultModel({ settings, onSave }: { settings: ProviderSettings; onSave: ProvidersProps['onSave'] }) {
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!settings.providers.some((p) => p.kind !== 'environment')) return null;
  const pick = async (ref: string | null) => {
    setOpen(false);
    if (!ref || ref === settings.defaultModel) return;
    try {
      setError(null);
      await onSave({ ...settings, defaultModel: ref }, { set: [], remove: [] });
    } catch (e) {
      setError(errText(e));
    }
  };
  return (
    <div className="flex flex-col gap-1">
      <Label>Default model</Label>
      <button className="flex h-8 items-center gap-2 rounded-md border px-2 text-left text-[13px] hover:bg-accent" aria-label="Default model" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Cpu className="size-4 text-muted-foreground" />
        <span className="flex-1 truncate">{settings.defaultModel ? `${modelTriggerText(settings.defaultModel, { ...settings, defaultModel: null })}` : 'chosen by docker-agent'}</span>
        <ChevronDown className="size-3.5 text-muted-foreground" />
      </button>
      {open ? (
        <div role="group" aria-label="Choose the default model" className="flex flex-col gap-0.5 rounded-md border p-1">
          <ModelList chosen={settings.defaultModel} onPick={(r) => void pick(r)} noDefault />
        </div>
      ) : null}
      <p className="text-xs text-muted-foreground">New chats and agents with <code>model: auto</code> use it. Changing it restarts the runtimes.</p>
      {error ? <p className="text-xs text-destructive" role="alert">{error}</p> : null}
    </div>
  );
}

/** The providers screen; with no provider yet, the gallery alone (first run). */
export function Providers({ settings, savedKeys, onSave, onCancel, more, cliConfig = false }: ProvidersProps) {
  const [editing, setEditing] = useState<string | 'new' | null>(null);
  const [error, setError] = useState<string | null>(null);
  if (settings.providers.length === 0 && !cliConfig) return <AddProvider settings={settings} savedKeys={savedKeys} onSave={onSave} onCancel={onCancel} />;
  if (editing === 'new') {
    return <AddProvider settings={settings} savedKeys={savedKeys} onSave={async (n, k) => { await onSave(n, k); setEditing(null); }} onCancel={() => setEditing(null)} />;
  }
  if (editing) {
    const edit = settings.providers.find((p) => p.id === editing) ?? null;
    return (
      <ProviderForm key={editing} settings={settings} savedKeys={savedKeys} edit={edit} choice={null}
        onSave={async (n, k) => { await onSave(n, k); setEditing(null); }} onCancel={() => setEditing(null)} />
    );
  }
  const remove = async (p: ProviderEntry) => {
    const r = removeProvider(settings, p.id);
    if ('error' in r) return setError(r.error);
    const ok = await confirmAction({
      title: `Remove ${providerLabel(p)}?`,
      body: `Chats that use its models keep them; their next message shows an error until you choose another model.${r.keys.remove.length ? ' Its saved key is deleted.' : ''}${isSignIn(p) ? ' You are signed out of ChatGPT.' : ''} The runtimes restart.`,
      confirmLabel: 'Remove',
      destructive: true,
    });
    if (!ok) return;
    try {
      setError(null);
      await onSave(r.next, r.keys);
      if (isSignIn(p)) await signOutChatGPT();
    } catch (e) {
      setError(errText(e));
    }
  };
  return (
    <section className="flex flex-col gap-4" aria-label="Providers">
      <div className="flex flex-col gap-1">
        <h3 className="flex items-center gap-2 text-[13px] font-semibold"><Server className="size-4 text-muted-foreground" /> Providers</h3>
        <p className="text-xs text-muted-foreground">{cliConfig ? "Not used while the Docker Agent CLI configuration is on (below): its providers and default model apply. " : null}Every provider's models can be chosen per chat. Keys and sign-ins are stored in private files in Docker Agent's folder.</p>
        {settings.providers.length === 0 ? <p className="text-xs text-muted-foreground">No providers set up here.</p> : null}
      </div>
      <ul className="flex flex-col gap-2">
        {settings.providers.map((p) => (
          <ProviderRow key={p.id} p={p} savedKeys={savedKeys} isDefault={!!settings.defaultModel?.startsWith(`${p.id}/`)}
            onEdit={() => setEditing(p.id)} onRemove={() => void remove(p)} />
        ))}
      </ul>
      {error ? <p className="text-destructive" role="alert">{error}</p> : null}
      <div><Button variant="outline" onClick={() => setEditing('new')}>Add provider</Button></div>
      <DefaultModel settings={settings} onSave={onSave} />
      {more ? <div className="border-t pt-4">{more}</div> : null}
      {onCancel ? <div><Button variant="outline" onClick={onCancel}>Close</Button></div> : null}
    </section>
  );
}
