// Ported from packages/agent-client/src/errors/index.ts (old project, MIT).
// Discriminated client error categories (spec 03 "Errors"). Every failure the
// UI sees is one of these; nothing is swallowed silently.

import { PlatformError } from '../transport.ts';
import { redact, redactValue } from './redact.ts';

export { isSecretEnvName, redact, redactText, redactValue } from './redact.ts';

export type ErrorCategory =
  | 'unavailable'
  | 'unauthorized'
  | 'permission_denied'
  | 'not_found'
  | 'validation'
  | 'conflict'
  | 'rate_limited'
  | 'timeout'
  | 'transport'
  | 'protocol'
  | 'process_failure'
  | 'unsupported'
  | 'cancelled'
  | 'too_large'
  | 'unknown';

/** Which layer failed; shown to the user so they can tell where to look (spec 04 Settings). */
export type FailureDomain = 'application' | 'transport' | 'runtime' | 'provider' | 'tool' | 'os';

export class AgentClientError extends Error {
  readonly category: ErrorCategory;
  readonly domain: FailureDomain;
  readonly status: number | null;
  readonly exitCode: number | null;
  readonly retryable: boolean;
  /** Redacted, bounded diagnostic detail safe to display and export. */
  readonly detail: Record<string, unknown>;
  readonly operation: string;

  constructor(init: {
    category: ErrorCategory;
    domain: FailureDomain;
    message: string;
    operation: string;
    status?: number | null;
    exitCode?: number | null;
    retryable?: boolean;
    detail?: Record<string, unknown>;
    cause?: unknown;
  }) {
    super(redact(init.message).slice(0, 2000), init.cause !== undefined ? { cause: init.cause } : undefined);
    this.name = 'AgentClientError';
    this.category = init.category;
    this.domain = init.domain;
    this.status = init.status ?? null;
    this.exitCode = init.exitCode ?? null;
    this.retryable = init.retryable ?? false;
    this.operation = init.operation;
    const safe = redactValue(init.detail ?? {}) as Record<string, unknown>;
    const text = JSON.stringify(safe);
    this.detail = text.length <= 8000 ? safe : { truncated: true, preview: text.slice(0, 8000) };
  }
}

/** Thrown for operations the pinned runtime does not expose. Never simulated. */
export class UnsupportedError extends AgentClientError {
  constructor(operation: string, reason: string) {
    super({ category: 'unsupported', domain: 'runtime', message: `${operation} is not supported: ${reason}`, operation, detail: { reason } });
    this.name = 'UnsupportedError';
  }
}

export function categoryForStatus(status: number): ErrorCategory {
  if (status === 400 || status === 413 || status === 415) return status === 413 ? 'too_large' : 'validation';
  if (status === 401) return 'unauthorized';
  if (status === 403) return 'permission_denied';
  if (status === 404) return 'not_found';
  if (status === 409) return 'conflict';
  if (status === 422) return 'unsupported';
  if (status === 429) return 'rate_limited';
  if (status === 502 || status === 503) return 'unavailable';
  if (status === 504) return 'timeout';
  return 'unknown';
}

/** Parse docker-agent's error bodies: echo `{"message": ...}` or api.ErrorResponse `{code, message}`. */
export function errorFromResponse(operation: string, status: number, bodyText: string, headers: Record<string, string> = {}): AgentClientError {
  let message = bodyText.trim();
  let code: string | undefined;
  try {
    const j = JSON.parse(bodyText) as { message?: unknown; code?: unknown };
    if (typeof j.message === 'string') message = j.message;
    if (typeof j.code === 'string') code = j.code;
  } catch {
    // non-JSON body
  }
  const category = categoryForStatus(status);
  const retryAfter = headers['retry-after'];
  return new AgentClientError({
    category,
    domain: status === 502 ? 'provider' : 'runtime',
    message: message || `HTTP ${status}`,
    operation,
    status,
    retryable: status === 429 || status === 503,
    detail: { status, ...(code ? { code } : {}), ...(retryAfter ? { retryAfter } : {}) },
  });
}

export function fromPlatformError(operation: string, e: unknown): AgentClientError {
  if (e instanceof AgentClientError) return e;
  if (e instanceof PlatformError) {
    const map: Record<string, ErrorCategory> = {
      unavailable: 'unavailable',
      connect_failed: 'unavailable',
      timeout: 'timeout',
      cancelled: 'cancelled',
      too_large: 'too_large',
      protocol: 'protocol',
      permission_denied: 'permission_denied',
      not_found: 'not_found',
      invalid_argument: 'validation',
      process_failed: 'process_failure',
      io: 'transport',
      unsupported: 'unsupported',
    };
    const category = map[e.code] ?? 'unknown';
    return new AgentClientError({
      category,
      domain: e.code === 'process_failed' ? 'os' : category === 'validation' ? 'application' : 'transport',
      message: e.message,
      operation,
      retryable: e.code === 'connect_failed' || e.code === 'timeout',
      detail: e.detail,
      cause: e,
    });
  }
  return new AgentClientError({ category: 'unknown', domain: 'application', message: e instanceof Error ? e.message : String(e), operation, cause: e });
}
