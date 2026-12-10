// Bundles the mock model server into .work/mock-model.mjs and starts it on port 18765
// (or the port given as the first argument). Prints its URL. Used by GUI checks.
import { spawn } from 'node:child_process';
import { buildSync } from 'esbuild';
import { mkdirSync } from 'node:fs';

mkdirSync('.work', { recursive: true });
buildSync({
  entryPoints: ['test/integration/mock-model-main.ts'],
  bundle: true, platform: 'node', format: 'esm', outfile: '.work/mock-model.mjs', logLevel: 'warning',
});
if (process.argv.includes('--build-only')) process.exit(0);
const child = spawn(process.execPath, ['.work/mock-model.mjs', ...process.argv.slice(2)], { stdio: 'inherit' });
child.on('exit', (code) => process.exit(code ?? 0));
for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => child.kill(s));
