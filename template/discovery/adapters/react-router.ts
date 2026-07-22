/**
 * React Router adapter — detection stub.
 *
 * Detects React Router hosts so the playground can label the ecosystem, but
 * ships no static route parser yet: React Router routes are usually
 * code-defined (createBrowserRouter / <Route> trees) with no generated
 * manifest to parse. Pages on React Router hosts come from:
 *   - Tier-1 runtime introspection (when a future runtime shim lands),
 *   - Tier-4 manual `routes` in playground.config.json,
 *   - AI discovery.
 *
 * Implementing `getRoutes` for framework-style setups (react-router dev with
 * a routes.ts manifest) is the intended extension point.
 */

import fs from 'fs';
import path from 'path';
import type { RouterAdapter } from '../router-adapter';

function hostDependsOn(hostRoot: string, names: string[]): boolean {
  try {
    const pkg = JSON.parse(
      fs.readFileSync(path.join(hostRoot, 'package.json'), 'utf8'),
    ) as { dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
    return names.some((name) => pkg.dependencies?.[name] || pkg.devDependencies?.[name]);
  } catch {
    return false;
  }
}

export const reactRouterAdapter: RouterAdapter = {
  id: 'react-router',

  detect(hostRoot: string): boolean {
    return hostDependsOn(hostRoot, ['react-router', 'react-router-dom']);
  },

  getRoutes(): [] {
    return [];
  },

  routesDir(): null {
    return null;
  },
};
