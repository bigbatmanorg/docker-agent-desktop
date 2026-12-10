// Charts of the Docker Agent OpenUI library (roadmap milestone 14, docs/GENERATIVE-UI.md section 6): bar,
// horizontal bar, line, area, pie and radar charts as plain SVG with Docker Agent's colours (--chart-1…6).
// No chart library. At most MAX_POINTS values per series are drawn.
export const MAX_POINTS = 1000;
const COLORS = ['var(--chart-1)', 'var(--chart-2)', 'var(--chart-3)', 'var(--chart-4)', 'var(--chart-5)', 'var(--chart-6)'];
export const color = (i: number) => COLORS[i % COLORS.length]!;

export interface SeriesData {
  category: string;
  values: (number | null)[];
}

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const str = (v: unknown): string => (typeof v === 'string' ? v : v == null ? '' : String(v));
/** Series arrive as Series elements ({props}) or plain objects. */
export function toSeries(raw: unknown): SeriesData[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((x) => {
    const p = (x && typeof x === 'object' && 'props' in x ? (x as { props: unknown }).props : x) as { category?: unknown; values?: unknown } | null;
    if (!p || !Array.isArray(p.values)) return [];
    return [{ category: str(p.category), values: p.values.slice(0, MAX_POINTS).map(num) }];
  });
}
export const toLabels = (raw: unknown): string[] => (Array.isArray(raw) ? raw.slice(0, MAX_POINTS).map(str) : []);

/** A "nice" upper bound and tick step for an axis from 0 (or min) to max. */
function niceScale(min: number, max: number, ticks = 4): { lo: number; hi: number; step: number } {
  if (min === max) {
    max = min === 0 ? 1 : min + Math.abs(min);
    min = Math.min(0, min);
  }
  const raw = (max - min) / ticks;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? raw;
  return { lo: Math.floor(min / step) * step, hi: Math.ceil(max / step) * step, step };
}
const fmt = (v: number) => (Math.abs(v) >= 1000 ? v.toLocaleString('en-US', { maximumFractionDigits: 1, notation: 'compact' }) : String(Math.round(v * 100) / 100));

function Legend({ names }: { names: string[] }) {
  if (names.length < 2) return null;
  return (
    <ul className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-[11px] text-muted-foreground">
      {names.map((n, i) => (
        <li key={i} className="flex items-center gap-1">
          <span aria-hidden className="inline-block size-2.5 rounded-sm" style={{ background: color(i) }} />
          {n}
        </li>
      ))}
    </ul>
  );
}

function Frame({ label, children, legend, height }: { label: string; children: React.ReactNode; legend: string[]; height: number }) {
  return (
    <figure className="w-full">
      <svg role="img" aria-label={label} viewBox={`0 0 600 ${height}`} className="h-auto w-full overflow-visible text-muted-foreground" preserveAspectRatio="xMidYMid meet">
        {children}
      </svg>
      <Legend names={legend} />
    </figure>
  );
}

const summary = (kind: string, labels: string[], series: SeriesData[]) =>
  `${kind}: ${series.map((s) => s.category).filter(Boolean).join(', ') || 'one series'} over ${labels.length} categories`;

interface XYProps {
  labels: string[];
  series: SeriesData[];
  variant?: string | undefined;
  xLabel?: string | undefined;
  yLabel?: string | undefined;
  height?: number | undefined;
}

/** Shared frame of the category charts: value axis on the left, categories along the bottom. */
function axisValues(series: SeriesData[], stacked: boolean, labels: string[]) {
  let min = 0;
  let max = 0;
  for (let i = 0; i < labels.length; i++) {
    let pos = 0;
    let neg = 0;
    for (const s of series) {
      const v = s.values[i];
      if (v == null) continue;
      if (stacked) v >= 0 ? (pos += v) : (neg += v);
      else {
        max = Math.max(max, v);
        min = Math.min(min, v);
      }
    }
    if (stacked) {
      max = Math.max(max, pos);
      min = Math.min(min, neg);
    }
  }
  return niceScale(min, max);
}

const PAD = { l: 44, r: 8, t: 8, b: 28 };

export function BarChart({ labels, series, variant, xLabel, yLabel, height = 240 }: XYProps) {
  const h = Math.max(120, Math.min(600, height));
  const stacked = variant === 'stacked';
  const { lo, hi, step } = axisValues(series, stacked, labels);
  const W = 600 - PAD.l - PAD.r;
  const H = h - PAD.t - PAD.b;
  const y = (v: number) => PAD.t + H - ((v - lo) / (hi - lo)) * H;
  const band = W / Math.max(1, labels.length);
  const inner = band * 0.7;
  const bw = stacked ? inner : inner / Math.max(1, series.length);
  const ticks = Array.from({ length: Math.round((hi - lo) / step) + 1 }, (_, i) => lo + i * step);
  return (
    <Frame label={summary('Bar chart', labels, series)} legend={series.map((s) => s.category)} height={h}>
      {ticks.map((t) => (
        <g key={t}>
          <line x1={PAD.l} x2={600 - PAD.r} y1={y(t)} y2={y(t)} stroke="currentColor" strokeOpacity={0.15} />
          <text x={PAD.l - 4} y={y(t) + 3} textAnchor="end" fontSize={10} fill="currentColor">{fmt(t)}</text>
        </g>
      ))}
      {labels.map((l, i) => {
        let pos = 0;
        let neg = 0;
        return (
          <g key={i}>
            {series.map((s, k) => {
              const v = s.values[i];
              if (v == null) return null;
              let from = 0;
              if (stacked) {
                from = v >= 0 ? pos : neg;
                v >= 0 ? (pos += v) : (neg += v);
              }
              const x = PAD.l + i * band + (band - inner) / 2 + (stacked ? 0 : k * bw);
              const y0 = y(from);
              const y1 = y(from + v);
              return <rect key={k} x={x} width={Math.max(1, bw - 1)} y={Math.min(y0, y1)} height={Math.max(0.5, Math.abs(y1 - y0))} fill={color(k)} rx={1.5}><title>{`${l}, ${s.category}: ${v}`}</title></rect>;
            })}
            {labels.length <= 24 ? <text x={PAD.l + i * band + band / 2} y={h - PAD.b + 14} textAnchor="middle" fontSize={10} fill="currentColor">{l.length > 14 ? `${l.slice(0, 13)}…` : l}</text> : null}
          </g>
        );
      })}
      <AxisTitles xLabel={xLabel} yLabel={yLabel} h={h} />
    </Frame>
  );
}

function AxisTitles({ xLabel, yLabel, h }: { xLabel?: string | undefined; yLabel?: string | undefined; h: number }) {
  return (
    <>
      {xLabel ? <text x={PAD.l + (600 - PAD.l - PAD.r) / 2} y={h - 2} textAnchor="middle" fontSize={10} fill="currentColor">{xLabel}</text> : null}
      {yLabel ? <text x={10} y={PAD.t + (h - PAD.t - PAD.b) / 2} textAnchor="middle" fontSize={10} fill="currentColor" transform={`rotate(-90 10 ${PAD.t + (h - PAD.t - PAD.b) / 2})`}>{yLabel}</text> : null}
    </>
  );
}

export function HorizontalBarChart({ labels, series, variant, xLabel, yLabel }: XYProps) {
  const stacked = variant === 'stacked';
  const { lo, hi } = axisValues(series, stacked, labels);
  // Rows and labels sized like BarChart's (UI-REVIEW O1): at least 120 units tall, labels of 12.
  const rowH = stacked ? 32 : Math.max(28, 12 * series.length + 12);
  const left = 140;
  const h = Math.min(4000, Math.max(120, labels.length * rowH + 28));
  const W = 600 - left - 12;
  const x = (v: number) => left + ((v - lo) / (hi - lo)) * W;
  const inner = rowH * 0.75;
  const bh = stacked ? inner : inner / Math.max(1, series.length);
  return (
    <Frame label={summary('Horizontal bar chart', labels, series)} legend={series.map((s) => s.category)} height={h}>
      {labels.map((l, i) => {
        let pos = 0;
        let neg = 0;
        return (
          <g key={i}>
            <text x={left - 6} y={i * rowH + rowH / 2 + 4} textAnchor="end" fontSize={12} fill="currentColor">{l.length > 20 ? `${l.slice(0, 19)}…` : l}</text>
            {series.map((s, k) => {
              const v = s.values[i];
              if (v == null) return null;
              let from = 0;
              if (stacked) {
                from = v >= 0 ? pos : neg;
                v >= 0 ? (pos += v) : (neg += v);
              }
              const yy = i * rowH + (rowH - inner) / 2 + (stacked ? 0 : k * bh);
              return <rect key={k} y={yy} height={Math.max(1, bh - 1)} x={Math.min(x(from), x(from + v))} width={Math.max(0.5, Math.abs(x(from + v) - x(from)))} fill={color(k)} rx={1.5}><title>{`${l}, ${s.category}: ${v}`}</title></rect>;
            })}
          </g>
        );
      })}
      <text x={left} y={h - 4} fontSize={10} fill="currentColor">{fmt(lo)}</text>
      <text x={600 - 12} y={h - 4} textAnchor="end" fontSize={10} fill="currentColor">{fmt(hi)}{xLabel ? ` ${xLabel}` : ''}</text>
      {yLabel ? <title>{yLabel}</title> : null}
    </Frame>
  );
}

/** Path through points; `natural` is a Catmull-Rom spline, `step` a step-after line. */
function linePath(pts: [number, number][], variant: string | undefined): string {
  if (!pts.length) return '';
  if (variant === 'step') return pts.map(([px, py], i) => (i ? `H${px}V${py}` : `M${px},${py}`)).join('');
  if (variant !== 'natural' || pts.length < 3) return pts.map(([px, py], i) => `${i ? 'L' : 'M'}${px},${py}`).join('');
  let d = `M${pts[0]![0]},${pts[0]![1]}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[i - 1] ?? pts[i]!;
    const p1 = pts[i]!;
    const p2 = pts[i + 1]!;
    const p3 = pts[i + 2] ?? p2;
    d += `C${p1[0] + (p2[0] - p0[0]) / 6},${p1[1] + (p2[1] - p0[1]) / 6} ${p2[0] - (p3[0] - p1[0]) / 6},${p2[1] - (p3[1] - p1[1]) / 6} ${p2[0]},${p2[1]}`;
  }
  return d;
}

export function LineChart({ labels, series, variant, xLabel, yLabel, height = 240, area = false }: XYProps & { area?: boolean }) {
  const h = Math.max(120, Math.min(600, height));
  const { lo, hi, step } = axisValues(series, false, labels);
  const W = 600 - PAD.l - PAD.r;
  const H = h - PAD.t - PAD.b;
  const y = (v: number) => PAD.t + H - ((v - lo) / (hi - lo)) * H;
  const x = (i: number) => PAD.l + (labels.length <= 1 ? W / 2 : (i / (labels.length - 1)) * W);
  const ticks = Array.from({ length: Math.round((hi - lo) / step) + 1 }, (_, i) => lo + i * step);
  const every = Math.max(1, Math.ceil(labels.length / 12));
  return (
    <Frame label={summary(area ? 'Area chart' : 'Line chart', labels, series)} legend={series.map((s) => s.category)} height={h}>
      {ticks.map((t) => (
        <g key={t}>
          <line x1={PAD.l} x2={600 - PAD.r} y1={y(t)} y2={y(t)} stroke="currentColor" strokeOpacity={0.15} />
          <text x={PAD.l - 4} y={y(t) + 3} textAnchor="end" fontSize={10} fill="currentColor">{fmt(t)}</text>
        </g>
      ))}
      {labels.map((l, i) => (i % every === 0 ? <text key={i} x={x(i)} y={h - PAD.b + 14} textAnchor="middle" fontSize={10} fill="currentColor">{l.length > 12 ? `${l.slice(0, 11)}…` : l}</text> : null))}
      {series.map((s, k) => {
        // A null value breaks the line into runs.
        const runs: [number, number][][] = [[]];
        s.values.slice(0, labels.length).forEach((v, i) => (v == null ? runs.push([]) : runs[runs.length - 1]!.push([x(i), y(v)])));
        return (
          <g key={k}>
            {runs.filter((r) => r.length).map((r, j) => (
              <g key={j}>
                {area ? <path d={`${linePath(r, variant)}L${r[r.length - 1]![0]},${y(Math.max(lo, 0))}L${r[0]![0]},${y(Math.max(lo, 0))}Z`} fill={color(k)} fillOpacity={0.18} /> : null}
                <path d={linePath(r, variant)} fill="none" stroke={color(k)} strokeWidth={2} />
                {r.length < 60 ? r.map(([px, py], n) => <circle key={n} cx={px} cy={py} r={2.5} fill={color(k)} />) : null}
              </g>
            ))}
          </g>
        );
      })}
      <AxisTitles xLabel={xLabel} yLabel={yLabel} h={h} />
    </Frame>
  );
}

export function PieChart({ labels, values, variant, appearance }: { labels: string[]; values: (number | null)[]; variant?: string | undefined; appearance?: string | undefined }) {
  const items = labels.map((l, i) => ({ l, v: Math.max(0, values[i] ?? 0) })).filter((x) => x.v > 0);
  const total = items.reduce((a, b) => a + b.v, 0);
  const semi = appearance === 'semiCircular';
  const sweep = semi ? Math.PI : 2 * Math.PI;
  const start = semi ? Math.PI : -Math.PI / 2;
  const cx = 300;
  const cy = semi ? 170 : 110;
  const R = semi ? 150 : 100;
  const r = variant === 'donut' ? R * 0.58 : 0;
  let a = start;
  const arc = (a0: number, a1: number) => {
    const large = a1 - a0 > Math.PI ? 1 : 0;
    const p = (ang: number, rad: number) => `${cx + rad * Math.cos(ang)},${cy + rad * Math.sin(ang)}`;
    if (a1 - a0 >= 2 * Math.PI - 1e-6) a1 = a0 + 2 * Math.PI - 1e-4;
    return r ? `M${p(a0, R)}A${R},${R} 0 ${large} 1 ${p(a1, R)}L${p(a1, r)}A${r},${r} 0 ${large} 0 ${p(a0, r)}Z` : `M${cx},${cy}L${p(a0, R)}A${R},${R} 0 ${large} 1 ${p(a1, R)}Z`;
  };
  return (
    <Frame label={`Pie chart: ${items.map((x) => `${x.l} ${x.v}`).join(', ')}`} legend={items.length > 1 ? items.map((x) => `${x.l} (${total ? Math.round((x.v / total) * 100) : 0}%)`) : []} height={semi ? 190 : 220}>
      <g>
        {total
          ? items.map((x, i) => {
              const a0 = a;
              a += (x.v / total) * sweep;
              return <path key={i} d={arc(a0, a)} fill={color(i)} stroke="var(--background)" strokeWidth={1}><title>{`${x.l}: ${x.v}`}</title></path>;
            })
          : null}
      </g>
    </Frame>
  );
}

export function RadarChart({ labels, series }: { labels: string[]; series: SeriesData[] }) {
  const n = labels.length;
  const max = Math.max(1, ...series.flatMap((s) => s.values.map((v) => v ?? 0)));
  const cx = 300;
  const cy = 130;
  const R = 105;
  const pt = (i: number, f: number): [number, number] => {
    const ang = -Math.PI / 2 + (i / Math.max(1, n)) * 2 * Math.PI;
    return [cx + R * f * Math.cos(ang), cy + R * f * Math.sin(ang)];
  };
  return (
    <Frame label={summary('Radar chart', labels, series)} legend={series.map((s) => s.category)} height={260}>
      {[0.25, 0.5, 0.75, 1].map((f) => <polygon key={f} points={labels.map((_, i) => pt(i, f).join(',')).join(' ')} fill="none" stroke="currentColor" strokeOpacity={0.15} />)}
      {labels.map((l, i) => {
        const [lx, ly] = pt(i, 1.15);
        return <text key={i} x={lx} y={ly + 3} textAnchor={lx < cx - 5 ? 'end' : lx > cx + 5 ? 'start' : 'middle'} fontSize={10} fill="currentColor">{l.length > 16 ? `${l.slice(0, 15)}…` : l}</text>;
      })}
      {series.map((s, k) => (
        <polygon key={k} points={labels.map((_, i) => pt(i, Math.max(0, (s.values[i] ?? 0) / max)).join(',')).join(' ')} fill={color(k)} fillOpacity={0.2} stroke={color(k)} strokeWidth={2} />
      ))}
    </Frame>
  );
}
