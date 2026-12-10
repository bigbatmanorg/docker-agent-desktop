// A chat as Markdown (roadmap 0.3 milestone 4): user and assistant text, attachments by name, tool
// calls as collapsed <details> blocks with their arguments and result; interfaces in replies as their
// text with the OpenUI source in <details> (milestone 14). Plain function, runs in Node.
import { shownAttachments } from './attachments.ts';
import { exportText } from './openui-text.ts';
import type { TimelineItem } from './reducer.ts';

/** A fence longer than any run of backticks in the text. */
function fence(text: string): string {
  let n = 3;
  for (const m of text.matchAll(/`{3,}/g)) n = Math.max(n, m[0].length + 1);
  return '`'.repeat(n);
}

const block = (text: string, lang = '') => {
  const f = fence(text);
  return `${f}${lang}\n${text.replace(/\n$/, '')}\n${f}`;
};

/** HTML special characters in a <summary> line. */
const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function prettyArgs(argsText: string): string {
  try {
    return JSON.stringify(JSON.parse(argsText), null, 2);
  } catch {
    return argsText;
  }
}

export function exportMarkdown(title: string, items: TimelineItem[], meta: { agent?: string | null; exportedAt?: Date } = {}): string {
  const out: string[] = [`# ${title || 'Untitled chat'}`, ''];
  const facts = [meta.agent ? `Agent: ${meta.agent}` : null, `Exported: ${(meta.exportedAt ?? new Date()).toISOString()}`].filter(Boolean);
  out.push(`_${facts.join(' · ')}_`, '');
  for (const it of items) {
    if (it.kind === 'user') {
      out.push('## You', '');
      if (it.text) out.push(it.text, '');
      const files = shownAttachments(it.parts);
      if (files.length) out.push(`Attachments: ${files.map((f) => f.name).join(', ')}`, '');
    } else if (it.kind === 'assistant') {
      if (!it.text) continue;
      out.push(`## Assistant${it.agent && it.agent !== 'root' ? ` (${it.agent})` : ''}`, '', exportText(it.text), '');
    } else if (it.kind === 'tool') {
      if (it.status === 'retracted') continue;
      const result = it.response ?? it.output ?? '';
      out.push(
        '<details>',
        `<summary>Tool: ${escapeHtml(it.name)}${it.isError ? ' (error)' : it.status === 'rejected' ? ' (rejected)' : ''}</summary>`,
        '',
        block(prettyArgs(it.argsText), 'json'),
        '',
        ...(result ? [block(result), ''] : []),
        '</details>',
        '',
      );
    } else if (it.kind === 'shell') {
      out.push('<details>', `<summary>Shell: ${escapeHtml(it.command)}</summary>`, '', block(it.output || it.error || ''), '', '</details>', '');
    } else if (it.kind === 'delegation') {
      out.push(`_Delegated to ${it.childAgent}_`, '');
    } else if (it.kind === 'notice' && it.level !== 'info') {
      out.push(`> ${it.level}: ${it.text}`, '');
    }
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd() + '\n';
}

/** A file name for the export: the title without characters Linux or Windows refuse. */
export function exportFileName(title: string): string {
  const base = (title || 'chat').replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'chat';
  return `${base.replace(/[. ]+$/, '')}.md`;
}
