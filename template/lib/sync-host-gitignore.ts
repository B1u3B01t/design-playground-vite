/**
 * Non-throwing wrappers around host-gitignore.mjs for Next.js server code.
 * Gitignore sync must never break generation or file operations.
 */

import { resolveHostRoot } from './resolve-playground-dir';

export function syncPublicFrameGitignoreSafe(root: string = resolveHostRoot()): void {
  void import('./host-gitignore.mjs')
    .then((mod) => {
      mod.syncPublicFrameGitignore(root);
    })
    .catch((err) => {
      console.warn('[playground] public-frame .gitignore sync failed:', err);
    });
}

// Once-per-process guard that survives HMR module re-evaluation in dev.
const GLOBAL_KEY = '__playgroundGitignoreEnsured';

/**
 * Ensure the host `.gitignore` contains the managed playground blocks. Runs at
 * most once per server process, only in `next dev`, entirely best-effort.
 *
 * This is the runtime safety net for users who copy the playground folder in
 * and start the dev server WITHOUT running `setup.mjs` (the only other place
 * the static ignore block was written). Without it, generated artifacts
 * (iterations, HTML frames, the PDF worker, temp logs) get committed to the
 * user's repo. If any playground-ignored path is already tracked, we log the
 * exact `git rm -r --cached` command to fix it.
 */
export function ensureHostGitignoreOnce(): void {
  if (process.env.NODE_ENV !== 'development') return;
  const g = globalThis as unknown as Record<string, boolean>;
  if (g[GLOBAL_KEY]) return;
  g[GLOBAL_KEY] = true;

  void import('./host-gitignore.mjs')
    .then((mod) => {
      const root = resolveHostRoot();
      const result = mod.ensureHostGitignore(root, { includePdfWorker: true });
      if (result?.trackedWarning) {
        console.warn(
          '\n[playground] Some playground artifacts are already tracked by git and ' +
            'would be committed. Run this from your project root to untrack them ' +
            '(your files stay on disk):\n' +
            '  node playground/setup.mjs --untrack\n' +
            'or:  git rm -r --cached playground/node_modules .playground-temp ' +
            "public/pdf.worker.min.mjs 'public/frame-*'\n",
        );
      }
    })
    .catch((err) => {
      console.warn('[playground] .gitignore setup failed (non-fatal):', err);
    });
}
