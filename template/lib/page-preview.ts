/**
 * Shared helpers for marking same-origin page iframes as playground previews.
 * Kept outside ComponentNode so drop handlers and controls can reuse them.
 */

// Preset lists come from the host's shared source of truth so the playground
// controls can never offer a user/state the seam doesn't understand.
import {
  PREVIEW_USER_OPTIONS,
  PREVIEW_USER_STATES,
  PREVIEW_USER_STATE_LABELS,
  PREVIEW_SCENARIOS,
  PREVIEW_SCENARIO_LABELS,
  type PreviewUserParam,
  type PreviewUserState,
  type PreviewScenario,
} from '@/sections/auth/preview/preview-presets';

export type PagePreviewUser = PreviewUserParam;
export type PagePreviewState = PreviewUserState;
export type PagePreviewScenario = PreviewScenario;

export const PAGE_PREVIEW_USERS: { value: PagePreviewUser; label: string }[] = PREVIEW_USER_OPTIONS;

export const PAGE_PREVIEW_STATES: { value: PagePreviewState; label: string }[] =
  PREVIEW_USER_STATES.map((value) => ({ value, label: PREVIEW_USER_STATE_LABELS[value] }));

export const PAGE_PREVIEW_SCENARIOS: { value: PagePreviewScenario; label: string }[] =
  PREVIEW_SCENARIOS.map((value) => ({ value, label: PREVIEW_SCENARIO_LABELS[value] }));

export interface PagePreviewParams {
  previewUser?: PagePreviewUser;
  previewState?: PagePreviewState;
  /** Force the mock session even if the developer is logged in (`__pg_force=1`). */
  previewForce?: boolean;
  /** Data scenario (`__pg_scenario=`): typical | empty | dense | error. */
  previewScenario?: PagePreviewScenario;
  /** Swappable-section variants: { slot: variantId } → `__pg_variant_<slot>=<id>`. */
  previewVariants?: Record<string, string>;
}

/**
 * Appends `__pg=1` plus optional `__pg_user` / `__pg_state` / `__pg_force` /
 * `__pg_variant_<slot>` so the host auth preview seam seeds the right fixture
 * and the plugin swaps in the chosen section variant. Not used for
 * open-in-new-tab links (those keep real auth intact).
 */
export function withPreviewMarker(url: string, params: PagePreviewParams = {}): string {
  const join = url.includes('?') ? '&' : '?';
  let out = `${url}${join}__pg=1`;
  if (params.previewUser) {
    out += `&__pg_user=${encodeURIComponent(params.previewUser)}`;
  }
  if (params.previewState && params.previewState !== 'completed') {
    out += `&__pg_state=${encodeURIComponent(params.previewState)}`;
  }
  if (params.previewForce) {
    out += `&__pg_force=1`;
  }
  if (params.previewScenario && params.previewScenario !== 'typical') {
    out += `&__pg_scenario=${encodeURIComponent(params.previewScenario)}`;
  }
  for (const [slot, id] of Object.entries(params.previewVariants ?? {})) {
    if (id) out += `&__pg_variant_${encodeURIComponent(slot)}=${encodeURIComponent(id)}`;
  }
  return out;
}
