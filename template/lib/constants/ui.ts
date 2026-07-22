// ============================================================================
// Playground Constants — UI / Layout / Timing / Colors
// Layout numbers, zoom limits, node dimensions, size presets, fitView configs,
// animation delays, edge/minimap/background colors, server-side filename
// constants, HTML/JSX constants, drag-to-iterate, tree layout, and DnD keys.
// ============================================================================

// ---------------------------------------------------------------------------
// Timing Constants
// ---------------------------------------------------------------------------

/** Interval between iteration polling scans (ms) */
export const POLL_INTERVAL = 10_000; // 10 seconds

/** Maximum duration to keep polling after a prompt copy (ms) */
export const POLL_DURATION = 120_000; // 120 seconds

/** TTL for the shared async-props cache (ms) */
export const PROPS_CACHE_TTL_MS = 60_000; // 60 seconds

/** TTL for the server-side AI models cache (ms) */
export const MODELS_CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes

// ---------------------------------------------------------------------------
// Canvas Zoom Limits
// ---------------------------------------------------------------------------

/** Maximum zoom level for the playground canvas */
export const CANVAS_MAX_ZOOM = 2;

/** Minimum zoom level for the playground canvas */
export const CANVAS_MIN_ZOOM = 0.1;

// ---------------------------------------------------------------------------
// Node Label Zoom Scaling
// ---------------------------------------------------------------------------

/** Threshold zoom at/above which labels stay at their natural size (no inverse scaling) */
export const NODE_LABEL_SCALE_THRESHOLD = 0.8;

/** Maximum inverse-scale factor applied to node labels when zoomed out */
export const NODE_LABEL_MAX_INV_SCALE = 7;

// ---------------------------------------------------------------------------
// Canvas Layout Constants
// ---------------------------------------------------------------------------

/** Starting X position for auto-arranged nodes */
export const ARRANGE_START_X = 50;

/** Starting Y position for auto-arranged nodes */
export const ARRANGE_START_Y = 50;

/** Vertical gap between nodes within a component group (px) */
export const ARRANGE_VERTICAL_GAP = 80;

/** Extra vertical gap between component groups (px) */
export const ARRANGE_GROUP_GAP = 100;

/** Horizontal gap between the component column and iteration column (px) */
export const ARRANGE_HORIZONTAL_GAP = 80;

/** Padding around the decomposed stage cluster's dotted backdrop (px) */
export const STAGE_GROUP_PADDING = 32;

/** Horizontal gap between tiles inside a bento cluster (px) */
export const ARRANGE_BENTO_TILE_GAP_X = 48;

/** Vertical gap between tiles inside a bento cluster (px) */
export const ARRANGE_BENTO_TILE_GAP_Y = 48;

/** Maximum width before wrapping tiles inside a bento cluster (px) */
export const ARRANGE_BENTO_CLUSTER_MAX_WIDTH = 2200;

/** Horizontal gap between component clusters in global bento layout (px) */
export const ARRANGE_BENTO_CLUSTER_GAP_X = 140;

/** Vertical gap between component clusters in global bento layout (px) */
export const ARRANGE_BENTO_CLUSTER_GAP_Y = 140;

/** Maximum width before wrapping to a new row of clusters (px) */
export const ARRANGE_BENTO_CLUSTER_ROW_MAX_WIDTH = 5200;

/** Base horizontal label padding used when zoom scaling enlarges node labels */
export const ARRANGE_LABEL_PADDING_X_BASE = 18;

/** Base vertical label padding used when zoom scaling enlarges node labels */
export const ARRANGE_LABEL_PADDING_Y_BASE = 14;

/** Minimum gap preserved between effective node footprints during collision pass (px) */
export const ARRANGE_COLLISION_MIN_SEPARATION = 16;

/** Maximum number of deterministic collision-resolution passes */
export const ARRANGE_COLLISION_MAX_PASSES = 12;

/** Horizontal spacing between iteration nodes when placed below parent */
export const ITERATION_HORIZONTAL_SPACING = 420;

/** Vertical offset below parent for iteration nodes */
export const ITERATION_VERTICAL_OFFSET = 350;

// ---------------------------------------------------------------------------
// Default Node Dimensions (estimated, used when measured size is unavailable)
// ---------------------------------------------------------------------------

/** Default estimated width for iteration / skeleton nodes (px) */
export const DEFAULT_ITERATION_NODE_WIDTH = 400;

/** Default estimated height for iteration / skeleton nodes (px) */
export const DEFAULT_ITERATION_NODE_HEIGHT = 300;

/** Default estimated width for component nodes (px) */
export const DEFAULT_COMPONENT_NODE_WIDTH = 650;

/** Default estimated height for component nodes (px) */
export const DEFAULT_COMPONENT_NODE_HEIGHT = 450;

/** Minimum width when freeform-resizing a node (px) */
export const RESIZE_MIN_WIDTH = 150;

/** Minimum height when freeform-resizing a node (px) */
export const RESIZE_MIN_HEIGHT = 100;

// ---------------------------------------------------------------------------
// Component Size Configurations
// ---------------------------------------------------------------------------

export type ComponentSize = 'default' | 'laptop' | 'tablet' | 'mobile';

export interface SizeConfigEntry {
  width: number;
  height: number;
  scale: number;
  label: string;
}

/** Viewport presets for previewing components at different device sizes */
export const SIZE_CONFIG: Record<ComponentSize, SizeConfigEntry> = {
  default: { width: 0, height: 0, scale: 1, label: 'Auto' },
  laptop:  { width: 1470, height: 832, scale: 0.6, label: 'Laptop' },
  tablet:  { width: 768, height: 1024, scale: 0.5, label: 'Tablet' },
  mobile:  { width: 393, height: 852, scale: 0.7, label: 'Mobile' },
};

/** Calculate display dimensions (scaled) for a given size preset */
export function getDisplayDimensions(size: ComponentSize) {
  const config = SIZE_CONFIG[size];
  if (size === 'default') return { width: 'auto' as const, height: 'auto' as const };
  return {
    width: Math.round(config.width * config.scale),
    height: Math.round(config.height * config.scale),
  };
}

// ---------------------------------------------------------------------------
// FitView Configurations
// ---------------------------------------------------------------------------

/** FitView config when entering fullscreen on a specific node */
export const FITVIEW_FULLSCREEN_ENTER = {
  padding: 0.02,
  duration: 400,
  maxZoom: 2,
  minZoom: 0.1,
} as const;

/** FitView config when exiting fullscreen (show all nodes) */
export const FITVIEW_FULLSCREEN_EXIT = {
  padding: 0.2,
  duration: 300,
} as const;

/** FitView config after auto-arrange */
export const FITVIEW_AFTER_ARRANGE = {
  padding: 0.15,
  duration: 400,
  maxZoom: 1,
} as const;

// ---------------------------------------------------------------------------
// Animation / Transition Delays (ms)
// ---------------------------------------------------------------------------

/** Delay before fitting view after entering fullscreen (waits for sidebar animation) */
export const FULLSCREEN_ENTER_DELAY = 350;

/** Delay before fitting view after exiting fullscreen */
export const FULLSCREEN_EXIT_DELAY = 100;

/** Delay before fitting view after auto-arrange */
export const ARRANGE_FITVIEW_DELAY = 50;

/** Delay after generation completes before scanning for iterations */
export const POST_GENERATION_SCAN_DELAY = 1000;

/** Delay after scan before auto-arrange */
export const POST_GENERATION_ARRANGE_DELAY = 200;

/** Delay before dispatching auto-arrange after skeleton nodes are added */
export const SKELETON_ARRANGE_DELAY = 100;

/** Duration to show "Copied!" feedback (ms) */
export const COPIED_FEEDBACK_DURATION = 2000;

// ---------------------------------------------------------------------------
// Edge Styles
// ---------------------------------------------------------------------------

/** Edge style for normal iteration connections */
export const ITERATION_EDGE_STYLE = {
  stroke: '#9ca3af',
  strokeWidth: 1.5,
} as const;

/** Edge style for skeleton (generating) connections */
export const SKELETON_EDGE_STYLE = {
  stroke: '#f59e0b',
  strokeWidth: 1.5,
  strokeDasharray: '5,5',
} as const;

// ---------------------------------------------------------------------------
// MiniMap Colors
// ---------------------------------------------------------------------------

/** MiniMap node color for skeleton nodes */
export const MINIMAP_SKELETON_COLOR = '#f59e0b';

/** MiniMap node color for iteration nodes */
export const MINIMAP_ITERATION_COLOR = '#6b7280';

/** MiniMap node color for component nodes */
export const MINIMAP_COMPONENT_COLOR = '#3b82f6';

/** MiniMap node color for image nodes */
export const MINIMAP_IMAGE_COLOR = '#a78bfa';

/** MiniMap node color for text nodes */
export const MINIMAP_TEXT_COLOR = '#f472b6';

/** MiniMap mask color */
export const MINIMAP_MASK_COLOR = 'rgba(0, 0, 0, 0.08)';

// ---------------------------------------------------------------------------
// ReactFlow Background
// ---------------------------------------------------------------------------

/** Solid pane fill behind nodes/dots (see `--xy-background-color` + Background `bgColor`) */
export const CANVAS_BACKGROUND_COLOR = '#ebebeb';

/** Gap between background dots (px) */
export const BACKGROUND_GAP = 10;

/** Size of each background dot (px) */
export const BACKGROUND_DOT_SIZE = 1;

/** Color of background dots */
export const BACKGROUND_COLOR = '#efefef';

/** Minimum computed gap in flow coordinates (at max zoom-in) */
export const BACKGROUND_MIN_GAP = 10;

/** Maximum computed gap in flow coordinates (at max zoom-out) */
export const BACKGROUND_MAX_GAP = 300;

/** Minimum computed dot size in flow coordinates */
export const BACKGROUND_MIN_DOT_SIZE = 1;

/** Maximum computed dot size in flow coordinates */
export const BACKGROUND_MAX_DOT_SIZE = 30;

/** Number of discrete zoom steps for background dot scaling */
export const BACKGROUND_ZOOM_STEPS = 6;

// ---------------------------------------------------------------------------
// Server-Side API Constants (used in route handlers)
// ---------------------------------------------------------------------------

/** Name of the iterations index file */
export const ITERATIONS_INDEX_FILENAME = 'index.ts';

/** Relative path to the temporary directory for generation artifacts */
export const TEMP_DIR_RELATIVE = '.playground-temp';

/** Filename for the generation lockfile */
export const GENERATION_LOCKFILE_FILENAME = 'generation.lock';

/** Filename for the discovery scan lockfile */
export const DISCOVERY_LOCKFILE_FILENAME = 'discovery.lock';

/** Filename for the discovery manifest */
export const DISCOVERY_MANIFEST_FILENAME = 'discovery.json';

/** Regex pattern to validate iteration filenames (prevents directory traversal) */
export const ITERATION_FILENAME_PATTERN = /^[A-Za-z0-9]+\.iteration-\d+\.tsx$/;

/** Regex pattern to parse iteration filenames into componentName + number */
export const ITERATION_FILENAME_PARSE_PATTERN = /^(.+)\.iteration-(\d+)\.tsx$/;

// ---------------------------------------------------------------------------
// HTML Pages Constants
// ---------------------------------------------------------------------------

/** Prefix for HTML page IDs in drag-and-drop and canvas state */
export const HTML_ID_PREFIX = 'html:';

/** Prefix for app-route page IDs (Vite: pages render as iframes at their real
 * URL on the same dev server). The suffix is the route path, e.g.
 * `page:/app/insights`. */
export const PAGE_ID_PREFIX = 'page:';

/** Directory name inside /public for the HTML tree manifest */
export const HTML_TREE_DIR = '.playground';

/** Filename for the HTML iteration tree manifest */
export const HTML_TREE_FILENAME = 'html-tree.json';

// ---------------------------------------------------------------------------
// Host .gitignore markers (managed by lib/host-gitignore.mjs + setup.mjs)
// ---------------------------------------------------------------------------

/** Start marker for the static playground block in the host .gitignore */
export const GITIGNORE_STATIC_START = '# BEGIN design-playground';

/** End marker for the static playground block in the host .gitignore */
export const GITIGNORE_STATIC_END = '# END design-playground';

/** Start marker for the dynamic public HTML frames block in the host .gitignore */
export const GITIGNORE_FRAMES_START = '# BEGIN design-playground-public-frames';

/** End marker for the dynamic public HTML frames block in the host .gitignore */
export const GITIGNORE_FRAMES_END = '# END design-playground-public-frames';

/** Info about a static HTML page discovered in /public */
export interface HtmlPageInfo {
  id: string;           // "html:landing"
  label: string;        // "landing"
  folder: string;       // "landing"
  iterations: { folder: string; number: number }[];
}

/** An iteration file within an HTML page directory */
export interface HtmlIterationFile {
  folder: string;       // "iteration-1"
  number: number;
  pageFolder: string;   // "landing"
  parentId: string;     // "html:landing" or "iteration-1" (for sub-iterations)
}

// ---------------------------------------------------------------------------
// JSX On-Canvas Components
// ---------------------------------------------------------------------------

/** Prefix for on-canvas JSX component IDs in drag-and-drop and canvas state */
export const JSX_ID_PREFIX = 'jsx:';

/** Regex to match on-canvas JSX base component filenames (e.g. frame-1.tsx, but not iterations) */
export const CANVAS_COMPONENT_FILENAME_PATTERN = /^frame-\d+\.tsx$/;

/** Regex to match on-canvas JSX iteration filenames (e.g. frame-1.iteration-2.tsx) */
export const CANVAS_ITERATION_FILENAME_PATTERN = /^(.+)\.iteration-(\d+)\.tsx$/;

/** Regex to parse on-canvas JSX iteration filenames into [name, number] */
export const CANVAS_ITERATION_PARSE_PATTERN = /^(.+)\.iteration-(\d+)\.tsx$/;

/** Info about an on-canvas JSX component */
export interface JsxComponentInfo {
  id: string;             // "jsx:frame-1"
  label: string;          // "frame-1"
  filename: string;       // "frame-1.tsx"
  iterations: JsxIterationInfo[];
}

/** Info about a JSX iteration file */
export interface JsxIterationInfo {
  id: string;
  label: string;
  filename: string;
  baseFilename: string;
  iterationNumber: number;
}

// ---------------------------------------------------------------------------
// Drag & Drop
// ---------------------------------------------------------------------------

/** MIME-like key used for drag-and-drop data transfer of playground components */
export const DND_DATA_KEY = 'application/x-playground-component';


// ---------------------------------------------------------------------------
// Drag-to-Iterate Constants
// ---------------------------------------------------------------------------

/** Pixels of drag distance per grid step (row or column) */
export const DRAG_ITERATE_PX_PER_STEP = 200;

/** Minimum pointer distance (px) to enter drag state (prevents accidental drags) */
export const DRAG_ITERATE_THRESHOLD_PX = 5;

/** Maximum time (ms) for a pointerdown→pointerup to count as a click */
export const DRAG_ITERATE_CLICK_TIMEOUT_MS = 150;

/** Duration (ms) of the undo window before generation starts */
export const DRAG_ITERATE_UNDO_DURATION_MS = 3000;

/** Duration (ms) for the Sonner toast auto-dismiss */
export const DRAG_ITERATE_TOAST_DURATION_MS = 4000;

/** Maximum total new iterations from a single drag */
export const DRAG_ITERATE_MAX_TOTAL = 8;

/** Maximum grid columns for drag-to-iterate */
export const DRAG_ITERATE_MAX_COLS = 4;

/** Maximum grid rows for drag-to-iterate */
export const DRAG_ITERATE_MAX_ROWS = 4;

/** Gap between ghost boxes in flow coordinates (px) */
export const DRAG_GHOST_GAP = 20;

/** Screen-pixel padding around the selection overlay so it visually encompasses the original node */
export const DRAG_OVERLAY_PADDING_X = 0;
export const DRAG_OVERLAY_PADDING_Y = 0;

// ---------------------------------------------------------------------------
// Tree Layout Constants
// ---------------------------------------------------------------------------

/** Filename for the iteration tree manifest */
export const TREE_MANIFEST_FILENAME = 'tree.json';

/** Horizontal spacing between depth columns in tree layout (px) */
export const TREE_COLUMN_WIDTH = 500;
