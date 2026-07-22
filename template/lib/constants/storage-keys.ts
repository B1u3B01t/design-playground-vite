// ============================================================================
// Playground Constants — Storage Keys
// localStorage / sessionStorage keys (plus a couple of showcase id/url consts
// that live alongside them).
// ============================================================================

// ---------------------------------------------------------------------------
// localStorage Keys
// ---------------------------------------------------------------------------

/** Key for persisting canvas state (nodes, edges, counter) */
export const STORAGE_KEY = 'playground-canvas-state';

/** Key for persisting the list of available AI models */
export const MODELS_STORAGE_KEY = 'playground-ai-models';

/** Key for persisting the user's last selected AI model */
export const SELECTED_MODEL_STORAGE_KEY = 'playground-selected-model';

/** Key for persisting enabled model selections in settings */
export const ENABLED_MODELS_STORAGE_KEY = 'playground-model-settings';

/** Key for persisting user keybinding overrides */
export const KEYBINDINGS_STORAGE_KEY = 'playground-keybindings';

/** Key for persisting the dev-mode toggle (gates Refresh/Clear in the header) */
export const DEV_MODE_STORAGE_KEY = 'playground-dev-mode';

/** Key for persisting the preview color-scheme override ('auto' | 'light' | 'dark') */
export const PREVIEW_COLOR_SCHEME_STORAGE_KEY = 'playground-preview-color-scheme';

/** Sidebar drag id for the generated design-system showcase */
export const DESIGN_SYSTEM_SHOWCASE_ID = 'design-system:showcase';

/** API URL serving raw HTML for the generated design-system showcase */
export const DESIGN_SYSTEM_SHOWCASE_RAW_URL = '/playground/api/design/preview-showcase?raw=1';

/**
 * localStorage flag set once the first-launch DESIGN.md autogen has been
 * cancelled or errored, so it never re-prompts on subsequent reloads.
 */
export const DESIGNMD_AUTOGEN_DISMISSED_KEY = 'pg-designmd-autogen-dismissed';

/** Key for persisting presence bubbles across page reloads */
export const PRESENCE_BUBBLES_STORAGE_KEY = 'playground-presence-bubbles';

/** Key for persisting generation info across page reloads */
export const GENERATION_INFO_STORAGE_KEY = 'playground-generation-info';

/** Key for persisting the add-all queue in sessionStorage */
export const ADD_ALL_QUEUE_STORAGE_KEY = 'playground-add-all-queue';

// Telemetry storage keys (notice ack, session dedupe) live with the rest of
// the telemetry module — see ./telemetry/constants.ts and TELEMETRY.md.

/** localStorage key for persisting the active provider selection */
export const PROVIDER_STORAGE_KEY = 'playground-provider';
