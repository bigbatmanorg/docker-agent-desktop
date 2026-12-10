// Opening links from model output (roadmap 0.3 milestone 4): http and https only, in the system
// browser through `docker-agent-desktop-bridge open`. The first link to a host in this window asks first and shows
// the full address. Anything else is copied instead, as in v0.2.
import { log } from '../log.ts';
import { copyText } from '../platform/clipboard.ts';
import { openUrl } from '../runtime/agent-ops.ts';
import { checkLink, TrustedHosts } from '../runtime/links.ts';
import { useAgents } from '../stores/agents.ts';
import { useToasts } from '../stores/toasts.ts';
import { confirmAction } from './kit/confirm.tsx';

const trusted = new TrustedHosts();

function copyInstead(href: string, why: string): void {
  void copyText(href).then(
    () => useToasts.getState().push({ level: 'info', title: 'Link copied', body: `${why} ${href}` }),
    () => useToasts.getState().push({ level: 'error', title: 'Could not copy the link', body: href }),
  );
}

export async function openLink(href: string): Promise<void> {
  const c = checkLink(href);
  const bridge = useAgents.getState().app?.bridge;
  if (!c.ok || !bridge) return copyInstead(href, c.ok ? 'The runtime is not running, so the link was copied:' : `${c.reason} Copied:`);
  if (trusted.needsConfirmation(c.host)) {
    const ok = await confirmAction({
      title: `Open a link to ${c.host}?`,
      body: <div className="break-all font-mono">{c.url}</div>,
      confirmLabel: 'Open in browser',
    });
    if (!ok) return;
    trusted.trust(c.host);
  }
  try {
    await openUrl(bridge, c.url);
    await log(`link: opened host=${c.host}`);
  } catch (e) {
    copyInstead(href, `Could not open the browser (${e instanceof Error ? e.message : String(e)}). Copied:`);
  }
}
