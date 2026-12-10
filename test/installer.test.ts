// The Linux installer (installers/install.sh): install, update, uninstall and purge against a fake
// release served on loopback (docs/DISTRIBUTION-PLAN.md, M4).
//
// History: on 2026-12-10 another, older application was found keeping its data in
// ~/.local/share/docker-agent-desktop, so the app never uses that folder. WebKit keeps the window's
// storage in $XDG_DATA_HOME/<executable name> (docker-agent-desktop-app); installs before 1.0.0 put
// the app files there too, and 1.0.0 moves them to ~/.local/opt/docker-agent-desktop.
import { spawn, execFileSync, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

const linux = process.platform === 'linux';
const source = readFileSync(join(__dirname, '..', 'installers', 'install.sh'), 'utf8');
const SLEEP = '/usr/bin/sleep'; // the fake app executable: a real binary, so /proc/<pid>/exe points at it
let dirs: string[] = [];
let procs: ChildProcess[] = [];
const tmp = (p: string) => {
  const d = mkdtempSync(join(tmpdir(), p));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const p of procs) p.kill('SIGKILL');
  procs = [];
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
  dirs = [];
});

const bake = (v: string) => source.replace(/^VERSION='@VERSION@'$/m, `VERSION='${v}'`);
const sha = (b: Buffer | string) => createHash('sha256').update(b).digest('hex');

/** A release folder like dist/release: the archive, install.sh and SHA256SUMS. */
function makeRelease(v: string, opts: { omitExe?: boolean; unsafe?: boolean } = {}): string {
  const rel = tmp('install-rel-');
  const content = tmp('install-content-');
  if (!opts.omitExe) copyFileSync(SLEEP, join(content, 'docker-agent-desktop-app'));
  writeFileSync(join(content, 'resources.neu'), `resources ${v}`);
  writeFileSync(join(content, 'install.sh'), bake(v), { mode: 0o755 });
  mkdirSync(join(content, 'icons', 'hicolor'), { recursive: true });
  for (const n of [16, 256]) writeFileSync(join(content, 'icons', 'hicolor', `${n}.png`), `png ${n}`);
  const archive = `docker-agent-desktop-${v}-linux-x64.tar.gz`;
  if (opts.unsafe) {
    const extra = tmp('install-evil-');
    writeFileSync(join(extra, 'evil'), 'x');
    execFileSync('tar', ['-czPf', join(rel, archive), '-C', content, '.', '-C', extra, '--transform', 's,^evil$,../evil,', 'evil']);
    expect(execFileSync('tar', ['-tzf', join(rel, archive)], { encoding: 'utf8' })).toContain('../evil');
  } else {
    execFileSync('tar', ['-czf', join(rel, archive), '-C', content, '.']);
  }
  writeFileSync(join(rel, 'install.sh'), bake(v), { mode: 0o755 });
  const sums = [archive, 'install.sh'].map((f) => `${sha(readFileSync(join(rel, f)))}  ${f}`);
  writeFileSync(join(rel, 'SHA256SUMS'), sums.join('\n') + '\n');
  return rel;
}

// GET /download/v<version>/<file> → releases[version]/<file>; GET /api/latest → {"tag_name": latest}
const releases: Record<string, string> = {};
let latest = '';
let server: Server;
let origin = '';
beforeAll(async () => {
  server = createServer((req, res) => {
    const m = /^\/download\/v([^/]+)\/([^/]+)$/.exec(req.url ?? '');
    if (m && releases[m[1]] && existsSync(join(releases[m[1]], m[2]))) {
      res.end(readFileSync(join(releases[m[1]], m[2])));
    } else if (req.url === '/api/latest' && latest) {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ tag_name: `v${latest}`, name: `Docker Agent ${latest}` }));
    } else {
      res.statusCode = 404;
      res.end('not found');
    }
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

interface Result { code: number | null; out: string; err: string }
function sh(script: string, home: string, args: string[], env: Record<string, string> = {}): Promise<Result> {
  return new Promise((resolve) => {
    const p = spawn('sh', [script, ...args], {
      env: {
        PATH: '/usr/bin:/bin',
        HOME: home,
        DOCKER_AGENT_DESKTOP_RELEASE_BASE: `${origin}/download`,
        DOCKER_AGENT_DESKTOP_RELEASE_API: `${origin}/api/latest`,
        DOCKER_AGENT_DESKTOP_WAIT_SECONDS: '3',
        ...env,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
      // A new session without a controlling terminal, as when the app starts the installer: run from
      // a terminal, purge would otherwise prompt on /dev/tty (found in review).
      detached: true,
    });
    let out = '';
    let err = '';
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (err += d));
    p.on('close', (code) => resolve({ code, out, err }));
  });
}

/** The bootstrap script as downloaded from a release (not beside the archive). */
function bootstrap(v: string): string {
  const d = tmp('install-boot-');
  writeFileSync(join(d, 'install.sh'), bake(v));
  return join(d, 'install.sh');
}

function home() {
  const h = tmp('install-home-');
  const data = join(h, '.local', 'share');
  return {
    h,
    data,
    app: join(h, '.local', 'opt', 'docker-agent-desktop'),
    exe: join(h, '.local', 'opt', 'docker-agent-desktop', 'docker-agent-desktop-app'),
    bin: join(h, '.local', 'bin', 'docker-agent-desktop'),
    desktop: join(data, 'applications', 'docker-agent-desktop.desktop'),
    webkit: join(data, 'docker-agent-desktop-app'),
    user: join(h, '.docker-agent-desktop'),
    info: () => JSON.parse(readFileSync(join(h, '.local', 'opt', 'docker-agent-desktop', 'install-info.json'), 'utf8')) as { version: string; source: string },
  };
}

// Each case runs the real installer several times (download, checksum, tar, /proc scans): well
// under the limit alone, but slower when test files run in parallel.
describe.runIf(linux)('install.sh', { timeout: 30_000 }, () => {
  it('installs from the GitHub release of its own version and keeps foreign data alone', async () => {
    releases['1.0.0'] = makeRelease('1.0.0');
    const H = home();
    const other = join(H.data, 'docker-agent-desktop');
    mkdirSync(other, { recursive: true });
    writeFileSync(join(other, 'session.db'), 'other app');

    const r = await sh(bootstrap('1.0.0'), H.h, []);
    expect(r.code, r.err).toBe(0);
    expect(r.out).toContain('DONE: installed Docker Agent 1.0.0');
    expect(H.info()).toMatchObject({ version: '1.0.0', source: 'github' });
    expect(readFileSync(join(H.app, 'resources.neu'), 'utf8')).toBe('resources 1.0.0');
    expect(existsSync(join(H.app, 'install.sh'))).toBe(true);
    const launcher = readFileSync(H.bin, 'utf8');
    expect(launcher).toContain(`exec '${H.exe}' "$@"`);
    expect(launcher).toContain(`--uninstall|--purge) exec sh '${join(H.app, 'install.sh')}' "$@"`);
    expect(execFileSync(H.bin, ['0'], { encoding: 'utf8' })).toBe(''); // the fake app (sleep 0) runs
    const entry = readFileSync(H.desktop, 'utf8');
    expect(entry).toContain(`Exec="${H.exe}" %f`);
    expect(entry).toContain('Icon=docker-agent-desktop');
    expect(entry).toContain('StartupWMClass=docker-agent-desktop-app');
    expect(readFileSync(join(H.data, 'icons', 'hicolor', '256x256', 'apps', 'docker-agent-desktop.png'), 'utf8')).toBe('png 256');
    expect(readFileSync(join(other, 'session.db'), 'utf8')).toBe('other app');
    expect(readdirSync(join(H.h, '.local', 'opt'))).toEqual(['docker-agent-desktop']); // no staging left
  });

  it('updates in place: new files, data and log kept', async () => {
    releases['1.0.0'] = makeRelease('1.0.0');
    releases['1.1.0'] = makeRelease('1.1.0');
    const H = home();
    expect((await sh(bootstrap('1.0.0'), H.h, [])).code).toBe(0);
    mkdirSync(H.user, { recursive: true });
    writeFileSync(join(H.user, 'settings.json'), '{"theme":"dark"}');
    writeFileSync(join(H.app, 'docker-agent-desktop.log'), 'old log\n');

    const r = await sh(join(H.app, 'install.sh'), H.h, ['--version', '1.1.0']);
    expect(r.code, r.err).toBe(0);
    expect(H.info().version).toBe('1.1.0');
    expect(readFileSync(join(H.app, 'resources.neu'), 'utf8')).toBe('resources 1.1.0');
    expect(readFileSync(join(H.app, 'docker-agent-desktop.log'), 'utf8')).toBe('old log\n');
    expect(readFileSync(join(H.user, 'settings.json'), 'utf8')).toBe('{"theme":"dark"}');
    expect(readdirSync(join(H.h, '.local', 'opt'))).toEqual(['docker-agent-desktop']);
  });

  it('--latest asks the API; --update in the launcher does the same', async () => {
    releases['1.0.0'] = makeRelease('1.0.0');
    releases['1.2.0'] = makeRelease('1.2.0');
    latest = '1.2.0';
    const H = home();
    expect((await sh(bootstrap('1.0.0'), H.h, [])).code).toBe(0);
    const r = await sh(H.bin, H.h, ['--update']);
    expect(r.code, r.err).toBe(0);
    expect(H.info().version).toBe('1.2.0');
  });

  it('refuses while the app runs, and waits for --wait-pid', async () => {
    releases['1.0.0'] = makeRelease('1.0.0');
    releases['1.1.0'] = makeRelease('1.1.0');
    const H = home();
    expect((await sh(bootstrap('1.0.0'), H.h, [])).code).toBe(0);

    const app = spawn(H.exe, ['30'], { stdio: 'ignore' });
    procs.push(app);
    const busy = await sh(join(H.app, 'install.sh'), H.h, ['--version', '1.1.0']);
    expect(busy.code).toBe(1);
    expect(busy.err).toContain(`Docker Agent is running (pid ${app.pid}). Close every`);
    expect(H.info().version).toBe('1.0.0');

    // --wait-pid: the installer prepares, says READY, and swaps once the process is gone.
    const pending = sh(join(H.app, 'install.sh'), H.h, ['--version', '1.1.0', '--wait-pid', String(app.pid)], { DOCKER_AGENT_DESKTOP_WAIT_SECONDS: '20' });
    await new Promise((r) => setTimeout(r, 700));
    app.kill('SIGTERM');
    const done = await pending;
    expect(done.code, done.err).toBe(0);
    expect(done.out).toContain(`READY: waiting for Docker Agent (pid ${app.pid}) to close`);
    expect(H.info().version).toBe('1.1.0');
  });

  it('refuses before READY when another app window is open', async () => {
    releases['1.0.0'] = makeRelease('1.0.0');
    releases['1.1.0'] = makeRelease('1.1.0');
    const H = home();
    expect((await sh(bootstrap('1.0.0'), H.h, [])).code).toBe(0);
    const first = spawn(H.exe, ['30'], { stdio: 'ignore' });
    const second = spawn(H.exe, ['30'], { stdio: 'ignore' });
    procs.push(first, second);
    const r = await sh(join(H.app, 'install.sh'), H.h, ['--version', '1.1.0', '--wait-pid', String(first.pid)]);
    expect(r.code).toBe(1);
    expect(r.err).toContain(`Another Docker Agent window is open (pid ${second.pid}). Close it`);
    expect(r.out).not.toContain('READY');
    expect(H.info().version).toBe('1.0.0');
  });

  it('gives up waiting after the deadline and changes nothing', async () => {
    releases['1.0.0'] = makeRelease('1.0.0');
    releases['1.1.0'] = makeRelease('1.1.0');
    const H = home();
    expect((await sh(bootstrap('1.0.0'), H.h, [])).code).toBe(0);
    const other = spawn(SLEEP, ['30'], { stdio: 'ignore' });
    procs.push(other);
    const r = await sh(join(H.app, 'install.sh'), H.h, ['--version', '1.1.0', '--wait-pid', String(other.pid)], { DOCKER_AGENT_DESKTOP_WAIT_SECONDS: '1' });
    expect(r.code).toBe(1);
    expect(r.err).toContain('did not close within 1 s');
    expect(H.info().version).toBe('1.0.0');
    expect(readdirSync(join(H.h, '.local', 'opt'))).toEqual(['docker-agent-desktop']);
  });

  it('restores the old version when the new one cannot be put in place', async () => {
    releases['1.0.0'] = makeRelease('1.0.0');
    releases['1.1.0'] = makeRelease('1.1.0');
    const H = home();
    expect((await sh(bootstrap('1.0.0'), H.h, [])).code).toBe(0);
    // A mv that fails for the staged folder only.
    const shim = tmp('install-shim-');
    writeFileSync(join(shim, 'mv'), '#!/bin/sh\nfor a; do case "$a" in *docker-agent-desktop.new.*) exit 1;; esac; done\nexec /usr/bin/mv "$@"\n');
    chmodSync(join(shim, 'mv'), 0o755);
    const r = await sh(join(H.app, 'install.sh'), H.h, ['--version', '1.1.0'], { PATH: `${shim}:/usr/bin:/bin` });
    expect(r.code).toBe(1);
    expect(r.err).toContain('the previous install was restored');
    expect(H.info().version).toBe('1.0.0');
    expect(readdirSync(join(H.h, '.local', 'opt'))).toEqual(['docker-agent-desktop']);
  });

  it('refuses a tampered archive, an unsafe archive, an incomplete archive and an unknown version', async () => {
    const H = home();
    const tampered = makeRelease('2.0.0');
    writeFileSync(join(tampered, 'docker-agent-desktop-2.0.0-linux-x64.tar.gz'), 'not the archive');
    releases['2.0.0'] = tampered;
    let r = await sh(bootstrap('2.0.0'), H.h, []);
    expect(r.code).toBe(1);
    expect(r.err).toContain('Checksum mismatch for docker-agent-desktop-2.0.0-linux-x64.tar.gz');

    releases['2.0.1'] = makeRelease('2.0.1', { unsafe: true });
    r = await sh(bootstrap('2.0.1'), H.h, []);
    expect(r.code).toBe(1);
    expect(r.err).toContain('contains unsafe paths');

    releases['2.0.2'] = makeRelease('2.0.2', { omitExe: true });
    r = await sh(bootstrap('2.0.2'), H.h, []);
    expect(r.code).toBe(1);
    expect(r.err).toContain('has no docker-agent-desktop-app');

    r = await sh(bootstrap('9.9.9'), H.h, []);
    expect(r.code).toBe(1);
    expect(r.err).toContain('Download failed');

    r = await sh(bootstrap('1.0.0'), H.h, ['--version', '1.0']);
    expect(r.code).toBe(1);
    expect(r.err).toContain('Invalid version 1.0');

    expect(existsSync(H.app)).toBe(false);
    const opt = join(H.h, '.local', 'opt');
    expect(existsSync(opt) ? readdirSync(opt) : []).toEqual([]); // no staging folder left
    expect(existsSync(H.bin)).toBe(false);
  });

  it('only downloads from this repository on GitHub or loopback', async () => {
    const H = home();
    const r = await sh(bootstrap('1.0.0'), H.h, [], { DOCKER_AGENT_DESKTOP_RELEASE_BASE: 'https://example.test/releases' });
    expect(r.code).toBe(1);
    expect(r.err).toContain('Refusing release address https://example.test/releases');
    // Found in review: a user part makes curl connect elsewhere; dot segments leave the repository.
    for (const bad of [
      `${origin.replace('http://', 'http://127.0.0.1:1@')}/download`,
      'https://github.com/bigbatmanorg/docker-agent-desktop/../../other/repo/releases/download',
      'http://127.0.0.1:x/download',
      `${origin}/download?x=1`,
    ]) {
      const b = await sh(bootstrap('1.0.0'), H.h, [], { DOCKER_AGENT_DESKTOP_RELEASE_BASE: bad });
      expect(b.code, bad).toBe(1);
      expect(b.err, bad).toContain(`Refusing release address ${bad}`);
    }
    expect(existsSync(H.app)).toBe(false);
  });

  it('puts the old version back when stopped by a signal in the middle of the swap', async () => {
    releases['1.0.0'] = makeRelease('1.0.0');
    releases['1.1.0'] = makeRelease('1.1.0');
    const H = home();
    expect((await sh(bootstrap('1.0.0'), H.h, [])).code).toBe(0);
    // A mv that, when the staged folder is moved in, stops the installer instead (like Ctrl+C).
    const shim = tmp('install-shim-');
    writeFileSync(join(shim, 'mv'), '#!/bin/sh\nfor a; do case "$a" in *docker-agent-desktop.new.*) kill -TERM $PPID; exit 1;; esac; done\nexec /usr/bin/mv "$@"\n');
    chmodSync(join(shim, 'mv'), 0o755);
    const r = await sh(join(H.app, 'install.sh'), H.h, ['--version', '1.1.0'], { PATH: `${shim}:/usr/bin:/bin` });
    expect(r.code).not.toBe(0);
    expect(H.info().version).toBe('1.0.0');
    expect(readdirSync(join(H.h, '.local', 'opt'))).toEqual(['docker-agent-desktop']);
  });

  it('refuses a data folder that is not an absolute folder of its own', async () => {
    const H = home();
    for (const bad of ['relative/dir', H.h, `${H.h}/`, '/', `${H.h}/x/../`]) {
      const r = await sh(bootstrap('1.0.0'), H.h, ['--purge', '--yes'], { DOCKER_AGENT_DESKTOP_HOME: bad });
      expect(r.code, bad).toBe(1);
      expect(r.err, bad).toMatch(/DOCKER_AGENT_DESKTOP_HOME must/);
    }
    expect(existsSync(H.h)).toBe(true);
  });

  it('installs from local release files (--from, or beside the script) without a server', async () => {
    const rel = makeRelease('1.3.0');
    const H = home();
    let r = await sh(join(rel, 'install.sh'), H.h, [], { DOCKER_AGENT_DESKTOP_RELEASE_BASE: `${origin}/nothing-here` });
    expect(r.code, r.err).toBe(0);
    expect(H.info()).toMatchObject({ version: '1.3.0', source: 'local' });
    const H2 = home();
    r = await sh(join(__dirname, '..', 'installers', 'install.sh'), H2.h, ['--from', rel, '--version', '1.3.0']);
    expect(r.code, r.err).toBe(0);
    // The unversioned source-tree script needs to be told what to install.
    r = await sh(join(__dirname, '..', 'installers', 'install.sh'), H2.h, []);
    expect(r.code).toBe(1);
    expect(r.err).toContain('This installer comes from the source tree');
  });

  it('moves a pre-1.0.0 install out of the WebKit folder and keeps the WebKit storage', async () => {
    releases['1.0.0'] = makeRelease('1.0.0');
    const H = home();
    mkdirSync(join(H.webkit, 'storage'), { recursive: true });
    copyFileSync(SLEEP, join(H.webkit, 'docker-agent-desktop-app'));
    for (const f of ['resources.neu', 'docker-agent.png']) writeFileSync(join(H.webkit, f), 'old');
    writeFileSync(join(H.webkit, 'docker-agent-desktop.log'), 'legacy log\n');
    writeFileSync(join(H.webkit, 'storage', 'salt'), 'webkit');
    mkdirSync(join(H.h, '.local', 'bin'), { recursive: true });
    writeFileSync(H.bin, `#!/bin/sh\nexec '${join(H.webkit, 'docker-agent-desktop-app')}' "$@"\n`);

    const r = await sh(bootstrap('1.0.0'), H.h, []);
    expect(r.code, r.err).toBe(0);
    expect(readdirSync(H.webkit)).toEqual(['storage']);
    expect(readFileSync(join(H.webkit, 'storage', 'salt'), 'utf8')).toBe('webkit');
    expect(readFileSync(join(H.app, 'docker-agent-desktop.log'), 'utf8')).toBe('legacy log\n');
    expect(readFileSync(H.bin, 'utf8')).toContain(H.exe);
  });

  it('uninstall keeps the data; purge asks, then deletes only what is ours', async () => {
    releases['1.0.0'] = makeRelease('1.0.0');
    const H = home();
    expect((await sh(bootstrap('1.0.0'), H.h, [])).code).toBe(0);
    mkdirSync(H.user, { recursive: true });
    writeFileSync(join(H.user, 'settings.json'), '{}');
    mkdirSync(join(H.webkit, 'storage'), { recursive: true });
    const cache = join(H.h, '.cache', 'docker-agent-desktop-app');
    mkdirSync(cache, { recursive: true });
    const other = join(H.data, 'docker-agent-desktop');
    mkdirSync(other, { recursive: true });
    const otherCache = join(H.h, '.cache', 'docker-agent-desktop');
    mkdirSync(otherCache, { recursive: true });

    let r = await sh(H.bin, H.h, ['--uninstall']);
    expect(r.code, r.err).toBe(0);
    expect(existsSync(H.app)).toBe(false);
    expect(existsSync(H.bin)).toBe(false);
    expect(existsSync(H.desktop)).toBe(false);
    expect(existsSync(join(H.data, 'icons', 'hicolor', '256x256', 'apps', 'docker-agent-desktop.png'))).toBe(false);
    expect(readFileSync(join(H.user, 'settings.json'), 'utf8')).toBe('{}');

    expect((await sh(bootstrap('1.0.0'), H.h, [])).code).toBe(0); // reinstall
    r = await sh(H.bin, H.h, ['--purge']); // no terminal to confirm
    expect(r.code).toBe(1);
    expect(r.err).toContain('No terminal to confirm the purge');
    expect(existsSync(H.user)).toBe(true);
    expect(existsSync(H.app)).toBe(true);

    r = await sh(H.bin, H.h, ['--purge', '--yes']);
    expect(r.code, r.err).toBe(0);
    for (const gone of [H.app, H.user, H.webkit, cache, H.bin]) expect(existsSync(gone)).toBe(false);
    expect(existsSync(other)).toBe(true);
    expect(existsSync(otherCache)).toBe(true);
  });

  // KDE Plasma on Wayland: a KWin rule turns off KWin's title bar for this app only (found on the
  // user's desktop 2026-12-10). Uses KDE's own kwriteconfig, as the installer does.
  it.runIf(existsSync('/usr/bin/kwriteconfig6') || existsSync('/usr/bin/kwriteconfig5'))(
    'adds a KWin rule beside the user\'s own rules and removes only it on uninstall',
    async () => {
      releases['1.0.0'] = makeRelease('1.0.0');
      const H = home();
      const rules = join(H.h, '.config', 'kwinrulesrc');
      mkdirSync(join(H.h, '.config'), { recursive: true });
      const mine = '[General]\ncount=1\nrules=mine\n\n[mine]\nDescription=my rule\nwmclass=firefox\n';
      writeFileSync(rules, mine);

      expect((await sh(bootstrap('1.0.0'), H.h, [])).code).toBe(0);
      expect((await sh(bootstrap('1.0.0'), H.h, [])).code).toBe(0); // an update adds nothing twice
      const text = readFileSync(rules, 'utf8');
      expect(text).toContain('count=2\n');
      expect(text).toContain('rules=mine,docker-agent-desktop-frame\n');
      expect(text).toContain('[mine]\nDescription=my rule\nwmclass=firefox\n');
      const ours = text.slice(text.indexOf('[docker-agent-desktop-frame]'));
      for (const line of ['noborder=true', 'noborderrule=2', 'wmclass=docker-agent-desktop-app', 'wmclassmatch=1']) {
        expect(ours).toContain(`${line}\n`);
      }

      const r = await sh(H.bin, H.h, ['--uninstall']);
      expect(r.code, r.err).toBe(0);
      const after = readFileSync(rules, 'utf8');
      expect(after).not.toContain('docker-agent-desktop');
      expect(after).toContain('count=1\n');
      expect(after).toContain('rules=mine\n');
      expect(after).toContain('[mine]\nDescription=my rule\nwmclass=firefox\n');
    },
  );

  it('writes no KWin rule where KDE is not installed', async () => {
    releases['1.0.0'] = makeRelease('1.0.0');
    const H = home();
    // A PATH with every command of /usr/bin and /bin except KDE's config tools.
    const path = tmp('install-path-');
    for (const dir of ['/usr/bin', '/bin']) {
      for (const n of readdirSync(dir)) {
        if (/^k(write|read)config/.test(n) || existsSync(join(path, n))) continue;
        symlinkSync(join(dir, n), join(path, n));
      }
    }
    const r = await sh(bootstrap('1.0.0'), H.h, [], { PATH: path });
    expect(r.code, r.err).toBe(0);
    expect(existsSync(join(H.h, '.config', 'kwinrulesrc'))).toBe(false);
    expect((await sh(H.bin, H.h, ['--uninstall'], { PATH: path })).code).toBe(0);
  });

  it('refuses to purge while a process runs from the data folder', async () => {
    releases['1.0.0'] = makeRelease('1.0.0');
    const H = home();
    expect((await sh(bootstrap('1.0.0'), H.h, [])).code).toBe(0);
    mkdirSync(join(H.user, 'bin'), { recursive: true });
    copyFileSync(SLEEP, join(H.user, 'bin', 'docker-agent-desktop-bridge-test'));
    const svc = spawn(join(H.user, 'bin', 'docker-agent-desktop-bridge-test'), ['30'], { stdio: 'ignore' });
    procs.push(svc);
    await new Promise((r) => setTimeout(r, 200));
    const r = await sh(H.bin, H.h, ['--purge', '--yes']);
    expect(r.code).toBe(1);
    expect(r.err).toContain('Background services of Docker Agent are running');
    expect(existsSync(H.user)).toBe(true);
  });
});

describe('installer sources', () => {
  it('each has one version assignment for package.mjs to fill in', () => {
    expect(source.match(/^VERSION='@VERSION@'$/gm)).toHaveLength(1);
    const ps = readFileSync(join(__dirname, '..', 'installers', 'install.ps1'), 'utf8');
    expect(ps.match(/^\$BakedVersion = '@VERSION@'\r?$/gm)).toHaveLength(1);
  });
});
