// Fails early with a clear message when Node is older than the test tools need.
// jsdom 31 (component tests) needs "^22.22.2 || ^24.15.0 || >=26.0.0"; older Node makes the
// component test file fail to load instead of failing a test.
const [maj, min, pat] = process.versions.node.split('.').map(Number);
const at = (a, b, c) => maj > a || (maj === a && (min > b || (min === b && pat >= c)));
const ok = maj >= 26 || (maj === 24 && at(24, 15, 0)) || (maj === 22 && at(22, 22, 2));
if (!ok) {
  console.error(`Node ${process.versions.node} is too old for the tests: use Node 22.22.2 or newer (22.x), 24.15 or newer, or 26+.`);
  process.exit(1);
}
