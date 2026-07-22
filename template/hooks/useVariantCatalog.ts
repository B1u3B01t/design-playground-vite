import { useEffect, useState } from 'react';

import { playgroundFetch } from '../lib/playground-fetch';
import { VARIANTS_CHANGED_EVENT } from '../lib/spawn-variant-nodes';
import type { VariantProvenance } from '../lib/variant-provenance';

/**
 * Shared view of the section variants on disk.
 *
 * Backed by a module-level cache so N nodes share ONE request instead of each
 * fetching, and refreshed on {@link VARIANTS_CHANGED_EVENT} (generate / delete /
 * undo) so counts and missing-variant markers can never go stale.
 *
 * `loaded` matters: before the first response every id would look missing, so
 * consumers must not flag anything until it flips true.
 */
export interface VariantCatalog {
  slots: string[];
  /** Human label per slot ("Discover creators") — never show raw slot ids. */
  labels: Record<string, string>;
  variants: Record<string, string[]>;
  /** Provenance per id (slot → id → header), incl. quality warnings. */
  meta: Record<string, Record<string, VariantProvenance | null>>;
  loaded: boolean;
}

const EMPTY: VariantCatalog = { slots: [], labels: {}, variants: {}, meta: {}, loaded: false };

let cache: VariantCatalog = EMPTY;
let inflight: Promise<void> | null = null;
const subscribers = new Set<(catalog: VariantCatalog) => void>();

async function load(): Promise<void> {
  if (inflight) return inflight;
  inflight = (async () => {
    try {
      const res = await playgroundFetch('/playground/api/variants');
      const data = (await res.json().catch(() => null)) as {
        success?: boolean;
        slots?: string[];
        labels?: Record<string, string>;
        variants?: Record<string, string[]>;
        meta?: Record<string, Record<string, VariantProvenance | null>>;
      } | null;
      if (data?.success) {
        cache = {
          slots: data.slots ?? [],
          labels: data.labels ?? {},
          variants: data.variants ?? {},
          meta: data.meta ?? {},
          loaded: true,
        };
        for (const notify of subscribers) notify(cache);
      }
    } catch {
      /* endpoint unavailable — consumers keep the last good catalog */
    } finally {
      inflight = null;
    }
  })();
  return inflight;
}

export function useVariantCatalog(): VariantCatalog {
  const [catalog, setCatalog] = useState<VariantCatalog>(cache);

  useEffect(() => {
    subscribers.add(setCatalog);
    setCatalog(cache);
    if (!cache.loaded) void load();
    const onChanged = () => void load();
    window.addEventListener(VARIANTS_CHANGED_EVENT, onChanged);
    return () => {
      subscribers.delete(setCatalog);
      window.removeEventListener(VARIANTS_CHANGED_EVENT, onChanged);
    };
  }, []);

  return catalog;
}
