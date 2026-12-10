// MCP servers of an agent (roadmap 0.5 milestone 11), on the Agents screen: the servers the
// resolved agent file configures (env and header values are never shown), their tools through
// `docker-agent-desktop-bridge toolsets`, and sign in and out of remote servers through `docker-agent-desktop-bridge oauth`. Since 0.8
// the builder agent adds servers (roadmap milestone 16).
import { KeyRound, LogIn, LogOut, Plug, RefreshCw, Wrench } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { AgentFileConfig } from '../../client/api.ts';
import { log } from '../../log.ts';
import { hostPid } from '../../platform/env.ts';
import { exists } from '../../platform/fs.ts';
import { join } from '../../platform/paths.ts';
import { engineRun, listToolsets, oauthList, oauthLogin, oauthRemove, type EngineRun, type OAuthToken } from '../../runtime/agent-ops.ts';
import { engineEnv, engineSetup } from '../../runtime/engine-config.ts';
import { mcpServers, parseToolsets, toolsOf, type AgentTools, type McpServer, type ToolInfo } from '../../runtime/mcp.ts';
import { stagedAgentsDir } from '../../runtime/staging.ts';
import type { AgentControl } from '../../stores/agents.ts';
import { errText } from '../../stores/conversations.ts';
import { useSettings } from '../../stores/settings.ts';
import { useToasts } from '../../stores/toasts.ts';
import { Badge } from '../kit/badge.tsx';
import { Button } from '../kit/button.tsx';
import { confirmAction } from '../kit/confirm.tsx';
import { Spinner } from '../kit/misc.tsx';

type Config = AgentFileConfig;

export async function engine(control: AgentControl): Promise<EngineRun> {
  return engineRun(control.home, control.runtime, engineEnv(control.home, engineSetup(useSettings.getState().settings)), control.folder);
}

/** The agent file as staged for the folder's runtime (what docker-agent actually loads). */
export async function stagedFile(control: AgentControl, agent: string): Promise<string> {
  const f = join(stagedAgentsDir(control.projectDir, hostPid()), `${agent}.yaml`);
  if (!(await exists(f))) throw new Error('The agent is not staged for this folder yet; start its runtime first.');
  return f;
}

function ServerCard({ s, list, token, team, onSignIn, onSignOut, busy }: {
  s: McpServer; list: ToolInfo[] | null; token: OAuthToken | undefined; team: boolean; busy: boolean;
  onSignIn(): void; onSignOut(): void;
}) {
  return (
    <div className="flex flex-col gap-1 rounded-md border p-2 text-xs" role="group" aria-label={`MCP server ${s.name || s.command || s.url || s.ref}`}>
      <div className="flex flex-wrap items-center gap-2">
        <Plug className="size-3.5 text-muted-foreground" />
        <span className="font-medium">{s.name || '(no name)'}</span>
        <Badge variant="outline">{s.kind === 'local' ? 'local command' : s.kind === 'remote' ? `remote, ${s.transport}` : 'catalog'}</Badge>
        {team ? <span className="text-muted-foreground">used by {s.agent}</span> : null}
        {s.kind === 'remote' ? (
          <span className="ml-auto flex items-center gap-1">
            {token ? <span className={token.expired ? 'text-warning' : 'text-success'}>{token.expired ? 'Sign-in expired' : 'Signed in'}{token.expires_at ? ` until ${new Date(token.expires_at).toLocaleString()}` : ''}</span> : null}
            {token ? (
              <Button size="sm" variant="ghost" disabled={busy} onClick={onSignOut}>
                <LogOut /> Sign out
              </Button>
            ) : null}
            {!token || token.expired ? (
              <Button size="sm" variant="ghost" disabled={busy || !s.name} title={s.name ? undefined : 'Only a server with a name can be signed in to from Docker Agent.'} onClick={onSignIn}>
                <LogIn /> Sign in
              </Button>
            ) : null}
          </span>
        ) : null}
      </div>
      <div className="break-all font-mono text-[11px] text-muted-foreground">
        {s.kind === 'local' ? [s.command, ...(s.args ?? [])].join(' ') : s.kind === 'remote' ? s.url : s.ref}
      </div>
      {s.envNames.length ? <div>Environment: <span className="font-mono">{s.envNames.join(', ')}</span> <span className="text-muted-foreground">(values not shown)</span></div> : null}
      {s.headerNames.length ? <div>Headers: <span className="font-mono">{s.headerNames.join(', ')}</span> <span className="text-muted-foreground">(values not shown)</span></div> : null}
      {s.filter.length ? <div>Only the tools: <span className="font-mono">{s.filter.join(', ')}</span></div> : null}
      {list ? (
        list.length ? (
            <ul aria-label={`Tools of ${s.name || 'the server'}`} className="mt-1 flex flex-col gap-0.5">
              {list.map((t) => (
                <li key={t.name} className="flex gap-2">
                  <Wrench className="mt-0.5 size-3 shrink-0 text-muted-foreground" />
                  <span className="font-mono">{t.name}</span>
                  {t.annotations?.readOnlyHint ? <Badge variant="outline">read-only</Badge> : null}
                  <span className="min-w-0 truncate text-muted-foreground" title={t.description}>{t.description}</span>
                </li>
              ))}
            </ul>
        ) : (
          <div className="text-muted-foreground">No tools (the server did not start, needs a sign-in, or offers none). The runtime log has details.</div>
        )
      ) : null}
    </div>
  );
}

export function McpPanel({ agent, config, control }: { agent: string; config: Config | null; control: AgentControl | null }) {
  const servers = mcpServers(config);
  const members = (config?.agents ?? []).map((a) => a.Name ?? a.name ?? '?');
  const [tools, setTools] = useState<AgentTools[] | null>(null);
  const [tokens, setTokens] = useState<OAuthToken[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const hasRemote = servers.some((s) => s.kind === 'remote');
  const run = async (what: string, fn: () => Promise<void>) => {
    setBusy(what);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(null);
    }
  };
  const loadTokens = async () => {
    if (!control) return;
    setTokens(await oauthList(control.bridge, await engine(control)));
  };
  useEffect(() => {
    setTools(null);
    setTokens([]);
  }, [agent, control?.folder]);

  const showTools = () => run('tools', async () => {
    if (!control) return;
    const out = await listToolsets(control.bridge, { ...(await engine(control)), file: await stagedFile(control, agent) });
    setTools(parseToolsets(out));
    await log(`mcp: listed the tools of ${agent}`);
    // Only on request: docker-agent's sign-in store opens the system keyring, which can ask for a
    // password (KWallet, GNOME Keyring).
    if (hasRemote) await loadTokens();
  });
  const signIn = (s: McpServer) => run('signin', async () => {
    if (!control) return;
    useToasts.getState().push({ level: 'info', title: `Signing in to ${s.name}`, body: 'Your browser opens the sign-in page; Docker Agent waits up to 5 minutes.' });
    await oauthLogin(control.bridge, await engine(control), await stagedFile(control, agent), s.name);
    await log(`mcp: signed in to a remote server of ${agent}`);
    await loadTokens();
    useToasts.getState().push({ level: 'success', title: `Signed in to ${s.name}`, body: 'Restart the runtime if chats should use the new sign-in now.' });
  });
  const signOut = (s: McpServer) => run('signout', async () => {
    if (!control || !s.url) return;
    const ok = await confirmAction({
      title: `Sign out of ${s.name || s.url}?`,
      body: <>The stored sign-in for <span className="break-all font-mono">{s.url}</span> is removed. Chats that use this server ask you to sign in again.</>,
      confirmLabel: 'Sign out',
      destructive: true,
    });
    if (!ok) return;
    await oauthRemove(control.bridge, await engine(control), s.url);
    await log(`mcp: signed out of a remote server of ${agent}`);
    await loadTokens();
  });
  const restart = () => run('restart', async () => {
    if (!control) return;
    const r = await control.restart(`Restarted the MCP servers of “${agent}”.`);
    if (r === 'busy') throw new Error('The runtime is starting right now; nothing was restarted.');
    if (r !== 'cancelled') useToasts.getState().push({ level: 'success', title: 'Runtime restarted', body: 'Its MCP servers were started again.' });
  });
  return (
    <section aria-label="MCP servers" className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-[13px] font-semibold">MCP servers</h3>
        {servers.length ? (
          <Button size="sm" variant="outline" disabled={!!busy || !control} onClick={() => void showTools()}>
            {busy === 'tools' ? <Spinner /> : <Wrench />} {tools ? 'List tools again' : hasRemote ? 'Show tools and sign-ins' : 'Show tools'}
          </Button>
        ) : null}
        {servers.length ? (
          <Button size="sm" variant="ghost" disabled={!!busy || !control} onClick={() => void restart()} title="docker-agent cannot restart one server; this restarts the folder's runtime.">
            <RefreshCw /> Restart servers
          </Button>
        ) : null}
      </div>
      {!servers.length ? <p className="text-xs text-muted-foreground">This agent uses no MCP server. To add one, use Change with builder.</p> : null}
      {busy === 'tools' ? <p className="text-xs text-muted-foreground">Starting the servers to list their tools…</p> : null}
      {busy === 'signin' ? <p className="text-xs text-muted-foreground"><KeyRound className="inline size-3" /> Waiting for the sign-in in your browser…</p> : null}
      {error ? <pre role="alert" className="max-h-40 overflow-auto whitespace-pre-wrap rounded-md bg-destructive/10 p-2 text-xs text-destructive">{error}</pre> : null}
      {servers.map((s, i) => (
        <ServerCard
          key={`${s.agent}|${s.name}|${i}`}
          s={s}
          list={tools ? toolsOf(s, tools, servers) : null}
          token={s.url ? tokens.find((t) => t.resource_url === s.url) : undefined}
          team={members.length > 1}
          busy={!!busy}
          onSignIn={() => void signIn(s)}
          onSignOut={() => void signOut(s)}
        />
      ))}
    </section>
  );
}
