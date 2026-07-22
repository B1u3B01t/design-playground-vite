'use client';

import { useCallback, useMemo, useRef, useEffect, useState, type CSSProperties, type MouseEvent as ReactMouseEvent } from 'react';
import { playgroundFetch } from './lib/playground-fetch';
import {
  SPAWN_VARIANT_NODES_EVENT,
  VARIANTS_CHANGED_EVENT,
  buildVariantNodes,
  buildVariantPlaceholderNodes,
  isVariantPlaceholderNode,
  planVariantNodePositions,
  variantPlaceholderKey,
  type SpawnVariantNodesPayload,
} from './lib/spawn-variant-nodes';
import {
  ReactFlow,
  Controls,
  Background,
  BackgroundVariant,
  addEdge,
  Connection,
  useReactFlow,
  Node,
  Edge,
  SelectionMode,
  type NodeChange,
  useViewport,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { TooltipProvider } from './ui/tooltip';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from './ui/alert-dialog';
import { getProviderFields } from './lib/generation-body';
import { requireCursorAuthIfNeeded } from './lib/require-cursor-auth';
import { getProvider } from './lib/providers/registry';
import { loadCanvasState, getIterationKeyFromNode, pruneKnownIterations, type GenerationInfo } from './lib/canvas-persistence';
import { useCanvasFlow } from './lib/canvas-flow';
import type { ProviderId } from './lib/providers/types';
import { captureClient } from './lib/telemetry/client';
import PlaygroundCanvasDrawLayer from './PlaygroundCanvasDrawLayer';
import { usePlaygroundDrawStore } from './lib/playground-draw-store';
import { createNewStroke, type DrawPenKind, type DrawStroke } from './lib/draw-types';

import ComponentNode from './nodes/ComponentNode';
import IterationNode from './nodes/IterationNode';
import SkeletonIterationNode from './nodes/SkeletonIterationNode';
import DragGhostNode from './nodes/DragGhostNode';
import ImageNode from './nodes/ImageNode';
import PdfNode, { type PdfNodeData } from './nodes/PdfNode';
import StageNode, {
  STAGE_NODE_DEFAULT_HEIGHT,
  STAGE_NODE_FRAME_WIDTH,
  STAGE_NODE_HEADER_HEIGHT,
} from './nodes/StageNode';
import StageGroupNode from './nodes/StageGroupNode';
import { findFlowDescriptorForComponent } from './lib/flows/registry';
import { useFlowMocksStore } from './lib/flow-mocks-store';
import { MockDataPanel } from './components/MockDataPanel';
import { FlowSimulator } from './components/FlowSimulator';
import { FlowAdoptModal } from './components/FlowAdoptModal';
import type { StageNodeData } from './lib/flows/types';
import { hitTestStrokes } from './lib/draw-hit-test';
import { computePageInsertIndex } from './lib/pdf-page-order';
import {
  applyMergePdfNodes,
  applyMovePdfPage,
  applyReorderPdfPage,
} from './lib/pdf-page-move';
import { usePdfPageGlobalDrag } from './hooks/usePdfPageGlobalDrag';
import { useGenerationLifecycle } from './hooks/useGenerationLifecycle';
import { useCanvasShortcuts } from './hooks/useCanvasShortcuts';
import { useCanvasClipboard } from './hooks/useCanvasClipboard';
import { useCanvasPersistence } from './hooks/useCanvasPersistence';
import { usePlaygroundPdfDragStore } from './lib/playground-pdf-drag-store';
import TextNode from './nodes/TextNode';
import { loadDefaultSkillPrompt } from './lib/chat-submit-helpers';
import { useChatSubmit } from './hooks/useChatSubmit';
import {
  generateIterationPrompt,
  generateIterationFromIterationPrompt,
} from './registry';
import {
  formatSkillSection,
  getStylingConstraint,
} from './prompts/shared-sections';
import { createPagePrompt, RESERVED_TOP_LEVEL_SLUGS } from './prompts/create-page.prompt';
import { generateHtmlIterationPrompt, generateHtmlIterationFromIterationPrompt } from './lib/html-prompts';
import { generateJsxIterationPrompt, generateJsxIterationFromIterationPrompt } from './lib/jsx-prompts';
import { captureAndSaveScreenshot, getScreenshotFilename } from './lib/captureAndSaveScreenshot';
import { loadSelectedModel } from './nodes/shared/IterateDialogParts';
import {
  GENERATION_START_EVENT,
  GENERATION_COMPLETE_EVENT,
  GENERATION_ERROR_EVENT,
  GENERATION_QUEUED_EVENT,
  GENERATION_AGENT_PREVIEW_EVENT,
  PLAYGROUND_AUTO_ARRANGE_EVENT,
  CREATE_DESIGN_EVENT,
  DRAG_ITERATE_EVENT,
  DRAG_ITERATE_UNDO_DURATION_MS,
  DRAG_ITERATE_TOAST_DURATION_MS,
  STORAGE_KEY,

  ARRANGE_HORIZONTAL_GAP,
  STAGE_GROUP_PADDING,
  DEFAULT_ITERATION_NODE_WIDTH,
  DEFAULT_ITERATION_NODE_HEIGHT,
  DEFAULT_COMPONENT_NODE_WIDTH,
  DEFAULT_COMPONENT_NODE_HEIGHT,
  ITERATION_EDGE_STYLE,
  FITVIEW_AFTER_ARRANGE,
  ARRANGE_FITVIEW_DELAY,
  POST_GENERATION_SCAN_DELAY,
  POST_GENERATION_ARRANGE_DELAY,
  SKELETON_ARRANGE_DELAY,
  CANVAS_BACKGROUND_COLOR,
  BACKGROUND_COLOR,
  CANVAS_MAX_ZOOM,
  CANVAS_MIN_ZOOM,
  ITERATION_COLLAPSE_TOGGLE_EVENT,
  PLAYGROUND_CLEAR_EVENT,
  PAN_TO_POSITION_EVENT,
  FIT_COMPONENT_NODES_EVENT,
  PRESENCE_BUBBLE_DISMISS_EVENT,
  DEFAULT_EMPTY_ITERATION_INSTRUCTIONS,
  DEFAULT_DEPTH,
  DEFAULT_STYLING_MODE,
  CURSOR_CHAT_OPEN_EVENT,
  FLOW_DECOMPOSE_EVENT,
  type FlowDecomposePayload,
  type GenerationStartPayload,
  type GenerationCompletePayload,
  type GenerationErrorPayload,
  type GenerationQueuedPayload,
  type GenerationAgentPreviewPayload,
  type PresenceBubbleDismissPayload,
  type DragIteratePayload,
  type CursorChatSubmitPayload,
  type JsxComponentInfo,
} from './lib/constants';
import CursorChat from './CursorChat';
import DockedChatBar from './DockedChatBar';
import ElementHighlight from './ElementHighlight';
import { useElementSelection } from './hooks/useElementSelection';
import { useNodeSelection } from './hooks/useNodeSelection';
import { useCanvasDrop } from './hooks/useCanvasDrop';
import { CreatePageDialog } from './components/canvas/CreatePageDialog';
import {
  CanvasPresenceBubbles,
  type CanvasPresenceBubble,
} from './components/canvas/CanvasPresenceBubbles';
import { CanvasContextMenu } from './components/canvas/CanvasContextMenu';
import { CanvasToolbar } from './components/canvas/CanvasToolbar';
import { computeAutoArrangePositions } from './lib/auto-arrange';
import { useInteractiveNodeStore } from './lib/interactive-node-store';
import { useDynamicBackground } from './hooks/useDynamicBackground';
import { toast } from 'sonner';

const nodeTypes = {
  component: ComponentNode,
  iteration: IterationNode,
  skeleton: SkeletonIterationNode,
  'drag-ghost': DragGhostNode,
  image: ImageNode,
  pdf: PdfNode,
  text: TextNode,
  stage: StageNode,
  stageGroup: StageGroupNode,
};

// Telemetry: report the draw feature at most once per page load.
let drawFeatureReported = false;

/** localStorage key: user opted to skip the source-edit confirm dialog. */
const ALLOW_SOURCE_EDITS_KEY = 'pg-allow-source-edits';

// CanvasPresenceBubble type + resolveCanvasBubbleDisplayName helper moved to
// ./components/canvas/CanvasPresenceBubbles (imported above).

// CanvasState, loadCanvasState, saveCanvasState moved to ./lib/canvas-persistence

// Re-export event names so existing imports keep working
export { ITERATION_PROMPT_COPIED_EVENT, ITERATION_FETCH_EVENT } from './lib/constants';
import { ITERATION_PROMPT_COPIED_EVENT, ITERATION_FETCH_EVENT } from './lib/constants';

// GenerationInfo moved to ./lib/canvas-persistence

interface PlaygroundCanvasProps {
  sidebarVisible: boolean;
  onToggleSidebar: () => void;
  /** Stable per-project id used to scope persisted canvas state to this project. */
  projectId?: string;
  /** PostHog-gated: mount CursorChat + its 'c' keybinding and toolbar button. */
  cursorChatEnabled?: boolean;
}

export default function PlaygroundCanvas({
  sidebarVisible,
  onToggleSidebar,
  projectId,
  cursorChatEnabled = false,
}: PlaygroundCanvasProps) {
  const dynamicBg = useDynamicBackground();
  const reactFlowWrapper = useRef<HTMLDivElement>(null);
  const initialized = useRef(false);
  // Scope canvas persistence to this project. localStorage is keyed by origin
  // (http://localhost:<port>), so without this two projects that reuse a port would
  // read back each other's frames. Falls back to the unscoped key when no id is given.
  const storageKey = projectId ? `${STORAGE_KEY}:${projectId}` : STORAGE_KEY;
  // Lazy initializer so the (potentially large) localStorage read + JSON.parse
  // runs ONCE at mount, not on every render (this component re-renders on every
  // viewport pan/zoom). storageKey is stable for a session. (audit F5)
  const [initialState] = useState(() => loadCanvasState(storageKey));
  const initialKnownIterations = initialState?.knownIterations
    ? pruneKnownIterations(initialState.knownIterations, initialState.nodes || [])
    : [];
  const [knownIterations, setKnownIterations] = useState<string[]>(initialKnownIterations);
  const [collapsedNodeIds, setCollapsedNodeIds] = useState<Set<string>>(
    new Set(initialState?.collapsedNodeIds || []),
  );
  const collapsedNodeIdsRef = useRef<Set<string>>(new Set(initialState?.collapsedNodeIds || []));
  const scanLockRef = useRef(false);
  const scanQueuedRef = useRef(false);
  const pollTimeoutRef = useRef<NodeJS.Timeout | null>(null);
  const pollIntervalRef = useRef<NodeJS.Timeout | null>(null);
  const generationEventSourceRef = useRef<EventSource | null>(null);
  
  // Node ID counter as a ref (survives re-renders, initialized from localStorage)
  const nodeIdCounterRef = useRef<number>(initialState?.nodeIdCounter || 0);
  const getNodeId = useCallback(() => `node_${++nodeIdCounterRef.current}`, []);
  
  // Refs to always have current values inside polling callbacks (avoids stale closures)
  const nodesRef = useRef<Node[]>(initialState?.nodes || []);
  const knownIterationsRef = useRef<string[]>(initialKnownIterations);
  const scanContextOverrideRef = useRef<GenerationInfo | null | undefined>(undefined);
  const generationPollIntervalRef = useRef<NodeJS.Timeout | null>(null);
  
  // Keep collapsed ref in sync
  useEffect(() => {
    collapsedNodeIdsRef.current = collapsedNodeIds;
  }, [collapsedNodeIds]);
  
  // Right-click context menu
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number; nodeId?: string } | null>(null);

  const [createPageDialog, setCreatePageDialog] = useState<{ screenX: number; screenY: number } | null>(null);
  const [newPageDescription, setNewPageDescription] = useState('');
  const [createPageError, setCreatePageError] = useState('');
  const [creatingPage, setCreatingPage] = useState(false);
  const newPageInputRef = useRef<HTMLTextAreaElement>(null);

  // Canvas tool mode: 'select' is default pointer, 'text' is click-to-place text, 'draw' is freehand ink
  const [activeTool, setActiveTool] = useState<'select' | 'text' | 'draw'>('select');
  const [canvasDrawings, setCanvasDrawings] = useState<DrawStroke[]>(
    initialState?.canvasDrawings ?? [],
  );
  const canvasDrawingsRef = useRef<DrawStroke[]>(initialState?.canvasDrawings ?? []);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const setDrawToolActive = usePlaygroundDrawStore((s) => s.setDrawToolActive);
  const setStrokeSelectEnabled = usePlaygroundDrawStore((s) => s.setStrokeSelectEnabled);
  const setStrokeSelection = usePlaygroundDrawStore((s) => s.setStrokeSelection);
  const drawPenKind = usePlaygroundDrawStore((s) => s.drawPenKind);
  const setDrawPenKind = usePlaygroundDrawStore((s) => s.setDrawPenKind);
  const strokeSelection = usePlaygroundDrawStore((s) => s.strokeSelection);

  // Delete cascade/reparent dialog
  const [deleteDialogNode, setDeleteDialogNode] = useState<Node | null>(null);
  // Promise-based confirm before Edit mode mutates a real project source file.
  const [sourceEditPrompt, setSourceEditPrompt] = useState<{
    filePath: string;
    resolve: (allowed: boolean) => void;
  } | null>(null);
  const [alwaysAllowSourceEdits, setAlwaysAllowSourceEdits] = useState(false);

  // Resolves true when the user allows the edit (or has opted to always allow),
  // false when they cancel. Shows a styled dialog instead of window.confirm.
  const confirmSourceEdit = useCallback((filePath: string): Promise<boolean> => {
    try {
      if (localStorage.getItem(ALLOW_SOURCE_EDITS_KEY) === '1') return Promise.resolve(true);
    } catch {
      /* localStorage unavailable — fall through to the dialog */
    }
    return new Promise<boolean>((resolve) => {
      setAlwaysAllowSourceEdits(false);
      setSourceEditPrompt({ filePath, resolve });
    });
  }, []);

  const resolveSourceEdit = useCallback(
    (allowed: boolean) => {
      setSourceEditPrompt((prev) => {
        if (prev) {
          if (allowed && alwaysAllowSourceEdits) {
            try {
              localStorage.setItem(ALLOW_SOURCE_EDITS_KEY, '1');
            } catch {
              /* ignore */
            }
          }
          prev.resolve(allowed);
        }
        return null;
      });
    },
    [alwaysAllowSourceEdits],
  );


  // Clear canvas confirmation dialog
  const [showClearDialog, setShowClearDialog] = useState(false);
  
  // Generation state
  const [isGenerating, setIsGenerating] = useState(false);
  const isGeneratingRef = useRef(false);
  const [generationInfo, setGenerationInfo] = useState<GenerationInfo | null>(null);
  const generationInfoRef = useRef<GenerationInfo | null>(null);
  const generationStartedAtMsRef = useRef(0);
  const inactiveStatusStreakRef = useRef(0);

  // Keep refs in sync with state
  useEffect(() => {
    isGeneratingRef.current = isGenerating;
  }, [isGenerating]);
  useEffect(() => {
    generationInfoRef.current = generationInfo;
  }, [generationInfo]);
  
  if (initialState && !initialized.current) {
    nodeIdCounterRef.current = initialState.nodeIdCounter;
    initialized.current = true;
  }

  const {
    nodes,
    setNodes,
    onNodesChange,
    edges,
    setEdges,
    onEdgesChange,
  } = useCanvasFlow();
  const { screenToFlowPosition, fitView, setCenter, getViewport, getNode, getNodes } =
    useReactFlow();
  const viewport = useViewport();
  const [canvasPresenceBubbles, setCanvasPresenceBubbles] = useState<CanvasPresenceBubble[]>([]);
  const canvasPresenceBubblesRef = useRef<CanvasPresenceBubble[]>([]);

  useEffect(() => {
    canvasPresenceBubblesRef.current = canvasPresenceBubbles;
  }, [canvasPresenceBubbles]);

  const getPdfTotalPages = useCallback((pdfData: PdfNodeData): number => {
    if (pdfData.totalPages) return pdfData.totalPages;
    const nums = [
      ...(pdfData.pageOrder ?? []),
      ...(pdfData.hiddenPages ?? []),
      ...(typeof pdfData.extractedPage === 'number' ? [pdfData.extractedPage] : []),
    ];
    return Math.max(1, ...nums, 1);
  }, []);

  const onNodeDragStop = useCallback(
    (event: MouseEvent | TouchEvent, node: Node, _nodes: Node[]) => {
      if (node.type !== 'pdf') return;

      const point =
        'clientX' in event
          ? { clientX: event.clientX, clientY: event.clientY }
          : (() => {
              const touch = event.changedTouches[0] ?? event.touches[0];
              return touch ? { clientX: touch.clientX, clientY: touch.clientY } : null;
            })();
      if (!point) return;
      const { clientX, clientY } = point;
      const el = document.elementFromPoint(clientX, clientY);
      const dropTarget = el?.closest('[data-pdf-drop-target]') as HTMLElement | null;
      if (!dropTarget) return;

      const targetId = dropTarget.getAttribute('data-pdf-node-id');
      if (!targetId) return;

      const targetNode = getNode(targetId);
      if (!targetNode || targetNode.type !== 'pdf') return;

      const targetData = targetNode.data as unknown as PdfNodeData;
      if (typeof targetData.extractedPage === 'number') return;

      const insertIndex = computePageInsertIndex(dropTarget, clientY);
      const sourceData = node.data as unknown as PdfNodeData;
      const targetTotal = getPdfTotalPages(targetData);
      const sourceTotal = getPdfTotalPages(sourceData);

      if (typeof sourceData.extractedPage === 'number') {
        const storePayload = usePlaygroundPdfDragStore.getState().payload;
        if (!storePayload) return;
      }

      setNodes((nds) => {
        if (typeof sourceData.extractedPage === 'number') {
          if (node.id === targetId) {
            return applyReorderPdfPage(
              nds,
              targetId,
              sourceData.extractedPage,
              insertIndex,
              targetTotal,
            );
          }
          return applyMovePdfPage(
            nds,
            node.id,
            targetId,
            sourceData.extractedPage,
            insertIndex,
            targetTotal,
          ).nodes;
        }
        if (node.id === targetId) return nds;
        return applyMergePdfNodes(
          nds,
          node.id,
          targetId,
          insertIndex,
          sourceTotal,
          targetTotal,
        ).nodes;
      });
      usePlaygroundPdfDragStore.getState().clear();
    },
    [getNode, getPdfTotalPages, setNodes],
  );

  usePdfPageGlobalDrag(setNodes, getNode);

  const onNodeDragStart = useCallback(
    (_event: MouseEvent | TouchEvent, node: Node, _nodes: Node[]) => {
      if (node.type !== 'pdf') return;
      const sourceData = node.data as unknown as PdfNodeData;
      if (typeof sourceData.extractedPage !== 'number') return;
      const payload = {
        sourceNodeId: node.id,
        pageNum: sourceData.extractedPage,
        pdfPath: sourceData.pdfPath,
        pdfUrl: sourceData.pdfUrl,
        filename: sourceData.filename,
        originalName: sourceData.originalName,
      };
      usePlaygroundPdfDragStore.getState().setPayload(payload);
    },
    [],
  );

  const handleNodesChange = useCallback(
    (changes: NodeChange[]) => {
      const removedIterationKeys: string[] = [];
      for (const change of changes) {
        if (change.type === 'remove') {
          const node = nodesRef.current.find((n) => n.id === change.id);
          if (node?.type === 'iteration') {
            const key = getIterationKeyFromNode(node);
            if (key) removedIterationKeys.push(key);
          }
        }
      }
      if (removedIterationKeys.length > 0) {
        knownIterationsRef.current = knownIterationsRef.current.filter(
          (k) => !removedIterationKeys.includes(k),
        );
        setKnownIterations((prev) => prev.filter((k) => !removedIterationKeys.includes(k)));
      }

      if (usePlaygroundDrawStore.getState().strokeSelection) {
        const withoutRemove = changes.filter((c) => c.type !== 'remove');
        if (withoutRemove.length === 0) return;
        onNodesChange(withoutRemove);
        return;
      }
      onNodesChange(changes);
    },
    [onNodesChange],
  );

  // Keep refs in sync with state (for use inside polling/interval callbacks)
  useEffect(() => {
    nodesRef.current = nodes;
  }, [nodes]);
  
  useEffect(() => {
    knownIterationsRef.current = knownIterations;
  }, [knownIterations]);

  useEffect(() => {
    canvasDrawingsRef.current = canvasDrawings;
  }, [canvasDrawings]);

  useEffect(() => {
    setDrawToolActive(activeTool === 'draw');
    setStrokeSelectEnabled(activeTool === 'select');
    if (activeTool === 'draw') setStrokeSelection(null);
  }, [activeTool, setDrawToolActive, setStrokeSelectEnabled, setStrokeSelection]);

  const CANVAS_DRAW_EXTENT = 8000;
  const clearAllStrokeSelection = usePlaygroundDrawStore((s) => s.clearAllStrokeSelection);

  // Delete selected pen stroke(s) with Backspace / Delete
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key !== 'Delete' && e.key !== 'Backspace') return;
      const active = document.activeElement;
      if (active) {
        const tag = active.tagName.toLowerCase();
        if (tag === 'input' || tag === 'textarea') return;
        if ((active as HTMLElement).isContentEditable) return;
        if (active.closest('[role="dialog"]') || active.closest('[data-radix-popper-content-wrapper]')) return;
      }
      const store = usePlaygroundDrawStore.getState();
      const sel = store.strokeSelection;
      const multi = store.multiStrokeSelection;

      if (multi.size > 0) {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        setCanvasDrawings((prev) => prev.filter((s) => !multi.has(s.id)));
        clearAllStrokeSelection();
        return;
      }

      if (!sel) return;
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      if (sel.scope === 'canvas') {
        setCanvasDrawings((prev) => prev.filter((s) => s.id !== sel.strokeId));
      } else {
        setNodes((nds) =>
          nds.map((n) => {
            if (n.id !== sel.nodeId || n.type !== 'pdf') return n;
            const pdfData = n.data as unknown as PdfNodeData;
            const drawings = { ...(pdfData.drawings ?? {}) };
            const pageStrokes = drawings[sel.pageKey] ?? [];
            drawings[sel.pageKey] = pageStrokes.filter((s) => s.id !== sel.strokeId);
            return { ...n, data: { ...pdfData, drawings } };
          }),
        );
      }
      clearAllStrokeSelection();
    };
    window.addEventListener('keydown', handler, true);
    return () => window.removeEventListener('keydown', handler, true);
  }, [setNodes, clearAllStrokeSelection]);

  // Select canvas ink strokes in select mode (complements path hit targets)
  useEffect(() => {
    if (activeTool !== 'select') return;
    const wrapper = reactFlowWrapper.current;
    if (!wrapper) return;

    const onPointerDown = (e: PointerEvent) => {
      if (e.button !== 0 || canvasDrawingsRef.current.length === 0) return;
      if (e.target instanceof Element && e.target.closest('[data-canvas-draw-stroke]')) return;
      if (e.target instanceof Element && e.target.closest('[data-pdf-draw-layer]')) return;
      if (e.target instanceof Element && e.target.closest('.react-flow__node')) return;
      const pane = wrapper.querySelector('.react-flow__pane');
      if (!pane?.contains(e.target as globalThis.Node)) return;

      const pt = screenToFlowPosition({ x: e.clientX, y: e.clientY });
      const { zoom } = getViewport();
      const hit = hitTestStrokes(
        canvasDrawingsRef.current,
        pt.x,
        pt.y,
        CANVAS_DRAW_EXTENT,
        CANVAS_DRAW_EXTENT,
        false,
        12 / zoom,
      );
      if (hit) {
        e.stopPropagation();
        setStrokeSelection({ scope: 'canvas', strokeId: hit });
      }
    };

    wrapper.addEventListener('pointerdown', onPointerDown, true);
    return () => wrapper.removeEventListener('pointerdown', onPointerDown, true);
  }, [activeTool, screenToFlowPosition, getViewport, setStrokeSelection]);

  // Canvas save effects (on-change + beforeunload viewport save) extracted to hook.
  useCanvasPersistence({
    storageKey,
    nodes,
    edges,
    knownIterations,
    collapsedNodeIds,
    canvasDrawings,
    getViewport,
    nodeIdCounterRef,
    nodesRef,
    knownIterationsRef,
    collapsedNodeIdsRef,
    generationInfoRef,
    canvasDrawingsRef,
  });

  // Freehand drawing on empty canvas (PDF pages use DrawSurface inside the node)
  useEffect(() => {
    if (activeTool !== 'draw') return;

    const wrapper = reactFlowWrapper.current;
    if (!wrapper) return;

    let currentStrokeId: string | null = null;
    let drawing = false;
    let points: DrawStroke['points'] = [];

    const isPdfDrawTarget = (target: EventTarget | null) =>
      target instanceof Element && !!target.closest('[data-pdf-draw-layer]');

    const onPointerDown = (e: PointerEvent) => {
      if (e.button !== 0 || isPdfDrawTarget(e.target)) return;
      const pane = wrapper.querySelector('.react-flow__pane');
      if (!pane?.contains(e.target as globalThis.Node)) return;
      if ((e.target as Element).closest('.react-flow__node')) return;

      drawing = true;
      const pt = screenToFlowPosition({ x: e.clientX, y: e.clientY });
      const kind = usePlaygroundDrawStore.getState().drawPenKind;
      const stroke = createNewStroke(kind, pt);
      currentStrokeId = stroke.id;
      points = stroke.points;
      setCanvasDrawings((prev) => [...prev, stroke]);
    };

    const onPointerMove = (e: PointerEvent) => {
      if (!drawing || !currentStrokeId) return;
      const pt = screenToFlowPosition({ x: e.clientX, y: e.clientY });
      const last = points.at(-1);
      if (last) {
        const dx = pt.x - last.x;
        const dy = pt.y - last.y;
        if (dx * dx + dy * dy < 4) return;
      }
      points = [...points, pt];
      const newPoints = points;
      const id = currentStrokeId;
      setCanvasDrawings((prev) =>
        prev.map((s) => (s.id === id ? { ...s, points: newPoints } : s)),
      );
    };

    const onPointerUp = () => {
      if (!drawing || !currentStrokeId) return;
      if (points.length > 1) {
        if (!drawFeatureReported) {
          drawFeatureReported = true;
          captureClient('feature_used', { feature: 'draw' });
        }
      } else {
        const id = currentStrokeId;
        setCanvasDrawings((prev) => prev.filter((s) => s.id !== id));
      }
      drawing = false;
      currentStrokeId = null;
      points = [];
    };

    wrapper.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    return () => {
      wrapper.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
    };
  }, [activeTool, screenToFlowPosition]);

  // ---------------------------------------------------------------------------
  // Generation lifecycle (scan/SSE/poll + START/COMPLETE/ERROR listeners)
  // Extracted verbatim into a hook. Closed-over state/refs/setters/callbacks
  // are threaded as args; scanForIterations + a few callbacks are returned so
  // downstream code (useChatSubmit, useCanvasDrop, offerUndoDelete, clear-all)
  // can keep calling them exactly as before.
  // ---------------------------------------------------------------------------
  const {
    scanForIterations,
    handleIterationDelete,
    handleIterationAdopt,
    stopPolling,
  } = useGenerationLifecycle({
    initialState,
    setNodes,
    setEdges,
    setKnownIterations,
    isGenerating,
    setIsGenerating,
    isGeneratingRef,
    generationInfo,
    setGenerationInfo,
    generationInfoRef,
    generationStartedAtMsRef,
    inactiveStatusStreakRef,
    nodesRef,
    knownIterationsRef,
    scanContextOverrideRef,
    generationPollIntervalRef,
    scanLockRef,
    scanQueuedRef,
    pollTimeoutRef,
    pollIntervalRef,
    generationEventSourceRef,
    getNodeId,
    fitView,
  });

  // ---------------------------------------------------------------------------
  // Drag-to-iterate handler
  // ---------------------------------------------------------------------------
  useEffect(() => {
    const handleDragIterate = async (e: CustomEvent<DragIteratePayload>) => {
      const {
        componentId,
        componentName,
        parentNodeId,
        iterationCount,
        model,
        sourceFilename,
        renderMode: dragRenderMode,
        htmlFolder: dragHtmlFolder,
        jsxFile: dragJsxFile,
      } = e.detail;
      const isDragHtml = dragRenderMode === 'html' && !!dragHtmlFolder;
      const isDragJsx = dragRenderMode === 'jsx' && !!dragJsxFile;

      if (!(await requireCursorAuthIfNeeded())) return;

      // Build the prompt
      let prompt: string;
      const defaultSkillPrompt = await loadDefaultSkillPrompt();

      // Fetch next available iteration number
      let startNumber = 1;
      try {
        if (isDragHtml) {
          const response = await playgroundFetch('/playground/api/html-pages');
          if (response.ok) {
            const { pages } = await response.json();
            const page = pages.find((p: { folder: string }) => p.folder === dragHtmlFolder);
            const maxNumber = page?.iterations.reduce(
              (max: number, i: { number: number }) => Math.max(max, i.number), 0
            ) ?? 0;
            startNumber = maxNumber + 1;
          }
        } else if (isDragJsx && dragJsxFile) {
          const baseFilename = dragJsxFile.replace(/\.iteration-\d+\.tsx$/, '.tsx');
          const response = await playgroundFetch('/playground/api/oncanvas-components');
          if (response.ok) {
            const { components } = await response.json() as { components: JsxComponentInfo[] };
            const comp = components.find(c => c.filename === baseFilename);
            const maxNumber = comp?.iterations.reduce(
              (max: number, i: { iterationNumber: number }) => Math.max(max, i.iterationNumber),
              0,
            ) ?? 0;
            startNumber = maxNumber + 1;
          }
        } else {
          const cleanName = componentName.replace(/\s+/g, '');
          const response = await playgroundFetch('/playground/api/iterations');
          if (response.ok) {
            const { iterations } = await response.json();
            const componentIterations = iterations.filter(
              (i: { componentName: string }) => i.componentName === cleanName
            );
            const maxNumber = componentIterations.reduce(
              (max: number, i: { iterationNumber: number }) =>
                Math.max(max, i.iterationNumber),
              0
            );
            startNumber = maxNumber + 1;
          }
        }
      } catch { /* use default */ }

      // Capture screenshot of the source node
      const screenshotFilename = getScreenshotFilename(componentName, sourceFilename);
      const screenshotPath = await captureAndSaveScreenshot(parentNodeId, screenshotFilename);

      if (isDragHtml) {
        // HTML mode prompt
        if (sourceFilename && sourceFilename.includes('iteration-')) {
          const iterFolder = sourceFilename.split('/').pop() || sourceFilename;
          prompt = generateHtmlIterationFromIterationPrompt(
            dragHtmlFolder,
            iterFolder,
            iterationCount,
            startNumber,
            DEFAULT_EMPTY_ITERATION_INSTRUCTIONS,
            defaultSkillPrompt || undefined,
            screenshotPath ?? undefined,
          );
        } else {
          prompt = generateHtmlIterationPrompt(
            dragHtmlFolder,
            iterationCount,
            startNumber,
            DEFAULT_EMPTY_ITERATION_INSTRUCTIONS,
            defaultSkillPrompt || undefined,
            screenshotPath ?? undefined,
          );
        }
      } else if (isDragJsx && dragJsxFile) {
        const baseFile = dragJsxFile.replace(/\.iteration-\d+\.tsx$/, '.tsx');
        if (sourceFilename) {
          prompt = generateJsxIterationFromIterationPrompt(
            baseFile,
            sourceFilename,
            iterationCount,
            startNumber,
            DEFAULT_EMPTY_ITERATION_INSTRUCTIONS,
            defaultSkillPrompt || undefined,
            screenshotPath ?? undefined,
          );
        } else {
          prompt = generateJsxIterationPrompt(
            baseFile,
            iterationCount,
            startNumber,
            DEFAULT_EMPTY_ITERATION_INSTRUCTIONS,
            defaultSkillPrompt || undefined,
            screenshotPath ?? undefined,
          );
        }
      } else if (sourceFilename) {
        try {
          prompt = generateIterationFromIterationPrompt(
            componentId,
            sourceFilename,
            iterationCount,
            startNumber,
            DEFAULT_DEPTH,
            DEFAULT_EMPTY_ITERATION_INSTRUCTIONS,
            defaultSkillPrompt || undefined,
            undefined,
            // screenshotPath ?? undefined,
          );
        } catch {
          prompt = generateIterationPrompt(
            componentId,
            iterationCount,
            startNumber,
            DEFAULT_DEPTH,
            DEFAULT_EMPTY_ITERATION_INSTRUCTIONS,
            defaultSkillPrompt || undefined,
            undefined,
            // screenshotPath ?? undefined,
          );
        }
      } else {
        prompt = generateIterationPrompt(
          componentId,
          iterationCount,
          startNumber,
          DEFAULT_DEPTH,
          DEFAULT_EMPTY_ITERATION_INSTRUCTIONS,
          defaultSkillPrompt || undefined,
          undefined,
          // screenshotPath ?? undefined,
        );
      }

      // Guard: prompt must be non-empty before we proceed
      if (!prompt) {
        window.dispatchEvent(
          new CustomEvent<GenerationErrorPayload>(GENERATION_ERROR_EVENT, {
            detail: {
              componentId,
              parentNodeId,
              error: isDragHtml
                ? `HTML page "${dragHtmlFolder}" not found.`
                : isDragJsx
                  ? 'Could not build prompt for this JSX frame (missing jsxFile or canvas-components data).'
                  : `Component "${componentId}" is not registered. Add it to the registry or re-run discovery before iterating.`,
            },
          }),
        );
        return;
      }

      const dragPf = getProviderFields();
      // Dispatch generation start (creates skeleton nodes in grid layout)
      window.dispatchEvent(
        new CustomEvent<GenerationStartPayload>(GENERATION_START_EVENT, {
          detail: {
            componentId,
            componentName,
            parentNodeId,
            iterationCount,
            startNumber,
            model: model || undefined,
            provider: dragPf.provider as GenerationStartPayload['provider'],
            gridLayout: { rows: e.detail.rows, cols: e.detail.cols },
            ...(isDragHtml
              ? { renderMode: 'html' as const, htmlFolder: dragHtmlFolder }
              : isDragJsx && dragJsxFile
                ? { renderMode: 'jsx' as const, jsxFile: dragJsxFile }
                : {}),
          },
        }),
      );

      // Call the generate API
      try {
        const response = await playgroundFetch('/playground/api/generate', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            prompt,
            componentId,
            iterationCount,
            model: model || undefined,
            source: 'drag',
            ...getProviderFields(),
            ...(isDragHtml ? { htmlFolder: dragHtmlFolder } : {}),
            ...(isDragJsx && dragJsxFile ? { jsxFile: dragJsxFile } : {}),
          }),
        });

        let data;
        try {
          data = await response.json();
        } catch {
          window.dispatchEvent(
            new CustomEvent<GenerationErrorPayload>(GENERATION_ERROR_EVENT, {
              detail: {
                componentId,
                parentNodeId,
                error: 'Failed to parse response',
              },
            }),
          );
          return;
        }

        if (!response.ok || !data.success) {
          const error =
            typeof data?.error === 'string' ? data.error : 'Generation failed';
          window.dispatchEvent(
            new CustomEvent<GenerationErrorPayload>(GENERATION_ERROR_EVENT, {
              detail: { componentId, parentNodeId, error, ...buildGenerationErrorExtra(response, data) },
            }),
          );
        } else {
          window.dispatchEvent(
            new CustomEvent<GenerationCompletePayload>(
              GENERATION_COMPLETE_EVENT,
              { detail: { componentId, parentNodeId, output: '' } },
            ),
          );
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Unknown error';
        window.dispatchEvent(
          new CustomEvent<GenerationErrorPayload>(GENERATION_ERROR_EVENT, {
            detail: { componentId, parentNodeId, error: msg },
          }),
        );
      }
    };

    const listener = ((e: Event) =>
      handleDragIterate(e as CustomEvent<DragIteratePayload>)) as EventListener;
    window.addEventListener(DRAG_ITERATE_EVENT, listener);
    return () => window.removeEventListener(DRAG_ITERATE_EVENT, listener);
  }, []);

  // ── Section-variant runs on the canvas ────────────────────────────────────
  // Start: placeholder page-cards appear where each design will land.
  // Spawn (run done): real page nodes take the placeholders' positions.
  // Error: that run's placeholders are removed.
  // Variant runs bypass useGenerationLifecycle entirely (its backend-status
  // poller watches the old generate endpoint and would force-fail them).
  const variantPlaceholdersRef = useRef(
    new Map<string, { nodeIds: string[]; positions: { x: number; y: number }[] }[]>(),
  );

  useEffect(() => {
    // Placeholders persist with the canvas; after a reload the chat bar's run
    // reconciliation re-creates them for still-live runs, so stale ones from a
    // previous session are swept once on mount.
    setNodes((nds) => nds.filter((n) => !isVariantPlaceholderNode(n)));

    const takeOldestBatch = (key: string) => {
      const batches = variantPlaceholdersRef.current.get(key);
      const batch = batches?.shift();
      if (batches && batches.length === 0) variantPlaceholdersRef.current.delete(key);
      return batch;
    };

    const handleStart = (e: Event) => {
      const detail = (e as CustomEvent<GenerationStartPayload>).detail;
      if (!detail?.variantRun) return;
      const sourceNodeId = detail.targetNodeId ?? detail.parentNodeId;
      if (!sourceNodeId) return;
      const src = getNode(sourceNodeId);
      if (!src) return;
      const count = Math.max(1, detail.iterationCount ?? 1);
      const positions = planVariantNodePositions(
        src,
        count,
        getNodes().filter((n) => n.id !== sourceNodeId),
      );
      const placeholders = buildVariantPlaceholderNodes(src, detail.componentName, positions);
      const key = variantPlaceholderKey(detail.componentId, sourceNodeId);
      const batches = variantPlaceholdersRef.current.get(key) ?? [];
      batches.push({ nodeIds: placeholders.map((n) => n.id), positions });
      variantPlaceholdersRef.current.set(key, batches);
      setNodes((nds) => nds.concat(placeholders));
    };

    const handleSpawn = (e: Event) => {
      const { sourceNodeId, slot, ids } = (e as CustomEvent<SpawnVariantNodesPayload>).detail ?? {};
      if (!sourceNodeId || !slot || !ids?.length) return;
      const src = getNode(sourceNodeId);
      if (!src) return;
      const batch = takeOldestBatch(variantPlaceholderKey(`variant:${slot}`, sourceNodeId));
      const positions =
        batch?.positions ??
        planVariantNodePositions(
          src,
          ids.length,
          getNodes().filter((n) => n.id !== sourceNodeId && !isVariantPlaceholderNode(n)),
        );
      const spawned = buildVariantNodes(src, slot, ids, positions);
      const consumed = new Set(batch?.nodeIds ?? []);
      setNodes((nds) => {
        const kept = nds.filter((n) => !consumed.has(n.id));
        const present = new Set(kept.map((n) => n.id));
        return kept.concat(spawned.filter((n) => !present.has(n.id)));
      });
    };

    const handleError = (e: Event) => {
      const detail = (e as CustomEvent<GenerationErrorPayload>).detail;
      if (!detail?.variantRun || !detail.componentId) return;
      const batch = takeOldestBatch(
        variantPlaceholderKey(detail.componentId, detail.parentNodeId ?? ''),
      );
      if (!batch) return;
      const remove = new Set(batch.nodeIds);
      setNodes((nds) => nds.filter((n) => !remove.has(n.id)));
    };

    window.addEventListener(GENERATION_START_EVENT, handleStart);
    window.addEventListener(SPAWN_VARIANT_NODES_EVENT, handleSpawn);
    window.addEventListener(GENERATION_ERROR_EVENT, handleError);
    return () => {
      window.removeEventListener(GENERATION_START_EVENT, handleStart);
      window.removeEventListener(SPAWN_VARIANT_NODES_EVENT, handleSpawn);
      window.removeEventListener(GENERATION_ERROR_EVENT, handleError);
    };
  }, [getNode, getNodes, setNodes]);

  // ---------------------------------------------------------------------------
  // Cursor Chat submit handler + queue
  // ---------------------------------------------------------------------------
  const elementSelection = useElementSelection();
  const nodeSelection = useNodeSelection();
  const generationQueueRef = useRef<CursorChatSubmitPayload[]>([]);

  // Build the extra GENERATION_ERROR_EVENT detail fields for a failed generate
  // response. On a concurrent-generation 409, tag the rejected attempt's
  // skeleton ids (from the just-dispatched generationInfoRef) so the error
  // handler removes exactly those without disturbing the in-flight generation.
  // On a benign cancel, tag `cancelled` so no red toast is shown.
  const buildGenerationErrorExtra = useCallback(
    (response: Response | null, data: { error?: string; cancelled?: boolean } | null) => {
      const extra: { rejectedSkeletonNodeIds?: string[]; cancelled?: boolean } = {};
      const errText = typeof data?.error === 'string' ? data.error : '';
      if (response?.status === 409 || errText.includes('generation is already in progress')) {
        extra.rejectedSkeletonNodeIds = generationInfoRef.current?.skeletonNodeIds ?? [];
      }
      if (data?.cancelled === true || errText === 'Cancelled by user') {
        extra.cancelled = true;
      }
      return extra;
    },
    [],
  );

  const handleCursorChatSubmit = useChatSubmit({
    isGeneratingRef,
    generationQueueRef,
    generationInfoRef,
    nodesRef,
    getNodeId,
    setNodes,
    setIsGenerating,
    setGenerationInfo,
    confirmSourceEdit,
    buildGenerationErrorExtra,
    scanForIterations,
  });

  // Also drain queue after normal generation completes
  // (hook into generation complete/error to check queue)
  useEffect(() => {
    const drainQueue = (e: Event) => {
      // Section-variant runs have their own server-side queue — their
      // completion must not drain the MAIN pipeline's queue (the server would
      // still be busy and 409 the drained payload).
      if ((e as CustomEvent<{ variantRun?: boolean }>).detail?.variantRun) return;
      setTimeout(() => {
        if (generationQueueRef.current.length > 0) {
          const next = generationQueueRef.current.shift()!;
          handleCursorChatSubmit(next);
        }
      }, POST_GENERATION_SCAN_DELAY + 500);
    };

    window.addEventListener(GENERATION_COMPLETE_EVENT, drainQueue);
    window.addEventListener(GENERATION_ERROR_EVENT, drainQueue);
    return () => {
      window.removeEventListener(GENERATION_COMPLETE_EVENT, drainQueue);
      window.removeEventListener(GENERATION_ERROR_EVENT, drainQueue);
    };
  }, [handleCursorChatSubmit]);

  // Fullscreen fitView behavior is no longer used; nodes open in a new tab instead

  // Canvas copy of generation presence bubbles (anchored to flowPosition).
  // This mirrors the header indicators so users can see where they dropped chat.
  useEffect(() => {
    const nextBubbleId = (componentId: string, suffix: string) =>
      `${componentId}-${suffix}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

    const getNodeAnchor = (
      targetNodeId: string | null | undefined,
      flowPosition: { x: number; y: number } | null | undefined,
    ) => {
      if (!targetNodeId) return { targetNodeId: null, nodeOffset: null };
      const targetNode = nodesRef.current.find((node) => node.id === targetNodeId);
      if (!targetNode || !flowPosition) return { targetNodeId, nodeOffset: null };
      return {
        targetNodeId,
        nodeOffset: {
          x: flowPosition.x - targetNode.position.x,
          y: flowPosition.y - targetNode.position.y,
        },
      };
    };

    const handleQueued = (e: Event) => {
      const detail = (e as CustomEvent<GenerationQueuedPayload>).detail;
      const anchor = getNodeAnchor(detail.targetNodeId, detail.flowPosition);
      setCanvasPresenceBubbles((prev) => [
        ...prev,
        {
          id: nextBubbleId(detail.componentId, 'queued'),
          componentId: detail.componentId,
          model: detail.model || 'auto',
          provider: detail.provider,
          status: 'queued',
          flowPosition: detail.flowPosition ?? null,
          targetNodeId: anchor.targetNodeId,
          nodeOffset: anchor.nodeOffset,
          queueId: detail.queueId,
        },
      ]);
    };

    const handleStart = (e: Event) => {
      const detail = (e as CustomEvent<GenerationStartPayload>).detail;
      const bubbleType = detail.adoptionMode ? 'adopt' as const : detail.editMode ? 'edit' as const : 'iterate' as const;
      const targetNodeId = detail.targetNodeId ?? (detail.editMode ? detail.parentNodeId : null);
      const anchor = getNodeAnchor(targetNodeId, detail.flowPosition ?? null);
      setCanvasPresenceBubbles((prev) => {
        const queuedIdx = prev.findIndex(
          (bubble) => bubble.componentId === detail.componentId && bubble.status === 'queued',
        );
        if (queuedIdx !== -1) {
          return prev.map((bubble, idx) =>
            idx === queuedIdx
              ? {
                  ...bubble,
                  status: 'generating' as const,
                  model: detail.model || bubble.model,
                  provider: detail.provider ?? bubble.provider,
                  flowPosition: detail.flowPosition ?? bubble.flowPosition,
                  targetNodeId: anchor.targetNodeId ?? bubble.targetNodeId ?? null,
                  nodeOffset: anchor.nodeOffset ?? bubble.nodeOffset ?? null,
                  type: bubbleType,
                  agentPreviewText: undefined,
                }
              : bubble,
          );
        }

        return [
          ...prev,
          {
            id: nextBubbleId(detail.componentId, 'generating'),
            componentId: detail.componentId,
            model: detail.model || 'auto',
            provider: detail.provider,
            status: 'generating',
            flowPosition: detail.flowPosition ?? null,
            targetNodeId: anchor.targetNodeId,
            nodeOffset: anchor.nodeOffset,
            type: bubbleType,
            agentPreviewText: undefined,
          },
        ];
      });
    };

    const handleComplete = (e: Event) => {
      const detail = (e as CustomEvent<GenerationCompletePayload>).detail;
      setCanvasPresenceBubbles((prev) =>
        prev.map((bubble) =>
          bubble.componentId === detail.componentId && bubble.status === 'generating'
            ? { ...bubble, status: 'done' as const }
            : bubble,
        ),
      );
    };

    const handleError = (e: Event) => {
      const detail = (e as CustomEvent<GenerationErrorPayload>).detail;
      // A user cancel is dispatched from the header with componentId '' (which
      // matches no bubble), so keying the clear on componentId would strand the
      // in-flight bubble. On cancel, clear all active (queued/generating)
      // bubbles by generation identity instead.
      const isCancel = detail.cancelled === true || detail.error === 'Cancelled by user';
      setCanvasPresenceBubbles((prev) =>
        prev.filter(
          (bubble) =>
            !(
              (isCancel || bubble.componentId === detail.componentId) &&
              (bubble.status === 'queued' || bubble.status === 'generating')
            ),
        ),
      );
    };

    const handleAgentPreview = (e: Event) => {
      const detail = (e as CustomEvent<GenerationAgentPreviewPayload>).detail;
      setCanvasPresenceBubbles((prev) =>
        prev.map((bubble) =>
          bubble.componentId === detail.componentId &&
          (bubble.status === 'generating' || bubble.status === 'done')
            ? { ...bubble, agentPreviewText: detail.text }
            : bubble,
        ),
      );
    };

    const handleDismiss = (e: Event) => {
      const detail = (e as CustomEvent<PresenceBubbleDismissPayload>).detail;
      if (!detail?.componentId) return;
      // If this dismiss targets a still-queued payload, remove it from the
      // pending queue so it doesn't silently run when the queue drains.
      if (detail.queueId) {
        generationQueueRef.current = generationQueueRef.current.filter(
          (queued) => queued.queueId !== detail.queueId,
        );
      }
      setCanvasPresenceBubbles((prev) =>
        prev.filter((bubble) =>
          detail.queueId
            ? bubble.queueId !== detail.queueId
            : bubble.componentId !== detail.componentId,
        ),
      );
    };

    window.addEventListener(GENERATION_QUEUED_EVENT, handleQueued);
    window.addEventListener(GENERATION_START_EVENT, handleStart);
    window.addEventListener(GENERATION_COMPLETE_EVENT, handleComplete);
    window.addEventListener(GENERATION_ERROR_EVENT, handleError);
    window.addEventListener(GENERATION_AGENT_PREVIEW_EVENT, handleAgentPreview);
    window.addEventListener(PRESENCE_BUBBLE_DISMISS_EVENT, handleDismiss);
    return () => {
      window.removeEventListener(GENERATION_QUEUED_EVENT, handleQueued);
      window.removeEventListener(GENERATION_START_EVENT, handleStart);
      window.removeEventListener(GENERATION_COMPLETE_EVENT, handleComplete);
      window.removeEventListener(GENERATION_ERROR_EVENT, handleError);
      window.removeEventListener(GENERATION_AGENT_PREVIEW_EVENT, handleAgentPreview);
      window.removeEventListener(PRESENCE_BUBBLE_DISMISS_EVENT, handleDismiss);
    };
  }, []);

  const getCanvasPresenceBubblePosition = useCallback((
    bubble: CanvasPresenceBubble,
    sourceNodes: Node[] = nodesRef.current,
  ): { x: number; y: number } | null => {
    if (bubble.targetNodeId) {
      const targetNode = sourceNodes.find((node) => node.id === bubble.targetNodeId);
      if (targetNode) {
        const fallbackOffset = {
          x: (targetNode.measured?.width ?? DEFAULT_COMPONENT_NODE_WIDTH) / 2,
          y: Math.min(48, (targetNode.measured?.height ?? DEFAULT_COMPONENT_NODE_HEIGHT) / 3),
        };
        const offset = bubble.nodeOffset ?? (
          bubble.flowPosition
            ? {
                x: bubble.flowPosition.x - targetNode.position.x,
                y: bubble.flowPosition.y - targetNode.position.y,
              }
            : fallbackOffset
        );
        return {
          x: targetNode.position.x + offset.x,
          y: targetNode.position.y + offset.y,
        };
      }
    }
    return bubble.flowPosition;
  }, []);

  const handleCanvasPresenceBubbleClick = useCallback((bubble: CanvasPresenceBubble) => {
    const currentPosition = getCanvasPresenceBubblePosition(bubble);
    if (currentPosition) {
      setCenter(currentPosition.x, currentPosition.y, { duration: 400, zoom: 1 });
    } else if (bubble.componentId) {
      window.dispatchEvent(
        new CustomEvent(FIT_COMPONENT_NODES_EVENT, { detail: { componentId: bubble.componentId } }),
      );
    }
    // Don't dismiss while the generation is still running or queued — only navigate to it.
    if (bubble.status === 'generating' || bubble.status === 'queued') return;
    window.dispatchEvent(
      new CustomEvent<PresenceBubbleDismissPayload>(PRESENCE_BUBBLE_DISMISS_EVENT, {
        detail: {
          componentId: bubble.componentId,
          flowPosition: currentPosition ?? bubble.flowPosition,
          targetNodeId: bubble.targetNodeId ?? null,
        },
      }),
    );
  }, [getCanvasPresenceBubblePosition, setCenter]);

  // Pan-to-position event listener (for presence bubble clicks)
  useEffect(() => {
    const handler = (e: Event) => {
      const detail = (e as CustomEvent<{ x?: number; y?: number; componentId?: string; targetNodeId?: string | null }>).detail;
      const anchoredBubble = detail?.componentId
        ? canvasPresenceBubblesRef.current.find((bubble) => bubble.componentId === detail.componentId)
        : null;
      if (anchoredBubble) {
        const currentPosition = getCanvasPresenceBubblePosition(anchoredBubble);
        if (currentPosition) {
          setCenter(currentPosition.x, currentPosition.y, { duration: 400, zoom: 1 });
          return;
        }
      }
      if (detail?.targetNodeId) {
        const targetNode = nodesRef.current.find((node) => node.id === detail.targetNodeId);
        if (targetNode) {
          const width = targetNode.measured?.width ?? DEFAULT_COMPONENT_NODE_WIDTH;
          const height = targetNode.measured?.height ?? DEFAULT_COMPONENT_NODE_HEIGHT;
          setCenter(targetNode.position.x + width / 2, targetNode.position.y + height / 2, { duration: 400, zoom: 1 });
          return;
        }
      }
      if (detail?.x != null && detail?.y != null) {
        setCenter(detail.x, detail.y, { duration: 400, zoom: 1 });
      }
    };
    window.addEventListener(PAN_TO_POSITION_EVENT, handler);
    return () => window.removeEventListener(PAN_TO_POSITION_EVENT, handler);
  }, [getCanvasPresenceBubblePosition, setCenter]);

  // Fit viewport around all nodes for a given component (presence bubble click)
  useEffect(() => {
    const handler = (e: Event) => {
      const { componentId } = (e as CustomEvent<{ componentId: string }>).detail;
      if (!componentId) return;

      // Find the parent component node and all its iteration/skeleton children
      const parentNode = nodesRef.current.find(
        n => n.type === 'component' && (n.data.componentId as string)?.includes(componentId),
      );
      const childNodes = nodesRef.current.filter(
        n => (n.type === 'iteration' || n.type === 'skeleton') &&
          parentNode && n.data.parentNodeId === parentNode.id,
      );

      const nodeIds = [
        ...(parentNode ? [parentNode.id] : []),
        ...childNodes.map(n => n.id),
      ];

      if (nodeIds.length > 0) {
        fitView({ nodes: nodeIds.map(id => ({ id })), duration: 400, padding: 0.15 });
      }
    };
    window.addEventListener(FIT_COMPONENT_NODES_EVENT, handler);
    return () => window.removeEventListener(FIT_COMPONENT_NODES_EVENT, handler);
  }, [fitView]);

  const onConnect = useCallback(
    (connection: Connection) => setEdges((eds) => addEdge(connection, eds)),
    [setEdges]
  );

  const { onDragOver, onDrop } = useCanvasDrop({
    screenToFlowPosition,
    setNodes,
    setEdges,
    getNodeId,
    handleIterationDelete,
    handleIterationAdopt,
    nodesRef,
    knownIterationsRef,
    setKnownIterations,
  });

  const handlePaneClick = useCallback((event: React.MouseEvent) => {
    setContextMenu(null);
    useInteractiveNodeStore.getState().setInteractiveNodeId(null);
    setStrokeSelection(null);

    if (activeTool === 'text') {
      const position = screenToFlowPosition({ x: event.clientX, y: event.clientY });
      const newNode = {
        id: getNodeId(),
        type: 'text' as const,
        position,
        selected: true,
        data: { text: '', autofocus: true },
      };
      // Defer until after the pane click finishes so focus isn't stolen by the click target.
      requestAnimationFrame(() => {
        setNodes((nds) => nds.map((n) => ({ ...n, selected: false })).concat(newNode));
        setActiveTool('select');
      });
    }
  }, [activeTool, screenToFlowPosition, getNodeId, setNodes, setStrokeSelection]);

  // Right-click context menu on canvas pane
  const handlePaneContextMenu = useCallback((event: MouseEvent | React.MouseEvent) => {
    event.preventDefault();
    setContextMenu({ x: event.clientX, y: event.clientY });
  }, []);

  // Right-click context menu on a node — also select the node so the
  // z-order actions in the menu have a clear target.
  const handleNodeContextMenu = useCallback((event: React.MouseEvent, node: Node) => {
    event.preventDefault();
    setNodes((nds) => nds.map((n) => (n.id === node.id ? { ...n, selected: true } : n)));
    setContextMenu({ x: event.clientX, y: event.clientY, nodeId: node.id });
  }, [setNodes]);

  // Re-stack selected nodes (or the right-clicked node) along the z-axis.
  const handleZOrder = useCallback((op: 'front' | 'back' | 'forward' | 'backward') => {
    setNodes((nds) => {
      const targetIds = new Set<string>();
      for (const n of nds) if (n.selected) targetIds.add(n.id);
      if (targetIds.size === 0 && contextMenu?.nodeId) targetIds.add(contextMenu.nodeId);
      if (targetIds.size === 0) return nds;

      const z = (n: Node) => n.zIndex ?? 0;
      const others = nds.filter((n) => !targetIds.has(n.id));
      const targets = nds.filter((n) => targetIds.has(n.id));

      if (op === 'front') {
        const max = nds.reduce((m, n) => Math.max(m, z(n)), 0);
        const next = max + 1;
        return nds.map((n) => (targetIds.has(n.id) ? { ...n, zIndex: next } : n));
      }
      if (op === 'back') {
        const min = nds.reduce((m, n) => Math.min(m, z(n)), 0);
        const next = min - 1;
        return nds.map((n) => (targetIds.has(n.id) ? { ...n, zIndex: next } : n));
      }
      // one-step: swap zIndex with the nearest non-selected neighbor.
      const dir: 1 | -1 = op === 'forward' ? 1 : -1;
      const targetZs = targets.map(z);
      const refZ = dir === 1 ? Math.max(...targetZs) : Math.min(...targetZs);
      const candidates = others
        .map(z)
        .filter((zz) => (dir === 1 ? zz > refZ : zz < refZ))
        .sort((a, b) => (dir === 1 ? a - b : b - a));
      if (candidates.length === 0) {
        // already at the extreme — bump past it so a subsequent action still has effect.
        const next = refZ + dir;
        return nds.map((n) => (targetIds.has(n.id) ? { ...n, zIndex: next } : n));
      }
      const swapZ = candidates[0];
      const next = dir === 1 ? swapZ + 1 : swapZ - 1;
      return nds.map((n) => (targetIds.has(n.id) ? { ...n, zIndex: next } : n));
    });
  }, [setNodes, contextMenu]);

  // Close context menu on any click outside
  useEffect(() => {
    if (!contextMenu) return;
    const close = () => setContextMenu(null);
    window.addEventListener('click', close);
    return () => window.removeEventListener('click', close);
  }, [contextMenu]);

  // Suppress browser history swipe (macOS trackpad two-finger swipe-back/forward).
  // React's onWheel is passive — preventDefault() is a no-op there — so we
  // attach the listener imperatively with { passive: false }. We only block
  // horizontal-dominant wheel events; vertical scroll and React Flow's
  // panOnScroll are untouched.
  useEffect(() => {
    const wrapper = reactFlowWrapper.current;
    if (!wrapper) return;

    const handleWheel = (e: WheelEvent) => {
      if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
        e.preventDefault();
      }
    };

    wrapper.addEventListener('wheel', handleWheel, { passive: false });
    return () => wrapper.removeEventListener('wheel', handleWheel);
  }, []);

  // Paste images / JSX / URL-embed / HTML from clipboard onto the canvas (extracted to hook).
  useCanvasClipboard({
    reactFlowWrapper,
    screenToFlowPosition,
    getNodeId,
    setNodes,
  });

  // Create HTML page from context menu using incremental Untitled-N naming.
  const getNextUntitledDesignName = useCallback(async (): Promise<string> => {
    try {
      const res = await playgroundFetch('/playground/api/html-pages');
      if (!res.ok) return 'Untitled-1';
      const data = await res.json() as { pages?: { folder: string }[] };
      const pages = Array.isArray(data.pages) ? data.pages : [];
      let max = 0;
      for (const page of pages) {
        const m = page.folder.match(/^untitled-(\d+)$/i);
        if (!m) continue;
        const n = Number(m[1]);
        if (Number.isFinite(n) && n > max) max = n;
      }
      return `Untitled-${max + 1}`;
    } catch {
      return 'Untitled-1';
    }
  }, []);

  const handleCreateHtmlPageAt = useCallback(async (screenX: number, screenY: number) => {
    try {
      const name = await getNextUntitledDesignName();
      const res = await playgroundFetch('/playground/api/html-pages', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name }),
      });
      const data = await res.json();
      if (!res.ok) {
        toast.error(data?.error || 'Failed to create design');
        return;
      }

      const position = screenToFlowPosition({ x: screenX, y: screenY });
      const pageId = data.page.id as string;
      const folder = data.page.folder as string;
      const newNode: Node = {
        id: getNodeId(),
        type: 'component',
        position,
        data: {
          componentId: pageId,
          renderMode: 'html' as const,
          htmlFolder: folder,
        },
      };
      setNodes((nds) => nds.concat(newNode));
      window.dispatchEvent(new CustomEvent('playground:html-pages-updated'));

      // Auto-open cursor chat in edit mode on the new node
      requestAnimationFrame(() => {
        window.dispatchEvent(
          new CustomEvent(CURSOR_CHAT_OPEN_EVENT, {
            detail: {
              targetNode: {
                nodeId: newNode.id,
                componentId: pageId,
                componentName: folder,
                type: 'component' as const,
                renderMode: 'html' as const,
                htmlPageSlug: folder,
              },
              screenX,
              screenY,
              editMode: true,
            },
          })
        );
      });
    } catch {
      toast.error('Failed to create design');
    }
  }, [getNextUntitledDesignName, screenToFlowPosition, getNodeId, setNodes]);

  useEffect(() => {
    const handleCreateDesign = () => {
      const wrapper = reactFlowWrapper.current;
      if (wrapper) {
        const rect = wrapper.getBoundingClientRect();
        void handleCreateHtmlPageAt(rect.left + rect.width / 2, rect.top + rect.height / 2);
      } else {
        void handleCreateHtmlPageAt(window.innerWidth / 2, window.innerHeight / 2);
      }
    };
    window.addEventListener(CREATE_DESIGN_EVENT, handleCreateDesign);
    return () => window.removeEventListener(CREATE_DESIGN_EVENT, handleCreateDesign);
  }, [handleCreateHtmlPageAt]);

  // Focus textarea when create-page dialog opens
  useEffect(() => {
    if (createPageDialog && newPageInputRef.current) {
      requestAnimationFrame(() => newPageInputRef.current?.focus());
    }
  }, [createPageDialog]);

  // Create new Next.js page from context menu
  const handleCreatePage = useCallback(async () => {
    const description = newPageDescription.trim();
    if (!description) return;
    setCreatePageError('');
    setCreatingPage(true);

    const skillPromptText = (await loadDefaultSkillPrompt()) ?? '';
    const skillSection = skillPromptText ? formatSkillSection(skillPromptText) : '';
    const prompt = createPagePrompt({
      skillSection,
      description,
      stylingConstraint: getStylingConstraint(DEFAULT_STYLING_MODE),
      reservedSlugs: RESERVED_TOP_LEVEL_SLUGS.join(', '),
    });

    const componentId = 'cursor-chat-new-page';
    const pf = getProviderFields();
    const toastId = `create-page-${Date.now()}`;

    if (!(await requireCursorAuthIfNeeded())) return;

    toast.loading('Creating new page…', { id: toastId, duration: Infinity });

    window.dispatchEvent(
      new CustomEvent<GenerationStartPayload>(GENERATION_START_EVENT, {
        detail: {
          componentId,
          componentName: 'New Page',
          parentNodeId: '',
          iterationCount: 0,
          model: undefined,
          provider: pf.provider as GenerationStartPayload['provider'],
        },
      }),
    );

    try {
      const response = await playgroundFetch('/playground/api/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          prompt,
          componentId,
          iterationCount: 0,
          source: 'new_page',
          ...pf,
        }),
      });
      const data = await response.json().catch(() => ({ success: false }));
      if (!response.ok || !data.success) {
        const pageErrExtra = buildGenerationErrorExtra(response, data);
        const errMsg = data?.error || `Page creation failed (${response.status})`;
        if (!pageErrExtra.cancelled && response.status !== 409) {
          toast.error(errMsg, { id: toastId, duration: 6000 });
        } else {
          toast.dismiss(toastId);
        }
        setCreatePageError(pageErrExtra.cancelled || response.status === 409 ? '' : errMsg);
        window.dispatchEvent(
          new CustomEvent<GenerationErrorPayload>(GENERATION_ERROR_EVENT, {
            detail: { componentId, parentNodeId: '', error: errMsg, ...pageErrExtra },
          }),
        );
        return;
      }
      toast.success('Page created — drag from sidebar to canvas', { id: toastId, duration: 5000 });
      window.dispatchEvent(
        new CustomEvent<GenerationCompletePayload>(GENERATION_COMPLETE_EVENT, {
          detail: { componentId, parentNodeId: '', output: '' },
        }),
      );
      setCreatePageDialog(null);
      setNewPageDescription('');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unknown error';
      toast.error(msg, { id: toastId, duration: 6000 });
      setCreatePageError(msg);
      window.dispatchEvent(
        new CustomEvent<GenerationErrorPayload>(GENERATION_ERROR_EVENT, {
          detail: { componentId, parentNodeId: '', error: msg },
        }),
      );
    } finally {
      setCreatingPage(false);
    }
  }, [newPageDescription]);

  // Handle node deletion - check for children first
  // Show a 10s "Undo" toast after a soft-delete. Restoring moves the trashed
  // files back on disk and rescans, which re-adds the iteration node(s).
  const offerUndoDelete = useCallback((trashId: string, count: number) => {
    toast.success(
      `Deleted ${count} variation${count === 1 ? '' : 's'}`,
      {
        duration: 10000,
        action: {
          label: 'Undo',
          onClick: () => {
            void (async () => {
              try {
                await playgroundFetch('/playground/api/iterations', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ restoreTrashId: trashId }),
                });
                await scanForIterations(false);
              } catch (error) {
                console.error('Error restoring deleted variation:', error);
                toast.error('Could not restore the deleted variation.');
              }
            })();
          },
        },
      },
    );
  }, [scanForIterations]);

  // Deleting variant nodes deletes their FILES, so mirror the iterations flow:
  // a 10s toast that moves every trashed batch back. Multi-select makes an
  // accidental sweep easy, and the files are the only copy of that layout.
  const offerUndoVariantDelete = useCallback((trashIds: string[], count: number) => {
    if (trashIds.length === 0) return;
    toast.success(`Deleted ${count} section variant${count === 1 ? '' : 's'}`, {
      duration: 10000,
      action: {
        label: 'Undo',
        onClick: () => {
          void (async () => {
            try {
              for (const trashId of trashIds) {
                await playgroundFetch('/playground/api/variants', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ restoreTrashId: trashId }),
                });
              }
              window.dispatchEvent(new CustomEvent(VARIANTS_CHANGED_EVENT));
            } catch (error) {
              console.error('Error restoring deleted variant:', error);
              toast.error('Could not restore the deleted variant.');
            }
          })();
        },
      },
    });
  }, []);

  const onNodesDelete = useCallback(async (deletedNodes: Node[]) => {
    if (usePlaygroundDrawStore.getState().strokeSelection) return;

    // Section-variant page copies carry `previewVariants` ({ slot: variantId }).
    // Deleting one deletes its variant FILE too — but only when no node still
    // points at that variant, so removing one copy can't make a sibling copy
    // silently fall back to the real component. Runs before the loop below,
    // which can bail early on the cascade dialog.
    const deletedIds = new Set(deletedNodes.map((n) => n.id));
    const stillReferenced = new Set<string>();
    for (const remaining of getNodes()) {
      if (deletedIds.has(remaining.id)) continue;
      const variants = (remaining.data as { previewVariants?: Record<string, string> })
        .previewVariants;
      for (const [slot, id] of Object.entries(variants ?? {})) {
        if (id) stillReferenced.add(`${slot}::${id}`);
      }
    }
    const orphaned = new Map<string, { slot: string; id: string }>();
    for (const node of deletedNodes) {
      const variants = (node.data as { previewVariants?: Record<string, string> }).previewVariants;
      for (const [slot, id] of Object.entries(variants ?? {})) {
        if (!id || stillReferenced.has(`${slot}::${id}`)) continue;
        orphaned.set(`${slot}::${id}`, { slot, id });
      }
    }
    const variantTrashIds: string[] = [];
    for (const { slot, id } of orphaned.values()) {
      try {
        const resp = await playgroundFetch('/playground/api/variants', {
          method: 'DELETE',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ slot, id }),
        });
        const data = (await resp.json().catch(() => ({}))) as { trashId?: string };
        if (data.trashId) variantTrashIds.push(data.trashId);
      } catch (error) {
        console.error(`Error deleting variant file ${slot}/${id}:`, error);
      }
    }
    if (orphaned.size > 0) {
      // Tell on-node controls to re-read the list (their count is otherwise stale).
      window.dispatchEvent(new CustomEvent(VARIANTS_CHANGED_EVENT));
      offerUndoVariantDelete(variantTrashIds, orphaned.size);
    }

    for (const node of deletedNodes) {
      if (node.type === 'image' && node.data.filename) {
        try {
          await playgroundFetch('/playground/api/images', {
            method: 'DELETE',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ filename: node.data.filename }),
          });
        } catch (error) {
          console.error('Error deleting image file:', error);
        }
      } else if (node.type === 'iteration' && node.data.filename) {
        // Check if this node has children
        const childEdges = edges.filter(e => e.source === node.id);
        if (childEdges.length > 0) {
          // Has children -- show cascade/reparent dialog instead of deleting immediately
          setDeleteDialogNode(node);
          return; // Don't delete yet, wait for dialog action
        }

        // No children -- simple (soft) delete with an Undo affordance
        try {
          const resp = await playgroundFetch('/playground/api/iterations', {
            method: 'DELETE',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ filename: node.data.filename }),
          });
          setKnownIterations(prev => prev.filter(f => f !== node.data.filename));
          const data = (await resp.json().catch(() => ({}))) as { trashId?: string };
          if (data.trashId) offerUndoDelete(data.trashId, 1);
        } catch (error) {
          console.error('Error deleting iteration file:', error);
        }
      }
    }
  }, [edges, offerUndoDelete, getNodes, offerUndoVariantDelete]);

  // Handle cascade or reparent deletion
  const handleDeleteWithMode = useCallback(async (mode: 'cascade' | 'reparent') => {
    const node = deleteDialogNode;
    if (!node || !node.data.filename) return;

    try {
      const resp = await playgroundFetch('/playground/api/iterations', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ filename: node.data.filename, mode }),
      });

      if (!resp.ok) {
        console.error('[Playground] Delete failed:', resp.status);
        setDeleteDialogNode(null);
        return;
      }

      const { deletedFiles, trashId } = (await resp.json()) as {
        deletedFiles: string[];
        trashId?: string;
      };
      if (trashId) offerUndoDelete(trashId, deletedFiles.length);

      if (mode === 'cascade') {
        // Remove the node and all descendants from canvas
        const deletedSet = new Set(deletedFiles);

        // Find all node IDs to remove (match by filename)
        const nodeIdsToRemove = new Set<string>();
        nodes.forEach(n => {
          if (n.id === node.id) nodeIdsToRemove.add(n.id);
          if (n.data.filename && deletedSet.has(n.data.filename as string)) {
            nodeIdsToRemove.add(n.id);
          }
        });

        setNodes(nds => nds.filter(n => !nodeIdsToRemove.has(n.id)));
        setEdges(eds => eds.filter(e => !nodeIdsToRemove.has(e.source) && !nodeIdsToRemove.has(e.target)));
        setKnownIterations(prev => prev.filter(f => !deletedSet.has(f)));
        
        // Clean up collapsed state
        setCollapsedNodeIds(prev => {
          const next = new Set(prev);
          nodeIdsToRemove.forEach(id => next.delete(id));
          return next;
        });
      } else {
        // Reparent: reconnect children to the deleted node's parent
        const parentEdge = edges.find(e => e.target === node.id);
        const parentId = parentEdge?.source;

        // Get child node IDs
        const childEdges = edges.filter(e => e.source === node.id);
        const childNodeIds = childEdges.map(e => e.target);

        // Remove the deleted node
        setNodes(nds => nds.filter(n => n.id !== node.id));

        // Remove all edges to/from deleted node, and add new edges from parent to children
        setEdges(eds => {
          const filtered = eds.filter(e => e.source !== node.id && e.target !== node.id);
          if (parentId) {
            const newEdges = childNodeIds.map(childId => ({
              id: `edge_${parentId}_${childId}`,
              source: parentId,
              target: childId,
              type: 'smoothstep',
              animated: false,
              style: ITERATION_EDGE_STYLE,
            }));
            return [...filtered, ...newEdges];
          }
          return filtered;
        });

        setKnownIterations(prev => prev.filter(f => f !== node.data.filename));
        
        // Clean up collapsed state for deleted node
        setCollapsedNodeIds(prev => {
          const next = new Set(prev);
          next.delete(node.id);
          return next;
        });
      }
    } catch (error) {
      console.error('[Playground] Delete error:', error);
    } finally {
      setDeleteDialogNode(null);
    }
  }, [deleteDialogNode, nodes, edges, setNodes, setEdges, offerUndoDelete]);

  // ---------------------------------------------------------------------------
  // Auto-arrange: bento cluster layout
  // Each component and all of its visible descendants are laid out as a local bento cluster.
  // Component clusters are then packed left-to-right in rows with spacing between clusters.
  // ---------------------------------------------------------------------------
  const autoArrangeNodes = useCallback((andFitView: boolean = false) => {
    const zoom = Math.max(getViewport().zoom, 0.0001);

    const positionMap = computeAutoArrangePositions({
      nodes,
      edges,
      collapsed: collapsedNodeIdsRef.current,
      zoom,
    });

    // Apply positions
    setNodes(currentNodes =>
      currentNodes.map(node => {
        const newPosition = positionMap.get(node.id);
        if (newPosition) {
          return { ...node, position: newPosition };
        }
        return node;
      }),
    );

    if (andFitView) {
      setTimeout(() => {
        fitView(FITVIEW_AFTER_ARRANGE);
      }, ARRANGE_FITVIEW_DELAY);
    }
  }, [nodes, edges, setNodes, fitView, getViewport]);

  // Handle auto-arrange event (triggered after skeleton nodes are added)
  useEffect(() => {
    const handleAutoArrange = (e: CustomEvent<{ fitView: boolean }>) => {
      autoArrangeNodes(e.detail.fitView);
    };

    window.addEventListener(PLAYGROUND_AUTO_ARRANGE_EVENT, handleAutoArrange as EventListener);
    return () => {
      window.removeEventListener(PLAYGROUND_AUTO_ARRANGE_EVENT, handleAutoArrange as EventListener);
    };
  }, [autoArrangeNodes]);

  // ---------------------------------------------------------------------------
  // Collapse/expand toggle event
  // ---------------------------------------------------------------------------
  useEffect(() => {
    const handleCollapseToggle = (e: CustomEvent<{ nodeId: string }>) => {
      const { nodeId } = e.detail;
      setCollapsedNodeIds(prev => {
        const next = new Set(prev);
        if (next.has(nodeId)) {
          next.delete(nodeId);
        } else {
          next.add(nodeId);
        }
        return next;
      });
    };

    window.addEventListener(ITERATION_COLLAPSE_TOGGLE_EVENT, handleCollapseToggle as EventListener);
    return () => {
      window.removeEventListener(ITERATION_COLLAPSE_TOGGLE_EVENT, handleCollapseToggle as EventListener);
    };
  }, []);

  // ---------------------------------------------------------------------------
  // Clear event from PlaygroundHeader
  // ---------------------------------------------------------------------------
  useEffect(() => {
    const handleClear = () => setShowClearDialog(true);
    window.addEventListener(PLAYGROUND_CLEAR_EVENT, handleClear);
    return () => window.removeEventListener(PLAYGROUND_CLEAR_EVENT, handleClear);
  }, []);

  // ---------------------------------------------------------------------------
  // Flow decompose: parent component → per-stage StageNodes + edges
  // ---------------------------------------------------------------------------
  useEffect(() => {
    const handleDecompose = (e: Event) => {
      const detail = (e as CustomEvent<FlowDecomposePayload>).detail;
      if (!detail) return;
      const descriptor = findFlowDescriptorForComponent(detail.componentId);
      if (!descriptor) return;

      const flowId = `flow_${detail.parentNodeId}_${descriptor.id}`;

      const existing = useFlowMocksStore.getState().flows[flowId];
      if (existing) {
        toast.message('Already decomposed', {
          description: 'This component has already been split into stages.',
        });
        return;
      }

      const parentNode = nodesRef.current.find((n) => n.id === detail.parentNodeId);
      const parentWidth =
        parentNode?.measured?.width ?? DEFAULT_COMPONENT_NODE_WIDTH;
      const stageY = detail.anchor.y;
      const startX = detail.anchor.x + parentWidth + ARRANGE_HORIZONTAL_GAP;
      const stepX = STAGE_NODE_FRAME_WIDTH + ARRANGE_HORIZONTAL_GAP;

      const stageNodeIds: Record<string, string> = {};
      const newNodes: Node[] = [];
      const newEdges: Edge[] = [];

      const stageCount = descriptor.stages.length;
      const clusterWidth =
        stageCount > 0
          ? stageCount * STAGE_NODE_FRAME_WIDTH + (stageCount - 1) * ARRANGE_HORIZONTAL_GAP
          : 0;
      const clusterHeight = STAGE_NODE_DEFAULT_HEIGHT + STAGE_NODE_HEADER_HEIGHT;
      const groupNodeId = `stage_group_${flowId}`;
      newNodes.push({
        id: groupNodeId,
        type: 'stageGroup',
        position: {
          x: startX - STAGE_GROUP_PADDING,
          y: stageY - STAGE_GROUP_PADDING,
        },
        data: { flowId } as unknown as Record<string, unknown>,
        style: {
          width: clusterWidth + STAGE_GROUP_PADDING * 2,
          height: clusterHeight + STAGE_GROUP_PADDING * 2,
        },
        draggable: false,
        selectable: false,
        focusable: false,
        zIndex: -1,
      });

      descriptor.stages.forEach((stage, idx) => {
        const stageNodeId = `stage_${flowId}_${stage.id}`;
        stageNodeIds[stage.id] = stageNodeId;
        const data: StageNodeData = {
          flowId,
          descriptorId: descriptor.id,
          stageId: stage.id,
          componentId: stage.componentId,
          label: stage.label,
          synthetic: stage.synthetic,
        };
        newNodes.push({
          id: stageNodeId,
          type: 'stage',
          position: {
            x: startX + idx * stepX,
            y: stageY,
          },
          data: data as unknown as Record<string, unknown>,
        });
      });

      const firstStageId = stageNodeIds[descriptor.stages[0].id];
      if (firstStageId) {
        newEdges.push({
          id: `edge_${detail.parentNodeId}_${firstStageId}`,
          source: detail.parentNodeId,
          target: firstStageId,
          type: 'smoothstep',
          animated: false,
          style: { stroke: '#A855F7', strokeWidth: 1.5 },
        });
      }

      descriptor.defaultEdges.forEach(({ from, to }) => {
        const source = stageNodeIds[from];
        const target = stageNodeIds[to];
        if (!source || !target) return;
        newEdges.push({
          id: `edge_${source}_${target}`,
          source,
          target,
          type: 'smoothstep',
          animated: false,
          style: { stroke: '#A855F7', strokeWidth: 1.5 },
        });
      });

      setNodes((nds) => [...nds, ...newNodes]);
      setEdges((eds) => [...eds, ...newEdges]);

      useFlowMocksStore
        .getState()
        .addFlow(flowId, descriptor.id, stageNodeIds, descriptor.seedMocks);

      toast.success('Decomposed into stages', {
        description: `${descriptor.stages.length} stages added to canvas.`,
      });

      const fitNodeIds = [detail.parentNodeId, ...newNodes.map((n) => n.id)];
      setTimeout(() => {
        fitView({
          nodes: fitNodeIds.map((id) => ({ id })),
          duration: 400,
          padding: 0.15,
        });
      }, ARRANGE_FITVIEW_DELAY);
    };

    window.addEventListener(FLOW_DECOMPOSE_EVENT, handleDecompose as EventListener);
    return () => {
      window.removeEventListener(FLOW_DECOMPOSE_EVENT, handleDecompose as EventListener);
    };
  }, [setNodes, setEdges, fitView]);

  // ---------------------------------------------------------------------------
  // Stage group cleanup: drop the dotted backdrop when its stages are all gone
  // ---------------------------------------------------------------------------
  useEffect(() => {
    const liveFlowIds = new Set<string>();
    for (const n of nodes) {
      if (n.type === 'stage') {
        const flowId = (n.data as { flowId?: string } | undefined)?.flowId;
        if (flowId) liveFlowIds.add(flowId);
      }
    }
    const orphanedGroupIds = nodes
      .filter((n) => {
        if (n.type !== 'stageGroup') return false;
        const flowId = (n.data as { flowId?: string } | undefined)?.flowId;
        return !flowId || !liveFlowIds.has(flowId);
      })
      .map((n) => n.id);
    if (orphanedGroupIds.length > 0) {
      const orphanSet = new Set(orphanedGroupIds);
      setNodes((nds) => nds.filter((n) => !orphanSet.has(n.id)));
    }
  }, [nodes, setNodes]);

  // ---------------------------------------------------------------------------
  // Compute hasChildren + isCollapsed for iteration nodes and filter visible
  // ---------------------------------------------------------------------------
  const { visibleNodes, visibleEdges } = (() => {
    // Build adjacency from current edges
    const childrenMap = new Map<string, string[]>();
    edges.forEach(edge => {
      const existing = childrenMap.get(edge.source) || [];
      existing.push(edge.target);
      childrenMap.set(edge.source, existing);
    });

    // Determine hidden nodes (descendants of collapsed nodes)
    const hiddenSet = new Set<string>();
    const markDescendantsHidden = (parentId: string) => {
      const children = childrenMap.get(parentId) || [];
      for (const childId of children) {
        hiddenSet.add(childId);
        markDescendantsHidden(childId);
      }
    };
    collapsedNodeIds.forEach(nodeId => markDescendantsHidden(nodeId));

    // Annotate iteration nodes with hasChildren + isCollapsed
    const annotatedNodes = nodes
      .filter(n => !hiddenSet.has(n.id))
      .map(n => {
        if (n.type === 'iteration') {
          const children = childrenMap.get(n.id) || [];
          const hasChildren = children.length > 0;
          const isCollapsed = collapsedNodeIds.has(n.id);
          if (hasChildren !== n.data.hasChildren || isCollapsed !== n.data.isCollapsed) {
            return { ...n, data: { ...n.data, hasChildren, isCollapsed } };
          }
        }
        return n;
      });

    const vEdges = edges.filter(e => !hiddenSet.has(e.target) && !hiddenSet.has(e.source));
    return { visibleNodes: annotatedNodes, visibleEdges: vEdges };
  })();

  // Clear all nodes and edges, and delete all iteration files from disk
  const confirmClearAllNodes = useCallback(async () => {
    stopPolling();

    // Best-effort: cancel any active generation process so subsequent runs
    // don't hit "generation already in progress" conflicts after clearing.
    try {
      await playgroundFetch('/playground/api/generate', {
        method: 'DELETE',
      });
    } catch (error) {
      console.error('[Playground] Error cancelling generation during clear:', error);
    }

    try {
      // Fetch all known iteration files from the API, not just ones currently on the canvas
      const response = await playgroundFetch('/playground/api/iterations');
      if (response.ok) {
        const data = (await response.json()) as { iterations?: { filename: string }[] };
        const iterationFilenames = (data.iterations ?? []).map((iter) => iter.filename);

        await Promise.all(
          iterationFilenames.map(async (filename) => {
            try {
              await playgroundFetch('/playground/api/iterations', {
                method: 'DELETE',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ filename, mode: 'cascade' as const }),
              });
            } catch (error) {
              console.error(`Error deleting iteration file ${filename}:`, error);
            }
          }),
        );
      }
    } catch (error) {
      console.error('Error clearing iteration files:', error);
    }

    setNodes([]);
    setEdges([]);
    setKnownIterations([]);
    setCollapsedNodeIds(new Set());
    setCanvasDrawings([]);

    localStorage.removeItem(storageKey);

    setShowClearDialog(false);
  }, [setNodes, setEdges, setKnownIterations, setCollapsedNodeIds, stopPolling, storageKey]);

  // Image upload via toolbar button (reuses same logic as drag-drop)
  const handleImageFileSelect = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;

    const imageFiles = Array.from(files).filter((f) => f.type.startsWith('image/'));
    if (imageFiles.length === 0) return;

    const wrapper = reactFlowWrapper.current;
    if (!wrapper) return;
    const rect = wrapper.getBoundingClientRect();
    const position = screenToFlowPosition({
      x: rect.left + rect.width / 2,
      y: rect.top + rect.height / 2,
    });

    imageFiles.forEach((file, idx) => {
      const reader = new FileReader();
      reader.onload = async () => {
        const base64 = reader.result as string;
        try {
          const res = await playgroundFetch('/playground/api/images', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ imageBase64: base64, originalName: file.name }),
          });
          const data = await res.json();
          if (data.success) {
            const newNode: Node = {
              id: getNodeId(),
              type: 'image',
              position: { x: position.x + idx * 320, y: position.y },
              style: { width: 300, height: 250 },
              data: {
                imagePath: data.path,
                imageUrl: data.url,
                filename: data.filename,
                originalName: file.name,
              },
            };
            setNodes((nds) => nds.concat(newNode));
          }
        } catch (err) {
          console.error('[Playground] Image upload failed:', err);
        }
      };
      reader.readAsDataURL(file);
    });

    // Reset input so the same file can be re-selected
    e.target.value = '';
  }, [screenToFlowPosition, getNodeId, setNodes]);

  // Activate cursor chat (same as pressing C)
  const handleActivateCursorChat = useCallback(() => {
    setActiveTool('select');
    window.dispatchEvent(new CustomEvent('playground:toolbar-activate-chat'));
  }, []);

  const toggleDrawPenKind = useCallback(
    (kind: DrawPenKind) => {
      if (activeTool === 'draw' && drawPenKind === kind) {
        setActiveTool('select');
      } else {
        setDrawPenKind(kind);
        setActiveTool('draw');
      }
    },
    [activeTool, drawPenKind, setDrawPenKind],
  );

  const handleDrawToolButtonClick = useCallback(() => {
    if (activeTool === 'draw') {
      setDrawPenKind(drawPenKind === 'highlight' ? 'pen' : 'highlight');
      return;
    }
    setActiveTool('draw');
  }, [activeTool, drawPenKind, setDrawPenKind]);

  const handleSidebarButtonClick = useCallback(() => {
    onToggleSidebar();
  }, [onToggleSidebar]);

  // Tool shortcuts (T text, Cmd/Ctrl+]/[ z-order, V/P/H/Escape) extracted to hook.
  useCanvasShortcuts({
    activeTool,
    setActiveTool,
    handleZOrder,
    toggleDrawPenKind,
  });

  return (
    <TooltipProvider>
      <div
        ref={reactFlowWrapper}
        className={`w-full h-full${activeTool === 'text' ? ' playground-text-tool' : ''}${activeTool === 'draw' ? ' playground-draw-tool' : ''}`}
        data-draw-kind={activeTool === 'draw' ? drawPenKind : undefined}
      >
        {/* XY Flow reads pane fill from `--xy-background-color`; Tailwind bg-* often loses to `.react-flow` in the cascade. */}
        <ReactFlow
          nodes={visibleNodes}
          edges={[]}
          onNodesChange={handleNodesChange}
          onEdgesChange={onEdgesChange}
          onNodesDelete={onNodesDelete}
          onConnect={onConnect}
          onDragOver={onDragOver}
          onDrop={onDrop}
          onNodeDragStart={onNodeDragStart}
          onNodeDragStop={onNodeDragStop}
          onPaneClick={handlePaneClick}
          onPaneContextMenu={handlePaneContextMenu}
          onNodeContextMenu={handleNodeContextMenu}
          nodeTypes={nodeTypes}
          {...(initialState?.viewport
            ? { defaultViewport: initialState.viewport }
            : { fitView: true })}
          style={{ '--xy-background-color': CANVAS_BACKGROUND_COLOR } as CSSProperties}
          proOptions={{ hideAttribution: true }}
          minZoom={CANVAS_MIN_ZOOM}
          maxZoom={CANVAS_MAX_ZOOM}
          panOnScroll
          zoomOnScroll={false}
          zoomOnPinch
          panOnDrag={[1]}
          panActivationKeyCode={null}
          selectionOnDrag={activeTool === 'select'}
          selectionMode={SelectionMode.Partial}
          nodesDraggable={activeTool !== 'draw'}
          nodesConnectable={false}
          elementsSelectable
          deleteKeyCode={strokeSelection ? null : ['Delete', 'Backspace']}
        >
          {/* <Controls
            className="!bg-white !border-stone-200 !rounded-lg !shadow-sm [&>button]:!bg-white [&>button]:!border-stone-200 [&>button]:!text-stone-600 [&>button:hover]:!bg-stone-50"
          /> */}
        <PlaygroundCanvasDrawLayer strokes={canvasDrawings} wrapperRef={reactFlowWrapper} />
        <Background
          variant={BackgroundVariant.Dots}
          gap={dynamicBg.gap}
          size={dynamicBg.size}
          bgColor={CANVAS_BACKGROUND_COLOR}
          color={BACKGROUND_COLOR}
        />
        <CanvasPresenceBubbles
          bubbles={canvasPresenceBubbles}
          nodes={nodes}
          viewport={viewport}
          getBubblePosition={getCanvasPresenceBubblePosition}
          onBubbleClick={handleCanvasPresenceBubbleClick}
        />
      </ReactFlow>

      {/* Hidden file input for image upload */}
      <input
        ref={imageInputRef}
        type="file"
        accept="image/*"
        multiple
        className="hidden"
        onChange={handleImageFileSelect}
      />

      <CanvasToolbar
        sidebarVisible={sidebarVisible}
        activeTool={activeTool}
        setActiveTool={setActiveTool}
        drawPenKind={drawPenKind}
        cursorChatEnabled={cursorChatEnabled}
        onSidebarButtonClick={handleSidebarButtonClick}
        onDrawToolButtonClick={handleDrawToolButtonClick}
        onImageUpload={() => imageInputRef.current?.click()}
        onActivateCursorChat={handleActivateCursorChat}
      />

      {/* Element selection highlights */}
      <ElementHighlight
        isAltHeld={elementSelection.isAltHeld}
        hoveredElement={elementSelection.hoveredElement}
        hoveredRect={elementSelection.hoveredRect}
        hoveredInfo={elementSelection.hoveredInfo}
        selectedElements={elementSelection.selectedElements}
      />

      {/* Cursor Chat overlay — gated behind the PostHog `playground-cursor-chat`
          flag. When off, CursorChat never mounts, so its useCursorChat hook (and
          the bare 'c' activation keybinding + toolbar-activate-chat listener) is
          not registered. */}
      {cursorChatEnabled && (
        <CursorChat
          isGenerating={isGenerating}
          onSubmit={handleCursorChatSubmit}
          selectedElements={elementSelection.selectedElements}
          onRemoveElement={(idx) => elementSelection.removeElement(idx)}
          onClearElements={elementSelection.clearSelection}
          selectedNodes={nodeSelection.selectedNodes}
          onRemoveNode={nodeSelection.removeNode}
          onClearNodes={nodeSelection.clearNodeSelection}
        />
      )}

      {/* Always-on bottom-center composer. */}
      <DockedChatBar
        isGenerating={isGenerating}
        onSubmit={handleCursorChatSubmit}
        selectedElements={elementSelection.selectedElements}
        onRemoveElement={(idx) => elementSelection.removeElement(idx)}
        onClearElements={elementSelection.clearSelection}
        selectedNodes={nodeSelection.selectedNodes}
        onRemoveNode={nodeSelection.removeNode}
        onClearNodes={nodeSelection.clearNodeSelection}
      />

      {/* Clear canvas confirmation dialog */}
      <AlertDialog open={showClearDialog} onOpenChange={setShowClearDialog}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Clear everything?</AlertDialogTitle>
            <AlertDialogDescription>
              This will remove all components and variations from the canvas and permanently delete all generated variation files. This cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={confirmClearAllNodes}
              className="bg-red-600 hover:bg-red-700 focus:ring-red-600"
            >
              Clear canvas
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Right-click context menu */}
      <CanvasContextMenu
        contextMenu={contextMenu}
        hasSelectedNode={nodes.some((n) => n.selected)}
        onClose={() => setContextMenu(null)}
        onCreateDesignAt={(x, y) => void handleCreateHtmlPageAt(x, y)}
        onCreatePage={(screenX, screenY) => {
          setCreatePageDialog({ screenX, screenY });
          setContextMenu(null);
          setNewPageDescription('');
          setCreatePageError('');
        }}
        onOrganize={() => {
          autoArrangeNodes(true);
          setContextMenu(null);
        }}
        onZOrder={(op) => {
          handleZOrder(op);
          setContextMenu(null);
        }}
      />

      {/* Create new page dialog */}
      <CreatePageDialog
        createPageDialog={createPageDialog}
        setCreatePageDialog={setCreatePageDialog}
        newPageDescription={newPageDescription}
        setNewPageDescription={setNewPageDescription}
        createPageError={createPageError}
        setCreatePageError={setCreatePageError}
        creatingPage={creatingPage}
        newPageInputRef={newPageInputRef}
        handleCreatePage={handleCreatePage}
      />

      {/* Delete iteration with children - cascade / reparent dialog */}
      <AlertDialog open={!!deleteDialogNode} onOpenChange={(open) => { if (!open) setDeleteDialogNode(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete variation with children?</AlertDialogTitle>
            <AlertDialogDescription>
              <strong>{deleteDialogNode?.data.filename as string}</strong> has child variations. What would you like to do?
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter className="flex-col sm:flex-row gap-2">
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => handleDeleteWithMode('reparent')}
              className="bg-blue-600 hover:bg-blue-700 focus:ring-blue-600"
            >
              Keep children
            </AlertDialogAction>
            <AlertDialogAction
              onClick={() => handleDeleteWithMode('cascade')}
              className="bg-red-600 hover:bg-red-700 focus:ring-red-600"
            >
              Delete all
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Confirm before Edit mode mutates a real project source file in place */}
      <AlertDialog
        open={!!sourceEditPrompt}
        onOpenChange={(open) => {
          if (!open) resolveSourceEdit(false);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Edit your project source?</AlertDialogTitle>
            <AlertDialogDescription>
              Edit mode will modify this file in your project, in place. This changes your
              real source code — there is no undo (revert with git if needed).
            </AlertDialogDescription>
          </AlertDialogHeader>
          <div className="rounded-lg bg-stone-100 px-3 py-2 font-mono text-xs break-all text-stone-700">
            {sourceEditPrompt?.filePath}
          </div>
          <label className="flex cursor-pointer items-center gap-2 text-sm text-stone-600 select-none">
            <input
              type="checkbox"
              checked={alwaysAllowSourceEdits}
              onChange={(e) => setAlwaysAllowSourceEdits(e.target.checked)}
              className="h-4 w-4 rounded border-stone-300 accent-stone-800"
            />
            Always allow edits to source files (don&apos;t ask again)
          </label>
          <AlertDialogFooter>
            <AlertDialogCancel onClick={() => resolveSourceEdit(false)}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => resolveSourceEdit(true)}
              className="bg-stone-800 hover:bg-stone-900 focus:ring-stone-800"
            >
              Continue &amp; edit
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Flow-mode UI: mock data editor + simulator modal + adopt diff modal */}
      <MockDataPanel />
      <FlowSimulator />
      <FlowAdoptModal />
    </div>
    </TooltipProvider>
  );
}
