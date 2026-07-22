import { useEffect, useRef, useState, type RefObject } from 'react';

/**
 * Reads the preview API coverage log the host app records inside the iframe
 * (`window.__pgPreviewCoverage`, same-origin) and surfaces it on the page node:
 *
 *  - which endpoints the page hit and whether a fixture covered them, so a
 *    hollow page (lots of misses) is visible instead of silently empty;
 *  - a "Live data" badge when NO coverage was recorded, which means the mock
 *    session isn't active (a real login won) — the iframe is hitting the real
 *    backend. (The host only records coverage while the mock is active.)
 */

interface CoverageEntry {
  method: string;
  path: string;
  matched: boolean;
}

interface CoverageSummary {
  /** True once we've observed the iframe's coverage global at least once. */
  observed: boolean;
  mocked: number;
  missed: string[];
}

const POLL_MS = 1500;

function readCoverage(iframe: HTMLIFrameElement | null): CoverageEntry[] | null {
  try {
    const cw = iframe?.contentWindow as
      | (Window & { __pgPreviewCoverage?: CoverageEntry[] })
      | null
      | undefined;
    if (!cw) return null;
    // Accessing this on a cross-origin frame throws — caught below.
    return cw.__pgPreviewCoverage ?? null;
  } catch {
    return null;
  }
}

function summarize(entries: CoverageEntry[]): CoverageSummary {
  const seen = new Set<string>();
  let mocked = 0;
  const missed: string[] = [];
  for (const e of entries) {
    const key = `${e.method} ${e.path}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (e.matched) mocked += 1;
    else missed.push(`${e.method.toUpperCase()} ${e.path}`);
  }
  return { observed: true, mocked, missed };
}

interface PagePreviewCoverageProps {
  iframeRef: RefObject<HTMLIFrameElement | null>;
  /** Poll only while the node is selected and the frame has loaded. */
  active: boolean;
}

export function PagePreviewCoverage({ iframeRef, active }: PagePreviewCoverageProps) {
  const [summary, setSummary] = useState<CoverageSummary | null>(null);
  const [expanded, setExpanded] = useState(false);
  // Give the page a moment to fire its calls before we call an empty log "live".
  const firstReadAtRef = useRef<number | null>(null);

  useEffect(() => {
    if (!active) {
      setSummary(null);
      firstReadAtRef.current = null;
      return;
    }
    firstReadAtRef.current = Date.now();
    const read = () => {
      const entries = readCoverage(iframeRef.current);
      if (entries === null) {
        // No global yet. After a grace period, an absent log means the mock
        // never engaged → the frame is on a real session (live data).
        const elapsed = Date.now() - (firstReadAtRef.current ?? Date.now());
        setSummary(elapsed > POLL_MS * 2 ? { observed: false, mocked: 0, missed: [] } : null);
        return;
      }
      setSummary(summarize(entries));
    };
    read();
    const timer = setInterval(read, POLL_MS);
    return () => clearInterval(timer);
  }, [active, iframeRef]);

  if (!active || !summary) return null;

  // No coverage recorded → real session behind the preview.
  if (!summary.observed) {
    return (
      <span
        className="rounded-md bg-amber-100 px-1.5 py-0.5 text-[10px] font-medium text-amber-700 nodrag"
        title="No preview fixtures were used — this frame is running a real session against the real backend. Tick “Force mock” to preview against fixtures."
      >
        Live data
      </span>
    );
  }

  // Quiet success: full coverage shows nothing — only problems get a badge.
  const hasMisses = summary.missed.length > 0;
  if (!hasMisses) return null;
  return (
    <div className="relative nodrag">
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className="cursor-pointer rounded-md bg-red-100 px-1.5 py-0.5 text-[10px] font-medium text-red-700 hover:bg-red-200"
        title="Some endpoints this page needs have no fixture — it may render partially empty. Click to list them."
      >
        {summary.missed.length} missing
      </button>
      {expanded && hasMisses && (
        <div className="absolute right-0 top-full z-10 mt-1 max-h-48 w-64 overflow-auto rounded-md border border-stone-200 bg-white p-2 shadow-md">
          <p className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-stone-400">
            Unmocked endpoints
          </p>
          <ul className="space-y-0.5">
            {summary.missed.map((m) => (
              <li key={m} className="break-all font-mono text-[10px] text-stone-600">
                {m}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
