// Update check and update start, the window's side (docs/DISTRIBUTION-PLAN.md). The helper does the
// network and the installer start (bridge/update.go); this module decides when, compares versions
// and reads the installer's log. Pure, so it is unit-tested (test/updates.test.ts).

/** <DOCKER_AGENT_DESKTOP_HOME>/update-check.json, written by the helper. */
export interface UpdateState {
  checkedAt: string;
  latest: string | null;
  url: string | null;
  notes: string;
  lastError: string | null;
  by: string | null;
}

export const UPDATE_STATE_FILE = 'update-check.json';
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

export function parseUpdateState(v: unknown): UpdateState | null {
  if (typeof v === 'string') {
    try {
      v = JSON.parse(v);
    } catch {
      return null;
    }
  }
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  if (o.schema !== undefined && o.schema !== 1) return null;
  if (typeof o.checkedAt !== 'string' || Number.isNaN(Date.parse(o.checkedAt))) return null;
  const str = (x: unknown) => (typeof x === 'string' && x ? x : null);
  return {
    checkedAt: o.checkedAt,
    latest: str(o.latest) && parseVersion(o.latest as string) ? (o.latest as string) : null,
    url: str(o.url),
    notes: typeof o.notes === 'string' ? o.notes : '',
    lastError: str(o.lastError),
    by: str(o.by),
  };
}

type Parsed = { nums: [number, number, number]; pre: string[] };

function parseVersion(v: string): Parsed | null {
  const m = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(v);
  if (!m) return null;
  return { nums: [Number(m[1]), Number(m[2]), Number(m[3])], pre: m[4] ? m[4].split('.') : [] };
}

/** Semantic version order: -1, 0 or 1. A pre-release is lower than its release. Invalid → null. */
export function compareVersions(a: string, b: string): -1 | 0 | 1 | null {
  const x = parseVersion(a);
  const y = parseVersion(b);
  if (!x || !y) return null;
  for (let i = 0; i < 3; i++) if (x.nums[i] !== y.nums[i]) return x.nums[i] < y.nums[i] ? -1 : 1;
  if (!x.pre.length || !y.pre.length) return x.pre.length === y.pre.length ? 0 : x.pre.length ? -1 : 1;
  for (let i = 0; i < Math.max(x.pre.length, y.pre.length); i++) {
    const p = x.pre[i];
    const q = y.pre[i];
    if (p === undefined) return -1;
    if (q === undefined) return 1;
    if (p === q) continue;
    const pn = /^\d+$/.test(p);
    const qn = /^\d+$/.test(q);
    if (pn && qn) return Number(p) < Number(q) ? -1 : 1;
    if (pn !== qn) return pn ? -1 : 1;
    return p < q ? -1 : 1;
  }
  return 0;
}

export interface AvailableUpdate { version: string; url: string | null; notes: string }

/** The release to offer: newer than this app and not skipped. */
export function availableUpdate(state: UpdateState | null, current: string, skip: string | null): AvailableUpdate | null {
  if (!state?.latest || state.latest === skip) return null;
  return compareVersions(state.latest, current) === 1 ? { version: state.latest, url: state.url, notes: state.notes } : null;
}

/**
 * What the window does at start: with the check off nothing; with the background service on it
 * only reads the service's result, unless no check ran in the last day (no folder service started,
 * so nobody checked); without the service it checks.
 */
export function startupAction(opts: { check: boolean; managed: boolean; state: UpdateState | null; now: number }): 'none' | 'read' | 'check' {
  if (!opts.check) return 'none';
  if (!opts.managed) return 'check';
  const t = opts.state ? Date.parse(opts.state.checkedAt) : NaN;
  // A failed check (offline at login, rate limit) is tried again after an hour, as the service does.
  const interval = opts.state?.lastError ? HOUR_MS : DAY_MS;
  return Number.isFinite(t) && opts.now - t < interval && t <= opts.now + 60_000 ? 'read' : 'check';
}

/** The installer the app was installed with: install.sh / install.ps1 beside the executable. */
export function installerPath(appDir: string, windows: boolean): string {
  const sep = windows ? '\\' : '/';
  return `${appDir.replace(/[\\/]+$/, '')}${sep}${windows ? 'install.ps1' : 'install.sh'}`;
}

export type InstallerProgress =
  | { phase: 'working'; message: string }
  | { phase: 'ready'; message: string }
  | { phase: 'failed'; message: string }
  | { phase: 'done'; message: string };

/** Where the installer is, from its log (updates/update.log): the last ERROR, READY or DONE line wins. */
export function installerProgress(log: string): InstallerProgress {
  const lines = log.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i--) {
    const l = lines[i];
    if (l.startsWith('ERROR: ')) return { phase: 'failed', message: l.slice(7) };
    const m = /^Docker Agent installer: (READY|DONE): (.*)$/.exec(l);
    if (m) return { phase: m[1] === 'READY' ? 'ready' : 'done', message: m[2] };
  }
  const last = lines.at(-1)?.replace(/^Docker Agent installer: /, '') ?? 'Starting the installer…';
  return { phase: 'working', message: last };
}
