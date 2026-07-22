"use client";

// Canvas flow-state source. Provides a unified { nodes, edges, setNodes, setEdges,
// onNodesChange, onEdgesChange } shape so the giant PlaygroundCanvas component doesn't care
// about the underlying state store. State is local (single-player), seeded from localStorage.

import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
} from "react";
import {
  useEdgesState,
  useNodesState,
  type Edge,
  type Node,
  type OnEdgesChange,
  type OnNodesChange,
} from "@xyflow/react";
import { loadCanvasState } from "./canvas-persistence";
import { countNodeAdded, type CountableNodeType } from "./telemetry/activity";

// Telemetry: aggregate counts of nodes added to the canvas ("frames generated"
// in the time_summary event) — types and counts only, never node content.
const COUNTABLE_NODE_TYPES: Record<string, CountableNodeType> = {
  component: "component",
  iteration: "iteration",
  image: "image",
  pdf: "pdf",
  text: "text",
  stage: "stage",
  stageGroup: "stage",
};

/**
 * Counts nodes that newly appear in the flow state. The first render seeds the
 * seen-set without counting so hydration (localStorage) isn't reported as user
 * activity. Skeletons/ghosts are intentionally ignored.
 */
function useNodeAddTelemetry(nodes: Node[]): void {
  const seenIds = useRef<Set<string> | null>(null);
  useEffect(() => {
    if (seenIds.current === null) {
      seenIds.current = new Set(nodes.map((n) => n.id));
      return;
    }
    const seen = seenIds.current;
    for (const node of nodes) {
      if (seen.has(node.id)) continue;
      seen.add(node.id);
      const countable = node.type ? COUNTABLE_NODE_TYPES[node.type] : undefined;
      if (countable) countNodeAdded(countable);
    }
  }, [nodes]);
}

export interface CanvasFlowState {
  nodes: Node[];
  edges: Edge[];
  setNodes: Dispatch<SetStateAction<Node[]>>;
  setEdges: Dispatch<SetStateAction<Edge[]>>;
  onNodesChange: OnNodesChange<Node>;
  onEdgesChange: OnEdgesChange<Edge>;
  /** Retained for API compatibility; always false in single-player. */
  isLoading: boolean;
}

const CanvasFlowContext = createContext<CanvasFlowState | null>(null);

export function useCanvasFlow(): CanvasFlowState {
  const ctx = useContext(CanvasFlowContext);
  if (!ctx) throw new Error("useCanvasFlow must be used within <CanvasFlowProvider>");
  return ctx;
}

/** Single-player: classic local React Flow state seeded from localStorage. */
function SoloFlowProvider({ children, storageKey }: { children: ReactNode; storageKey?: string }) {
  const [initial] = useState(() => loadCanvasState(storageKey));
  const [nodes, setNodes, onNodesChange] = useNodesState<Node>(initial?.nodes ?? []);
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>(initial?.edges ?? []);
  useNodeAddTelemetry(nodes);
  const value: CanvasFlowState = {
    nodes,
    edges,
    setNodes,
    setEdges,
    onNodesChange,
    onEdgesChange,
    isLoading: false,
  };
  return <CanvasFlowContext.Provider value={value}>{children}</CanvasFlowContext.Provider>;
}

/** Provides the canvas flow state (single-player, localStorage-backed). */
export function CanvasFlowProvider({
  children,
  storageKey,
}: {
  children: ReactNode;
  /** Project-scoped localStorage key for single-player persistence. */
  storageKey?: string;
}) {
  return <SoloFlowProvider storageKey={storageKey}>{children}</SoloFlowProvider>;
}
