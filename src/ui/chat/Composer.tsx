// Message box. Idle: Send (Enter), new line (Shift+Enter). While a turn runs the box stays usable:
// Queue (Enter) runs the message after the turn (POST /followup), Steer hands it to the agent at its
// next step (POST /steer), Stop (Esc) ends the turn. Files are attached through the native dialog or
// by pasting an image (roadmap 0.3 milestone 2); the composer of the old project was the model.
// Typing `/` lists the current agent's commands (roadmap 0.5 milestone 6).
import { ArrowUp, ListPlus, MessageSquarePlus, Navigation, Plus, Square } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { agentCommands, commandDisplayText, matchCommands, resolveSlashCommand, type AgentCommand } from '../../client/commands.ts';
import { openLink } from '../links.tsx';
import { useRuntime } from '../../stores/runtime.ts';
import { attachmentName, checkRequestBudget, MAX_FILE_BYTES, prepareAttachment, type PreparedAttachment } from '../../client/attachments.ts';
import { log } from '../../log.ts';
import { pickFiles } from '../../platform/dialogs.ts';
import { readBytes } from '../../platform/fs.ts';
import { chatAgent, useConversations, type ComposeMode, type ConversationEntry } from '../../stores/conversations.ts';
import { Button } from '../kit/button.tsx';
import { Textarea } from '../kit/input.tsx';
import { AttachmentChips } from './AttachmentChips.tsx';

/**
 * Agent-switch commands sent per chat, with the runtime they were sent to. docker-agent keeps the
 * switched agent in memory only: after a restart of the folder's runtime (a new api object) the
 * chat runs on the root agent again (DOCKER-AGENT-FACTS "Slash commands").
 */
const switched = new Map<string, { api: object; agent: string }>();

/** The commands of the chat's current agent, from GET /api/agents/:id of the chat's agent file. */
function useCommands(entry: ConversationEntry): { commands: AgentCommand[]; noteSwitch(agent: string): void } {
  const api = useRuntime((s) => s.projects[entry.folder]?.api ?? null);
  const file = chatAgent(entry.sessionId);
  const [config, setConfig] = useState<unknown>(null);
  const [, setTick] = useState(0);
  useEffect(() => {
    setConfig(null);
    if (!api || !file) return;
    let live = true;
    api.getAgentConfig(file).then((c) => live && setConfig(c), () => live && setConfig(null));
    return () => {
      live = false;
    };
  }, [api, file]);
  const sw = switched.get(entry.sessionId);
  const current = sw && sw.api === api ? sw.agent : null;
  // An agent name the config does not know falls back to the root agent.
  const commands = useMemo(() => agentCommands(config, current && hasAgent(config, current) ? current : null), [config, current]);
  return {
    commands,
    noteSwitch(agent) {
      if (api) switched.set(entry.sessionId, { api, agent });
      setTick((n) => n + 1);
    },
  };
}

function hasAgent(config: unknown, name: string): boolean {
  const list = (config as { agents?: { Name?: string; name?: string }[] } | null)?.agents;
  return Array.isArray(list) && list.some((a) => (a.Name ?? a.name) === name);
}

function Palette({ items, selected, onPick }: { items: AgentCommand[]; selected: number; onPick(c: AgentCommand): void }) {
  return (
    <div className="rounded-md border bg-popover p-1 text-[12px] shadow-md">
      <div role="listbox" aria-label="Commands" className="max-h-52 overflow-auto">
      {items.map((c, i) => (
        <div
          key={c.name}
          role="option"
          aria-selected={i === selected}
          aria-label={`/${c.name}`}
          className={`flex cursor-pointer gap-2 rounded px-2 py-1 ${i === selected ? 'bg-accent' : ''}`}
          onMouseDown={(e) => {
            e.preventDefault();
            onPick(c);
          }}
        >
          <span className="font-mono">/{c.name}</span>
          <span className="min-w-0 flex-1 truncate text-muted-foreground">{commandDisplayText(c)}</span>
        </div>
      ))}
      </div>
      <div className="px-2 pt-1 text-[11px] text-muted-foreground">Enter runs · Tab adds arguments · Esc closes</div>
    </div>
  );
}

export function Composer({ entry }: { entry: ConversationEntry }) {
  // Unsent text and attachments are kept per chat across chat switches (review U7); a branched
  // chat starts with the message it was branched at.
  const [text, setText] = useState(() => useConversations.getState().drafts[entry.sessionId]?.text ?? '');
  const [files, setFiles] = useState<PreparedAttachment[]>(() => useConversations.getState().drafts[entry.sessionId]?.files ?? []);
  useEffect(() => {
    useConversations.getState().setDraft(entry.sessionId, { text, files });
  }, [entry.sessionId, text, files]);
  const [problem, setProblem] = useState<string | null>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  const send = useConversations((s) => s.send);
  const appendMessage = useConversations((s) => s.appendMessage);
  const cancel = useConversations((s) => s.cancel);
  const active = !!entry.turn?.active;
  const status = entry.turn?.state.status;
  const { commands, noteSwitch } = useCommands(entry);
  const [paletteClosed, setPaletteClosed] = useState(false);
  const [sel, setSel] = useState(0);
  const matches = paletteClosed ? [] : matchCommands(text, commands);
  useEffect(() => setSel(0), [text]);

  const add = (name: string, bytes: Uint8Array) => {
    const r = prepareAttachment(name, bytes);
    if (!r.ok) return setProblem(`${r.name}: ${r.reason}`);
    setFiles((f) => [...f, r.attachment]);
  };
  const attach = async () => {
    setProblem(null);
    try {
      for (const path of await pickFiles()) {
        const name = attachmentName(path);
        try {
          add(name, await readBytes(path, MAX_FILE_BYTES));
        } catch (e) {
          setProblem(`${name}: ${e instanceof Error ? e.message : String(e)}`);
        }
      }
    } catch (e) {
      setProblem(`Could not open the file dialog: ${e instanceof Error ? e.message : String(e)}`);
      await log(`composer: file dialog failed: ${String(e)}`);
    }
  };
  const onPaste = (e: React.ClipboardEvent) => {
    const images = [...e.clipboardData.items].filter((i) => i.kind === 'file' && i.type.startsWith('image/'));
    if (!images.length) return;
    e.preventDefault();
    setProblem(null);
    for (const item of images) {
      const f = item.getAsFile();
      if (f) void f.arrayBuffer().then((b) => add(f.name && f.name !== 'image.png' ? f.name : `pasted-image.${item.type.split('/')[1] ?? 'png'}`, new Uint8Array(b)));
    }
  };
  const submit = (mode: ComposeMode, typed = text) => {
    let t = typed.trim();
    if (!t && !files.length) return;
    if (mode === 'run' && active) return;
    const cmd = resolveSlashCommand(t, commands, entry.sessionId);
    if (cmd.kind === 'unsupported') return setProblem(`/${cmd.command.name}: ${cmd.reason}`);
    if (cmd.kind === 'url') {
      setText('');
      setProblem(null);
      void log(`composer: command /${cmd.command.name} opens a link`);
      void openLink(cmd.url);
      return;
    }
    if (cmd.kind === 'server' && active) return setProblem(`/${cmd.command.name} switches to ${cmd.targetAgent}; send it when no turn is running.`);
    if (cmd.kind === 'prompt') t = cmd.text;
    if (cmd.kind === 'server') noteSwitch(cmd.targetAgent);
    if (cmd.kind !== 'none') void log(`composer: command /${cmd.command.name} (${cmd.kind === 'server' ? `agent ${cmd.targetAgent}` : 'resolved by Docker Agent'})`);
    const over = checkRequestBudget(files, new TextEncoder().encode(t).length);
    if (over) return setProblem(over);
    setText('');
    setFiles([]);
    setProblem(null);
    setPaletteClosed(false);
    box.current?.focus(); // after a click on Steer or Queue, typing continues in the box
    void send(entry.sessionId, t, { mode, parts: files.map((f) => f.part) });
  };
  const empty = !text.trim() && !files.length;
  // The box grows with its text up to max-h-48 (WebKitGTK has no field-sizing).
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight}px`;
  }, [text]);
  const hasImage = files.some((f) => f.kind === 'image');
  return (
    <div className="px-3 pb-3 pt-2">
      <div className="mx-auto flex max-w-4xl flex-col gap-1.5">
        <AttachmentChips items={files.map((f) => ({ name: f.name, kind: f.kind, size: f.size, ...(f.kind === 'image' ? { url: (f.part.image_url?.url ?? '') } : {}) }))} onRemove={(i) => setFiles((f) => f.filter((_, j) => j !== i))} />
        {problem ? <div className="text-[11px] text-destructive" role="alert">{problem}</div> : null}
        {matches.length ? <Palette items={matches} selected={Math.min(sel, matches.length - 1)} onPick={(c) => submit(active ? 'queue' : 'run', `/${c.name}`)} /> : null}
        {hasImage ? <div className="text-[11px] text-muted-foreground">Images reach the model only when docker-agent knows the model accepts images; otherwise it leaves them out.</div> : null}
        <div className="flex items-end gap-1 rounded-2xl border border-input bg-muted/40 p-1.5 focus-within:border-ring">
          <Button variant="ghost" size="icon" className="shrink-0 rounded-full" aria-label="Attach files" title="Attach files (or paste an image)" onClick={() => void attach()}>
            <Plus />
          </Button>
          <Textarea
            ref={box}
            aria-label="Message"
            placeholder={active ? 'Enter to queue · Esc to stop' : 'Message the agent'}
            title={active ? 'Enter queues the message for after this turn; Steer hands it to the agent at its next step' : 'Enter sends · Shift+Enter new line'}
            rows={1}
            className="max-h-48 overflow-y-auto min-h-8 flex-1 border-0 bg-transparent px-1.5 py-1.5 text-[14px] focus-visible:outline-none"
            value={text}
            autoFocus
            onChange={(e) => {
              setText(e.target.value);
              if (!e.target.value.startsWith('/')) setPaletteClosed(false);
            }}
            onPaste={onPaste}
            aria-autocomplete="list"
            aria-expanded={matches.length > 0}
            onKeyDown={(e) => {
              if (matches.length && !e.nativeEvent.isComposing) {
                const pick = matches[Math.min(sel, matches.length - 1)]!;
                if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                  e.preventDefault();
                  setSel((i) => (Math.min(i, matches.length - 1) + (e.key === 'ArrowDown' ? 1 : matches.length - 1)) % matches.length);
                  return;
                }
                if (e.key === 'Tab') {
                  e.preventDefault();
                  setText(`/${pick.name} `);
                  return;
                }
                if (e.key === 'Escape') {
                  e.preventDefault();
                  setPaletteClosed(true);
                  return;
                }
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  submit(active ? 'queue' : 'run', `/${pick.name}`);
                  return;
                }
              }
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                submit(active ? 'queue' : 'run');
              } else if (e.key === 'Escape' && active) {
                e.preventDefault();
                void cancel(entry.sessionId);
              }
            }}
          />
          {active ? (
            <>
              {!empty ? (
                <>
                  <Button variant="ghost" size="icon" className="shrink-0 rounded-full" onClick={() => submit('steer')} aria-label="Steer" title="Steer: the agent reads this at its next step">
                    <Navigation />
                  </Button>
                  <Button variant="ghost" size="icon" className="shrink-0 rounded-full" onClick={() => submit('queue')} aria-label="Queue" title="Queue: runs after the current turn (Enter)">
                    <ListPlus />
                  </Button>
                </>
              ) : null}
              <Button variant="ghost" size="icon" className="shrink-0 rounded-full" onClick={() => void cancel(entry.sessionId)} disabled={status === 'cancelling'} aria-label="Stop" title="Stop (Esc)">
                <Square className="fill-current" />
              </Button>
            </>
          ) : (
            <>
              {text.trim() && !files.length && !text.startsWith('/') ? (
                <Button
                  variant="ghost"
                  size="icon"
                  className="shrink-0 rounded-full"
                  aria-label="Add without running"
                  title="Add to the chat without running: the agent reads it with your next message"
                  onClick={() => {
                    const t = text;
                    setText('');
                    setProblem(null);
                    void appendMessage(entry.sessionId, t).then((ok) => {
                      if (!ok) setText((cur) => cur || t);
                    });
                    box.current?.focus();
                  }}
                >
                  <MessageSquarePlus />
                </Button>
              ) : null}
              <Button size="icon" className="shrink-0 rounded-full" onClick={() => submit('run')} disabled={empty} aria-label="Send" title="Send (Enter)">
                <ArrowUp />
              </Button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
