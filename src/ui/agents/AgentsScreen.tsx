// The Agents view: since 0.8 (roadmap milestone 16) a read-mostly overview of each agent — team tree,
// built-in tools, MCP servers, skills — with Change with builder (a builder chat in a drawer) and
// Edit YAML in a modal window. Creating agents, skills and MCP servers is the builder's job. Every
// change restarts the runtime, because docker-agent reads agent files once at start.
import { Bot, CornerDownRight, ExternalLink, FileCode, FolderOpen, Plus, Save, Star, Trash2, Users, Wand2, Wrench, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { AgentFileConfig } from '../../client/api.ts';
import { log } from '../../log.ts';
import { exists, readText, remove, writeText } from '../../platform/fs.ts';
import { useConversations } from '../../stores/conversations.ts';
import { basename, dirname, join } from '../../platform/paths.ts';
import { agentsDir, customizeTargets, instructionFiles, type AgentLocation } from '../../runtime/agent-files.ts';
import { builderPrompt, teamTree, type TeamNode } from '../../runtime/overview.ts';
import { agentBadge } from '../../runtime/project-runtime.ts';
import { checkAgentText, openWithSystem, saveFolderDefault, saveProjectAgents } from '../../runtime/agent-ops.ts';
import { sharedFiles, fsStageOps } from '../../runtime/staging.ts';
import { setFolderAgents, useAgentControl, useAgents, useFolderDefault, useProjectAgents } from '../../stores/agents.ts';
import { useFolderAgents, useFolderApi, useProject, type AgentInfo } from '../../stores/runtime.ts';
import { workspaceActions } from '../../stores/workspace.ts';
import { useSettings } from '../../stores/settings.ts';
import { useToasts } from '../../stores/toasts.ts';
import { useDefaultAgent } from '../chat/AgentPicker.tsx';
import { Badge } from '../kit/badge.tsx';
import { AgentModelMenu, TeamRoleModels } from '../chat/ChatMenus.tsx';
import { McpPanel } from './McpPanel.tsx';
import { ToolsPanel } from './ToolsPanel.tsx';
import { SkillsPanel } from './SkillsPanel.tsx';
import { MemoryNavItem, MemoryPanel } from './MemoryPanel.tsx';
import { PlansNavItem, PlansPanel } from './PlansPanel.tsx';
import { NativeSourcePicker } from './NativeSourcePicker.tsx';
import { stagedPath } from './engine.ts';

/** The Agents screen's selection that shows the shared memory instead of an agent. */
const MEMORY_VIEW = '\u0000memory';
/** The same for the shared plans (1.2 M4). */
const PLANS_VIEW = '\u0000plans';

import { Button } from '../kit/button.tsx';
import { confirmAction } from '../kit/confirm.tsx';
import { Textarea } from '../kit/input.tsx';
import { EmptyState } from '../kit/misc.tsx';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '../kit/dialog.tsx';
import { ConversationView } from '../chat/ConversationView.tsx';
import { CodeBlock } from '../Markdown.tsx';
import { cn } from '../utils.ts';

const LOCATION_LABEL: Record<AgentLocation, string> = { project: 'this folder', global: 'all folders (global)' };

async function readAgentText(a: AgentInfo): Promise<string> {
  if (a.source === 'built-in') {
    const r = await fetch(a.path);
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return r.text();
  }
  return readText(a.path);
}

/** Restart after a change; returns the rejection text for `file` (or null) and tells the user. */
/** The control of the folder the Agents screen shows. */
const screenControl = () => {
  const s = useAgents.getState();
  return s.folder ? s.controls[s.folder] ?? null : null;
};
const screenProjectAgents = () => {
  const s = useAgents.getState();
  return (s.folder ? s.projectAgents[s.folder] : undefined) ?? { names: [], choice: null };
};

const RESTART_BUSY = 'The runtime is starting right now; nothing was restarted. Try again in a moment.';

async function restartAfter(reason: string, file: string | null): Promise<string | null | 'cancelled'> {
  const control = screenControl();
  if (!control) return 'The runtime is not running.';
  const r = await control.restart(reason);
  if (r === 'cancelled') return r;
  // Nothing was restarted: say so instead of "Runtime restarted" (review U14).
  if (r === 'busy') return RESTART_BUSY;
  if (r && file && r.includes(file)) return r;
  useToasts.getState().push({ level: 'success', title: 'Runtime restarted', body: `${reason} Chats now use the new agent definitions.` });
  if (r) useToasts.getState().push({ level: 'warning', title: 'Some agent files were not loaded', body: r.slice(0, 400) });
  return null;
}

/**
 * Writing a project agent is the user's own choice, so it switches this folder's own agents on
 * (review S2). Returns the sentence the confirmation adds when others were switched off.
 */
function folderAgentsNote(): string {
  const { names, choice } = screenProjectAgents();
  return choice === 'deny' && names.length ? ` This also switches this folder's other agents on again (${names.join(', ')}).` : '';
}
async function allowFolderAgents(folder: string, projectDir: string): Promise<void> {
  const cur = screenProjectAgents();
  if (cur.choice === 'allow') return;
  await saveProjectAgents(projectDir, 'allow');
  setFolderAgents(folder, { projectAgents: { ...cur, choice: 'allow' } });
}

/** Shown when the folder has its own agent files: whether they are used, and a switch. */
function FolderAgentsChoice() {
  const control = useAgentControl();
  const { names, choice } = useProjectAgents(control?.folder);
  const [busy, setBusy] = useState(false);
  if (!names.length || !control) return null;
  const used = choice === 'allow';
  const change = async () => {
    const next = used ? 'deny' : 'allow';
    if (next === 'allow') {
      const ok = await confirmAction({
        title: 'Use this folder\'s own agents?',
        body: `${names.join(', ')} from ${join(control.folder, '.docker-agent-desktop', 'agents')}. An agent file can replace the default agent and can run commands through hooks without asking you. Use them only if you trust this folder.`,
        confirmLabel: 'Use them',
      });
      if (!ok) return;
    }
    setBusy(true);
    try {
      await saveProjectAgents(control.projectDir, next);
      setFolderAgents(control.folder, { projectAgents: { names, choice: next } });
      await log(`agents: folder agents ${next === 'allow' ? 'allowed' : 'denied'} on the Agents screen`);
      await restartAfter(next === 'allow' ? 'This folder\'s own agents are used now.' : 'This folder\'s own agents are no longer used.', null);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="mx-1 mb-1 flex flex-col gap-1 rounded-md border p-2 text-[11px]" aria-label="This folder's own agents">
      <span>
        This folder has its own agents ({names.join(', ')}): <strong>{used ? 'used' : 'not used'}</strong>.
      </span>
      <Button size="sm" variant="outline" disabled={busy} onClick={() => void change()}>
        {used ? 'Stop using them' : 'Use them'}
      </Button>
    </div>
  );
}

/** A team member in the overview: name, model, description, built-in tool chips, then its sub-agents. */
function TeamNodeView({ node, depth }: { node: TeamNode; depth: number }) {
  return (
    <li className="flex flex-col gap-1" aria-label={`Member ${node.name}`}>
      <div className="flex flex-col gap-0.5 rounded-md border bg-card px-2 py-1.5" style={{ marginLeft: depth * 16 }}>
        <div className="flex flex-wrap items-center gap-1.5 text-[12px]">
          {depth ? <CornerDownRight className="size-3 text-muted-foreground" /> : <Users className="size-3.5 text-muted-foreground" />}
          <span className="font-medium">{node.name}</span>
          <span className="font-mono text-[11px] text-muted-foreground">{node.model && node.model !== 'auto' ? node.model : 'default model'}</span>
          {node.tools.map((t) => <Badge key={t} variant="outline" className="text-[10px]">{t}</Badge>)}
          {node.computer.map((k) => <Badge key={k} variant="primary" className="text-[10px]" title={k === 'browser' ? 'Drives a web browser (agent-browser)' : 'Operates desktop apps (agent-desktop)'}>{k === 'browser' ? 'Browser' : 'Computer'}</Badge>)}
          {node.mcp ? <Badge variant="outline" className="text-[10px]">{node.mcp} MCP</Badge> : null}
        </div>
        {node.description ? <span className="line-clamp-2 text-[11px] text-muted-foreground">{node.description}</span> : null}
      </div>
      {node.children.length ? <ul className="flex flex-col gap-1">{node.children.map((c) => <TeamNodeView key={c.name} node={c} depth={depth + 1} />)}</ul> : null}
    </li>
  );
}

/**
 * Edit YAML in a modal window (milestone 16): check with docker-agent, write, restart, and put the
 * previous file back when the restarted runtime rejects it. A built-in agent is saved as a copy in
 * the layer the user picks first.
 */
function YamlDialog({ agent, text, onClose, onSaved }: { agent: AgentInfo; text: string; onClose(): void; onSaved(next: string): void }) {
  const control = useAgentControl();
  const select = useAgents((s) => s.select);
  const [draft, setDraft] = useState(text);
  const [to, setTo] = useState<AgentLocation | null>(agent.source === 'built-in' ? null : agent.source);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const targets = customizeTargets(agent.source);
  const save = async () => {
    if (!control || !to) return;
    setBusy(true);
    setProblem(null);
    try {
      const file = agent.source === to ? agent.path : join(agentsDir(to, control.home, control.folder, join), `${agent.name}.yaml`);
      const copy = file !== agent.path;
      if (copy && (await exists(file))) throw new Error(`${file} already exists.`);
      if (copy && to === 'project') {
        const ok = await confirmAction({
          title: `Save “${agent.name}” for this folder?`,
          body: `Docker Agent writes ${file}; it is used in this folder instead of the ${agent.source} agent. This creates a .docker-agent-desktop folder in your project.${folderAgentsNote()}`,
          confirmLabel: 'Save',
        });
        if (!ok) return;
      }
      const err = await checkAgentText(control.bridge, control.runtime, control.home, agent.name, draft, useSettings.getState().settings.genUi.instructions);
      if (err) throw new Error(err);
      await writeText(file, draft);
      if (copy && to === 'project') await allowFolderAgents(control.folder, control.projectDir);
      await log(`agents: saved ${file}`);
      const putBack = async () => (copy ? remove(file) : writeText(file, text));
      const r = await restartAfter(`Saved “${agent.name}”${copy ? ` for ${LOCATION_LABEL[to]}` : ''}.`, file);
      if (r === 'cancelled') {
        await putBack();
        throw new Error('Not saved: the restart was cancelled, so the previous file was put back.');
      }
      if (r) {
        await putBack();
        await restartAfter(`Put the previous “${agent.name}” back.`, null);
        throw new Error(`docker-agent rejected the file; the previous version is back in place.\n\n${r}`);
      }
      if (copy) select(agent.name);
      else onSaved(draft);
      onClose();
    } catch (e) {
      setProblem(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open onOpenChange={(o) => { if (!o && !busy) onClose(); }}>
      <DialogContent wide aria-describedby={undefined} className="flex max-h-[85vh] flex-col">
        <DialogHeader>
          <DialogTitle>{agent.name}.yaml</DialogTitle>
        </DialogHeader>
        {to === null ? (
          <div className="flex flex-col gap-2 text-[13px]" role="group" aria-label="Where to save">
            <span>“{agent.name}” is built in. Your edited copy replaces it:</span>
            <div className="flex gap-2">
              {targets.map((t) => (
                <Button key={t} variant="outline" onClick={() => setTo(t)}>
                  {t === 'project' ? 'In this folder' : 'In all folders'}
                </Button>
              ))}
            </div>
          </div>
        ) : (
          <>
            <Textarea aria-label="Agent YAML" spellCheck={false} wrap="off" autoFocus className="min-h-[50vh] flex-1 whitespace-pre font-mono text-xs" value={draft} onChange={(e) => setDraft(e.target.value)} />
            {problem ? <pre className="max-h-40 overflow-auto whitespace-pre-wrap rounded-md bg-destructive/10 p-2 text-xs text-destructive" role="alert">{problem}</pre> : null}
            <DialogFooter className="items-center">
              <span className="mr-auto text-[11px] text-muted-foreground">
                {agent.source === 'built-in' || agent.source !== to ? `Saved as a copy for ${LOCATION_LABEL[to]}. ` : ''}Saving checks the file with docker-agent, then restarts the runtime.
              </span>
              <Button variant="ghost" disabled={busy} onClick={onClose}>Cancel</Button>
              <Button disabled={busy || draft === text && agent.source === to} onClick={() => void save()}>
                <Save /> Save
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

/**
 * A toolset change of an agent file of the app's own (1.2 M2): check with docker-agent, write only
 * if the file is still `before`, restart; the previous file is put back when the restart is
 * cancelled or docker-agent rejects the new one.
 */
async function applyAgentEdit(agent: AgentInfo, before: string, after: string, reason: string): Promise<void> {
  const control = screenControl();
  if (!control) throw new Error('The runtime is not running.');
  const err = await checkAgentText(control.bridge, control.runtime, control.home, agent.name, after, useSettings.getState().settings.genUi.instructions);
  if (err) throw new Error(`docker-agent does not accept the changed file; nothing was written.\n\n${err}`);
  if ((await readText(agent.path)) !== before) throw new Error('The file changed since it was read; nothing was written. Open the agent again.');
  // The toolset cards (and the index a removal uses) come from what the runtime loaded: the
  // staged copy. If the file was edited since, they may name another toolset (1.2 review finding 1).
  const staged = stagedPath(control, agent.name);
  if (!(await exists(staged)) || (await readText(staged)) !== before) {
    throw new Error('The runtime still uses an older version of this file, so the toolsets shown may not match it; nothing was written. Reload the folder\'s agents, then try again.');
  }
  await writeText(agent.path, after);
  await log(`agents: toolsets of ${agent.path} changed`);
  const r = await restartAfter(reason, agent.path);
  if (r === 'cancelled' || r === RESTART_BUSY) {
    await writeText(agent.path, before);
    throw new Error(r === 'cancelled'
      ? 'Not changed: the restart was cancelled, so the previous file was put back.'
      : 'Not changed: the runtime was starting, so nothing was restarted and the previous file was put back. Try again in a moment.');
  }
  if (r) {
    await writeText(agent.path, before);
    await restartAfter(`Put the previous “${agent.name}” back.`, null);
    throw new Error(`docker-agent rejected the file; the previous version is back in place.\n\n${r}`);
  }
}

function AgentDetail({ agent, onBuilder }: { agent: AgentInfo; onBuilder(agent: AgentInfo): void }) {
  const control = useAgentControl();
  const api = useFolderApi(control?.folder);
  const folderDefault = useFolderDefault(control?.folder);
  const select = useAgents((s) => s.select);
  const globalDefault = useSettings((s) => s.settings.defaultAgent);
  const updateSettings = useSettings((s) => s.update);
  const [text, setText] = useState<string | null>(null);
  const [config, setConfig] = useState<AgentFileConfig | null>(null);
  const [editing, setEditing] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const writable = agent.source !== 'built-in' && !agent.native;

  useEffect(() => {
    setText(null);
    setEditing(false);
    setProblem(null);
    readAgentText(agent).then(setText, (e) => setProblem(`Could not read the file: ${String(e)}`));
  }, [agent.name, agent.path]);
  useEffect(() => {
    // A late answer from a runtime that has since restarted, or for another agent, is dropped
    // (1.2 M2 GUI check: it blanked the Tools section after a toolset change).
    let live = true;
    api?.getAgentConfig(agent.name).then((c) => live && setConfig(c), () => live && setConfig(null));
    return () => {
      live = false;
    };
  }, [agent.name, api]);

  const toast = (title: string, body?: string) => useToasts.getState().push({ level: 'info', title, ...(body ? { body } : {}) });
  const guard = async (fn: () => Promise<void>) => {
    setBusy(true);
    setProblem(null);
    try {
      await fn();
    } catch (e) {
      setProblem(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const del = () => guard(async () => {
    const ok = await confirmAction({
      title: `Delete “${agent.name}”?`,
      body: `${agent.path} is deleted. A built-in or global agent of the same name is used again, if there is one. Chats that use this agent need another agent before their next message.`,
      confirmLabel: 'Delete',
      destructive: true,
    });
    if (!ok) return;
    await remove(agent.path);
    await log(`agents: deleted ${agent.path}`);
    select(null);
    await restartAfter(`Deleted “${agent.name}”.`, null);
  });

  const open = (path: string) => guard(async () => {
    if (!control) return;
    await openWithSystem(control.bridge, path);
    await log(`agents: opened ${path}`);
  });

  const setGlobalDefault = () => guard(async () => {
    await updateSettings({ defaultAgent: agent.name });
    toast(`“${agent.name}” is the default agent`, 'New chats in every folder start with it, unless a folder has its own default.');
  });
  const toggleFolderDefault = () => guard(async () => {
    if (!control) return;
    const next = folderDefault === agent.name ? null : agent.name;
    await saveFolderDefault(control.projectDir, next);
    setFolderAgents(control.folder, { folderDefault: next });
    toast(next ? `“${agent.name}” is this folder's default agent` : 'This folder uses the global default agent again');
  });

  const tree = teamTree(config);
  const team = tree.length > 1 || !!tree[0]?.children.length;
  // The members' models (1.1 M4) are written into the built-in team file only.
  const builtInTeam = agent.name === 'team' && agent.source === 'built-in';

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-4" aria-label={`Agent ${agent.name}`}>
      <div className="flex flex-wrap items-center gap-2">
        <Bot className="size-5 text-muted-foreground" />
        <h2 className="text-[15px] font-semibold">{agent.name}</h2>
        <Badge variant={agent.source === 'built-in' ? 'default' : 'primary'}>{agentBadge(agent)}</Badge>
        {globalDefault === agent.name ? <Badge variant="outline">default</Badge> : null}
        {folderDefault === agent.name ? <Badge variant="outline">default in this folder</Badge> : null}
        <span className="ml-auto flex items-center gap-1 text-xs">
          <span className="text-muted-foreground">Model</span>
          <AgentModelMenu agent={agent.name} team={team} members={builtInTeam} />
        </span>
      </div>
      {agent.native ? <div className="rounded border p-2 text-xs break-all">Original configuration: {agent.path} <Button size="sm" variant="ghost" onClick={() => void open(agent.path)}>Open in editor</Button></div> : null}
      {agent.description ? <p className="text-[13px]">{agent.description}</p> : null}
      <div className="flex flex-wrap gap-2">
        <Button size="sm" disabled={busy || !control || agent.native} onClick={() => onBuilder(agent)}>
          <Wand2 /> Change with builder
        </Button>
        <Button size="sm" variant="outline" disabled={busy || text === null || agent.native} onClick={() => setEditing(true)}>
          <FileCode /> Edit YAML
        </Button>
        {writable ? (
          <>
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => void open(agent.path)}>
              <ExternalLink /> Open in editor
            </Button>
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => void open(dirname(agent.path))}>
              <FolderOpen /> Reveal folder
            </Button>
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => void del()} aria-label={`Delete ${agent.name}`}>
              <Trash2 /> Delete
            </Button>
          </>
        ) : null}
        {globalDefault !== agent.name ? (
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => void setGlobalDefault()}>
            <Star /> Make default
          </Button>
        ) : null}
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => void toggleFolderDefault()}>
          <Star /> {folderDefault === agent.name ? 'Stop being the default in this folder' : 'Default in this folder'}
        </Button>
      </div>
      {problem ? <pre className="max-h-40 shrink-0 overflow-auto whitespace-pre-wrap rounded-md bg-destructive/10 p-2 text-xs text-destructive" role="alert">{problem}</pre> : null}
      {team ? (
        <section aria-label="Team" className="flex flex-col gap-1.5">
          <h3 className="text-[12px] font-semibold">Team</h3>
          <ul className="flex flex-col gap-1">{tree.map((n) => <TeamNodeView key={n.name} node={n} depth={0} />)}</ul>
        </section>
      ) : null}
      {builtInTeam ? <TeamRoleModels onReload={control ? () => void workspaceActions().reloadAgents(control.folder) : null} /> : null}
      <ToolsPanel
        agent={agent.name}
        config={config}
        control={control}
        file={agent.native ? agent.path : null}
        editor={writable && text !== null ? {
          text,
          apply: async (after, reason) => {
            await applyAgentEdit(agent, text, after, reason);
            // The restart gives a new api, and the effect above reads the new config from it.
            setText(after);
          },
        } : null}
        onOpenPlans={() => select(PLANS_VIEW)}
        editNote={agent.native
          ? 'To change toolsets, edit the original configuration (Open in editor).'
          : agent.source === 'built-in' ? 'A built-in agent: to change its toolsets, save a copy with Edit YAML or use Change with builder.' : null}
      />
      <McpPanel agent={agent.name} config={config} control={control} file={agent.native ? agent.path : null} />
      <SkillsPanel agent={agent.name} config={config} control={control} file={agent.native ? agent.path : null} />
      {agent.source === 'built-in' && text !== null ? <InstructionFiles yaml={text} /> : null}
      {editing && text !== null ? <YamlDialog agent={agent} text={text} onClose={() => setEditing(false)} onSaved={setText} /> : null}
    </div>
  );
}

/**
 * Change with builder (milestone 16): a builder chat in a drawer of the Agents screen, started with
 * one line of context. It is a normal chat (it stays in the chat list) and ends with the Apply card.
 */
function BuilderDrawer({ sessionId, onClose }: { sessionId: string; onClose(): void }) {
  return (
    <aside aria-label="Builder chat" className="flex w-[min(480px,45%)] shrink-0 flex-col border-l bg-background">
      <div className="flex items-center gap-2 border-b px-3 py-2 text-[13px] font-semibold">
        <Wand2 className="size-4 text-primary" /> Builder
        <span className="text-[11px] font-normal text-muted-foreground">Changes wait for Apply.</span>
        <Button size="icon" variant="ghost" className="ml-auto" aria-label="Close the builder chat" onClick={onClose}>
          <X />
        </Button>
      </div>
      <div className="flex min-h-0 flex-1 flex-col">
        <ConversationView sessionId={sessionId} />
      </div>
    </aside>
  );
}

/**
 * Under a built-in agent's YAML (milestone 14): the instruction files it names, read-only, as they
 * are staged now, and the switch for the generated-interface instructions.
 */
function InstructionFiles({ yaml }: { yaml: string }) {
  const files = instructionFiles(yaml);
  const instructions = useSettings((s) => s.settings.genUi.instructions);
  const setInstructions = useAgents((s) => s.setInstructions);
  const [texts, setTexts] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    sharedFiles(fsStageOps.fetchText, instructions).then(
      (fs) => live && setTexts(Object.fromEntries(fs.map((f) => [`_desktop/${f.name}`, f.text]))),
      () => live && setTexts({}),
    );
    return () => {
      live = false;
    };
  }, [instructions]);
  if (!files.length) return null;
  const toggle = async () => {
    if (!setInstructions) return;
    setBusy(true);
    try {
      const r = await setInstructions(!instructions);
      if (r === 'done') useToasts.getState().push({ level: 'success', title: 'Runtimes restarted', body: `The built-in agents now ${!instructions ? 'answer with interfaces where they help' : 'answer in plain Markdown'}.` });
    } catch (e) {
      useToasts.getState().push({ level: 'error', title: 'Not changed', body: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  };
  return (
    <section aria-label="Instruction files" className="mt-3 flex flex-col gap-1.5">
      <h3 className="text-[12px] font-semibold">Instruction files</h3>
      <label className="flex items-center gap-2 text-[12px]">
        <input type="checkbox" role="switch" checked={instructions} disabled={busy || !setInstructions} onChange={() => void toggle()} />
        Built-in agents use generated interfaces
        <span className="text-[11px] text-muted-foreground">(restarts the runtimes)</span>
      </label>
      {files.map((f) => (
        <details key={f} className="rounded-md border px-2 py-1">
          <summary className="cursor-default font-mono text-[11px]">{f}{texts[f] === '' ? ' (empty)' : ''}</summary>
          {texts[f] ? <CodeBlock code={texts[f]} lang="markdown" /> : null}
        </details>
      ))}
    </section>
  );
}

/** The folder the Agents screen works on, chosen among the window's folders (0.4). */
export function FolderPicker({ label = 'Agents of folder' }: { label?: string }) {
  const folders = useSettings((s) => s.settings.workspace.folders);
  const folder = useAgents((s) => s.folder);
  const state = useProject(folder)?.state ?? 'stopped';
  if (!folder) return null;
  return (
    <div className="flex flex-col gap-1 px-1 pb-1">
      <label className="flex flex-col gap-0.5 text-[11px] text-muted-foreground">
        Folder
        <select
          aria-label={label}
          className="h-7 rounded-md border bg-background px-1 text-[12px] text-foreground"
          value={folder}
          onChange={(e) => {
            useAgents.getState().setFolder(e.target.value);
            void workspaceActions().ensureStarted(e.target.value);
          }}
        >
          {folders.map((f) => (
            <option key={f} value={f} title={f}>
              {basename(f) || f}
            </option>
          ))}
        </select>
      </label>
      {state !== 'running' ? <span className="text-[11px] text-muted-foreground">{state === 'failed' ? 'The runtime of this folder failed; restart it from the folder menu.' : 'Starting the runtime of this folder…'}</span> : null}
    </div>
  );
}

export function AgentsScreen() {
  const control = useAgentControl();
  const folder = useAgents((s) => s.folder);
  const agents = useFolderAgents(folder);
  const selected = useAgents((s) => s.selected);
  const select = useAgents((s) => s.select);
  const defaultAgent = useDefaultAgent(folder);
  const hasBuilder = agents.some((a) => a.name === 'builder');
  const [drawer, setDrawer] = useState<string | null>(null);
  const agent = control ? agents.find((a) => a.name === selected) ?? null : null;
  useEffect(() => setDrawer(null), [folder]);
  const openBuilder = async (prompt: string) => {
    if (!folder) return;
    const conv = useConversations.getState();
    const id = await conv.createSession(folder, 'builder');
    if (!id) {
      useToasts.getState().push({ level: 'error', title: 'Could not start a builder chat', body: useConversations.getState().createError ?? undefined });
      return;
    }
    conv.setDraft(id, { text: prompt, files: [] });
    await log(`agents: builder chat ${id}`);
    setDrawer(id);
  };
  return (
    <div className="@container flex h-full min-h-0">
      {/* With the builder drawer open on a narrow window the list steps aside (UI-REVIEW A2). */}
      <div className={cn('flex w-60 shrink-0 flex-col gap-1 border-r p-2', drawer && '@max-4xl:hidden')}>
        <FolderPicker />
        <div className="flex items-center justify-between px-1">
          <h2 className="text-[13px] font-semibold">Agents</h2>
          <Button size="sm" variant="outline" disabled={!control || !hasBuilder} title="Describe the agent; the builder writes it." onClick={() => void openBuilder(builderPrompt(null))}>
            <Plus /> New agent
          </Button>
        </div>
        <NativeSourcePicker />
        {!control?.nativeFile ? <FolderAgentsChoice /> : null}
        <nav aria-label="Agent list" className="flex min-h-0 flex-col gap-0.5 overflow-y-auto">
          {agents.map((a) => (
            <button
              key={a.name}
              className={cn('flex flex-col items-start rounded-md px-2 py-1.5 text-left hover:bg-accent', a.name === selected && 'bg-accent')}
              aria-current={a.name === selected ? 'page' : undefined}
              onClick={() => select(a.name)}
            >
              <span className="flex items-center gap-1.5 text-[13px] font-medium">
                {a.name}
                <Badge variant={a.source === 'built-in' ? 'default' : 'primary'}>{agentBadge(a)}</Badge>
                {a.name === defaultAgent ? <Badge variant="outline">default</Badge> : null}
              </span>
              <span className="line-clamp-2 text-[11px] text-muted-foreground">{a.description}</span>
            </button>
          ))}
          <div className="mt-1 border-t pt-1">
            <MemoryNavItem active={selected === MEMORY_VIEW} onClick={() => select(MEMORY_VIEW)} />
            <PlansNavItem control={control} active={selected === PLANS_VIEW} onClick={() => select(PLANS_VIEW)} />
          </div>
        </nav>
      </div>
      <div className="flex min-w-0 flex-1 flex-col">
        {selected === MEMORY_VIEW ? (
          <MemoryPanel />
        ) : selected === PLANS_VIEW ? (
          <PlansPanel control={control} />
        ) : agent ? (
          <AgentDetail key={agent.name + agent.path} agent={agent} onBuilder={(a) => void openBuilder(builderPrompt(a))} />
        ) : (
          <EmptyState icon={<Bot />} title="No agent selected">Choose an agent on the left, or create one with the builder.</EmptyState>
        )}
      </div>
      {drawer ? <BuilderDrawer sessionId={drawer} onClose={() => setDrawer(null)} /> : null}
    </div>
  );
}
