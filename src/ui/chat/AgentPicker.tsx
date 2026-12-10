// Choosing the agent of a chat: when creating it ("New chat") and for a chat without a recorded
// agent (docs/ARCHITECTURE.md: never fall back to the default silently).
import { Bot } from 'lucide-react';
import { useState } from 'react';
import { useConversations } from '../../stores/conversations.ts';
import { useCurrentFolder, useFolderAgents, type AgentInfo } from '../../stores/runtime.ts';
import { effectiveDefault } from '../../runtime/agent-files.ts';
import { agentBadge } from '../../runtime/project-runtime.ts';
import { useFolderDefault } from '../../stores/agents.ts';
import { useSettings } from '../../stores/settings.ts';
import { Badge } from '../kit/badge.tsx';
import { Button } from '../kit/button.tsx';

/** Default agent first, then the rest by name. */
export function orderedAgents(agents: AgentInfo[], defaultAgent: string): AgentInfo[] {
  return [...agents].sort((a, b) => (a.name === defaultAgent ? -1 : b.name === defaultAgent ? 1 : a.name.localeCompare(b.name)));
}

export function AgentRow({ a, isDefault }: { a: AgentInfo; isDefault: boolean }) {
  return (
    <div className="flex min-w-0 flex-col">
      <div className="flex items-center gap-1.5 font-medium">
        {a.name}
        <Badge variant={a.source === 'built-in' ? 'default' : 'primary'}>{agentBadge(a)}</Badge>
        {isDefault ? <Badge variant="outline">default</Badge> : null}
      </div>
      <div className="line-clamp-2 text-[11px] text-muted-foreground">{a.description}</div>
    </div>
  );
}

/** The default agent of a folder (project.json), else the global one (settings). */
export function useDefaultAgent(folderPath?: string | null): string {
  const current = useCurrentFolder();
  const agents = useFolderAgents(folderPath ?? current);
  const global = useSettings((s) => s.settings.defaultAgent);
  const folder = useFolderDefault(folderPath ?? current);
  return effectiveDefault(folder, global, agents.map((a) => a.name));
}

/** Shown in place of the composer while the chat has no agent (or its agent is gone). */
export function ChooseAgent({ sessionId, folder }: { sessionId: string; folder: string }) {
  const agents = useFolderAgents(folder);
  const defaultAgent = useDefaultAgent(folder);
  const recorded = useConversations((s) => s.folders[folder]?.chats[sessionId]?.agent);
  const setAgent = useConversations((s) => s.setAgent);
  const [busy, setBusy] = useState(false);
  return (
    <div className="border-t p-3">
      <div className="mx-auto flex max-w-4xl flex-col gap-2">
        <p className="flex items-center gap-1.5 text-[13px]">
          <Bot className="size-4" />
          {recorded ? `The agent “${recorded}” of this chat no longer exists. Choose the agent for the next message:` : 'Choose the agent for this chat:'}
        </p>
        <div className="flex flex-wrap gap-2">
          {orderedAgents(agents, defaultAgent).map((a) => (
            <Button
              key={a.name}
              variant="outline"
              className="h-auto max-w-72 justify-start px-3 py-1.5 text-left"
              disabled={busy}
              onClick={() => {
                setBusy(true);
                void setAgent(sessionId, a.name).finally(() => setBusy(false));
              }}
            >
              <AgentRow a={a} isDefault={a.name === defaultAgent} />
            </Button>
          ))}
        </div>
      </div>
    </div>
  );
}
