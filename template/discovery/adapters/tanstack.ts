/**
 * TanStack Router adapter (file-based routing).
 *
 * Primary source: the generated `routeTree.gen.ts`. Its `FileRoutesByFullPath`
 * interface is an authoritative fullPath → route-variable map, and its import
 * lines map every route variable to its source file — together they yield the
 * complete route list WITH file mapping, regardless of flat/nested layout
 * conventions.
 *
 * Fallback (no gen file): a minimal file-convention scan of the routes dir
 * applying TanStack's naming rules (`.` nesting, `_prefix` pathless layouts,
 * `$param`, `index`/`route` files).
 */

import fs from 'node:fs';
import path from 'node:path';
import type { RouteInfo, RouterAdapter } from '../router-adapter';

const GEN_FILE_CANDIDATES = ['src/routeTree.gen.ts', 'app/routeTree.gen.ts', 'routeTree.gen.ts'];
const ROUTES_DIR_CANDIDATES = ['src/routes', 'app/routes', 'routes'];

function readHostDeps(hostRoot: string): Record<string, string> {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(hostRoot, 'package.json'), 'utf-8')) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    return { ...pkg.dependencies, ...pkg.devDependencies };
  } catch {
    return {};
  }
}

function findGenFile(hostRoot: string): string | null {
  for (const rel of GEN_FILE_CANDIDATES) {
    const abs = path.join(hostRoot, rel);
    if (fs.existsSync(abs)) return abs;
  }
  return null;
}

function findRoutesDir(hostRoot: string): string | null {
  for (const rel of ROUTES_DIR_CANDIDATES) {
    if (fs.existsSync(path.join(hostRoot, rel))) return rel;
  }
  return null;
}

function paramsOf(routePath: string): string[] {
  return [...routePath.matchAll(/\$([A-Za-z0-9_]+)/g)].map((m) => m[1]);
}

/** Normalize: '/app/' (index route) → '/app'; keep '/' as-is. */
function normalizePath(p: string): string {
  if (p.length > 1 && p.endsWith('/')) return p.slice(0, -1);
  return p;
}

// ---------------------------------------------------------------------------
// Primary: parse routeTree.gen.ts
// ---------------------------------------------------------------------------

function parseGenFile(hostRoot: string, genFileAbs: string): RouteInfo[] {
  let source: string;
  try {
    source = fs.readFileSync(genFileAbs, 'utf-8');
  } catch {
    return [];
  }

  const genDirRel = path
    .relative(hostRoot, path.dirname(genFileAbs))
    .split(path.sep)
    .join('/');

  // 1. Route variable → source file. Import lines look like:
  //    import { Route as LoginRouteImport } from './routes/login'
  const fileByImportVar = new Map<string, string>();
  for (const m of source.matchAll(
    /import\s*\{\s*Route\s+as\s+(\w+)\s*\}\s*from\s*'\.\/([^']+)'/g,
  )) {
    const [, importVar, relModule] = m;
    // Resolve the extensionless module path to a real file.
    const base = `${genDirRel}/${relModule}`;
    const withExt = ['.tsx', '.ts', '.jsx', '.js']
      .map((ext) => `${base}${ext}`)
      .find((candidate) => fs.existsSync(path.join(hostRoot, candidate)));
    fileByImportVar.set(importVar, withExt ?? `${base}.tsx`);
  }

  // 2. FullPath → route variable, from the FileRoutesByFullPath interface:
  //    '/customers/$slug': typeof MarketingCustomersSlugRoute
  const block = source.match(/interface FileRoutesByFullPath\s*\{([\s\S]*?)\}/);
  if (!block) return [];

  const byPath = new Map<string, { file: string | null; isIndex: boolean }>();
  for (const m of block[1].matchAll(/'([^']+)':\s*typeof\s+(\w+)/g)) {
    const [, fullPath, typeVar] = m;
    const isIndex = fullPath.length > 1 && fullPath.endsWith('/');
    const routeVar = typeVar.replace(/WithChildren$/, '');
    const file = fileByImportVar.get(`${routeVar}Import`) ?? null;
    const normalized = normalizePath(fullPath);

    // An index route ('/app/') and its layout ('/app') share a URL — prefer
    // the index file (the actual page content) for the mapping.
    const existing = byPath.get(normalized);
    if (!existing || (isIndex && !existing.isIndex)) {
      byPath.set(normalized, { file, isIndex });
    }
  }

  return [...byPath.entries()].map(([routePath, { file }]) => ({
    routePath,
    filePath: file,
    params: paramsOf(routePath),
    source: 'static' as const,
  }));
}

// ---------------------------------------------------------------------------
// Fallback: file-convention scan (flat + directory routes)
// ---------------------------------------------------------------------------

function scanRoutesDir(hostRoot: string, routesDirRel: string): RouteInfo[] {
  const out: RouteInfo[] = [];
  const routesDirAbs = path.join(hostRoot, routesDirRel);

  const walk = (dir: string, prefixSegments: string[]) => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(abs, [...prefixSegments, entry.name]);
        continue;
      }
      if (!/\.(tsx|ts|jsx|js)$/.test(entry.name)) continue;
      const stem = entry.name.replace(/\.(tsx|ts|jsx|js)$/, '');
      if (stem === '__root') continue;

      // Flat conventions: dots nest ('_marketing.pricing' → segments).
      const segments = [...prefixSegments, ...stem.split('.')]
        .filter((seg) => seg !== 'index' && seg !== 'route')
        // pathless layout segments (_marketing) contribute no URL part
        .filter((seg) => !seg.startsWith('_'))
        // route groups
        .filter((seg) => !/^\(.*\)$/.test(seg));

      const routePath = '/' + segments.join('/');
      out.push({
        routePath: routePath === '' ? '/' : routePath,
        filePath: path
          .relative(hostRoot, abs)
          .split(path.sep)
          .join('/'),
        params: paramsOf(routePath),
        // layout files (route.tsx / pathless) still emit a record; dedupe in
        // the merge prefers index/page files.
        isLayout: stem === 'route' || stem.startsWith('_'),
        source: 'static',
      });
    }
  };

  walk(routesDirAbs, []);

  // Dedupe by path, preferring non-layout records.
  const byPath = new Map<string, RouteInfo>();
  for (const route of out) {
    const existing = byPath.get(route.routePath);
    if (!existing || (existing.isLayout && !route.isLayout)) {
      byPath.set(route.routePath, route);
    }
  }
  return [...byPath.values()];
}

export const tanstackRouterAdapter: RouterAdapter = {
  id: 'tanstack',

  detect(hostRoot) {
    return Boolean(readHostDeps(hostRoot)['@tanstack/react-router']);
  },

  getRoutes(hostRoot) {
    try {
      const genFile = findGenFile(hostRoot);
      if (genFile) {
        const routes = parseGenFile(hostRoot, genFile);
        if (routes.length > 0) return routes;
      }
      const routesDir = findRoutesDir(hostRoot);
      if (routesDir) return scanRoutesDir(hostRoot, routesDir);
      return [];
    } catch {
      return [];
    }
  },

  routesDir(hostRoot) {
    return findRoutesDir(hostRoot);
  },
};
