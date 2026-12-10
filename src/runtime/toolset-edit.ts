// Adding and removing toolsets of the app's own agent files (1.2 M2). The types come from the
// engine (`docker-agent toolsets --format json`); only types that work without settings are added
// with one click. Fact (probe 2026-12-10, v1.168.1): each of ONE_CLICK_TYPES passes as a bare
// `- type: X` and gives tools; a2a, lsp, mcp, model_picker, open_url, openapi and rag are refused
// without settings, and api, script and webhook give no tools without them.
import type { AgentFileConfig } from '../client/api.ts';
import { addToolset, removeToolset } from './mcp.ts';

export const ONE_CLICK_TYPES = ['filesystem', 'shell', 'todo', 'memory', 'think', 'fetch', 'git', 'datetime', 'calculator', 'plan', 'tasks', 'user_prompt', 'environment'] as const;

export interface ToolsetType { type: string; summary: string; docs: string }

/** Parses `toolsets --format json`; anything but a list of {type} is an error. */
export function parseToolsetTypes(json: string): ToolsetType[] {
  let v: unknown;
  try {
    v = JSON.parse(json);
  } catch {
    throw new Error('docker-agent listed the toolset types in a form Docker Agent cannot read.');
  }
  if (!Array.isArray(v)) throw new Error('docker-agent listed the toolset types in a form Docker Agent cannot read.');
  return v
    .filter((t): t is Record<string, unknown> => !!t && typeof t === 'object' && typeof (t as { type?: unknown }).type === 'string')
    .map((t) => ({ type: t.type as string, summary: typeof t.summary === 'string' ? t.summary : '', docs: typeof t.docs === 'string' && /^https:\/\//.test(t.docs) ? t.docs : '' }));
}

export const isOneClick = (type: string) => (ONE_CLICK_TYPES as readonly string[]).includes(type);

/** YAML anchors, aliases or merge keys: a line edit could change what they share. */
export function hasYamlReferences(text: string): boolean {
  // Lines of a block scalar (`instruction: |`) are text: Markdown such as *bold* is no alias
  // (1.2 review finding 3).
  let block = -1;
  return text.split(/\r?\n/).some((l) => {
    const indent = l.length - l.trimStart().length;
    if (block >= 0) {
      if (!l.trim() || indent > block) return false;
      block = -1;
    }
    const code = l.replace(/\s#.*$/, '').replace(/"(?:[^"\\]|\\.)*"|'[^']*'/g, '""');
    if (/(^|[\s:-])[|>][-+0-9]*\s*$/.test(code)) block = indent;
    return /(^|[\s[{,:])[&*][A-Za-z0-9_-]/.test(code) || /<<\s*:/.test(code);
  });
}

const typesOf = (config: AgentFileConfig | null, member: string) =>
  (config?.agents ?? []).find((a) => (a.Name ?? a.name) === member)?.toolsets?.map((t) => t.type ?? '') ?? [];

/** The agent file text with a bare `- type: <type>` added to `member`, or an error saying why not. */
export function planAdd(text: string, config: AgentFileConfig | null, member: string, type: string): string {
  if (!isOneClick(type)) throw new Error(`A ${type} toolset needs settings; add it in the YAML with Edit.`);
  if (typesOf(config, member).includes(type)) throw new Error(`${member} already has a ${type} toolset.`);
  if (hasYamlReferences(text)) throw new Error('This file uses YAML anchors or references; add the toolset in the YAML with Edit.');
  return addToolset(text, member, [`- type: ${type}`]);
}

/** The agent file text without the `index`-th toolset of `member`, or an error saying why not. */
export function planRemove(text: string, member: string, index: number, expect: { type: string; name?: string }): string {
  if (hasYamlReferences(text)) throw new Error('This file uses YAML anchors or references; remove the toolset in the YAML with Edit.');
  return removeToolset(text, member, index, expect);
}
