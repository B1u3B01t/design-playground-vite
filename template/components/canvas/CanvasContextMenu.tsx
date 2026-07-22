'use client';

import { Frame, LayoutGrid } from 'lucide-react';
import { PageDocumentIcon } from '../../ui/playground-nav-icons';

// ---------------------------------------------------------------------------
// CanvasContextMenu
// ---------------------------------------------------------------------------
// Presentational right-click context menu extracted from PlaygroundCanvas as a
// pure move. The menu state (`contextMenu`) and all action handlers remain
// owned by PlaygroundCanvas and are threaded in as props. The JSX, class names,
// strings, and inline handlers (including the setContextMenu(null) closes) are
// unchanged.
// ---------------------------------------------------------------------------

export interface CanvasContextMenuState {
  x: number;
  y: number;
  nodeId?: string;
}

export interface CanvasContextMenuProps {
  contextMenu: CanvasContextMenuState | null;
  /** Whether any node is currently selected (drives the z-order section). */
  hasSelectedNode: boolean;
  onClose: () => void;
  onCreateDesignAt: (x: number, y: number) => void;
  onCreatePage: (screenX: number, screenY: number) => void;
  onOrganize: () => void;
  onZOrder: (op: 'front' | 'back' | 'forward' | 'backward') => void;
}

export function CanvasContextMenu({
  contextMenu,
  hasSelectedNode,
  onClose,
  onCreateDesignAt,
  onCreatePage,
  onOrganize,
  onZOrder,
}: CanvasContextMenuProps) {
  if (!contextMenu) return null;

  return (
    <div
      className="playground-canvas-context-menu fixed z-50 min-w-[180px] bg-[#1C1C1E] rounded-2xl shadow-2xl py-2 px-2 animate-in fade-in-0 zoom-in-95 duration-100"
      style={{ left: contextMenu.x, top: contextMenu.y }}
    >
      <button
        className="flex items-center gap-2.5 w-full px-2 py-1.5 text-[13px] text-stone-200 hover:bg-white/10 transition-colors text-left rounded-lg"
        onClick={(e) => {
          e.stopPropagation();
          const { x, y } = contextMenu;
          onClose();
          onCreateDesignAt(x, y);
        }}
      >
        <Frame className="w-3.5 h-3.5 text-stone-500 shrink-0" strokeWidth={1.5} />
        Create a new design
      </button>
      <button
        className="flex items-center gap-2.5 w-full px-2 py-1.5 text-[13px] text-stone-200 hover:bg-white/10 transition-colors text-left rounded-lg"
        onClick={(e) => {
          e.stopPropagation();
          onCreatePage(contextMenu.x, contextMenu.y);
        }}
      >
        <PageDocumentIcon className="text-stone-500 shrink-0" size={14} />
        Create a new page
      </button>
      <div className="my-1 h-px bg-white/10" />
      <button
        className="flex items-center gap-2.5 w-full px-2 py-1.5 text-[13px] text-stone-200 hover:bg-white/10 transition-colors text-left rounded-lg"
        onClick={(e) => {
          e.stopPropagation();
          onOrganize();
        }}
      >
        <LayoutGrid className="w-3.5 h-3.5 text-stone-500 shrink-0" strokeWidth={1.5} />
        Organize canvas
      </button>
      {(contextMenu.nodeId || hasSelectedNode) && (
        <>
          <div className="my-1 h-px bg-white/10" />
          <button
            className="flex items-center gap-2.5 w-full px-2 py-1.5 text-[13px] text-stone-200 hover:bg-white/10 transition-colors text-left rounded-lg"
            onClick={(e) => {
              e.stopPropagation();
              onZOrder('front');
            }}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" className="text-stone-500 shrink-0">
              <rect x="7" y="7" width="13" height="13" rx="2" />
              <path d="M4 16V6a2 2 0 0 1 2-2h10" />
            </svg>
            Bring to Front
          </button>
          <button
            className="flex items-center gap-2.5 w-full px-2 py-1.5 text-[13px] text-stone-200 hover:bg-white/10 transition-colors text-left rounded-lg"
            onClick={(e) => {
              e.stopPropagation();
              onZOrder('forward');
            }}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" className="text-stone-500 shrink-0">
              <rect x="9" y="9" width="11" height="11" rx="2" />
              <path d="M4 14V6a2 2 0 0 1 2-2h8" />
            </svg>
            Bring Forward
          </button>
          <button
            className="flex items-center gap-2.5 w-full px-2 py-1.5 text-[13px] text-stone-200 hover:bg-white/10 transition-colors text-left rounded-lg"
            onClick={(e) => {
              e.stopPropagation();
              onZOrder('backward');
            }}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" className="text-stone-500 shrink-0">
              <rect x="4" y="4" width="11" height="11" rx="2" />
              <path d="M20 10v8a2 2 0 0 1-2 2h-8" />
            </svg>
            Send Backward
          </button>
          <button
            className="flex items-center gap-2.5 w-full px-2 py-1.5 text-[13px] text-stone-200 hover:bg-white/10 transition-colors text-left rounded-lg"
            onClick={(e) => {
              e.stopPropagation();
              onZOrder('back');
            }}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" className="text-stone-500 shrink-0">
              <rect x="4" y="4" width="13" height="13" rx="2" />
              <path d="M20 8v10a2 2 0 0 1-2 2H8" />
            </svg>
            Send to Back
          </button>
        </>
      )}
    </div>
  );
}
