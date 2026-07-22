/**
 * Types for playground.config.tsx — the host-specific configuration file at the
 * playground root. The config is consumed in two places:
 *
 *   - Browser (ui/main.tsx, node renderers): hostCss + decorators.
 *   - Node via ssrLoadModule (discovery pipeline): componentRoots, exclude,
 *     routes — plain data only.
 *
 * Keep decorators lightweight: they wrap every in-document component preview.
 */

import type { ReactNode } from 'react';

/** A manually-declared page route (Tier-4 discovery source). */
export interface ManualRoute {
  /** Route path pattern, e.g. '/app/settings' or '/customers/$slug'. */
  routePath: string;
  /** Source file relative to the host root, when known. */
  filePath?: string;
  /** Sample params for rendering dynamic segments, e.g. { slug: 'acme' }. */
  sampleParams?: Record<string, string>;
}

export interface PlaygroundConfig {
  /** Host global stylesheets, as dev-server paths (e.g. '/src/style.css').
   * Imported by the playground UI so host components render with their theme. */
  hostCss?: string[];
  /** Directories (host-root-relative) scanned for components. Default: ['src']. */
  componentRoots?: string[];
  /** Glob-ish path fragments excluded from component discovery, in addition to
   * built-in excludes (routes dir, tests, generated files). */
  exclude?: string[];
  /** Extra page routes merged into discovery (source: 'config'). */
  routes?: ManualRoute[];
  /** Storybook-style decorators wrapped around every in-document component
   * preview, outermost first. Provide the host's context providers here. */
  decorators?: Array<(children: ReactNode) => ReactNode>;
}

/** Identity helper for typing + future defaulting. */
export function definePlaygroundConfig(config: PlaygroundConfig): PlaygroundConfig {
  return config;
}
