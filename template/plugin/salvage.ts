/**
 * Import salvage for agent-generated files (iterations/, canvas-components/).
 *
 * Agents copying a host component into the playground sometimes copy its
 * RELATIVE imports verbatim — paths that resolved from the component's
 * original directory but not from the playground folder. (The Next.js host
 * used `@/` aliases, which resolve from anywhere; Vite hosts often use plain
 * relative imports, so copied specifiers break.)
 *
 * When an import from a generated file fails naive resolution, we try to find
 * the intended host module: first `<root>/<tail>` (the specifier minus its
 * `../` prefix) for each configured component root, then a unique file under
 * the roots whose path ends with the tail. Dev-only, logged, and only
 * consulted for imports that would otherwise error.
 */

import fs from 'node:fs';
import path from 'node:path';
import { resolveComponentRootDirs } from '../lib/host-paths';

const EXTENSIONS = ['.tsx', '.ts', '.jsx', '.js', '.mjs', '.css', '.svg', '.png', '.json'];

/** Resolve a base path the way Vite would (exact, +ext, /index). */
export function resolveWithExtensions(base: string): string | null {
  try {
    if (fs.existsSync(base) && fs.statSync(base).isFile()) return base;
  } catch {
    return null;
  }
  for (const ext of EXTENSIONS) {
    const candidate = `${base}${ext}`;
    if (fs.existsSync(candidate)) return candidate;
  }
  for (const ext of ['.tsx', '.ts', '.jsx', '.js']) {
    const candidate = path.join(base, `index${ext}`);
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

function walkFiles(dir: string, out: string[]): void {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) walkFiles(abs, out);
    else out.push(abs);
  }
}

/**
 * Find the host module a broken relative specifier most plausibly meant.
 * Returns an absolute file path, or null.
 */
export function salvageHostImport(specifier: string, rootDir: string): string | null {
  const tail = specifier.replace(/^(\.\.\/)+/, '').replace(/^(\.\/)+/, '');
  if (!tail || tail.includes('..')) return null;

  const rootDirs = resolveComponentRootDirs(rootDir);

  // 1. The common case: the specifier was root-ish (../../design-system).
  for (const srcDir of rootDirs) {
    const direct = resolveWithExtensions(path.join(srcDir, tail));
    if (direct) return direct;
  }

  // 2. Tail search: a unique file under the source roots ending with the tail.
  const files: string[] = [];
  for (const srcDir of rootDirs) walkFiles(srcDir, files);
  const tailPosix = `/${tail}`;
  const matches = files.filter((file) => {
    const posix = file.split(path.sep).join('/');
    if (posix.endsWith(tailPosix)) return true; // tail already has an extension
    const noExt = posix.replace(/\.(tsx|ts|jsx|js|mjs)$/, '');
    return noExt.endsWith(tailPosix) || noExt.endsWith(`${tailPosix}/index`);
  });

  if (matches.length === 0) return null;
  if (matches.length > 1) {
    console.warn(
      `[playground] ambiguous salvage for "${specifier}" — ${matches.length} candidates, using ${matches[0]}`,
    );
  }
  return matches[0] ?? null;
}
