// Writes resources/agents/_desktop/openui-lang.md from the component registry (roadmap milestone 14,
// docs/GENERATIVE-UI.md section 8). Run after changing src/openui/registry.ts or prompt.ts:
//   npm run gen:openui
// `npm test` fails while the committed file differs from a fresh generation.
// Node 22.18 or later loads the TypeScript modules directly (type stripping).
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const { openuiPrompt, estimateTokens } = await import('../src/openui/prompt.ts');
const { componentTable } = await import('../src/openui/registry.ts');
const { builtinCalls } = await import('../src/client/openui-text.ts');
// The app canvas guide (milestone 21) is embedded in docker-agent-desktop-bridge and returned by app_canvas_guide;
// the component table (milestone 25) lets check_canvas name unknown components and wrong choices,
// the call list (milestone 26) unknown @functions.
for (const [file, text] of [
  ['../resources/agents/_desktop/openui-lang.md', openuiPrompt()],
  ['../bridge/openui-components.json', `{\n${Object.entries(componentTable()).map(([k, v]) => ` ${JSON.stringify(k)}: ${JSON.stringify(v)}`).join(',\n')}\n}\n`],
  ['../bridge/openui-calls.json', `${JSON.stringify(builtinCalls())}\n`],
]) {
  const out = fileURLToPath(new URL(file, import.meta.url));
  writeFileSync(out, text);
  console.log(`wrote ${out}: ${text.length} characters, about ${estimateTokens(text)} tokens`);
}
