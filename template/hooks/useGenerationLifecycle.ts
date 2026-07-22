import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
} from 'react';
import type { Node, Edge } from '@xyflow/react';
import { toast } from 'sonner';
import { playgroundFetch, playgroundEventSource } from '../lib/playground-fetch';
import { getIterationKeysOnCanvas, type GenerationInfo } from '../lib/canvas-persistence';
import type { CanvasState } from '../lib/canvas-persistence';
import { resolveRegistryItem, registryIdToPascalCase } from '../registry';
import { isCursorAuthError } from '../lib/cursor-auth-client';
import { showCursorAuthToast } from '../lib/cursor-auth-toast';
import {
  GENERATION_START_EVENT,
  GENERATION_COMPLETE_EVENT,
  GENERATION_ERROR_EVENT,
  GENERATION_AGENT_PREVIEW_EVENT,
  ITERATION_PROMPT_COPIED_EVENT,
  ITERATION_FETCH_EVENT,
  POLL_INTERVAL,
  POLL_DURATION,
  ARRANGE_HORIZONTAL_GAP,
  DEFAULT_ITERATION_NODE_WIDTH,
  DEFAULT_ITERATION_NODE_HEIGHT,
  DEFAULT_COMPONENT_NODE_WIDTH,
  DEFAULT_COMPONENT_NODE_HEIGHT,
  ITERATION_EDGE_STYLE,
  SKELETON_EDGE_STYLE,
  POST_GENERATION_SCAN_DELAY,
  JSX_ID_PREFIX,
  JSX_COMPONENT_ADDED_EVENT,
  DRAG_GHOST_GAP,
  type GenerationStartPayload,
  type GenerationCompletePayload,
  type GenerationErrorPayload,
  type GenerationAgentPreviewPayload,
  type JsxComponentInfo,
} from '../lib/constants';

/** Poll interval while a generation is active (SSE fallback). */
const GENERATION_POLL_INTERVAL_MS = 4000;

function isInExpectedBatch(iterationNumber: number, info: GenerationInfo | null | undefined): boolean {
  if (info?.startNumber == null || !info.iterationCount) return true;
  const end = info.startNumber + info.iterationCount - 1;
  return iterationNumber >= info.startNumber && iterationNumber <= end;
}

/**
 * The exact filenames a react-mode batch is expected to write, derived the same
 * way the prompt generator names them: `<PascalCase(componentId)>.iteration-N`.
 * Returns undefined for html/jsx (different keying) and for components that
 * don't resolve in the registry (freeform / from-scratch), where we can't
 * predict the agent-chosen name and fall back to the iteration-number window.
 */
function computeExpectedFilenames(
  componentId: string,
  renderMode: 'react' | 'html' | 'jsx' | undefined,
  startNumber: number,
  count: number,
): string[] | undefined {
  if (renderMode && renderMode !== 'react') return undefined;
  if (!componentId || !resolveRegistryItem(componentId)) return undefined;
  const base = registryIdToPascalCase(componentId);
  const out: string[] = [];
  for (let n = startNumber; n < startNumber + count; n += 1) {
    out.push(`${base}.iteration-${n}.tsx`);
  }
  return out;
}

/**
 * Whether a scanned iteration file belongs to this generation's batch. Prefers
 * exact expected-filename membership; only falls back to the number window
 * (freeform) when no expected filenames were predicted.
 */
function iterationMatchesBatch(
  iter: { filename: string; iterationNumber: number },
  info: GenerationInfo,
): boolean {
  if (info.expectedFilenames && info.expectedFilenames.length > 0) {
    return info.expectedFilenames.includes(iter.filename);
  }
  return isInExpectedBatch(iter.iterationNumber, info);
}

/** Map a file iteration number to its skeleton node id (slot = number - startNumber). */
function getSkeletonIdForFileIteration(
  info: GenerationInfo,
  fileIterationNumber: number,
  currentNodes: Node[],
): string | undefined {
  const start = info.startNumber ?? 1;
  const slotIndex = fileIterationNumber - start;
  if (slotIndex < 0 || slotIndex >= info.skeletonNodeIds.length) return undefined;
  const skeletonId = info.skeletonNodeIds[slotIndex];
  return currentNodes.some((n) => n.id === skeletonId) ? skeletonId : undefined;
}

function resolveIterationPosition(
  info: GenerationInfo,
  fileIterationNumber: number,
  currentNodes: Node[],
  skeletonsToRemove: string[],
  sourceNode: Node | undefined,
  fallbackPosition?: { x: number; y: number },
): { x: number; y: number } {
  const skeletonId = getSkeletonIdForFileIteration(info, fileIterationNumber, currentNodes);
  if (skeletonId) {
    const skeletonNode = currentNodes.find((n) => n.id === skeletonId);
    if (skeletonNode) {
      skeletonsToRemove.push(skeletonId);
      return { ...skeletonNode.position };
    }
  }
  if (sourceNode) {
    const srcW =
      sourceNode.measured?.width ??
      (sourceNode.type === 'component' ? DEFAULT_COMPONENT_NODE_WIDTH : DEFAULT_ITERATION_NODE_WIDTH);
    return {
      x: sourceNode.position.x + srcW + ARRANGE_HORIZONTAL_GAP,
      y: sourceNode.position.y,
    };
  }
  return fallbackPosition ?? { x: 400, y: 200 };
}

function countBatchIterationNodes(nodes: Node[], info: GenerationInfo): number {
  // Prefer counting by the exact expected filenames so another component's
  // iterations sharing the same numbers are never miscounted as "created".
  if (info.expectedFilenames && info.expectedFilenames.length > 0) {
    const expected = new Set(info.expectedFilenames);
    return nodes.filter(
      (n) =>
        n.type === 'iteration' &&
        typeof n.data.filename === 'string' &&
        expected.has(n.data.filename as string),
    ).length;
  }
  if (info.startNumber == null || !info.iterationCount) return 0;
  const start = info.startNumber;
  const end = start + info.iterationCount - 1;
  return nodes.filter((n) => {
    if (n.type !== 'iteration') return false;
    const num = n.data.iterationNumber as number;
    return num >= start && num <= end;
  }).length;
}

interface IterationFile {
  filename: string;
  componentName: string;
  iterationNumber: number;
  parentId: string;
  description: string;
  sourceIteration: string | null;
}

/**
 * Component-scope values threaded from PlaygroundCanvas into the generation
 * lifecycle. Only React state/refs/setters and component-local callbacks are
 * passed here; all module-level helpers are defined/imported in this file.
 */
export interface UseGenerationLifecycleArgs {
  initialState: CanvasState | null;

  // React Flow state setters
  setNodes: Dispatch<SetStateAction<Node[]>>;
  setEdges: Dispatch<SetStateAction<Edge[]>>;

  // Known-iteration bookkeeping
  setKnownIterations: Dispatch<SetStateAction<string[]>>;

  // Generation UI state + refs
  isGenerating: boolean;
  setIsGenerating: Dispatch<SetStateAction<boolean>>;
  isGeneratingRef: MutableRefObject<boolean>;
  generationInfo: GenerationInfo | null;
  setGenerationInfo: Dispatch<SetStateAction<GenerationInfo | null>>;
  generationInfoRef: MutableRefObject<GenerationInfo | null>;
  generationStartedAtMsRef: MutableRefObject<number>;
  inactiveStatusStreakRef: MutableRefObject<number>;

  // Scan/poll refs
  nodesRef: MutableRefObject<Node[]>;
  knownIterationsRef: MutableRefObject<string[]>;
  scanContextOverrideRef: MutableRefObject<GenerationInfo | null | undefined>;
  generationPollIntervalRef: MutableRefObject<NodeJS.Timeout | null>;
  scanLockRef: MutableRefObject<boolean>;
  scanQueuedRef: MutableRefObject<boolean>;
  pollTimeoutRef: MutableRefObject<NodeJS.Timeout | null>;
  pollIntervalRef: MutableRefObject<NodeJS.Timeout | null>;
  generationEventSourceRef: MutableRefObject<EventSource | null>;

  // Callbacks/values
  getNodeId: () => string;
  fitView: (options?: {
    nodes?: { id: string }[];
    duration?: number;
    padding?: number;
  }) => void;
}

export function useGenerationLifecycle(args: UseGenerationLifecycleArgs) {
  const {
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
  } = args;

  const [isScanning, setIsScanning] = useState(false);
  const [isPolling, setIsPolling] = useState(false);
  const [lastGenerationDuration, setLastGenerationDuration] = useState<string | null>(null);
  const [elapsedTime, setElapsedTime] = useState<string>('0m:00s');

  // SSE reconnect bookkeeping — keeps the progressive/agent-preview stream alive
  // through a transient blip instead of giving up on the first error. The 4s
  // poll below remains the correctness backstop, so retries are few and quiet.
  const sseRetryRef = useRef(0);
  const sseDoneRef = useRef(false);
  const startEsRef = useRef<() => void>(() => {});
  const MAX_SSE_RETRIES = 3;

  // Stall detection — a long run with zero progress (no new iterations, no agent
  // text) is indistinguishable from a hung one. Track the last progress signal
  // so we can surface a one-time "still working" notice instead of a silent
  // spinner. Any iteration landing or streamed token counts as progress.
  const [isStalled, setIsStalled] = useState(false);
  const lastProgressAtRef = useRef(0);
  const stallNotifiedRef = useRef(false);
  const prevKnownCountRef = useRef(0);
  const STALL_MS = 60_000;
  const markProgress = useCallback(() => {
    lastProgressAtRef.current = Date.now();
    stallNotifiedRef.current = false;
    setIsStalled(false);
  }, []);

  // Running timer during generation + safety timeout for orphaned skeletons
  useEffect(() => {
    if (!isGenerating || !generationInfo?.startTime) {
      return;
    }

    // Seed the stall clock at generation start so silence is measured from here.
    lastProgressAtRef.current = Date.now();
    stallNotifiedRef.current = false;
    prevKnownCountRef.current = knownIterationsRef.current.length;
    setIsStalled(false);

    // Update elapsed time + stall detection every second
    const updateElapsed = () => {
      const now = Date.now();
      const durationMs = now - generationInfo.startTime;
      const totalSeconds = Math.floor(durationMs / 1000);
      const minutes = Math.floor(totalSeconds / 60);
      const seconds = totalSeconds % 60;
      setElapsedTime(`${minutes}m:${seconds.toString().padStart(2, '0')}s`);

      // Progress = a new iteration landed since last tick (agent-preview tokens
      // update lastProgressAtRef directly in the SSE handler).
      if (knownIterationsRef.current.length > prevKnownCountRef.current) {
        prevKnownCountRef.current = knownIterationsRef.current.length;
        lastProgressAtRef.current = now;
        stallNotifiedRef.current = false;
        setIsStalled(false);
      } else if (now - lastProgressAtRef.current > STALL_MS && !stallNotifiedRef.current) {
        stallNotifiedRef.current = true;
        setIsStalled(true);
        toast.info('Still working — no new results in a while. You can cancel from the toolbar.', {
          duration: 6000,
        });
      }
    };

    // Initial update
    updateElapsed();

    // Update every second
    const intervalId = setInterval(updateElapsed, 1000);

    // Safety: auto-clean skeleton nodes after 10 minutes if generation hangs
    const safetyTimeout = setTimeout(() => {
      const info = generationInfoRef.current;
      if (info) {
        setNodes(nds => nds.filter(n => !info.skeletonNodeIds.includes(n.id)));
        setEdges(eds => eds.filter(e => !info.skeletonNodeIds.some(sid => e.target === sid)));
      }
      setIsGenerating(false);
      setGenerationInfo(null);

    }, 10 * 60 * 1000);

    return () => {
      clearInterval(intervalId);
      clearTimeout(safetyTimeout);
    };
  }, [isGenerating, generationInfo?.startTime, setNodes, setEdges]);

  // Reconcile UI loading state with backend generation status in case events are missed
  useEffect(() => {
    if (!isGenerating) return;

    let cancelled = false;
    const STARTUP_GRACE_MS = 2000;
    const REQUIRED_INACTIVE_POLLS = 2;

    const pollStatus = async () => {
      if (cancelled) return;

      try {
        const response = await playgroundFetch('/playground/api/generate?action=status');
        if (!response.ok) return;

        const data = (await response.json()) as {
          success: boolean;
          isGenerating: boolean;
          hasProcess: boolean;
          lockfilePresent?: boolean;
          lockPid?: number | null;
          lockPidAlive?: boolean;
          generationActive?: boolean;
        };

        const generationActive = data.generationActive ?? data.isGenerating;
        if (generationActive) {
          inactiveStatusStreakRef.current = 0;
        } else if (generationInfoRef.current) {
          const now = Date.now();
          const generationStartedAt = generationStartedAtMsRef.current || generationInfoRef.current.startTime;
          const stillInStartupGrace = now - generationStartedAt < STARTUP_GRACE_MS;
          if (!stillInStartupGrace) {
            inactiveStatusStreakRef.current += 1;
          }
        }

        // If backend confirms generation is inactive for consecutive polls,
        // force-complete to clear any lingering skeletons.
        if (
          inactiveStatusStreakRef.current >= REQUIRED_INACTIVE_POLLS &&
          generationInfoRef.current
        ) {
          const info = generationInfoRef.current;
          window.dispatchEvent(
            new CustomEvent<GenerationCompletePayload>(GENERATION_COMPLETE_EVENT, {
              detail: {
                componentId: info.componentId,
                parentNodeId: info.parentNodeId,
                output: '',
              },
            }),
          );
          inactiveStatusStreakRef.current = 0;
          return;
        }
      } catch {
        // Best-effort reconciliation only; ignore polling errors.
      }

      // Continue polling while the UI still believes generation is active.
      if (!cancelled && isGenerating) {
        setTimeout(pollStatus, 5000);
      }
    };

    pollStatus();

    return () => {
      cancelled = true;
    };
  }, [isGenerating]);

  const findParentNode = useCallback((componentName: string, parentId?: string): Node | undefined => {
    // Convert component name to possible registry IDs
    const possibleIds = [
      componentName.replace(/([A-Z])/g, '-$1').toLowerCase().replace(/^-/, ''),
      componentName.toLowerCase(),
      `${componentName.replace(/([A-Z])/g, '-$1').toLowerCase().replace(/^-/, '')}-expanded`,
      `${componentName.replace(/([A-Z])/g, '-$1').toLowerCase().replace(/^-/, '')}-minimal`,
    ];

    // Add parentId if provided
    if (parentId) {
      possibleIds.push(parentId);
    }

    return nodesRef.current.find(node => {
      if (node.type !== 'component') return false;
      const componentId = node.data.componentId as string | undefined;
      if (!componentId) return false;
      // Check exact match first, then includes
      return possibleIds.some(id => componentId === id || componentId.includes(id));
    });
  }, []);

  // Find an iteration node by its filename (for tree-aware connections)
  const findIterationNodeByFilename = useCallback((filename: string): Node | undefined => {
    return nodesRef.current.find(
      (n) => (n.type === 'iteration') && (n.data.filename as string) === filename,
    );
  }, []);

  // Calculate position for iteration node
  const calculateIterationPosition = useCallback((parentNode: Node, iterationNumber: number, _totalIterations: number): { x: number; y: number } => {
    const parentX = parentNode.position.x;
    const parentY = parentNode.position.y;
    const parentW = parentNode.measured?.width ?? (parentNode.type === 'component' ? DEFAULT_COMPONENT_NODE_WIDTH : DEFAULT_ITERATION_NODE_WIDTH);

    // Find existing child nodes (iterations + skeletons) of this parent
    const existingChildren = nodesRef.current.filter(
      n =>
        (n.type === 'iteration' || n.type === 'skeleton') &&
        n.data.parentNodeId === parentNode.id
    );

    // Place to the right of the parent, or after the rightmost existing child
    let startX: number;
    if (existingChildren.length > 0) {
      const rightmostEdge = Math.max(
        ...existingChildren.map(n => {
          const w = n.measured?.width ?? DEFAULT_ITERATION_NODE_WIDTH;
          return n.position.x + w;
        })
      );
      startX = rightmostEdge + ARRANGE_HORIZONTAL_GAP;
    } else {
      startX = parentX + parentW + ARRANGE_HORIZONTAL_GAP;
    }

    // Use actual parent width + gap so large nodes don't overlap
    const stepW = parentW + ARRANGE_HORIZONTAL_GAP;

    return {
      x: startX + (iterationNumber - 1) * stepW,
      y: parentY,
    };
  }, []);

  // Handle iteration deletion callback
  const handleIterationDelete = useCallback((filename: string) => {
    setKnownIterations(prev => prev.filter(f => f !== filename));
  }, []);

  // Handle iteration adoption — IterationNode now owns the full adoption flow
  // (agent execution, toasts, presence bubbles). This callback is kept for
  // any canvas-level bookkeeping needed after a successful adoption.
  const handleIterationAdopt = useCallback((_filename: string, _componentName: string) => {
    // No-op: IterationNode handles everything via events + API calls
  }, []);

  // Stop polling - defined first so it can be referenced
  const stopPolling = useCallback(() => {
    setIsPolling(false);
    if (pollIntervalRef.current) {
      clearInterval(pollIntervalRef.current);
      pollIntervalRef.current = null;
    }
    if (pollTimeoutRef.current) {
      clearTimeout(pollTimeoutRef.current);
      pollTimeoutRef.current = null;
    }
  }, []);

  // Reset the poll timeout (extends watching duration)
  const resetPollTimeout = useCallback(() => {
    if (pollTimeoutRef.current) {
      clearTimeout(pollTimeoutRef.current);
    }
    pollTimeoutRef.current = setTimeout(() => {
      stopPolling();
    }, POLL_DURATION);
  }, [stopPolling]);

  // Scan for iterations (single check) -- tree-aware: connects to parent iteration or component
  // During active generation, progressively replaces skeleton nodes with real iteration nodes.
  const scanForIterations = useCallback(async (
    resetTimeoutOnFind = false,
    scanContext?: GenerationInfo | null,
  ) => {
    if (scanLockRef.current) {
      scanQueuedRef.current = true;
      if (scanContext !== undefined) {
        scanContextOverrideRef.current = scanContext;
      }
      return;
    }
    scanLockRef.current = true;
    setIsScanning(true);
    try {
      const info = scanContext !== undefined ? scanContext : generationInfoRef.current;
      const canvasIterationKeys = getIterationKeysOnCanvas(nodesRef.current);

      // ------------------------------------------------------------------
      // HTML iteration scanning (when active generation is for HTML)
      // ------------------------------------------------------------------
      if (info?.renderMode === 'html' && info.htmlFolder) {
        const htmlFolder = info.htmlFolder;
        try {
          const htmlResponse = await playgroundFetch('/playground/api/html-pages');
          if (htmlResponse.ok) {
            const { pages } = await htmlResponse.json() as { pages: { folder: string; iterations: { folder: string; number: number }[] }[] };
            const page = pages.find((p: { folder: string }) => p.folder === htmlFolder);
            if (page) {
              const currentNodes = nodesRef.current;
              const existingHtmlKeys = canvasIterationKeys;

              let newHtmlIterations = page.iterations.filter(
                (iter: { folder: string; number: number }) =>
                  !existingHtmlKeys.has(`${htmlFolder}/${iter.folder}`),
              );
              if (info.startNumber != null && info.iterationCount) {
                newHtmlIterations = newHtmlIterations.filter((iter) =>
                  isInExpectedBatch(iter.number, info),
                );
              }

              if (newHtmlIterations.length > 0) {
                const skeletonsToRemove: string[] = [];
                const newNodes: Node[] = [];
                const newEdges: Edge[] = [];
                const newKnownFilenames: string[] = [];

                newHtmlIterations.sort((a: { number: number }, b: { number: number }) => a.number - b.number);

                for (const iter of newHtmlIterations) {
                  const sourceNodeId = info.parentNodeId
                    ? (currentNodes.find(n => n.id === info.parentNodeId)?.id || undefined)
                    : undefined;
                  const sourceNode = sourceNodeId
                    ? (currentNodes.find(n => n.id === sourceNodeId) || newNodes.find(n => n.id === sourceNodeId))
                    : undefined;

                  const position = resolveIterationPosition(
                    info,
                    iter.number,
                    currentNodes,
                    skeletonsToRemove,
                    sourceNode,
                    info.skeletonPositions?.[0],
                  );

                  const nodeId = getNodeId();
                  const parentSize = (sourceNode?.data?.size as string | undefined) as import('../lib/constants').ComponentSize | undefined;

                  newNodes.push({
                    id: nodeId,
                    type: 'iteration',
                    position,
                    data: {
                      componentName: htmlFolder,
                      iterationNumber: iter.number,
                      filename: `${htmlFolder}/iteration-${iter.number}`,
                      description: '',
                      parentNodeId: sourceNodeId || undefined,
                      parentSize,
                      renderMode: 'html',
                      htmlFolder,
                      htmlIterationFolder: iter.folder,
                      onDelete: handleIterationDelete,
                      onAdopt: handleIterationAdopt,
                    },
                  });

                  if (sourceNodeId) {
                    newEdges.push({
                      id: `edge_${sourceNodeId}_${nodeId}`,
                      source: sourceNodeId,
                      target: nodeId,
                      type: 'smoothstep',
                      animated: false,
                      style: ITERATION_EDGE_STYLE,
                    });
                  }

                  newKnownFilenames.push(`${htmlFolder}/${iter.folder}`);
                }

                if (newNodes.length > 0) {
                  const skeletonSet = new Set(skeletonsToRemove);
                  setNodes(nds => [
                    ...nds.filter(n => !skeletonSet.has(n.id)),
                    ...newNodes,
                  ]);
                  setEdges(eds => [
                    ...eds.filter(e => !skeletonSet.has(e.target)),
                    ...newEdges,
                  ]);
                  knownIterationsRef.current = [...knownIterationsRef.current, ...newKnownFilenames];
                  setKnownIterations(prev => [...prev, ...newKnownFilenames]);
                  if (resetTimeoutOnFind) resetPollTimeout();
                }
              }
            }
          }
        } catch (error) {
          console.error('Error scanning HTML iterations:', error);
        }
        // For HTML generations, skip the React iteration scan
        return;
      }

      // ------------------------------------------------------------------
      // JSX on-canvas iteration scanning (canvas-components/frame-*.iteration-*.tsx)
      // ------------------------------------------------------------------
      if (info?.renderMode === 'jsx' && info.jsxFile) {
        const baseFilename = info.jsxFile.replace(/\.iteration-\d+\.tsx$/, '.tsx');
        try {
          const jsxResponse = await playgroundFetch('/playground/api/oncanvas-components');
          if (jsxResponse.ok) {
            const { components } = await jsxResponse.json() as { components: JsxComponentInfo[] };
            const comp = components.find(c => c.filename === baseFilename);
            if (comp && comp.iterations.length > 0) {
              const currentNodes = nodesRef.current;
              const existingJsxKeys = canvasIterationKeys;

              let newJsxIterations = comp.iterations.filter(
                (it) => !existingJsxKeys.has(it.filename),
              );
              if (info.startNumber != null && info.iterationCount) {
                newJsxIterations = newJsxIterations.filter((it) =>
                  isInExpectedBatch(it.iterationNumber, info),
                );
              }

              if (newJsxIterations.length > 0) {
                const skeletonsToRemove: string[] = [];
                const newNodes: Node[] = [];
                const newEdges: Edge[] = [];
                const newKnownFilenames: string[] = [];

                newJsxIterations.sort((a, b) => a.iterationNumber - b.iterationNumber);

                for (const it of newJsxIterations) {
                  const sourceNodeId = info.parentNodeId
                    ? (currentNodes.find(n => n.id === info.parentNodeId)?.id || undefined)
                    : undefined;
                  const sourceNode = sourceNodeId
                    ? (currentNodes.find(n => n.id === sourceNodeId) || newNodes.find(n => n.id === sourceNodeId))
                    : undefined;

                  const position = resolveIterationPosition(
                    info,
                    it.iterationNumber,
                    currentNodes,
                    skeletonsToRemove,
                    sourceNode,
                    info.skeletonPositions?.[0],
                  );

                  const nodeId = getNodeId();
                  const parentSize = (sourceNode?.data?.size as string | undefined) as import('../lib/constants').ComponentSize | undefined;
                  const registryId =
                    (sourceNode?.data?.componentId as string | undefined) ??
                    `${JSX_ID_PREFIX}${comp.label}`;

                  newNodes.push({
                    id: nodeId,
                    type: 'iteration',
                    position,
                    data: {
                      componentName: comp.label,
                      iterationNumber: it.iterationNumber,
                      filename: it.filename,
                      description: '',
                      parentNodeId: sourceNodeId || undefined,
                      parentSize,
                      registryId,
                      renderMode: 'jsx',
                      jsxFile: it.filename,
                      onDelete: handleIterationDelete,
                      onAdopt: handleIterationAdopt,
                    },
                  });

                  if (sourceNodeId) {
                    newEdges.push({
                      id: `edge_${sourceNodeId}_${nodeId}`,
                      source: sourceNodeId,
                      target: nodeId,
                      type: 'smoothstep',
                      animated: false,
                      style: ITERATION_EDGE_STYLE,
                    });
                  }

                  newKnownFilenames.push(it.filename);
                }

                if (newNodes.length > 0) {
                  const skeletonSet = new Set(skeletonsToRemove);
                  setNodes(nds => [
                    ...nds.filter(n => !skeletonSet.has(n.id)),
                    ...newNodes,
                  ]);
                  setEdges(eds => [
                    ...eds.filter(e => !skeletonSet.has(e.target)),
                    ...newEdges,
                  ]);
                  knownIterationsRef.current = [...knownIterationsRef.current, ...newKnownFilenames];
                  setKnownIterations(prev => [...prev, ...newKnownFilenames]);
                  if (resetTimeoutOnFind) resetPollTimeout();
                }
              }
            }
          }
        } catch (error) {
          console.error('Error scanning JSX iterations:', error);
        }
        return;
      }

      // ------------------------------------------------------------------
      // React iteration scanning
      // ------------------------------------------------------------------
      const response = await playgroundFetch('/playground/api/iterations');
      if (!response.ok) {
        console.error('[Playground] Failed to fetch iterations:', response.status);
        return;
      }

      const { iterations } = await response.json() as { iterations: IterationFile[] };

      const currentNodes = nodesRef.current;
      const existingFilenames = getIterationKeysOnCanvas(currentNodes);

      let newIterations = iterations.filter(
        (iter: IterationFile) => !existingFilenames.has(iter.filename),
      );
      if (info?.startNumber != null && info.iterationCount) {
        newIterations = newIterations.filter((iter) => iterationMatchesBatch(iter, info));
      }

      if (newIterations.length === 0) {
        return;
      }

      const skeletonsToRemove: string[] = [];

      // Create nodes and edges for new iterations (tree-aware)
      const newNodes: Node[] = [];
      const newEdges: Edge[] = [];
      const newKnownFilenames: string[] = [];

      // We may need to look up newly added nodes too (for chaining within one scan)
      const pendingNodesByFilename = new Map<string, string>(); // filename -> nodeId

      // Sort new iterations by number so they map to skeleton positions in order
      newIterations.sort((a, b) => a.iterationNumber - b.iterationNumber);

      for (const iter of newIterations) {
        let sourceNodeId: string | undefined;

        // Tree-aware: if sourceIteration exists, connect to the parent iteration node
        if (iter.sourceIteration) {
          // First check existing nodes
          const sourceIterNode = findIterationNodeByFilename(iter.sourceIteration);
          if (sourceIterNode) {
            sourceNodeId = sourceIterNode.id;
          } else {
            // Check if it was just added in this batch
            sourceNodeId = pendingNodesByFilename.get(iter.sourceIteration);
          }
        }

        // Fallback: connect to the component node
        if (!sourceNodeId) {
          const parentNode = findParentNode(iter.componentName, iter.parentId);
          if (parentNode) {
            sourceNodeId = parentNode.id;
          }
        }

        // Position: during active generation, use the next skeleton's position;
        // otherwise fall back to source node offset or default.
        const sourceNode = sourceNodeId
          ? (nodesRef.current.find(n => n.id === sourceNodeId) || newNodes.find(n => n.id === sourceNodeId))
          : undefined;

        let position: { x: number; y: number };

        if (info && info.skeletonNodeIds.length > 0) {
          position = resolveIterationPosition(
            info,
            iter.iterationNumber,
            currentNodes,
            skeletonsToRemove,
            sourceNode,
            info.skeletonPositions?.[0],
          );
        } else if (sourceNode) {
          const srcW = sourceNode.measured?.width ?? (sourceNode.type === 'component' ? DEFAULT_COMPONENT_NODE_WIDTH : DEFAULT_ITERATION_NODE_WIDTH);
          position = { x: sourceNode.position.x + srcW + ARRANGE_HORIZONTAL_GAP, y: sourceNode.position.y };
        } else {
          // Orphan iteration (e.g. freeform generation) — use skeleton position if available
          const skeletonPos = info?.skeletonPositions?.[0];
          position = skeletonPos ?? { x: 400, y: 200 };
        }

        const nodeId = getNodeId();
        pendingNodesByFilename.set(iter.filename, nodeId);

        const parentSize = (sourceNode?.data?.size as string | undefined) as import('../lib/constants').ComponentSize | undefined;

        // Inherit the registry ID from the parent node so we never have to
        // guess it from the component name in the iteration file comment.
        // ComponentNode stores it as `componentId`; IterationNode stores it as `registryId`.
        const inheritedRegistryId =
          (sourceNode?.data?.componentId as string | undefined) ??
          (sourceNode?.data?.registryId as string | undefined);

        newNodes.push({
          id: nodeId,
          type: 'iteration',
          position,
          data: {
            componentName: iter.componentName,
            iterationNumber: iter.iterationNumber,
            filename: iter.filename,
            description: iter.description,
            parentNodeId: sourceNodeId || undefined,
            parentSize,
            registryId: inheritedRegistryId,
            onDelete: handleIterationDelete,
            onAdopt: handleIterationAdopt,
          },
        });

        // Only create edges when there's a valid source node
        if (sourceNodeId) {
          newEdges.push({
            id: `edge_${sourceNodeId}_${nodeId}`,
            source: sourceNodeId,
            target: nodeId,
            type: 'smoothstep',
            animated: false,
            style: ITERATION_EDGE_STYLE,
          });
        }

        newKnownFilenames.push(iter.filename);
      }

      if (newNodes.length > 0) {
        const skeletonSet = new Set(skeletonsToRemove);
        // Add new real nodes and remove replaced skeletons in a single update
        setNodes(nds => [
          ...nds.filter(n => !skeletonSet.has(n.id)),
          ...newNodes,
        ]);
        setEdges(eds => [
          ...eds.filter(e => !skeletonSet.has(e.target)),
          ...newEdges,
        ]);
        knownIterationsRef.current = [...knownIterationsRef.current, ...newKnownFilenames];
        setKnownIterations(prev => [...prev, ...newKnownFilenames]);

        if (resetTimeoutOnFind) {
          resetPollTimeout();
        }
      }
    } catch (error) {
      console.error('Error scanning iterations:', error);
    } finally {
      scanLockRef.current = false;
      setIsScanning(false);
      if (scanQueuedRef.current) {
        scanQueuedRef.current = false;
        const queuedContext = scanContextOverrideRef.current;
        scanContextOverrideRef.current = undefined;
        scanForIterations(resetTimeoutOnFind, queuedContext);
      }
    }
  }, [findParentNode, findIterationNodeByFilename, getNodeId, handleIterationDelete, handleIterationAdopt, setNodes, setEdges, resetPollTimeout]);

  // Start temporary polling (after prompt copy)
  const startPolling = useCallback(() => {
    if (isPolling) return;

    setIsPolling(true);

    // Poll immediately
    scanForIterations(true);

    // Set up interval - pass true to reset timeout on find
    pollIntervalRef.current = setInterval(() => {
      scanForIterations(true);
    }, POLL_INTERVAL);

    // Stop polling after duration
    pollTimeoutRef.current = setTimeout(() => {
      stopPolling();
    }, POLL_DURATION);
  }, [isPolling, scanForIterations, stopPolling]);

  // Listen for prompt copied event to start polling
  useEffect(() => {
    const handlePromptCopied = () => {
      startPolling();
    };

    const handleFetchRequest = () => {
      // Manual fetch - scan immediately and reset timeout if polling
      scanForIterations(true);
    };

    window.addEventListener(ITERATION_PROMPT_COPIED_EVENT, handlePromptCopied);
    window.addEventListener(ITERATION_FETCH_EVENT, handleFetchRequest);
    return () => {
      window.removeEventListener(ITERATION_PROMPT_COPIED_EVENT, handlePromptCopied);
      window.removeEventListener(ITERATION_FETCH_EVENT, handleFetchRequest);
      stopPolling();
    };
  }, [startPolling, stopPolling, scanForIterations]);

  // Initial scan on mount (once)
  useEffect(() => {
    scanForIterations(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []); // Empty deps = run once on mount

  // Poll for iterations while generation is active (SSE fallback)
  useEffect(() => {
    if (!isGenerating) {
      if (generationPollIntervalRef.current) {
        clearInterval(generationPollIntervalRef.current);
        generationPollIntervalRef.current = null;
      }
      return;
    }

    generationPollIntervalRef.current = setInterval(() => {
      const ctx = generationInfoRef.current;
      if (ctx) {
        scanForIterations(false, ctx);
      }
    }, GENERATION_POLL_INTERVAL_MS);

    return () => {
      if (generationPollIntervalRef.current) {
        clearInterval(generationPollIntervalRef.current);
        generationPollIntervalRef.current = null;
      }
    };
  }, [isGenerating, scanForIterations]);

  // SSE helpers for progressive iteration detection during generation.
  // The server watches tree.json via fs.watch and pushes events when it changes.
  const startGenerationEventSource = useCallback(() => {
    stopGenerationEventSource();
    sseDoneRef.current = false;
    const es = playgroundEventSource('/playground/api/generate?action=events');
    es.onmessage = (event) => {
      sseRetryRef.current = 0; // a healthy message resets the backoff
      try {
        const data = JSON.parse(event.data);
        if (data.type === 'iteration-added') {
          markProgress();
          const ctx = generationInfoRef.current;
          scanForIterations(false, ctx ?? undefined);
        } else if (data.type === 'agent-preview' && data.componentId != null) {
          // Streamed agent text means the run is alive even before any file
          // lands — reset the stall clock so a slow-but-working run isn't flagged.
          markProgress();
          window.dispatchEvent(
            new CustomEvent<GenerationAgentPreviewPayload>(GENERATION_AGENT_PREVIEW_EVENT, {
              detail: {
                componentId: String(data.componentId),
                text: typeof data.text === 'string' ? data.text : '',
              },
            }),
          );
        } else if (data.type === 'done') {
          sseDoneRef.current = true;
          es.close();
        }
      } catch { /* ignore parse errors */ }
    };
    es.onerror = () => {
      es.close();
      // Bounded reconnect: a transient network blip shouldn't permanently drop
      // the progressive/agent-preview stream mid-generation. Give up quietly
      // after a few tries — the 4s poll + final scan still catch every file.
      if (
        isGeneratingRef.current &&
        !sseDoneRef.current &&
        sseRetryRef.current < MAX_SSE_RETRIES
      ) {
        sseRetryRef.current += 1;
        const delayMs = 1000 * sseRetryRef.current;
        setTimeout(() => {
          if (isGeneratingRef.current && !sseDoneRef.current) startEsRef.current();
        }, delayMs);
      }
    };
    generationEventSourceRef.current = es;
  }, [scanForIterations, markProgress]);
  // Keep the ref pointing at the latest starter so the reconnect timer above
  // can re-invoke it without a self-referential dependency.
  startEsRef.current = startGenerationEventSource;

  const stopGenerationEventSource = useCallback(() => {
    // Prevent a pending onerror from reconnecting after an intentional stop.
    sseDoneRef.current = true;
    if (generationEventSourceRef.current) {
      generationEventSourceRef.current.close();
      generationEventSourceRef.current = null;
    }
  }, []);

  // Resume generation after page reload — restore persisted generationInfo,
  // keep skeleton nodes on canvas, and reconnect SSE.
  useEffect(() => {
    const persisted = initialState?.generationInfo;
    if (!persisted) return;

    // Verify skeletons actually exist in the loaded nodes
    const currentSkeletons = nodesRef.current.filter(
      n => n.type === 'skeleton' && persisted.skeletonNodeIds.includes(n.id),
    );
    if (currentSkeletons.length === 0) return;

    // Restore generation state
    generationInfoRef.current = persisted;
    setIsGenerating(true);
    setGenerationInfo(persisted);

    // Reconnect SSE and kick off an immediate scan to pick up any
    // iterations that landed while the page was reloading
    startGenerationEventSource();
    scanForIterations(false, persisted);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Handle generation lifecycle events
  useEffect(() => {
    /**
     * Check whether a rectangle overlaps any existing canvas node.
     * Returns true if there is a collision.
     */
    const rectsOverlap = (
      a: { x: number; y: number; w: number; h: number },
      b: { x: number; y: number; w: number; h: number },
      padding = 20,
    ) =>
      a.x < b.x + b.w + padding &&
      a.x + a.w + padding > b.x &&
      a.y < b.y + b.h + padding &&
      a.y + a.h + padding > b.y;

    /**
     * Given a set of candidate skeleton rects, shift the entire group
     * downward until none of them overlap any existing node on the canvas.
     * Also avoids overlapping previously placed skeletons in the same batch.
     */
    const resolveOverlaps = (
      rects: { x: number; y: number; w: number; h: number }[],
      existingNodes: Node[],
    ) => {
      const SHIFT_STEP = 80; // px to shift down per iteration
      const MAX_ATTEMPTS = 20;

      // Build bounding boxes for all existing canvas nodes
      const obstacles = existingNodes.map(n => ({
        x: n.position.x,
        y: n.position.y,
        w: n.measured?.width ?? (n.type === 'component' ? DEFAULT_COMPONENT_NODE_WIDTH : DEFAULT_ITERATION_NODE_WIDTH),
        h: n.measured?.height ?? (n.type === 'component' ? DEFAULT_COMPONENT_NODE_HEIGHT : DEFAULT_ITERATION_NODE_HEIGHT),
      }));

      let attempts = 0;
      let hasCollision = true;

      while (hasCollision && attempts < MAX_ATTEMPTS) {
        hasCollision = false;
        for (const rect of rects) {
          for (const obs of obstacles) {
            if (rectsOverlap(rect, obs)) {
              hasCollision = true;
              break;
            }
          }
          if (hasCollision) break;
        }

        if (hasCollision) {
          // Shift all candidate rects to the right
          for (const rect of rects) {
            rect.x += SHIFT_STEP;
          }
          attempts++;
        }
      }

      return rects;
    };

    const handleGenerationStart = (e: CustomEvent<GenerationStartPayload>) => {
      // Section-variant runs are queued/validated server-side and place their
      // own placeholder + page nodes (PlaygroundCanvas). They must not claim
      // this lifecycle: its backend-status reconciliation polls the OLD
      // generate endpoint, which reports variant runs as inactive and would
      // force-complete them ("wrote no files") within seconds.
      if (e.detail.variantRun) return;
      const {
        componentId,
        componentName,
        parentNodeId,
        iterationCount,
        gridLayout,
        renderMode: genRenderMode,
        htmlFolder: genHtmlFolder,
        jsxFile: genJsxFile,
        editMode: isEditMode,
        startNumber: genStartNumber,
      } = e.detail;
      generationStartedAtMsRef.current = Date.now();
      inactiveStatusStreakRef.current = 0;
      // Claim the in-progress slot EAGERLY for every entry branch (freeform,
      // drag, dialog, target — not just editMode). Entry points dispatch this
      // event synchronously before their `await fetch(...)`, so setting the ref
      // here means a rapid second submit is caught by the client-side queue
      // guard in handleCursorChatSubmit rather than racing to a server 409.
      isGeneratingRef.current = true;

      // Edit mode: presence bubble is handled via the event, but no skeletons
      if (isEditMode) {
        setIsGenerating(true);
        isGeneratingRef.current = true;
        generationInfoRef.current = {
          componentId,
          componentName,
          parentNodeId: '',
          iterationCount: 0,
          skeletonNodeIds: [],
          startTime: Date.now(),
          renderMode: genRenderMode,
          htmlFolder: genHtmlFolder,
          jsxFile: genJsxFile,
        };
        setGenerationInfo(generationInfoRef.current);
        // Subscribe to SSE for agent-preview (Claude stream-json) — same as iterate/freeform
        startGenerationEventSource();
        return;
      }

      // Freeform generations have no parent — create a standalone skeleton
      if (!parentNodeId) {
        const flowPos = e.detail.flowPosition ?? { x: 400, y: 200 };
        const skeletonId = getNodeId();
        const skeletonNode: Node = {
          id: skeletonId,
          type: 'skeleton',
          position: flowPos,
          data: {
            iterationNumber: 1,
            componentName,
            parentNodeId: '',
            totalIterations: 1,
            width: DEFAULT_COMPONENT_NODE_WIDTH,
            height: DEFAULT_COMPONENT_NODE_HEIGHT,
          },
        };

        setNodes(nds => [...nds, skeletonNode]);

        const newInfo: GenerationInfo = {
          componentId,
          componentName,
          parentNodeId: '',
          iterationCount: 1,
          skeletonNodeIds: [skeletonId],
          startTime: Date.now(),
          skeletonPositions: [{ x: flowPos.x, y: flowPos.y }],
          renderMode: genRenderMode,
          htmlFolder: genHtmlFolder,
          jsxFile: genJsxFile,
          startNumber: genStartNumber ?? 1,
        };
        generationInfoRef.current = newInfo;
        setIsGenerating(true);
        setGenerationInfo(newInfo);


        // Subscribe to server-sent events for progressive iteration detection
        startGenerationEventSource();
        return;
      }

      // Find the parent node (use ref for current nodes)
      const parentNode = nodesRef.current.find(n => n.id === parentNodeId);
      if (!parentNode) {
        console.error('[Playground] Parent node not found:', parentNodeId);
        return;
      }

      // Parent node dimensions (used for grid sizing and skeleton sizing)
      const cellW =
        parentNode.measured?.width ??
        (parentNode.type === 'component'
          ? DEFAULT_COMPONENT_NODE_WIDTH
          : DEFAULT_ITERATION_NODE_WIDTH);
      const cellH =
        parentNode.measured?.height ??
        (parentNode.type === 'component'
          ? DEFAULT_COMPONENT_NODE_HEIGHT
          : DEFAULT_ITERATION_NODE_HEIGHT);

      // Create skeleton nodes
      const skeletonNodes: Node[] = [];
      const skeletonEdges: Edge[] = [];
      const skeletonNodeIds: string[] = [];

      // Build candidate positions for all skeletons first
      const candidateRects: { x: number; y: number; w: number; h: number }[] = [];

      for (let i = 1; i <= iterationCount; i++) {
        let x: number;
        let y: number;

        if (gridLayout) {
          // Grid layout from drag-to-iterate: anchor grid to the right of parent
          const { cols } = gridLayout;
          const gap = DRAG_GHOST_GAP;
          const parentW = parentNode.measured?.width
            ?? (parentNode.type === 'component' ? DEFAULT_COMPONENT_NODE_WIDTH : DEFAULT_ITERATION_NODE_WIDTH);

          const gridOriginX = parentNode.position.x + parentW + ARRANGE_HORIZONTAL_GAP;
          const gridOriginY = parentNode.position.y;

          // Fill grid left-to-right, top-to-bottom
          const col = (i - 1) % cols;
          const row = Math.floor((i - 1) / cols);

          x = gridOriginX + col * (cellW + gap);
          y = gridOriginY + row * (cellH + gap);
        } else {
          // Dialog flow: place iterations to the right of the parent
          const pos = calculateIterationPosition(parentNode, i, iterationCount);
          x = pos.x;
          y = pos.y;
        }

        candidateRects.push({ x, y, w: cellW, h: cellH });
      }

      // Resolve overlaps with existing canvas nodes (excludes parent which is above)
      const existingNodes = nodesRef.current.filter(n => n.id !== parentNodeId);
      resolveOverlaps(candidateRects, existingNodes);

      for (let i = 0; i < iterationCount; i++) {
        const position = { x: candidateRects[i].x, y: candidateRects[i].y };
        const nodeId = getNodeId();
        skeletonNodeIds.push(nodeId);

        skeletonNodes.push({
          id: nodeId,
          type: 'skeleton',
          position,
          data: {
            iterationNumber: i + 1,
            componentName,
            parentNodeId,
            totalIterations: iterationCount,
            // Always size skeleton nodes to match parent so button and drag flows are consistent
            width: cellW,
            height: cellH,
          },
        });

        skeletonEdges.push({
          id: `edge_${parentNodeId}_${nodeId}`,
          source: parentNodeId,
          target: nodeId,
          type: 'smoothstep',
          animated: true,
          style: SKELETON_EDGE_STYLE,
        });
      }

      // Add skeleton nodes to canvas
      setNodes(nds => [...nds, ...skeletonNodes]);
      setEdges(eds => [...eds, ...skeletonEdges]);

      // Update generation state — sync ref eagerly so that a fast
      // GENERATION_COMPLETE_EVENT can read the skeleton IDs before React
      // renders and the useEffect-based ref sync fires.
      const newInfo: GenerationInfo = {
        componentId,
        componentName,
        parentNodeId,
        iterationCount,
        skeletonNodeIds,
        startTime: Date.now(),
        skeletonPositions: skeletonNodes.map(n => ({ x: n.position.x, y: n.position.y })),
        gridPositions: gridLayout
          ? skeletonNodes.map(n => ({ x: n.position.x, y: n.position.y }))
          : undefined,
        gridCellSize: gridLayout ? { width: cellW, height: cellH } : undefined,
        renderMode: genRenderMode,
        htmlFolder: genHtmlFolder,
        jsxFile: genJsxFile,
        startNumber: genStartNumber ?? 1,
        expectedFilenames: computeExpectedFilenames(
          componentId,
          genRenderMode,
          genStartNumber ?? 1,
          iterationCount,
        ),
      };
      generationInfoRef.current = newInfo;
      setIsGenerating(true);
      setLastGenerationDuration(null);
      setGenerationInfo(newInfo);

      // Subscribe to server-sent events for progressive iteration detection
      startGenerationEventSource();
    };

    const handleGenerationComplete = (e: CustomEvent<GenerationCompletePayload>): void => {
      if (e.detail?.variantRun) return;
      stopGenerationEventSource();

      const info = generationInfoRef.current;
      const savedScanContext = info ? { ...info } : null;

      if (info?.startTime) {
        const durationMs = Date.now() - info.startTime;
        const totalSeconds = Math.floor(durationMs / 1000);
        const minutes = Math.floor(totalSeconds / 60);
        const seconds = totalSeconds % 60;
        const formatted = `${minutes}m:${seconds.toString().padStart(2, '0')}s`;
        setLastGenerationDuration(formatted);
      }

      const savedPositions = info?.skeletonPositions ?? info?.gridPositions;
      const savedParentNodeId = info?.parentNodeId;

      inactiveStatusStreakRef.current = 0;

      setTimeout(async () => {
        const nodesBefore = new Set(nodesRef.current.map((n) => n.id));

        // JSX-mode generations write canvas-components/<name>.iteration-N.tsx
        // directly, but nothing regenerates the canvas-components/index.ts
        // barrel — so getOnCanvasComponent() would never resolve the new file
        // and IterationNode's JSX loader would poll forever. Rebuild the barrel
        // ONCE per batch here (before the scan creates the iteration nodes) so
        // the freshly written components are importable.
        if (savedScanContext?.renderMode === 'jsx') {
          try {
            await playgroundFetch('/playground/api/oncanvas-components', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({}),
            });
            // Tell any mounted JSX iteration nodes to re-attempt their load.
            window.dispatchEvent(new Event(JSX_COMPONENT_ADDED_EVENT));
          } catch (err) {
            console.error('[Playground] Failed to regenerate canvas-components barrel:', err);
          }
        }

        if (savedScanContext) {
          await scanForIterations(false, savedScanContext);
        } else {
          await scanForIterations(false);
        }

        if (savedScanContext && savedScanContext.iterationCount > 0 && savedScanContext.startNumber != null) {
          const created = countBatchIterationNodes(nodesRef.current, savedScanContext);
          const expected = savedScanContext.iterationCount;
          if (created === 0) {
            // The agent exited (success) but no iteration files for this batch
            // landed on disk — surface it instead of silently doing nothing.
            toast.warning('The agent finished but wrote no files — check the chat log.', {
              duration: 8000,
            });
          } else if (created < expected) {
            toast.warning(
              `Generated ${created} of ${expected} iteration${expected === 1 ? '' : 's'}. Remaining placeholders kept on canvas.`,
              { duration: 8000 },
            );
          }

          const start = savedScanContext.startNumber ?? 1;
          const expectedBySlot = savedScanContext.expectedFilenames;
          const replacedSkeletonIds = new Set<string>();
          for (let slot = 0; slot < savedScanContext.skeletonNodeIds.length; slot++) {
            // A skeleton is "replaced" only when a node from THIS batch exists —
            // matched by the exact expected filename when known, so another
            // component's same-numbered iteration can't be counted as ours.
            const hasNode =
              expectedBySlot && expectedBySlot.length > 0
                ? nodesRef.current.some(
                    (n) => n.type === 'iteration' && n.data.filename === expectedBySlot[slot],
                  )
                : nodesRef.current.some(
                    (n) =>
                      n.type === 'iteration' && (n.data.iterationNumber as number) === start + slot,
                  );
            if (hasNode) {
              replacedSkeletonIds.add(savedScanContext.skeletonNodeIds[slot]);
            }
          }

          setNodes((nds) =>
            nds.filter(
              (n) =>
                !savedScanContext.skeletonNodeIds.includes(n.id) ||
                !replacedSkeletonIds.has(n.id),
            ),
          );
          setEdges((eds) =>
            eds.filter(
              (e) =>
                !savedScanContext.skeletonNodeIds.some(
                  (id) => e.target === id && replacedSkeletonIds.has(id),
                ),
            ),
          );
        } else if (info) {
          setNodes((nds) => nds.filter((n) => !info.skeletonNodeIds.includes(n.id)));
          setEdges((eds) =>
            eds.filter((e) => !info.skeletonNodeIds.some((id) => e.target === id)),
          );
        }

        generationInfoRef.current = null;
        setIsGenerating(false);
        isGeneratingRef.current = false;
        setGenerationInfo(null);
        setIsStalled(false);

        // Safety net: one final UNFILTERED scan so any file on disk that didn't
        // match the predicted batch (agent misnumbering/renaming, name drift)
        // still surfaces without needing a page reload. Dedupe against
        // on-canvas nodes keeps this idempotent.
        await scanForIterations(false);

        if (savedPositions && savedParentNodeId) {
          setTimeout(() => {
            const newNodes = nodesRef.current.filter(
              (n) => !nodesBefore.has(n.id) && n.type === 'iteration',
            );
            if (newNodes.length > 0) {
              const sorted = [...newNodes].sort((a, b) => {
                const aNum = (a.data.iterationNumber as number) || 0;
                const bNum = (b.data.iterationNumber as number) || 0;
                return aNum - bNum;
              });

              setNodes((nds) =>
                nds.map((n) => {
                  const idx = sorted.findIndex((sn) => sn.id === n.id);
                  if (idx !== -1 && idx < savedPositions.length) {
                    return { ...n, position: savedPositions[idx] };
                  }
                  return n;
                }),
              );
            }
          }, 150);
        }

        // Arrival highlight: pan/zoom the viewport to the freshly generated
        // iteration nodes so new results are unmistakable ("generations don't
        // show up"). Runs after any reposition above has settled and reuses the
        // same fitView shape as the FIT_COMPONENT_NODES handler.
        setTimeout(() => {
          const arrivedIds = nodesRef.current
            .filter((n) => !nodesBefore.has(n.id) && n.type === 'iteration')
            .map((n) => n.id);
          if (arrivedIds.length > 0) {
            fitView({
              nodes: arrivedIds.map((id) => ({ id })),
              duration: 500,
              padding: 0.25,
            });
          }
        }, 300);
      }, POST_GENERATION_SCAN_DELAY);
    };

    const handleGenerationError = (e: CustomEvent<GenerationErrorPayload>) => {
      if (e.detail?.variantRun) return;
      const detail = e.detail || {};
      const errorMessage = detail.error || 'Unknown error occurred';
      const componentId = detail.componentId || 'unknown';
      const parentNodeId = detail.parentNodeId || 'unknown';
      const logPayload = {
        error: errorMessage,
        componentId,
        parentNodeId,
        fullDetail: detail,
      };

      const isCancel = detail.cancelled === true || errorMessage === 'Cancelled by user';
      const isAlreadyRunning = errorMessage.includes('generation is already in progress');

      // ── Concurrent-generation 409: do NOT tear down the in-flight (first)
      // generation. A second attempt was rejected by the server; the first is
      // still running (its skeletons, generationInfoRef, SSE and polling must
      // survive). Remove ONLY the skeletons the rejected attempt created (passed
      // in the error detail) and leave everything else intact. ──
      if (isAlreadyRunning) {
        console.info('[Playground] Generation already in progress — rejected concurrent attempt.', logPayload);
        const rejectedIds = detail.rejectedSkeletonNodeIds;
        if (rejectedIds && rejectedIds.length > 0) {
          const rejectedSet = new Set(rejectedIds);
          setNodes(nds => nds.filter(n => !rejectedSet.has(n.id)));
          setEdges(eds => eds.filter(e => !rejectedSet.has(e.target)));
        }
        toast.info('A generation is already running — please wait for it to finish.', { duration: 5000 });
        return;
      }

      // Close the SSE connection for progressive iteration detection
      stopGenerationEventSource();

      // Use ref to get latest generation info to distinguish dialog vs drag-to-iterate flows.
      const info = generationInfoRef.current;

      if (isCancel) {
        console.info('[Playground] Generation cancelled by user.', logPayload);
      } else {
        console.error('[Playground] Generation error:', errorMessage, logPayload);
        if (isCursorAuthError(errorMessage)) {
          showCursorAuthToast(errorMessage);
        } else {
          toast.error(errorMessage, { duration: 6000 });
        }
      }

      // Remove skeleton nodes for THIS generation. On a user cancel the header
      // dispatches componentId '' (matching no bubble), so clear skeletons by
      // the current generation identity rather than by componentId.
      if (info) {
        setNodes(nds => nds.filter(n => !info.skeletonNodeIds.includes(n.id)));
        setEdges(eds => eds.filter(e => !info.skeletonNodeIds.some(id => e.target === id)));
      }

      // Reset generation state — eagerly sync ref
      generationInfoRef.current = null;
      inactiveStatusStreakRef.current = 0;

      setIsGenerating(false);
      isGeneratingRef.current = false;
      setGenerationInfo(null);
      setIsStalled(false);
    };

    window.addEventListener(GENERATION_START_EVENT, handleGenerationStart as EventListener);
    window.addEventListener(GENERATION_COMPLETE_EVENT, handleGenerationComplete as EventListener);
    window.addEventListener(GENERATION_ERROR_EVENT, handleGenerationError as EventListener);

    return () => {
      window.removeEventListener(GENERATION_START_EVENT, handleGenerationStart as EventListener);
      window.removeEventListener(GENERATION_COMPLETE_EVENT, handleGenerationComplete as EventListener);
      window.removeEventListener(GENERATION_ERROR_EVENT, handleGenerationError as EventListener);
      stopGenerationEventSource();
    };
    // Using refs for nodes and generationInfo so we don't need them in deps
  }, [getNodeId, setNodes, setEdges, scanForIterations, startGenerationEventSource, fitView]);

  return {
    scanForIterations,
    startGenerationEventSource,
    stopGenerationEventSource,
    handleIterationDelete,
    handleIterationAdopt,
    stopPolling,
    isScanning,
    isPolling,
    lastGenerationDuration,
    elapsedTime,
    /** True when an active generation has produced no progress for STALL_MS —
     * consumers can badge the toolbar; a one-time toast also fires. */
    isStalled,
  };
}
