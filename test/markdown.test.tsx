import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, test } from 'vitest';
import { CodeBlock, Markdown } from '../src/ui/Markdown.tsx';

const XSS = 'Before <script>window.__appXss = 1</script> and <img src=x onerror="window.__appXss = 2"> [link](javascript:window.__appXss=3) after.';

describe('Markdown', () => {
  test('script, img onerror and javascript: links do not survive', () => {
    const html = renderToStaticMarkup(<Markdown text={XSS} />);
    expect(html).not.toMatch(/<script/i);
    expect(html).not.toMatch(/onerror/i);
    expect(html).not.toMatch(/<img/i);
    expect(html).not.toMatch(/href="javascript:/i);
    expect(html).toContain('Before');
    expect(html).toContain('after.');
  });
  test('markdown and GFM render', () => {
    const html = renderToStaticMarkup(<Markdown text={'# T\n\n**b** text\n\n| a | b |\n|---|---|\n| 1 | 2 |'} />);
    expect(html).toContain('<h1>T</h1>');
    expect(html).toContain('<strong>b</strong>');
    expect(html).toContain('<table>');
  });
  test('highlighted code is escaped text inside spans', () => {
    const html = renderToStaticMarkup(<CodeBlock code={'const a = "<b>x</b>" && 1;'} lang="ts" />);
    expect(html).toContain('hljs-keyword');
    expect(html).toContain('&quot;&lt;b&gt;x&lt;/b&gt;&quot;');
    expect(html).not.toContain('<b>');
  });
  test('non-ASCII text intact', () => {
    expect(renderToStaticMarkup(<Markdown text="Hello, naïve wörld 🚀!" />)).toContain('Hello, naïve wörld 🚀!');
  });
});
