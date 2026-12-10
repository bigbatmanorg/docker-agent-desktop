import { filesystem } from '@neutralinojs/lib';

const MAX_LOG_BYTES = 1024 * 1024;
const logPath = () => `${window.NL_PATH}/docker-agent-desktop.log`;

/** At start-up: if docker-agent-desktop.log is larger than 1 MB, move it to docker-agent-desktop.log.1 (replacing an older one). */
export async function rotateLog(): Promise<void> {
  try {
    const st = await filesystem.getStats(logPath());
    if (st.size <= MAX_LOG_BYTES) return;
    const old = `${logPath()}.1`;
    await filesystem.remove(old).catch(() => {});
    await filesystem.move(logPath(), old);
  } catch {
    // Missing log or failed rotation must never break the app.
  }
}

/** Appends a line to <install dir>/docker-agent-desktop.log (also used by the e2e update tests). */
export async function log(message: string): Promise<void> {
  const line = `${new Date().toISOString()} [${window.NL_APPVERSION}] ${message}\n`;
  console.log(line.trimEnd());
  try {
    await filesystem.appendFile(logPath(), line);
  } catch {
    // Logging must never break the app.
  }
}
