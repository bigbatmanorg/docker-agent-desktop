// Turns the `neu build` output into the release assets in dist/release (docs/DISTRIBUTION-PLAN.md):
//
//   docker-agent-desktop-<v>-linux-x64.tar.gz    docker-agent-desktop-app, resources.neu, install.sh,
//                                                icons/hicolor/<n>.png, LICENSE, THIRD_PARTY_NOTICES.md
//   docker-agent-desktop-<v>-windows-x64.zip     docker-agent-desktop.exe, resources.neu, install.ps1,
//                                                LICENSE, THIRD_PARTY_NOTICES.md
//   install.sh, install.ps1                      the installers, with VERSION set to <v>
//   SHA256SUMS                                   checksums of the four files above
//
// The helper is inside resources.neu (resources/bridge), so it is not a separate asset. Archive
// entries are sorted, owned by root and dated at the last commit, so a rebuild of the same commit
// gives the same tar contents.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, copyFileSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
const cfg = JSON.parse(readFileSync('neutralino.config.json', 'utf8'));
const version = pkg.version;
if (!/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(version)) throw new Error(`package.json version ${version} is not x.y.z`);

const built = join('dist', cfg.cli.binaryName);
const out = join('dist', 'release');
const work = join('dist', 'package-staging');
rmSync(out, { recursive: true, force: true });
rmSync(work, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

/** The installer text with this release's version in its one assignment line (`VERSION='@VERSION@'`). */
function bakeVersion(text, v) {
  const line = /^(VERSION|\$BakedVersion)( ?= ?)'@VERSION@'\r?$/m;
  if (!line.test(text)) throw new Error('installer has no version assignment line');
  return text.replace(line, `$1$2'${v}'`);
}

const linuxDir = join(work, 'linux');
const winDir = join(work, 'windows');
for (const d of [linuxDir, join(linuxDir, 'icons', 'hicolor'), winDir]) mkdirSync(d, { recursive: true });

const shText = bakeVersion(readFileSync(join('installers', 'install.sh'), 'utf8'), version);
const psText = bakeVersion(readFileSync(join('installers', 'install.ps1'), 'utf8'), version);

copyFileSync(join(built, `${cfg.cli.binaryName}-linux_x64`), join(linuxDir, 'docker-agent-desktop-app'));
chmodSync(join(linuxDir, 'docker-agent-desktop-app'), 0o755);
copyFileSync(join(built, `${cfg.cli.binaryName}-win_x64.exe`), join(winDir, 'docker-agent-desktop.exe'));
for (const d of [linuxDir, winDir]) {
  copyFileSync(join(built, 'resources.neu'), join(d, 'resources.neu'));
  copyFileSync('LICENSE', join(d, 'LICENSE'));
  copyFileSync(join('dist', 'THIRD_PARTY_NOTICES.md'), join(d, 'THIRD_PARTY_NOTICES.md'));
}
writeFileSync(join(linuxDir, 'install.sh'), shText, { mode: 0o755 });
writeFileSync(join(winDir, 'install.ps1'), psText.replace(/\r?\n/g, '\r\n'));
for (const f of readdirSync(join('assets', 'icon', 'hicolor'))) copyFileSync(join('assets', 'icon', 'hicolor', f), join(linuxDir, 'icons', 'hicolor', f));

const mtime = execFileSync('git', ['log', '-1', '--format=%ct'], { encoding: 'utf8' }).trim() || '0';
const linuxArchive = `docker-agent-desktop-${version}-linux-x64.tar.gz`;
const winArchive = `docker-agent-desktop-${version}-windows-x64.zip`;
execFileSync('tar', ['--sort=name', '--owner=0', '--group=0', '--numeric-owner', `--mtime=@${mtime}`, '-I', 'gzip -n', '-cf', resolve(out, linuxArchive), '-C', linuxDir, '.']);
execFileSync('zip', ['-X', '-q', '-r', resolve(out, winArchive), '.'], { cwd: winDir });
writeFileSync(join(out, 'install.sh'), shText, { mode: 0o755 });
writeFileSync(join(out, 'install.ps1'), psText.replace(/\r?\n/g, '\r\n'));
rmSync(work, { recursive: true, force: true });

const names = [linuxArchive, winArchive, 'install.sh', 'install.ps1'];
const sha256 = (name) => createHash('sha256').update(readFileSync(join(out, name))).digest('hex');
writeFileSync(join(out, 'SHA256SUMS'), names.map((n) => `${sha256(n)}  ${n}`).join('\n') + '\n');

console.log(`Release assets for v${version} in ${out}:\n  ${[...names, 'SHA256SUMS'].join('\n  ')}`);
