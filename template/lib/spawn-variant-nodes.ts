import type { Node } from '@xyflow/react';

// Fired (by the chat bar) to place one page node per section variant next to a
// source page node. Handled on the canvas, which owns the node graph.
export const SPAWN_VARIANT_NODES_EVENT = 'playground:spawn-variant-nodes';

/**
 * Fired whenever the variant FILES on disk change (generated, deleted, restored)
 * so on-node controls re-read the list instead of showing a stale count — they
 * otherwise only fetch once on mount.
 */
export const VARIANTS_CHANGED_EVENT = 'playground:variants-changed';

export interface SpawnVariantNodesPayload {
  /** The page node to clone from. */
  sourceNodeId: string;
  /** Swappable section slot, e.g. 'discover'. */
  slot: string;
  /** Variant ids to place (one node each). */
  ids: string[];
}

const PAGE_FALLBACK_W = 900;
const PAGE_FALLBACK_H = 640;
const SPAWN_GAP = 60;
const OVERLAP_PADDING = 20;
const OVERLAP_SHIFT_STEP = 80;
const OVERLAP_MAX_SHIFTS = 20;

function sizeOf(node: Node): { w: number; h: number } {
  return {
    w: node.measured?.width ?? PAGE_FALLBACK_W,
    h: node.measured?.height ?? PAGE_FALLBACK_H,
  };
}

/**
 * Plan where `count` variant page nodes should land next to `source`: a column
 * to its right, shifted further right as a group until it overlaps none of
 * `obstacles`. Pure — callers pass the current canvas nodes (minus the source).
 */
export function planVariantNodePositions(
  source: Node,
  count: number,
  obstacles: Node[],
): { x: number; y: number }[] {
  const { w, h } = sizeOf(source);
  const rects = Array.from({ length: count }, (_, i) => ({
    x: source.position.x + w + SPAWN_GAP,
    y: source.position.y + i * (h + SPAWN_GAP),
    w,
    h,
  }));
  const boxes = obstacles.map((n) => {
    const s = sizeOf(n);
    return { x: n.position.x, y: n.position.y, w: s.w, h: s.h };
  });
  const collides = () =>
    rects.some((r) =>
      boxes.some(
        (b) =>
          r.x < b.x + b.w + OVERLAP_PADDING &&
          r.x + r.w + OVERLAP_PADDING > b.x &&
          r.y < b.y + b.h + OVERLAP_PADDING &&
          r.y + r.h + OVERLAP_PADDING > b.y,
      ),
    );
  for (let attempt = 0; attempt < OVERLAP_MAX_SHIFTS && collides(); attempt += 1) {
    for (const rect of rects) rect.x += OVERLAP_SHIFT_STEP;
  }
  return rects.map(({ x, y }) => ({ x, y }));
}

/**
 * Build the page nodes for a set of section variants: clones of `source`, each
 * pointed at a different `__pg_variant_<slot>` via `previewVariants`. Ids are
 * deterministic so spawning is idempotent (never duplicates an existing node).
 * `positions` (e.g. from the placeholder cards shown while generating) wins
 * over the default column layout.
 */
export function buildVariantNodes(
  source: Node,
  slot: string,
  ids: string[],
  positions?: { x: number; y: number }[],
): Node[] {
  const { w: width, h: height } = sizeOf(source);
  const base = source.data as Record<string, unknown>;
  const basePreviewVariants = (base.previewVariants as Record<string, string> | undefined) ?? {};

  return ids.map((variantId, index) => ({
    id: `${source.id}::var::${slot}::${variantId}`,
    type: source.type ?? 'component',
    position: positions?.[index] ?? {
      x: source.position.x + width + SPAWN_GAP,
      y: source.position.y + index * (height + SPAWN_GAP),
    },
    data: {
      ...base,
      previewVariants: { ...basePreviewVariants, [slot]: variantId },
    },
  }));
}

// ---------------------------------------------------------------------------
// Placeholder cards shown while a variant run is generating. They mark where
// each finished design will land; the spawn handler consumes their positions.
// ---------------------------------------------------------------------------

/** Batch key: one run's placeholders, matched across start/spawn/error events. */
export function variantPlaceholderKey(componentId: string, sourceNodeId: string): string {
  return `${componentId}|${sourceNodeId}`;
}

export function isVariantPlaceholderNode(node: Node): boolean {
  return node.type === 'skeleton' && (node.data as { variantPlaceholder?: boolean })?.variantPlaceholder === true;
}

let placeholderSeq = 0;

/** Skeleton page-cards at the planned positions, sized like the source node. */
export function buildVariantPlaceholderNodes(
  source: Node,
  componentName: string,
  positions: { x: number; y: number }[],
): Node[] {
  const { w, h } = sizeOf(source);
  return positions.map((position, index) => {
    placeholderSeq += 1;
    return {
      id: `variant-ph-${Date.now()}-${placeholderSeq}`,
      type: 'skeleton',
      position,
      data: {
        iterationNumber: index + 1,
        componentName,
        parentNodeId: source.id,
        totalIterations: positions.length,
        width: w,
        height: h,
        variantPlaceholder: true,
      },
    };
  });
}
