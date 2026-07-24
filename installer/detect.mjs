/**
 * Host detection for the installer: project root, package manager, router,
 * Tailwind CSS entry, and the host's `@/*` path alias. Read-only.
 */

import fs from 'node:fs';
import path from 'node:path';

/** Walk up from startDir to the nearest package.json declaring a vite dep. */
export function findHostRoot(startDir) {
  let dir = path.resolve(startDir);
  while (true) {
    const pkgPath = path.join(dir, 'package.json');
    if (fs.existsSync(pkgPath)) {
      try {
        const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
        if (pkg.dependencies?.vite || pkg.devDependencies?.vite) return dir;
      } catch {
        /* unreadable — keep walking */
      }
    }
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

export function readHostPackageJson(hostRoot) {
  try {
    return JSON.parse(fs.readFileSync(path.join(hostRoot, 'package.json'), 'utf8'));
  } catch {
    return {};
  }
}

export function hostDeps(hostRoot) {
  const pkg = readHostPackageJson(hostRoot);
  return { ...pkg.dependencies, ...pkg.devDependencies };
}

/** Same lockfile heuristics as template/setup.mjs: walk up from hostRoot so
 * monorepos keeping the lockfile at the workspace root detect correctly.
 * Nearest marker wins; the walk stops at the repo boundary (.git). */
export function detectPackageManager(hostRoot) {
  let dir = path.resolve(hostRoot);
  while (true) {
    const has = (f) => fs.existsSync(path.join(dir, f));
    if (has('bun.lockb') || has('bun.lock')) return 'bun';
    if (has('pnpm-lock.yaml') || has('pnpm-workspace.yaml')) return 'pnpm';
    if (has('yarn.lock')) return 'yarn';
    if (has('package-lock.json')) return 'npm';
    const parent = path.dirname(dir);
    if (has('.git') || parent === dir) return 'npm';
    dir = parent;
  }
}

/** 'tanstack' | 'react-router' | 'none' from host dependencies. */
export function detectRouter(hostRoot) {
  const deps = hostDeps(hostRoot);
  if (deps['@tanstack/react-router']) return 'tanstack';
  if (deps['react-router'] || deps['react-router-dom']) return 'react-router';
  return 'none';
}

function walkCssFiles(dir, out, depth = 0) {
  if (depth > 6) return;
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) walkCssFiles(abs, out, depth + 1);
    else if (entry.isFile() && entry.name.endsWith('.css')) out.push(abs);
  }
}

/**
 * The host's global stylesheet: a css file under the component roots that
 * pulls in Tailwind (`@import "tailwindcss"` / `@tailwind`). Returns a
 * host-root-relative POSIX path, or null.
 */
export function detectCssEntry(hostRoot, componentRoots = ['src']) {
  const candidates = [];
  for (const root of componentRoots) {
    const files = [];
    walkCssFiles(path.join(hostRoot, root), files);
    for (const abs of files) {
      let content = '';
      try {
        content = fs.readFileSync(abs, 'utf8');
      } catch {
        continue;
      }
      if (/@import\s+["']tailwindcss["']|@tailwind\s/.test(content)) {
        candidates.push(path.relative(hostRoot, abs).split(path.sep).join('/'));
      }
    }
  }
  if (candidates.length === 0) return null;
  // Prefer conventional entry names, then the shortest path.
  const score = (p) => {
    const base = path.basename(p).toLowerCase();
    let s = p.split('/').length * 10;
    if (/^(tailwind|index|main|global|globals|app|styles?)\.css$/.test(base)) s -= 5;
    return s;
  };
  candidates.sort((a, b) => score(a) - score(b) || a.localeCompare(b));
  return candidates[0];
}

/** Tolerant JSONC parse for tsconfig files (comments + trailing commas). */
export function parseJsonc(raw) {
  const noComments = raw
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/[^\n]*/g, '$1');
  const noTrailingCommas = noComments.replace(/,\s*([}\]])/g, '$1');
  return JSON.parse(noTrailingCommas);
}

/**
 * The host's `@/*` path-alias target from tsconfig, as the playground
 * tsconfig's paths value (relative to the playground dir at <host>/playground).
 * Falls back to '../src/*' when no alias is declared.
 */
export function detectAliasPaths(hostRoot) {
  for (const name of ['tsconfig.json', 'tsconfig.app.json', 'tsconfig.base.json', 'jsconfig.json']) {
    const file = path.join(hostRoot, name);
    if (!fs.existsSync(file)) continue;
    try {
      const config = parseJsonc(fs.readFileSync(file, 'utf8'));
      const target = config?.compilerOptions?.paths?.['@/*']?.[0];
      if (typeof target === 'string') {
        const clean = target.replace(/^\.\//, '');
        return { detected: true, playgroundPathsTarget: `../${clean}`.replace(/\/\/+/g, '/') };
      }
    } catch {
      /* unparseable — try the next candidate */
    }
  }
  return { detected: false, playgroundPathsTarget: '../src/*' };
}

/**
 * Directories directly under each component root that contain no .tsx/.jsx
 * files at all — worth excluding from component discovery as noise.
 */
export function detectExcludeDirs(hostRoot, componentRoots = ['src']) {
  const hasComponentFiles = (dir, depth = 0) => {
    if (depth > 6) return false;
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return false;
    }
    for (const entry of entries) {
      if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
      const abs = path.join(dir, entry.name);
      if (entry.isFile() && /\.(tsx|jsx)$/.test(entry.name)) return true;
      if (entry.isDirectory() && hasComponentFiles(abs, depth + 1)) return true;
    }
    return false;
  };

  const excludes = [];
  for (const root of componentRoots) {
    const rootAbs = path.join(hostRoot, root);
    let entries;
    try {
      entries = fs.readdirSync(rootAbs, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith('.') || entry.name === 'node_modules') continue;
      if (!hasComponentFiles(path.join(rootAbs, entry.name))) {
        excludes.push(`${root}/${entry.name}/`);
      }
    }
  }
  return excludes.sort();
}

/** Find the host's vite config file, or null. */
export function findViteConfig(hostRoot) {
  for (const name of ['vite.config.ts', 'vite.config.mts', 'vite.config.js', 'vite.config.mjs']) {
    const file = path.join(hostRoot, name);
    if (fs.existsSync(file)) return file;
  }
  return null;
}
