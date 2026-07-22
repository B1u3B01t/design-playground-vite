/**
 * Shared helpers for marking same-origin page iframes as playground previews.
 * Kept outside ComponentNode so drop handlers and controls can reuse them.
 *
 * Preset lists come from `previewSeam` in playground.config.tsx — the host's
 * declaration of which personas/states/scenarios its preview seam understands
 * (see docs/PREVIEW-SEAM.md for the `__pg_*` query-param contract). Hosts
 * without a seam leave `previewSeam` unset: the lists are empty, the picker
 * controls hide, and iframes carry only `__pg=1` (+ variant params).
 */

import { playgroundConfig } from '../playground.config';

/** A selectable preset. `default: true` marks the value that means "no param". */
export interface PreviewPresetOption {
  value: string;
  label: string;
  default?: boolean;
}

export type PagePreviewUser = string;
export type PagePreviewState = string;
export type PagePreviewScenario = string;

const seam = playgroundConfig.previewSeam ?? {};

export const PAGE_PREVIEW_USERS: PreviewPresetOption[] = seam.users ?? [];
export const PAGE_PREVIEW_STATES: PreviewPresetOption[] = seam.states ?? [];
export const PAGE_PREVIEW_SCENARIOS: PreviewPresetOption[] = seam.scenarios ?? [];

function defaultValue(options: PreviewPresetOption[]): string | undefined {
  return (options.find((o) => o.default) ?? options[0])?.value;
}

export const DEFAULT_PREVIEW_USER = defaultValue(PAGE_PREVIEW_USERS);
export const DEFAULT_PREVIEW_STATE = defaultValue(PAGE_PREVIEW_STATES);
export const DEFAULT_PREVIEW_SCENARIO = defaultValue(PAGE_PREVIEW_SCENARIOS);

export interface PagePreviewParams {
  previewUser?: PagePreviewUser;
  previewState?: PagePreviewState;
  /** Force the mock session even if the developer is logged in (`__pg_force=1`). */
  previewForce?: boolean;
  /** Data scenario (`__pg_scenario=`), e.g. typical | empty | dense | error. */
  previewScenario?: PagePreviewScenario;
  /** Swappable-section variants: { slot: variantId } → `__pg_variant_<slot>=<id>`. */
  previewVariants?: Record<string, string>;
}

/**
 * Appends `__pg=1` plus optional `__pg_user` / `__pg_state` / `__pg_force` /
 * `__pg_scenario` / `__pg_variant_<slot>` so the host preview seam seeds the
 * right fixture and the plugin swaps in the chosen section variant. Params
 * equal to the configured default preset are omitted (the default is what the
 * seam does with no param). Not used for open-in-new-tab links (those keep
 * real auth intact).
 */
export function withPreviewMarker(url: string, params: PagePreviewParams = {}): string {
  const join = url.includes('?') ? '&' : '?';
  let out = `${url}${join}__pg=1`;
  if (params.previewUser && params.previewUser !== DEFAULT_PREVIEW_USER) {
    out += `&__pg_user=${encodeURIComponent(params.previewUser)}`;
  }
  if (params.previewState && params.previewState !== DEFAULT_PREVIEW_STATE) {
    out += `&__pg_state=${encodeURIComponent(params.previewState)}`;
  }
  if (params.previewForce) {
    out += `&__pg_force=1`;
  }
  if (params.previewScenario && params.previewScenario !== DEFAULT_PREVIEW_SCENARIO) {
    out += `&__pg_scenario=${encodeURIComponent(params.previewScenario)}`;
  }
  for (const [slot, id] of Object.entries(params.previewVariants ?? {})) {
    if (id) out += `&__pg_variant_${encodeURIComponent(slot)}=${encodeURIComponent(id)}`;
  }
  return out;
}
