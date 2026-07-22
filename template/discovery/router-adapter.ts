/**
 * Router adapters — Tier-2 (static) page discovery.
 *
 * A RouterAdapter knows one router ecosystem's conventions well enough to
 * produce the two things the playground needs from "pages":
 *   1. the route list (sidebar inventory; pages render via iframe at the URL)
 *   2. the route → source file mapping (so AI iteration can edit the page)
 *
 * Adapters are best-effort and never throw. Apps with no matching adapter
 * still get pages via Tier-1 (runtime introspection) and Tier-4
 * (playground.config routes / AI discovery).
 */

export interface RouteInfo {
  /** Route path pattern, e.g. '/app/settings' or '/customers/$slug'. */
  routePath: string;
  /** Source file relative to the host root (POSIX), when known. */
  filePath: string | null;
  /** Dynamic param names, e.g. ['slug']. */
  params: string[];
  /** Layout/wrapper routes render chrome around children, not a page. */
  isLayout?: boolean;
  /** Which discovery tier produced this record. */
  source: 'runtime' | 'static' | 'config' | 'ai';
}

export interface RouterAdapter {
  id: string;
  /** Cheap detection — typically a package.json dependency check. */
  detect(hostRoot: string): boolean;
  /** Static route inventory. Best-effort; returns [] on any failure. */
  getRoutes(hostRoot: string): RouteInfo[];
  /** The directory whose files are ROUTES, excluded from component scanning.
   * Host-root-relative POSIX path, or null when not applicable. */
  routesDir(hostRoot: string): string | null;
}

import { tanstackRouterAdapter } from './adapters/tanstack';

const adapters: RouterAdapter[] = [tanstackRouterAdapter];

/** The first adapter whose detection matches the host, or null. */
export function pickRouterAdapter(hostRoot: string): RouterAdapter | null {
  for (const adapter of adapters) {
    try {
      if (adapter.detect(hostRoot)) return adapter;
    } catch {
      // Detection must never break discovery.
    }
  }
  return null;
}
