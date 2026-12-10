import { afterEach, describe, expect, test } from 'vitest';
import {
  appendRule, DOCKER_AGENT_DESKTOP_MARK, findCandidates, importOnly, instructionList, normText, parseInstructionSources, parseLoadedRecord,
  resolveStack, SOURCES, targetFor, walkDirs, type InstructionFs,
} from '../src/runtime/instructions.ts';

const g = globalThis as { NL_OS?: string };
afterEach(() => delete g.NL_OS);

/** An in-memory file system; keys are exact paths. */
function memFs(files: Record<string, string>, opts: { ci?: boolean } = {}): InstructionFs {
  const find = (p: string) => Object.keys(files).find((k) => (opts.ci ? k.toLowerCase() === p.toLowerCase() : k === p));
  return {
    size: async (p) => {
      const k = find(p);
      return k === undefined ? null : files[k]!.length;
    },
    readText: async (p) => {
      const k = find(p);
      if (k === undefined) throw new Error('ENOENT');
      return files[k]!;
    },
  };
}

const L = { userHome: '/home/u', appHome: '/home/u/.docker-agent-desktop', folder: '/home/u/code/app' };

async function stack(files: Record<string, string>, switches: Record<string, boolean> = {}, places = L) {
  const fs = memFs(files);
  return resolveStack(await findCandidates(places, fs, false), switches, fs, false);
}
const state = (s: Awaited<ReturnType<typeof stack>>, id: string) => s.find((e) => e.id === id)!;

describe('the stack', () => {
  test('each layer in order, with its file', async () => {
    g.NL_OS = 'Linux';
    const s = await stack({
      '/home/u/AGENTS.md': 'home agents',
      '/home/u/.claude/CLAUDE.md': 'claude global',
      '/home/u/.codex/AGENTS.md': 'codex',
      '/home/u/.gemini/GEMINI.md': 'gemini',
      '/home/u/.docker-agent-desktop/AGENTS.md': 'desktop global',
      '/home/u/code/AGENTS.md': 'repo root agents',
      '/home/u/code/app/CLAUDE.md': 'project claude',
      '/home/u/code/app/.claude/CLAUDE.md': 'project claude dir',
      '/home/u/code/app/GEMINI.md': 'project gemini',
      '/home/u/code/app/.docker-agent-desktop/AGENTS.md': 'desktop project',
    });
    expect(s.map((e) => [e.id, e.layer, e.path, e.state])).toEqual([
      ['home-agents', 'everywhere', '/home/u/AGENTS.md', 'loaded'],
      ['claude', 'everywhere', '/home/u/.claude/CLAUDE.md', 'loaded'],
      ['codex', 'everywhere', '/home/u/.codex/AGENTS.md', 'loaded'],
      ['gemini', 'everywhere', '/home/u/.gemini/GEMINI.md', 'loaded'],
      ['desktop', 'desktop', '/home/u/.docker-agent-desktop/AGENTS.md', 'loaded'],
      // The closest match walking up from the folder (here its parent).
      ['project-agents', 'project', '/home/u/code/AGENTS.md', 'loaded'],
      ['project-claude', 'project', '/home/u/code/app/CLAUDE.md', 'loaded'],
      ['project-claude-dir', 'project', '/home/u/code/app/.claude/CLAUDE.md', 'loaded'],
      ['project-gemini', 'project', '/home/u/code/app/GEMINI.md', 'loaded'],
      ['desktop-project', 'desktop-project', '/home/u/code/app/.docker-agent-desktop/AGENTS.md', 'loaded'],
    ]);
    expect(s).toHaveLength(SOURCES.length);
  });

  test('the walk stops below the user home, so ~/.claude/CLAUDE.md is not also a project file', async () => {
    g.NL_OS = 'Linux';
    expect(walkDirs('/home/u/code/app', '/home/u', false)).toEqual(['/home/u/code/app', '/home/u/code']);
    expect(walkDirs('/srv/app', '/home/u', false)).toEqual(['/srv/app', '/srv', '/']);
    const s = await stack({ '/home/u/.claude/CLAUDE.md': 'mine', '/home/u/AGENTS.md': 'home' });
    expect(state(s, 'project-claude-dir')).toMatchObject({ state: 'missing', path: '/home/u/code/app/.claude/CLAUDE.md' });
    expect(state(s, 'project-agents')).toMatchObject({ state: 'missing', path: '/home/u/code/app/AGENTS.md' });
  });

  test('missing files, a switched-off source, no folder', async () => {
    g.NL_OS = 'Linux';
    const s = await stack({ '/home/u/.claude/CLAUDE.md': 'mine', '/home/u/code/app/AGENTS.md': 'repo' }, { claude: false });
    expect(state(s, 'claude')).toMatchObject({ state: 'off', note: 'switched off' });
    expect(state(s, 'desktop')).toMatchObject({ state: 'missing', note: 'no file', exists: false });
    expect(state(s, 'project-agents').state).toBe('loaded');
    const none = await stack({ '/home/u/AGENTS.md': 'x' }, {}, { ...L, folder: null as unknown as string });
    expect(none.map((e) => e.id)).toEqual(['home-agents', 'claude', 'codex', 'gemini', 'desktop']);
  });

  test('copies (also CRLF and other white space) and links to one file load once', async () => {
    g.NL_OS = 'Linux';
    const s = await stack({
      '/home/u/.claude/CLAUDE.md': '# Rules\n\n- Use tabs.\n',
      // A copy with CRLF and different spacing, and a symbolic link (same text) to it.
      '/home/u/code/app/AGENTS.md': '# Rules\r\n\r\n-   Use tabs.\r\n',
      '/home/u/code/app/GEMINI.md': '# Rules\n\n- Use tabs.\n',
      '/home/u/code/app/.docker-agent-desktop/AGENTS.md': '- Something else\n',
    });
    expect(state(s, 'claude').state).toBe('loaded');
    expect(state(s, 'project-agents')).toMatchObject({ state: 'duplicate', note: 'same text as /home/u/.claude/CLAUDE.md' });
    expect(state(s, 'project-gemini').state).toBe('duplicate');
    expect(state(s, 'desktop-project').state).toBe('loaded');
  });

  test('a CLAUDE.md made only of imports of loaded files is left out; with other text it loads', async () => {
    g.NL_OS = 'Linux';
    expect(importOnly('@AGENTS.md\n\n<!-- note -->\n', '/p')).toEqual(['/p/AGENTS.md']);
    expect(importOnly('@AGENTS.md\nAlso this.', '/p')).toBeNull();
    expect(importOnly('', '/p')).toBeNull();
    const s = await stack({ '/home/u/code/app/AGENTS.md': 'repo rules', '/home/u/code/app/CLAUDE.md': '@AGENTS.md\n' });
    expect(state(s, 'project-claude')).toMatchObject({ state: 'duplicate', note: 'only imports /home/u/code/app/AGENTS.md' });
    const t = await stack({ '/home/u/code/app/CLAUDE.md': '@docs/other.md\n' });
    expect(state(t, 'project-claude').state).toBe('loaded');
  });

  test('empty, too large and unreadable files are not loaded', async () => {
    g.NL_OS = 'Linux';
    const s = await stack({ '/home/u/AGENTS.md': ' \n\n', '/home/u/.codex/AGENTS.md': 'x'.repeat(128 * 1024 + 1) });
    expect(state(s, 'home-agents')).toMatchObject({ state: 'missing', note: 'empty' });
    expect(state(s, 'codex')).toMatchObject({ state: 'missing', note: 'larger than 128 KiB, not loaded' });
    const fs: InstructionFs = { size: async (p) => (p === '/home/u/AGENTS.md' ? 3 : null), readText: async () => { throw new Error('EACCES'); } };
    const u = await resolveStack(await findCandidates(L, fs, false), {}, fs, false);
    expect(state(u, 'home-agents')).toMatchObject({ state: 'missing', note: 'cannot be read' });
  });

  test('Windows: drive paths, and the same file in another case is one file', async () => {
    g.NL_OS = 'Windows';
    const W = { userHome: 'C:\\Users\\Ann Lee', appHome: 'C:\\Users\\Ann Lee\\.docker-agent-desktop', folder: 'D:\\My Work\\app' };
    const fs = memFs({ 'C:\\Users\\Ann Lee\\.claude\\CLAUDE.md': 'rules', 'D:\\My Work\\AGENTS.md': 'repo' }, { ci: true });
    const s = await resolveStack(await findCandidates(W, fs, true), {}, fs, true);
    expect(state(s, 'claude')).toMatchObject({ state: 'loaded', path: 'C:\\Users\\Ann Lee\\.claude\\CLAUDE.md' });
    expect(state(s, 'project-agents')).toMatchObject({ state: 'loaded', path: 'D:\\My Work\\AGENTS.md' });
    expect(walkDirs('C:\\Users\\Ann Lee\\src\\x', 'c:\\users\\ann lee', true)).toEqual(['C:\\Users\\Ann Lee\\src\\x', 'C:\\Users\\Ann Lee\\src']);
    // Two candidates naming one file in different case: the second is the same file.
    const same = await resolveStack([
      { id: 'home-agents', layer: 'everywhere', path: 'C:\\Users\\A\\AGENTS.md', exists: true, size: 1 },
      { id: 'project-agents', layer: 'project', path: 'c:\\users\\a\\agents.md', exists: true, size: 1 },
    ], {}, memFs({ 'C:\\Users\\A\\AGENTS.md': 'x' }, { ci: true }), true);
    expect(same[1]).toMatchObject({ state: 'duplicate', note: 'same file as C:\\Users\\A\\AGENTS.md' });
  });
});

describe('what the hook reads and what Settings shows', () => {
  test('instructionList keeps loaded files with their layer label', async () => {
    g.NL_OS = 'Linux';
    const s = await stack({ '/home/u/.claude/CLAUDE.md': 'a', '/home/u/code/app/.docker-agent-desktop/AGENTS.md': 'b' }, { codex: false });
    expect(instructionList(s, '/d/projects/k/instructions-loaded.json')).toEqual({
      files: [
        { id: 'claude', layer: 'Everywhere', path: '/home/u/.claude/CLAUDE.md' },
        { id: 'desktop-project', layer: 'Docker Agent in this project', path: '/home/u/code/app/.docker-agent-desktop/AGENTS.md' },
      ],
      record: '/d/projects/k/instructions-loaded.json',
    });
  });

  test('parseLoadedRecord and parseInstructionSources drop malformed data', () => {
    expect(parseLoadedRecord(null)).toBeNull();
    expect(parseLoadedRecord('{')).toBeNull();
    expect(parseLoadedRecord('{"at":"t","loaded":[{"id":"a","path":"/x"},{"id":1}],"skipped":[{"id":"b","path":"/y","reason":"missing"}]}')).toEqual({
      at: 't', loaded: [{ id: 'a', path: '/x' }], skipped: [{ id: 'b', path: '/y', reason: 'missing' }],
    });
    expect(parseInstructionSources({ claude: false, codex: 'no', other: true })).toEqual({ claude: false });
    expect(parseInstructionSources(null)).toEqual({});
  });

  test('normText matches the hook: CRLF and white space runs ignored', () => {
    expect(normText('a\r\n\r\n  b\tc ')).toBe('a b c');
  });
});

describe('where a staged rule goes', () => {
  test('targetFor: own files for Docker Agent layers, the first existing file or a new AGENTS.md for shared ones', async () => {
    g.NL_OS = 'Linux';
    const s = await stack({ '/home/u/.claude/CLAUDE.md': 'mine', '/home/u/code/app/CLAUDE.md': 'repo' });
    expect(targetFor('desktop', s, L)).toBe('/home/u/.docker-agent-desktop/AGENTS.md');
    expect(targetFor('desktop-project', s, L)).toBe('/home/u/code/app/.docker-agent-desktop/AGENTS.md');
    expect(targetFor('everywhere', s, L)).toBe('/home/u/.claude/CLAUDE.md');
    expect(targetFor('project', s, L)).toBe('/home/u/code/app/CLAUDE.md');
    const empty = await stack({});
    expect(targetFor('everywhere', empty, L)).toBe('/home/u/AGENTS.md');
    expect(targetFor('project', empty, L)).toBe('/home/u/code/app/AGENTS.md');
    // A switched-off file is not written to.
    const off = await stack({ '/home/u/.claude/CLAUDE.md': 'mine' }, { claude: false });
    expect(targetFor('everywhere', off, L)).toBe('/home/u/AGENTS.md');
  });

  test('appendRule appends; shared files get a marked section and keep their line ends', () => {
    expect(appendRule(null, 'Be brief.', 'desktop')).toBe('Be brief.\n');
    expect(appendRule('# Mine\n- a', 'Be brief.', 'desktop-project')).toBe('# Mine\n- a\n\nBe brief.\n');
    expect(appendRule('# Team\n', '- Use tabs.', 'project')).toBe(`# Team\n\n${DOCKER_AGENT_DESKTOP_MARK}\n- Use tabs.\n`);
    expect(appendRule('# Team\r\n', 'a\nb', 'everywhere')).toBe(`# Team\r\n\r\n${DOCKER_AGENT_DESKTOP_MARK}\r\na\r\nb\r\n`);
    expect(appendRule(null, 'x', 'everywhere')).toBe(`${DOCKER_AGENT_DESKTOP_MARK}\nx\n`);
  });
});

describe('when saving a file needs a restart (GUI finding F3)', () => {
  test('only a file every running folder already loads takes effect without one', async () => {
    g.NL_OS = 'Linux';
    const { loadedEverywhere } = await import('../src/runtime/instructions.ts');
    const a = await stack({ '/home/u/.docker-agent-desktop/AGENTS.md': 'x', '/home/u/code/app/.docker-agent-desktop/AGENTS.md': '' });
    expect(loadedEverywhere('/home/u/.docker-agent-desktop/AGENTS.md', [a])).toBe(true);
    // Empty when the runtime started: not in the hook's list, so an edit needs a restart.
    expect(loadedEverywhere('/home/u/code/app/.docker-agent-desktop/AGENTS.md', [a])).toBe(false);
    // A new file, and a folder that does not load it yet.
    expect(loadedEverywhere('/home/u/nope.md', [a])).toBe(false);
    const b = await stack({}, {}, { ...L, folder: '/home/u/other' });
    expect(loadedEverywhere('/home/u/.docker-agent-desktop/AGENTS.md', [a, b])).toBe(false);
    expect(loadedEverywhere('/home/u/.docker-agent-desktop/AGENTS.md', [])).toBe(false);
  });
});
