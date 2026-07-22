/**
 * Beacon endpoint — called by sendBeacon() on tab close.
 * sendBeacon only supports POST, so this proxies to the DELETE logic.
 */
import { DELETE } from './tunnel';
import { guardMutatingRoute } from '../lib/api-guard';

export async function POST(req: Request) {
  const blocked = guardMutatingRoute(req);
  if (blocked) return blocked;

  // Internal call — the guard was already applied above; DELETE() with no
  // request skips its own guard.
  await DELETE();
  return Response.json({ ok: true });
}
