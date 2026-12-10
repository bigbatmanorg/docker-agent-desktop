// Re-verifies every **[run]** fact of docs/DOCKER-AGENT-FACTS.md against a docker-agent binary
// (roadmap 0.3 milestone 5; step 2 of "Bumping the pin").
//
//   node scripts/verify-facts.mjs                     the pinned docker-agent (fetched if missing)
//   DOCKER_AGENT_DESKTOP_RUNTIME=<path> node scripts/verify-facts.mjs  another binary
//
// 1. Server facts (scripts/facts/server-facts.ts): docker-agent directly, with the mock model.
// 2. Facts the integration suites verify through the helper and src/client: model override,
//    safety policies, steering, follow-up, attachments (composer), fork (chats), cancel and
//    usage (chat), agent file checks (agents), delegation to sub-agents (teams).
import { execFileSync, spawnSync } from 'node:child_process';
import { buildSync } from 'esbuild';
import { existsSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';

const runtime = process.env.DOCKER_AGENT_DESKTOP_RUNTIME || execFileSync(process.execPath, ['scripts/fetch-runtime.mjs'], { encoding: 'utf8' }).trim();
const bridge = resolve('dist', 'bridge', process.platform === 'win32' ? 'docker-agent-desktop-bridge-win_x64.exe' : 'docker-agent-desktop-bridge-linux_x64');
if (!existsSync(bridge)) execFileSync(process.execPath, ['scripts/build-bridge.mjs'], { stdio: 'inherit' });

mkdirSync('.work', { recursive: true });
buildSync({ entryPoints: ['scripts/facts/server-facts.ts'], bundle: true, platform: 'node', format: 'esm', outfile: '.work/server-facts.mjs', logLevel: 'warning' });
const env = { ...process.env, DOCKER_AGENT_DESKTOP_RUNTIME: runtime, DOCKER_AGENT_DESKTOP_BRIDGE: bridge };

console.log(`docker-agent: ${runtime}\n\n1. Server facts`);
const a = spawnSync(process.execPath, ['.work/server-facts.mjs'], { env, stdio: 'inherit' });

console.log('\n2. Facts verified by the integration suites');
const suites = ['test/integration/chat.test.ts', 'test/integration/composer.test.ts', 'test/integration/chats.test.ts', 'test/integration/agents.test.ts', 'test/integration/teams.test.ts', 'test/integration/openui.test.ts'];
const npx = process.platform === 'win32' ? 'npx.cmd' : 'npx';
const b = spawnSync(npx, ['vitest', 'run', '--reporter=verbose', ...suites], { env, stdio: 'inherit', shell: process.platform === 'win32' });

const ok = a.status === 0 && b.status === 0;
console.log(`\nverify-facts: ${ok ? 'all facts hold' : 'FAILED'} (server facts ${a.status === 0 ? 'passed' : 'failed'}, suites ${b.status === 0 ? 'passed' : 'failed'})`);
process.exit(ok ? 0 : 1);
