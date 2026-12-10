// npm run release: builds the release on this machine and uploads it as a GitHub DRAFT
// (docs/RELEASING.md). Publishing the draft is a separate step a person takes:
//   gh release edit v<version> --draft=false
// Nothing is uploaded when a check or a test fails.
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { releaseProblems } from './release-checks.mjs';

const run = (cmd, args, opts = {}) => execFileSync(cmd, args, { encoding: 'utf8', ...opts }).trim();
const step = (title, cmd, args, opts = {}) => {
  console.log(`\n== ${title}: ${cmd} ${args.join(' ')}`);
  const r = spawnSync(cmd, args, { stdio: 'inherit', ...opts });
  if (r.status !== 0) {
    console.error(`release: ${title} failed (exit ${r.status}); nothing was uploaded.`);
    process.exit(1);
  }
};

const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
const version = pkg.version;
const tag = `v${version}`;
const notes = join('docs', 'release-notes', `${tag}.md`);

step('version sync', 'node', ['scripts/sync-version.mjs']);
run('git', ['fetch', '--quiet', 'origin', 'main', '--tags']);
const problems = releaseProblems({
  version,
  configVersion: JSON.parse(readFileSync('neutralino.config.json', 'utf8')).version,
  branch: run('git', ['rev-parse', '--abbrev-ref', 'HEAD']),
  status: run('git', ['status', '--porcelain']),
  head: run('git', ['rev-parse', 'HEAD']),
  remoteHead: run('git', ['rev-parse', 'origin/main']),
  tagExists: run('git', ['tag', '--list', tag]) !== '' || run('git', ['ls-remote', '--tags', 'origin', `refs/tags/${tag}`]) !== '',
  releaseExists: spawnSync('gh', ['release', 'view', tag], { stdio: 'ignore' }).status === 0,
  notesExist: existsSync(notes),
});
if (problems.length) {
  console.error(`release: not releasing ${tag}:\n  - ${problems.join('\n  - ')}`);
  process.exit(1);
}

step('type check', 'npm', ['run', 'typecheck']);
step('unit and integration tests', 'npm', ['test']);
step('scope check', 'npm', ['run', 'check:scope']);
step('Go tests', 'go', ['test', './...'], { cwd: 'bridge' });
step('Go vet (windows)', 'go', ['vet', './...'], { cwd: 'bridge', env: { ...process.env, GOOS: 'windows' } });
step('build', 'npm', ['run', 'build']);
// npm test skips these without a built helper: the update check and the real installer swap
// (DOCKER_AGENT_DESKTOP_RUNTIME, when set, also runs the background service's check).
step('update integration tests', 'npx', ['vitest', 'run', 'test/integration/updates.test.ts'], {
  env: { ...process.env, DOCKER_AGENT_DESKTOP_BRIDGE: join('dist', 'bridge', 'docker-agent-desktop-bridge-linux_x64') },
});

const dir = join('dist', 'release');
const expected = [`docker-agent-desktop-${version}-linux-x64.tar.gz`, `docker-agent-desktop-${version}-windows-x64.zip`, 'install.sh', 'install.ps1', 'SHA256SUMS'];
const present = readdirSync(dir).sort();
if (JSON.stringify(present) !== JSON.stringify([...expected].sort())) {
  console.error(`release: ${dir} holds ${present.join(', ')}; expected ${expected.join(', ')}`);
  process.exit(1);
}
for (const line of readFileSync(join(dir, 'SHA256SUMS'), 'utf8').trim().split('\n')) {
  const [sum, name] = line.split('  ');
  if (createHash('sha256').update(readFileSync(join(dir, name))).digest('hex') !== sum) {
    console.error(`release: checksum of ${name} does not match SHA256SUMS`);
    process.exit(1);
  }
}

step('upload draft', 'gh', ['release', 'create', tag, '--draft', '--target', run('git', ['rev-parse', 'HEAD']), '--title', `Docker Agent ${version}`, '--notes-file', notes, ...expected.map((f) => join(dir, f))]);
console.log(`\nDraft ${tag} uploaded. Check it, then publish:\n  gh release edit ${tag} --draft=false`);
