// The checks `npm run release` makes before it builds anything (scripts/release.mjs). Pure, so they
// are unit-tested (test/release-checks.test.ts).

/**
 * @param {{ version: string, configVersion: string, branch: string, status: string, head: string,
 *   remoteHead: string, tagExists: boolean, releaseExists: boolean, notesExist: boolean }} s
 * @returns {string[]} what is wrong; empty when the release may be built
 */
export function releaseProblems(s) {
  const p = [];
  if (!/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(s.version)) p.push(`package.json version ${s.version} is not x.y.z`);
  if (s.configVersion !== s.version) p.push(`neutralino.config.json has version ${s.configVersion}, package.json ${s.version} (run npm run bundle)`);
  if (s.branch !== 'main') p.push(`on branch ${s.branch}; releases are made from main`);
  if (s.status.trim()) p.push('the working tree has uncommitted changes');
  if (s.head !== s.remoteHead) p.push('HEAD is not the pushed origin/main; push first');
  if (s.tagExists) p.push(`tag v${s.version} exists already; bump the version`);
  if (s.releaseExists) p.push(`a GitHub release v${s.version} exists already`);
  if (!s.notesExist) p.push(`docs/release-notes/v${s.version}.md is missing`);
  return p;
}
