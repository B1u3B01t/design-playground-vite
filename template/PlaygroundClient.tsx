'use client';

import { useState, useEffect, useRef, useCallback } from 'react';
import type { ReactNode } from 'react';
import { ReactFlowProvider } from '@xyflow/react';
import { X, Loader2 } from 'lucide-react';
import { toast, Toaster } from 'sonner';
import PlaygroundSidebar from './PlaygroundSidebar';
import PlaygroundCanvas from './PlaygroundCanvas';
import PlaygroundHeader from './PlaygroundHeader';
import DiscoveryModal, { type DiscoveryEntry } from './DiscoveryModal';
import SkillsCatalogModal from './SkillsCatalogModal';
import { getProviderFields } from './lib/generation-body';
import { matchesAction } from './lib/keybindings';
import { playgroundFetch } from './lib/playground-fetch';
import {
  ITERATION_PROMPT_COPIED_EVENT,
  OPEN_SKILLS_CATALOG_EVENT,
  SKILLS_CHANGED_EVENT,
  STORAGE_KEY,
  DESIGNMD_AUTOGEN_DISMISSED_KEY,
} from './lib/constants';
import { captureClient, fetchTelemetryStatus, isGuestSession } from './lib/telemetry/client';
import { runDesignCliStream } from './lib/design-cli-stream';
import { startActivityTracking } from './lib/telemetry/activity';
import {
  TELEMETRY_DOCS_URL,
  TELEMETRY_NOTICE_SHOWN_KEY,
  TELEMETRY_NOTICE_TOAST_MS,
  TELEMETRY_SESSION_SENT_KEY,
} from './lib/telemetry/constants';
import { preloadAllComponents, resolveRegistryItem } from './registry';
import { CanvasFlowProvider } from './lib/canvas-flow';
import './lib/ngrok-headers';
import { requireCursorAuthForProvider } from './lib/require-cursor-auth';
import { previewSchemeClass, previewSchemeDataTheme, usePreviewColorSchemeStore } from './lib/preview-color-scheme-store';
import ProviderSetupScreen from './components/ProviderSetupScreen';
import OnboardingWizard from './ui/onboarding/OnboardingWizard';
import { useModelSettingsStore } from './lib/model-settings-store';
import type { ProviderId } from './lib/providers/types';

interface ProviderStatus {
  id: ProviderId;
  installed: boolean;
  authOk?: boolean;
}

export type DesignAutogenState =
  | 'idle'
  | 'running'
  | 'done'
  | 'error'
  | 'cancelled';

/** A provider is "working" when installed and (for Cursor) authenticated. */
function providerIsWorking(p: ProviderStatus | undefined): boolean {
  if (!p || !p.installed) return false;
  if (p.id === 'cursor') return p.authOk === true;
  return true;
}

async function fetchProviderStatuses(timeoutMs = 8000): Promise<ProviderStatus[] | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await playgroundFetch('/playground/api/providers/status', {
      signal: controller.signal,
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { providers?: ProviderStatus[] };
    return Array.isArray(data.providers) ? data.providers : null;
  } catch {
    // Aborted (timeout) or network error — caller treats null as "unknown".
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export interface PendingChild {
  id: string;
  name: string;
  path: string;
  status: 'pending' | 'analyzing' | 'done' | 'error';
}

function getSidebarVisibilityStorageKey(projectId?: string) {
  return `${projectId ? `${STORAGE_KEY}:${projectId}` : STORAGE_KEY}:sidebar-visible`;
}

function loadSidebarVisibility(storageKey: string) {
  if (typeof window === 'undefined') return true;
  try {
    const stored = window.localStorage.getItem(storageKey);
    return stored == null ? true : stored === '1';
  } catch {
    return true;
  }
}

export default function PlaygroundClient({
  projectId,
  cursorChatEnabled = false,
}: {
  projectId?: string;
  cursorChatEnabled?: boolean;
} = {}) {
  const sidebarVisibilityStorageKey = getSidebarVisibilityStorageKey(projectId);
  const [sidebarVisible, setSidebarVisible] = useState<boolean>(() =>
    loadSidebarVisibility(sidebarVisibilityStorageKey),
  );
  const [discoveryOpen, setDiscoveryOpen] = useState(false);
  const [skillsCatalogOpen, setSkillsCatalogOpen] = useState(false);
  const [addingIds, setAddingIds] = useState<Set<string>>(new Set());
  const [pendingChildren, setPendingChildren] = useState<Map<string, PendingChild[]>>(new Map());
  const hasScanTriggered = useRef(false);

  // ---------------------------------------------------------------------------
  // First-run provider-preflight gate.
  //
  // `preflightPassed` gates the canvas subtree AND every agent-spawning startup
  // effect (auto-scan, catch-up). It flips true when a working provider is
  // verified — either from persisted state (`providerVerifiedAt`), via a silent
  // auto-verify (existing users never see the gate), or when the user picks a
  // provider on ProviderSetupScreen. `showSetupScreen` renders the hard gate
  // instead of the canvas for fresh users with no working provider.
  //
  // Everything is computed AFTER hydration (`hasHydrated`) so SSR/first client
  // render is deterministic (a light loader) — no hydration mismatch from the
  // client-persisted store.
  // ---------------------------------------------------------------------------
  const hasHydrated = useModelSettingsStore((s) => s.hasHydrated);
  const providerVerifiedAt = useModelSettingsStore((s) => s.providerVerifiedAt);
  const activeProvider = useModelSettingsStore((s) => s.activeProvider);
  const setActiveProvider = useModelSettingsStore((s) => s.setActiveProvider);
  const setProviderVerified = useModelSettingsStore((s) => s.setProviderVerified);
  const enabledModels = useModelSettingsStore(
    (s) => s.providerState[s.activeProvider]?.enabledModels ?? [],
  );

  const [preflightPassed, setPreflightPassed] = useState(false);
  const [showSetupScreen, setShowSetupScreen] = useState(false);
  const [brokenProvider, setBrokenProvider] = useState<ProviderId | null>(null);
  const preflightRanRef = useRef(false);

  // Human-readable startup diagnostics shown on the loader so a slow/stuck
  // startup explains itself instead of looking like a blank/frozen page.
  const [preflightNote, setPreflightNote] = useState('Starting up…');
  const [preflightElapsed, setPreflightElapsed] = useState(0);

  // Tick an elapsed-seconds counter while the pre-canvas loader is showing.
  useEffect(() => {
    if (preflightPassed || showSetupScreen) return;
    const started = performance.now();
    const t = setInterval(() => {
      setPreflightElapsed(Math.floor((performance.now() - started) / 1000));
    }, 250);
    return () => clearInterval(t);
  }, [preflightPassed, showSetupScreen]);

  // ---------------------------------------------------------------------------
  // First-launch DESIGN.md autogen (background, non-blocking).
  //
  // Once a working provider is verified (`preflightPassed`) and this is the
  // local host (not a tunnel guest), we check whether DESIGN.md exists. If it
  // doesn't and the user hasn't dismissed it before, we kick off the same
  // streaming generation the DesignSystemModal uses — but in the background,
  // via runDesignCliStream. The canvas stays fully interactive throughout; the
  // only surface is an unobtrusive header pill (running) + a success toast.
  // ---------------------------------------------------------------------------
  const [designAutogen, setDesignAutogen] = useState<DesignAutogenState>('idle');
  const [designAutogenElapsed, setDesignAutogenElapsed] = useState(0);
  const designAutogenAbortRef = useRef<AbortController | null>(null);
  const designAutogenRanRef = useRef(false);

  const cancelDesignAutogen = useCallback(() => {
    designAutogenAbortRef.current?.abort();
    designAutogenAbortRef.current = null;
    try {
      window.localStorage.setItem(DESIGNMD_AUTOGEN_DISMISSED_KEY, '1');
    } catch {
      /* ignore storage failures */
    }
    setDesignAutogen('cancelled');
  }, []);

  useEffect(() => {
    // Evaluate once on mount. providerVerifiedAt / activeProvider are read
    // directly from localStorage at store-creation time (see the store), so
    // they're correct here WITHOUT waiting on Zustand's async hydration — which
    // was unreliable in some browsers and left users stuck on the loader.
    if (preflightRanRef.current) return;
    preflightRanRef.current = true;

    let cancelled = false;

    (async () => {
      try {
        console.info(
          `[playground] preflight: hydrated=${hasHydrated} providerVerifiedAt=${String(
            providerVerifiedAt,
          )} activeProvider=${String(activeProvider)}`,
        );
        if (providerVerifiedAt != null) {
          // Already verified in a prior session — render immediately, then do a
          // NON-blocking background re-check. If the persisted provider is now
          // broken, surface a dismissible banner but never block.
          setPreflightPassed(true);
          const statuses = await fetchProviderStatuses();
          if (cancelled || !statuses) return;
          const active = statuses.find((p) => p.id === activeProvider);
          if (!providerIsWorking(active)) {
            setBrokenProvider(activeProvider);
          }
          return;
        }

        // Never verified (fresh install / upgraded pre-gate state). Show the
        // setup screen — it has its own visible loading UI and runs the status
        // probe itself, so we never block the first paint on the ~seconds-long
        // CLI probe.
        if (cancelled) return;
        setPreflightNote('Connecting to your AI provider…');
        setShowSetupScreen(true);
      } catch (err) {
        // Never leave the user stuck on the loader — fall through to the setup
        // screen (actionable) and surface the reason.
        console.error('[playground] preflight failed:', err);
        if (!cancelled) {
          setPreflightNote(
            `Startup check failed: ${err instanceof Error ? err.message : String(err)}`,
          );
          setShowSetupScreen(true);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [hasHydrated, providerVerifiedAt, activeProvider]);

  const handleProviderSelected = useCallback(
    (id: ProviderId) => {
      setActiveProvider(id);
      setProviderVerified(Date.now());
      setBrokenProvider(null);
      setShowSetupScreen(false);
      setPreflightPassed(true);
    },
    [setActiveProvider, setProviderVerified],
  );

  useEffect(() => {
    try {
      window.localStorage.setItem(sidebarVisibilityStorageKey, sidebarVisible ? '1' : '0');
    } catch {
      // Ignore storage failures and keep runtime behavior unchanged.
    }
  }, [sidebarVisibilityStorageKey, sidebarVisible]);

  // Docked sidebar is toggle-only: click the toolbar cube or press the shortcut
  // to open/close. No auto-hide.
  const handleToggleSidebar = useCallback(() => {
    setSidebarVisible((visible) => !visible);
  }, []);

  // Preload all dynamic components to prevent HMR cascades on first drop
  useEffect(() => {
    const schedule = typeof requestIdleCallback === 'function'
      ? requestIdleCallback
      : (cb: () => void) => setTimeout(cb, 100);
    const id = schedule(() => preloadAllComponents());
    return () => {
      if (typeof cancelIdleCallback === 'function' && typeof id === 'number') {
        cancelIdleCallback(id);
      }
    };
  }, []);

  // Sidebar toggle keybinding
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (matchesAction(e, 'sidebar.toggle')) {
        e.preventDefault();
        handleToggleSidebar();
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [handleToggleSidebar]);

  // Listen for requests to open the Skills catalog
  useEffect(() => {
    const handler = () => setSkillsCatalogOpen(true);
    window.addEventListener(OPEN_SKILLS_CATALOG_EVENT, handler);
    return () => window.removeEventListener(OPEN_SKILLS_CATALOG_EVENT, handler);
  }, []);

  // Anonymous dev telemetry: session start, notice toast, and time tracking.
  // See TELEMETRY.md.
  useEffect(() => {
    if (process.env.NODE_ENV !== 'development') return;

    if (!sessionStorage.getItem(TELEMETRY_NOTICE_SHOWN_KEY)) {
      void fetchTelemetryStatus().then((status) => {
        if (!status?.enabled) return;
        sessionStorage.setItem(TELEMETRY_NOTICE_SHOWN_KEY, '1');
        toast('Anonymous telemetry is collected in dev.', {
          description: (
            <span>
              No code, prompts, or files ever.{' '}
              <a
                href={TELEMETRY_DOCS_URL}
                target="_blank"
                rel="noreferrer"
                className="underline hover:opacity-80"
              >
                Details
              </a>
            </span>
          ),
          duration: TELEMETRY_NOTICE_TOAST_MS,
        });
      });
    }

    if (!sessionStorage.getItem(TELEMETRY_SESSION_SENT_KEY)) {
      sessionStorage.setItem(TELEMETRY_SESSION_SENT_KEY, '1');
      captureClient('session_started');
    }

    const stopActivityTracking = startActivityTracking();

    const onPromptCopied = () => {
      captureClient('feature_used', { feature: 'prompt_copied' });
    };
    window.addEventListener(ITERATION_PROMPT_COPIED_EVENT, onPromptCopied);

    return () => {
      stopActivityTracking();
      window.removeEventListener(ITERATION_PROMPT_COPIED_EVENT, onPromptCopied);
    };
  }, []);

  // Prime the discovery list on first visit — FREE and INSTANT.
  //
  // Discovery is now a hybrid: a deterministic STATIC scan (pure fs, no agent)
  // populates the list immediately via GET. This effect NEVER spawns an agent —
  // the expensive AI enrichment is an explicit, consent-gated action in the
  // Discovery modal ("Enrich with AI"). Gated on `preflightPassed` only as a
  // consistency measure; the GET itself is agent-free.
  useEffect(() => {
    if (!preflightPassed) return;
    if (hasScanTriggered.current) return;
    hasScanTriggered.current = true;

    (async () => {
      try {
        // A single free GET warms the server's static inventory and lets the
        // sidebar/modal render instantly. No POST, no toast, no auth prompt.
        await playgroundFetch('/playground/api/discover');
      } catch {
        // Silently fail — discovery is optional and the modal re-fetches on open.
      }
    })();
  }, [preflightPassed]);

  // Notify sidebar to refresh discovered components
  const notifySidebar = useCallback(() => {
    window.dispatchEvent(new CustomEvent('playground:discovery-updated'));
  }, []);

  // Analyze a list of child components sequentially, showing them as pending in the sidebar.
  const analyzeChildren = useCallback(async (
    parentRegistryId: string,
    children: { id: string; name: string; path: string }[],
  ) => {
    if (children.length === 0) return;

    if (!(await requireCursorAuthForProvider(getProviderFields().provider))) {
      return;
    }

    const initialPending: PendingChild[] = children.map((c) => ({
      id: c.id,
      name: c.name,
      path: c.path,
      status: 'pending' as const,
    }));

    setPendingChildren((prev) => {
      const next = new Map(prev);
      next.set(parentRegistryId, initialPending);
      return next;
    });

    for (let i = 0; i < children.length; i++) {
      const child = children[i];

      // Update status to 'analyzing'
      setPendingChildren((prev) => {
        const next = new Map(prev);
        const list = [...(next.get(parentRegistryId) || [])];
        list[i] = { ...list[i], status: 'analyzing' };
        next.set(parentRegistryId, list);
        return next;
      });

      try {
        const childRes = await playgroundFetch('/playground/api/discover/analyze', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            id: child.id,
            path: child.path,
            name: child.name,
            type: 'component',
            // Pass parent's registry ID so the child's registry entry references
            // the correct parent ID for sidebar nesting.
            parentId: parentRegistryId,
            ...getProviderFields(),
          }),
        });
        const childData = await childRes.json();

        setPendingChildren((prev) => {
          const next = new Map(prev);
          const list = [...(next.get(parentRegistryId) || [])];
          list[i] = { ...list[i], status: childData.success ? 'done' : 'error' };
          next.set(parentRegistryId, list);
          return next;
        });

        if (childData.success) {
          notifySidebar();
        }
      } catch {
        setPendingChildren((prev) => {
          const next = new Map(prev);
          const list = [...(next.get(parentRegistryId) || [])];
          list[i] = { ...list[i], status: 'error' };
          next.set(parentRegistryId, list);
          return next;
        });
      }
    }

    // Clear pending children after all are done
    setPendingChildren((prev) => {
      const next = new Map(prev);
      next.delete(parentRegistryId);
      return next;
    });
    notifySidebar();
  }, [notifySidebar]);

  // Catch-up: detect orphaned children (parent added, children still "discovered") and auto-analyze them.
  // This handles cases where a parent was analyzed before the child auto-analysis feature existed.
  const hasCatchupRun = useRef(false);
  useEffect(() => {
    // Gated behind the provider preflight: analyzeChildren spawns an agent CLI.
    if (!preflightPassed) return;
    if (hasCatchupRun.current) return;
    hasCatchupRun.current = true;

    (async () => {
      try {
        const res = await playgroundFetch('/playground/api/discover');
        const data = await res.json();
        if (data.status !== 'complete' || !data.entries) return;

        const entries: DiscoveryEntry[] = data.entries;

        // Find parent entries that are "added" and have children still "discovered"
        for (const parent of entries) {
          if (parent.status !== 'added' || !parent.analysis?.registryId) continue;

          const parentRegistryId = parent.analysis.registryId;

          // Find child entries that reference this parent and are not yet analyzed
          const orphanedChildren = entries.filter(
            (e) => e.parentId === parent.id && e.status === 'discovered',
          );

          if (orphanedChildren.length > 0) {
            analyzeChildren(
              parentRegistryId,
              orphanedChildren.map((c) => ({ id: c.id, name: c.name, path: c.path })),
            );
          }
        }
      } catch {
        // Silently fail — catch-up is best-effort
      }
    })();
  }, [analyzeChildren, preflightPassed]);

  // ---------------------------------------------------------------------------
  // "Add All" — in-memory sequential loop, then ONE registry commit.
  //
  // Agents no longer edit registry.tsx: each analyze call passes
  // `deferRegistry: true`, so it only writes `data/*.mockData.ts` (new,
  // unimported files → NO HMR remount). After the loop, a single
  // `POST /discover/commit` regenerates registry.generated.ts → exactly ONE
  // HMR. Because there's no per-component remount to survive, the old
  // sessionStorage queue + resume-on-mount machinery is gone.
  // ---------------------------------------------------------------------------

  const addAllRunningRef = useRef(false);

  const handleAddAll = useCallback(async (entries: DiscoveryEntry[]) => {
    if (addAllRunningRef.current || entries.length === 0) return;

    if (!(await requireCursorAuthForProvider(getProviderFields().provider))) {
      return;
    }

    addAllRunningRef.current = true;
    setAddingIds((prev) => {
      const next = new Set(prev);
      entries.forEach((e) => next.add(e.id));
      return next;
    });

    let successCount = 0;
    let failCount = 0;
    const pendingChildBatches: { parentRegistryId: string; children: { id: string; name: string; path: string }[] }[] = [];

    try {
      for (let i = 0; i < entries.length; i++) {
        const entry = entries[i];
        toast.loading(
          `Setting up "${entry.name}"… (${i + 1}/${entries.length})`,
          { id: 'add-all-progress', duration: Infinity, closeButton: true, dismissible: true },
        );

        try {
          const res = await playgroundFetch('/playground/api/discover/analyze', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              id: entry.id,
              path: entry.path,
              name: entry.name,
              type: entry.type,
              // Defer registry regen so this loop causes NO HMR remounts.
              deferRegistry: true,
              ...getProviderFields(),
            }),
          });
          const data = await res.json();

          if (data.success && data.entry) {
            successCount += 1;
            const children: { id: string; name: string; path: string }[] = data.childEntries || [];
            if (children.length > 0) {
              const parentRegistryId = data.entry.analysis?.registryId || entry.id;
              pendingChildBatches.push({ parentRegistryId, children });
            }
          } else {
            failCount += 1;
          }
        } catch {
          failCount += 1;
        }

        setAddingIds((prev) => {
          const next = new Set(prev);
          next.delete(entry.id);
          return next;
        });
      }

      // ONE commit → exactly one HMR reload when registry.generated.ts changes.
      try {
        await playgroundFetch('/playground/api/discover/commit', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({}),
        });
      } catch {
        // Best-effort — the self-heal on next mount will recover.
      }
      notifySidebar();

      toast.dismiss('add-all-progress');
      if (failCount === 0) {
        toast.success(
          `Added ${successCount} component${successCount !== 1 ? 's' : ''} to playground`,
          { duration: 5000 },
        );
      } else {
        toast.warning(
          `Added ${successCount} of ${entries.length} — ${failCount} failed`,
          { duration: 5000 },
        );
      }

      // Analyze any promoted children AFTER the commit (children write their own
      // deferred analyses; analyzeChildren regenerates per-child but that's fine
      // post-loop and matches the single-add contract).
      for (const batch of pendingChildBatches) {
        analyzeChildren(batch.parentRegistryId, batch.children);
      }
    } finally {
      addAllRunningRef.current = false;
    }
  }, [notifySidebar, analyzeChildren]);

  // Self-heal: on mount (after preflight), if discovery.json has `added` entries
  // but the generated registry looks empty (e.g. a tab was closed mid Add-All
  // before the commit), run a single commit to reconcile. Best-effort,
  // non-blocking, and gated on preflight so it never spawns anything.
  const hasSelfHealRun = useRef(false);
  useEffect(() => {
    if (!preflightPassed) return;
    if (hasSelfHealRun.current) return;
    hasSelfHealRun.current = true;

    (async () => {
      try {
        const res = await playgroundFetch('/playground/api/discover');
        const data = await res.json();
        if (data.status !== 'complete' || !Array.isArray(data.entries)) return;

        const addedEntries = data.entries.filter(
          (e: DiscoveryEntry) => e.status === 'added',
        );
        if (addedEntries.length === 0) return;

        // If the live registry is missing any added entry's registryId, the
        // generated file is stale — reconcile with one commit.
        const missing = addedEntries.some((e: DiscoveryEntry) => {
          const rid = e.analysis?.registryId;
          return !rid || !resolveRegistryItem(rid);
        });
        if (!missing) return;

        await playgroundFetch('/playground/api/discover/commit', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({}),
        });
        notifySidebar();
      } catch {
        // Best-effort — self-heal must never surface an error.
      }
    })();
  }, [preflightPassed, notifySidebar]);

  // First-launch DESIGN.md autogen. Gated on: a verified provider
  // (`preflightPassed`), the local host (not a tunnel guest), and the user not
  // having dismissed it before. Fires in an effect and streams in the
  // background — it never blocks the canvas.
  useEffect(() => {
    if (!preflightPassed) return;
    if (designAutogenRanRef.current) return;
    // Local host only — a shared tunnel/room guest must never spawn an agent on
    // the host machine (the route also 403s guests, but gate the UI too).
    if (isGuestSession()) return;
    try {
      if (window.localStorage.getItem(DESIGNMD_AUTOGEN_DISMISSED_KEY) === '1') return;
    } catch {
      /* if storage is unreadable, fall through and let the status check decide */
    }
    designAutogenRanRef.current = true;

    const abort = new AbortController();
    let cancelled = false;

    (async () => {
      let fileExists = false;
      try {
        const res = await playgroundFetch('/playground/api/design/status', { cache: 'no-store' });
        if (!res.ok) return; // route unreachable (e.g. prod) — skip silently
        const data = (await res.json()) as { fileExists?: boolean };
        fileExists = !!data.fileExists;
      } catch {
        return; // status check failed — never surface an error
      }
      if (cancelled || fileExists) return; // DESIGN.md already present → no autogen

      designAutogenAbortRef.current = abort;
      setDesignAutogenElapsed(0);
      setDesignAutogen('running');

      await runDesignCliStream(
        '/playground/api/design/generate-from-codebase',
        {
          provider: activeProvider,
          model: enabledModels[0],
        },
        {
          onDone: () => {
            // Success: fileExists will be true next reload, so nothing else to
            // set — the effect simply won't re-run. Subtle success surface.
            setDesignAutogen('done');
          },
          onError: () => {
            // Persist a dismiss so a failing provider doesn't re-prompt forever.
            try {
              window.localStorage.setItem(DESIGNMD_AUTOGEN_DISMISSED_KEY, '1');
            } catch {
              /* ignore */
            }
            setDesignAutogen('error');
          },
        },
        abort.signal,
      );
      designAutogenAbortRef.current = null;
    })();

    return () => {
      cancelled = true;
    };
    // enabledModels/activeProvider are read once at kickoff; designAutogenRanRef
    // guards against re-runs, so we intentionally depend only on preflightPassed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [preflightPassed]);

  // Tick the elapsed-seconds counter while the autogen is running (for the
  // header pill). Cheap 1s interval, torn down as soon as it stops running.
  // Elapsed is reset to 0 at kickoff (before entering 'running'), so the
  // interval only ever advances it — no synchronous setState in the effect body.
  useEffect(() => {
    if (designAutogen !== 'running') return;
    const started = Date.now();
    const timer = setInterval(() => {
      setDesignAutogenElapsed(Math.floor((Date.now() - started) / 1000));
    }, 1000);
    return () => clearInterval(timer);
  }, [designAutogen]);

  // Add a component — runs at the PlaygroundClient level so it persists across modal open/close
  const handleAddComponent = useCallback(async (entry: DiscoveryEntry) => {
    if (!(await requireCursorAuthForProvider(getProviderFields().provider))) {
      return;
    }

    setAddingIds((prev) => new Set(prev).add(entry.id));

    const toastId = toast.loading(`Setting up "${entry.name}"…`, {
      duration: Infinity,
      closeButton: true,
      dismissible: true,
    });

    try {
      const res = await playgroundFetch('/playground/api/discover/analyze', {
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

      const data = await res.json();

      if (data.success && data.entry) {
        toast.success(`"${entry.name}" added to playground`, {
          id: toastId,
          duration: 4000,
        });
        notifySidebar();

        // Handle child components — analyze them sequentially
        const children: { id: string; name: string; path: string }[] = data.childEntries || [];
        if (children.length > 0) {
          const parentRegistryId = data.entry.analysis?.registryId || entry.id;
          analyzeChildren(parentRegistryId, children);
        }
      } else {
        toast.error(data.error || `Failed to add "${entry.name}"`, {
          id: toastId,
          duration: 5000,
        });
      }
    } catch {
      toast.error(`Failed to add "${entry.name}"`, {
        id: toastId,
        duration: 5000,
      });
    } finally {
      setAddingIds((prev) => {
        const next = new Set(prev);
        next.delete(entry.id);
        return next;
      });
    }
  }, [notifySidebar, analyzeChildren]);

  // Per-canvas preview color-scheme override. '' = auto (mirror the host).
  // Both conventions are applied to the canvas root so the override cascades
  // into every preview regardless of how the host themes: a `dark`/`light`
  // class (shadcn-style `.dark { … }`) AND a `data-theme` attribute
  // (`[data-theme='dark'] { … }`). The chrome (private --pg-* namespace) is
  // unaffected by either.
  const previewScheme = usePreviewColorSchemeStore((s) => s.scheme);
  const previewSchemeClassName = previewSchemeClass(previewScheme);
  const previewSchemeTheme = previewSchemeDataTheme(previewScheme);

  const body = (
    <ReactFlowProvider>
      <div
        className={`playground-main-view fixed inset-0 flex flex-col overflow-hidden z-50 ${previewSchemeClassName}`}
        data-theme={previewSchemeTheme}
        style={{ fontFamily: 'var(--pg-font-sans)', background: 'var(--pg-chrome-bg)' }}
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => e.preventDefault()}
      >
        {/* Top header — full width */}
        <PlaygroundHeader
          sidebarVisible={sidebarVisible}
          onToggleSidebar={handleToggleSidebar}
          designAutogen={designAutogen}
          designAutogenElapsed={designAutogenElapsed}
          onCancelDesignAutogen={cancelDesignAutogen}
        />

        {/* Non-blocking banner: the persisted provider stopped working. Never
            gates the canvas — just offers a Fix / Switch affordance that opens
            the provider setup screen. */}
        {brokenProvider && (
          <div className="absolute left-1/2 top-3 z-[55] -translate-x-1/2">
            <div className="flex items-center gap-3 rounded-full border border-amber-200 bg-amber-50 px-4 py-1.5 text-xs text-amber-800 shadow-sm">
              <span>
                Provider <strong>{brokenProvider}</strong> isn&apos;t available.
              </span>
              <button
                type="button"
                onClick={() => setShowSetupScreen(true)}
                className="rounded-full bg-amber-800 px-2.5 py-0.5 text-[11px] font-medium text-white transition-colors hover:bg-amber-900"
              >
                Fix / Switch
              </button>
              <button
                type="button"
                onClick={() => setBrokenProvider(null)}
                aria-label="Dismiss"
                className="text-amber-700 transition-colors hover:text-amber-900"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        )}

        {/* Body: full-bleed canvas when closed; panel docks on the side with a
            chrome inset when open. */}
        <div className="relative flex min-h-0 flex-1 overflow-hidden">
          {/* Panel + gap strip — slides over the canvas via transform without
              shifting flow coordinates. */}
          <div
            className={`absolute z-20 flex ${
              sidebarVisible
                ? 'pointer-events-auto translate-x-0'
                : 'pointer-events-none -translate-x-full'
            }`}
            style={{
              top: sidebarVisible ? 'var(--pg-chrome-inset)' : 0,
              bottom: sidebarVisible ? 'var(--pg-chrome-inset)' : 0,
              left: sidebarVisible ? 'var(--pg-chrome-inset)' : 0,
              width: 'var(--pg-panel-offset)',
              transition: [
                'transform var(--pg-panel-duration) var(--pg-panel-easing)',
                'top var(--pg-panel-duration) var(--pg-panel-easing)',
                'bottom var(--pg-panel-duration) var(--pg-panel-easing)',
                'left var(--pg-panel-duration) var(--pg-panel-easing)',
              ].join(', '),
            }}
          >
            <div className="h-full shrink-0" style={{ width: 'var(--pg-sidebar-width)' }}>
              <PlaygroundSidebar
                onCollapse={() => setSidebarVisible(false)}
                onOpenDiscovery={() => setDiscoveryOpen(true)}
                pendingChildren={pendingChildren}
              />
            </div>
            <div
              aria-hidden
              className="h-full shrink-0 bg-[var(--pg-chrome-bg)]"
              style={{ width: 'var(--pg-chrome-inset)' }}
            />
          </div>

          {/* Canvas — full size always; clip reveals a rounded edge beside the
              panel when open (no transition — the panel slides over it). */}
          <div
            className={`relative min-h-0 min-w-0 flex-1 overflow-hidden ${
              sidebarVisible ? 'shadow-[0_1px_3px_rgba(0,0,0,0.06)]' : ''
            }`}
            style={
              sidebarVisible
                ? {
                    clipPath:
                      'inset(var(--pg-chrome-inset) var(--pg-chrome-inset) var(--pg-chrome-inset) calc(var(--pg-chrome-inset) + var(--pg-panel-offset)) round var(--pg-canvas-radius))',
                  }
                : undefined
            }
          >
            <CanvasFlowProvider storageKey={projectId ? `${STORAGE_KEY}:${projectId}` : STORAGE_KEY}>
              <PlaygroundCanvas
                sidebarVisible={sidebarVisible}
                onToggleSidebar={handleToggleSidebar}
                projectId={projectId}
                cursorChatEnabled={cursorChatEnabled}
              />
            </CanvasFlowProvider>
          </div>
        </div>
      </div>

      {/* Discovery modal */}
      <DiscoveryModal
        open={discoveryOpen}
        onOpenChange={setDiscoveryOpen}
        addingIds={addingIds}
        onAdd={handleAddComponent}
        onAddAll={handleAddAll}
      />

      {/* Skills catalog modal */}
      <SkillsCatalogModal
        open={skillsCatalogOpen}
        onOpenChange={setSkillsCatalogOpen}
        onSkillsChanged={() => {
          window.dispatchEvent(new CustomEvent(SKILLS_CHANGED_EVENT));
        }}
      />
    </ReactFlowProvider>
  );

  const toaster = <Toaster position="bottom-right" richColors closeButton />;

  const setupScreen = (
    <ProviderSetupScreen onSelect={handleProviderSelected} />
  );

  // Light loader shown before the store hydrates / preflight resolves. Shows a
  // human-readable phase + elapsed time so a slow startup explains itself, and
  // after a few seconds offers an escape so it can never trap the user.
  const loader = (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center"
      style={{ background: '#f5f5f4', fontFamily: 'var(--pg-font-sans)' }}
    >
      <div className="flex w-full max-w-sm flex-col items-center gap-3 px-6 text-center">
        <Loader2 className="h-5 w-5 animate-spin text-stone-500" />
        <div className="text-sm font-medium text-stone-700">Loading playground…</div>
        <div className="text-[13px] leading-relaxed text-stone-500">{preflightNote}</div>
        <div className="text-[11px] text-stone-400">
          {preflightElapsed}s{!hasHydrated && ' · reading saved settings'}
        </div>
        {preflightElapsed >= 4 && (
          <div className="mt-1 flex flex-col items-center gap-1.5">
            <p className="text-[11px] leading-relaxed text-stone-400">
              Taking longer than expected. Your dev server may still be compiling, or a
              provider CLI check is slow.
            </p>
            <button
              type="button"
              onClick={() => setShowSetupScreen(true)}
              className="rounded-lg border border-stone-300 bg-white px-3 py-1.5 text-xs font-medium text-stone-600 transition-colors hover:text-stone-900"
            >
              Continue to setup →
            </button>
          </div>
        )}
      </div>
    </div>
  );

  // Gate resolution:
  //  - Not hydrated / preflight still running (and no gate to show) → loader.
  //  - Fresh user with no working provider (hard gate) → setup screen, no canvas.
  //  - Verified user who re-opened setup via the broken banner → canvas + overlay.
  //  - Otherwise → canvas.
  let content: ReactNode;
  if (!preflightPassed && showSetupScreen) {
    content = setupScreen; // hard gate
  } else if (!preflightPassed) {
    content = loader;
  } else if (showSetupScreen) {
    content = (
      <>
        {body}
        {setupScreen}
      </>
    );
  } else {
    content = body;
  }

  return (
    <>
      {toaster}
      {content}
      {/* First-run onboarding — floats over the canvas once a provider works;
          renders null when every step is done/skipped or it was dismissed. */}
      {preflightPassed && !showSetupScreen && (
        <OnboardingWizard
          activeProvider={activeProvider}
          designAutogen={designAutogen}
          designAutogenElapsed={designAutogenElapsed}
        />
      )}
    </>
  );
}
