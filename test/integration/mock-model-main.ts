// Entry point of `npm run mock-model`: the mock model on a fixed port for GUI checks.
// MOCK_MODEL_KEY=<key> makes every request need `Authorization: Bearer <key>` (key checks).
// MOCK_MODEL_LOG=<file> appends one JSON line per model request: the model name, the parts of the
// last user message (text shortened, data URLs cut), the start of the system prompt, the last tool
// result, and whether it was a title request. MOCK_MODEL_GREP=<text> adds `hits`: how often that
// text occurs in the whole request (instruction checks on the lab machine).
import { appendFileSync } from 'node:fs';
import { startMockModelServer } from './mock-model-server.ts';

const port = Number(process.env.MOCK_MODEL_PORT || process.argv[2] || 18765);
const logFile = process.env.MOCK_MODEL_LOG;
const grep = process.env.MOCK_MODEL_GREP;
const server = await startMockModelServer({ port, ...(process.env.MOCK_MODEL_KEY ? { requireKey: process.env.MOCK_MODEL_KEY } : {}) });
console.log(server.url);
if (logFile) {
  let seen = 0;
  setInterval(() => {
    for (; seen < server.requests.length; seen++) {
      const body = server.requests[seen]!.body as { model?: string; messages?: { role: string; content?: unknown }[] };
      const msgs = body.messages ?? [];
      const title = JSON.stringify(msgs).includes('generates concise, descriptive titles');
      const user = [...msgs].reverse().find((m) => m.role === 'user');
      const content = typeof user?.content === 'string' ? user.content : JSON.stringify(user?.content ?? '');
      const short = content.replace(/data:([\w/+.-]+);base64,[A-Za-z0-9+/=]{20,}/g, 'data:$1;base64,…').slice(0, 400);
      // The last tool result of the request (memory recall checks), shortened.
      const lastTool = [...msgs].reverse().find((m) => m.role === 'tool');
      const tool = lastTool ? (typeof lastTool.content === 'string' ? lastTool.content : JSON.stringify(lastTool.content)).slice(0, 400) : undefined;
      // The start of the system prompt names the agent that runs (agent switch checks).
      const sys = msgs.find((m) => m.role === 'system');
      const system = typeof sys?.content === 'string' ? sys.content.slice(0, 60) : undefined;
      const hits = grep ? JSON.stringify(body).split(grep).length - 1 : undefined;
      appendFileSync(logFile, JSON.stringify({ at: new Date().toISOString(), model: body.model, title, user: short, ...(system !== undefined ? { system } : {}), ...(tool !== undefined ? { tool } : {}), ...(hits !== undefined ? { hits } : {}) }) + '\n');
    }
  }, 200);
}
process.on('SIGINT', () => void server.close().then(() => process.exit(0)));
process.on('SIGTERM', () => void server.close().then(() => process.exit(0)));
