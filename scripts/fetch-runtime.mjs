// Downloads the pinned docker-agent binary for this platform into .work/runtime/<tag>/, checks its
// SHA-256, makes it executable and prints its path. Skips the download when the file is already
// there with the right hash. Used by tests and checks (DOCKER_AGENT_DESKTOP_RUNTIME), not by the app.
//
//   node scripts/fetch-runtime.mjs                       the pinned tag (src/runtime.lock.json)
//   node scripts/fetch-runtime.mjs --tag v1.170.0        another release; names, sizes and SHA-256
//                                                        digests come from the GitHub release API
//   node scripts/fetch-runtime.mjs --tag v1.170.0 --write-lock
//                                                        also writes src/runtime.lock.json (bump)
import { createHash } from 'node:crypto';
import { chmodSync, copyFileSync, createReadStream, existsSync, mkdirSync, renameSync, rmSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { writeFileSync } from 'node:fs';
import pinned from '../src/runtime.lock.json' with { type: 'json' };

const arg = (name) => {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : null;
};

/** Lock entries for a release, from the GitHub API (the digest field is "sha256:<hex>"). */
async function lockFor(tag) {
  const headers = { Accept: 'application/vnd.github+json', ...(process.env.GH_TOKEN ? { Authorization: `Bearer ${process.env.GH_TOKEN}` } : {}) };
  const res = await fetch(`https://api.github.com/repos/docker/docker-agent/releases/tags/${encodeURIComponent(tag)}`, { headers });
  if (!res.ok) throw new Error(`release ${tag}: HTTP ${res.status}`);
  const rel = await res.json();
  const pick = (name) => {
    const a = rel.assets.find((x) => x.name === name);
    if (!a || !/^sha256:[0-9a-f]{64}$/.test(a.digest ?? '')) throw new Error(`release ${tag}: asset ${name} or its digest is missing`);
    return { name, url: a.browser_download_url, sha256: a.digest.slice(7), size: a.size };
  };
  return { tag, assets: { linux_x64: pick('docker-agent-linux-amd64'), win_x64: pick('docker-agent-windows-amd64.exe') } };
}

const wanted = arg('--tag');
const lock = wanted && wanted !== pinned.tag ? await lockFor(wanted) : pinned;
if (process.argv.includes('--write-lock')) {
  writeFileSync(new URL('../src/runtime.lock.json', import.meta.url), JSON.stringify(lock, null, 2) + '\n');
  console.error(`src/runtime.lock.json now pins ${lock.tag}`);
}

const platform = process.platform === 'win32' ? 'win_x64' : process.platform === 'linux' ? 'linux_x64' : null;
if (!platform || process.arch !== 'x64') throw new Error(`unsupported platform ${process.platform}/${process.arch}`);
const asset = lock.assets[platform];
const dir = resolve('.work', 'runtime', lock.tag);
const out = join(dir, platform === 'win_x64' ? 'docker-agent.exe' : 'docker-agent');
// Optional local copy of the pinned Linux binary (DOCKER_AGENT_DESKTOP_RUNTIME_LOCAL_COPY); used when its hash matches.
const localCopy = process.env.DOCKER_AGENT_DESKTOP_RUNTIME_LOCAL_COPY ?? '';

function sha256(path) {
  return new Promise((ok, fail) => {
    const h = createHash('sha256');
    createReadStream(path).on('data', (d) => h.update(d)).on('end', () => ok(h.digest('hex'))).on('error', fail);
  });
}

async function main() {
  mkdirSync(dir, { recursive: true });
  if (existsSync(out) && (await sha256(out)) === asset.sha256) {
    console.log(out);
    return;
  }
  const part = `${out}.part`;
  rmSync(part, { force: true });
  if (platform === 'linux_x64' && existsSync(localCopy) && (await sha256(localCopy)) === asset.sha256) {
    copyFileSync(localCopy, part);
  } else {
    console.error(`downloading ${asset.url} (${asset.size} bytes)`);
    const res = await fetch(asset.url, { redirect: 'follow' });
    if (!res.ok) throw new Error(`download failed: HTTP ${res.status}`);
    await writeFile(part, Buffer.from(await res.arrayBuffer()));
  }
  const got = await sha256(part);
  if (got !== asset.sha256) {
    rmSync(part, { force: true });
    throw new Error(`checksum mismatch for ${asset.name}: got ${got}`);
  }
  if (platform !== 'win_x64') chmodSync(part, 0o755);
  renameSync(part, out);
  console.log(out);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : String(e));
  process.exit(1);
});
