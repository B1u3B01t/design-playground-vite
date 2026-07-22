'use client';

import { useEffect } from 'react';
import type { MutableRefObject } from 'react';
import type { Edge, Node, useReactFlow } from '@xyflow/react';
import { saveCanvasState, type GenerationInfo } from '../lib/canvas-persistence';
import type { DrawStroke } from '../lib/draw-types';

// ---------------------------------------------------------------------------
// useCanvasPersistence
// ---------------------------------------------------------------------------
// The canvas save effects extracted from PlaygroundCanvas as a pure move:
//   - Persist nodes/edges/viewport to localStorage whenever they change.
//   - Save the viewport on page unload (captures pan/zoom that don't trigger
//     node updates).
// loadCanvasState stays in the component as a lazy useState initializer. The
// dependency arrays are preserved exactly as they were in the component.
// ---------------------------------------------------------------------------

type GetViewport = ReturnType<typeof useReactFlow>['getViewport'];

export interface UseCanvasPersistenceArgs {
  storageKey: string;
  nodes: Node[];
  edges: Edge[];
  knownIterations: string[];
  collapsedNodeIds: Set<string>;
  canvasDrawings: DrawStroke[];
  getViewport: GetViewport;
  nodeIdCounterRef: MutableRefObject<number>;
  nodesRef: MutableRefObject<Node[]>;
  knownIterationsRef: MutableRefObject<string[]>;
  collapsedNodeIdsRef: MutableRefObject<Set<string>>;
  generationInfoRef: MutableRefObject<GenerationInfo | null>;
  canvasDrawingsRef: MutableRefObject<DrawStroke[]>;
}

export function useCanvasPersistence({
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
}: UseCanvasPersistenceArgs): void {
  // Save to localStorage whenever nodes or edges change.
  useEffect(() => {
    saveCanvasState(
      storageKey,
      nodes,
      edges,
      nodeIdCounterRef.current,
      knownIterations,
      Array.from(collapsedNodeIds),
      generationInfoRef.current,
      getViewport(),
      canvasDrawingsRef.current,
    );
  }, [nodes, edges, knownIterations, collapsedNodeIds, canvasDrawings, getViewport, storageKey]);

  // Save viewport on page unload (captures pan/zoom changes that don't trigger node updates)
  useEffect(() => {
    const handler = () => {
      saveCanvasState(
        storageKey,
        nodesRef.current,
        edges,
        nodeIdCounterRef.current,
        knownIterationsRef.current,
        Array.from(collapsedNodeIdsRef.current),
        generationInfoRef.current,
        getViewport(),
        canvasDrawingsRef.current,
      );
    };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [edges, getViewport, storageKey]);
}
