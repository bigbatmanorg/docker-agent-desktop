// Ported from apps/desktop/src/components/content/Markdown.tsx (old project, MIT).
// Sanitised Markdown for untrusted model and tool text: no raw HTML, no remote images (shown as
// text), links are not opened (clicking copies the address). Code is highlighted with highlight.js,
// whose escaped span markup is converted to React elements: no dangerouslySetInnerHTML.
import hljs from 'highlight.js/lib/core';
import bash from 'highlight.js/lib/languages/bash';
import diff from 'highlight.js/lib/languages/diff';
import go from 'highlight.js/lib/languages/go';
import javascript from 'highlight.js/lib/languages/javascript';
import json from 'highlight.js/lib/languages/json';
import markdown from 'highlight.js/lib/languages/markdown';
import powershell from 'highlight.js/lib/languages/powershell';
import python from 'highlight.js/lib/languages/python';
import typescript from 'highlight.js/lib/languages/typescript';
import xml from 'highlight.js/lib/languages/xml';
import yaml from 'highlight.js/lib/languages/yaml';
import { memo, type ReactNode } from 'react';
import ReactMarkdown, { defaultUrlTransform } from 'react-markdown';
import rehypeSanitize, { defaultSchema } from 'rehype-sanitize';
import remarkGfm from 'remark-gfm';
import { headingSlug } from '../runtime/heading-slug.ts';

for (const [n, l] of Object.entries({ bash, sh: bash, shell: bash, go, javascript, js: javascript, json, markdown, md: markdown, python, py: python, typescript, ts: typescript, yaml, yml: yaml, diff, xml, html: xml, powershell, ps1: powershell })) hljs.registerLanguage(n, l);

const ENTITIES: Record<string, string> = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#x27;': "'", '&#39;': "'" };
const unescape = (s: string) => s.replace(/&(amp|lt|gt|quot|#x27|#39);/g, (m) => ENTITIES[m] ?? m);

/**
 * Turns highlight.js output (escaped text plus <span class="hljs-…"> tags only) into React nodes.
 * Anything else that looks like a tag is kept as text.
 */
export function hljsToNodes(html: string): ReactNode[] {
  const root: ReactNode[] = [];
  const stack: { cls: string; children: ReactNode[] }[] = [];
  const top = () => (stack.length ? stack[stack.length - 1]!.children : root);
  let key = 0;
  const re = /<span class="([\w\s-]+)">|<\/span>/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) {
    if (m.index > last) top().push(unescape(html.slice(last, m.index)));
    last = re.lastIndex;
    if (m[1] !== undefined) stack.push({ cls: m[1], children: [] });
    else if (stack.length) {
      const s = stack.pop()!;
      top().push(<span key={key++} className={s.cls}>{s.children}</span>);
    }
  }
  if (last < html.length) top().push(unescape(html.slice(last)));
  while (stack.length) {
    const s = stack.pop()!;
    top().push(<span key={key++} className={s.cls}>{s.children}</span>);
  }
  return root;
}

export function highlight(code: string, lang?: string): ReactNode[] {
  try {
    if (lang && hljs.getLanguage(lang)) return hljsToNodes(hljs.highlight(code, { language: lang, ignoreIllegals: true }).value);
    if (code.length < 20_000) return hljsToNodes(hljs.highlightAuto(code, ['json', 'yaml', 'bash', 'typescript', 'python', 'go']).value);
  } catch {
    // fall through to plain text
  }
  return [code];
}

export function CodeBlock({ code, lang, className }: { code: string; lang?: string; className?: string }) {
  return (
    <pre className={className ?? 'overflow-x-auto rounded-md border bg-code p-2.5 font-mono text-xs leading-relaxed'}>
      <code>{highlight(code, lang)}</code>
    </pre>
  );
}

/**
 * `canvas:` links (roadmap 0.8 milestone 20) survive both filters: react-markdown's URL transform
 * and the sanitizer's protocol list drop every scheme they do not know. Everything else is as before.
 */
const schema = defaultSchema;
export const urlTransform = (url: string): string => defaultUrlTransform(url);

function textOf(children: ReactNode): string {
  if (typeof children === 'string' || typeof children === 'number') return String(children);
  if (Array.isArray(children)) return children.map(textOf).join('');
  if (children && typeof children === 'object' && 'props' in children) return textOf((children as { props: { children?: ReactNode } }).props.children);
  return '';
}

export interface MarkdownProps {
  text: string;
  onLink?: (href: string) => void;
  /** Renders an image (a canvas shows its own images); without it images are not loaded. */
  image?: (src: string, alt: string) => ReactNode;
  /** Headings get ids from their text (`#heading` links in canvas), with this prefix. */
  anchorPrefix?: string;
}

export const Markdown = memo(function Markdown({ text, onLink, image, anchorPrefix }: MarkdownProps) {
  const heading = (Tag: 'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6') =>
    function H({ children }: { children?: ReactNode }) {
      return <Tag id={anchorPrefix !== undefined ? anchorPrefix + headingSlug(textOf(children)) : undefined}>{children}</Tag>;
    };
  return (
    <div className="prose-app">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        rehypePlugins={[[rehypeSanitize, schema]]}
        urlTransform={urlTransform}
        skipHtml
        components={{
          a: ({ href, children }) => (
            <a
              href={href}
              onClick={(e) => {
                e.preventDefault();
                if (href) onLink?.(href);
              }}
              title={href ? `${href} (click to open in your browser)` : undefined}
            >
              {children}
            </a>
          ),
          img: ({ src, alt }) =>
            image && typeof src === 'string' ? <>{image(src, alt ?? '')}</> : (
              <span title="Images are not loaded">[image: {alt || (typeof src === 'string' ? src : '')}]</span>
            ),
          ...(anchorPrefix !== undefined ? { h1: heading('h1'), h2: heading('h2'), h3: heading('h3'), h4: heading('h4'), h5: heading('h5'), h6: heading('h6') } : {}),
          code: ({ className, children }) => {
            const lang = /language-(\w+)/.exec(className ?? '')?.[1];
            const code = String(children ?? '');
            if (!lang && !code.includes('\n')) return <code>{children}</code>;
            return <code className={className}>{highlight(code.replace(/\n$/, ''), lang)}</code>;
          },
        }}
      >
        {text}
      </ReactMarkdown>
    </div>
  );
});
