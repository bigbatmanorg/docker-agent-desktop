// Skills of an agent (roadmap 0.5 milestone 12), on the Agents screen, in part from
// apps/desktop/src/features/skills/ (old project, MIT): which team member uses which skills (the
// resolved config, read-only), the skills docker-agent finds for this folder (`docker-agent-desktop-bridge skills`),
// a skill's SKILL.md (frontmatter and sanitized Markdown, never run, read-only since 0.8: the
// builder agent creates and changes skills), and skill tools seen in open chats.
import { BookOpen, RefreshCw, X } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import type { AgentFileConfig } from '../../client/api.ts';
import { log } from '../../log.ts';
import { getEnv } from '../../platform/env.ts';
import { fileSize, readText } from '../../platform/fs.ts';
import { join } from '../../platform/paths.ts';
import { listSkills } from '../../runtime/agent-ops.ts';
import { homeVar, parseSkills, skillRoots, skillScope, skillsUse, skillUses, splitFrontmatter, type AgentSkills, type SkillInfo, type SkillScope } from '../../runtime/skills.ts';
import type { AgentControl } from '../../stores/agents.ts';
import { chatInfo, errText, useConversations, visibleItems } from '../../stores/conversations.ts';
import { Markdown } from '../Markdown.tsx';
import { Badge } from '../kit/badge.tsx';
import { Button } from '../kit/button.tsx';
import { Spinner } from '../kit/misc.tsx';
import { engine, stagedFile } from './McpPanel.tsx';

const SKILL_MAX = 1024 * 1024;
const SCOPE: Record<SkillScope, string> = { project: 'this folder', global: 'your home folder', remote: 'remote (cached copy)', inline: 'in the agent file', other: 'elsewhere' };

interface Open { agent: string; skill: SkillInfo; scope: SkillScope; text: string; crlf: boolean }

export function SkillsPanel({ agent, config, control, file = null }: {
  agent: string; config: AgentFileConfig | null; control: AgentControl | null;
  /** A native configuration loaded in place. */
  file?: string | null;
}) {
  const members = (config?.agents ?? []).map((a) => ({ name: a.Name ?? a.name ?? '?', use: skillsUse(a.skills) }));
  const enabled = members.some((m) => m.use.enabled);
  const [home, setHome] = useState('');
  const [list, setList] = useState<AgentSkills[] | null>(null);
  const [open, setOpen] = useState<Open | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const folder = control?.folder ?? '';
  const cacheDir = control ? join(control.home, 'engine', 'cache') : '';
  const roots = useMemo(() => (folder ? skillRoots(folder, home) : []), [folder, home]);
  const scopeOf = (s: SkillInfo) => skillScope(s.path, roots, cacheDir);

  useEffect(() => {
    void getEnv(homeVar()).then(setHome, () => setHome(''));
  }, []);
  useEffect(() => {
    setList(null);
    setOpen(null);
  }, [agent, folder]);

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
  const load = async (): Promise<AgentSkills[]> => {
    if (!control) return [];
    const next = parseSkills(await listSkills(control.bridge, { ...(await engine(control)), file: await stagedFile(control, agent, file) }));
    setList(next);
    await log(`skills: listed the skills of ${agent} (${next.reduce((n, a) => n + a.skills.length, 0)})`);
    return next;
  };
  const show = (member: string, s: SkillInfo) => run('open', async () => {
    const scope = scopeOf(s).scope;
    if (!s.path) {
      setOpen({ agent: member, skill: s, scope, text: '', crlf: false });
      return;
    }
    if ((await fileSize(s.path)) > SKILL_MAX) throw new Error('This SKILL.md is larger than 1 MB; Docker Agent does not show it.');
    const raw = await readText(s.path);
    setOpen({ agent: member, skill: s, scope, text: raw.replace(/\r\n/g, '\n'), crlf: raw.includes('\r\n') });
  });
  const openChats = useConversations((s) => s.open);
  const uses = useMemo(
    () => skillUses(Object.values(openChats).filter((e) => e.folder === folder).map((e) => ({ id: e.sessionId, items: visibleItems(e) }))),
    [openChats, folder],
  );

  const fm = open ? splitFrontmatter(open.text) : null;
  return (
    <section aria-label="Skills" className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-[13px] font-semibold">Skills</h3>
        <Button size="sm" variant="outline" disabled={!!busy || !control} onClick={() => void run('list', async () => void (await load()))}>
          {busy === 'list' ? <Spinner /> : list ? <RefreshCw /> : <BookOpen />} {list ? 'List skills again' : 'Show skills'}
        </Button>
      </div>
      <ul aria-label="Skills in the agent file" className="flex flex-col gap-0.5 text-xs">
        {members.map((m) => (
          <li key={m.name}>
            {members.length > 1 ? <span className="font-medium">{m.name}: </span> : null}
            {!m.use.enabled ? (
              <span className="text-muted-foreground">uses no skills (turn them on with <span className="font-mono">skills: true</span> in the YAML)</span>
            ) : (
              <span>
                skills from {m.use.sources.map((s) => (s === 'local' ? 'local folders' : s)).join(', ') || 'the agent file only'}
                {m.use.include.length ? <>, only <span className="font-mono">{m.use.include.join(', ')}</span></> : null}
                {m.use.inline.length ? <>, defined in the file: <span className="font-mono">{m.use.inline.join(', ')}</span></> : null}
              </span>
            )}
          </li>
        ))}
      </ul>
      {busy === 'list' ? <p className="text-xs text-muted-foreground">Asking docker-agent which skills it finds for this folder…</p> : null}
      {error ? <pre role="alert" className="max-h-40 overflow-auto whitespace-pre-wrap rounded-md bg-destructive/10 p-2 text-xs text-destructive">{error}</pre> : null}
      {list
        ? list.filter((a) => members.length <= 1 || a.skills.length).map((a) => (
            <div key={a.agent} className="flex flex-col gap-1 text-xs">
              {members.length > 1 ? <div className="font-medium">{a.agent}</div> : null}
              {a.skills.length ? (
                <ul aria-label={`Skills of ${a.agent}`} className="flex flex-col gap-0.5">
                  {a.skills.map((s) => (
                    <li key={s.name} className="flex items-baseline gap-2">
                      <button type="button" className="font-mono text-primary underline-offset-2 hover:underline" aria-label={`Skill ${s.name}`} onClick={() => void show(a.agent, s)}>
                        {s.name}
                      </button>
                      {s.forked ? <Badge variant="outline">runs as a sub-agent</Badge> : null}
                      <Badge variant="outline">{SCOPE[scopeOf(s).scope]}</Badge>
                      <span className="min-w-0 truncate text-muted-foreground" title={s.description}>{s.description}</span>
                    </li>
                  ))}
                </ul>
              ) : (
                <div className="text-muted-foreground">{enabled ? 'docker-agent finds no skill for this agent in this folder.' : 'No skills.'}</div>
              )}
            </div>
          ))
        : null}
      {open && fm ? (
        <div className="flex flex-col gap-2 rounded-md border p-3 text-xs" role="group" aria-label={`SKILL.md of ${open.skill.name}`}>
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-semibold">{open.skill.name}</span>
            <span className="min-w-0 break-all font-mono text-[11px] text-muted-foreground">{open.skill.path ?? 'defined in the agent file'}</span>
            <span className="ml-auto flex gap-1">
              <Button size="sm" variant="ghost" disabled={!!busy} onClick={() => setOpen(null)}>
                <X /> Close
              </Button>
            </span>
          </div>
          {open.skill.path ? (
            <>
              {!fm.found ? <p className="text-warning">This file has no frontmatter block; docker-agent ignores it.</p> : null}
              {fm.entries.length ? (
                <dl aria-label="Frontmatter" className="grid grid-cols-[max-content_1fr] gap-x-3 gap-y-0.5">
                  {fm.entries.map(([k, v], i) => (
                    <div key={`${k}${i}`} className="contents">
                      <dt className="font-mono text-muted-foreground">{k}</dt>
                      <dd className="whitespace-pre-wrap break-words">{v}</dd>
                    </div>
                  ))}
                </dl>
              ) : null}
              <div className="max-h-96 overflow-auto rounded-md border p-2">
                <Markdown text={fm.body} />
              </div>
              <p className="text-[11px] text-muted-foreground">{open.scope === 'remote' ? 'A cached copy of a remote skill: change it at its source.' : 'To change or add a skill, use Change with builder.'}</p>
            </>
          ) : (
            <p className="text-muted-foreground">{open.skill.description} — defined in the agent file; edit it in the YAML.</p>
          )}
        </div>
      ) : null}
      {uses.length ? (
        <div className="flex flex-col gap-0.5 text-xs">
          <div className="font-medium">Used in open chats</div>
          <ul aria-label="Skill use in open chats" className="flex flex-col gap-0.5">
            {uses.slice(0, 50).map((u) => (
              <li key={`${u.chat}${u.id}`} className="flex gap-2">
                <span className="font-mono">{u.skill}</span>
                <span className="text-muted-foreground">{u.how === 'read' ? 'read' : u.how === 'file' ? `read the file ${u.detail ?? ''}` : 'ran as a sub-agent'}</span>
                <span className="min-w-0 truncate">in “{chatInfo(u.chat)?.title || 'Untitled chat'}”{u.agent ? ` by ${u.agent}` : ''}</span>
                <span className="text-muted-foreground">{u.status}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  );
}
