// The file browser and diff viewer (roadmap 0.5 milestone 10): pure helpers for paths inside a
// workspace folder on both systems, what is hidden or ignored, what a file is previewed as, and a
// unified diff as lines. Read-only: nothing here writes a file.
import { isWindows } from '../platform/paths.ts';

/** Text is previewed up to 1 MB (the diff limit too), images up to 10 MB. */
export const TEXT_MAX = 1024 * 1024;
export const IMAGE_MAX = 10 * 1024 * 1024;
/** Above this, text is shown without highlighting (highlighting large text is slow). */
export const HIGHLIGHT_MAX = 256 * 1024;
/** A folder listing is cut after this many entries, with a notice. */
export const MAX_ENTRIES = 2000;

const parts = (p: string) => p.split(isWindows() ? /[\\/]+/ : /\/+/).filter((x) => x !== '');

/**
 * The path of `abs` inside `root` with "/" between names ("" for the root itself), or null when it
 * is not inside. Windows: either separator, drive letters and names compared without case.
 */
export function relPath(root: string, abs: string): string | null {
  const r = parts(root);
  const a = parts(abs);
  if (a.length < r.length) return null;
  const same = isWindows() ? (x: string, y: string) => x.toLowerCase() === y.toLowerCase() : (x: string, y: string) => x === y;
  for (let i = 0; i < r.length; i++) if (!same(r[i]!, a[i]!)) return null;
  const rest = a.slice(r.length);
  if (rest.includes('..') || rest.includes('.')) return null;
  return rest.join('/');
}

/** Dot files and folders, `.git` among them, are hidden by default. */
export const isHiddenName = (name: string) => name.startsWith('.');

/**
 * A matcher for `docker-agent-desktop-bridge git` "ignored" output (paths relative to the folder, folders ending in
 * "/"). Without a repository (null) nothing is ignored.
 */
export function ignoredMatcher(list: readonly string[] | null): (rel: string, isDir: boolean) => boolean {
  if (!list?.length) return () => false;
  const set = new Set(list);
  return (rel, isDir) => (isDir ? set.has(`${rel}/`) : set.has(rel));
}

export type PreviewKind = 'markdown' | 'image' | 'text';

const ext = (name: string) => {
  const i = name.lastIndexOf('.');
  return i > 0 ? name.slice(i + 1).toLowerCase() : '';
};

const IMAGE_MIME: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp', ico: 'image/x-icon', svg: 'image/svg+xml' };

export function previewKind(name: string): PreviewKind {
  const e = ext(name);
  if (e === 'md' || e === 'markdown') return 'markdown';
  if (e in IMAGE_MIME) return 'image';
  return 'text';
}

export const imageMime = (name: string): string | null => IMAGE_MIME[ext(name)] ?? null;

const LANG: Record<string, string> = {
  ts: 'typescript', tsx: 'typescript', mts: 'typescript', cts: 'typescript',
  js: 'javascript', jsx: 'javascript', mjs: 'javascript', cjs: 'javascript',
  json: 'json', jsonc: 'json', yaml: 'yaml', yml: 'yaml', md: 'markdown', markdown: 'markdown',
  py: 'python', go: 'go', sh: 'bash', bash: 'bash', zsh: 'bash', ps1: 'powershell', psm1: 'powershell',
  diff: 'diff', patch: 'diff', xml: 'xml', html: 'xml', htm: 'xml', svg: 'xml',
};

/** A highlight.js language registered in Markdown.tsx, or undefined (shown as plain text). */
export const highlightLang = (name: string): string | undefined => LANG[ext(name)];

/** Binary when the first 8 KB hold a NUL byte or more than 5 % invalid UTF-8. */
export function isBinary(bytes: Uint8Array): boolean {
  let head = bytes.subarray(0, 8192);
  if (head.includes(0)) return true;
  if (bytes.length > 8192) {
    // Do not count a character cut at the boundary.
    let back = 0;
    while (back < 3 && back < head.length && (head[head.length - 1 - back]! & 0xc0) === 0x80) back++;
    if (back < head.length && head[head.length - 1 - back]! >= 0xc0) head = head.subarray(0, head.length - 1 - back);
  }
  const text = new TextDecoder('utf-8', { fatal: false }).decode(head);
  let bad = 0;
  let n = 0;
  for (const ch of text) {
    n++;
    if (ch === '�') bad++;
  }
  return n > 0 && bad / n > 0.05;
}

/** UTF-8 text without a byte-order mark; CRLF line ends become LF for display. */
export function decodeText(bytes: Uint8Array): { text: string; crlf: boolean } {
  const raw = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  const crlf = raw.includes('\r\n');
  return { text: raw.replace(/\r\n/g, '\n'), crlf };
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

export function bytesToBase64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

/** Folders first, then names in natural order without case. */
export function compareEntries(a: { name: string; isDirectory: boolean }, b: { name: string; isDirectory: boolean }): number {
  if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1;
  return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
}

export interface DiffLine {
  kind: 'meta' | 'hunk' | 'add' | 'del' | 'ctx' | 'note';
  text: string;
  /** Line numbers in the old and the new file. */
  old?: number;
  new?: number;
}

/** A unified diff as lines with their kind and numbers; a CR before the line end is dropped. */
export function parseDiff(diff: string): { lines: DiffLine[]; binary: boolean; crlf: boolean } {
  const lines: DiffLine[] = [];
  let o = 0;
  let n = 0;
  let inHunk = false;
  let binary = false;
  let crlf = false;
  const src = diff.split('\n');
  if (src[src.length - 1] === '') src.pop();
  for (const raw of src) {
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
    if (line !== raw) crlf = true;
    if (line.startsWith('diff --git ') || line.startsWith('diff --cc ')) {
      inHunk = false;
      lines.push({ kind: 'meta', text: line });
      continue;
    }
    const h = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (h) {
      inHunk = true;
      o = Number(h[1]);
      n = Number(h[2]);
      lines.push({ kind: 'hunk', text: line });
      continue;
    }
    if (!inHunk) {
      if (/^Binary files .* differ$/.test(line) || line === 'GIT binary patch') binary = true;
      lines.push({ kind: 'meta', text: line });
      continue;
    }
    if (line.startsWith('+')) lines.push({ kind: 'add', text: line.slice(1), new: n++ });
    else if (line.startsWith('-')) lines.push({ kind: 'del', text: line.slice(1), old: o++ });
    else if (line.startsWith('\\')) lines.push({ kind: 'note', text: line });
    else lines.push({ kind: 'ctx', text: line.slice(1), old: o++, new: n++ });
  }
  return { lines, binary, crlf };
}
