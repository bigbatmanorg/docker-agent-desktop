import { describe, expect, test } from 'vitest';
import { isTrusted, parseNativeSelection, parseTrusted, resolveNativeSource, sha256Hex, withTrust, type NativeAlias } from '../src/runtime/native-source.ts';
const fs = (...paths: string[]) => ({ join: (...parts: string[]) => parts.join('/'), file: async (path: string) => paths.includes(path) });
const aliases = (...list: NativeAlias[]) => async () => list;
describe('native configuration discovery', () => {
  test('native filenames in documented precedence', async () => {
    const r = await resolveNativeSource('/p', { mode: 'auto' }, fs('/p/docker-agent.hcl', '/p/docker-agent.yml', '/p/docker-agent.yaml'));
    expect(r).toMatchObject({ file: '/p/docker-agent.yaml', origin: 'project' });
    expect(r.notes.join(' ')).toContain('docker-agent.yml, docker-agent.hcl');
    expect((await resolveNativeSource('/p', { mode: 'auto' }, fs('/p/docker-agent.hcl', '/p/docker-agent.yml'))).file).toBe('/p/docker-agent.yml');
    expect((await resolveNativeSource('/p', { mode: 'auto' }, fs('/p/docker-agent.hcl'))).file).toBe('/p/docker-agent.hcl');
  });
  test('agent.yaml and parent folders are not project configuration (as the CLI)', async () => {
    expect((await resolveNativeSource('/p/sub', { mode: 'auto' }, fs('/p/sub/agent.yaml', '/p/docker-agent.yaml'))).origin).toBe('bundled');
  });
  test('selected external file is not overridden or silently replaced', async () => {
    expect((await resolveNativeSource('/p', { mode: 'file', path: '/ext/custom.hcl' }, fs('/ext/custom.hcl', '/p/docker-agent.yaml'))).file).toBe('/ext/custom.hcl');
    await expect(resolveNativeSource('/p', { mode: 'file', path: '/missing.yaml' }, fs('/p/docker-agent.yaml'))).rejects.toThrow('Selected agent file not found');
  });
  test('explicit bundled mode and desktop global fallback', async () => {
    expect((await resolveNativeSource('/p', { mode: 'bundled' }, fs('/p/docker-agent.yaml'))).file).toBeNull();
    expect(await resolveNativeSource('/p', { mode: 'auto' }, fs('/global/default.yaml'), { globalDefaultFile: '/global/default.yaml' })).toMatchObject({ file: '/global/default.yaml', origin: 'desktop-default' });
    expect(parseNativeSelection({ mode: 'file', path: 'bad.txt' })).toEqual({ mode: 'auto' });
  });
  test('the CLI default alias comes after project files and before the bundled agents', async () => {
    const def = { name: 'default', path: '/a/team.yaml', local: true };
    expect(await resolveNativeSource('/p', { mode: 'auto' }, fs('/a/team.yaml'), { aliases: aliases(def) })).toMatchObject({ file: '/a/team.yaml', origin: 'alias' });
    expect((await resolveNativeSource('/p', { mode: 'auto' }, fs('/a/team.yaml', '/p/docker-agent.hcl'), { aliases: aliases(def) })).origin).toBe('project');
  });
  test('registry, missing and unreadable default aliases fall back to bundled with a reason', async () => {
    const reg = await resolveNativeSource('/p', { mode: 'auto' }, fs(), { aliases: aliases({ name: 'default', path: 'org/agent', local: false }) });
    expect(reg.origin).toBe('bundled');
    expect(reg.notes.join(' ')).toContain('registry reference');
    const gone = await resolveNativeSource('/p', { mode: 'auto' }, fs(), { aliases: aliases({ name: 'default', path: '/gone.yaml', local: true }) });
    expect(gone.notes.join(' ')).toContain('missing or unsupported file');
    const other = await resolveNativeSource('/p', { mode: 'auto' }, fs('/x.yaml'), { aliases: aliases({ name: 'x', path: '/x.yaml', local: true }) });
    expect(other.notes.join(' ')).toContain('No "default" alias');
    const failed = await resolveNativeSource('/p', { mode: 'auto' }, fs(), { aliases: async () => { throw new Error('boom'); } });
    expect(failed).toMatchObject({ file: null, origin: 'bundled' });
    expect(failed.notes.join(' ')).toContain('Could not read the CLI aliases: boom');
  });
});

describe('trust of native files', () => {
  test('a changed file is no longer trusted; entries are per path', async () => {
    const a = await sha256Hex('agents: {}\n');
    const b = await sha256Hex('agents: {x: 1}\n');
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    let list = withTrust([], '/p/docker-agent.yaml', a);
    expect(isTrusted(list, '/p/docker-agent.yaml', a)).toBe(true);
    expect(isTrusted(list, '/p/docker-agent.yaml', b)).toBe(false);
    expect(isTrusted(list, '/q/docker-agent.yaml', a)).toBe(false);
    list = withTrust(list, '/p/docker-agent.yaml', b);
    expect(list).toHaveLength(1);
    expect(parseTrusted([...list, { path: 1 }, { path: '/x', sha256: 'nothex' }, null])).toEqual(list);
    expect(parseTrusted('x')).toEqual([]);
  });
});

describe('a selected CLI alias (explicit, never a silent fallback)', () => {
  const team = { name: 'team', path: '/a/team.yaml', local: true };
  test('loads the alias target in place, even when the folder has a project file', async () => {
    expect(await resolveNativeSource('/p', { mode: 'alias', name: 'team' }, fs('/a/team.yaml', '/p/docker-agent.yaml'), { aliases: aliases(team) })).toMatchObject({ file: '/a/team.yaml', origin: 'selected-alias' });
  });
  test('follows the alias when the CLI re-points it', async () => {
    const moved = { ...team, path: '/b/team2.hcl' };
    expect((await resolveNativeSource('/p', { mode: 'alias', name: 'team' }, fs('/a/team.yaml', '/b/team2.hcl'), { aliases: aliases(moved) })).file).toBe('/b/team2.hcl');
  });
  test('a removed, registry or missing-file alias is an error with the reason', async () => {
    await expect(resolveNativeSource('/p', { mode: 'alias', name: 'team' }, fs('/p/docker-agent.yaml'), { aliases: aliases() })).rejects.toThrow('no alias "team"');
    await expect(resolveNativeSource('/p', { mode: 'alias', name: 'team' }, fs(), { aliases: aliases({ name: 'team', path: 'org/agent', local: false }) })).rejects.toThrow('registry reference');
    await expect(resolveNativeSource('/p', { mode: 'alias', name: 'team' }, fs(), { aliases: aliases(team) })).rejects.toThrow('missing or unsupported file');
    await expect(resolveNativeSource('/p', { mode: 'alias', name: 'team' }, fs('/a/team.yaml'))).rejects.toThrow('cannot be read');
  });
  test('the stored selection is validated', () => {
    expect(parseNativeSelection({ mode: 'alias', name: 'team' })).toEqual({ mode: 'alias', name: 'team' });
    expect(parseNativeSelection({ mode: 'alias', name: '../x' })).toEqual({ mode: 'auto' });
    expect(parseNativeSelection({ mode: 'alias', name: '' })).toEqual({ mode: 'auto' });
  });
});
