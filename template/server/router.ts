/**
 * API router — maps every /playground/api/* path to its ported handler module.
 *
 * Loaded by the plugin via `server.ssrLoadModule`, so this file and everything
 * it imports go through Vite's TS transform and resolve the playground's
 * nested node_modules. Route paths are IDENTICAL to the Next.js version so the
 * client (`playgroundFetch`/`pgUrl` call sites) needed no changes.
 *
 * Matching: exact path first, then longest registered prefix. Handler modules
 * keep their Next.js export shape (`export async function GET/POST/...`) and
 * receive the Web Request built by server/web-adapter.ts.
 */

import type { IncomingMessage, ServerResponse } from 'node:http';
import type { ViteDevServer } from 'vite';
import { dispatch, type HandlerMap } from './web-adapter';

export interface ApiContext {
  server: ViteDevServer;
  apiBase: string;
}

/** Lazily-imported handler modules keyed by route path (relative to API_BASE). */
const routes: Record<string, () => Promise<HandlerMap>> = {
  '/health': async () => ({
    GET: () => Response.json({ ok: true, playground: 'vite' }),
  }),

  '/onboarding': () => import('./onboarding') as Promise<HandlerMap>,
  '/discover': () => import('./discover') as Promise<HandlerMap>,
  '/discover/analyze': () => import('./discover-analyze') as Promise<HandlerMap>,
  '/discover/commit': () => import('./discover-commit') as Promise<HandlerMap>,

  '/generate': () => import('./generate') as Promise<HandlerMap>,
  '/iterations': () => import('./iterations') as Promise<HandlerMap>,
  '/oncanvas-components': () => import('./oncanvas-components') as Promise<HandlerMap>,
  '/pages': () => import('./pages') as Promise<HandlerMap>,
  '/flow-adopt': () => import('./flow-adopt') as Promise<HandlerMap>,
  '/variants': () => import('./variants') as Promise<HandlerMap>,
  '/slots': () => import('./slots') as Promise<HandlerMap>,
  '/promote': () => import('./promote') as Promise<HandlerMap>,

  '/models': () => import('./models') as Promise<HandlerMap>,
  '/skills': () => import('./skills') as Promise<HandlerMap>,
  '/html-pages': () => import('./html-pages') as Promise<HandlerMap>,
  '/images': () => import('./images') as Promise<HandlerMap>,
  '/pdfs': () => import('./pdfs') as Promise<HandlerMap>,
  '/screenshot': () => import('./screenshot') as Promise<HandlerMap>,
  '/open-in': () => import('./open-in') as Promise<HandlerMap>,

  '/providers/status': () => import('./providers-status') as Promise<HandlerMap>,
  '/providers/cursor/auth': () => import('./cursor-auth') as Promise<HandlerMap>,

  '/telemetry': () => import('./telemetry') as Promise<HandlerMap>,
  '/tunnel': () => import('./tunnel') as Promise<HandlerMap>,
  '/tunnel/config': () => import('./tunnel-config') as Promise<HandlerMap>,
  '/tunnel/beacon': () => import('./tunnel-beacon') as Promise<HandlerMap>,

  '/design/diff': () => import('./design/diff') as Promise<HandlerMap>,
  '/design/export': () => import('./design/export') as Promise<HandlerMap>,
  '/design/file': () => import('./design/file') as Promise<HandlerMap>,
  '/design/generate-from-codebase': () =>
    import('./design/generate-from-codebase') as Promise<HandlerMap>,
  '/design/generate-preview-showcase': () =>
    import('./design/generate-preview-showcase') as Promise<HandlerMap>,
  '/design/lint': () => import('./design/lint') as Promise<HandlerMap>,
  '/design/preview-showcase': () => import('./design/preview-showcase') as Promise<HandlerMap>,
  '/design/setup': () => import('./design/setup') as Promise<HandlerMap>,
  '/design/spec': () => import('./design/spec') as Promise<HandlerMap>,
  '/design/status': () => import('./design/status') as Promise<HandlerMap>,

  '/routes/runtime': () => import('./routes-runtime') as Promise<HandlerMap>,
};

let currentServer: ViteDevServer | null = null;

/** The Vite dev server for the current request cycle — used by handlers that
 * need the watcher/websocket (generation events, registry sync). */
export function getViteServer(): ViteDevServer | null {
  return currentServer;
}

export async function handleApiRequest(
  req: IncomingMessage,
  res: ServerResponse,
  ctx: ApiContext,
): Promise<void> {
  currentServer = ctx.server;
  // connect strips the mount prefix from req.url — what remains is the route.
  const routePath = (req.url ?? '/').split('?')[0].replace(/\/+$/, '') || '/';

  // Exact match first, then longest registered prefix (for routes that carry
  // trailing segments, e.g. /iterations/<file>).
  const loader =
    routes[routePath] ??
    routes[
      Object.keys(routes)
        .filter((p) => p !== '/' && routePath.startsWith(`${p}/`))
        .sort((a, b) => b.length - a.length)[0] ?? ''
    ];

  if (!loader) {
    res.statusCode = 404;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ success: false, error: `Unknown playground API route: ${routePath}` }));
    return;
  }
  await dispatch(await loader(), req, res);
}
