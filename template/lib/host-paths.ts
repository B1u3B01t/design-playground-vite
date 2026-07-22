/**
 * Node-side accessor for `playground.config.json` — the plain-data half of the
 * host configuration.
 *
 * The host config is split in two:
 *   - `playground.config.tsx` — browser-side only (hostCss, decorators,
 *     previewSeam). Imported by ui/main.tsx and the preview pipeline.
 *   - `playground.config.json` — plain data consumed from Node: the Vite
 *     plugin (bundled into the host's vite.config at config-load time, so it
 *     cannot import TSX), setup.mjs, and the discovery/server pipeline.
 *
 * Every consumer reads through this module so the defaults live in one place.
 * Reads go through an mtime cache: one statSync per call is noise next to the
 * work callers do, and it means config edits take effect without a dev-server
 * restart.
 *
 * IMPORTANT: this module is bundled into the host's vite.config by esbuild
 * (via plugin/index.ts). Keep imports limited to Node builtins and sibling
 * modules that do the same.
 */

import fs from 'node:fs';
import path from 'node:path';
import { resolvePlaygroundDir } from './resolve-playground-dir';

/** Which router ecosystem the host uses. `auto` = detect from dependencies. */
export type RouterKind = 'tanstack' | 'react-router' | 'none' | 'auto';

export interface ManualRouteJson {
  /** Route path pattern, e.g. '/app/settings' or '/customers/$slug'. */
  routePath: string;
  /** Source file relative to the host root, when known. */
  filePath?: string;
  /** Sample params for rendering dynamic segments, e.g. { slug: 'acme' }. */
  sampleParams?: Record<string, string>;
}

export interface HostPathsConfig {
  router: RouterKind;
  /** Directories (host-root-relative) scanned for components. */
  componentRoots: string[];
  /** Path fragments excluded from component discovery. */
  exclude: string[];
  /** Manually-declared page routes (Tier-4 discovery source). */
  routes: ManualRouteJson[];
}

export const CONFIG_FILE_NAME = 'playground.config.json';

export const DEFAULT_COMPONENT_ROOTS = ['src'];

const DEFAULTS: HostPathsConfig = {
  router: 'auto',
  componentRoots: DEFAULT_COMPONENT_ROOTS,
  exclude: [],
  routes: [],
};

function safePlaygroundDir(): string | null {
  try {
    return resolvePlaygroundDir();
  } catch {
    return null;
  }
}

function normalize(raw: unknown): HostPathsConfig {
  const obj = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const router = obj.router;
  const componentRoots = Array.isArray(obj.componentRoots)
    ? obj.componentRoots.filter((r): r is string => typeof r === 'string' && r.length > 0)
    : [];
  const exclude = Array.isArray(obj.exclude)
    ? obj.exclude.filter((e): e is string => typeof e === 'string' && e.length > 0)
    : [];
  const routes = Array.isArray(obj.routes)
    ? obj.routes.filter(
        (r): r is ManualRouteJson =>
          !!r && typeof r === 'object' && typeof (r as ManualRouteJson).routePath === 'string',
      )
    : [];
  return {
    router:
      router === 'tanstack' || router === 'react-router' || router === 'none'
        ? router
        : 'auto',
    componentRoots: componentRoots.length > 0 ? componentRoots : DEFAULT_COMPONENT_ROOTS,
    exclude,
    routes,
  };
}

const cache = new Map<string, { mtimeMs: number; config: HostPathsConfig }>();

/**
 * Read the host paths config, defaulting on a missing or malformed file.
 * Pass `pgDir` when the caller already knows the playground directory (the
 * Vite plugin does); otherwise it is resolved.
 */
export function readHostPathsConfig(pgDir?: string): HostPathsConfig {
  const dir = pgDir ?? safePlaygroundDir();
  if (!dir) return DEFAULTS;
  const file = path.join(dir, CONFIG_FILE_NAME);

  let mtimeMs = -1;
  try {
    mtimeMs = fs.statSync(file).mtimeMs;
  } catch {
    mtimeMs = -1; // missing file — cache the defaulted read too
  }
  const cached = cache.get(file);
  if (cached && cached.mtimeMs === mtimeMs) return cached.config;

  let config = DEFAULTS;
  if (mtimeMs !== -1) {
    try {
      config = normalize(JSON.parse(fs.readFileSync(file, 'utf8')));
    } catch {
      config = DEFAULTS;
    }
  }
  cache.set(file, { mtimeMs, config });
  return config;
}

/** Host-root-relative source roots scanned for components. Never empty. */
export function getComponentRoots(pgDir?: string): string[] {
  return readHostPathsConfig(pgDir).componentRoots;
}

/** The first configured component root (the host's main source dir). */
export function primaryComponentRoot(pgDir?: string): string {
  return getComponentRoots(pgDir)[0] ?? DEFAULT_COMPONENT_ROOTS[0];
}

/** The configured router kind (`auto` = detect from host dependencies). */
export function getRouterKind(pgDir?: string): RouterKind {
  return readHostPathsConfig(pgDir).router;
}

/**
 * Absolute POSIX prefixes (trailing `/`) of every component root — the gate
 * used by transforms that must only touch host source modules.
 */
export function componentRootPrefixes(hostRoot: string, pgDir?: string): string[] {
  return getComponentRoots(pgDir).map(
    (root) => path.join(hostRoot, root).split(path.sep).join('/') + '/',
  );
}

/** Absolute component-root directories that exist on disk. */
export function resolveComponentRootDirs(hostRoot: string, pgDir?: string): string[] {
  return getComponentRoots(pgDir)
    .map((root) => path.join(hostRoot, root))
    .filter((dir) => {
      try {
        return fs.existsSync(dir) && fs.statSync(dir).isDirectory();
      } catch {
        return false;
      }
    });
}
