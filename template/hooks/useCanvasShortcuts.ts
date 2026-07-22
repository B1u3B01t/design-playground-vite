'use client';

import { useEffect } from 'react';
import { matchesAction } from '../lib/keybindings';
import type { DrawPenKind } from '../lib/draw-types';

// ---------------------------------------------------------------------------
// useCanvasShortcuts
// ---------------------------------------------------------------------------
// Keyboard-shortcut effects extracted from PlaygroundCanvas as a pure move:
//   - "T" toggles the text-placement tool.
//   - Cmd/Ctrl + ] / [ (with Shift) re-stacks selected nodes along the z-axis.
//   - V select, P pen, H highlighter, Escape leaves draw/text.
// Every guard (typing-target checks, matchesAction calls, preventDefault) and
// dependency array is preserved exactly as it was in the component.
// ---------------------------------------------------------------------------

type ActiveTool = 'select' | 'text' | 'draw';

export interface UseCanvasShortcutsArgs {
  activeTool: ActiveTool;
  setActiveTool: React.Dispatch<React.SetStateAction<ActiveTool>>;
  handleZOrder: (op: 'front' | 'back' | 'forward' | 'backward') => void;
  toggleDrawPenKind: (kind: DrawPenKind) => void;
}

export function useCanvasShortcuts({
  activeTool,
  setActiveTool,
  handleZOrder,
  toggleDrawPenKind,
}: UseCanvasShortcutsArgs): void {
  // "T" shortcut — toggle text-placement tool mode
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (!matchesAction(e, 'canvas.add-text')) return;
      const active = document.activeElement;
      if (active) {
        const tag = active.tagName.toLowerCase();
        if (tag === 'input' || tag === 'textarea') return;
        if ((active as HTMLElement).isContentEditable) return;
        if (active.closest('[role="dialog"]') || active.closest('[data-radix-popper-content-wrapper]')) return;
      }
      e.preventDefault();
      setActiveTool((prev) => (prev === 'text' ? 'select' : 'text'));
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, []);

  // Z-order shortcuts: Cmd/Ctrl + ] / [ (with Shift for front/back).
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      let op: 'front' | 'back' | 'forward' | 'backward' | null = null;
      if (matchesAction(e, 'canvas.bring-to-front')) op = 'front';
      else if (matchesAction(e, 'canvas.send-to-back')) op = 'back';
      else if (matchesAction(e, 'canvas.bring-forward')) op = 'forward';
      else if (matchesAction(e, 'canvas.send-backward')) op = 'backward';
      if (!op) return;
      const active = document.activeElement;
      if (active) {
        const tag = active.tagName.toLowerCase();
        if (tag === 'input' || tag === 'textarea') return;
        if ((active as HTMLElement).isContentEditable) return;
        if (active.closest('[role="dialog"]') || active.closest('[data-radix-popper-content-wrapper]')) return;
      }
      e.preventDefault();
      handleZOrder(op);
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [handleZOrder]);

  // Tool shortcuts: V select, P pen, H highlighter, Escape leaves draw/text
  useEffect(() => {
    const isTypingTarget = () => {
      const active = document.activeElement;
      if (!active) return false;
      const tag = active.tagName.toLowerCase();
      if (tag === 'input' || tag === 'textarea') return true;
      if ((active as HTMLElement).isContentEditable) return true;
      if (active.closest('[role="dialog"]') || active.closest('[data-radix-popper-content-wrapper]')) return true;
      return false;
    };

    const handler = (e: KeyboardEvent) => {
      if (isTypingTarget()) return;

      if (e.key === 'v' || e.key === 'V') {
        setActiveTool('select');
        return;
      }
      if (e.key === 'p' || e.key === 'P') {
        e.preventDefault();
        toggleDrawPenKind('pen');
        return;
      }
      if (e.key === 'h' || e.key === 'H') {
        e.preventDefault();
        toggleDrawPenKind('highlight');
        return;
      }
      if (activeTool !== 'select' && e.key === 'Escape') {
        setActiveTool('select');
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [activeTool, toggleDrawPenKind]);
}
