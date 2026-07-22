'use client';

import type { Dispatch, SetStateAction } from 'react';
import { Highlighter, Pencil } from 'lucide-react';
import { ProjectBoxIcon } from '../../ui/playground-nav-icons';
import type { DrawPenKind } from '../../lib/draw-types';

// ---------------------------------------------------------------------------
// CanvasToolbar
// ---------------------------------------------------------------------------
// Presentational floating tool palette extracted from PlaygroundCanvas as a
// pure move. All state (active tool, draw pen kind, sidebar visibility, chat
// flag) and the button handlers remain owned by PlaygroundCanvas and are
// threaded in as props. The JSX, class names, strings, and inline handlers are
// unchanged.
// ---------------------------------------------------------------------------

type CanvasTool = 'select' | 'text' | 'draw';

export interface CanvasToolbarProps {
  sidebarVisible: boolean;
  activeTool: CanvasTool;
  setActiveTool: Dispatch<SetStateAction<CanvasTool>>;
  drawPenKind: DrawPenKind;
  cursorChatEnabled: boolean;
  onSidebarButtonClick: () => void;
  onDrawToolButtonClick: () => void;
  onImageUpload: () => void;
  onActivateCursorChat: () => void;
}

export function CanvasToolbar({
  sidebarVisible,
  activeTool,
  setActiveTool,
  drawPenKind,
  cursorChatEnabled,
  onSidebarButtonClick,
  onDrawToolButtonClick,
  onImageUpload,
  onActivateCursorChat,
}: CanvasToolbarProps) {
  return (
    /* Docked model: rail sits at --pg-rail-inset and translates right by the
       panel offset when the sidebar is open, landing at the canvas's new edge. */
    <div
      className="absolute top-1/2 z-20 flex flex-col items-center gap-2 bg-white rounded-2xl border border-stone-200 shadow-[0_2px_8px_rgba(0,0,0,0.06)] p-2"
      style={{
        left: 'var(--pg-rail-inset)',
        transform: sidebarVisible
          ? 'translate(calc(var(--pg-chrome-inset) + var(--pg-panel-offset)), -50%)'
          : 'translateY(-50%)',
        transition: 'transform var(--pg-panel-duration) var(--pg-panel-easing)',
        transitionDelay: sidebarVisible
          ? 'var(--pg-toolbar-delay-open)'
          : 'var(--pg-toolbar-delay-close)',
      }}
    >
      {/* Sidebar toggle (cube) — click to open/close the docked panel */}
      <button
        onClick={onSidebarButtonClick}
        className={`group flex items-center justify-center w-9 h-9 rounded-xl transition-colors ${
          sidebarVisible ? 'bg-stone-100 text-stone-900' : 'text-stone-500 hover:text-stone-800 hover:bg-stone-50'
        }`}
        aria-label={sidebarVisible ? 'Hide sidebar' : 'Show sidebar'}
        title="Toggle sidebar"
      >
        <ProjectBoxIcon />
      </button>

      <div className="h-px w-5 bg-stone-200 my-0.5" />

      {/* Select / Cursor (default) */}
      <button
        onClick={() => setActiveTool('select')}
        className={`flex items-center justify-center w-9 h-9 rounded-xl transition-colors ${
          activeTool === 'select' ? 'bg-stone-100 text-stone-900' : 'text-stone-500 hover:text-stone-800 hover:bg-stone-50'
        }`}
        aria-label="Select tool"
        title="Select (V)"
      >
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
          <path d="M5 3l14 9-7 1-4 7z" />
        </svg>
      </button>

      {/* Draw tool — icon shows pen vs highlighter; repeated clicks swap kind */}
      <button
        onClick={onDrawToolButtonClick}
        className={`flex items-center justify-center w-9 h-9 rounded-xl transition-colors ${
          activeTool === 'draw'
            ? drawPenKind === 'highlight'
              ? 'bg-amber-50 text-amber-700 ring-1 ring-amber-200/80'
              : 'bg-stone-100 text-stone-900'
            : drawPenKind === 'highlight'
              ? 'text-amber-600 hover:bg-amber-50/60'
              : 'text-stone-500 hover:text-stone-800 hover:bg-stone-50'
        }`}
        aria-label={drawPenKind === 'highlight' ? 'Highlighter' : 'Pen'}
        title={
          drawPenKind === 'highlight'
            ? 'Highlighter (H) - click to switch to pen'
            : 'Pen (P) - click to switch to highlighter'
        }
      >
        {drawPenKind === 'highlight' ? (
          <Highlighter className="w-[18px] h-[18px]" strokeWidth={1.75} />
        ) : (
          <Pencil className="w-[18px] h-[18px]" strokeWidth={1.75} />
        )}
      </button>

      {/* Text tool */}
      <button
        onClick={() => setActiveTool((prev) => (prev === 'text' ? 'select' : 'text'))}
        className={`flex items-center justify-center w-9 h-9 rounded-xl transition-colors ${
          activeTool === 'text' ? 'bg-stone-100 text-stone-900' : 'text-stone-500 hover:text-stone-800 hover:bg-stone-50'
        }`}
        aria-label="Text tool"
        title="Text (T)"
      >
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
          <polyline points="4 7 4 4 20 4 20 7" />
          <line x1="9" y1="20" x2="15" y2="20" />
          <line x1="12" y1="4" x2="12" y2="20" />
        </svg>
      </button>

      {/* Image upload */}
      <button
        onClick={onImageUpload}
        className="flex items-center justify-center w-9 h-9 rounded-xl text-stone-500 hover:text-stone-800 hover:bg-stone-50 transition-colors"
        aria-label="Upload image"
        title="Image"
      >
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
          <rect x="3" y="3" width="18" height="18" rx="2" ry="2" />
          <circle cx="8.5" cy="8.5" r="1.5" />
          <polyline points="21 15 16 10 5 21" />
        </svg>
      </button>

      {/* Cursor Chat — teardrop bubble shape, mirrors CursorChat avatar.
          Gated behind the PostHog `playground-cursor-chat` flag. */}
      {cursorChatEnabled && (
        <button
          onClick={onActivateCursorChat}
          className="flex items-center justify-center w-9 h-9 rounded-xl text-stone-500 hover:text-stone-800 hover:bg-stone-50 transition-colors group/chat"          aria-label="Cursor Chat"
          title="Cursor Chat (C)"
        >
          <span
            className="flex items-center justify-center w-[22px] h-[22px] bg-stone-900 text-white transition-transform group-hover/chat:scale-105"
            style={{ borderRadius: '50% 50% 50% 4px' }}
          >
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
              <line x1="12" y1="5" x2="12" y2="19" />
              <line x1="5" y1="12" x2="19" y2="12" />
            </svg>
          </span>
        </button>
      )}
    </div>
  );
}
