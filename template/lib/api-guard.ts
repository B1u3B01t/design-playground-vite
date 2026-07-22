// ============================================================================
// Route guards for playground API handlers.
//
// The playground's routes spawn agent CLIs (with permission-skipping flags) and
// write files into the host repo. They are strictly local dev tooling. Two
// invariants every mutating/CLI route must uphold:
//
//   1. Dev-only — 404 in a production build, so shipping a host app that happens
//      to contain the playground never exposes these endpoints publicly.
//   2. Local-only — 403 for tunnel/LAN guests, so a shared read-only tunnel link
//      can't be used to run generations or write/delete files on the host.
//
// `guardMutatingRoute` enforces both; `guardDevOnlyRoute` enforces (1) alone for
// GET routes that must stay readable by tunnel guests but still shouldn't exist
// in production (e.g. ones that shell out to read local machine state).
//
// Mirrors the hand-rolled checks already in api/telemetry and
// api/providers/cursor/auth — this consolidates them.
// ============================================================================

import { isLocalRequest } from './telemetry/server';
import { parseRequestHostname } from './trusted-hosts';

/** Header the playground UI attaches so mutating routes can prove the request
 * came from the same-origin playground app (see lib/playground-fetch.ts). */
export const SESSION_TOKEN_HEADER = 'x-playground-token';

function isDev(): boolean {
  // The playground's endpoints are mounted by a Vite plugin with
  // `apply: 'serve'` — they only exist on the dev server, never in a build or
  // preview. NODE_ENV is still checked as a belt-and-braces (Vite sets it to
  // 'development' under `vite dev`).
  return (process.env.NODE_ENV ?? 'development') === 'development';
}

function notFound(): Response {
  return new Response(null, { status: 404 });
}

function forbidden(reason: string): Response {
  return Response.json({ success: false, error: reason }, { status: 403 });
}

/**
 * Reject obvious cross-site requests to mutating routes (CSRF / DNS-rebinding
 * defense). The playground UI is always same-origin, so a browser will send
 * `Sec-Fetch-Site: same-origin` (or an `Origin` whose host matches the request
 * host). A page on evil.com that rebinds DNS to 127.0.0.1 and POSTs here is
 * `cross-site` and is blocked.
 *
 * Missing signals (non-browser tooling, very old browsers) are treated
 * permissively — the session token (below) is the strong guarantee; this is a
 * cheap first line that stops the classic browser-driven attack without it.
 */
function isCrossSiteRequest(req: Request): boolean {
  const fetchSite = req.headers.get('sec-fetch-site');
  if (fetchSite) {
    // 'same-origin' | 'same-site' | 'none' are all first-party; only
    // 'cross-site' (and the rare 'cross-origin') indicate a foreign initiator.
    return fetchSite !== 'same-origin' && fetchSite !== 'same-site' && fetchSite !== 'none';
  }
  const origin = req.headers.get('origin');
  if (origin && origin !== 'null') {
    try {
      return new URL(origin).host.split(':')[0] !== parseRequestHostname(req);
    } catch {
      return true; // unparseable Origin — treat as foreign
    }
  }
  return false; // no signal → defer to the token + host guards
}

/**
 * The per-session token is minted by the Vite plugin at dev-server start and
 * injected into the /__playground bootstrap. A cross-origin page cannot read
 * that bootstrap (same-origin policy), so it cannot forge this header.
 *
 * The check is skipped when no token is configured (the env var is always set
 * once the plugin has run — this only relaxes in exotic embeddings so the route
 * still falls back to the dev + host + origin guards rather than wedging).
 */
function hasValidSessionToken(req: Request): boolean {
  const expected = process.env.PLAYGROUND_SESSION_TOKEN;
  if (!expected) return true;
  return req.headers.get(SESSION_TOKEN_HEADER) === expected;
}

/**
 * Guard a mutating or CLI-spawning route. Returns a `Response` to short-circuit
 * with (404 in production, 403 for non-local / cross-site / untokened
 * requests), or `null` when the request is allowed to proceed.
 *
 * Layered: dev-only → trusted host → same-origin → valid session token. Each
 * layer independently blocks a browser-driven CSRF / DNS-rebinding attempt.
 *
 * Usage:
 *   export async function POST(req: Request) {
 *     const blocked = guardMutatingRoute(req);
 *     if (blocked) return blocked;
 *     ...
 *   }
 */
export function guardMutatingRoute(req: Request): Response | null {
  if (!isDev()) return notFound();
  if (!isLocalRequest(req)) {
    return forbidden('This action is only available to the local playground host.');
  }
  if (isCrossSiteRequest(req)) {
    return forbidden('Cross-site requests to the playground are not allowed.');
  }
  if (!hasValidSessionToken(req)) {
    return forbidden('Missing or invalid playground session token.');
  }
  return null;
}

/**
 * Guard a dev-only route that may still be read by tunnel guests (no local
 * check). 404s in production, allows everything in dev.
 */
export function guardDevOnlyRoute(req: Request): Response | null {
  void req;
  if (!isDev()) return notFound();
  return null;
}

/**
 * Guard a dev-only, local-only GET route (e.g. one that shells out to read the
 * host machine's state). 404 in production, 403 for guests.
 */
export function guardLocalReadRoute(req: Request): Response | null {
  return guardMutatingRoute(req);
}
