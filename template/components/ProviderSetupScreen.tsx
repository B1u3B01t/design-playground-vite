'use client';

// ============================================================================
// First-run provider-preflight gate.
//
// Rendered by PlaygroundClient INSTEAD of the canvas when no working agent CLI
// provider has been verified yet. Fetches /playground/api/providers/status,
// lists each provider's install (and, for Cursor, auth) state, and lets the
// user pick a working one. There is no skip / continue-anyway — a downstream
// flow (generation, discovery, design.md) needs a real provider, so the gate
// is hard. When every provider is missing we still show install hints + a
// Re-check button so there is no dead end.
// ============================================================================

import { useCallback, useEffect, useState } from 'react';
import { Check, Loader2, RefreshCw, X } from 'lucide-react';
import ConnectCursorPanel from '../ConnectCursorPanel';
import { useCursorAuth } from '../hooks/useCursorAuth';
import { playgroundFetch } from '../lib/playground-fetch';
import type { ProviderId } from '../lib/providers/types';

interface ProviderStatus {
  id: ProviderId;
  displayName: string;
  installed: boolean;
  version?: string;
  authOk?: boolean;
  error?: string;
}

interface StatusResponse {
  providers: ProviderStatus[];
}

interface ProviderSetupScreenProps {
  onSelect: (id: ProviderId) => void;
}

/** A provider is "working" when installed and (for Cursor) authenticated. */
function isProviderWorking(p: ProviderStatus): boolean {
  if (!p.installed) return false;
  if (p.id === 'cursor') return p.authOk === true;
  return true;
}

export default function ProviderSetupScreen({ onSelect }: ProviderSetupScreenProps) {
  const [providers, setProviders] = useState<ProviderStatus[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Reactive Cursor auth state — drives a re-check when the user completes the
  // ConnectCursorPanel sign-in flow (the status route caches for ~60s, but the
  // client auth store updates immediately, so we reconcile below).
  const cursorAuthenticated = useCursorAuth().authenticated;

  const fetchStatus = useCallback(async () => {
    setLoading(true);
    setError(null);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12000);
    try {
      const res = await playgroundFetch('/playground/api/providers/status', {
        signal: controller.signal,
      });
      if (!res.ok) {
        throw new Error(`Status check failed (${res.status})`);
      }
      const data = (await res.json()) as StatusResponse;
      setProviders(Array.isArray(data.providers) ? data.providers : []);
    } catch (err) {
      const aborted = err instanceof DOMException && err.name === 'AbortError';
      setError(
        aborted
          ? 'Checking for agents timed out. Make sure a CLI is installed, then Re-check.'
          : err instanceof Error
            ? err.message
            : 'Failed to check providers',
      );
      setProviders(null);
    } finally {
      clearTimeout(timer);
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchStatus();
  }, [fetchStatus]);

  // When Cursor auth flips to authenticated locally, refresh so its card and
  // "Use Cursor" button unlock without waiting for a manual Re-check.
  useEffect(() => {
    if (cursorAuthenticated) void fetchStatus();
  }, [cursorAuthenticated, fetchStatus]);

  const anyWorking = providers?.some(isProviderWorking) ?? false;

  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center overflow-y-auto p-6"
      style={{ fontFamily: 'var(--pg-font-sans)', background: '#f5f5f4' }}
    >
      <div className="w-full max-w-md rounded-2xl border border-stone-200 bg-white shadow-xl">
        <div className="border-b border-stone-100 px-6 py-5">
          <h1 className="text-base font-semibold text-stone-900">Connect an agent</h1>
          <p className="mt-1 text-[13px] leading-relaxed text-stone-500">
            The playground drives a coding-agent CLI to generate and edit designs. Pick one
            that&apos;s installed to continue.
          </p>
        </div>

        <div className="space-y-3 px-6 py-5">
          {loading && !providers && (
            <div className="flex items-center justify-center gap-2 py-8 text-sm text-stone-500">
              <Loader2 className="h-4 w-4 animate-spin" />
              Checking installed agents…
            </div>
          )}

          {error && (
            <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2.5 text-[13px] text-red-700">
              {error}
            </div>
          )}

          {providers?.map((p) => {
            const working = isProviderWorking(p);
            const needsCursorAuth = p.id === 'cursor' && p.installed && p.authOk !== true;

            return (
              <div
                key={p.id}
                className="rounded-xl border border-stone-200 bg-stone-50/50 p-3.5"
              >
                <div className="flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-medium text-stone-800">{p.displayName}</span>
                      {p.installed ? (
                        <span className="inline-flex items-center gap-1 rounded-full border border-emerald-200 bg-emerald-50 px-1.5 py-0.5 text-[10px] font-medium text-emerald-700">
                          <Check className="h-2.5 w-2.5" />
                          Installed
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 rounded-full border border-stone-200 bg-white px-1.5 py-0.5 text-[10px] font-medium text-stone-500">
                          <X className="h-2.5 w-2.5" />
                          Not found
                        </span>
                      )}
                    </div>
                    {p.installed && p.version && (
                      <p className="mt-0.5 truncate text-[11px] text-stone-400">{p.version}</p>
                    )}
                    {!p.installed && p.error && (
                      <p className="mt-1 text-[11px] leading-relaxed text-stone-500">{p.error}</p>
                    )}
                  </div>

                  <button
                    type="button"
                    disabled={!working}
                    onClick={() => onSelect(p.id)}
                    className="shrink-0 rounded-lg bg-stone-800 px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-stone-900 disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    Use {p.displayName}
                  </button>
                </div>

                {/* Cursor is installed but not signed in — embed the existing
                    sign-in affordance. On success the reactive auth effect above
                    re-checks status and unlocks the button. */}
                {needsCursorAuth && (
                  <div className="mt-3">
                    <ConnectCursorPanel active compact />
                  </div>
                )}
              </div>
            );
          })}

          {providers && !anyWorking && !loading && (
            <p className="text-[12px] leading-relaxed text-stone-500">
              No working agent found yet. Install one of the CLIs above (and, for Cursor, sign
              in), then Re-check.
            </p>
          )}

          <button
            type="button"
            onClick={() => void fetchStatus()}
            disabled={loading}
            className="mt-1 inline-flex items-center gap-1.5 text-xs font-medium text-stone-500 transition-colors hover:text-stone-800 disabled:opacity-50"
          >
            <RefreshCw className={`h-3 w-3 ${loading ? 'animate-spin' : ''}`} />
            Re-check
          </button>
        </div>
      </div>
    </div>
  );
}
