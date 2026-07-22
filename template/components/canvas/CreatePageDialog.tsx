'use client';

import type { Dispatch, RefObject, SetStateAction } from 'react';

// ---------------------------------------------------------------------------
// CreatePageDialog
// ---------------------------------------------------------------------------
// Presentational "New Page" dialog extracted from PlaygroundCanvas as a pure
// move. All state (dialog anchor, description, error, creating flag, input ref)
// and the submit handler remain owned by PlaygroundCanvas and are threaded in
// as props. The JSX, class names, strings, and inline handlers are unchanged.
// ---------------------------------------------------------------------------

export interface CreatePageDialogProps {
  createPageDialog: { screenX: number; screenY: number } | null;
  setCreatePageDialog: Dispatch<SetStateAction<{ screenX: number; screenY: number } | null>>;
  newPageDescription: string;
  setNewPageDescription: Dispatch<SetStateAction<string>>;
  createPageError: string;
  setCreatePageError: Dispatch<SetStateAction<string>>;
  creatingPage: boolean;
  newPageInputRef: RefObject<HTMLTextAreaElement | null>;
  handleCreatePage: () => void;
}

export function CreatePageDialog({
  createPageDialog,
  setCreatePageDialog,
  newPageDescription,
  setNewPageDescription,
  createPageError,
  setCreatePageError,
  creatingPage,
  newPageInputRef,
  handleCreatePage,
}: CreatePageDialogProps) {
  if (!createPageDialog) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-start"
      onClick={() => {
        if (creatingPage) return;
        setCreatePageDialog(null);
        setNewPageDescription('');
        setCreatePageError('');
      }}
    >
      <div
        className="bg-white rounded-2xl border border-stone-200 shadow-xl p-4 w-[360px] animate-in fade-in-0 zoom-in-95 duration-150"
        style={{ position: 'fixed', left: createPageDialog.screenX, top: createPageDialog.screenY }}
        onClick={(e) => e.stopPropagation()}
      >
        <h3 className="text-[13px] font-semibold text-stone-800 mb-1">New Page</h3>
        <p className="text-[11px] text-stone-500 mb-3">Describe the page. The AI will pick a slug, scaffold it, and register it in the Pages section.</p>
        <textarea
          ref={newPageInputRef}
          rows={4}
          placeholder="A landing page for our pricing plans, with a 3-tier comparison table…"
          value={newPageDescription}
          onChange={(e) => { setNewPageDescription(e.target.value); setCreatePageError(''); }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); handleCreatePage(); }
            if (e.key === 'Escape' && !creatingPage) { setCreatePageDialog(null); setNewPageDescription(''); setCreatePageError(''); }
          }}
          disabled={creatingPage}
          className="w-full px-3 py-2 text-[13px] bg-stone-50 border border-stone-200 rounded-xl text-stone-900 placeholder:text-stone-400 focus:outline-none focus:border-emerald-400 focus:ring-2 focus:ring-emerald-400/20 transition-colors resize-none disabled:opacity-50"
        />
        {createPageError && (
          <p className="text-[11px] text-red-500 mt-1.5">{createPageError}</p>
        )}
        <div className="flex justify-between items-center gap-2 mt-3">
          <span className="text-[10px] text-stone-400">⌘↵ to submit</span>
          <div className="flex gap-2">
            <button
              onClick={() => { setCreatePageDialog(null); setNewPageDescription(''); setCreatePageError(''); }}
              disabled={creatingPage}
              className="px-3 py-1.5 text-[12px] text-stone-500 hover:text-stone-700 rounded-xl hover:bg-stone-100 transition-colors disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              onClick={handleCreatePage}
              disabled={!newPageDescription.trim() || creatingPage}
              className="px-3 py-1.5 text-[12px] bg-emerald-500 text-white rounded-xl hover:bg-emerald-600 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
            >
              {creatingPage ? 'Creating…' : 'Create'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
