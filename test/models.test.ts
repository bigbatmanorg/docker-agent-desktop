import { describe, expect, test } from 'vitest';
import { parseChats, patchChats } from '../src/runtime/chats.ts';
import { defaultModelName, defaultModelRef, modelRefFromInput, sessionPolicy } from '../src/runtime/models.ts';

describe('chats.json', () => {
  test('reads the v0.2 string form and the new object form', () => {
    expect(parseChats('{"a":"assistant","b":{"agent":"team","model":"endpoint/x"},"c":{"agent":"","model":null},"d":3}')).toEqual({
      a: { agent: 'assistant', model: null }, b: { agent: 'team', model: 'endpoint/x' },
    });
  });
  test('patches keep the other field and other chats', () => {
    const c = { a: { agent: 'assistant', model: null }, b: { agent: 'team', model: null } };
    expect(patchChats(c, 'a', { model: 'endpoint/m' })).toEqual({ a: { agent: 'assistant', model: 'endpoint/m' }, b: { agent: 'team', model: null } });
    expect(patchChats(c, 'z', { model: 'endpoint/m' })).toEqual(c); // no agent: not recorded
    expect(patchChats(c, 'a', null)).toEqual({ b: { agent: 'team', model: null } });
  });
});

describe('model references', () => {
  const custom = { providers: [{ id: 'endpoint', kind: 'custom' as const, label: 'L', baseUrl: 'http://h/v1', keyVar: null }], defaultModel: 'endpoint/brain' };
  const catalog = { providers: [{ id: 'anthropic', kind: 'catalog' as const, keyVar: 'ANTHROPIC_API_KEY' }], defaultModel: 'anthropic/claude-sonnet-5' };
  const env = { providers: [{ id: 'environment' as const, kind: 'environment' as const }], defaultModel: null };
  test('default reference from settings', () => {
    expect(defaultModelRef(custom)).toBe('endpoint/brain');
    expect(defaultModelRef(catalog)).toBe('anthropic/claude-sonnet-5');
    expect(defaultModelRef(env)).toBeNull();
    expect(defaultModelName(custom)).toBe('brain');
    expect(defaultModelName(env)).toBe('chosen by docker-agent');
  });
  test("typed names get the default's provider prefix; full references stay; junk is refused", () => {
    expect(modelRefFromInput(' evilbrain ', custom)).toBe('endpoint/evilbrain');
    expect(modelRefFromInput('claude-opus-5', catalog)).toBe('anthropic/claude-opus-5');
    expect(modelRefFromInput('openai/gpt-5.6', custom)).toBe('openai/gpt-5.6');
    expect(modelRefFromInput('two words', custom)).toBeNull();
    expect(modelRefFromInput('x', env)).toBeNull();
    expect(modelRefFromInput('m', { providers: [env.providers[0]!, ...custom.providers], defaultModel: null })).toBe('endpoint/m');
  });
});

describe('sessionPolicy', () => {
  test('unset, legacy auto-approve, current and legacy values', () => {
    expect(sessionPolicy({})).toBe('');
    expect(sessionPolicy({ tools_approved: true })).toBe('autonomous');
    expect(sessionPolicy({ safety_policy: 'balanced', tools_approved: true })).toBe('balanced');
    expect(sessionPolicy({ safety_policy: 'unsafe' })).toBe('autonomous');
    expect(sessionPolicy({ safety_policy: 'safer' })).toBe('balanced');
    expect(sessionPolicy({ safety_policy: 'weird' })).toBe('strict');
  });
});
