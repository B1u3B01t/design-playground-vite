/**
 * Deterministic, FREE static scanner for the design playground (Vite edition).
 *
 * Emits `DiscoveryEntry`-shaped records that populate the discovery list
 * instantly — no agent, no network, pure `fs` — via a tiered pipeline:
 *
 *   PAGES (three corroborating tiers, merged by route path):
 *     - static:  the detected RouterAdapter (e.g. TanStack Router — parses
 *       routeTree.gen.ts / file conventions). Authoritative for route→file.
 *     - runtime: routes reported by the dev-only shim running inside the host
 *       app (works for ANY router, incl. code-defined routes). Paths only.
 *     - config:  manual `routes` from playground.config.tsx.
 *
 *   COMPONENTS: a generic walk of the host's source roots (default `src/`),
 *   excluding the routes dir, generated files, tests, and the playground.
 *
 * The expensive AI enrichment (classification / naming / mock data / analysis)
 * is a separate, consent-gated step (`api/discover` POST → analyze). A static
 * entry is marked `enriched: false`; enrichment upgrades it to `added` with an
 * `analysis` field.
 *
 * INVARIANTS:
 *   - Best-effort and NON-throwing everywhere it touches `fs`.
 *   - Fast (<100ms typical) and free: no child process, no network.
 */

import fs from 'fs';
import path from 'path';
import { resolveHostRoot, resolvePlaygroundDirRelative } from './resolve-playground-dir';
import { pickRouterAdapter, type RouteInfo } from '../discovery/router-adapter';
import { getRuntimeRoutes } from '../discovery/runtime-routes';

// ---------------------------------------------------------------------------
// INCLUDE / SKIP rules (single source of truth, mirrors discovery.prompt.ts)
// ---------------------------------------------------------------------------

/** Files under this many lines are skipped (matches the prompt's rule). */
export const MIN_LINES = 10;

/** Source roots scanned for components when playground.config has none. */
const DEFAULT_COMPONENT_ROOTS = ['src'];

/** Built-in component-scan exclusions (path-fragment regexes, POSIX paths). */
const DEFAULT_EXCLUDES: RegExp[] = [
  /\.gen\.(tsx?|jsx?)$/, // generated artifacts (routeTree.gen.ts, …)
  /\.d\.ts$/,
  /\.(test|spec)\.(tsx?|jsx?)$/,
  /(^|\/)__tests__(\/|$)/,
  /(^|\/)main\.(tsx|jsx)$/, // the Vite entry is bootstrapping, not a component
  /\.stories\.(tsx?|jsx?)$/,
];

/** A single classified file from the walk. */
export interface WalkRecord {
  /** Project-root-relative POSIX path, e.g. `src/routes/login.tsx`. For a
   * runtime-reported route with no known file: `route:<path>`. */
  path: string;
  /** `page` (a route), `component`, or `skipped`. */
  kind: 'page' | 'component' | 'skipped';
  /** Human-readable reason when `kind === 'skipped'`. */
  reason?: string;
  /** For pages: the URL route (e.g. `/customers/$slug`). */
  route?: string;
  /** For pages: which discovery tier produced the record. */
  provenance?: RouteInfo['source'];
}

function rel(cwd: string, abs: string): string {
  return path.relative(cwd, abs).replace(/\\/g, '/');
}

function lineCount(abs: string): number {
  try {
    return fs.readFileSync(abs, 'utf-8').split('\n').length;
  } catch {
    return 0;
  }
}

function safeIsDir(p: string): boolean {
  try {
    return fs.existsSync(p) && fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

function safeReaddir(dir: string): fs.Dirent[] {
  try {
    return fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
}

// ---------------------------------------------------------------------------
// Host config (playground.config.tsx) — loaded lazily, defaults on failure
// ---------------------------------------------------------------------------

interface HostScanConfig {
  componentRoots: string[];
  exclude: string[];
  routes: Array<{ routePath: string; filePath?: string }>;
}

async function loadHostScanConfig(): Promise<HostScanConfig> {
  try {
    const mod = (await import('../playground.config')) as {
      playgroundConfig?: {
        componentRoots?: string[];
        exclude?: string[];
        routes?: Array<{ routePath: string; filePath?: string }>;
      };
    };
    const config = mod.playgroundConfig ?? {};
    return {
      componentRoots: config.componentRoots?.length ? config.componentRoots : DEFAULT_COMPONENT_ROOTS,
      exclude: config.exclude ?? [],
      routes: config.routes ?? [],
    };
  } catch {
    return { componentRoots: DEFAULT_COMPONENT_ROOTS, exclude: [], routes: [] };
  }
}

// ---------------------------------------------------------------------------
// Page discovery — merge the three tiers by route path
// ---------------------------------------------------------------------------

function collectPageRoutes(cwd: string, configRoutes: HostScanConfig['routes']): RouteInfo[] {
  const byPath = new Map<string, RouteInfo>();

  // Tier 2 — static adapter (authoritative for route → file).
  const adapter = pickRouterAdapter(cwd);
  for (const route of adapter?.getRoutes(cwd) ?? []) {
    if (route.isLayout) continue;
    byPath.set(route.routePath, route);
  }

  // Tier 1 — runtime-reported (corroborates; adds code-defined routes the
  // static adapter can't see; never overrides a static record's file).
  for (const runtime of getRuntimeRoutes()) {
    if (runtime.isLayout) continue;
    if (!byPath.has(runtime.routePath)) {
      byPath.set(runtime.routePath, {
        routePath: runtime.routePath,
        filePath: null,
        params: runtime.params,
        source: 'runtime',
      });
    }
  }

  // Tier 4 — manual config (highest precedence: explicit user intent).
  for (const manual of configRoutes) {
    if (!manual?.routePath?.startsWith('/')) continue;
    const existing = byPath.get(manual.routePath);
    byPath.set(manual.routePath, {
      routePath: manual.routePath,
      filePath: manual.filePath ?? existing?.filePath ?? null,
      params: existing?.params ?? [],
      source: 'config',
    });
  }

  return [...byPath.values()];
}

// ---------------------------------------------------------------------------
// Component walk
// ---------------------------------------------------------------------------

function walkComponents(
  dir: string,
  cwd: string,
  out: WalkRecord[],
  isExcluded: (relPath: string) => boolean,
) {
  for (const e of safeReaddir(dir)) {
    const abs = path.join(dir, e.name);
    const r = rel(cwd, abs);
    if (isExcluded(r)) continue;
    if (e.isDirectory()) {
      if (e.name === 'node_modules' || e.name.startsWith('.')) continue;
      walkComponents(abs, cwd, out, isExcluded);
    } else if (e.isFile() && /\.(tsx|jsx)$/.test(e.name)) {
      if (lineCount(abs) < MIN_LINES) {
        out.push({ path: r, kind: 'skipped', reason: `under ${MIN_LINES} lines` });
        continue;
      }
      out.push({ path: r, kind: 'component' });
    }
  }
}

/**
 * Walk the host project applying the discovery INCLUDE/SKIP rules. Yields one
 * `WalkRecord` per page route and per candidate component file (kept or
 * skipped). Never throws — an unreadable directory is simply skipped.
 */
export async function walkSourceFiles(cwd: string, playgroundRel: string): Promise<WalkRecord[]> {
  const out: WalkRecord[] = [];
  const config = await loadHostScanConfig();

  // Pages — from the tiered route pipeline.
  for (const route of collectPageRoutes(cwd, config.routes)) {
    out.push({
      path: route.filePath ?? `route:${route.routePath}`,
      kind: 'page',
      route: route.routePath,
      provenance: route.source,
    });
  }

  // Components — generic source walk.
  const adapter = pickRouterAdapter(cwd);
  const routesDirRel = adapter?.routesDir(cwd) ?? null;
  const configExcludes = config.exclude.map((fragment) => fragment.replace(/\/+$/, ''));

  const isExcluded = (r: string): boolean => {
    if (r === playgroundRel || r.startsWith(`${playgroundRel}/`)) return true;
    if (routesDirRel && (r === routesDirRel || r.startsWith(`${routesDirRel}/`))) return true;
    if (configExcludes.some((fragment) => r === fragment || r.startsWith(`${fragment}/`))) return true;
    return DEFAULT_EXCLUDES.some((pattern) => pattern.test(r));
  };

  for (const rootRel of config.componentRoots) {
    const abs = path.join(cwd, rootRel);
    if (safeIsDir(abs)) walkComponents(abs, cwd, out, isExcluded);
  }

  return out;
}

// ---------------------------------------------------------------------------
// DiscoveryEntry production
// ---------------------------------------------------------------------------

/**
 * The static-scan shape of a discovery entry. This is a subset of the full
 * `DiscoveryEntry` (see DiscoveryModal.tsx) — the AI enrichment step adds the
 * `analysis` field and flips `status` to `added`/`skipped`/`error`.
 */
export interface StaticDiscoveryEntry {
  id: string;
  name: string;
  path: string;
  type: 'page' | 'component';
  route?: string;
  description: string;
  status: 'discovered';
  /** false = statically discovered, not yet AI-enriched. */
  enriched: false;
  childComponents: { name: string; path: string }[];
  /** Which discovery tier produced a page entry (additive; absent = static). */
  provenance?: RouteInfo['source'];
}

/** kebab-case a token: `BiteDetailCard` / `Bite Detail Card` → `bite-detail-card`. */
function toKebab(str: string): string {
  return str
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .replace(/[\s_]+/g, '-')
    .replace(/[^A-Za-z0-9-]/g, '')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .toLowerCase();
}

/** PascalCase from a filename stem or route segments. */
function toPascalWords(tokens: string[]): string {
  return tokens
    .map((t) =>
      t
        // split camelCase into words so `HeroSection` → `Hero Section`
        .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
        .split(/[\s_-]+/)
        .filter(Boolean)
        .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
        .join(' '),
    )
    .filter(Boolean)
    .join(' ');
}

/**
 * Mechanical page name from a route (mirrors the discovery prompt):
 *   `/` → `Home`; dynamic segments (`[slug]` or `$slug`) → `Detail`;
 *   title-case the rest.
 */
function pageNameFromRoute(route: string): string {
  const segments = route.split('/').filter(Boolean);
  if (segments.length === 0) return 'Home';
  const words = segments.map((seg) => {
    if (/^\[.*\]$/.test(seg) || seg.startsWith('$') || seg.startsWith(':')) return 'Detail';
    return toPascalWords([seg]) || seg;
  });
  return words.join(' ');
}

/** Component display name from its filename stem: `HeroSection.tsx` → `Hero Section`. */
function componentNameFromPath(p: string): string {
  const stem = path.basename(p).replace(/\.(tsx|jsx)$/, '');
  return toPascalWords([stem]) || stem;
}

/**
 * Deterministic, stable id for an entry. Pages key off the route segment;
 * components key off the filename. A short path-hash suffix disambiguates two
 * files that would otherwise collide (e.g. two `Header.tsx` in different dirs).
 */
function stableId(rec: WalkRecord): string {
  if (rec.kind === 'page') {
    const route = rec.route ?? '/';
    const base = route === '/' ? 'home' : toKebab(route.replace(/[[\]$.:]/g, '-'));
    return `page-${base || 'home'}-${shortHash(rec.path)}`;
  }
  const stem = path.basename(rec.path).replace(/\.(tsx|jsx)$/, '');
  return `${toKebab(stem) || 'component'}-${shortHash(rec.path)}`;
}

/** A short, deterministic path hash (5 hex chars) for id disambiguation. */
function shortHash(input: string): string {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(16).padStart(8, '0').slice(0, 5);
}

/**
 * Run a fast, deterministic static scan of the host project and return
 * `DiscoveryEntry`-shaped records with `status: 'discovered'` and
 * `enriched: false`. Never throws.
 */
export async function scanProjectStatic(): Promise<StaticDiscoveryEntry[]> {
  let root: string;
  let playgroundRel: string;
  try {
    root = resolveHostRoot();
    playgroundRel = resolvePlaygroundDirRelative();
  } catch {
    return [];
  }

  const records = await walkSourceFiles(root, playgroundRel);
  const entries: StaticDiscoveryEntry[] = [];
  const seenIds = new Set<string>();

  for (const rec of records) {
    if (rec.kind === 'skipped') continue;

    let id = stableId(rec);
    // Defensive: guarantee uniqueness even if two paths hash-collide.
    let n = 1;
    while (seenIds.has(id)) id = `${stableId(rec)}-${n++}`;
    seenIds.add(id);

    if (rec.kind === 'page') {
      const route = rec.route ?? '/';
      entries.push({
        id,
        name: pageNameFromRoute(route),
        path: rec.path,
        type: 'page',
        route,
        description: '',
        status: 'discovered',
        enriched: false,
        childComponents: [],
        provenance: rec.provenance,
      });
    } else {
      entries.push({
        id,
        name: componentNameFromPath(rec.path),
        path: rec.path,
        type: 'component',
        description: '',
        status: 'discovered',
        enriched: false,
        childComponents: [],
      });
    }
  }

  return entries;
}
