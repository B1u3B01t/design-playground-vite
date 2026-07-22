/**
 * Tier-1 discovery: runtime router introspection.
 *
 * Two virtual modules served by the plugin:
 *
 *  - `virtual:playground/tsr` — a wrapper the transform hook swaps in for
 *    '@tanstack/react-router' in host modules that call createRouter. It
 *    re-exports the real package and overrides createRouter to register every
 *    created router instance on `window.__PG_ROUTERS__`. Because it reads the
 *    RESULT (the live route tree), it works no matter how routes were
 *    authored — file conventions, code, or plugins.
 *
 *  - `virtual:playground/host-shim` — injected into HOST pages (never the
 *    playground UI) via transformIndexHtml. Serializes each registered
 *    router's flatRoutes and POSTs them to /playground/api/routes/runtime,
 *    where they corroborate the static adapter's results.
 *
 * Both are dev-only by construction (the plugin is `apply: 'serve'`).
 */

export const TSR_VIRTUAL_ID = 'virtual:playground/tsr';
export const HOST_SHIM_VIRTUAL_ID = 'virtual:playground/host-shim';

export function tsrWrapSource(): string {
  return `
import * as __TSR from '@tanstack/react-router';
export * from '@tanstack/react-router';

export function createRouter(...args) {
  const router = __TSR.createRouter(...args);
  try {
    (window.__PG_ROUTERS__ = window.__PG_ROUTERS__ || []).push(router);
    window.dispatchEvent(new CustomEvent('playground:router-registered'));
  } catch { /* never break the host app */ }
  return router;
}
`;
}

export function hostShimSource(): string {
  return `
// Design Playground dev-only shim — reports the host's live route tree.
// No-op when no wrapped router registered; never throws into the host app.
(function () {
  if (window.__PG_SHIM_ACTIVE__) return;
  window.__PG_SHIM_ACTIVE__ = true;

  let reported = '';

  function collectRoutes() {
    const routers = window.__PG_ROUTERS__ || [];
    const seen = new Set();
    const routes = [];
    for (const router of routers) {
      let paths = [];
      try {
        // TanStack Router: routesByPath keys ARE the full route paths.
        if (router.routesByPath) {
          paths = Object.keys(router.routesByPath);
        } else if (router.flatRoutes) {
          const raw = router.flatRoutes;
          const flat = Array.isArray(raw) ? raw : Object.values(raw);
          paths = flat.map((route) => route && route.fullPath).filter(Boolean);
        }
      } catch { paths = []; }
      for (const fullPath of paths) {
        if (typeof fullPath !== 'string' || !fullPath.startsWith('/')) continue;
        const routePath = fullPath.length > 1 ? fullPath.replace(/\\/+$/, '') : fullPath;
        if (seen.has(routePath)) continue;
        seen.add(routePath);
        routes.push({
          routePath,
          params: (routePath.match(/\\$[A-Za-z0-9_]+/g) || []).map((s) => s.slice(1)),
        });
      }
    }
    return routes;
  }

  function report() {
    try {
      const routes = collectRoutes();
      if (routes.length === 0) return;
      const key = JSON.stringify(routes);
      if (key === reported) return; // only re-POST when the tree changed
      reported = key;
      fetch('/playground/api/routes/runtime', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ routerId: 'runtime', routes }),
      }).catch(() => {});
    } catch { /* never break the host app */ }
  }

  window.addEventListener('playground:router-registered', () => setTimeout(report, 50));
  // Catch a router that registered before this shim executed.
  setTimeout(report, 1000);
  setTimeout(report, 5000);
})();
`;
}
