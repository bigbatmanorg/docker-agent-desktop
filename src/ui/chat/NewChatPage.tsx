// The New chat page (1.1 M2): folder, agent and model of the new chat, and its first message. The
// chat is created when the message is sent, so no empty chats are left behind. Picking a recent
// folder or choosing one adds it to the window (the sidebar has no "Add folder" any more).
import { AlertTriangle, ArrowUp, ChevronDown, Cpu, FolderOpen, Loader2, Plus } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { attachmentName, checkRequestBudget, MAX_FILE_BYTES, prepareAttachment, type PreparedAttachment } from '../../client/attachments.ts';
import { log } from '../../log.ts';
import { pickFiles } from '../../platform/dialogs.ts';
import { readBytes } from '../../platform/fs.ts';
import { basename } from '../../platform/paths.ts';
import { newChatModel } from '../../runtime/models.ts';
import { preselectAgent, preselectFolder } from '../../runtime/new-chat.ts';
import { useAgents, useFolderDefault } from '../../stores/agents.ts';
import { useConversations } from '../../stores/conversations.ts';
import { useFolderAgents, useProject, useRuntime } from '../../stores/runtime.ts';
import { useSettings } from '../../stores/settings.ts';
import { useCliInfo } from '../../stores/cli-config.ts';
import { workspaceActions } from '../../stores/workspace.ts';
import { Button } from '../kit/button.tsx';
import { Textarea } from '../kit/input.tsx';
import { cn } from '../utils.ts';
import { AgentRow, orderedAgents } from './AgentPicker.tsx';
import { AttachmentChips } from './AttachmentChips.tsx';
import { ModelList, modelTriggerText } from './ChatMenus.tsx';

const folderName = (f: string) => basename(f) || f;

const STATE_TEXT = { stopped: 'Starting the runtime of this folder…', starting: 'Starting the runtime of this folder…', stopping: 'The runtime of this folder is stopping…', failed: 'The runtime of this folder did not start.', running: '' } as const;

function Heading({ children }: { children: React.ReactNode }) {
  return <h2 className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">{children}</h2>;
}

export function NewChatPage() {
  const folders = useSettings((s) => s.settings.workspace.folders);
  const recent = useSettings((s) => s.settings.recentFolders);
  const last = useSettings((s) => s.settings.newChat);
  const globalDefault = useSettings((s) => s.settings.defaultAgent);
  const settings = useSettings((s) => s.settings);
  const cliDefault = useCliInfo()?.defaultModel ?? null;
  const requested = useAgents((s) => s.newChatFolder);
  const focused = useRuntime((s) => s.folder);
  const [folder, setFolder] = useState<string | null>(() => preselectFolder(folders, requested, last, focused));
  // "New chat here" chooses that folder once: the request is cleared when applied, so the same
  // folder can be asked for again and a later visit to the page starts from the last choice.
  useEffect(() => {
    if (requested && folders.includes(requested)) {
      setFolder(requested);
      useAgents.setState({ newChatFolder: null });
    }
  }, [requested, folders]);
  // A removed folder (or the first folder of a window) is replaced by the preselection.
  useEffect(() => {
    if (!folder || !folders.includes(folder)) setFolder(preselectFolder(folders, requested, last, focused));
  }, [folders]);
  useEffect(() => {
    if (folder) void workspaceActions().ensureStarted(folder);
  }, [folder]);

  const project = useProject(folder);
  const state = project?.state ?? 'stopped';
  const agents = useFolderAgents(folder);
  const folderDefault = useFolderDefault(folder);
  const names = agents.map((a) => a.name);
  const [picked, setPicked] = useState<string | null>(null);
  useEffect(() => setPicked(null), [folder]);
  const agent = picked && names.includes(picked) ? picked : preselectAgent(names, last, folderDefault, globalDefault);
  const defaultAgent = preselectAgent(names, { folder: null, agent: null }, folderDefault, globalDefault) ?? '';
  // undefined: each agent's own model (else the default); null: the default model.
  const [model, setModel] = useState<string | null | undefined>(undefined);
  const [choosingModel, setChoosingModel] = useState(false);

  const [text, setText] = useState('');
  const [files, setFiles] = useState<PreparedAttachment[]>([]);
  const [problem, setProblem] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const box = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight}px`;
  }, [text]);

  const addFolder = async (path: string | null) => {
    setProblem(null);
    const added = await workspaceActions().addFolder(path);
    if (added) setFolder(added);
  };
  const attach = async () => {
    setProblem(null);
    try {
      for (const path of await pickFiles()) {
        const name = attachmentName(path);
        try {
          const r = prepareAttachment(name, await readBytes(path, MAX_FILE_BYTES));
          if (!r.ok) setProblem(`${r.name}: ${r.reason}`);
          else setFiles((f) => [...f, r.attachment]);
        } catch (e) {
          setProblem(`${name}: ${e instanceof Error ? e.message : String(e)}`);
        }
      }
    } catch (e) {
      setProblem(`Could not open the file dialog: ${e instanceof Error ? e.message : String(e)}`);
      await log(`new chat: file dialog failed: ${String(e)}`);
    }
  };
  const ready = !!folder && !!agent && state === 'running' && !sending;
  const empty = !text.trim() && !files.length;
  const send = async () => {
    if (!ready || empty) return;
    const t = text.trim();
    const over = checkRequestBudget(files, new TextEncoder().encode(t).length);
    if (over) return setProblem(over);
    setSending(true);
    setProblem(null);
    const r = await useConversations.getState().startChat(folder!, agent!, model, t, files.map((f) => f.part));
    setSending(false);
    if ('error' in r) {
      // The typed text and the attachments stay; nothing was created.
      setProblem(`The chat could not be created: ${r.error}`);
      return;
    }
    setText('');
    setFiles([]);
    useRuntime.getState().setFolder(folder);
    useAgents.getState().setView('chat');
  };

  const others = recent.filter((f) => !folders.includes(f));
  return (
    <div className="flex h-full flex-col overflow-y-auto" aria-label="New chat">
      <div className="mx-auto flex w-full max-w-3xl flex-1 flex-col gap-5 p-6">
        <h1 className="text-lg font-semibold">New chat</h1>

        <section className="flex flex-col gap-1.5" aria-label="Folder">
          <Heading>Folder</Heading>
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="Folders of this window">
            {folders.map((f) => (
              <Button key={f} size="sm" variant={f === folder ? 'secondary' : 'outline'} aria-pressed={f === folder} title={f} onClick={() => { setProblem(null); setFolder(f); }}>
                {folderName(f)}
              </Button>
            ))}
            <Button size="sm" variant="ghost" onClick={() => void addFolder(null)}>
              <FolderOpen /> Choose a folder…
            </Button>
          </div>
          {others.length ? (
            <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Recent folders">
              <span className="text-[11px] text-muted-foreground">Recent:</span>
              {others.map((f) => (
                <Button key={f} size="sm" variant="ghost" className="h-7 text-[12px]" title={f} aria-label={`Add recent folder ${folderName(f)}`} onClick={() => void addFolder(f)}>
                  {folderName(f)}
                </Button>
              ))}
            </div>
          ) : null}
          {folder ? <div className="truncate font-mono text-[11px] text-muted-foreground" title={folder}>{folder}</div> : <div className="text-[12px] text-muted-foreground">Choose the folder to work in.</div>}
          {folder && state !== 'running' ? (
            <div className={cn('flex items-center gap-1.5 text-[12px]', state === 'failed' ? 'text-destructive' : 'text-muted-foreground')} role="status">
              {state === 'failed' ? <AlertTriangle className="size-3.5" /> : <Loader2 className="size-3.5 animate-spin" />}
              {STATE_TEXT[state]}
              {state === 'failed' && project?.stopped ? <span className="line-clamp-2 min-w-0" title={project.stopped}>{project.stopped}</span> : null}
              {state === 'failed' ? (
                <Button size="sm" variant="outline" className="h-6 px-1.5 text-[11px]" onClick={() => void workspaceActions().reloadAgents(folder)}>
                  Restart
                </Button>
              ) : null}
            </div>
          ) : null}
        </section>

        {folder ? (
          <section className="flex flex-col gap-1.5" aria-label="Agent">
            <Heading>Agent</Heading>
            <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2" role="group" aria-label="Agents of this folder">
              {orderedAgents(agents, defaultAgent).map((a) => (
                <button
                  key={a.name}
                  aria-pressed={a.name === agent}
                  className={cn('rounded-md border px-3 py-2 text-left hover:bg-accent', a.name === agent && 'border-primary bg-accent')}
                  onClick={() => setPicked(a.name)}
                >
                  <AgentRow a={a} isDefault={a.name === defaultAgent} />
                  <div className="mt-0.5 flex items-center gap-1 text-[11px] text-muted-foreground" aria-label={`Model of ${a.name}`}>
                    <Cpu className="size-3" />
                    <span className="truncate">{modelTriggerText(newChatModel(model, a.name, settings), settings, cliDefault)}</span>
                  </div>
                </button>
              ))}
            </div>
          </section>
        ) : null}

        {folder ? (
          <section className="flex flex-col gap-1.5" aria-label="Model">
            <Heading>Model</Heading>
            <div>
              <Button size="sm" variant="outline" aria-label="Model for the new chat" aria-expanded={choosingModel} onClick={() => setChoosingModel(!choosingModel)}>
                <Cpu /> {model === undefined ? "Each agent's own" : modelTriggerText(model, settings, cliDefault)} <ChevronDown />
              </Button>
            </div>
            {choosingModel ? (
              <div role="group" aria-label="Choose the model" className="flex max-h-72 flex-col gap-0.5 overflow-y-auto rounded-md border p-1">
                <button className="rounded-sm px-2 py-1 text-left text-[12px] hover:bg-accent" onClick={() => { setModel(undefined); setChoosingModel(false); }}>
                  Each agent's own
                </button>
                <ModelList chosen={model ?? null} onPick={(m) => { setModel(m); setChoosingModel(false); }} />
              </div>
            ) : null}
          </section>
        ) : null}

        <div className="flex-1" />
        <div className="flex flex-col gap-1.5">
          <AttachmentChips items={files.map((f) => ({ name: f.name, kind: f.kind, size: f.size, ...(f.kind === 'image' ? { url: f.part.image_url?.url ?? '' } : {}) }))} onRemove={(i) => setFiles((f) => f.filter((_, j) => j !== i))} />
          {problem ? <div className="text-[12px] text-destructive" role="alert">{problem}</div> : null}
          <div className="flex items-end gap-1 rounded-2xl border border-input bg-muted/40 p-1.5 focus-within:border-ring">
            <Button variant="ghost" size="icon" className="shrink-0 rounded-full" aria-label="Attach files" title="Attach files" onClick={() => void attach()}>
              <Plus />
            </Button>
            <Textarea
              ref={box}
              aria-label="First message"
              placeholder={folder ? 'Message the agent' : 'Choose a folder first'}
              title="Enter sends · Shift+Enter new line"
              rows={1}
              className="max-h-48 min-h-8 flex-1 overflow-y-auto border-0 bg-transparent px-1.5 py-1.5 text-[14px] focus-visible:outline-none"
              value={text}
              autoFocus
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  void send();
                }
              }}
            />
            <Button size="icon" className="shrink-0 rounded-full" onClick={() => void send()} disabled={!ready || empty} aria-label="Send" title={ready ? 'Send (Enter)' : 'Waiting for the folder’s runtime'}>
              {sending ? <Loader2 className="animate-spin" /> : <ArrowUp />}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
