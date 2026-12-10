// The only way a path reaches a command line (docs/ARCHITECTURE.md). Only paths derived from
// the install folder or DOCKER_AGENT_DESKTOP_HOME, and constant URLs from lock files, are quoted with it; user,
// model and file content never reach a command line.
import { isWindows } from './paths.ts';

/**
 * Linux: single quotes, refusing a path that contains `'`.
 * Windows: double quotes, refusing `"` and `%` (cmd.exe expands %VAR% inside quotes).
 * Control characters are refused on both.
 */
export function quotePath(path: string, win = isWindows()): string {
  if (path === '' || /[\x00-\x1f]/.test(path)) throw new Error(`refusing to quote path ${JSON.stringify(path)}`);
  if (win) {
    if (/["%]/.test(path)) throw new Error(`refusing to quote path containing " or %: ${path}`);
    return `"${path}"`;
  }
  if (path.includes("'")) throw new Error(`refusing to quote path containing ': ${path}`);
  return `'${path}'`;
}
