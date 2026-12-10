// Roadmap 0.8 milestone 22: the accent presets, chart hues and the WCAG contrast of every token of
// every preset, light and dark, read from src/ui/styles.css itself.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { ACCENTS, accentVars, chartHues, contrast, hueDistance, oklchToSrgb, parseAccent, PRESETS, type Accent } from '../src/runtime/accent.ts';

const css = readFileSync(new URL('../src/ui/styles.css', import.meta.url), 'utf8');
type Rgb = [number, number, number];

function block(selector: string): Map<string, string> {
  const start = css.indexOf(`${selector} {`);
  const body = css.slice(start, css.indexOf('}', start));
  const out = new Map<string, string>();
  for (const m of body.matchAll(/--([a-z0-9-]+):\s*([^;]+);/g)) out.set(m[1]!, m[2]!.trim());
  return out;
}
const light = block(':root');
const dark = new Map([...light, ...block('.dark')]);

function colour(tokens: Map<string, string>, name: string, accent: Accent): Rgb {
  const vars = accentVars(accent);
  const v = tokens.get(name);
  if (!v) throw new Error(`no token ${name}`);
  const ref = /^var\(--([a-z0-9-]+)\)$/.exec(v);
  if (ref) return colour(tokens, ref[1]!, accent);
  const m = /^oklch\(([\d.]+) (.+?) (var\(--[a-z0-9-]+\)|calc\(var\(--accent-h\) \+ \d+\)|[\d.]+)\)$/.exec(v);
  if (!m) throw new Error(`cannot read ${name}: ${v}`);
  const chroma = /^calc\(([\d.]+) \* var\(--accent-c\)\)$/.exec(m[2]!);
  const c = chroma ? Number(chroma[1]) * Number(vars['--accent-c']) : Number(m[2]);
  const hv = m[3]!;
  const plus = /^calc\(var\(--accent-h\) \+ (\d+)\)$/.exec(hv);
  const h = plus ? Number(vars['--accent-h']) + Number(plus[1]) : hv.startsWith('var(') ? Number(vars[hv.slice(4, -1)]) : Number(hv);
  if (!Number.isFinite(h)) throw new Error(`no hue for ${name}`);
  return oklchToSrgb(Number(m[1]), c, h);
}

const TEXT: [string, string][] = [
  ['foreground', 'background'], ['foreground', 'card'], ['foreground', 'sidebar'], ['foreground', 'popover'], ['foreground', 'muted'],
  ['muted-foreground', 'background'], ['muted-foreground', 'card'], ['muted-foreground', 'sidebar'],
  ['primary-foreground', 'primary'], ['secondary-foreground', 'secondary'], ['accent-foreground', 'accent'],
  ['destructive', 'background'], ['destructive', 'card'], ['destructive-foreground', 'destructive'],
  ['success-foreground', 'success'], ['primary', 'background'],
];
const UI: [string, string][] = [
  ['input', 'background'], ['input', 'card'], ['ring', 'background'], ['ring', 'card'],
  ...[1, 2, 3, 4, 5, 6].map((n): [string, string] => [`chart-${n}`, 'card']),
];

describe.each(ACCENTS)('preset %s', (accent) => {
  for (const [theme, tokens] of [['light', light], ['dark', dark]] as const) {
    it(`${theme}: text 4.5:1, inputs, rings and charts 3:1`, () => {
      const fails: string[] = [];
      for (const [fg, bg] of TEXT) {
        const r = contrast(colour(tokens, fg, accent), colour(tokens, bg, accent));
        if (r < 4.5) fails.push(`${fg} on ${bg} ${r.toFixed(2)}`);
      }
      for (const [fg, bg] of UI) {
        const r = contrast(colour(tokens, fg, accent), colour(tokens, bg, accent));
        if (r < 3) fails.push(`${fg} on ${bg} ${r.toFixed(2)}`);
      }
      expect(fails).toEqual([]);
    });
  }
});

describe('accent', () => {
  it('reads a preset name and falls back to blue', () => {
    expect(parseAccent('rose')).toBe('rose');
    expect(parseAccent('pink')).toBe('blue');
    expect(parseAccent(undefined)).toBe('blue');
  });

  it('blue keeps the chart hues of 0.7 and graphite has no chroma', () => {
    expect(chartHues('blue')).toEqual([255, 165, 65, 15, 305, 220]);
    expect(accentVars('graphite')['--accent-c']).toBe('0');
    expect(accentVars('blue')).toMatchObject({ '--accent-h': '255', '--accent-c': '1', '--chart-1-h': '255' });
  });

  it.each(ACCENTS)('%s: six chart hues, the first is the accent, all at least 30° apart', (accent) => {
    const hues = chartHues(accent);
    expect(hues).toHaveLength(6);
    expect(hues[0]).toBe(PRESETS[accent].hue);
    for (let i = 0; i < hues.length; i++) for (let j = i + 1; j < hues.length; j++) expect(hueDistance(hues[i]!, hues[j]!)).toBeGreaterThanOrEqual(30);
  });

  it('converts oklch white, black and a known blue', () => {
    expect(oklchToSrgb(1, 0, 0).map((x) => Math.round(x * 255))).toEqual([255, 255, 255]);
    expect(oklchToSrgb(0, 0, 0)).toEqual([0, 0, 0]);
    expect(contrast([1, 1, 1], [0, 0, 0])).toBeCloseTo(21, 5);
    // CSS Color 4: sRGB red is oklch(0.62796 0.25768 29.234)
    expect(oklchToSrgb(0.62796, 0.25768, 29.234).map((x) => Math.round(x * 255))).toEqual([255, 0, 0]);
  });
});

it('native controls follow the theme: color-scheme is set for light and dark (UI-REVIEW A1)', () => {
  expect(light.size).toBeGreaterThan(20);
  expect(css).toMatch(/:root \{\n  color-scheme: light;/);
  expect(css).toMatch(/\.dark \{\n  color-scheme: dark;/);
});
