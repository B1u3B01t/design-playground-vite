'use client';

import { useCallback } from 'react';
import { Plus } from 'lucide-react';
import { useNodeId, useReactFlow } from '@xyflow/react';

import { buildVariantNodes, planVariantNodePositions } from '../../lib/spawn-variant-nodes';
import { useVariantCatalog } from '../../hooks/useVariantCatalog';
import { Tooltip, TooltipContent, TooltipTrigger } from '../../ui/tooltip';

/**
 * Vertical-toolbar buttons on a page node: one plus-button per section that has
 * saved design versions — clicking places a page node per version beside this
 * one (each a clone pointed at a different `__pg_variant_<slot>`). The count
 * rides as a tiny corner badge; the tooltip names the section in plain
 * language.
 *
 * Generation lives in the bottom chat bar (it authors files AND auto-spawns
 * nodes); this control just (re)places versions that already exist — e.g.
 * after a reload — so it renders nothing until a section has at least one.
 */
export function PageVariantSpawner() {
  const nodeId = useNodeId();
  const { getNode, getNodes, setNodes } = useReactFlow();

  // Shared catalog: re-reads on generate / delete / undo, so the count can
  // never drift from what's actually on disk.
  const { variants, labels } = useVariantCatalog();

  const spawn = useCallback(
    (slot: string, ids: string[]) => {
      if (!nodeId || ids.length === 0) return;
      const src = getNode(nodeId);
      if (!src) return;
      // Only place versions not already on the canvas, at positions that avoid
      // every existing node.
      const existing = getNodes();
      const present = new Set(existing.map((n) => n.id));
      const toPlace = ids.filter((id) => !present.has(`${src.id}::var::${slot}::${id}`));
      if (toPlace.length === 0) return;
      const positions = planVariantNodePositions(
        src,
        toPlace.length,
        existing.filter((n) => n.id !== src.id),
      );
      const spawned = buildVariantNodes(src, slot, toPlace, positions);
      setNodes((nds) => {
        const onCanvas = new Set(nds.map((n) => n.id));
        return nds.concat(spawned.filter((n) => !onCanvas.has(n.id)));
      });
    },
    [nodeId, getNode, getNodes, setNodes],
  );

  const spawnableSlots = Object.entries(variants).filter(([, ids]) => ids.length > 0);
  if (spawnableSlots.length === 0) return null;

  return (
    <>
      {spawnableSlots.map(([slot, ids]) => (
        <Tooltip key={slot}>
          <TooltipTrigger asChild>
            <button
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => spawn(slot, ids)}
              className="relative w-8 h-8 flex items-center justify-center rounded-full bg-white border border-stone-200 text-stone-400 hover:text-fuchsia-600 hover:border-fuchsia-300 transition-colors"
              aria-label={`Add the ${ids.length} saved ${labels[slot] ?? slot} designs to the canvas`}
            >
              <Plus className="w-3.5 h-3.5" />
              <span className="absolute -right-0.5 -top-0.5 flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-fuchsia-600 px-0.5 text-[8px] font-semibold leading-none text-white">
                {ids.length}
              </span>
            </button>
          </TooltipTrigger>
          <TooltipContent side="right">
            <p>
              Add {ids.length} “{labels[slot] ?? slot}” design{ids.length === 1 ? '' : 's'} to the
              canvas
            </p>
          </TooltipContent>
        </Tooltip>
      ))}
    </>
  );
}
