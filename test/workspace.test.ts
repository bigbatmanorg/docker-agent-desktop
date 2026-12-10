// Roadmap 0.4 milestone 5: the window's list of folders in settings.json.
import { describe, expect, test } from 'vitest';
import { addWorkspaceFolder, parseSettings, removeWorkspaceFolder, setCollapsed, workspaceWith } from '../src/stores/settings.ts';

describe('workspace', () => {
  test('missing or invalid workspace reads as empty; valid entries are kept', () => {
    expect(parseSettings('{}').workspace).toEqual({ folders: [], collapsed: [] });
    expect(parseSettings('{"workspace":{"folders":["/a",3,"/b","/a"],"collapsed":["/b","/zz"]}}').workspace).toEqual({ folders: ['/a', '/b'], collapsed: ['/b'] });
    expect(parseSettings('{"workspace":"x"}').workspace).toEqual({ folders: [], collapsed: [] });
  });
  test('migration: the first 0.4 start makes the opened folder the list', () => {
    expect(workspaceWith(parseSettings('{"recentFolders":["/old","/other"]}').workspace, '/opened', false)).toEqual({ folders: ['/opened'], collapsed: [] });
  });
  test('adding keeps the order and does not duplicate (case-insensitive on Windows)', () => {
    let w = { folders: ['/a'], collapsed: [] as string[] };
    w = addWorkspaceFolder(w, '/b', false);
    w = addWorkspaceFolder(w, '/a', false);
    expect(w.folders).toEqual(['/a', '/b']);
    expect(addWorkspaceFolder({ folders: ['C:\\Proj'], collapsed: [] }, 'c:\\proj', true).folders).toEqual(['C:\\Proj']);
  });
  test('adding a collapsed folder expands it; removing drops it from both lists', () => {
    const w = { folders: ['/a', '/b'], collapsed: ['/b'] };
    expect(addWorkspaceFolder(w, '/b', false)).toEqual({ folders: ['/a', '/b'], collapsed: [] });
    expect(removeWorkspaceFolder(w, '/b', false)).toEqual({ folders: ['/a'], collapsed: [] });
  });
  test('collapse and expand', () => {
    const w = { folders: ['/a', '/b'], collapsed: [] as string[] };
    expect(setCollapsed(w, '/a', true, false).collapsed).toEqual(['/a']);
    expect(setCollapsed(setCollapsed(w, '/a', true, false), '/a', false, false).collapsed).toEqual([]);
  });
});
