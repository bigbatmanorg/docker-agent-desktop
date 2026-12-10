// Splits an assistant reply into Markdown and OpenUI blocks (roadmap milestone 14,
// docs/GENERATIVE-UI.md section 5). A block is a fence whose opening line is exactly
// ```openui-lang (optional trailing spaces) at column 0, not inside another fence, closed by a
// line of exactly ``` at column 0. Every other fence (backticks or tildes, any length, up to three
// spaces of indentation, any tag) is tracked so an openui-lang fence inside it stays code.
// Nothing else is OpenUI. Pure, one pass over the lines.

export type Segment =
  | { kind: 'markdown'; text: string }
  | { kind: 'openui'; source: string; closed: boolean; index: number };

const OPEN = /^```openui-lang[ \t]*$/;
const CLOSE = /^```[ \t]*$/;
/** A Markdown fence line: up to three spaces, then three or more backticks or tildes. */
const FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/;

const stripCr = (line: string) => (line.endsWith('\r') ? line.slice(0, -1) : line);

export function splitResponse(text: string): Segment[] {
  if (!text.includes('openui-lang')) return [{ kind: 'markdown', text }];
  const lines = text.split('\n');
  const out: Segment[] = [];
  let md: string[] = [];
  let block: string[] | null = null;
  // The open non-OpenUI fence: its character and length.
  let other: { ch: string; len: number } | null = null;
  let index = 0;

  const flushMarkdown = () => {
    if (md.length) out.push({ kind: 'markdown', text: md.join('\n') });
    md = [];
  };

  for (const raw of lines) {
    const line = stripCr(raw);
    if (block) {
      if (CLOSE.test(line)) {
        out.push({ kind: 'openui', source: block.join('\n'), closed: true, index: index++ });
        block = null;
      } else block.push(line);
      continue;
    }
    if (other) {
      md.push(raw);
      const m = FENCE.exec(line);
      if (m && m[1]![0] === other.ch && m[1]!.length >= other.len && m[2]!.trim() === '') other = null;
      continue;
    }
    if (OPEN.test(line)) {
      flushMarkdown();
      block = [];
      continue;
    }
    const m = FENCE.exec(line);
    // A backtick fence's info string may not contain a backtick (CommonMark); such a line is text.
    if (m && !(m[1]![0] === '`' && m[2]!.includes('`'))) other = { ch: m[1]![0]!, len: m[1]!.length };
    md.push(raw);
  }
  if (block) out.push({ kind: 'openui', source: block.join('\n'), closed: false, index: index++ });
  else flushMarkdown();
  if (index === 0) return [{ kind: 'markdown', text }];
  // Between blocks, whitespace-only Markdown renders nothing; drop it.
  return out.filter((s) => s.kind === 'openui' || s.text.trim() !== '');
}

const ACTION = /@(?:ToAssistant|OpenUrl)\(|(?<![\w])Button\(/;

/** Whether a reply has an OpenUI block with a button or another action (kept by the turn fold). */
export function hasActions(text: string): boolean {
  if (!text.includes('openui-lang')) return false;
  return splitResponse(text).some((s) => s.kind === 'openui' && ACTION.test(s.source));
}
