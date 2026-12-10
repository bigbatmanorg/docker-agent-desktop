// "Sign in with ChatGPT" for docker-agent's `chatgpt` provider (roadmap milestone 15). The sign-in
// is written into docker-agent's config folder by `docker-agent-desktop-bridge chatgpt`; docker-agent reads it on
// every request and refreshes it, so no runtime restart is needed. No token reaches the window.
import { useEffect, useState } from 'react';
import { join } from '../../platform/paths.ts';
import { chatgptLogin, chatgptLogout, chatgptStatus, type ChatGPTStatus } from '../../runtime/agent-ops.ts';
import { useChatGPTModels } from '../../runtime/chatgpt-models.ts';
import { refProvider } from '../../runtime/providers.ts';
import { useAgents } from '../../stores/agents.ts';
import { useSettings } from '../../stores/settings.ts';
import { Button } from '../kit/button.tsx';
import { Label } from '../kit/input.tsx';

/** "Signed in as …, plus plan" or "Not signed in". */
export function signInText(s: ChatGPTStatus | null): string {
  if (!s) return 'checking sign-in…';
  if (!s.signedIn) return 'not signed in';
  return `signed in${s.email ? ` as ${s.email}` : ''}${s.plan ? `, ${s.plan} plan` : ''}`;
}

/** The sign-in state of the ChatGPT provider; null while it is read. */
export function useChatGPTStatus(): [ChatGPTStatus | null, () => void] {
  const app = useAgents((s) => s.app);
  const [status, setStatus] = useState<ChatGPTStatus | null>(null);
  const [n, setN] = useState(0);
  useEffect(() => {
    let live = true;
    if (app) void chatgptStatus(app.bridge, join(app.home, 'engine', 'config')).then((s) => live && setStatus(s), () => live && setStatus({ signedIn: false }));
    return () => {
      live = false;
    };
  }, [app, n]);
  return [status, () => setN((x) => x + 1)];
}

/** Removes the ChatGPT sign-in (used when the provider is removed). */
export async function signOutChatGPT(): Promise<void> {
  const app = useAgents.getState().app;
  if (app) await chatgptLogout(app.bridge, join(app.home, 'engine', 'config'));
  useChatGPTModels.getState().reset();
}

/** `onUseModel` saves another default model (the "Use …" button when the saved one is refused). */
export function ChatGPTSignIn({ onUseModel }: { onUseModel?: ((ref: string) => Promise<void>) | undefined } = {}) {
  const app = useAgents((s) => s.app);
  const [status, reload] = useChatGPTStatus();
  const [run, setRun] = useState<{ url: string | null; cancel(): void } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const models = useChatGPTModels();
  const defaultModel = useSettings((s) => s.settings.defaultModel);
  const signedIn = status?.signedIn === true;
  useEffect(() => {
    if (signedIn && app) void models.load(app);
  }, [signedIn, app]);
  // The saved default is a ChatGPT model the account does not offer (0.7.1: the catalog default).
  const refused = signedIn && models.ids && defaultModel && refProvider(defaultModel) === 'chatgpt'
    && !models.ids.includes(defaultModel.slice('chatgpt/'.length)) ? defaultModel.slice('chatgpt/'.length) : null;

  async function signIn() {
    if (!app) return;
    setError(null);
    const r = chatgptLogin(app.bridge, join(app.home, 'engine', 'config'), (url) => setRun((x) => (x ? { ...x, url } : x)));
    setRun({ url: null, cancel: r.cancel });
    try {
      await r.done;
      void models.load(app, true);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setRun(null);
      reload();
    }
  }

  async function signOut() {
    if (!app) return;
    setError(null);
    try {
      await chatgptLogout(app.bridge, join(app.home, 'engine', 'config'));
      models.reset();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
    reload();
  }

  return (
    <div className="grid grid-cols-[8rem_1fr] items-start gap-x-3 gap-y-1" aria-label="ChatGPT sign-in">
      <Label className="pt-1.5">Account</Label>
      <div className="flex flex-col gap-2">
        <div className="flex items-center gap-2">
          <span className="flex-1 text-[13px]" role="status">{run ? 'Waiting for the sign-in in your browser…' : signInText(status)}</span>
          {run ? (
            <Button size="sm" variant="outline" onClick={run.cancel}>Cancel sign-in</Button>
          ) : status?.signedIn ? (
            <Button size="sm" variant="outline" onClick={() => void signOut()}>Sign out</Button>
          ) : (
            <Button size="sm" onClick={() => void signIn()} disabled={!app || !status}>Sign in with ChatGPT</Button>
          )}
        </div>
        {run?.url ? (
          <p className="text-xs text-muted-foreground">
            If no browser window opened, copy this address into your browser:{' '}
            <code className="select-all break-all">{run.url}</code>
          </p>
        ) : null}
        {error ? <p className="text-xs text-destructive" role="alert">{error}</p> : null}
        {signedIn && models.ids?.length ? (
          <p className="text-xs text-muted-foreground">Models of your plan: {models.ids.join(', ')}</p>
        ) : null}
        {signedIn && models.error ? <p className="text-xs text-destructive">Couldn't list the models of your plan: {models.error}</p> : null}
        {refused ? (
          <div className="flex items-center gap-2">
            <p className="flex-1 text-xs text-destructive" role="alert">
              Your plan does not offer the default model {refused}. Choose another one under Default model.
            </p>
            {onUseModel && models.ids?.[0] ? (
              <Button size="sm" variant="outline" onClick={() => void onUseModel(`chatgpt/${models.ids![0]}`).catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)))}>
                Use {models.ids[0]}
              </Button>
            ) : null}
          </div>
        ) : null}
        {signedIn && models.expired && !models.ids ? (
          <p className="text-xs text-muted-foreground">The sign-in has expired; docker-agent renews it with the next message. The models of your plan are listed after that.</p>
        ) : null}
        <p className="text-xs text-muted-foreground">
          Uses your ChatGPT Plus, Pro or Business plan instead of an API key. docker-agent signs in the
          way Codex CLI does; OpenAI may change or stop that.
        </p>
      </div>
    </div>
  );
}
