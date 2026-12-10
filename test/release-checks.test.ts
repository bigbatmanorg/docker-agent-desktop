// npm run release refuses to build or upload when the state is not releasable (scripts/release.mjs).
import { describe, expect, it } from 'vitest';
// @ts-expect-error plain JavaScript build script
import { releaseProblems } from '../scripts/release-checks.mjs';

const ok = {
  version: '1.0.0', configVersion: '1.0.0', branch: 'main', status: '', head: 'abc', remoteHead: 'abc',
  tagExists: false, releaseExists: false, notesExist: true,
};

describe('releaseProblems', () => {
  it('accepts a clean, pushed main with notes and a new version', () => {
    expect(releaseProblems(ok)).toEqual([]);
  });

  it.each([
    [{ version: '1.0', configVersion: '1.0' }, 'is not x.y.z'],
    [{ configVersion: '0.9.0' }, 'neutralino.config.json has version 0.9.0'],
    [{ branch: 'feature' }, 'on branch feature'],
    [{ status: ' M src/main.tsx\n' }, 'uncommitted changes'],
    [{ remoteHead: 'def' }, 'push first'],
    [{ tagExists: true }, 'tag v1.0.0 exists already'],
    [{ releaseExists: true }, 'a GitHub release v1.0.0 exists already'],
    [{ notesExist: false }, 'docs/release-notes/v1.0.0.md is missing'],
  ])('refuses %o', (change, message) => {
    const p = releaseProblems({ ...ok, ...change }) as string[];
    expect(p).toHaveLength(1);
    expect(p[0]).toContain(message);
  });
});
