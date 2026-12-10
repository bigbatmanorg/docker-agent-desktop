// A line diff for approval cards (roadmap 0.8 milestone 20: a canvas write shows what changes).
// Longest common subsequence on lines, with the common head and tail cut first; files above the
// limit fall back to "everything removed, everything added".
export interface DiffOp { op: ' ' | '-' | '+'; line: string }

export const DIFF_MAX_CELLS = 4_000_000;

export function lineDiff(oldText: string, newText: string): DiffOp[] {
  const a = oldText === '' ? [] : oldText.replace(/\r\n/g, '\n').split('\n');
  const b = newText === '' ? [] : newText.replace(/\r\n/g, '\n').split('\n');
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  const am = a.slice(head, a.length - tail);
  const bm = b.slice(head, b.length - tail);
  const out: DiffOp[] = a.slice(0, head).map((line) => ({ op: ' ', line }));
  if (am.length * bm.length > DIFF_MAX_CELLS) {
    out.push(...am.map((line) => ({ op: '-' as const, line })), ...bm.map((line) => ({ op: '+' as const, line })));
  } else {
    // lcs[i][j]: length of the LCS of am[i..] and bm[j..].
    const w = bm.length + 1;
    const lcs = new Uint32Array((am.length + 1) * w);
    for (let i = am.length - 1; i >= 0; i--) {
      for (let j = bm.length - 1; j >= 0; j--) {
        lcs[i * w + j] = am[i] === bm[j] ? lcs[(i + 1) * w + j + 1]! + 1 : Math.max(lcs[(i + 1) * w + j]!, lcs[i * w + j + 1]!);
      }
    }
    let i = 0;
    let j = 0;
    while (i < am.length && j < bm.length) {
      if (am[i] === bm[j]) {
        out.push({ op: ' ', line: am[i]! });
        i++;
        j++;
      } else if (lcs[(i + 1) * w + j]! >= lcs[i * w + j + 1]!) out.push({ op: '-', line: am[i++]! });
      else out.push({ op: '+', line: bm[j++]! });
    }
    while (i < am.length) out.push({ op: '-', line: am[i++]! });
    while (j < bm.length) out.push({ op: '+', line: bm[j++]! });
  }
  out.push(...a.slice(a.length - tail).map((line) => ({ op: ' ' as const, line })));
  return out;
}

/** The changed lines with `context` unchanged lines around them; gaps become one "…" line. */
export function diffHunks(ops: DiffOp[], context = 3): (DiffOp | null)[] {
  const keep = new Array<boolean>(ops.length).fill(false);
  ops.forEach((o, i) => {
    if (o.op === ' ') return;
    for (let k = Math.max(0, i - context); k <= Math.min(ops.length - 1, i + context); k++) keep[k] = true;
  });
  const out: (DiffOp | null)[] = [];
  ops.forEach((o, i) => {
    if (keep[i]) out.push(o);
    else if (out.length && out[out.length - 1] !== null) out.push(null);
  });
  if (out.length && out[out.length - 1] === null) out.pop();
  return out;
}
