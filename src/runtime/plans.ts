// The plans agents share through docker-agent's `plan` toolset (1.2 M4), read-only: what
// `docker-agent plans list|get --json` prints (schema_version "1", checked with v1.168.1).

export interface PlanSummary {
  name: string;
  title: string;
  /** Set by the agents or `plans status` (for example "in_progress"); absent when never set. */
  status: string | null;
  version: number;
  updatedAt: string;
  scope: string;
}

export interface Plan extends PlanSummary {
  content: string;
}

/** A failed list or read: docker-agent's error code ("not_found", ...) or "timeout" in `reason`. */
export interface PlanError {
  reason: string | null;
  message: string;
}

function parseJson(text: string, what: string): Record<string, unknown> {
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    throw new Error(`docker-agent plans ${what} did not print JSON`);
  }
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error(`docker-agent plans ${what} printed an unexpected answer`);
  const o = v as Record<string, unknown>;
  if (o.schema_version !== '1') throw new Error(`docker-agent plans ${what}: unknown schema version ${JSON.stringify(o.schema_version)}`);
  return o;
}

function summary(v: unknown): PlanSummary | null {
  if (!v || typeof v !== 'object') return null;
  const o = v as Record<string, unknown>;
  if (typeof o.name !== 'string' || !o.name) return null;
  return {
    name: o.name,
    title: typeof o.title === 'string' ? o.title : '',
    status: typeof o.status === 'string' && o.status ? o.status : null,
    version: typeof o.version === 'number' ? o.version : 0,
    updatedAt: typeof o.updated_at === 'string' ? o.updated_at : '',
    scope: typeof o.scope === 'string' ? o.scope : '',
  };
}

/** `plans list --json`; entries without a name are left out. */
export function parsePlanList(text: string): PlanSummary[] {
  const o = parseJson(text, 'list');
  if (!Array.isArray(o.plans)) throw new Error('docker-agent plans list printed no list');
  return o.plans.map(summary).filter((p): p is PlanSummary => p !== null);
}

/** `plans get --json`. */
export function parsePlan(text: string): Plan {
  const o = parseJson(text, 'get');
  const s = summary(o.plan);
  if (!s) throw new Error('docker-agent plans get printed no plan');
  const content = (o.plan as { content?: unknown }).content;
  return { ...s, content: typeof content === 'string' ? content : '' };
}

/** What the page says for a failed list or read. */
export function planErrorText(e: PlanError): string {
  if (e.reason === 'not_found') return `Not found: ${e.message}. It may have been deleted; refresh the list.`;
  if (e.reason === 'timeout') return 'docker-agent did not answer within 30 s. Try again.';
  return e.message;
}
