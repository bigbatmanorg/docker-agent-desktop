// What the Docker Agent CLI configuration names (1.2 M3), for the model menus while it is used
// instead of the providers set up here: its default model and its provider names. Read again each
// time a model menu opens; `.env` is never read.
import { useEffect } from 'react';
import { create } from 'zustand';
import { useSettings } from './settings.ts';
import { cliConfigDir } from '../platform/paths.ts';
import { cliConfigInfo, type CliConfigInfo } from '../runtime/cli-config.ts';
import { log } from '../log.ts';

interface CliConfigState {
  info: CliConfigInfo | null;
  load(): Promise<void>;
}

/**
 * The CLI configuration as last read while it is on (null while off or not read yet); `reread`
 * reads it again whenever it changes (a menu opening).
 */
export function useCliInfo(reread: unknown = null): CliConfigInfo | null {
  const on = useSettings((s) => s.settings.cliConfig);
  const info = useCliConfig((s) => s.info);
  const load = useCliConfig((s) => s.load);
  useEffect(() => {
    if (on) void load();
  }, [on, reread, load]);
  return on ? info : null;
}

export const useCliConfig = create<CliConfigState>((set) => ({
  info: null,
  async load() {
    try {
      set({ info: await cliConfigInfo(await cliConfigDir()) });
    } catch (e) {
      await log(`settings: could not read the CLI configuration: ${e instanceof Error ? e.message : String(e)}`);
    }
  },
}));
