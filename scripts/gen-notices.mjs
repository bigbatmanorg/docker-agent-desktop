// Writes dist/THIRD_PARTY_NOTICES.md: the licences of everything shipped in a release archive.
//   - the npm packages in the bundle (dist/bundled-packages.json, written by scripts/bundle.mjs)
//   - the Go modules linked into the helper, for Linux and Windows (`go list -deps`)
//   - the Neutralinojs runtime executable
// docker-agent and the other tools the app downloads at first start are not shipped, so they are
// only named. Fails when a shipped package has no licence text, so a new dependency is checked.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const licenceFile = (dir) => {
  const name = readdirSync(dir).find((f) => /^(LICEN[CS]E|COPYING)(\.(md|txt))?$/i.test(f));
  return name ? readFileSync(join(dir, name), 'utf8').trim() : null;
};

const sections = [];
const missing = [];

const bundled = JSON.parse(readFileSync('dist/bundled-packages.json', 'utf8'));
for (const name of bundled) {
  const dir = join('node_modules', name);
  const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
  // A few packages declare their licence in package.json and ship no licence file.
  const text = licenceFile(dir) ?? (typeof pkg.license === 'string' ? `${pkg.license} (declared in package.json; the package ships no licence text)` : null);
  if (!text) missing.push(`npm ${name}`);
  sections.push({ title: `${name} ${pkg.version} (npm, ${pkg.license ?? 'licence in text'})`, text });
}

const goModules = new Map();
for (const goos of ['linux', 'windows']) {
  const out = execFileSync('go', ['list', '-deps', '-f', '{{with .Module}}{{if not .Main}}{{.Path}}\t{{.Version}}\t{{.Dir}}{{end}}{{end}}', '.'], {
    cwd: 'bridge',
    encoding: 'utf8',
    env: { ...process.env, GOOS: goos, GOARCH: 'amd64', CGO_ENABLED: '0' },
  });
  for (const line of out.split('\n').filter(Boolean)) {
    const [path, version, dir] = line.split('\t');
    goModules.set(path, { version, dir });
  }
}
for (const [path, { version, dir }] of [...goModules].sort(([a], [b]) => a.localeCompare(b))) {
  const text = dir && existsSync(dir) ? licenceFile(dir) : null;
  if (!text) missing.push(`go ${path}`);
  sections.push({ title: `${path} ${version} (Go module, in the helper)`, text });
}

const goroot = execFileSync('go', ['env', 'GOROOT'], { encoding: 'utf8' }).trim();
const goVersion = execFileSync('go', ['env', 'GOVERSION'], { cwd: 'bridge', encoding: 'utf8' }).trim();
// Some distributions (Debian) ship GOROOT without LICENSE; golang.org/x/sys carries the same
// BSD-3-Clause text of The Go Authors.
const xsys = goModules.get('golang.org/x/sys');
const goLicence = licenceFile(goroot) ?? (xsys ? licenceFile(xsys.dir) : null);
if (!goLicence) missing.push('Go standard library');
sections.push({ title: `Go standard library ${goVersion} (in the helper, BSD-3-Clause)`, text: goLicence });

const neutralino = licenceFile(join('node_modules', '@neutralinojs', 'lib'));
sections.push({ title: 'Neutralinojs runtime (the app executable; MIT, licence of the Neutralinojs project)', text: neutralino });

if (missing.length) {
  console.error(`gen-notices: no licence text for ${missing.join(', ')}`);
  process.exit(1);
}

const body = [
  '# Third-party notices',
  '',
  'Docker Agent Desktop is MIT licensed (see LICENSE). It ships the software below.',
  '',
  'Not shipped: docker-agent (Apache-2.0) and the tools the app downloads at first start',
  '(each pinned and SHA-256 checked); their own licences apply.',
  '',
  ...sections.flatMap((s) => [`## ${s.title}`, '', '```', s.text, '```', '']),
].join('\n');
writeFileSync('dist/THIRD_PARTY_NOTICES.md', body);
console.log(`dist/THIRD_PARTY_NOTICES.md: ${sections.length} components`);
