import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { primaryComponentRoot } from './host-paths';

/**
 * Candidate playground locations, in preference order, relative to the host
 * project root. The Vite playground installs at the project root by default
 * (`playground/`), or under `src/` for hosts that prefer everything in src.
 */
const CANDIDATE_RELATIVE_DIRS = [
  'playground',
  path.join('src', 'playground'),
];

/**
 * Files that only exist in a *real* playground install (the app shell), never
 * in a sparse directory that an agent may have created just to drop a single
 * generated artifact. Used to disambiguate when more than one candidate exists.
 */
const APP_SHELL_SENTINELS = ['PlaygroundClient.tsx', 'registry.tsx'];

function hasAppShell(dir: string): boolean {
  return APP_SHELL_SENTINELS.some((f) => fs.existsSync(path.join(dir, f)));
}

/**
 * Derive the playground dir from *this module's own location* on disk. This
 * module lives at `<playground>/lib/resolve-playground-dir.ts`, so walking up
 * one directory yields the playground root — independent of `process.cwd()`,
 * which fixes monorepos and non-standard dev-server working directories.
 *
 * Returns null when the module path can't be resolved to a real source
 * location (e.g. when a bundler virtualizes it into `.next/`).
 */
function fromModuleLocation(): string | null {
  try {
    const here = path.dirname(fileURLToPath(import.meta.url)); // <playground>/lib
    const candidate = path.resolve(here, '..'); // <playground>
    if (hasAppShell(candidate)) return candidate;
  } catch {
    // import.meta unavailable or bundled — fall through to cwd resolution.
  }
  return null;
}

/** Walk up from `start` (bounded) looking for a candidate that has the shell. */
function fromUpwardWalk(start: string): string | null {
  let dir = start;
  for (let i = 0; i < 6; i += 1) {
    for (const rel of CANDIDATE_RELATIVE_DIRS) {
      const candidate = path.join(dir, rel);
      if (fs.existsSync(candidate) && hasAppShell(candidate)) return candidate;
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

let cachedDir: string | null = null;

/**
 * Resolve the playground directory. Resolution order:
 *   1. `PLAYGROUND_DIR` env override (absolute path) — for unusual layouts.
 *   2. This module's own on-disk location (cwd-independent; fixes monorepos).
 *   3. cwd-relative candidates that contain the app shell (`src/app/playground`
 *      or `app/playground`, non-src winning on tie).
 *   4. Bounded upward walk from cwd (cwd is a nested package or above the app).
 *   5. Any cwd-relative candidate that merely exists.
 *
 * Throws a descriptive error if none is found, instead of silently returning a
 * nonexistent path (which used to send file writes into a phantom directory).
 */
export function resolvePlaygroundDir(): string {
  if (cachedDir) return cachedDir;

  const override = process.env.PLAYGROUND_DIR;
  if (override && fs.existsSync(override)) {
    cachedDir = path.resolve(override);
    return cachedDir;
  }

  const fromModule = fromModuleLocation();
  if (fromModule) {
    cachedDir = fromModule;
    return cachedDir;
  }

  const root = process.cwd();
  const candidates = CANDIDATE_RELATIVE_DIRS.map((d) => path.join(root, d));

  const withShell = candidates.filter((dir) => fs.existsSync(dir) && hasAppShell(dir));
  if (withShell.length === 1) {
    cachedDir = withShell[0];
    return cachedDir;
  }
  if (withShell.length > 1) {
    const appDir = path.join(root, 'app', 'playground');
    cachedDir = withShell.includes(appDir) ? appDir : withShell[0];
    return cachedDir;
  }

  const walked = fromUpwardWalk(root);
  if (walked) {
    cachedDir = walked;
    return cachedDir;
  }

  const existing = candidates.filter((dir) => fs.existsSync(dir));
  if (existing.length > 0) {
    cachedDir = existing[0];
    return cachedDir;
  }

  throw new Error(
    `[playground] Could not locate the playground directory. Tried the module ` +
      `location, ${JSON.stringify(CANDIDATE_RELATIVE_DIRS)} under ${root}, and an ` +
      `upward walk. Set the PLAYGROUND_DIR env var to the absolute path of the ` +
      `playground folder if it lives in a non-standard location.`,
  );
}

/**
 * The host project root — the nearest ancestor of the playground dir that has a
 * `package.json` declaring a `vite` dependency. Falls back to `process.cwd()`.
 *
 * Use this (not `process.cwd()`) for host-level paths: `.gitignore`, `public/`,
 * `DESIGN.md`, `src/`.
 */
export function resolveHostRoot(): string {
  // Start above the playground dir: the playground has its OWN package.json
  // (the nested-deps manifest), so it must never be mistaken for the host root.
  let dir = path.dirname(resolvePlaygroundDir());
  for (let i = 0; i < 8; i += 1) {
    const pkgPath = path.join(dir, 'package.json');
    if (fs.existsSync(pkgPath)) {
      try {
        const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as {
          dependencies?: Record<string, string>;
          devDependencies?: Record<string, string>;
        };
        if (pkg.dependencies?.vite || pkg.devDependencies?.vite) return dir;
      } catch {
        // Unreadable/partial package.json — keep walking.
      }
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return process.cwd();
}

/** The host's main source directory (the first configured component root,
 * default `src`), or the host root itself when it doesn't exist on disk. */
export function resolveHostAppDir(): string {
  const srcDir = path.join(resolveHostRoot(), primaryComponentRoot());
  return fs.existsSync(srcDir) ? srcDir : resolveHostRoot();
}

/**
 * The resolved playground directory as a POSIX path relative to the host
 * project root (e.g. `"src/app/playground"` or `"app/playground"`).
 *
 * Use this anywhere a path needs to be embedded in a string handed to the
 * coding agent (prompts) or to the browser, so generated files land in the
 * real playground directory regardless of the host layout.
 */
export function resolvePlaygroundDirRelative(): string {
  const rel = path.relative(resolveHostRoot(), resolvePlaygroundDir());
  return rel.split(path.sep).join('/');
}

/**
 * Every candidate playground directory that currently exists on disk, with the
 * resolved (canonical) directory first. Useful for defensive scanning so that
 * files stranded in a sparse directory from a prior buggy run still surface.
 */
export function listPlaygroundDirs(): string[] {
  const root = resolveHostRoot();
  const resolved = resolvePlaygroundDir();
  const existing = CANDIDATE_RELATIVE_DIRS.map((d) => path.join(root, d)).filter((dir) =>
    fs.existsSync(dir),
  );
  return [resolved, ...existing.filter((dir) => dir !== resolved)];
}

/** All playground roots that exist on disk (both layouts). */
export function resolveAllPlaygroundDirs(): string[] {
  const root = resolveHostRoot();
  const dirs = CANDIDATE_RELATIVE_DIRS.map((d) => path.join(root, d)).filter((dir) =>
    fs.existsSync(dir),
  );
  const resolved = resolvePlaygroundDir();
  if (!dirs.includes(resolved) && fs.existsSync(resolved)) dirs.unshift(resolved);
  return dirs;
}

/** Every iterations/ folder under existing playground roots, canonical first. */
export function resolveIterationsDirs(): string[] {
  return listPlaygroundDirs()
    .map((dir) => path.join(dir, 'iterations'))
    .filter((dir) => fs.existsSync(dir));
}

/** Primary canvas-components directory for the resolved playground root. */
export function resolveCanvasComponentsDir(): string {
  return path.join(resolvePlaygroundDir(), 'canvas-components');
}
