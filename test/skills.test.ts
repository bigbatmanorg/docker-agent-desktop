// Roadmap 0.5 milestone 12: skills. Frontmatter as docker-agent reads it (unknown keys kept), the
// paths Docker Agent may edit on both systems, a new skill's file, and skill tools seen in chats.
import { afterEach, describe, expect, test } from 'vitest';
import type { TimelineItem } from '../src/client/reducer.ts';
import { newSkillFile, newSkillPath, newSkillProblem, parseSkills, skillRoots, skillScope, skillsUse, skillUses, splitFrontmatter, withLineEnds } from '../src/runtime/skills.ts';

const setOs = (os: string) => Object.assign(globalThis, { NL_OS: os });
afterEach(() => setOs('Linux'));

describe('frontmatter', () => {
  test('keys in order, quotes removed, indented lines kept, unknown keys kept, CRLF', () => {
    const f = splitFrontmatter('---\r\nname: "deploy"\r\ndescription: Ships it: carefully\r\nlicense: MIT\r\nmetadata:\r\n  owner: me\r\n  team: ops\r\nx-custom: kept\r\n---\r\n\r\n# Deploy\r\nBody\r\n');
    expect(f.found).toBe(true);
    expect(f.entries).toEqual([['name', 'deploy'], ['description', 'Ships it: carefully'], ['license', 'MIT'], ['metadata', 'owner: me\nteam: ops'], ['x-custom', 'kept']]);
    expect(f.body).toBe('\n# Deploy\nBody\n');
  });
  test('no frontmatter or no end: the whole text is the body', () => {
    expect(splitFrontmatter('# Title\n')).toEqual({ entries: [], body: '# Title\n', found: false });
    expect(splitFrontmatter('---\nname: x\n').found).toBe(false);
    expect(splitFrontmatter('---\nname: x\n---').entries).toEqual([['name', 'x']]);
  });
});

describe('debug skills output and the resolved config', () => {
  test('parse', () => {
    expect(parseSkills('[{"agent":"root","skills":[{"name":"a","description":"d","forked":false,"path":"/p/SKILL.md"}]}]')[0]!.skills[0]!.name).toBe('a');
    expect(parseSkills('null')).toEqual([]);
  });
  test('skills field', () => {
    expect(skillsUse(undefined).enabled).toBe(false);
    expect(skillsUse(false).enabled).toBe(false);
    expect(skillsUse(true)).toEqual({ enabled: true, sources: ['local'], include: [], inline: [] });
    expect(skillsUse(['git', { name: 'changelog' }])).toEqual({ enabled: true, sources: ['local'], include: ['git'], inline: ['changelog'] });
    expect(skillsUse(['https://example.com/skills', { name: 'x' }])).toEqual({ enabled: true, sources: ['https://example.com/skills'], include: [], inline: ['x'] });
  });
});

describe('which reported path Docker Agent may edit', () => {
  test('Linux', () => {
    const roots = skillRoots('/home/u/work/proj', '/home/u');
    const at = (p: string | undefined) => skillScope(p, roots, '/home/u/.docker-agent-desktop/engine/cache');
    expect(at('/home/u/work/proj/.agents/skills/deploy/SKILL.md')).toMatchObject({ scope: 'project', root: { dir: '/home/u/work/proj/.agents/skills' } });
    expect(at('/home/u/work/.github/skills/x/SKILL.md').scope).toBe('project');
    expect(at('/home/u/.claude/skills/x/SKILL.md').scope).toBe('global');
    expect(at('/home/u/.agents/skills/group/x/SKILL.md').scope).toBe('global');
    expect(at('/home/u/.claude/skills/group/x/SKILL.md').scope).toBe('other');
    expect(at('/home/u/work/proj/.agents/skills/deploy/README.md').scope).toBe('other');
    expect(at('/home/u/work/proj/.agents/skills/../../x/SKILL.md').scope).toBe('other');
    expect(at('/home/u/work/proj/.agents/skills/.hidden/SKILL.md').scope).toBe('other');
    expect(at('/home/u/work/proj-other/.agents/skills/x/SKILL.md').scope).toBe('other');
    expect(at('/home/u/.docker-agent-desktop/engine/cache/skills/abc/x/SKILL.md').scope).toBe('remote');
    expect(at(undefined).scope).toBe('inline');
    expect(at('/etc/x/SKILL.md').scope).toBe('other');
  });
  test('Windows: either separator, case, spaces', () => {
    setOs('Windows');
    const roots = skillRoots('C:\\agent work\\my proj', 'C:\\Users\\U');
    const at = (p: string) => skillScope(p, roots, 'C:\\Users\\U\\.docker-agent-desktop\\engine\\cache').scope;
    expect(at('c:\\AGENT WORK\\my proj\\.agents\\skills\\my skill\\SKILL.md')).toBe('project');
    expect(at('C:/agent work/my proj/.claude/skills/s/SKILL.md')).toBe('project');
    expect(at('C:\\Users\\U\\.agents\\skills\\s\\SKILL.md')).toBe('global');
    expect(at('D:\\agent work\\my proj\\.agents\\skills\\s\\SKILL.md')).toBe('other');
    expect(newSkillPath('C:\\agent work\\my proj\\.agents\\skills', 'my-skill')).toBe('C:\\agent work\\my proj\\.agents\\skills\\my-skill\\SKILL.md');
  });
});

describe('a new skill', () => {
  test('name and description checks', () => {
    expect(newSkillProblem('release-notes', 'Write release notes', [])).toBeNull();
    for (const n of ['', '.hidden', '-x', 'a/b', 'a\\b', '..', 'x.', 'con', 'NUL.txt', 'a'.repeat(65)]) expect(newSkillProblem(n, 'd', []), n).toMatch(/name/);
    expect(newSkillProblem('x', 'd', ['x'])).toMatch(/already/);
    expect(newSkillProblem('x', ' ', [])).toMatch(/description/);
    expect(newSkillProblem('x', 'a\nb', [])).toMatch(/one line/);
  });
  test('the file docker-agent reads back', () => {
    const f = splitFrontmatter(newSkillFile('notes', 'Keep notes: short '));
    expect(f.entries).toEqual([['name', 'notes'], ['description', 'Keep notes: short']]);
    expect(withLineEnds('a\nb\r\nc', true)).toBe('a\r\nb\r\nc');
    expect(withLineEnds('a\r\nb', false)).toBe('a\nb');
  });
});

describe('skill tools in chats', () => {
  const tool = (id: string, name: string, args: object, receivedAt: number) =>
    ({ kind: 'tool', id, toolCallId: `c${id}`, name, category: 'skills', args, status: 'done', agent: 'root', receivedAt, sessionId: 's' }) as unknown as TimelineItem;
  test('read, file and fork calls; other tools and duplicates left out', () => {
    const uses = skillUses([
      { id: 'chat1', items: [tool('1', 'read_skill', { name: 'deploy' }, 1), tool('2', 'read_file', { path: 'x' }, 2), tool('3', 'read_skill_file', { skill_name: 'deploy', path: 'ref.md' }, 3)] },
      { id: 'chat2', items: [tool('4', 'run_skill', { name: 'review', task: 'check' }, 4), tool('4', 'run_skill', { name: 'review', task: 'check' }, 4)] },
    ]);
    expect(uses.map((u) => [u.chat, u.skill, u.how, u.detail])).toEqual([['chat2', 'review', 'fork', 'check'], ['chat1', 'deploy', 'file', 'ref.md'], ['chat1', 'deploy', 'read', null]]);
  });
});
