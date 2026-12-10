// Roadmap 0.5 milestone 2: provider ids, adding, editing and removing providers, key lines.
import { describe, expect, test } from 'vitest';
import {
  customIdFromLabel, customIdProblem, customKeyVar, providerRemoved, removeProvider, saveProviderDraft, type ProviderSettings,
} from '../src/runtime/providers.ts';
import { envNames, removeEnvLine, setEnvLine } from '../src/runtime/secrets.ts';

const local = { id: 'local', kind: 'custom' as const, label: 'Local', baseUrl: 'http://h/v1', keyVar: 'DOCKER_AGENT_DESKTOP_KEY_LOCAL' };
const base: ProviderSettings = { providers: [local], defaultModel: 'local/brain' };

describe('custom endpoint ids', () => {
  test('made from the label: lower case, [a-z0-9-], -2 when taken', () => {
    expect(customIdFromLabel('My Box (GPU)', [])).toBe('my-box-gpu');
    expect(customIdFromLabel('Local', ['local'])).toBe('local-2');
    expect(customIdFromLabel('Local', ['local', 'local-2'])).toBe('local-3');
    expect(customIdFromLabel('!!!', [])).toBe('endpoint');
    expect(customIdFromLabel('x'.repeat(80), []).length).toBeLessThanOrEqual(40);
  });
  test('a catalog name or "environment" is refused, also as a label', () => {
    expect(customIdProblem('anthropic', [])).toMatch(/catalog provider/);
    expect(customIdProblem('ollama', [])).toMatch(/catalog provider/);
    expect(customIdProblem('environment', [])).toMatch(/reserved/);
    expect(customIdProblem('local', ['local'])).toMatch(/exists already/);
    expect(customIdProblem('-x', [])).not.toBeNull();
    expect(customIdFromLabel('OpenAI', [])).toBe('openai-2');
    expect(customIdFromLabel('Environment', [])).toBe('environment-2');
  });
  test('key variable DOCKER_AGENT_DESKTOP_KEY_<ID>', () => {
    expect(customKeyVar('my-box-2')).toBe('DOCKER_AGENT_DESKTOP_KEY_MY_BOX_2');
  });
});

describe('saveProviderDraft', () => {
  test('first provider: the default model is required and gets the id prefix', () => {
    const empty = { providers: [], defaultModel: null };
    expect(saveProviderDraft(empty, null, { kind: 'custom', label: 'Local', baseUrl: 'http://h/v1' }, '', '')).toEqual({ error: 'Enter the default model.' });
    const r = saveProviderDraft(empty, null, { kind: 'custom', label: 'Local', baseUrl: 'http://h/v1' }, 'sk-1', 'brain');
    expect(r).toEqual({ next: { providers: [local], defaultModel: 'local/brain' }, keys: { set: [{ name: 'DOCKER_AGENT_DESKTOP_KEY_LOCAL', value: 'sk-1' }], remove: [] } });
    const e = saveProviderDraft(empty, null, { kind: 'environment' }, '', '');
    expect(e).toEqual({ next: { providers: [{ id: 'environment', kind: 'environment' }], defaultModel: null }, keys: { set: [], remove: [] } });
  });
  test('a second custom endpoint with the same label gets a new id; no key, no key variable', () => {
    const r = saveProviderDraft(base, null, { kind: 'custom', label: 'Local', baseUrl: 'http://other:1/v1' }, '', '');
    if ('error' in r) throw new Error(r.error);
    expect(r.next.providers[1]).toEqual({ id: 'local-2', kind: 'custom', label: 'Local', baseUrl: 'http://other:1/v1', keyVar: null });
    expect(r.next.defaultModel).toBe('local/brain');
  });
  test('a catalog provider uses its catalog key variable; a duplicate is refused', () => {
    const r = saveProviderDraft(base, null, { kind: 'catalog', name: 'anthropic' }, 'sk-ant', '');
    if ('error' in r) throw new Error(r.error);
    expect(r.next.providers[1]).toEqual({ id: 'anthropic', kind: 'catalog', keyVar: 'ANTHROPIC_API_KEY' });
    expect(r.keys.set).toEqual([{ name: 'ANTHROPIC_API_KEY', value: 'sk-ant' }]);
    expect(saveProviderDraft(r.next, null, { kind: 'catalog', name: 'anthropic' }, '', '')).toEqual({ error: 'anthropic is in the list already.' });
  });
  test('editing keeps the id even when the label changes; an empty key keeps the saved one', () => {
    const r = saveProviderDraft(base, 'local', { kind: 'custom', label: 'Renamed', baseUrl: 'http://new/v1' }, '', '');
    if ('error' in r) throw new Error(r.error);
    expect(r.next.providers).toEqual([{ ...local, label: 'Renamed', baseUrl: 'http://new/v1' }]);
    expect(r.keys).toEqual({ set: [], remove: [] });
  });
  test('a bad URL is refused', () => {
    expect(saveProviderDraft(base, null, { kind: 'custom', label: 'X', baseUrl: 'ftp://h' }, '', '')).toHaveProperty('error');
    expect(saveProviderDraft(base, null, { kind: 'custom', label: 'X', baseUrl: 'http://u:p@h/v1' }, '', '')).toHaveProperty('error');
  });
});

describe('removeProvider', () => {
  const two: ProviderSettings = {
    providers: [local, { id: 'b', kind: 'custom', label: 'B', baseUrl: 'http://b/v1', keyVar: 'DOCKER_AGENT_DESKTOP_KEY_B' }, { id: 'anthropic', kind: 'catalog', keyVar: 'ANTHROPIC_API_KEY' }],
    defaultModel: 'local/brain',
  };
  test("removes the provider and its key line", () => {
    expect(removeProvider(two, 'b')).toEqual({ next: { providers: [two.providers[0], two.providers[2]], defaultModel: 'local/brain' }, keys: { set: [], remove: ['DOCKER_AGENT_DESKTOP_KEY_B'] } });
    expect(removeProvider(two, 'anthropic')).toMatchObject({ keys: { remove: ['ANTHROPIC_API_KEY'] } });
  });
  test("the default model's provider and the last provider are not removed", () => {
    expect(removeProvider(two, 'local')).toEqual({ error: 'The default model uses this provider. Choose another default model first.' });
    expect(removeProvider(base, 'local')).toHaveProperty('error');
  });
  test('the key line goes from .env; other lines stay', () => {
    const env = setEnvLine(setEnvLine('# comment\nOTHER=1\n', 'DOCKER_AGENT_DESKTOP_KEY_B', 'sk-b'), 'DOCKER_AGENT_DESKTOP_KEY_LOCAL', 'sk-l');
    const after = removeEnvLine(env, 'DOCKER_AGENT_DESKTOP_KEY_B');
    expect(after).toBe('# comment\nOTHER=1\nDOCKER_AGENT_DESKTOP_KEY_LOCAL=sk-l\n');
    expect([...envNames(after)]).toEqual(['OTHER', 'DOCKER_AGENT_DESKTOP_KEY_LOCAL']);
    expect(removeEnvLine('DOCKER_AGENT_DESKTOP_KEY_B=x\n', 'DOCKER_AGENT_DESKTOP_KEY_B')).toBe('');
  });
  test('a chat ref of a removed provider is marked', () => {
    const r = removeProvider(two, 'b');
    if ('error' in r) throw new Error(r.error);
    expect(providerRemoved('b/m2', r.next)).toBe(true);
    expect(providerRemoved('local/x', r.next)).toBe(false);
    // With the environment in the list a catalog ref may still work.
    expect(providerRemoved('openai/gpt', { providers: [{ id: 'environment', kind: 'environment' }], defaultModel: null })).toBe(false);
  });
});
