// ============================================================================
// Playground Constants — Generation / Iteration / Models
// Iteration dialog defaults, depth options, styling mode, model option type,
// cursor-chat defaults, and the CursorChat submit payload type.
// ============================================================================

// ---------------------------------------------------------------------------
// Iteration Dialog Defaults
// ---------------------------------------------------------------------------

/** Available iteration count options */
export const ITERATION_COUNT_OPTIONS = [1, 2, 3, 4] as const;

/** Default number of iterations to generate */
export const DEFAULT_ITERATION_COUNT = 3;

/** Default iteration depth — full tree so page iterations stay closer to the real app */
export const DEFAULT_DEPTH: 'shell' | '1-level' | 'all' = 'all';

/** Depth option definitions */
export const DEPTH_OPTIONS: { key: 'shell' | '1-level' | 'all'; label: string }[] = [
  { key: 'shell', label: 'Shell only' },
  { key: '1-level', label: '1 level deep' },
  { key: 'all', label: 'All levels' },
];

/** Default instructions used when the iterate chat is empty or drag-to-iterate is used */
export const DEFAULT_EMPTY_ITERATION_INSTRUCTIONS = 'make the layout professional and polished. elements should not overlap or clash.';

// ---------------------------------------------------------------------------
// Styling Mode
// ---------------------------------------------------------------------------

export type StylingMode = 'tailwind' | 'inline-css';

/** Default styling mode when no skill overrides it */
export const DEFAULT_STYLING_MODE: StylingMode = 'tailwind';

/** Styling mode options (for future UI dropdown) */
export const STYLING_MODE_OPTIONS: { key: StylingMode; label: string }[] = [
  { key: 'tailwind', label: 'Design System (Tailwind)' },
  { key: 'inline-css', label: 'Creative (Inline CSS)' },
];

// ---------------------------------------------------------------------------
// AI Models
// ---------------------------------------------------------------------------

export interface ModelOption {
  value: string;
  label: string;
}

// ---------------------------------------------------------------------------
// Cursor Chat Constants
// ---------------------------------------------------------------------------

/**
 * When true, chat with no canvas selection creates a freeform node.
 * When false, users must select a frame to edit or explore.
 */
export const ENABLE_FREEFORM_CHAT = false;

/**
 * Activation mode for the bottom docked chat bar:
 *   - 'always-on': the composer stays expanded/active at all times (default).
 *   - 'dynamic':   the bar rests as a minimized bubble and expands on cursor
 *                  proximity, focus, typing, or a canvas selection.
 * Flip to 'dynamic' to restore the proximity-reveal behavior.
 */
export type DockedChatBarMode = 'always-on' | 'dynamic';
export const DOCKED_CHAT_BAR_MODE: DockedChatBarMode = 'always-on';

/** Submit without an edit target when reference nodes (e.g. text notes) carry the context. */
export function canSubmitReferenceOnlyChat(input: {
  hasEditTarget: boolean;
  referenceNodeCount: number;
  skillPromptCount: number;
  text?: string;
}): boolean {
  if (input.hasEditTarget) return false;
  if (input.referenceNodeCount <= 0) return false;
  return input.skillPromptCount > 0 || Boolean(input.text?.trim());
}

/** Default iteration count when submitting via cursor chat */
export const CURSOR_CHAT_DEFAULT_COUNT = 3;

/** Default depth when submitting via cursor chat */
export const CURSOR_CHAT_DEFAULT_DEPTH = 'all' as const;

/** Payload submitted by the CursorChat component */
export interface CursorChatSubmitPayload {
  text: string;
  skillPrompts: string[];
  skillIds: string[];
  model: string;
  provider?: import('../providers/types').ProviderId;
  targetNodeId: string | null;
  targetComponentId: string | null;
  targetComponentName: string | null;
  targetType: 'component' | 'iteration' | 'image' | 'text' | 'stage' | null;
  sourceFilename?: string;
  iterationCount?: number;
  canvasPosition: { x: number; y: number };
  elementSelections?: {
    tagName: string;
    displayName: string;
    textContent: string;
    cssSelector: string;
    htmlSource: string;
    ancestorComponents: string[];
    nodeId: string;
    componentName: string;
  }[];
  referenceNodes?: {
    nodeId: string;
    componentId: string;
    componentName: string;
    type: 'component' | 'iteration' | 'image' | 'text';
    sourceFilename?: string;
    screenshotPath?: string;
    imagePath?: string;
    imageUrl?: string;
    textContent?: string;
    /** Pasted URL embed (reference metadata; componentName is also the URL) */
    embedUrl?: string;
  }[];
  /** When true, edit the target file in-place instead of creating iterations */
  editMode?: boolean;
  /** Cursor chat behavior mode */
  chatMode?: 'explore' | 'edit' | 'raw';
  /** Render mode of the target node */
  renderMode?: 'react' | 'html' | 'jsx' | 'embed';
  /** HTML page folder for the target (when renderMode is 'html') */
  htmlPageSlug?: string;
  /** HTML iteration folder (when targeting an HTML iteration) */
  htmlIterationFolder?: string;
  /** On-canvas JSX filename in canvas-components/ (when renderMode is 'jsx') */
  jsxFile?: string;
  /** Remote URL (when renderMode is 'embed') */
  embedUrl?: string;
  /**
   * Stable id assigned when this payload is queued behind an in-flight
   * generation, so "Remove from queue" can splice it out before it runs.
   * Set internally on enqueue; callers never provide it.
   */
  queueId?: string;
}
