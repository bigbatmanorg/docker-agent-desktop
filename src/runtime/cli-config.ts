// The Docker Agent CLI configuration (~/.config/cagent), shared read-only when settings.cliConfig is
// on: docker-agent itself reads its config.yaml and .env. Docker Agent reads config.yaml only to show what
// will be used (the default model and provider names); nothing here decides how the engine runs.
import { exists, readText } from '../platform/fs.ts';
import { join } from '../platform/paths.ts';

export interface CliConfigInfo {
  dir: string;
  /** config.yaml exists in dir */
  found: boolean;
  defaultModel: string | null;
  providers: string[];
  /** .env exists in dir (its contents are never read) */
  envFile: boolean;
  /** config.yaml could not be read */
  error: string | null;
}

const unquote = (v: string) => v.trim().replace(/\s+#.*$/, '').replace(/^(['"])(.*)\1$/, '$2');

/** The top-level default_model and the names under the top-level providers: block. */
export function parseCliConfig(text: string): { defaultModel: string | null; providers: string[] } {
  let defaultModel: string | null = null;
  const providers: string[] = [];
  let inProviders = false;
  let indent = -1;
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim() || line.trim().startsWith('#')) continue;
    const top = /^([A-Za-z_][\w-]*):(.*)$/.exec(line);
    if (top) {
      inProviders = top[1] === 'providers';
      indent = -1;
      if (top[1] === 'default_model' && unquote(top[2]!)) defaultModel = unquote(top[2]!);
      continue;
    }
    if (!inProviders) continue;
    const m = /^(\s+)([^\s:#][^:]*):\s*(#.*)?$/.exec(line);
    if (!m) continue;
    if (indent < 0) indent = m[1]!.length;
    if (m[1]!.length === indent) providers.push(unquote(m[2]!));
  }
  return { defaultModel, providers };
}

export async function cliConfigInfo(dir: string, fs = { exists, readText }): Promise<CliConfigInfo> {
  const file = join(dir, 'config.yaml');
  const info: CliConfigInfo = { dir, found: false, defaultModel: null, providers: [], envFile: await fs.exists(join(dir, '.env')), error: null };
  if (!(await fs.exists(file))) return info;
  info.found = true;
  try {
    Object.assign(info, parseCliConfig(await fs.readText(file)));
  } catch (e) {
    info.error = `Could not read ${file}: ${e instanceof Error ? e.message : String(e)}`;
  }
  return info;
}
