'use client';

import { useCallback, useEffect, useState } from 'react';
import { History } from 'lucide-react';
import { toast } from 'sonner';

import { useDevModeStore } from '../lib/dev-mode-store';
import { playgroundFetch } from '../lib/playground-fetch';
import { VARIANTS_CHANGED_EVENT } from '../lib/spawn-variant-nodes';
import { Tooltip, TooltipContent, TooltipTrigger } from '../ui/tooltip';

/**
 * One place to see what the design assistant has been doing — run history in
 * plain language, with the actions that make failures recoverable: Try again,
 * bring back set-aside designs, and the log tail for debugging (dev mode).
 * Follows the poll-while-open pattern (PagePreviewCoverage) rather than a
 * store: history is server truth, the panel is just a window onto it.
 */

interface RunRow {
  runId: string;
  kind: 'generate' | 'refine' | 'promote' | 'enrich';
  slot: string;
  prompt: string;
  count: number;
  status: 'queued' | 'generating' | 'validating' | 'retrying' | 'done' | 'failed';
  createdIds: string[];
  failedIds: string[];
  warnings: string[];
  error: string | null;
  queuedAt: number;
  endedAt: number | null;
  quarantineTrashId?: string;
  sourceNodeId?: string;
  baseVariantId?: string;
}

const VARIANTS_API = '/playground/api/variants';
const POLL_MS = 3000;
const LIVE = new Set(['queued', 'generating', 'validating', 'retrying']);

function timeAgo(ts: number | null): string {
  if (!ts) return '';
  const mins = Math.round((Date.now() - ts) / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.round(mins / 60);
  return hours < 24 ? `${hours}h ago` : `${Math.round(hours / 24)}d ago`;
}

/** Plain-language one-liner for a run. */
function describe(run: RunRow): string {
  const what =
    run.kind === 'promote'
      ? `Keeping “${run.baseVariantId ?? run.prompt}” as the real design`
      : run.kind === 'refine'
        ? `Improving “${run.baseVariantId}”`
        : run.kind === 'enrich'
          ? `Learning about the ${run.slot} section`
          : `New ${run.slot} designs`;
  switch (run.status) {
    case 'queued':
      return `${what} — waiting in line`;
    case 'generating':
      return `${what} — working…`;
    case 'validating':
      return `${what} — making sure they work…`;
    case 'retrying':
      return `${what} — fixing problems…`;
    case 'failed':
      return `${what} — didn't work out`;
    case 'done': {
      if (run.kind === 'promote') return `${what} — ready to confirm`;
      if (run.kind === 'enrich') return `${what} — done`;
      const ready = run.createdIds.length;
      const failed = run.failedIds.length;
      return failed > 0
        ? `${what} — ${ready} ready, ${failed} set aside`
        : `${what} — ${ready} ready`;
    }
  }
}

export function ActivityPanel() {
  const [open, setOpen] = useState(false);
  const [runs, setRuns] = useState<RunRow[]>([]);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [logTail, setLogTail] = useState<string>('');
  const [seenFailures, setSeenFailures] = useState<Set<string>>(new Set());
  const devMode = useDevModeStore((s) => s.enabled);

  const load = useCallback(async () => {
    try {
      const res = await playgroundFetch(`${VARIANTS_API}?action=runs`);
      const data = (await res.json().catch(() => null)) as {
        success?: boolean;
        runs?: RunRow[];
      } | null;
      if (data?.success && Array.isArray(data.runs)) setRuns(data.runs);
    } catch {
      /* server unreachable — keep the last list */
    }
  }, []);

  // Poll while open; one background load on mount for the unread dot.
  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => {
    if (!open) return;
    void load();
    const interval = window.setInterval(() => void load(), POLL_MS);
    return () => window.clearInterval(interval);
  }, [open, load]);
  useEffect(() => {
    if (open) setSeenFailures(new Set(runs.filter((r) => r.status === 'failed').map((r) => r.runId)));
  }, [open, runs]);

  const unseenFailures = runs.filter(
    (r) => r.status === 'failed' && !seenFailures.has(r.runId),
  ).length;
  const liveCount = runs.filter((r) => LIVE.has(r.status)).length;

  const retry = useCallback(
    async (run: RunRow) => {
      try {
        const res = await playgroundFetch(VARIANTS_API, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            slot: run.slot,
            prompt: run.prompt,
            count: run.count,
            baseVariantId: run.baseVariantId,
            sourceNodeId: run.sourceNodeId,
          }),
        });
        const data = (await res.json().catch(() => null)) as { success?: boolean; error?: string } | null;
        if (data?.success) {
          toast('Trying again — watch the bubbles for progress.');
          void load();
        } else {
          toast.error(data?.error ?? 'Could not start. Try from the chat bar.');
        }
      } catch {
        toast.error('Could not start. Try from the chat bar.');
      }
    },
    [load],
  );

  const bringBack = useCallback(
    async (run: RunRow) => {
      if (!run.quarantineTrashId) return;
      try {
        const res = await playgroundFetch(VARIANTS_API, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ restoreTrashId: run.quarantineTrashId }),
        });
        const data = (await res.json().catch(() => null)) as { success?: boolean; restored?: string[] } | null;
        if (data?.success && data.restored?.length) {
          window.dispatchEvent(new CustomEvent(VARIANTS_CHANGED_EVENT));
          toast.success(
            `Brought back ${data.restored.length} design${data.restored.length === 1 ? '' : 's'} — they may still have problems.`,
          );
          void load();
        } else {
          toast.error('Those designs are no longer recoverable.');
        }
      } catch {
        toast.error('Could not bring them back.');
      }
    },
    [load],
  );

  const showLog = useCallback(async (run: RunRow) => {
    setExpanded((prev) => (prev === run.runId ? null : run.runId));
    setLogTail('');
    try {
      const res = await playgroundFetch(
        `${VARIANTS_API}?action=run&runId=${encodeURIComponent(run.runId)}`,
      );
      const data = (await res.json().catch(() => null)) as { logTail?: string } | null;
      setLogTail(data?.logTail ?? '(no log)');
    } catch {
      setLogTail('(log unavailable)');
    }
  }, []);

  return (
    <div className="relative">
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            onClick={() => setOpen((v) => !v)}
            className="relative p-2 text-stone-500 transition-colors hover:bg-stone-200/60 hover:text-stone-800"
            aria-label="Design activity"
          >
            <History className="h-[18px] w-[18px]" />
            {liveCount > 0 && (
              <span className="absolute right-1 top-1 size-2 animate-pulse rounded-full bg-fuchsia-500" />
            )}
            {liveCount === 0 && unseenFailures > 0 && (
              <span className="absolute right-1 top-1 size-2 rounded-full bg-amber-500" />
            )}
          </button>
        </TooltipTrigger>
        <TooltipContent side="bottom">
          <p>Design activity</p>
        </TooltipContent>
      </Tooltip>

      {open && (
        <div className="absolute right-0 top-full z-[9999] mt-1 w-96 rounded-xl border border-stone-200 bg-white shadow-xl">
          <div className="flex items-center justify-between border-b border-stone-100 px-3 py-2">
            <span className="text-xs font-semibold text-stone-700">Design activity</span>
            <button
              onClick={() => setOpen(false)}
              className="text-xs text-stone-400 hover:text-stone-600"
            >
              Close
            </button>
          </div>
          <div className="max-h-96 overflow-y-auto">
            {runs.length === 0 && (
              <p className="px-3 py-6 text-center text-xs text-stone-400">
                Nothing yet — select a page and ask for design versions in the chat bar.
              </p>
            )}
            {runs.map((run) => (
              <div key={run.runId} className="border-b border-stone-50 px-3 py-2">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p
                      className={`text-xs ${run.status === 'failed' ? 'text-amber-700' : 'text-stone-700'}`}
                    >
                      {describe(run)}
                    </p>
                    {run.status === 'failed' && run.error && (
                      <p className="mt-0.5 text-[11px] text-stone-500">{run.error}</p>
                    )}
                    <p className="mt-0.5 text-[10px] text-stone-400">
                      {timeAgo(run.endedAt ?? run.queuedAt)}
                    </p>
                  </div>
                  <div className="flex flex-none flex-col items-end gap-1">
                    {run.status === 'failed' && run.kind !== 'enrich' && run.kind !== 'promote' && (
                      <button
                        onClick={() => void retry(run)}
                        className="rounded-md border border-stone-200 px-2 py-0.5 text-[10px] font-medium text-stone-600 hover:bg-stone-50"
                      >
                        Try again
                      </button>
                    )}
                    {run.quarantineTrashId && (
                      <button
                        onClick={() => void bringBack(run)}
                        className="rounded-md border border-stone-200 px-2 py-0.5 text-[10px] text-stone-500 hover:bg-stone-50"
                        title="Restore the set-aside designs (they may still have problems)"
                      >
                        Bring back set-aside
                      </button>
                    )}
                    {devMode && (
                      <button
                        onClick={() => void showLog(run)}
                        className="text-[10px] text-stone-400 hover:text-stone-600"
                      >
                        {expanded === run.runId ? 'Hide details' : 'Show technical details'}
                      </button>
                    )}
                  </div>
                </div>
                {expanded === run.runId && (
                  <pre className="mt-2 max-h-40 overflow-auto rounded-md bg-stone-50 p-2 font-mono text-[9px] leading-relaxed text-stone-600">
                    {logTail || 'Loading…'}
                  </pre>
                )}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
