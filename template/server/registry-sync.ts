/**
 * Registry synchronization — the Vite replacement for lib/registry-codegen.ts.
 *
 * The Next.js version wrote registry.generated.ts and relied on HMR to remount
 * the client with fresh entries. Here the client builds its registry AT RUNTIME
 * from discovery.json (see registry.tsx#initRegistryFromDiscovery), so "commit"
 * just tells every connected playground tab to re-fetch discovery state via a
 * custom HMR-websocket event. Same call shape as the old codegen so the
 * analyze/commit/delete routes are unchanged.
 */

import { getViteServer } from './router';

export const DISCOVERY_UPDATED_WS_EVENT = 'playground:discovery-updated';

export async function regenerateRegistryModule(): Promise<{ written: number; skipped: string[] }> {
  try {
    getViteServer()?.ws.send({ type: 'custom', event: DISCOVERY_UPDATED_WS_EVENT, data: {} });
  } catch {
    // Best-effort: the tab that made the change refreshes itself anyway.
  }
  return { written: 0, skipped: [] };
}
