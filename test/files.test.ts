// Roadmap 0.5 milestone 10: path handling of the file browser on both systems, hidden and ignored
// entries, preview kinds, binary sniffing and the diff parser.
import { afterEach, describe, expect, test } from 'vitest';
import { parseStatus } from '../src/runtime/git-changes.ts';
import { compareEntries, decodeText, ignoredMatcher, isBinary, isHiddenName, parseDiff, previewKind, relPath } from '../src/runtime/files.ts';

const setOs = (os: string) => Object.assign(globalThis, { NL_OS: os });
afterEach(() => setOs('Linux'));

describe('relPath on Linux', () => {
  test('inside, the root itself, a sibling with a longer name, a backslash in a name', () => {
    setOs('Linux');
    expect(relPath('/home/me/my proj', '/home/me/my proj/src/a b.ts')).toBe('src/a b.ts');
    expect(relPath('/home/me/my proj/', '/home/me/my proj')).toBe('');
    expect(relPath('/home/me/my proj', '/home/me/my proj2/x')).toBeNull();
    expect(relPath('/home/me/my proj', '/home/me/My proj/x')).toBeNull();
    expect(relPath('/a', '/a/b\\c.txt')).toBe('b\\c.txt');
    expect(relPath('/a', '/a/../etc/passwd')).toBeNull();
  });
});

describe('relPath on Windows', () => {
  test('drive letters and names without case, both separators, spaces', () => {
    setOs('Windows');
    expect(relPath('C:\\Users\\me\\my proj', 'c:/users/ME/my proj/src\\a b.ts')).toBe('src/a b.ts');
    expect(relPath('C:\\work', 'C:\\work')).toBe('');
    expect(relPath('C:\\work', 'D:\\work\\x')).toBeNull();
    expect(relPath('C:\\work', 'C:\\workshop\\x')).toBeNull();
    expect(relPath('C:\\work', 'C:\\work\\..\\x')).toBeNull();
  });
});

describe('hidden and ignored', () => {
  test('dot names are hidden; ignored folders end with /', () => {
    expect(isHiddenName('.git')).toBe(true);
    expect(isHiddenName('src')).toBe(false);
    const ign = ignoredMatcher(['node_modules/', 'run.log', 'sub/out/']);
    expect(ign('node_modules', true)).toBe(true);
    expect(ign('node_modules', false)).toBe(false);
    expect(ign('run.log', false)).toBe(true);
    expect(ign('sub/out', true)).toBe(true);
    expect(ign('sub', true)).toBe(false);
    expect(ignoredMatcher(null)('x', false)).toBe(false);
  });
  test('folders first, natural order', () => {
    const e = [{ name: 'b10', isDirectory: false }, { name: 'B2', isDirectory: false }, { name: 'z', isDirectory: true }];
    expect(e.sort(compareEntries).map((x) => x.name)).toEqual(['z', 'B2', 'b10']);
  });
});

describe('preview', () => {
  test('kinds', () => {
    expect(previewKind('README.MD')).toBe('markdown');
    expect(previewKind('logo.svg')).toBe('image');
    expect(previewKind('a.png')).toBe('image');
    expect(previewKind('Makefile')).toBe('text');
  });
  test('binary sniffing and CRLF text', () => {
    expect(isBinary(new Uint8Array([104, 0, 105]))).toBe(true);
    expect(isBinary(new TextEncoder().encode('héllo wörld\r\n'))).toBe(false);
    expect(isBinary(new Uint8Array(200).fill(0xff))).toBe(true);
    expect(decodeText(new TextEncoder().encode('a\r\nb\r\n'))).toEqual({ text: 'a\nb\n', crlf: true });
  });
});

describe('diff', () => {
  test('line numbers, CRLF dropped, binary and renames', () => {
    const d = 'diff --git a/a b.txt b/a b.txt\nindex 1..2 100644\n--- a/a b.txt\n+++ b/a b.txt\n@@ -1,2 +1,2 @@\n one\r\n-two\r\n+TWO\r\n\\ No newline at end of file\n';
    const p = parseDiff(d);
    expect(p.crlf).toBe(true);
    expect(p.lines.filter((l) => l.kind !== 'meta').map((l) => [l.kind, l.text, l.old, l.new])).toEqual([
      ['hunk', '@@ -1,2 +1,2 @@', undefined, undefined],
      ['ctx', 'one', 1, 1],
      ['del', 'two', 2, undefined],
      ['add', 'TWO', undefined, 2],
      ['note', '\\ No newline at end of file', undefined, undefined],
    ]);
    expect(parseDiff('diff --git a/p.bin b/p.bin\nindex 1..2 100644\nBinary files a/p.bin and b/p.bin differ\n').binary).toBe(true);
    expect(parseDiff('').lines).toEqual([]);
  });
  test('status keeps the old path of a rename', () => {
    expect(parseStatus('R  old.txt -> "new file.txt"\n?? dir/\n')).toEqual([
      { path: 'new file.txt', status: 'R', oldPath: 'old.txt' },
      { path: 'dir/', status: '??' },
    ]);
  });
});
