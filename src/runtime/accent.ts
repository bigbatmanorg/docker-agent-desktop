// The accent colour (roadmap 0.8 milestone 22, docs/ARCHITECTURE.md): one preset name in
// settings.json tints the whole interface. `styles.css` writes every neutral and accent token as
// oklch(L C·--accent-c H) with H from --accent-h; this module holds the presets, the chart hues
// that stay apart from the accent, the CSS variables a preset sets on :root, and the colour maths
// the contrast test uses (oklch -> sRGB with clipping, as WebKitGTK and WebView2 render it).

export const ACCENTS = ['blue', 'indigo', 'violet', 'rose', 'orange', 'green', 'teal', 'graphite'] as const;
export type Accent = (typeof ACCENTS)[number];
export const DEFAULT_ACCENT: Accent = 'blue';

/** Hue (degrees) and chroma factor per preset; blue is the look before milestone 22. */
export const PRESETS: Record<Accent, { hue: number; chroma: number; label: string }> = {
  blue: { hue: 255, chroma: 1, label: 'Blue' },
  indigo: { hue: 275, chroma: 1, label: 'Indigo' },
  violet: { hue: 300, chroma: 1, label: 'Violet' },
  rose: { hue: 5, chroma: 1, label: 'Rose' },
  orange: { hue: 45, chroma: 1, label: 'Orange' },
  green: { hue: 150, chroma: 1, label: 'Green' },
  teal: { hue: 190, chroma: 1, label: 'Teal' },
  graphite: { hue: 255, chroma: 0, label: 'Graphite' },
};

export function parseAccent(v: unknown): Accent {
  return typeof v === 'string' && (ACCENTS as readonly string[]).includes(v) ? (v as Accent) : DEFAULT_ACCENT;
}

/** Categorical chart hues besides the accent, in order of preference (blue keeps today's set). */
const CHART_HUES = [165, 65, 15, 305, 220, 110, 345];
const MIN_APART = 30;

export const hueDistance = (a: number, b: number): number => {
  const d = Math.abs((((a - b) % 360) + 360) % 360);
  return Math.min(d, 360 - d);
};

/** Hues of chart series 1–6: the accent first, then five at least MIN_APART degrees from it and from each other. */
export function chartHues(accent: Accent): number[] {
  const out = [PRESETS[accent].hue];
  for (const h of CHART_HUES) {
    if (out.length === 6) break;
    if (out.every((o) => hueDistance(o, h) >= MIN_APART)) out.push(h);
  }
  return out;
}

/** The CSS variables a preset sets on the document root. */
export function accentVars(accent: Accent): Record<string, string> {
  const p = PRESETS[accent];
  const vars: Record<string, string> = { '--accent-h': String(p.hue), '--accent-c': String(p.chroma) };
  chartHues(accent).forEach((h, i) => (vars[`--chart-${i + 1}-h`] = String(h)));
  return vars;
}

/** oklch -> sRGB channels in 0..1, clipped per channel. */
export function oklchToSrgb(l: number, c: number, h: number): [number, number, number] {
  const hr = (h * Math.PI) / 180;
  const a = c * Math.cos(hr);
  const b = c * Math.sin(hr);
  const l_ = (l + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m_ = (l - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s_ = (l - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const lin = [
    4.0767416621 * l_ - 3.3077115913 * m_ + 0.2309699292 * s_,
    -1.2684380046 * l_ + 2.6097574011 * m_ - 0.3413193965 * s_,
    -0.0041960863 * l_ - 0.7034186147 * m_ + 1.707614701 * s_,
  ];
  const enc = (x: number) => (x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055);
  return lin.map((x) => Math.min(1, Math.max(0, enc(Math.min(1, Math.max(0, x)))))) as [number, number, number];
}

/** WCAG relative luminance of sRGB channels in 0..1. */
export function luminance([r, g, b]: [number, number, number]): number {
  const lin = (x: number) => (x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4);
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

export function contrast(a: [number, number, number], b: [number, number, number]): number {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p) as [number, number];
  return (x + 0.05) / (y + 0.05);
}
