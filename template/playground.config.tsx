/**
 * Host configuration (browser side) — generated per host by the installer;
 * this shipped default is intentionally minimal. Safe to edit.
 *
 * - hostCss: your app's global stylesheets (dev-server paths) so components
 *   render with your theme on the canvas.
 * - decorators: context providers wrapped around every in-document component
 *   preview (query client, theme, router stub, …), outermost first.
 * - previewSeam: the persona/state/scenario presets your app's preview seam
 *   understands (see docs/PREVIEW-SEAM.md). Leave unset until you implement
 *   the seam — the picker controls stay hidden.
 *
 * Plain-data scan settings (router, componentRoots, exclude, routes) live in
 * playground.config.json.
 */

import { definePlaygroundConfig } from './lib/playground-config';

export const playgroundConfig = definePlaygroundConfig({
  hostCss: [],
  decorators: [],
});

export default playgroundConfig;
