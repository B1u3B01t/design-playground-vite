'use client';

import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { toast } from 'sonner';

import { playgroundFetch } from '../../lib/playground-fetch';
import {
  beginSlotPick,
  flashCandidateRect,
  PICK_SLOT_REQUEST_EVENT,
  SELECT_SECTION_EVENT,
  type PickCandidate,
  type PickSlotRequestPayload,
  type SelectSectionPayload,
} from '../../lib/pick-slot';
import { VARIANTS_CHANGED_EVENT } from '../../lib/spawn-variant-nodes';

/**
 * "Make a part of this page changeable" — the UI half of point-and-pick.
 *
 * Button (page-node controls) → pick mode inside the iframe (lib/pick-slot) →
 * the clicked point's component candidates go to the server resolver → exactly
 * one swappable match creates the section immediately; several matches open the
 * "Which part do you mean?" popover (hovering an option highlights its region
 * in the live preview). Everything is named in plain language — component
 * names are humanized, file paths never shown.
 */

interface ResolvedCandidate {
  name: string;
  path: string;
  export: string;
  swappable: boolean;
  reason?: 'no-plain-import' | 'already-a-slot';
  existingSlot?: string;
  existingLabel?: string;
  /** From the matching pick candidate — drives hover highlight + slot sizing. */
  rect?: PickCandidate['rect'];
  className?: string;
}

interface SlotPickerControlProps {
  iframeRef: RefObject<HTMLIFrameElement | null>;
  /** Selected page node with a loaded frame. */
  active: boolean;
  nodeId: string | null;
  /** Overlay must not swallow iframe mouse events while picking. */
  onPickingChange?: (picking: boolean) => void;
}

const SLOTS_API = '/playground/api/slots';

function humanize(name: string): string {
  const words = name
    .replace(/Impl$/, '')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export function SlotPickerControl({
  iframeRef,
  active,
  nodeId,
  onPickingChange,
}: SlotPickerControlProps) {
  const [picking, setPicking] = useState(false);
  const [candidates, setCandidates] = useState<ResolvedCandidate[] | null>(null);
  const [busy, setBusy] = useState(false);
  const cancelPickRef = useRef<(() => void) | null>(null);

  const setPickingState = useCallback(
    (value: boolean) => {
      setPicking(value);
      onPickingChange?.(value);
    },
    [onPickingChange],
  );

  const createSlot = useCallback(
    async (candidate: ResolvedCandidate) => {
      setBusy(true);
      try {
        const res = await playgroundFetch(SLOTS_API, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: candidate.name,
            export: candidate.export,
            path: candidate.path,
            rootClassName: candidate.className || undefined,
            rootWidth: candidate.rect?.width,
          }),
        });
        const data = (await res.json().catch(() => null)) as {
          success?: boolean;
          slot?: { label?: string; slot?: string };
          error?: string;
        } | null;
        if (data?.success && data.slot) {
          const label = data.slot.label ?? humanize(candidate.export);
          window.dispatchEvent(new CustomEvent(VARIANTS_CHANGED_EVENT));
          toast.success(
            `“${label}” can now be redesigned. Ask for versions in the chat bar below.`,
            { duration: 8000 },
          );
        } else {
          toast.error(data?.error ?? 'Could not make that part changeable.');
        }
      } catch (e) {
        toast.error(e instanceof Error ? e.message : 'Could not make that part changeable.');
      } finally {
        setBusy(false);
        setCandidates(null);
        if (iframeRef.current) flashCandidateRect(iframeRef.current, null);
      }
    },
    [iframeRef],
  );

  const selectExistingSection = useCallback(
    (slot: string, label: string) => {
      setCandidates(null);
      if (iframeRef.current) flashCandidateRect(iframeRef.current, null);
      window.dispatchEvent(
        new CustomEvent<SelectSectionPayload>(SELECT_SECTION_EVENT, { detail: { slot } }),
      );
      toast.success(
        `“${label}” is ready in the chat bar below — describe what you'd like to try.`,
        { duration: 7000 },
      );
    },
    [iframeRef],
  );

  const handlePicked = useCallback(
    async (picked: PickCandidate[]) => {
      setPickingState(false);
      try {
        const res = await playgroundFetch(`${SLOTS_API}?action=resolve`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ names: picked.map((c) => c.name) }),
        });
        const data = (await res.json().catch(() => null)) as {
          success?: boolean;
          candidates?: Omit<ResolvedCandidate, 'rect' | 'className'>[];
        } | null;
        const resolved = (data?.candidates ?? []).map((c) => {
          const pick = picked.find((p) => p.name === c.name);
          return { ...c, rect: pick?.rect, className: pick?.className };
        });
        // Preserve pick order: nearest component first.
        resolved.sort(
          (a, b) =>
            picked.findIndex((p) => p.name === a.name) - picked.findIndex((p) => p.name === b.name),
        );
        if (resolved.length === 0) {
          toast.error("Couldn't identify that part — try clicking its title or main content.");
          return;
        }
        // Clicked a part that's ALREADY changeable → don't dead-end; select
        // that section in the chat bar and say so.
        const [nearest] = resolved;
        if (nearest.reason === 'already-a-slot' && nearest.existingSlot) {
          selectExistingSection(nearest.existingSlot, nearest.existingLabel ?? nearest.existingSlot);
          return;
        }
        const swappable = resolved.filter((c) => c.swappable);
        if (swappable.length === 1) {
          void createSlot(swappable[0]);
          return;
        }
        setCandidates(resolved);
      } catch {
        toast.error("Couldn't identify that part — try again.");
      }
    },
    [createSlot, setPickingState, selectExistingSection],
  );

  const startPicking = useCallback(() => {
    const iframe = iframeRef.current;
    if (!iframe || picking) return;
    setCandidates(null);
    setPickingState(true);
    // Overlay removal must land before listeners attach — next frame.
    requestAnimationFrame(() => {
      cancelPickRef.current = beginSlotPick(iframe, {
        onPick: (picked) => void handlePicked(picked),
        onCancel: () => {
          setPickingState(false);
          toast("Couldn't identify that part — try clicking its title or main content.");
        },
      });
    });
  }, [iframeRef, picking, handlePicked, setPickingState]);

  // The chat bar's "Make another part changeable…" targets this node by id.
  useEffect(() => {
    const handler = (e: Event) => {
      const detail = (e as CustomEvent<PickSlotRequestPayload>).detail;
      if (detail?.nodeId && detail.nodeId === nodeId) startPicking();
    };
    window.addEventListener(PICK_SLOT_REQUEST_EVENT, handler);
    return () => window.removeEventListener(PICK_SLOT_REQUEST_EVENT, handler);
  }, [nodeId, startPicking]);

  // Leaving the node (deselect) cancels a pending pick.
  useEffect(() => {
    if (!active && picking) {
      cancelPickRef.current?.();
      setPickingState(false);
    }
  }, [active, picking, setPickingState]);

  if (!active) return null;

  return (
    <div className="relative nodrag nopan">
      <button
        type="button"
        onMouseDown={(e) => e.preventDefault()}
        onClick={startPicking}
        className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[10px] font-medium transition-colors ${
          picking
            ? 'border-fuchsia-400 bg-fuchsia-50 text-fuchsia-700'
            : 'border-stone-200 bg-white text-stone-600 hover:bg-stone-50'
        }`}
        title="Pick a part of this page to make it redesignable"
      >
        ✛ {picking ? 'Click a part of the page…' : 'New section'}
      </button>

      {candidates && (
        <div className="absolute right-0 top-full z-20 mt-1 w-64 rounded-lg border border-stone-200 bg-white p-2 shadow-lg nodrag nowheel">
          <p className="mb-1.5 text-[11px] font-medium text-stone-700">Which part do you mean?</p>
          <div className="flex flex-col gap-1">
            {candidates.map((c) => (
              <button
                key={`${c.name}:${c.path}`}
                type="button"
                disabled={busy || (!c.swappable && c.reason !== 'already-a-slot')}
                onMouseEnter={() => {
                  if (iframeRef.current && c.rect) flashCandidateRect(iframeRef.current, c.rect);
                }}
                onMouseLeave={() => {
                  if (iframeRef.current) flashCandidateRect(iframeRef.current, null);
                }}
                onClick={() => {
                  if (c.reason === 'already-a-slot' && c.existingSlot) {
                    selectExistingSection(c.existingSlot, c.existingLabel ?? c.existingSlot);
                  } else if (c.swappable) {
                    void createSlot(c);
                  }
                }}
                className={`rounded-md px-2 py-1.5 text-left text-[11px] transition-colors ${
                  c.swappable || c.reason === 'already-a-slot'
                    ? 'text-stone-700 hover:bg-fuchsia-50'
                    : 'cursor-default text-stone-400'
                }`}
              >
                <span className="font-medium">{humanize(c.name)}</span>
                {c.reason === 'already-a-slot' && (
                  <span className="block text-[10px] text-emerald-600">
                    Already changeable — click to use it
                  </span>
                )}
                {!c.swappable && c.reason !== 'already-a-slot' && (
                  <span className="block text-[10px]">Can't be made changeable yet</span>
                )}
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={() => {
              setCandidates(null);
              if (iframeRef.current) flashCandidateRect(iframeRef.current, null);
            }}
            className="mt-1.5 w-full rounded-md border border-stone-200 px-2 py-1 text-[10px] text-stone-500 hover:bg-stone-50"
          >
            Cancel
          </button>
        </div>
      )}
    </div>
  );
}
