// Chat screen: this folder's chats on the left, the selected conversation on the right.
import { Bot, ListChecks, MessagesSquare, Settings as Gear } from 'lucide-react';
import { useAgents } from '../../stores/agents.ts';
import { AgentsScreen } from '../agents/AgentsScreen.tsx';
import { AboutButton } from '../AboutDialog.tsx';
import { UpdateDialog, UpdateNotice } from '../UpdateNotice.tsx';
import { useConversations } from '../../stores/conversations.ts';
import { useRuntime } from '../../stores/runtime.ts';
import type { KeyChanges, ProviderSettings } from '../../runtime/providers.ts';
import { useSettings } from '../../stores/settings.ts';
import type { Accent } from '../../runtime/accent.ts';
import type { Theme } from '../appearance.ts';
import { useStartup } from '../../stores/startup.ts';
import { Button } from '../kit/button.tsx';
import { Dialog, DialogContent, DialogTitle } from '../kit/dialog.tsx';
import { TooltipProvider } from '../kit/menu.tsx';
import { EmptyState } from '../kit/misc.tsx';
import { Providers } from '../setup/Providers.tsx';
import { Appearance } from '../setup/Appearance.tsx';
import { Instructions } from '../setup/Instructions.tsx';
import { WebSearch } from '../setup/WebSearch.tsx';
import { ConversationView } from './ConversationView.tsx';
import { ProjectTree } from './ProjectTree.tsx';
import { workspaceActions } from '../../stores/workspace.ts';
import { useRuns } from '../../stores/runs.ts';
import { isActiveRun } from '../../client/managed.ts';
import { RunsScreen } from '../RunsScreen.tsx';
import { BackgroundService } from '../setup/BackgroundService.tsx';
import { CliConfig, type CliConfigProps } from '../setup/CliConfig.tsx';

export interface ChatScreenProps {
  onReloadAgents(): void;
  onOpenSetup(): void;
  onCloseSetup(): void;
  onSaveProviders(next: ProviderSettings, keys: KeyChanges): Promise<void>;
  onSaveAppearance(patch: { theme?: Theme; accent?: Accent }): Promise<void>;
  onSaveSearchUrl(url: string): Promise<'done' | 'cancelled'>;
  cliConfig: CliConfigProps;
}

export function ChatScreen(props: ChatScreenProps) {
  const selected = useConversations((s) => s.selected);
  const createError = useConversations((s) => s.createError);
  const setupOpen = useStartup((s) => s.setupOpen);
  const savedKeys = useStartup((s) => s.savedKeys);
  const settings = useSettings((s) => s.settings);
  const view = useAgents((s) => s.view);
  const setView = useAgents((s) => s.setView);
  const toggleAgents = () => {
    if (view === 'agents') return setView('chats');
    // The Agents screen opens on the selected chat's folder (or the folder last used).
    const folder = useConversations.getState().selected?.folder ?? useRuntime.getState().folder;
    if (folder) void workspaceActions().showAgents(folder);
    else setView('agents');
  };
  return (
    <TooltipProvider delayDuration={400}>
      <div className="flex h-full">
        <aside className="flex w-72 shrink-0 flex-col gap-2 border-r bg-sidebar p-2">
          <div className="flex items-center gap-1">
            {/* The app's name is in the title bar (src/ui/TitleBar.tsx). */}
            <span className="flex-1" />
            <Button size="icon-sm" variant={view === 'agents' ? 'secondary' : 'ghost'} aria-label="Agents" title="Agents" aria-pressed={view === 'agents'} onClick={toggleAgents}>
              <Bot />
            </Button>
            <Button size="icon-sm" variant="ghost" aria-label="Settings" title="Settings" onClick={props.onOpenSetup}>
              <Gear />
            </Button>
            <RunsButton active={view === 'runs'} onClick={() => setView(view === 'runs' ? 'chats' : 'runs')} />
            <AboutButton />
          </div>
          <UpdateNotice />
          <UpdateDialog />
          {createError ? <div className="rounded bg-destructive/10 px-2 py-1 text-xs text-destructive" role="alert">{createError}</div> : null}
          <ProjectTree />
        </aside>
        <main className="flex min-w-0 flex-1 flex-col">
          <div className="min-h-0 flex-1">
          {view === 'runs' ? (
            <RunsScreen />
          ) : view === 'agents' ? (
            <AgentsScreen />
          ) : selected ? (
            <ConversationView key={selected.sessionId} sessionId={selected.sessionId} />
          ) : (
            <EmptyState icon={<MessagesSquare />} title="No chat selected">
              Choose a chat on the left, or start one with “+” next to a folder.
            </EmptyState>
          )}
          </div>
        </main>
      </div>
      <Dialog open={setupOpen} onOpenChange={(o) => (o ? props.onOpenSetup() : props.onCloseSetup())}>
        <DialogContent wide>
          <DialogTitle className="text-lg font-semibold">Settings</DialogTitle>
          <Appearance onSave={props.onSaveAppearance} />
          <div className="border-t pt-4" />
          <Providers settings={settings} savedKeys={savedKeys} onSave={props.onSaveProviders} onCancel={props.onCloseSetup} cliConfig={settings.cliConfig}
            more={<div className="flex flex-col gap-4"><WebSearch onSave={props.onSaveSearchUrl} /><div className="border-t pt-4"><Instructions folder={selected?.folder ?? null} /></div><div className="border-t pt-4"><BackgroundService /></div><div className="border-t pt-4"><CliConfig {...props.cliConfig} /></div></div>} />
        </DialogContent>
      </Dialog>
    </TooltipProvider>
  );
}

/** The Runs view button; shows how many background runs are going (also from closed windows). */
function RunsButton({ active, onClick }: { active: boolean; onClick(): void }) {
  const open = useRuns((s) => Object.values(s.byFolder).reduce((n, f) => n + f.runs.filter(isActiveRun).length, 0));
  const waiting = useRuns((s) => Object.values(s.byFolder).reduce((n, f) => n + f.runs.filter((r) => r.state === 'waiting').length, 0));
  const label = `Runs${open ? `: ${open} open${waiting ? `, ${waiting} waiting for you` : ''}` : ''}`;
  return (
    <Button size="icon-sm" variant={active ? 'secondary' : 'ghost'} aria-label={label} title={label} aria-pressed={active} onClick={onClick} className="relative">
      <ListChecks />
      {open ? <span className={`absolute -right-0.5 -top-0.5 rounded-full px-1 text-[9px] leading-tight text-white ${waiting ? 'bg-warning' : 'bg-primary'}`}>{open}</span> : null}
    </Button>
  );
}
