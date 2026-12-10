// Ported from packages/agent-client/test/errors.test.ts (old project, MIT).
import { describe, expect, it } from 'vitest';
import { AgentClientError, errorFromResponse, fromPlatformError, isSecretEnvName, redact, redactText } from '../src/client/errors/index.ts';
import { PlatformError } from '../src/client/transport.ts';

describe('redaction', () => {
  it('redacts tokens in text and secret keys in JSON', () => {
    expect(redactText('Authorization: Bearer abcdefghijklmnopqrstuvwxyz')).not.toContain('abcdefghijkl');
    expect(redactText('key sk-FAKEtestTOKEN0001 used')).toBe('key sk-[REDACTED] used');
    expect(redactText('https://x/cb?code=abc123&state=zzz999')).toBe('https://x/cb?code=[REDACTED]&state=[REDACTED]');
    expect(JSON.parse(redact(JSON.stringify({ api_key: 'v', nested: { password: 'p', ok: 'fine' }, token_count: 5 })))).toEqual({ api_key: '[REDACTED]', nested: { password: '[REDACTED]', ok: 'fine' }, token_count: 5 });
    expect(isSecretEnvName('OPENAI_API_KEY')).toBe(true);
    expect(isSecretEnvName('PATH')).toBe(false);
  });
  it('errors never carry secrets', () => {
    const e = errorFromResponse('op', 401, '{"message":"bad token sk-abcdefghijklmn"}');
    expect(e.category).toBe('unauthorized');
    expect(e.message).not.toContain('sk-abcdefghijklmn');
    const big = new AgentClientError({ category: 'unknown', domain: 'application', message: 'x', operation: 'o', detail: { blob: 'y'.repeat(20000) } });
    expect(JSON.stringify(big.detail).length).toBeLessThan(9000);
  });
  it('maps statuses and platform errors to categories', () => {
    expect(errorFromResponse('o', 409, '{"message":"busy"}').category).toBe('conflict');
    expect(errorFromResponse('o', 429, '', { 'retry-after': '1' })).toMatchObject({ category: 'rate_limited', retryable: true });
    expect(errorFromResponse('o', 422, 'x').category).toBe('unsupported');
    expect(fromPlatformError('o', new PlatformError('connect_failed', 'nope'))).toMatchObject({ category: 'unavailable', retryable: true, domain: 'transport' });
    expect(fromPlatformError('o', new PlatformError('cancelled', 'c')).category).toBe('cancelled');
  });
});
