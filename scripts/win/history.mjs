// Prints the chats of a sessions.db through docker-agent-desktop-bridge + docker-agent (checks on the lab machine).
//   node history.mjs <docker-agent-desktop-bridge> <docker-agent> <DOCKER_AGENT_DESKTOP_HOME> <project dir key> <folder>
import { spawn } from 'node:child_process';
import { join } from 'node:path';

const [bridge, runtime, home, key, folder] = process.argv.slice(2);
const p = join(home, 'projects', key);
const helper = spawn(bridge, ['serve'], { stdio: ['pipe', 'pipe', 'inherit'] });
helper.stdin.write(JSON.stringify({
  runtime, agentsDir: join(p, 'agents'), workingDir: folder, sessionDb: join(p, 'sessions.db'),
  configDir: join(home, 'engine', 'config'), dataDir: join(home, 'engine', 'data'), cacheDir: join(home, 'engine', 'cache'),
  envFile: '', env: {}, allowedOrigin: 'http://127.0.0.1:1', logFile: join(home, 'history-check.log'), hostPid: process.pid,
}) + '\n');
const ready = await new Promise((ok, fail) => {
  let buf = '';
  helper.stdout.on('data', (d) => {
    buf += d;
    for (const line of buf.split('\n').slice(0, -1)) {
      const ev = JSON.parse(line);
      if (ev.event === 'ready') ok(ev);
      if (ev.event === 'error') fail(new Error(ev.message));
    }
    buf = buf.slice(buf.lastIndexOf('\n') + 1);
  });
});
const get = async (path) => (await fetch(`http://127.0.0.1:${ready.port}${path}`, { headers: { Authorization: `Bearer ${ready.token}` } })).json();
for (const s of await get('/api/sessions')) {
  const full = await get(`/api/sessions/${s.id}`);
  console.log(`session ${s.id} "${s.title}"`);
  for (const m of full.messages ?? []) {
    const msg = m.message ?? {};
    const tools = (msg.tool_calls ?? []).map((t) => t.function?.name).join(',');
    console.log(`  ${msg.role}${m.agent_name ? `(${m.agent_name})` : ''}: ${JSON.stringify(String(msg.content ?? '').slice(0, 120))}${tools ? ` tools=${tools}` : ''}`);
  }
}
helper.stdin.end();
