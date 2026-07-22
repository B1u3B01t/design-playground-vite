// ============================================================================
// Trusted host allowlist for playground agent/CLI routes.
//
// Loopback is always trusted. Additional hostnames come from Vite's
// `server.allowedHosts` (synced to PLAYGROUND_TRUSTED_HOSTS at dev startup)
// or the PLAYGROUND_TRUSTED_HOSTS env var directly.
// ============================================================================

function parseHostname(host: string): string {
  return host.startsWith('[') ? host.slice(1, host.indexOf(']')) : host.split(':')[0];
}

export function isLoopbackHostname(hostname: string): boolean {
  return hostname === 'localhost' || hostname === '::1' || hostname.startsWith('127.');
}

/** Hostnames beyond loopback that may use agent/CLI routes. */
export function getTrustedHostnames(): string[] {
  const raw = process.env.PLAYGROUND_TRUSTED_HOSTS ?? '';
  return raw
    .split(',')
    .map((h) => h.trim())
    .filter(Boolean);
}

export function isTrustedHostname(hostname: string): boolean {
  if (isLoopbackHostname(hostname)) return true;
  return getTrustedHostnames().includes(hostname);
}

export function parseRequestHostname(req: Request): string {
  return parseHostname(req.headers.get('host') ?? '');
}

/** True when the request is from loopback or an explicitly trusted host. */
export function isTrustedRequest(req: Request): boolean {
  try {
    return isTrustedHostname(parseRequestHostname(req));
  } catch {
    return false;
  }
}
