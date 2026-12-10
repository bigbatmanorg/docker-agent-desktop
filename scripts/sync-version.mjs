// Single source of truth for the version is package.json.
// Copies it into neutralino.config.json (which ends up inside resources.neu
// and becomes NL_APPVERSION at runtime).
import { readFileSync, writeFileSync } from 'node:fs';

const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
const cfgPath = 'neutralino.config.json';
const cfg = JSON.parse(readFileSync(cfgPath, 'utf8'));
if (cfg.version !== pkg.version) {
  cfg.version = pkg.version;
  writeFileSync(cfgPath, JSON.stringify(cfg, null, 2) + '\n');
  console.log(`neutralino.config.json version -> ${pkg.version}`);
}
