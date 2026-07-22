/**
 * Advisory write-confinement check for agent generations.
 *
 * The generate route spawns an agent CLI with permission-skipping flags; the
 * only thing keeping its writes inside iterations/ / canvas-components/ / the
 * target page dir is the PROMPT. This helper lists what actually changed in the
 * working tree after a run and reports anything outside the expected roots, so
 * the UI can warn instead of silently trusting the agent.
 *
 * Git-based (working tree porcelain). Returns null when git is unavailable or
 * the project isn't a repo — in that case we simply can't tell, and callers
 * treat the result as "no signal" rather than "all clear".
 */
import { execFile } from 'node:child_process';

function toPosix(p: string): string {
  return p.split('\\').join('/');
}

/** Normalize an expected root to a POSIX prefix with a single trailing slash. */
function normalizeRoot(root: string): string {
  const posix = toPosix(root).replace(/^\.\//, '').replace(/\/+$/, '');
  return posix ? `${posix}/` : '';
}

/** Parse `git status --porcelain -z` into the set of changed paths (both sides
 * of a rename included — we only care whether any path escapes the roots). */
function parsePorcelainZ(stdout: string): string[] {
  const paths: string[] = [];
  for (const entry of stdout.split('\0')) {
    if (!entry) continue;
    // Records with a status prefix look like "XY path"; the bare second half of
    // a rename record has no prefix.
    const path = entry.length >= 4 && entry[2] === ' ' ? entry.slice(3) : entry;
    if (path) paths.push(toPosix(path));
  }
  return paths;
}

/**
 * Return working-tree paths (relative to the repo root) that changed but fall
 * outside every expected root. `[]` means all writes were confined; `null`
 * means the check couldn't run (no git / not a repo).
 */
export function collectUnexpectedWrites(
  expectedRootsRelative: string[],
): Promise<string[] | null> {
  const roots = expectedRootsRelative.map(normalizeRoot).filter(Boolean);
  return new Promise((resolve) => {
    try {
      execFile(
        'git',
        ['status', '--porcelain', '-z', '-uall'],
        { timeout: 3_000, cwd: process.cwd(), maxBuffer: 8 * 1024 * 1024 },
        (error, stdout) => {
          if (error) return resolve(null);
          const changed = parsePorcelainZ(stdout);
          const unexpected = changed.filter(
            (p) => !roots.some((root) => p === root.slice(0, -1) || p.startsWith(root)),
          );
          resolve(unexpected);
        },
      );
    } catch {
      resolve(null);
    }
  });
}
