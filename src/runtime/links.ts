// Links in model output (roadmap 0.3 milestone 4): only http and https addresses are opened, in the
// system browser through `docker-agent-desktop-bridge open` (which checks the same rules). The first link to a host
// in a session asks first and shows the full address.

export type LinkCheck = { ok: true; url: string; host: string } | { ok: false; reason: string };

export function checkLink(raw: string): LinkCheck {
  if (raw.length > 2048) return { ok: false, reason: 'The address is too long.' };
  if (/[\s\u0000-\u001f\u007f]/.test(raw)) return { ok: false, reason: 'The address contains spaces or control characters.' };
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return { ok: false, reason: 'This is not a web address.' };
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return { ok: false, reason: `Only http and https links are opened, not ${u.protocol.replace(':', '')}.` };
  if (!u.hostname) return { ok: false, reason: 'The address has no host.' };
  return { ok: true, url: raw, host: u.host.toLowerCase() };
}

/** Hosts the user already confirmed in this window (until it closes). */
export class TrustedHosts {
  private hosts = new Set<string>();
  needsConfirmation(host: string): boolean {
    return !this.hosts.has(host);
  }
  trust(host: string): void {
    this.hosts.add(host);
  }
}
