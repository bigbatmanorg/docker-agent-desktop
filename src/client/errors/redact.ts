// Ported from packages/agent-client/src/errors/redact.ts (old project, MIT).
// Secret redaction for logs, errors, raw-event inspector and support bundles.
// Conservative: redacts values of secret-looking keys in JSON and common token
// shapes in free text. Redaction is lossy by design; raw secrets never leave.

const SECRET_KEY = /(^|[_-])(api[_-]?key|token|secret|password|passwd|authorization|auth|bearer|credential|private[_-]?key|access[_-]?key|session[_-]?key|cookie|client[_-]?secret)$/i;

/** Additive: upper-case environment-style names containing a secret word anywhere (MY_SECRET_VALUE). */
const SECRET_ENV_KEY = /^(?![A-Z0-9_]*(?:_COUNT|_LIMIT|TOKENS|MAX_))[A-Z0-9_]*(SECRET|PASSWORD|PASSWD|CREDENTIAL|API_KEY|TOKEN)[A-Z0-9_]*$/;

const TEXT_PATTERNS: [RegExp, string][] = [
  [/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/g, '$1 [REDACTED]'],
  [/\bsk-[A-Za-z0-9_-]{8,}\b/g, 'sk-[REDACTED]'],
  [/\b(ghp|gho|ghu|ghs|ghr|github_pat)_[A-Za-z0-9_]{16,}\b/g, '$1_[REDACTED]'],
  [/\bAKIA[0-9A-Z]{16}\b/g, 'AKIA[REDACTED]'],
  [/\bxox[abprs]-[A-Za-z0-9-]{10,}\b/g, 'xox?-[REDACTED]'],
  [/\b(eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})\b/g, '[REDACTED-JWT]'],
  // --- additive patterns (Phase 5 diagnostics / support bundle) ---------------
  // PEM private key blocks.
  [/-----BEGIN ([A-Z0-9 ]*)PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/g, '[REDACTED-PRIVATE-KEY]'],
  // Credentials embedded in URLs (scheme://user:pass@host, scheme://token@host).
  [/\b([a-z][a-z0-9+.-]*:\/\/)[^\s/@:"'<>]+(?::[^\s/@"'<>]*)?@/gi, '$1[REDACTED]@'],
  // Authorization-style header values with any scheme (must precede the generic key=value rule,
  // which would otherwise only consume the scheme word, e.g. "Authorization: Token <secret>").
  [/(\b(?:proxy-)?authorization"?\s*[:=]\s*"?)(?:[A-Za-z][A-Za-z0-9-]*\s+)?[^\s"',}]+/gi, '$1[REDACTED]'],
  [/(\b(?:set-)?cookie\s*:\s*)[^\r\n]+/gi, '$1[REDACTED]'],
  [/(\b(?:x-api-key|api-key|x-auth-token|x-goog-api-key)"?\s*:\s*"?)[^\s"',}]+/gi, '$1[REDACTED]'],
  // CLI flags carrying secrets: --api-key VALUE, --auth-token=VALUE, --password VALUE.
  [/(--[a-z0-9-]*(?:key|token|secret|password)(?:=|\s+))(?!-)[^\s"']+/gi, '$1[REDACTED]'],
  // Environment-style assignments of secret-named variables (FOO_API_KEY=…, MY_SECRET_VALUE=…).
  [/\b([A-Z0-9_]*(?:KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|AUTH|COOKIE)S?[A-Z0-9_]*=)("[^"]*"|'[^']*'|[^\s"',;&]+)/g, '$1[REDACTED]'],
  // Well-known token shapes not covered above.
  [/\bAIza[0-9A-Za-z_-]{35}\b/g, 'AIza[REDACTED]'],
  [/\bhf_[A-Za-z0-9]{30,}\b/g, 'hf_[REDACTED]'],
  [/\bglpat-[A-Za-z0-9_-]{20,}\b/g, 'glpat-[REDACTED]'],
  [/\b(sk|rk|pk)_(live|test)_[A-Za-z0-9]{10,}\b/g, '$1_$2_[REDACTED]'],
  [/\bnpm_[A-Za-z0-9]{30,}\b/g, 'npm_[REDACTED]'],
  [/\bdckr_(pat|oat)_[A-Za-z0-9_-]{16,}\b/g, 'dckr_$1_[REDACTED]'],
  // --- end additive patterns -------------------------------------------------
  [/("?(?:api[_-]?key|token|secret|password|authorization|client_secret)"?\s*[:=]\s*"?)([^"\s,}]{4,})/gi, '$1[REDACTED]'],
  [/([?&](?:access_token|token|key|api_key|code|state|client_secret)=)[^&\s"]+/gi, '$1[REDACTED]'],
];

export function redactText(s: string): string {
  let out = s;
  for (const [re, rep] of TEXT_PATTERNS) out = out.replace(re, rep);
  return out;
}

/** Deep-redact a JSON-compatible value. Strings are passed through `redactText`. */
export function redactValue(v: unknown, depth = 0): unknown {
  if (depth > 64) return '[TRUNCATED-DEPTH]';
  if (typeof v === 'string') return redactText(v);
  if (Array.isArray(v)) return v.map((x) => redactValue(x, depth + 1));
  if (v && typeof v === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
      out[k] = (SECRET_KEY.test(k) || (SECRET_ENV_KEY.test(k) && typeof val === 'string')) && val !== null && val !== '' && typeof val !== 'boolean' ? '[REDACTED]' : redactValue(val, depth + 1);
    }
    return out;
  }
  return v;
}

/** Redact a string that may be JSON. */
export function redact(s: string): string {
  try {
    return JSON.stringify(redactValue(JSON.parse(s)));
  } catch {
    return redactText(s);
  }
}

/** Environment variables that must never be shown or exported. */
export function isSecretEnvName(name: string): boolean {
  return /(KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|AUTH|COOKIE|SESSION)/i.test(name);
}
