
import { guardMutatingRoute } from '../lib/api-guard';
import { regenerateRegistryModule } from './registry-sync';

/**
 * Discovery Commit API.
 *
 * Regenerates `registry.generated.ts` from the current `discovery.json`. Used by
 * the Add-All flow: each component is analyzed with `deferRegistry: true` (so no
 * per-component HMR remount), then a SINGLE commit here triggers exactly one HMR
 * when the generated file changes. Also used as a lightweight self-heal on mount
 * (see PlaygroundClient) so a tab closed mid-loop still lands its added entries.
 *
 * Best-effort and non-throwing: invalid entries are skipped, never crash.
 */
export async function POST(req: Request) {
  const blocked = guardMutatingRoute(req);
  if (blocked) return blocked;

  try {
    const result = await regenerateRegistryModule();
    return Response.json({
      success: true,
      written: result.written,
      skipped: result.skipped,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Failed to commit registry';
    console.error('[Playground][commit] Registry regeneration failed:', message);
    return Response.json({ success: false, error: message }, { status: 500 });
  }
}
