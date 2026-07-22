/**
 * Tier-1 discovery: runtime route reports from the host app.
 *
 * The plugin injects a dev-only shim into host pages that reads the live
 * router instance (TanStack Router, React Router data mode, …) and POSTs its
 * flattened route list here. Runtime routes are corroborative — they carry no
 * source file paths — and are merged with static-adapter results by the
 * discovery pipeline (see discovery/merge.ts).
 */

import { guardDevOnlyRoute } from '../lib/api-guard';
import { setRuntimeRoutes, getRuntimeRoutes } from '../discovery/runtime-routes';

interface RuntimeRouteReport {
  routerId?: string;
  routes?: Array<{ routePath?: string; params?: string[]; isLayout?: boolean }>;
}

export async function POST(req: Request) {
  const blocked = guardDevOnlyRoute(req);
  if (blocked) return blocked;

  const body = (await req.json().catch(() => null)) as RuntimeRouteReport | null;
  if (!body || !Array.isArray(body.routes)) {
    return Response.json({ success: false, error: 'Expected { routes: [...] }' }, { status: 400 });
  }

  const routes = body.routes
    .filter((r) => typeof r.routePath === 'string' && r.routePath.startsWith('/'))
    .map((r) => ({
      routePath: r.routePath as string,
      params: Array.isArray(r.params) ? r.params.filter((p) => typeof p === 'string') : [],
      isLayout: r.isLayout === true,
    }));

  setRuntimeRoutes(body.routerId ?? 'default', routes);
  return Response.json({ success: true, count: routes.length });
}

export async function GET(req: Request) {
  const blocked = guardDevOnlyRoute(req);
  if (blocked) return blocked;
  return Response.json({ success: true, routes: getRuntimeRoutes() });
}
