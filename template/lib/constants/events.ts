// ============================================================================
// Playground Constants — Custom Events
// All `*_EVENT` window/custom event names plus their payload types.
// ============================================================================

// ---------------------------------------------------------------------------
// Custom Event Names
// ---------------------------------------------------------------------------

/** Fired when the iteration prompt is copied to clipboard */
export const ITERATION_PROMPT_COPIED_EVENT = 'iteration-prompt-copied';

/** Fired to request an immediate iteration fetch/scan */
export const ITERATION_FETCH_EVENT = 'iteration-fetch-requested';

/** Fired when a component enters/exits fullscreen */
export const FULLSCREEN_NODE_EVENT = 'playground:fullscreen-node';

/** Fired when a ComponentNode changes its viewport size */
export const COMPONENT_SIZE_CHANGE_EVENT = 'playground:component-size-change';

/** Fired when generation starts (skeleton nodes are created) */
export const GENERATION_START_EVENT = 'playground:generation-start';

/** Fired when generation completes successfully */
export const GENERATION_COMPLETE_EVENT = 'playground:generation-complete';

/** Fired when generation encounters an error */
export const GENERATION_ERROR_EVENT = 'playground:generation-error';

/** Fired when a generation request is queued behind an in-progress generation */
export const GENERATION_QUEUED_EVENT = 'playground:generation-queued';

/**
 * Live Claude Code assistant text accumulated from stream-json (forwarded from SSE).
 * Used for presence bubble tooltips during generation.
 */
export const GENERATION_AGENT_PREVIEW_EVENT = 'playground:generation-agent-preview';

/** Fired when an adoption completes successfully */
export const ADOPTION_COMPLETE_EVENT = 'playground:adoption-complete';

/** Fired when an adoption encounters an error */
export const ADOPTION_ERROR_EVENT = 'playground:adoption-error';

/** Fired to pan the canvas to a specific flow position */
export const PAN_TO_POSITION_EVENT = 'playground:pan-to-position';

/** Fired to fit the viewport around all nodes for a given component */
export const FIT_COMPONENT_NODES_EVENT = 'playground:fit-component-nodes';

/** Fired to dismiss a generation presence bubble across header + canvas layers */
export const PRESENCE_BUBBLE_DISMISS_EVENT = 'playground:presence-bubble-dismiss';

/** Fired to trigger auto-arrange of canvas nodes */
export const PLAYGROUND_AUTO_ARRANGE_EVENT = 'PLAYGROUND_AUTO_ARRANGE';

/** Fired to open the Skills catalog modal */
export const OPEN_SKILLS_CATALOG_EVENT = 'playground:open-skills-catalog';

/** Fired after a skill is added or removed so listeners can refresh */
export const SKILLS_CHANGED_EVENT = 'playground:skills-changed';

/** Fired when an iteration node's collapse/expand state is toggled */
export const ITERATION_COLLAPSE_TOGGLE_EVENT = 'playground:iteration-collapse-toggle';

/** Fired to open the clear-all confirmation dialog */
export const PLAYGROUND_CLEAR_EVENT = 'playground:clear-requested';

/** Fired when drag-to-iterate releases (triggers toast + generation) */
export const DRAG_ITERATE_EVENT = 'playground:drag-iterate';

/** Fired to programmatically open cursor chat on a target node */
export const CURSOR_CHAT_OPEN_EVENT = 'playground:cursor-chat-open';

/** Fired when the cursor chat activates/deactivates, so other surfaces (the
 *  bottom DockedChatBar) can defer while it's in use — they do the same thing. */
export const CURSOR_CHAT_ACTIVE_EVENT = 'playground:cursor-chat-active';

export interface CursorChatActivePayload {
  active: boolean;
}

/** Fired to decompose a component/iteration node into per-stage StageNodes */
export const FLOW_DECOMPOSE_EVENT = 'playground:flow-decompose';

export interface FlowDecomposePayload {
  /** Node id of the ComponentNode/IterationNode being decomposed */
  parentNodeId: string;
  /** Source component registry id (e.g. 'signup') */
  componentId: string;
  /** Anchor canvas position (parent node's position) used to place stages */
  anchor: { x: number; y: number };
}

/** Fired to open the flow simulator and play a flow's stages end-to-end */
export const FLOW_PLAY_EVENT = 'playground:flow-play';

export interface FlowPlayPayload {
  /** Flow instance id (matches StageNodeData.flowId) */
  flowId: string;
  /** When true, use the canonical iteration for each stage instead of base */
  useCanonical?: boolean;
}

/** Fired to open the Combine preview (plays canonical variants stitched together) */
export const FLOW_COMBINE_EVENT = 'playground:flow-combine';

/** Fired to open the Adopt diff modal for a flow */
export const FLOW_ADOPT_EVENT = 'playground:flow-adopt';

export interface FlowAdoptPayload {
  flowId: string;
}

export interface CursorChatOpenPayload {
  targetNode: import('../../hooks/useCursorChat').CursorChatTargetNode;
  screenX: number;
  screenY: number;
  editMode?: boolean;
}

/** Fires after a successful design-system showcase generation */
export const DESIGN_SYSTEM_GENERATED_EVENT = 'playground:design-system-generated';

/** Request to open the Design System modal (dispatched on window). */
export const OPEN_DESIGN_SYSTEM_EVENT = 'playground:open-design-system';

/** Fired when a new JSX component file is added to the canvas */
export const JSX_COMPONENT_ADDED_EVENT = 'playground:jsx-component-added';

// ---------------------------------------------------------------------------
// Canvas Events
// ---------------------------------------------------------------------------

/** Fired to focus/pan to a specific node on the canvas */
export const FOCUS_NODE_EVENT = 'playground:focus-node';

/** Fired to delete a frame and its canvas nodes */
export const DELETE_FRAME_EVENT = 'playground:delete-frame';

/** Fired to create a new untitled HTML design (same as canvas right-click → Create a new design) */
export const CREATE_DESIGN_EVENT = 'playground:create-design';

// ---------------------------------------------------------------------------
// Edit Mode Constants
// ---------------------------------------------------------------------------

/** Fired when an in-place edit completes (iframe refresh trigger) */
export const EDIT_COMPLETE_EVENT = 'playground:edit-complete';

// ---------------------------------------------------------------------------
// Generation Event Payload Types
// ---------------------------------------------------------------------------

/** Payload for GENERATION_START_EVENT */
export interface GenerationStartPayload {
  componentId: string;
  componentName: string;
  parentNodeId: string;
  iterationCount: number;
  /** First iteration number in this batch (e.g. 9 when iterations 1–8 already exist) */
  startNumber?: number;
  /** When set, skeleton nodes are placed in a grid matching drag-to-iterate ghost positions */
  gridLayout?: {
    rows: number;
    cols: number;
  };
  /** Model used for this generation (for presence bubbles) */
  model?: string;
  /** Provider used for this generation */
  provider?: import('../providers/types').ProviderId;
  /** Flow-space position where the generation was initiated */
  flowPosition?: { x: number; y: number };
  /** Node the presence bubble is anchored to, when dropped on a frame */
  targetNodeId?: string | null;
  /** Render mode for generated nodes */
  renderMode?: 'react' | 'html' | 'jsx';
  /** HTML page folder name (when renderMode is 'html') */
  htmlFolder?: string;
  /** Base or iteration filename in canvas-components/ (when renderMode is 'jsx') */
  jsxFile?: string;
  /** When true, this is an edit-in-place operation — no skeleton nodes should be created */
  editMode?: boolean;
  /** When true, this is an adoption operation — presence bubbles show green spinner */
  adoptionMode?: boolean;
  /** True for section-variant runs (async /api/variants queue). Consumers that
   * manage the MAIN pipeline (e.g. the canvas drain queue) must ignore these. */
  variantRun?: boolean;
}

/** Payload for GENERATION_COMPLETE_EVENT */
export interface GenerationCompletePayload {
  componentId: string;
  parentNodeId: string;
  output: string;
  /** True for section-variant runs — the canvas drain queue ignores these. */
  variantRun?: boolean;
}

/** Payload for GENERATION_ERROR_EVENT */
export interface GenerationErrorPayload {
  componentId: string;
  parentNodeId: string;
  error: string;
  /**
   * Skeleton node ids created by THIS (rejected) attempt. Set on the
   * concurrent-generation 409 path so the error handler removes exactly those
   * skeletons without tearing down the still-running first generation's state.
   */
  rejectedSkeletonNodeIds?: string[];
  /** When true, this is a benign user-initiated cancel — no red error toast. */
  cancelled?: boolean;
  /** True for section-variant runs — the canvas drain queue ignores these. */
  variantRun?: boolean;
}

/** Payload for GENERATION_QUEUED_EVENT */
export interface GenerationQueuedPayload {
  componentId: string;
  model: string;
  provider?: import('../providers/types').ProviderId;
  flowPosition: { x: number; y: number } | null;
  /** Node the queued presence bubble is anchored to, when dropped on a frame */
  targetNodeId?: string | null;
  /**
   * Stable id linking this queued bubble to its pending payload in
   * generationQueueRef, so "Remove from queue" can splice the real payload out
   * (not just hide the bubble).
   */
  queueId?: string;
}

/** Payload for GENERATION_AGENT_PREVIEW_EVENT (Claude Code stream-json assistant text) */
export interface GenerationAgentPreviewPayload {
  componentId: string;
  text: string;
}

/** Payload for PRESENCE_BUBBLE_DISMISS_EVENT */
export interface PresenceBubbleDismissPayload {
  componentId: string;
  flowPosition?: { x: number; y: number } | null;
  targetNodeId?: string | null;
  /**
   * When dismissing a still-queued bubble, the queue id of its pending payload
   * so the canvas can remove it from generationQueueRef before it runs.
   */
  queueId?: string;
}

/** Payload for DRAG_ITERATE_EVENT */
export interface DragIteratePayload {
  componentId: string;
  componentName: string;
  parentNodeId: string;
  iterationCount: number;
  rows: number;
  cols: number;
  model?: string;
  provider?: import('../providers/types').ProviderId;
  sourceFilename?: string;
  renderMode?: 'react' | 'html' | 'jsx';
  htmlFolder?: string;
  /** Base or iteration JSX filename (when renderMode is 'jsx') */
  jsxFile?: string;
}

// ---------------------------------------------------------------------------
// Adoption Event Payload Types
// ---------------------------------------------------------------------------

/** Payload for ADOPTION_COMPLETE_EVENT */
export interface AdoptionCompletePayload {
  iterationNodeId: string;
  componentId: string;
  parentNodeId: string;
}

/** Payload for ADOPTION_ERROR_EVENT */
export interface AdoptionErrorPayload {
  iterationNodeId: string;
  componentId: string;
  parentNodeId: string;
  error: string;
}
