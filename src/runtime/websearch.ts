// Web search through the user's SearXNG (roadmap 0.8 milestone 19): the address in settings
// (`searchUrl`), checked like the bridge checks it (bridge/websearch.go), and the variable every
// runtime start sets for `docker-agent-desktop-mcp web-search`. The address is not a secret; one with a user name or
// password is refused so that no secret lands in settings.json (rule 7).

/** Why an address cannot be used, or null when it can. An empty address is allowed (search off). */
export function searchUrlProblem(raw: string): string | null {
  const s = raw.trim();
  if (!s) return null;
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    return 'Enter the address of your SearXNG, for example https://search.example.org';
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return 'The address must start with http:// or https://';
  if (!u.hostname) return 'The address needs a host name';
  if (u.username || u.password) return 'The address must not contain a user name or password';
  if (u.search || u.hash || s.includes('?') || s.includes('#')) return 'The address must not contain ? or #';
  return null;
}

/** settings.json's searchUrl: a usable address, trimmed, or ''. */
export function parseSearchUrl(v: unknown): string {
  return typeof v === 'string' && !searchUrlProblem(v) ? v.trim() : '';
}

/** The runtime environment for the web-search toolset (empty when no address is set). */
export const searchEnv = (searchUrl: string): Record<string, string> => ({ DOCKER_AGENT_DESKTOP_SEARCH_URL: searchUrl });
