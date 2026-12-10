import { describe, expect, test } from 'vitest';
import { exportFileName, exportMarkdown } from '../src/client/export.ts';
import type { TimelineItem } from '../src/client/reducer.ts';
import { matchesQuery, sessionText } from '../src/client/search.ts';
import { changedFiles, changedLabel } from '../src/runtime/git-changes.ts';
import { checkLink, TrustedHosts } from '../src/runtime/links.ts';

const base = { sessionId: 's', attribution: 'explicit', agent: 'root', receivedAt: 0 } as const;

describe('export to Markdown', () => {
  test('user, assistant and a tool call as a collapsed block', () => {
    const items = [
      { ...base, id: '1', kind: 'user', text: 'Write a file', parts: [{ type: 'document', document: { name: 'spec.txt', source: { inline_text: 'x' } } }], messageId: null, position: null },
      { ...base, id: '2', kind: 'tool', toolCallId: 't', name: 'write_file', category: null, definition: null, argsText: '{"path":"a.txt","content":"hi"}', args: {}, argsValid: true, output: '', outputTruncated: false, response: 'ok ``` with fence', result: null, isError: false, status: 'done', confirmationMetadata: null },
      { ...base, id: '3', kind: 'assistant', text: 'Done **now**.', reasoning: 'secret thoughts', done: true, messageId: null, parts: null },
    ] as unknown as TimelineItem[];
    const md = exportMarkdown('My <chat>', items, { agent: 'assistant', exportedAt: new Date('2026-12-03T10:00:00Z') });
    expect(md).toBe([
      '# My <chat>', '', '_Agent: assistant · Exported: 2026-12-03T10:00:00.000Z_', '',
      '## You', '', 'Write a file', '', 'Attachments: spec.txt', '',
      '<details>', '<summary>Tool: write_file</summary>', '', '```json', '{', '  "path": "a.txt",', '  "content": "hi"', '}', '```', '',
      '````', 'ok ``` with fence', '````', '', '</details>', '',
      '## Assistant', '', 'Done **now**.', '',
    ].join('\n'));
    expect(md).not.toContain('secret thoughts');
  });
  test('file names are safe on both systems', () => {
    expect(exportFileName('Fix: a/b "c" <d>?')).toBe('Fix a b c d.md');
    expect(exportFileName('')).toBe('chat.md');
    expect(exportFileName('trailing dots...')).toBe('trailing dots.md');
  });
});

describe('links', () => {
  test('http and https only, with a host, no spaces', () => {
    expect(checkLink('https://Example.com/a?b=1')).toEqual({ ok: true, url: 'https://Example.com/a?b=1', host: 'example.com' });
    expect(checkLink('http://127.0.0.1:8080/x')).toMatchObject({ ok: true, host: '127.0.0.1:8080' });
    for (const bad of ['javascript:alert(1)', 'file:///etc/passwd', 'mailto:a@b.c', 'ftp://x/y', 'https://a b.c', 'relative/path', 'https://x.y/\nz', `https://x.y/${'a'.repeat(3000)}`]) {
      expect(checkLink(bad).ok, bad).toBe(false);
    }
  });
  test('the first link to a host asks, later ones do not', () => {
    const t = new TrustedHosts();
    expect(t.needsConfirmation('example.com')).toBe(true);
    t.trust('example.com');
    expect(t.needsConfirmation('example.com')).toBe(false);
    expect(t.needsConfirmation('other.org')).toBe(true);
  });
});

describe('git output', () => {
  test('status and numstat combined', () => {
    const files = changedFiles(' M src/a.ts\n?? "new file.txt"\nA  added.md\n D gone.txt\nR  old.ts -> renamed.ts\n?? "caf\\303\\251.txt"\n', '2\t1\tsrc/a.ts\n10\t0\tadded.md\n0\t5\tgone.txt\n-\t-\timg.png\n0\t0\t{old.ts => renamed.ts}\n');
    expect(files).toEqual([
      { path: 'src/a.ts', status: 'M', added: 2, removed: 1 },
      { path: 'new file.txt', status: '??', added: null, removed: null },
      { path: 'added.md', status: 'A', added: 10, removed: 0 },
      { path: 'gone.txt', status: 'D', added: 0, removed: 5 },
      { path: 'renamed.ts', status: 'R', oldPath: 'old.ts', added: 0, removed: 0 },
      { path: 'café.txt', status: '??', added: null, removed: null },
    ]);
    expect(changedLabel(1)).toBe('1 file changed');
    expect(changedLabel(3)).toBe('3 files changed');
    expect(changedFiles('', '')).toEqual([]);
  });
});

describe('message search', () => {
  test('user and assistant text, case-insensitive, every word', () => {
    const s = { id: 'x', messages: [
      { agent_name: 'root', message: { role: 'user', content: 'Where is the Parser?' } },
      { agent_name: 'root', message: { role: 'assistant', content: 'In src/sse.ts', multi_content: [{ type: 'text', text: 'extra words' }] } },
      { agent_name: 'root', message: { role: 'tool', content: 'tool output zebra' } },
    ] } as never;
    const text = sessionText(s);
    expect(matchesQuery(text, 'parser sse.ts')).toBe(true);
    expect(matchesQuery(text, 'EXTRA')).toBe(true);
    expect(matchesQuery(text, 'zebra')).toBe(false);
    expect(matchesQuery(text, '   ')).toBe(false);
  });
});
