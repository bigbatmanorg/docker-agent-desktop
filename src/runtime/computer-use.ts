// Browser use and computer use (roadmap 0.8 milestone 18): the environment a runtime start gives
// docker-agent so that the built-in agents' `agent-browser` and `agent-desktop` toolsets find their
// programs (folders first on PATH through DOCKER_AGENT_DESKTOP_MCP_DIR, like docker-agent-desktop-mcp) and keep their state under
// DOCKER_AGENT_DESKTOP_HOME/engine. Agent files give agent-browser `HOME: ${env.DOCKER_AGENT_DESKTOP_BROWSER_HOME}`, so Chrome for
// Testing, its daemon sockets and Chrome's own files stay there; the bridge closes the session when
// the runtime stops (bridge/browser.go).
import { join } from '../platform/paths.ts';

export const browserHome = (home: string): string => join(home, 'engine', 'browser');
export const desktopHome = (home: string): string => join(home, 'engine', 'desktop');

/** One agent-browser session per window and folder: letters, digits, "-" and "_" only. */
export function browserSession(pid: number, projectDir: string): string {
  const key = (projectDir.split(/[\\/]/).filter(Boolean).pop() ?? 'folder').replace(/[^A-Za-z0-9_-]/g, '-');
  return `docker-agent-desktop-${pid}-${key}`.slice(0, 80);
}

/** An idle browser closes itself after this long, in case Docker Agent could not close it. */
export const BROWSER_IDLE_MS = 30 * 60 * 1000;

export function computerUseEnv(o: { home: string; pid: number; projectDir: string; agentBrowser: string | null; chrome: string | null }): Record<string, string> {
  const env: Record<string, string> = {
    DOCKER_AGENT_DESKTOP_BROWSER_HOME: browserHome(o.home),
    AGENT_BROWSER_SESSION: browserSession(o.pid, o.projectDir),
    AGENT_BROWSER_IDLE_TIMEOUT_MS: String(BROWSER_IDLE_MS),
    AGENT_DESKTOP_HOME: desktopHome(o.home),
    // docker-agent installs an MCP command it cannot find on PATH from the aqua registry
    // (pkg/toolinstall), by default into ~/.cagent/tools: keep that under DOCKER_AGENT_DESKTOP_HOME too.
    DOCKER_AGENT_TOOLS_DIR: join(o.home, 'engine', 'tools'),
  };
  if (o.agentBrowser) env.DOCKER_AGENT_DESKTOP_AGENT_BROWSER = o.agentBrowser;
  // Where HOME does not move agent-browser's browser folder (Windows), name the Chrome it installed.
  if (o.chrome) env.AGENT_BROWSER_EXECUTABLE_PATH = o.chrome;
  return env;
}

/** Whether an agent file's toolset entry runs one of the two programs (the overview's chips). */
export function computerUseOf(t: { type?: string; command?: string }): 'browser' | 'desktop' | null {
  if (t.type !== 'mcp') return null;
  const c = (t.command ?? '').split(/[\\/]/).pop()!.toLowerCase().replace(/\.exe$/, '');
  return c === 'agent-browser' ? 'browser' : c === 'agent-desktop' ? 'desktop' : null;
}

/**
 * The look-only tools that run without asking (decided by the user on 2026-12-04; roadmap
 * milestone 18), named one by one from both servers' `tools/list` of the pinned versions, so a new
 * tool in a later version asks until it is reviewed. The built-in agent files list exactly these.
 */
export const LOOK_ONLY_TOOLS = [
  'agent_browser_snapshot', 'agent_browser_read', 'agent_browser_get_text', 'agent_browser_get_url', 'agent_browser_get_title',
  'agent_browser_screenshot', 'agent_browser_tab_list',
  'desktop_snapshot', 'desktop_find', 'desktop_get', 'desktop_is', 'desktop_screenshot', 'desktop_list_surfaces', 'desktop_list_apps',
  'desktop_list_windows', 'desktop_list_displays', 'desktop_status', 'desktop_skills_list', 'desktop_skills_get', 'desktop_skills_path',
] as const;

/**
 * Arguments that would make a look-only tool do more than look: reading a URL fetches it (like
 * `fetch`, which asks), and a screenshot path writes a file where the model chooses. docker-agent's
 * patterns cannot say "without this argument", so these calls are refused (deny wins over allow).
 * Models send unused arguments as null, which docker-agent matches as the text "<nil>"; `[^<]*`
 * (a value not starting with "<") leaves those calls alone.
 */
export const LOOK_ONLY_DENY = [
  'agent_browser_read:url=[^<]*', 'agent_browser_screenshot:path=[^<]*', 'agent_browser_screenshot:screenshotDir=[^<]*', 'desktop_screenshot:output_path=[^<]*',
] as const;
