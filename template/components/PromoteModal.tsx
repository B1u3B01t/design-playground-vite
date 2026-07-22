'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { toast } from 'sonner';

import { playgroundFetch } from '../lib/playground-fetch';
import { VARIANTS_CHANGED_EVENT } from '../lib/spawn-variant-nodes';

/**
 * "Keep this design" — confirm-before-write promotion.
 *
 * Opening the modal STAGES the change (an agent rewrites a copy of the real
 * component to use this design; nothing in src/ is touched). The user then sees
 * a plain-language summary — the diff is behind a "See what changes" disclosure
 * — and only "Yes, use this design" writes the real file. Undo restores the
 * saved bytes.
 *
 * Rendered through a portal: React Flow nodes live inside a transformed pane,
 * which would trap a fixed-position overlay.
 */

interface PromoteModalProps {
  slot: string;
  variantId: string;
  onClose: () => void;
}

type Stage =
  | { kind: 'staging'; caption: string }
  | { kind: 'ready'; runId: string; diff: string; hostPath: string; slotLabel: string; warnings: string[] }
  | { kind: 'applied'; runId: string; slotLabel: string }
  | { kind: 'failed'; message: string };

const VARIANTS_API = '/playground/api/variants';
const PROMOTE_API = '/playground/api/promote';

export function PromoteModal({ slot, variantId, onClose }: PromoteModalProps) {
  const [stage, setStage] = useState<Stage>({
    kind: 'staging',
    caption: 'Preparing this design for your app…',
  });
  const [showDiff, setShowDiff] = useState(false);
  const [busy, setBusy] = useState(false);
  const stoppedRef = useRef(false);

  // ── Stage on mount: POST → poll the run → fetch the diff ─────────────────
  useEffect(() => {
    stoppedRef.current = false;
    void (async () => {
      try {
        const res = await playgroundFetch(PROMOTE_API, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ slot, variantId }),
        });
        const data = (await res.json().catch(() => null)) as {
          success?: boolean;
          runId?: string;
          error?: string;
        } | null;
        if (!res.ok || !data?.success || !data.runId) {
          setStage({ kind: 'failed', message: data?.error ?? 'Could not prepare this design.' });
          return;
        }
        const runId = data.runId;
        const poll = async (): Promise<void> => {
          if (stoppedRef.current) return;
          try {
            const runRes = await playgroundFetch(
              `${VARIANTS_API}?action=run&runId=${encodeURIComponent(runId)}`,
            );
            const runData = (await runRes.json().catch(() => null)) as {
              run?: { status: string; error: string | null; warnings: string[] };
            } | null;
            const run = runData?.run;
            if (run?.status === 'failed') {
              setStage({
                kind: 'failed',
                message: run.error ?? 'Could not prepare this design. Nothing in your app changed.',
              });
              return;
            }
            if (run?.status === 'done') {
              const resultRes = await playgroundFetch(
                `${PROMOTE_API}?action=result&runId=${encodeURIComponent(runId)}`,
              );
              const result = (await resultRes.json().catch(() => null)) as {
                success?: boolean;
                diff?: string;
                hostPath?: string;
                slotLabel?: string;
              } | null;
              if (!result?.success) {
                setStage({ kind: 'failed', message: 'Could not read the prepared change.' });
                return;
              }
              setStage({
                kind: 'ready',
                runId,
                diff: result.diff ?? '',
                hostPath: result.hostPath ?? '',
                slotLabel: result.slotLabel ?? slot,
                warnings: run.warnings ?? [],
              });
              return;
            }
            if (run) {
              setStage({
                kind: 'staging',
                caption:
                  run.status === 'validating'
                    ? 'Making sure it works…'
                    : run.status === 'queued'
                      ? 'Waiting for another task to finish…'
                      : 'Rewriting the real component to use this design…',
              });
            }
          } catch {
            /* transient — keep polling */
          }
          window.setTimeout(() => void poll(), 2000);
        };
        window.setTimeout(() => void poll(), 2000);
      } catch (e) {
        setStage({
          kind: 'failed',
          message: e instanceof Error ? e.message : 'Could not prepare this design.',
        });
      }
    })();
    return () => {
      stoppedRef.current = true;
    };
  }, [slot, variantId]);

  const apply = useCallback(async () => {
    if (stage.kind !== 'ready') return;
    setBusy(true);
    try {
      const res = await playgroundFetch(`${PROMOTE_API}?action=apply`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ runId: stage.runId }),
      });
      const data = (await res.json().catch(() => null)) as {
        success?: boolean;
        stale?: boolean;
        error?: string;
      } | null;
      if (data?.success) {
        window.dispatchEvent(new CustomEvent(VARIANTS_CHANGED_EVENT));
        setStage({ kind: 'applied', runId: stage.runId, slotLabel: stage.slotLabel });
      } else {
        setStage({
          kind: 'failed',
          message:
            data?.error ??
            'Could not apply this design. Nothing in your app changed.',
        });
      }
    } finally {
      setBusy(false);
    }
  }, [stage]);

  const revert = useCallback(async () => {
    if (stage.kind !== 'applied') return;
    setBusy(true);
    try {
      const res = await playgroundFetch(`${PROMOTE_API}?action=revert`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ runId: stage.runId }),
      });
      const data = (await res.json().catch(() => null)) as { success?: boolean; error?: string } | null;
      if (data?.success) {
        window.dispatchEvent(new CustomEvent(VARIANTS_CHANGED_EVENT));
        toast.success('Put back the way it was.');
        onClose();
      } else {
        toast.error(data?.error ?? 'Could not undo.');
      }
    } finally {
      setBusy(false);
    }
  }, [stage, onClose]);

  const body = (() => {
    switch (stage.kind) {
      case 'staging':
        return (
          <div className="flex flex-col items-center gap-3 py-8">
            <div className="size-6 animate-spin rounded-full border-2 border-fuchsia-600 border-t-transparent" />
            <p className="text-sm text-stone-600">{stage.caption}</p>
            <p className="text-xs text-stone-400">Nothing in your app changes until you confirm.</p>
          </div>
        );
      case 'failed':
        return (
          <div className="flex flex-col gap-3 py-4">
            <p className="text-sm text-stone-700">{stage.message}</p>
            <button
              type="button"
              onClick={onClose}
              className="self-end rounded-lg border border-stone-200 px-3 py-1.5 text-sm text-stone-600 hover:bg-stone-50"
            >
              Close
            </button>
          </div>
        );
      case 'applied':
        return (
          <div className="flex flex-col gap-4 py-4">
            <p className="text-sm text-stone-700">
              Done — the <span className="font-semibold">{stage.slotLabel}</span> section of your app
              now uses this design.
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => void revert()}
                className="rounded-lg border border-stone-200 px-3 py-1.5 text-sm text-stone-600 hover:bg-stone-50 disabled:opacity-60"
              >
                Put it back the way it was
              </button>
              <button
                type="button"
                onClick={onClose}
                className="rounded-lg bg-stone-900 px-4 py-1.5 text-sm font-medium text-white hover:bg-stone-700"
              >
                Great
              </button>
            </div>
          </div>
        );
      case 'ready':
        return (
          <div className="flex flex-col gap-3 py-2">
            <p className="text-sm text-stone-700">
              Make this the real design? The{' '}
              <span className="font-semibold">{stage.slotLabel}</span> section of your app will use
              this layout from now on.
            </p>
            <p className="text-xs text-stone-500">
              Your current design is saved — you can undo anytime.
            </p>
            {stage.warnings.length > 0 && (
              <p className="rounded-md border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-xs text-amber-700">
                {stage.warnings.join(' · ')}
              </p>
            )}
            <button
              type="button"
              onClick={() => setShowDiff((v) => !v)}
              className="self-start text-xs text-stone-500 underline-offset-2 hover:underline"
            >
              {showDiff ? 'Hide the technical changes' : 'See what changes (technical)'}
            </button>
            {showDiff && (
              <pre className="max-h-64 overflow-auto rounded-md border border-stone-200 bg-stone-50 p-2 font-mono text-[10px] leading-relaxed text-stone-700">
                {stage.diff || '(no changes)'}
              </pre>
            )}
            <div className="mt-1 flex justify-end gap-2">
              <button
                type="button"
                onClick={onClose}
                className="rounded-lg border border-stone-200 px-3 py-1.5 text-sm text-stone-600 hover:bg-stone-50"
              >
                Not yet
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void apply()}
                className="rounded-lg bg-fuchsia-600 px-4 py-1.5 text-sm font-medium text-white hover:bg-fuchsia-700 disabled:opacity-60"
              >
                {busy ? 'Applying…' : 'Yes, use this design'}
              </button>
            </div>
          </div>
        );
    }
  })();

  return createPortal(
    <div
      className="fixed inset-0 z-[10000] flex items-center justify-center bg-black/30 p-4"
      onClick={(e) => {
        // Backdrop closes only in safe states — never mid-apply.
        if (e.target === e.currentTarget && stage.kind !== 'applied' && !busy) onClose();
      }}
    >
      <div className="w-full max-w-md rounded-xl border border-stone-200 bg-white p-4 shadow-2xl">
        <h2 className="mb-1 text-base font-semibold text-stone-900">Keep this design</h2>
        {body}
      </div>
    </div>,
    document.body,
  );
}
