// The Settings page (1.1 M1; a dialog before): appearance, providers, web search, instructions, the
// background service and the CLI configuration, with the same components as the dialog had.
import type { Accent } from '../runtime/accent.ts';
import type { KeyChanges, ProviderSettings } from '../runtime/providers.ts';
import { useConversations } from '../stores/conversations.ts';
import { useRuntime } from '../stores/runtime.ts';
import { useSettings } from '../stores/settings.ts';
import { useStartup } from '../stores/startup.ts';
import type { Theme } from './appearance.ts';
import { Appearance } from './setup/Appearance.tsx';
import { BackgroundService } from './setup/BackgroundService.tsx';
import { CliConfig, type CliConfigProps } from './setup/CliConfig.tsx';
import { CliShare, type CliShareProps } from './setup/CliShare.tsx';
import { Instructions } from './setup/Instructions.tsx';
import { Providers } from './setup/Providers.tsx';
import { WebSearch } from './setup/WebSearch.tsx';

export interface SettingsPageProps {
  onSaveProviders(next: ProviderSettings, keys: KeyChanges): Promise<void>;
  onSaveAppearance(patch: { theme?: Theme; accent?: Accent }): Promise<void>;
  onSaveSearchUrl(url: string): Promise<'done' | 'cancelled'>;
  /** Leaves the page (the providers form's Cancel). */
  onLeave(): void;
  cliConfig: CliConfigProps;
  cliShare: CliShareProps;
}

export function SettingsPage(props: SettingsPageProps) {
  const settings = useSettings((s) => s.settings);
  const savedKeys = useStartup((s) => s.savedKeys);
  const folder = useConversations((s) => s.selected?.folder) ?? useRuntime.getState().folder;
  return (
    <div className="h-full overflow-y-auto" aria-label="Settings">
      <div className="mx-auto flex max-w-4xl flex-col gap-3 p-6">
        <h1 className="text-lg font-semibold">Settings</h1>
        <Appearance onSave={props.onSaveAppearance} />
        <div className="border-t pt-4" />
        <Providers
          settings={settings}
          savedKeys={savedKeys}
          onSave={props.onSaveProviders}
          onCancel={props.onLeave}
          cliConfig={settings.cliConfig}
          more={
            <div className="flex flex-col gap-4">
              <WebSearch onSave={props.onSaveSearchUrl} />
              <div className="border-t pt-4"><Instructions folder={folder ?? null} /></div>
              <div className="border-t pt-4"><BackgroundService /></div>
              <div className="border-t pt-4"><CliShare {...props.cliShare} /></div>
              <div className="border-t pt-4"><CliConfig {...props.cliConfig} /></div>
            </div>
          }
        />
      </div>
    </div>
  );
}
