/**
 * Vite glob module maps — the replacement for the Next.js version's codegen
 * (`registry.generated.ts`, generated `iterations/index.ts`, …).
 *
 * `import.meta.glob` gives a complete lazy-import map for every matching file,
 * maintained by Vite itself: creating or deleting a file invalidates this
 * module via HMR, so new iterations/mock data appear without any codegen step.
 *
 * The HOST glob lives in `registry-modules.gen.ts` (glob patterns must be
 * literals, so the plugin regenerates that file from `componentRoots` in
 * playground.config.json at dev-server start — see plugin/gen-modules.ts).
 *
 * Keys are the literal glob-matched paths:
 *   hostModules:    '/src/components/patterns/StatCard.tsx' (root-relative)
 *   mockDataModules:'./data/Home.mockData.ts'               (playground-relative)
 */

import { hostModules, hostModuleRoots } from './registry-modules.gen';

export { hostModules };

export const mockDataModules = import.meta.glob('./data/*.mockData.ts') as Record<
  string,
  () => Promise<{ mockData?: Record<string, unknown> }>
>;

/** Hand-written composed previews for compound/overlay primitives that can't
 * render standalone (Dialog, Menu, Tabs, …). Registered via discovery entries
 * whose importPath points into playground/previews/. */
export const previewModules = import.meta.glob('./previews/*.tsx') as Record<
  string,
  () => Promise<Record<string, unknown>>
>;

/** Resolve a discovered component by its host-root-relative import path. */
export async function loadHostComponent(
  importPath: string,
  exportName: string,
): Promise<{ default: import('react').ComponentType<Record<string, unknown>> }> {
  // Composed preview wrappers live inside the playground, not host src.
  const previewMatch = importPath.match(/(?:^|\/)previews\/([^/]+)$/);
  const key = importPath.startsWith('/') ? importPath : `/${importPath}`;
  const loader = previewMatch
    ? previewModules[`./previews/${previewMatch[1]}`]
    : hostModules[key];
  if (!loader) {
    throw new Error(
      `[playground] "${importPath}" is not part of the host source glob ` +
        `(componentRoots: ${hostModuleRoots.join(', ')} — see playground.config.json).`,
    );
  }
  const mod = await loader();
  const picked = (exportName === 'default' ? mod.default : mod[exportName]) ?? mod.default;
  if (!picked) {
    throw new Error(`[playground] "${importPath}" has no export named "${exportName}".`);
  }
  return { default: picked as import('react').ComponentType<Record<string, unknown>> };
}

/** Load the mock props module for a discovered component, or null when absent. */
export async function loadMockData(
  mockDataName: string,
): Promise<Record<string, unknown> | null> {
  const loader = mockDataModules[`./data/${mockDataName}.mockData.ts`];
  if (!loader) return null;
  try {
    const mod = await loader();
    return mod.mockData ?? null;
  } catch (err) {
    console.warn(`[playground] failed to load mock data "${mockDataName}":`, err);
    return null;
  }
}
