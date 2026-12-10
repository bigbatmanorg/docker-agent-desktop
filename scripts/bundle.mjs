// Bundles src/main.tsx into resources/js/main.js (esbuild, IIFE).
//   node scripts/bundle.mjs            development: source map, not minified
//   node scripts/bundle.mjs --release  release: minified, no source map
// Both define process.env.NODE_ENV as "production", so React's production build is used and
// OpenUI's development-only devtools (react-lang loads them when NODE_ENV is "development") never
// enter a bundle (docs/GENERATIVE-UI.md section 13).
// zod's locale index re-exports about 45 languages (264 KB minified) that stay in the bundle because
// @openuidev/lang-core imports zod's namespace objects. Docker Agent shows no zod messages, so the index is
// replaced by English only.
// @openuidev/lang-core keeps its opt-in runtime telemetry (PostHog host and key) in one small shared
// module. It is off unless OPENUI_RUNTIME_TELEMETRY_ENABLED is set, which a webview never has, but
// the release must not contain the host or the key at all (roadmap milestone 14, spec section 13):
// the module is replaced by one whose telemetry is always off. The build fails when the module's
// exports differ from the pinned 1.2.0, so a new version is checked by hand first.
// After a release build, the bundle is checked for PostHog, a `phc_` key and OpenUI's devtools (the
// development bundle is not minified, so dead code such as the devtools bootstrap stays in it).
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { build } from 'esbuild';

const release = process.argv.includes('--release');

const zodEnglishOnly = {
  name: 'zod-english-only',
  setup(b) {
    b.onResolve({ filter: /[\\/]locales[\\/]index\.js$|^\.\.\/locales\/index\.js$/ }, (args) =>
      /[\\/]node_modules[\\/]zod[\\/]/.test(args.importer) ? { path: 'zod-locales', namespace: 'docker-agent-desktop-zod' } : undefined,
    );
    b.onLoad({ filter: /.*/, namespace: 'docker-agent-desktop-zod' }, () => ({
      contents: "export { default as en } from 'zod/v4/locales/en.js';",
      resolveDir: process.cwd(),
    }));
  },
};

const TELEMETRY_EXPORTS = 'export { isTelemetryDisabled as a, isRuntimeTelemetryEnabled as i, TELEMETRY_REQUEST_TIMEOUT_MS as n, isTruthyEnv as o, getPostHogConfig as r, normalizeProjectIdentity as s, PROJECT_ID_SALT as t };';

const openuiTelemetryOff = {
  name: 'openui-telemetry-off',
  setup(b) {
    b.onLoad({ filter: /[\\/]@openuidev[\\/]lang-core[\\/]dist[\\/]shared-[^\\/]+\.mjs$/ }, (args) => {
      const original = readFileSync(args.path, 'utf8');
      if (!original.includes(TELEMETRY_EXPORTS)) throw new Error(`${args.path}: unexpected exports; check the telemetry module of this @openuidev/lang-core version`);
      return {
        contents: [
          'const off = () => false;',
          'const getPostHogConfig = () => { throw new Error("OpenUI telemetry is not part of Docker Agent"); };',
          'const timeout = 0;',
          'export { off as a, off as i, timeout as n, off as o, getPostHogConfig as r };',
          'export const s = () => "";',
          'export const t = "";',
        ].join('\n'),
        loader: 'js',
      };
    });
  },
};

const result = await build({
  entryPoints: ['src/main.tsx'],
  outfile: 'resources/js/main.js',
  bundle: true,
  format: 'iife',
  target: 'es2022',
  jsx: 'automatic',
  define: { 'process.env.NODE_ENV': '"production"' },
  minify: release,
  sourcemap: !release,
  plugins: [zodEnglishOnly, openuiTelemetryOff],
  logLevel: 'warning',
  metafile: true,
});

// The npm packages that ended up in the bundle, for THIRD_PARTY_NOTICES.md (scripts/gen-notices.mjs).
const bundled = new Set();
for (const input of Object.keys(result.metafile.inputs)) {
  const m = /(?:^|\/)node_modules\/((?:@[^/]+\/)?[^/]+)\//.exec(input);
  if (m) bundled.add(m[1]);
}
mkdirSync('dist', { recursive: true });
writeFileSync('dist/bundled-packages.json', JSON.stringify([...bundled].sort(), null, 2) + '\n');

const out = release ? readFileSync('resources/js/main.js', 'utf8') : '';
const banned = [/posthog/i, /phc_[A-Za-z0-9]/, /cloudfront\.net/, /openuidev\/devtools/, /openui\.devtools\.autoMount/];
const found = banned.filter((re) => re.test(out));
if (found.length) {
  console.error(`bundle: resources/js/main.js contains ${found.join(', ')}`);
  process.exit(1);
}
