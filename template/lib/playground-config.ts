/**
 * Types for playground.config.tsx — the browser-side half of the host
 * configuration (imported by ui/main.tsx and the preview pipeline).
 *
 * Plain-data scan settings (router, componentRoots, exclude, routes) live in
 * playground.config.json instead, read from Node via lib/host-paths.ts —
 * the Vite plugin is bundled into the host's vite.config and cannot load TSX.
 *
 * Keep decorators lightweight: they wrap every in-document component preview.
 */

import type { ReactNode } from 'react';

/** A selectable page-preview preset (see docs/PREVIEW-SEAM.md).
 * `default: true` marks the value the seam assumes when no param is sent. */
export interface PreviewSeamOption {
  value: string;
  label: string;
  default?: boolean;
}

/**
 * The host's page-preview seam declaration: which `__pg_user` / `__pg_state` /
 * `__pg_scenario` values the host app understands. Empty/absent lists hide the
 * corresponding picker controls; with no seam at all, page iframes carry only
 * `__pg=1`.
 */
export interface PreviewSeamConfig {
  users?: PreviewSeamOption[];
  states?: PreviewSeamOption[];
  scenarios?: PreviewSeamOption[];
}

export interface PlaygroundConfig {
  /** Host global stylesheets, as dev-server paths (e.g. '/src/style.css').
   * Imported by the playground UI so host components render with their theme. */
  hostCss?: string[];
  /** Storybook-style decorators wrapped around every in-document component
   * preview, outermost first. Provide the host's context providers here. */
  decorators?: Array<(children: ReactNode) => ReactNode>;
  /** Page-preview persona/state/scenario presets the host seam implements. */
  previewSeam?: PreviewSeamConfig;
}

/** Identity helper for typing + future defaulting. */
export function definePlaygroundConfig(config: PlaygroundConfig): PlaygroundConfig {
  return config;
}
