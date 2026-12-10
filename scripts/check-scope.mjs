import { existsSync, readFileSync, readdirSync } from 'node:fs';
import assert from 'node:assert/strict';
assert(!existsSync('.github/workflows') || readdirSync('.github/workflows').length === 0, 'Cloud workflows forbidden');
for (const f of ['assistant','team','builder']) assert(!/args: \[canvas-tools\]|args: \[script-tools|check_canvas/.test(readFileSync(`resources/agents/${f}.yaml`,'utf8')), `Excluded tools exposed in ${f}`);
assert(!existsSync('src/ui/canvas'), 'Canvas is out of scope');
assert(!/case "(canvas-tools|canvas-call|canvas-read|script-tools)":/.test(readFileSync('bridge/main.go','utf8')), 'Excluded execution route');
console.log('Scope checks passed');
