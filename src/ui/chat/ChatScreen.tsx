// The window once it runs (1.1 M1). Left: "New chat", search, Starred and the folders with their
// chats, and at the bottom the buttons of the pages (Agents, Settings, Runs, About). Right: the open
// chat, the New chat page or a page.
import { Bot, Info, ListChecks, MessageSquarePlus, Settings as Gear } from 'lucide-react';
import { togglePage, useAgents, type Page } from '../../stores/agents.ts';
import { AgentsScreen } from '../agents/AgentsScreen.tsx';
import { AboutPage } from '../AboutPage.tsx';
import { UpdateDialog, UpdateNotice } from '../UpdateNotice.tsx';
import { useConversations } from '../../stores/conversations.ts';
import { useRuntime } from '../../stores/runtime.ts';
import { Button } from '../kit/button.tsx';
import { TooltipProvider } from '../kit/menu.tsx';
import { ConversationView } from './ConversationView.tsx';
import { NewChatPage } from './NewChatPage.tsx';
import { ProjectTree } from './ProjectTree.tsx';
import { workspaceActions } from '../../stores/workspace.ts';
import { useRuns } from '../../stores/runs.ts';
import { isActiveRun } from '../../client/managed.ts';
import { RunsScreen } from '../RunsScreen.tsx';
import { SettingsPage, type SettingsPageProps } from '../SettingsPage.tsx';

export interface ChatScreenProps extends Omit<SettingsPageProps, 'onLeave'> {
  /** Shows the Settings page (main.tsx reads the saved key names first). */
  onOpenSettings(): void;
}

/** Back from a page: to the open chat, or the New chat page. */
export function leavePage(): void {
  useAgents.getState().setView(useConversations.getState().selected ? 'chat' : 'new-chat');
}

export function ChatScreen(props: ChatScreenProps) {
  const selected = useConversations((s) => s.selected);
  const createError = useConversations((s) => s.createError);
  const view = useAgents((s) => s.view);
  const setView = useAgents((s) => s.setView);
  // The New chat page is also what the panel shows when no chat is open.
  const newChatShown = view === 'new-chat' || (view === 'chat' && !selected);
  const openPage = (page: Page) => {
    const next = togglePage(view, page, !!useConversations.getState().selected);
    if (next === 'agents') {
      // The Agents page opens on the selected chat's folder (or the folder last used).
      const folder = useConversations.getState().selected?.folder ?? useRuntime.getState().folder;
      if (folder) return void workspaceActions().showAgents(folder);
    }
    if (next === 'settings') return props.onOpenSettings();
    setView(next);
  };
  const pageButton = (page: Page, label: string, icon: React.ReactNode) => (
    <Button size="icon-sm" variant={view === page ? 'secondary' : 'ghost'} aria-label={label} title={label} aria-pressed={view === page} onClick={() => openPage(page)}>
      {icon}
    </Button>
  );
  return (
    <TooltipProvider delayDuration={400}>
      <div className="flex h-full">
        <aside className="flex w-72 shrink-0 flex-col gap-2 border-r bg-sidebar p-2">
          {/* The app's name is in the title bar (src/ui/TitleBar.tsx). */}
          <Button variant={newChatShown ? 'secondary' : 'outline'} className="w-full" aria-pressed={newChatShown} onClick={() => useAgents.getState().showNewChat()}>
            <MessageSquarePlus /> New chat
          </Button>
          {createError ? <div className="rounded bg-destructive/10 px-2 py-1 text-xs text-destructive" role="alert">{createError}</div> : null}
          <ProjectTree />
          <UpdateNotice />
          <UpdateDialog />
          <div className="flex items-center gap-1 border-t pt-2" role="toolbar" aria-label="Pages">
            {pageButton('agents', 'Agents', <Bot />)}
            {pageButton('settings', 'Settings', <Gear />)}
            <RunsButton active={view === 'runs'} onClick={() => openPage('runs')} />
            {pageButton('about', 'About Docker Agent', <Info />)}
          </div>
        </aside>
        <main className="flex min-w-0 flex-1 flex-col">
          <div className="min-h-0 flex-1">
            {view === 'runs' ? (
              <RunsScreen />
            ) : view === 'agents' ? (
              <AgentsScreen />
            ) : view === 'settings' ? (
              <SettingsPage {...props} onLeave={leavePage} />
            ) : view === 'about' ? (
              <AboutPage />
            ) : view === 'chat' && selected ? (
              <ConversationView key={selected.sessionId} sessionId={selected.sessionId} />
            ) : (
              <NewChatPage />
            )}
          </div>
        </main>
      </div>
    </TooltipProvider>
  );
}

/** The Runs page button; shows how many background runs are going (also from closed windows). */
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
