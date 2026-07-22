'use client';

/**
 * First-run onboarding wizard.
 *
 * Appears (as a floating panel over the canvas) after the provider gate has
 * passed, until every step is done/skipped or the user dismisses it. Steps:
 *
 *   1. Provider — already chosen via ProviderSetupScreen; shown as done.
 *   2. Discovery — one AI enrich pass over the static inventory.
 *   3. Mock data — sequential per-component analyze runs over a user-editable
 *      selection (writes data/*.mockData.ts, flips entries to 'added').
 *   4. Page previews — the AI preview-seam step: an agent proposes host-file
 *      edits (new files direct, existing files as diffs) which the user
 *      applies or discards here. See server/onboarding.ts.
 *
 * The design guide (DESIGN.md) generates in PARALLEL via PlaygroundClient's
 * existing autogen effect — the wizard only displays its status.
 *
 * Steps run "one after another": discovery starts automatically as soon as
 * the wizard appears (picking a provider on the gate was the consent moment),
 * flows into the mock-data checklist, and finishing mock data auto-starts the
 * seam agent. The genuine decision points (component selection, diff review)
 * pause for the user.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronRight,
  Loader2,
  Minus,
  Sparkles,
  X,
} from 'lucide-react';
import { fetchJson, playgroundFetch } from '../../lib/playground-fetch';
import { getProviderFields } from '../../lib/generation-body';
import { requireCursorAuthForProvider } from '../../lib/require-cursor-auth';
import { initRegistryFromDiscovery } from '../../registry';

type StepStatus = 'pending' | 'running' | 'done' | 'failed' | 'skipped';
type StepId = 'discovery' | 'mockData' | 'previewSeam' | 'designMd';

interface StepInfo {
  status: StepStatus;
  effectiveStatus: StepStatus;
  detail?: string;
}

interface SeamEdit {
  path: string;
  diff: string;
  missing?: boolean;
}

interface OnboardingResponse {
  provider: string | null;
  dismissed: boolean;
  complete: boolean;
  steps: Record<StepId, StepInfo>;
  facts: {
    discoveryEntries: number;
    addedCount: number;
    mockDataCount: number;
    seamDeclared: boolean;
    designMdExists: boolean;
  };
  seam: {
    running: boolean;
    error: string | null;
    logTail: string;
    proposal: null | { summary: string; newFiles: string[]; edits: SeamEdit[] };
  };
}

interface DiscoveryEntryLite {
  id: string;
  name: string;
  path: string;
  type: 'page' | 'component';
  status: string;
}

const MAX_PRESELECTED = 10;
const POLL_MS = 3000;

async function patchOnboarding(body: {
  provider?: string;
  dismissed?: boolean;
  steps?: Partial<Record<StepId, StepStatus>>;
}): Promise<void> {
  await fetchJson('/playground/api/onboarding', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

/** Shallow-first ordering: fewer path segments = more likely a core component. */
function selectionOrder(a: DiscoveryEntryLite, b: DiscoveryEntryLite): number {
  const depth = (p: string) => p.split('/').length;
  return depth(a.path) - depth(b.path) || a.name.localeCompare(b.name);
}

function StatusIcon({ status, active }: { status: StepStatus; active: boolean }) {
  if (status === 'done') {
    return (
      <span className="flex h-5 w-5 items-center justify-center rounded-full bg-emerald-100">
        <Check className="h-3 w-3 text-emerald-600" />
      </span>
    );
  }
  if (status === 'skipped') {
    return (
      <span className="flex h-5 w-5 items-center justify-center rounded-full bg-stone-100">
        <Minus className="h-3 w-3 text-stone-400" />
      </span>
    );
  }
  if (status === 'failed') {
    return (
      <span className="flex h-5 w-5 items-center justify-center rounded-full bg-red-100">
        <X className="h-3 w-3 text-red-500" />
      </span>
    );
  }
  if (status === 'running' || active) {
    return (
      <span className="flex h-5 w-5 items-center justify-center">
        <Loader2 className="h-4 w-4 animate-spin text-stone-500" />
      </span>
    );
  }
  return <span className="h-5 w-5 rounded-full border-2 border-stone-200" />;
}

function DiffView({ diff }: { diff: string }) {
  return (
    <pre className="max-h-52 overflow-auto rounded-md bg-stone-900 p-2 font-mono text-[10px] leading-relaxed">
      {diff.split('\n').map((line, i) => {
        const color = line.startsWith('+++') || line.startsWith('---')
          ? 'text-stone-400'
          : line.startsWith('@@')
            ? 'text-violet-400'
            : line.startsWith('+')
              ? 'text-emerald-400'
              : line.startsWith('-')
                ? 'text-red-400'
                : 'text-stone-300';
        return (
          <div key={i} className={color}>
            {line || ' '}
          </div>
        );
      })}
    </pre>
  );
}

export default function OnboardingWizard({
  activeProvider,
  designAutogen,
  designAutogenElapsed,
}: {
  activeProvider: string;
  designAutogen: string;
  designAutogenElapsed: number;
}) {
  const [ob, setOb] = useState<OnboardingResponse | null>(null);
  const [busy, setBusy] = useState<null | 'discovery' | 'analyze' | 'seam'>(null);
  const [collapsed, setCollapsed] = useState(false);
  const [entries, setEntries] = useState<DiscoveryEntryLite[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [selectionOpen, setSelectionOpen] = useState(false);
  const [analyzeProgress, setAnalyzeProgress] = useState<{
    done: number;
    total: number;
    current: string | null;
    failed: string[];
  }>({ done: 0, total: 0, current: null, failed: [] });
  const [openDiff, setOpenDiff] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const mountedRef = useRef(true);
  const providerReportedRef = useRef(false);
  const discoveryAutoStartedRef = useRef(false);
  const seamAutoStartedRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const refresh = useCallback(async (): Promise<OnboardingResponse | null> => {
    const res = await fetchJson<OnboardingResponse>('/playground/api/onboarding');
    if (res.ok && res.data && mountedRef.current) {
      setOb(res.data);
      return res.data;
    }
    return null;
  }, []);

  // Initial load + record the chosen provider once.
  useEffect(() => {
    void refresh();
  }, [refresh]);
  useEffect(() => {
    if (providerReportedRef.current || !activeProvider) return;
    providerReportedRef.current = true;
    void patchOnboarding({ provider: activeProvider });
  }, [activeProvider]);

  // Load the discovered-entry checklist whenever mock data is the next step.
  const loadEntries = useCallback(async () => {
    const res = await fetchJson<{ entries?: DiscoveryEntryLite[] }>('/playground/api/discover');
    const list = (res.data?.entries ?? [])
      .filter((e) => e.type === 'component' && e.status !== 'added' && !e.path.startsWith('route:'))
      .sort(selectionOrder);
    if (!mountedRef.current) return;
    setEntries(list);
    setSelected(new Set(list.slice(0, MAX_PRESELECTED).map((e) => e.id)));
  }, []);

  useEffect(() => {
    if (!ob || busy) return;
    const needsChecklist =
      ob.steps.discovery.effectiveStatus === 'done' &&
      ob.steps.mockData.effectiveStatus === 'pending' &&
      entries.length === 0;
    if (needsChecklist) void loadEntries();
  }, [ob, busy, entries.length, loadEntries]);

  // ── Step: discovery ───────────────────────────────────────────────────────
  const runDiscovery = useCallback(async () => {
    setError(null);
    if (!(await requireCursorAuthForProvider(getProviderFields().provider))) return;
    setBusy('discovery');
    void patchOnboarding({ steps: { discovery: 'running' } });

    // The enrich POST holds its connection for the whole run — fire and
    // forget, then poll the GET for scanning=false.
    void playgroundFetch('/playground/api/discover', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(getProviderFields()),
    }).catch(() => {});

    await new Promise((r) => setTimeout(r, 2500));
    for (;;) {
      if (!mountedRef.current) return;
      const res = await fetchJson<{ scanning?: boolean }>('/playground/api/discover');
      if (res.ok && res.data?.scanning === false) break;
      await new Promise((r) => setTimeout(r, POLL_MS));
    }

    await patchOnboarding({ steps: { discovery: 'done' } });
    await loadEntries();
    if (mountedRef.current) setBusy(null);
    await refresh();
  }, [loadEntries, refresh]);

  // Kick discovery off automatically once the wizard is up — picking a
  // provider on the gate was the consent to run setup with the local agent.
  // One attempt only; if it bails (e.g. Cursor installed but not signed in),
  // the step's Start button remains as the manual path.
  useEffect(() => {
    if (!ob || ob.dismissed || ob.complete || busy) return;
    if (discoveryAutoStartedRef.current) return;
    if (ob.steps.discovery.effectiveStatus !== 'pending') return;
    discoveryAutoStartedRef.current = true;
    void runDiscovery();
  }, [ob, busy, runDiscovery]);

  // ── Step: mock data (sequential analyzes over the selection) ──────────────
  const runSeam = useCallback(async () => {
    setError(null);
    const providerFields = getProviderFields();
    if (!(await requireCursorAuthForProvider(providerFields.provider))) return;
    setBusy('seam');
    void patchOnboarding({ steps: { previewSeam: 'running' } });

    const started = await fetchJson('/playground/api/onboarding?action=preview-seam', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ provider: providerFields.provider, model: providerFields.model }),
    });
    if (!started.ok) {
      setError(started.error ?? 'Could not start the preview-seam agent.');
      setBusy(null);
      void patchOnboarding({ steps: { previewSeam: 'pending' } });
      return;
    }

    for (;;) {
      await new Promise((r) => setTimeout(r, POLL_MS));
      if (!mountedRef.current) return;
      const latest = await refresh();
      if (latest && !latest.seam.running) break;
    }
    if (mountedRef.current) setBusy(null);
    const latest = await refresh();
    if (latest?.seam.error) {
      void patchOnboarding({ steps: { previewSeam: 'failed' } });
      await refresh();
    }
  }, [refresh]);

  const runAnalyze = useCallback(async () => {
    setError(null);
    if (!(await requireCursorAuthForProvider(getProviderFields().provider))) return;
    const chosen = entries.filter((e) => selected.has(e.id));
    if (chosen.length === 0) return;

    setBusy('analyze');
    setAnalyzeProgress({ done: 0, total: chosen.length, current: chosen[0]?.name ?? null, failed: [] });
    void patchOnboarding({ steps: { mockData: 'running' } });

    const failed: string[] = [];
    for (let i = 0; i < chosen.length; i += 1) {
      const entry = chosen[i];
      if (!entry || !mountedRef.current) break;
      setAnalyzeProgress({ done: i, total: chosen.length, current: entry.name, failed: [...failed] });
      const res = await fetchJson('/playground/api/discover/analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: entry.id,
          path: entry.path,
          name: entry.name,
          type: entry.type,
          ...getProviderFields(),
        }),
      });
      if (!res.ok) failed.push(entry.name);
      window.dispatchEvent(new CustomEvent('playground:discovery-updated'));
    }
    setAnalyzeProgress({ done: chosen.length, total: chosen.length, current: null, failed });

    await patchOnboarding({
      steps: { mockData: failed.length === chosen.length ? 'failed' : 'done' },
    });
    try {
      await initRegistryFromDiscovery();
    } catch {
      /* registry refresh is best-effort */
    }
    window.dispatchEvent(new CustomEvent('playground:discovery-updated'));
    if (mountedRef.current) setBusy(null);
    const latest = await refresh();

    // Continue the pipeline: the seam step starts automatically once.
    if (
      latest &&
      latest.steps.previewSeam.effectiveStatus === 'pending' &&
      !seamAutoStartedRef.current
    ) {
      seamAutoStartedRef.current = true;
      void runSeam();
    }
  }, [entries, selected, refresh, runSeam]);

  const applySeam = useCallback(async () => {
    setError(null);
    const res = await fetchJson('/playground/api/onboarding?action=seam-apply', { method: 'POST' });
    if (!res.ok) setError(res.error ?? 'Applying the seam edits failed.');
    await refresh();
  }, [refresh]);

  const discardSeam = useCallback(async () => {
    await fetchJson('/playground/api/onboarding?action=seam-discard', { method: 'POST' });
    await patchOnboarding({ steps: { previewSeam: 'skipped' } });
    await refresh();
  }, [refresh]);

  const skipStep = useCallback(
    async (id: StepId) => {
      await patchOnboarding({ steps: { [id]: 'skipped' } });
      await refresh();
    },
    [refresh],
  );

  const dismiss = useCallback(async () => {
    await patchOnboarding({ dismissed: true });
    await refresh();
  }, [refresh]);

  if (!ob || ob.dismissed) return null;

  const steps = ob.steps;
  const designStatus: StepStatus =
    steps.designMd.effectiveStatus === 'skipped'
      ? 'skipped'
      : ob.facts.designMdExists || designAutogen === 'done'
        ? 'done'
        : designAutogen === 'running'
          ? 'running'
          : designAutogen === 'error'
            ? 'failed'
            : steps.designMd.effectiveStatus;

  const allDone =
    (['discovery', 'mockData', 'previewSeam'] as const).every(
      (id) => steps[id].effectiveStatus === 'done' || steps[id].effectiveStatus === 'skipped',
    ) && (designStatus === 'done' || designStatus === 'skipped' || designStatus === 'failed');

  if (ob.complete && !allDone) return null;

  const discoveryStatus = busy === 'discovery' ? 'running' : steps.discovery.effectiveStatus;
  const mockDataStatus = busy === 'analyze' ? 'running' : steps.mockData.effectiveStatus;
  const seamStatus = busy === 'seam' || ob.seam.running ? 'running' : steps.previewSeam.effectiveStatus;
  const seamProposal = ob.seam.proposal;
  const showChecklist =
    discoveryStatus === 'done' && mockDataStatus === 'pending' && entries.length > 0 && !busy;

  if (collapsed) {
    return (
      <button
        type="button"
        onClick={() => setCollapsed(false)}
        className="fixed right-4 top-16 z-[60] flex items-center gap-2 rounded-full border border-stone-200 bg-white px-3 py-1.5 text-xs font-medium text-stone-700 shadow-lg transition-colors hover:bg-stone-50"
        style={{ fontFamily: 'var(--pg-font-sans)' }}
      >
        {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin text-stone-500" /> : <Sparkles className="h-3.5 w-3.5 text-emerald-500" />}
        Setup{busy ? ' — running…' : ''}
      </button>
    );
  }

  return (
    <div
      className="fixed right-4 top-16 z-[60] flex w-[400px] max-w-[calc(100vw-2rem)] flex-col overflow-hidden rounded-2xl border border-stone-200 bg-white shadow-2xl"
      style={{ fontFamily: 'var(--pg-font-sans)', maxHeight: 'calc(100vh - 6rem)' }}
    >
      {/* Header */}
      <div className="flex items-center justify-between border-b border-stone-100 px-4 py-3">
        <div>
          <div className="flex items-center gap-1.5 text-sm font-semibold text-stone-800">
            <Sparkles className="h-4 w-4 text-emerald-500" />
            Set up your playground
          </div>
          <div className="mt-0.5 text-[11px] text-stone-500">
            Using {ob.provider ?? activeProvider} · runs locally, nothing leaves your machine
          </div>
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setCollapsed(true)}
            title="Minimize"
            className="rounded-md p-1 text-stone-400 transition-colors hover:bg-stone-100 hover:text-stone-600"
          >
            <ChevronDown className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => void dismiss()}
            title="Skip setup for now"
            className="rounded-md p-1 text-stone-400 transition-colors hover:bg-stone-100 hover:text-stone-600"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto px-4 py-3">
        {/* Step: provider (always done — the gate handled it) */}
        <div className="flex items-center gap-2.5 py-1.5">
          <StatusIcon status="done" active={false} />
          <div className="text-[13px] text-stone-600">
            Agent connected — <span className="font-medium text-stone-800">{ob.provider ?? activeProvider}</span>
          </div>
        </div>

        {/* Step: design guide (parallel) */}
        <div className="flex items-center gap-2.5 py-1.5">
          <StatusIcon status={designStatus} active={false} />
          <div className="flex-1 text-[13px] text-stone-600">
            Design guide (DESIGN.md)
            {designStatus === 'running' && (
              <span className="ml-1.5 text-[11px] text-stone-400">generating… {designAutogenElapsed}s</span>
            )}
            {designStatus === 'failed' && (
              <span className="ml-1.5 text-[11px] text-red-400">failed — retry from the header any time</span>
            )}
          </div>
          <span className="text-[10px] uppercase tracking-wide text-stone-300">parallel</span>
        </div>

        {/* Step: discovery */}
        <div className="py-1.5">
          <div className="flex items-center gap-2.5">
            <StatusIcon status={discoveryStatus} active={busy === 'discovery'} />
            <div className="flex-1 text-[13px] text-stone-600">
              Discover components &amp; pages
              {discoveryStatus === 'done' && ob.facts.discoveryEntries > 0 && (
                <span className="ml-1.5 text-[11px] text-stone-400">{ob.facts.discoveryEntries} found</span>
              )}
              {busy === 'discovery' && (
                <span className="ml-1.5 text-[11px] text-stone-400">scanning your app…</span>
              )}
            </div>
            {discoveryStatus === 'pending' && !busy && (
              <button
                type="button"
                onClick={() => void runDiscovery()}
                className="rounded-lg bg-stone-900 px-2.5 py-1 text-[11px] font-medium text-white transition-colors hover:bg-stone-700"
              >
                Start
              </button>
            )}
          </div>
        </div>

        {/* Step: mock data */}
        <div className="py-1.5">
          <div className="flex items-center gap-2.5">
            <StatusIcon status={mockDataStatus} active={busy === 'analyze'} />
            <div className="flex-1 text-[13px] text-stone-600">
              Generate mock data
              {mockDataStatus === 'done' && ob.facts.mockDataCount > 0 && (
                <span className="ml-1.5 text-[11px] text-stone-400">{ob.facts.mockDataCount} components ready</span>
              )}
            </div>
            {mockDataStatus === 'pending' && discoveryStatus === 'done' && !busy && (
              <button
                type="button"
                onClick={() => void skipStep('mockData')}
                className="text-[11px] text-stone-400 transition-colors hover:text-stone-600"
              >
                Skip
              </button>
            )}
          </div>

          {busy === 'analyze' && (
            <div className="ml-7 mt-1.5 rounded-lg bg-stone-50 px-3 py-2">
              <div className="flex items-center justify-between text-[11px] text-stone-500">
                <span>
                  {analyzeProgress.current
                    ? `Analyzing ${analyzeProgress.current}…`
                    : 'Finishing up…'}
                </span>
                <span>
                  {Math.min(analyzeProgress.done + 1, analyzeProgress.total)}/{analyzeProgress.total}
                </span>
              </div>
              <div className="mt-1.5 h-1 overflow-hidden rounded-full bg-stone-200">
                <div
                  className="h-full rounded-full bg-emerald-500 transition-all"
                  style={{ width: `${(analyzeProgress.done / Math.max(1, analyzeProgress.total)) * 100}%` }}
                />
              </div>
              {analyzeProgress.failed.length > 0 && (
                <div className="mt-1 text-[10px] text-red-400">
                  Failed: {analyzeProgress.failed.join(', ')}
                </div>
              )}
            </div>
          )}

          {showChecklist && (
            <div className="ml-7 mt-1.5 rounded-lg border border-stone-100 bg-stone-50 px-3 py-2">
              <div className="text-[11px] leading-relaxed text-stone-500">
                Each component gets realistic mock props (one agent run each). {selected.size} of{' '}
                {entries.length} selected.
              </div>
              <button
                type="button"
                onClick={() => setSelectionOpen((v) => !v)}
                className="mt-1 flex items-center gap-0.5 text-[11px] font-medium text-stone-500 transition-colors hover:text-stone-700"
              >
                {selectionOpen ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
                Edit selection
              </button>
              {selectionOpen && (
                <div className="mt-1 max-h-40 overflow-y-auto rounded-md border border-stone-200 bg-white p-1.5">
                  {entries.map((entry) => (
                    <label
                      key={entry.id}
                      className="flex cursor-pointer items-center gap-2 rounded px-1.5 py-0.5 text-[11px] text-stone-600 hover:bg-stone-50"
                    >
                      <input
                        type="checkbox"
                        className="h-3 w-3 accent-emerald-500"
                        checked={selected.has(entry.id)}
                        onChange={(e) => {
                          setSelected((prev) => {
                            const next = new Set(prev);
                            if (e.target.checked) next.add(entry.id);
                            else next.delete(entry.id);
                            return next;
                          });
                        }}
                      />
                      <span className="flex-1 truncate">{entry.name}</span>
                      <span className="truncate text-[9px] text-stone-300">{entry.path}</span>
                    </label>
                  ))}
                </div>
              )}
              <button
                type="button"
                disabled={selected.size === 0}
                onClick={() => void runAnalyze()}
                className="mt-2 w-full rounded-lg bg-stone-900 px-3 py-1.5 text-[12px] font-medium text-white transition-colors hover:bg-stone-700 disabled:opacity-40"
              >
                Generate mock data ({selected.size})
              </button>
            </div>
          )}
        </div>

        {/* Step: page previews (AI seam) */}
        <div className="py-1.5">
          <div className="flex items-center gap-2.5">
            <StatusIcon status={seamStatus} active={busy === 'seam'} />
            <div className="flex-1 text-[13px] text-stone-600">
              Wire page-preview scenarios
              {seamStatus === 'running' && (
                <span className="ml-1.5 text-[11px] text-stone-400">agent is studying your data layer…</span>
              )}
            </div>
            {seamStatus === 'pending' && !busy && !seamProposal && (
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void skipStep('previewSeam')}
                  className="text-[11px] text-stone-400 transition-colors hover:text-stone-600"
                >
                  Skip
                </button>
                <button
                  type="button"
                  onClick={() => void runSeam()}
                  className="rounded-lg bg-stone-900 px-2.5 py-1 text-[11px] font-medium text-white transition-colors hover:bg-stone-700"
                >
                  Start
                </button>
              </div>
            )}
          </div>

          {(busy === 'seam' || ob.seam.running) && ob.seam.logTail && (
            <pre className="ml-7 mt-1.5 max-h-24 overflow-y-auto rounded-md bg-stone-900 p-2 font-mono text-[9px] leading-relaxed text-stone-400">
              {ob.seam.logTail.slice(-1200)}
            </pre>
          )}

          {ob.seam.error && seamStatus !== 'running' && !seamProposal && (
            <div className="ml-7 mt-1.5 rounded-lg bg-red-50 px-3 py-2 text-[11px] text-red-500">
              {ob.seam.error}
              <button
                type="button"
                onClick={() => void runSeam()}
                className="ml-2 font-medium underline"
              >
                Retry
              </button>
            </div>
          )}

          {seamProposal && !ob.seam.running && seamStatus !== 'done' && (
            <div className="ml-7 mt-1.5 rounded-lg border border-stone-100 bg-stone-50 px-3 py-2">
              <div className="text-[11px] leading-relaxed text-stone-600">{seamProposal.summary}</div>
              {seamProposal.newFiles.length > 0 && (
                <div className="mt-1.5 text-[10px] text-stone-500">
                  New files:{' '}
                  {seamProposal.newFiles.map((f) => (
                    <code key={f} className="mr-1 rounded bg-stone-200 px-1 py-px text-[9px]">{f}</code>
                  ))}
                </div>
              )}
              <div className="mt-1.5 space-y-1">
                {seamProposal.edits.map((edit) => (
                  <div key={edit.path}>
                    <button
                      type="button"
                      onClick={() => setOpenDiff(openDiff === edit.path ? null : edit.path)}
                      className="flex w-full items-center gap-1 text-left text-[11px] font-medium text-stone-600 transition-colors hover:text-stone-800"
                    >
                      {openDiff === edit.path ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
                      <code className="truncate">{edit.path}</code>
                      {edit.missing && <span className="text-red-400">(missing)</span>}
                    </button>
                    {openDiff === edit.path && <DiffView diff={edit.diff} />}
                  </div>
                ))}
              </div>
              <div className="mt-2 flex gap-2">
                <button
                  type="button"
                  onClick={() => void applySeam()}
                  className="flex-1 rounded-lg bg-emerald-600 px-3 py-1.5 text-[12px] font-medium text-white transition-colors hover:bg-emerald-500"
                >
                  Apply changes
                </button>
                <button
                  type="button"
                  onClick={() => void discardSeam()}
                  className="rounded-lg border border-stone-200 bg-white px-3 py-1.5 text-[12px] font-medium text-stone-600 transition-colors hover:bg-stone-50"
                >
                  Discard
                </button>
              </div>
            </div>
          )}
        </div>

        {error && (
          <div className="mt-2 rounded-lg bg-red-50 px-3 py-2 text-[11px] text-red-500">{error}</div>
        )}
      </div>

      {/* Footer */}
      <div className="border-t border-stone-100 px-4 py-2.5">
        {allDone ? (
          <button
            type="button"
            onClick={() => void dismiss()}
            className="w-full rounded-lg bg-emerald-600 px-3 py-1.5 text-[12px] font-medium text-white transition-colors hover:bg-emerald-500"
          >
            Setup complete — start designing
          </button>
        ) : (
          <div className="flex items-center justify-between text-[11px] text-stone-400">
            <span>Steps run with your local agent CLI.</span>
            <button
              type="button"
              onClick={() => void dismiss()}
              className="font-medium transition-colors hover:text-stone-600"
            >
              Skip for now
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
