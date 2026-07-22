/**
 * In-memory store of Tier-1 (runtime-reported) routes, keyed by router id.
 * Populated by server/routes-runtime.ts; read by the discovery merge. Reset on
 * dev-server restart by design — the host app re-reports on next page load.
 */

export interface RuntimeRoute {
  routePath: string;
  params: string[];
  isLayout: boolean;
}

const routesByRouter = new Map<string, RuntimeRoute[]>();

export function setRuntimeRoutes(routerId: string, routes: RuntimeRoute[]): void {
  routesByRouter.set(routerId, routes);
}

export function getRuntimeRoutes(): RuntimeRoute[] {
  const seen = new Set<string>();
  const out: RuntimeRoute[] = [];
  for (const routes of routesByRouter.values()) {
    for (const route of routes) {
      if (seen.has(route.routePath)) continue;
      seen.add(route.routePath);
      out.push(route);
    }
  }
  return out;
}
