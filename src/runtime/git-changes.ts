// "N files changed" after a turn (roadmap 0.3 milestone 4): parses `git status --porcelain` and
// `git diff --numstat` as `docker-agent-desktop-bridge git` returns them.

export interface ChangedFile {
  path: string;
  /** Porcelain code: "M", "A", "D", "R", "??" (new, untracked) … */
  status: string;
  /** The path before a rename or copy. */
  oldPath?: string;
  added: number | null;
  removed: number | null;
}

/** Unquotes a path git printed in C-style quotes (spaces stay unquoted; non-ASCII is quoted). */
function unquote(p: string): string {
  if (!p.startsWith('"') || !p.endsWith('"')) return p;
  const bytes: number[] = [];
  const s = p.slice(1, -1);
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    if (c !== '\\') {
      for (const b of new TextEncoder().encode(c)) bytes.push(b);
      continue;
    }
    const n = s[++i]!;
    if (/[0-7]/.test(n)) {
      bytes.push(parseInt(s.slice(i, i + 3), 8));
      i += 2;
    } else bytes.push(({ n: 10, t: 9, '"': 34, '\\': 92 } as Record<string, number>)[n] ?? n.charCodeAt(0));
  }
  return new TextDecoder().decode(new Uint8Array(bytes));
}

export function parseStatus(porcelain: string): { path: string; status: string; oldPath?: string }[] {
  const out: { path: string; status: string; oldPath?: string }[] = [];
  for (const line of porcelain.split('\n')) {
    if (line.length < 4) continue;
    const code = line.slice(0, 2);
    const path = line.slice(3);
    const status = code === '??' ? '??' : code.trim()[0] ?? '?';
    if (code.includes('R') || code.includes('C')) {
      const [from, to] = path.split(' -> ');
      out.push({ path: unquote(to ?? from!), status, ...(to !== undefined ? { oldPath: unquote(from!) } : {}) });
    } else out.push({ path: unquote(path), status });
  }
  return out;
}

export function parseNumstat(text: string): Map<string, { added: number | null; removed: number | null }> {
  const m = new Map<string, { added: number | null; removed: number | null }>();
  for (const line of text.split('\n')) {
    const parts = line.split('\t');
    if (parts.length < 3) continue;
    const [a, r, ...rest] = parts;
    let path = rest.join('\t');
    if (path.includes(' => ')) path = path.replace(/\{[^}]* => ([^}]*)\}/, '$1').split(' => ').pop()!;
    m.set(unquote(path), { added: a === '-' ? null : Number(a), removed: r === '-' ? null : Number(r) });
  }
  return m;
}

export function changedFiles(porcelain: string, numstat: string): ChangedFile[] {
  const counts = parseNumstat(numstat);
  return parseStatus(porcelain).map((f) => ({ ...f, added: counts.get(f.path)?.added ?? null, removed: counts.get(f.path)?.removed ?? null }));
}

export const changedLabel = (n: number) => `${n} file${n === 1 ? '' : 's'} changed`;
