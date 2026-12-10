// Builds docker-agent-desktop-bridge for both targets and writes resources/bridge.lock.json (read by the app at run
// time with fetch('/bridge.lock.json'); not committed).
//
//   dist/bridge/docker-agent-desktop-bridge-linux_x64
//   dist/bridge/docker-agent-desktop-bridge-win_x64.exe
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
const repo = pkg.repository.replace(/^github:/, '');
const version = pkg.version;
const outDir = resolve('dist', 'bridge');
mkdirSync(outDir, { recursive: true });
mkdirSync("resources/bridge", { recursive: true });

const targets = {
  linux_x64: { goos: 'linux', name: 'docker-agent-desktop-bridge-linux_x64' },
  win_x64: { goos: 'windows', name: 'docker-agent-desktop-bridge-win_x64.exe' },
};

const assets = {};
for (const [platform, t] of Object.entries(targets)) {
  const out = join(outDir, t.name);
  execFileSync('go', ['build', '-trimpath', '-ldflags', `-s -w -X main.version=${version}`, '-o', out, '.'], {
    cwd: 'bridge',
    stdio: 'inherit',
    env: { ...process.env, CGO_ENABLED: '0', GOOS: t.goos, GOARCH: 'amd64' },
  });
  copyFileSync(out, join("resources/bridge", t.name));
  const data = readFileSync(out);
  assets[platform] = {
    name: t.name,
    sha256: createHash('sha256').update(data).digest('hex'),
    size: statSync(out).size,
    url: `https://github.com/${repo}/releases/download/v${version}/${t.name}`,
  };
}
writeFileSync(join('resources', 'bridge.lock.json'), JSON.stringify({ version, assets }, null, 2) + '\n');
console.log(`docker-agent-desktop-bridge ${version} built into ${outDir}`);
