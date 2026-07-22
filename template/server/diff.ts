import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import os from 'node:os';
import path from 'node:path';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';

const execFileP = promisify(execFile);

/**
 * Produce a unified diff between two strings that, when applied via
 * `git apply`, modifies the file at `originalPath` (repo-relative). Both sides
 * are written to identically-named files inside sibling `a/` and `b/` temp
 * trees and diffed with `git diff --no-index` — the same trick git uses
 * internally. Extracted from flow-adopt so promotion shares one implementation.
 */
export async function diffStrings(
  original: string,
  modified: string,
  originalPath: string,
): Promise<string> {
  const tmpRoot = await mkdtemp(path.join(os.tmpdir(), 'pg-diff-'));
  const aPath = path.join(tmpRoot, 'a', originalPath);
  const bPath = path.join(tmpRoot, 'b', originalPath);
  try {
    await mkdir(path.dirname(aPath), { recursive: true });
    await mkdir(path.dirname(bPath), { recursive: true });
    await writeFile(aPath, original, 'utf-8');
    await writeFile(bPath, modified, 'utf-8');
    let stdout = '';
    try {
      const result = await execFileP(
        'git',
        [
          'diff',
          '--no-index',
          '--src-prefix=a/',
          '--dst-prefix=b/',
          '--',
          path.join('a', originalPath),
          path.join('b', originalPath),
        ],
        { cwd: tmpRoot, maxBuffer: 10 * 1024 * 1024 },
      );
      stdout = result.stdout;
    } catch (err) {
      // git diff --no-index exits 1 when files differ — that's success.
      const e = err as { code?: number; stdout?: string };
      if (e.code === 1 && typeof e.stdout === 'string') stdout = e.stdout;
      else throw err;
    }
    return stdout;
  } finally {
    await rm(tmpRoot, { recursive: true, force: true }).catch(() => {});
  }
}
