// Roadmap 0.4 milestone 3: staged agents per window (B6, B10) and Windows name case (B5).
import { describe, expect, test } from 'vitest';
import { mergeAgentLayers, stagedFoldersToRemove, parsePidList } from '../src/runtime/staging.ts';

describe('agent names on Windows (B5)', () => {
  const layers = [
    { source: 'built-in' as const, files: [{ file: 'assistant.yaml', path: '/agents/assistant.yaml' }, { file: 'team.yaml', path: '/agents/team.yaml' }] },
    { source: 'global' as const, files: [{ file: 'Assistant.yaml', path: 'C:\\h\\agents\\Assistant.yaml' }] },
  ];
  test('Windows: one entry per name ignoring case, the later layer wins', () => {
    const m = mergeAgentLayers(layers, true);
    expect(m.map((a) => a.name)).toEqual(['Assistant', 'team']);
    expect(m.find((a) => a.name === 'Assistant')?.source).toBe('global');
  });
  test('Linux: names that differ in case are two agents', () => {
    expect(mergeAgentLayers(layers, false).map((a) => a.name)).toEqual(['assistant', 'Assistant', 'team']);
  });
});

describe('staged folders of windows that are gone (B6, B10)', () => {
  test('removes agents-<pid> of dead windows, legacy agents and leftovers; keeps live ones', () => {
    const names = ['agents', 'agents-100', 'agents-200', 'agents-300', 'agents.new-ab12', 'agents-200.new-xy', 'agents-300.new-zz', 'sessions.db', 'chats.json', 'agents-x'];
    // 100 is this window, 200 another running one (its staging in progress stays), 300 is gone.
    expect(stagedFoldersToRemove(names, 100, new Set([200])).sort()).toEqual(['agents', 'agents-300', 'agents-300.new-zz', 'agents.new-ab12'].sort());
  });
  test('tasklist and /proc pid lists', () => {
    expect([...parsePidList('"docker-agent-desktop.exe","1234","Console","1","50,000 K"\r\n"System","4","Services","0","100 K"\r\n')]).toEqual([1234, 4]);
  });
});
