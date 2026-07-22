import { describe, expect, it } from 'vitest';
import type { Node } from '@xyflow/react';

import {
  buildVariantNodes,
  buildVariantPlaceholderNodes,
  isVariantPlaceholderNode,
  planVariantNodePositions,
} from './spawn-variant-nodes';

function pageNode(id: string, x: number, y: number, w = 400, h = 300): Node {
  return {
    id,
    type: 'component',
    position: { x, y },
    data: {},
    measured: { width: w, height: h },
  };
}

describe('planVariantNodePositions', () => {
  it('lays a column to the right of the source', () => {
    const source = pageNode('src', 0, 0);
    const positions = planVariantNodePositions(source, 3, []);
    expect(positions).toHaveLength(3);
    // All in one column, one source-height + gap apart, none overlapping.
    expect(new Set(positions.map((p) => p.x)).size).toBe(1);
    expect(positions[0].x).toBeGreaterThan(source.position.x + 400);
    expect(positions[1].y - positions[0].y).toBeGreaterThanOrEqual(300);
    expect(positions[2].y).toBeGreaterThan(positions[1].y);
  });

  it('shifts the whole group right when the column collides with an existing node', () => {
    const source = pageNode('src', 0, 0);
    const clear = planVariantNodePositions(source, 2, []);
    const obstacle = pageNode('other', clear[0].x, clear[0].y);
    const shifted = planVariantNodePositions(source, 2, [obstacle]);
    expect(shifted[0].x).toBeGreaterThan(clear[0].x);
    // Still one column after the shift.
    expect(shifted[1].x).toBe(shifted[0].x);
  });
});

describe('buildVariantNodes', () => {
  it('uses explicit positions (placeholder handoff) over the default layout', () => {
    const source = pageNode('src', 0, 0);
    const positions = [
      { x: 1000, y: 50 },
      { x: 1000, y: 500 },
    ];
    const nodes = buildVariantNodes(source, 'discover', ['a', 'b'], positions);
    expect(nodes.map((n) => n.position)).toEqual(positions);
    expect(nodes[0].id).toBe('src::var::discover::a');
    expect(nodes[1].data.previewVariants).toEqual({ discover: 'b' });
  });
});

describe('variant placeholders', () => {
  it('builds source-sized skeleton nodes recognized by isVariantPlaceholderNode', () => {
    const source = pageNode('src', 0, 0, 500, 350);
    const placeholders = buildVariantPlaceholderNodes(source, 'discover designs', [
      { x: 600, y: 0 },
      { x: 600, y: 410 },
    ]);
    expect(placeholders).toHaveLength(2);
    for (const node of placeholders) {
      expect(node.type).toBe('skeleton');
      expect(isVariantPlaceholderNode(node)).toBe(true);
      expect(node.data.width).toBe(500);
      expect(node.data.height).toBe(350);
    }
    // A plain page node is not a placeholder.
    expect(isVariantPlaceholderNode(source)).toBe(false);
    // Ids are unique even within one tick.
    expect(placeholders[0].id).not.toBe(placeholders[1].id);
  });
});
