// The text projection of an OpenUI block (roadmap milestone 14, docs/GENERATIVE-UI.md section 11):
// the strings the block shows, in the order they are shown, one per line; a table as a header line
// and one line per row with cells joined by " | ". No component names, no syntax, no option values
// (enums), field names, ids or action messages. Used by search, export and the plain mode.
// Deterministic; plain Node (lang-core's parser and the registry, no React).
import { createParser, type ElementNode, type ParseResult } from '@openuidev/lang-core';
import { specLibrary } from '../openui/registry.ts';
import { splitResponse } from './openui-split.ts';

let parser: ReturnType<typeof createParser> | null = null;
/** One parser for the Docker Agent library (the JSON schema is built once). */
export function parseBlock(source: string): ParseResult {
  parser ??= createParser(specLibrary.toJSONSchema(), 'Stack');
  return parser.parse(source);
}

/** The `@Name(...)` calls the window evaluates (built-in functions and steps), found by asking the
 * parser about every capitalised word of the library's prompt: lang-core does not export its list.
 * check_canvas reports any other `@Name` (milestone 26 finding G2). */
export function builtinCalls(): string[] {
  const words = new Set([...specLibrary.prompt({ toolCalls: true }).matchAll(/\b([A-Z][A-Za-z]+)\b/g)].map((m) => m[1]!));
  return [...words]
    .filter((n) => n !== 'Query' && n !== 'Mutation')
    .filter((n) => !parseBlock(`root = Stack([TextContent(@${n}(1))])`).meta.errors.some((e) => e.code === 'unknown-function'))
    .sort();
}

const isElement = (v: unknown): v is ElementNode => !!v && typeof v === 'object' && (v as { type?: unknown }).type === 'element';

type ZodLike = { _zod?: { def?: { type?: string; innerType?: ZodLike } } };
function isEnum(schema: ZodLike | undefined): boolean {
  let s = schema;
  for (let i = 0; i < 4 && s?._zod?.def; i++) {
    const t = s._zod.def.type;
    if (t === 'enum' || t === 'literal' || t === 'boolean') return true;
    if (t !== 'optional' && t !== 'nullable' && t !== 'default') return false;
    s = s._zod.def.innerType;
  }
  return false;
}

/** Props that hold identifiers or wiring, not text the user reads. */
const SKIP: Record<string, readonly string[]> = {
  '*': ['name', 'action', 'rules', 'icon', 'image', 'visible'],
  SelectItem: ['value'], RadioItem: ['value'], TabItem: ['value'], AccordionItem: ['value'],
  CodeBlock: ['language'], RadioGroup: ['defaultValue'],
};

function cell(v: unknown): string {
  if (v === null || v === undefined) return '';
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  if (isElement(v)) return project(v).join(' ');
  return '';
}

function project(node: ElementNode, out: string[] = []): string[] {
  if (node.typeName === 'Table') {
    const cols = (Array.isArray(node.props.columns) ? node.props.columns : []).filter(isElement);
    const data = cols.map((c) => (Array.isArray(c.props.data) ? (c.props.data as unknown[]) : []));
    out.push(cols.map((c) => cell(c.props.label)).join(' | '));
    const rows = Math.max(0, ...data.map((d) => d.length));
    for (let r = 0; r < rows; r++) out.push(data.map((d) => cell(d[r])).join(' | '));
    return out;
  }
  if (node.typeName === 'Form') {
    // Shown as fields, then buttons.
    walk(node.props.fields, out);
    walk(node.props.buttons, out);
    return out;
  }
  const shape = (specLibrary.components[node.typeName]?.props as { _zod?: { def?: { shape?: Record<string, ZodLike> } } } | undefined)?._zod?.def?.shape ?? {};
  const skip = [...SKIP['*']!, ...(SKIP[node.typeName] ?? [])];
  for (const [key, value] of Object.entries(node.props)) {
    if (skip.includes(key) || isEnum(shape[key])) continue;
    walk(value, out);
  }
  return out;
}

function walk(v: unknown, out: string[]): void {
  if (typeof v === 'string') {
    if (v.trim()) out.push(v);
  } else if (Array.isArray(v)) for (const x of v) walk(x, out);
  else if (isElement(v)) project(v, out);
  else if (v && typeof v === 'object') {
    // KeyValue items and similar plain objects: "key: value".
    const o = v as Record<string, unknown>;
    if (typeof o.key === 'string' && typeof o.value === 'string') out.push(`${o.key}: ${o.value}`);
    else for (const x of Object.values(o)) walk(x, out);
  }
}

/** String literals of a source the parser could not turn into elements, in source order. */
function literals(source: string): string[] {
  const out: string[] = [];
  for (const m of source.matchAll(/"((?:[^"\\\n]|\\.)*)"/g)) {
    try {
      const s = JSON.parse(`"${m[1]}"`) as string;
      if (s.trim()) out.push(s);
    } catch {
      out.push(m[1]!);
    }
  }
  return out;
}

export function openuiText(source: string): string {
  let root: ElementNode | null = null;
  try {
    root = parseBlock(source).root;
  } catch {
    root = null;
  }
  const shown = root ? project(root) : [];
  return (shown.length ? shown : literals(source)).join('\n');
}

/**
 * A reply as chat search reads it (spec section 11): Markdown as it is, each block as its text
 * projection, so words shown in an interface are found and `Stack(` is not. A reply without a
 * block is returned unchanged.
 */
export function searchText(text: string): string {
  if (!text.includes('openui-lang')) return text;
  return splitResponse(text).map((s) => (s.kind === 'markdown' ? s.text : openuiText(s.source))).join('\n');
}

/**
 * A reply in the Markdown export: Markdown verbatim; each block as its projection, then the
 * original fence inside <details>, so the export reads without OpenUI and keeps the source.
 * A reply without a block is returned unchanged.
 */
export function exportText(text: string): string {
  if (!text.includes('openui-lang')) return text;
  return splitResponse(text)
    .map((s) => {
      if (s.kind === 'markdown') return s.text.replace(/^\n+|\n+$/g, '');
      const shown = openuiText(s.source);
      return [shown, '', '<details>', '<summary>Interface (OpenUI source)</summary>', '', '```openui-lang', s.source.replace(/\n+$/, ''), '```', '', '</details>'].join('\n');
    })
    .join('\n\n');
}
