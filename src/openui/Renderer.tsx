// One OpenUI block in a reply (roadmap milestone 14, docs/GENERATIVE-UI.md sections 7 and 10):
// Docker Agent's wrapper around react-lang's <Renderer> with limits, errors shown on the block, a Source
// toggle, the plain mode, kept form values, and the action rules (send to the chat the block
// belongs to, only from its latest reply that streamed in this app run, once; otherwise put the
// text into the composer).
import type { ElementNode, OpenUIError, ParseResult } from '@openuidev/lang-core';
import { Renderer } from '@openuidev/react-lang';
import { ChevronDown, ChevronRight, CircleAlert, Code, Copy } from 'lucide-react';
import { Component, createContext, memo, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { parseBlock, openuiText } from '../client/openui-text.ts';
import { copyText } from '../platform/clipboard.ts';
import { useConversations } from '../stores/conversations.ts';
import { useOpenUIState } from '../stores/openui-state.ts';
import { useToasts } from '../stores/toasts.ts';
import { Button } from '../ui/kit/button.tsx';
import { openLink } from '../ui/links.tsx';
import { CodeBlock } from '../ui/Markdown.tsx';
import { BlockActionsContext, appLibrary } from './components.tsx';
import { ACTIONS } from './registry.ts';

export const LIMITS = { sourceChars: 100_000, blocksPerMessage: 20, elements: 2_000, depth: 24 } as const;

/** What the conversation tells its replies: the chat, its latest reply and whether a turn runs. */
export interface ReplyInfo {
  chatId: string;
  latestReply: string | null;
  turnActive: boolean;
  /** Blocks outside a chat (canvas documents, milestone 20) send nothing: why, shown on their buttons. */
  actionsOff?: string;
}
export const ReplyContext = createContext<ReplyInfo>({ chatId: '', latestReply: null, turnActive: false });

const isElement = (v: unknown): v is ElementNode => !!v && typeof v === 'object' && (v as { type?: unknown }).type === 'element';

/** Elements and nesting depth of a parse result (limits of section 7). */
export function measure(root: ElementNode | null): { elements: number; depth: number } {
  let elements = 0;
  let depth = 0;
  const seen = new Set<unknown>();
  const visit = (v: unknown, d: number) => {
    if (elements > LIMITS.elements || d > LIMITS.depth + 1) return;
    if (Array.isArray(v)) {
      for (const x of v) visit(x, d);
      return;
    }
    if (!v || typeof v !== 'object' || seen.has(v)) return;
    seen.add(v);
    if (isElement(v)) {
      elements++;
      depth = Math.max(depth, d);
      for (const p of Object.values(v.props)) visit(p, d + 1);
    } else for (const p of Object.values(v)) visit(p, d);
  };
  visit(root, 1);
  return { elements, depth };
}

/** Labels shown for form fields and options, from the parse result (formState has only names). */
export function formLabels(root: ElementNode | null): { fields: Map<string, string>; options: Map<string, string> } {
  const fields = new Map<string, string>();
  const options = new Map<string, string>();
  const visit = (v: unknown, depth: number) => {
    if (depth > LIMITS.depth + 2) return;
    if (Array.isArray(v)) return v.forEach((x) => visit(x, depth));
    if (!isElement(v)) return;
    const p = v.props;
    if (v.typeName === 'FormControl' && isElement(p.input) && typeof p.input.props.name === 'string' && typeof p.label === 'string') fields.set(p.input.props.name, p.label);
    if ((v.typeName === 'SelectItem' || v.typeName === 'RadioItem') && typeof p.value === 'string') options.set(`v:${p.value}`, String(p.label ?? p.value));
    if ((v.typeName === 'CheckBoxItem' || v.typeName === 'SwitchItem') && typeof p.name === 'string') options.set(`n:${p.name}`, String(p.label ?? p.name));
    for (const x of Object.values(p)) visit(x, depth + 1);
  };
  visit(root, 0);
  return { fields, options };
}

/** The user message of a `continue_conversation` action: its text, then one line per form field. */
export function actionMessage(message: string, formState: Record<string, unknown> | undefined, formName: string | undefined, root: ElementNode | null): string {
  const lines = [message.trim()];
  const form = formName ? formState?.[formName] : undefined;
  if (form && typeof form === 'object') {
    const { fields, options } = formLabels(root);
    for (const [name, raw] of Object.entries(form as Record<string, unknown>)) {
      const value = raw && typeof raw === 'object' && 'value' in raw ? (raw as { value: unknown }).value : raw;
      const shown = showValue(value, options);
      if (shown !== '') lines.push(`- ${fields.get(name) ?? name}: ${shown}`);
    }
  }
  return lines.filter(Boolean).join('\n');
}

function showValue(v: unknown, options: Map<string, string>): string {
  if (v === null || v === undefined) return '';
  if (typeof v === 'string') return options.get(`v:${v}`) ?? v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  if (Array.isArray(v)) return v.map((x) => showValue(x, options)).filter(Boolean).join(', ');
  if (typeof v === 'object') {
    const o = v as Record<string, unknown>;
    if ('from' in o || 'to' in o) return `${showValue(o.from, options)} – ${showValue(o.to, options)}`;
    const on = Object.entries(o).filter(([, b]) => b === true).map(([k]) => options.get(`n:${k}`) ?? k);
    return on.length ? on.join(', ') : 'none';
  }
  return '';
}

class BlockBoundary extends Component<{ children: ReactNode; fallback: (e: Error) => ReactNode }, { error: Error | null }> {
  override state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  override render() {
    return this.state.error ? this.props.fallback(this.state.error) : this.props.children;
  }
}

function ErrorList({ errors }: { errors: string[] }) {
  return (
    <ul className="mt-1 list-disc pl-5 font-mono text-[11px]">
      {errors.map((e, i) => (
        <li key={i}>{e}</li>
      ))}
    </ul>
  );
}

function Notice({ title, errors }: { title: string; errors: string[] }) {
  return (
    <div role="note" className="rounded-md border border-warning/50 bg-warning/10 px-2.5 py-1.5 text-xs">
      <div className="flex items-center gap-1.5 font-medium"><CircleAlert aria-hidden className="size-3.5" />{title}</div>
      {errors.length ? <ErrorList errors={errors} /> : null}
    </div>
  );
}

const errorText = (e: OpenUIError) => `${e.code}${e.component ? ` (${e.component})` : ''}: ${e.message}`;

export interface OpenUIBlockProps {
  source: string;
  /** The fence was closed. */
  closed: boolean;
  /** The reply is complete (done, from history, or the turn stopped). */
  done: boolean;
  /** Response key (m:<messageId> or item id) + "#" + block index. */
  blockKey: string;
  responseKey: string;
  plain?: boolean;
  /** More blocks than allowed in this message: shown as source only. */
  overLimit?: boolean;
}

export const OpenUIBlock = memo(function OpenUIBlock({ source, closed, done, blockKey, responseKey, plain = false, overLimit = false }: OpenUIBlockProps) {
  const reply = useContext(ReplyContext);
  const chatId = reply.chatId;
  const [showSource, setShowSource] = useState(false);
  const [problems, setProblems] = useState<string[]>([]);
  const [listOpen, setListOpen] = useState(false);
  const streaming = !closed && !done;
  const markLive = useOpenUIState((s) => s.markLive);
  useEffect(() => {
    if (!done) markLive(responseKey);
  }, [done, responseKey, markLive]);
  const sent = useOpenUIState((s) => !!s.sent[chatId]?.[blockKey]);
  // Read again each time the renderer is created: after Plain and back, the stored values are newer
  // than the ones of the first mount.
  const initialState = useMemo(() => (plain ? undefined : useOpenUIState.getState().forms[chatId]?.[blockKey]), [chatId, blockKey, plain]);

  const tooLong = source.length > LIMITS.sourceChars;
  const parsed: ParseResult | null = useMemo(() => {
    if (tooLong || overLimit || plain) return null;
    try {
      return parseBlock(source);
    } catch {
      return null;
    }
  }, [source, tooLong, overLimit, plain]);
  const size = useMemo(() => measure(parsed?.root ?? null), [parsed]);
  const tooLarge = tooLong || overLimit || size.elements > LIMITS.elements || size.depth > LIMITS.depth;

  const onError = useCallback((errors: OpenUIError[]) => {
    const next = errors.filter((e) => e.severity !== 'warning').map(errorText);
    setProblems((cur) => (cur.length === next.length && cur.every((x, i) => x === next[i]) ? cur : next));
  }, []);
  const onStateUpdate = useCallback((state: Record<string, unknown>) => useOpenUIState.getState().setForm(chatId, blockKey, state), [chatId, blockKey]);

  const onAction = useCallback(
    (event: { type: string; params?: Record<string, unknown>; humanFriendlyMessage?: string; formState?: Record<string, unknown>; formName?: string }) => {
      if (!(ACTIONS as readonly string[]).includes(event.type)) {
        setProblems((p) => [...p, `unsupported action: ${event.type}`]);
        return;
      }
      if (event.type === 'open_url') {
        const url = event.params?.url;
        if (typeof url === 'string') void openLink(url);
        return;
      }
      if (reply.actionsOff) return;
      const text = actionMessage(event.humanFriendlyMessage ?? '', event.formState, event.formName, parsed?.root ?? null);
      if (!text) return;
      const conv = useConversations.getState();
      const entry = conv.open[chatId];
      if (!entry) {
        useToasts.getState().push({ level: 'error', title: 'Not sent', body: 'The chat of this reply is no longer open.' });
        return;
      }
      if (entry.turn?.active) return;
      const latest = reply.latestReply === responseKey && !!useOpenUIState.getState().live[responseKey];
      if (!latest) {
        conv.setDraft(chatId, { text, files: [] });
        useToasts.getState().push({ level: 'info', title: 'Put in the message box', body: 'This reply is not the latest one, so its answer was not sent. Check it and press Enter.' });
        return;
      }
      if (!useOpenUIState.getState().markSent(chatId, blockKey)) return;
      void conv.send(chatId, text);
    },
    [chatId, blockKey, responseKey, reply.latestReply, reply.actionsOff, parsed],
  );

  const actions = useMemo(() => ({ disabledReason: reply.actionsOff ?? (reply.turnActive ? 'The agent is working' : null), sent }), [reply.actionsOff, reply.turnActive, sent]);
  const failed = !streaming && !tooLarge && !plain && (!parsed?.root || problems.some((p) => p.startsWith('parse-exception')));

  let body: ReactNode;
  if (plain) body = <div className="whitespace-pre-wrap text-[13px]">{openuiText(source)}</div>;
  else if (tooLarge) body = <Notice title="This interface is too large to show" errors={[]} />;
  else if (failed) body = <Notice title="This interface could not be shown" errors={problems} />;
  else
    body = (
      <BlockBoundary fallback={(e) => <Notice title="This interface could not be shown" errors={[e.message]} />}>
        <BlockActionsContext.Provider value={actions}>
          <Renderer response={source} library={appLibrary} isStreaming={streaming} onAction={onAction as never} onError={onError} onStateUpdate={onStateUpdate} {...(initialState ? { initialState } : {})} />
        </BlockActionsContext.Provider>
      </BlockBoundary>
    );

  return (
    <div className="my-2 flex flex-col gap-1" data-openui-block={blockKey}>
      {body}
      <div className="flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
        {!closed && done ? <span className="text-warning">Incomplete interface</span> : null}
        {!failed && !tooLarge && !plain && problems.length ? (
          <button type="button" className="flex items-center gap-1 hover:text-foreground" aria-expanded={listOpen} onClick={() => setListOpen(!listOpen)}>
            <CircleAlert aria-hidden className="size-3" />
            {problems.length === 1 ? '1 part could not be shown' : `${problems.length} parts could not be shown`}
          </button>
        ) : null}
        {sent ? <span>Sent</span> : null}
        <span className="ml-auto flex items-center gap-1">
          <Button variant="ghost" size="sm" className="h-6 px-1.5 text-[11px]" aria-expanded={showSource} onClick={() => setShowSource(!showSource)}>
            {showSource ? <ChevronDown aria-hidden /> : <ChevronRight aria-hidden />}
            <Code aria-hidden /> Source
          </Button>
          <Button variant="ghost" size="sm" className="h-6 px-1.5 text-[11px]" aria-label="Copy source" title="Copy source" onClick={() => void copyText(source)}>
            <Copy aria-hidden />
          </Button>
        </span>
      </div>
      {listOpen && problems.length ? <ErrorList errors={problems} /> : null}
      {showSource ? <CodeBlock code={source} /> : null}
    </div>
  );
});
