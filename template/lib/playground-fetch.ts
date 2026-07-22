// ============================================================================
// Client-side fetch helpers for the playground.
//
// Wraps every same-origin request in `pgUrl()` so it survives a host `basePath`,
// and offers `fetchJson<T>` with a uniform `{ ok, data, error }` result so call
// sites stop hand-rolling `res.ok` / `data.success` checks (there were ~97 of
// them, each with a slightly different error shape).
// ============================================================================

import { pgUrl } from './pg-url';
import { withSessionToken } from './playground-env';

/** Base-path-aware `fetch`. Same signature as the global. Attaches the
 * per-session CSRF token so mutating API routes accept the request. */
export function playgroundFetch(path: string, init?: RequestInit): Promise<Response> {
  return fetch(pgUrl(path), withSessionToken(init));
}

/** Base-path-aware `EventSource` for the generation/discovery SSE streams. */
export function playgroundEventSource(path: string): EventSource {
  return new EventSource(pgUrl(path));
}

export interface FetchJsonResult<T> {
  ok: boolean;
  status: number;
  data: T | null;
  /** A human-readable error message, present whenever `ok` is false. */
  error: string | null;
}

/**
 * Fetch JSON with uniform error handling. Never throws — network failures,
 * non-2xx responses, and malformed bodies all resolve to `{ ok: false, error }`.
 *
 * Recognizes the playground's two common server error shapes (`{ error }` and
 * `{ success: false, error }`) when surfacing a message.
 */
export async function fetchJson<T = unknown>(
  path: string,
  init?: RequestInit,
): Promise<FetchJsonResult<T>> {
  try {
    const res = await playgroundFetch(path, init);
    let body: unknown = null;
    try {
      body = await res.json();
    } catch {
      // Empty or non-JSON body — leave as null.
    }
    const errorFromBody =
      body && typeof body === 'object'
        ? ((body as { error?: unknown }).error ?? null)
        : null;
    if (!res.ok) {
      return {
        ok: false,
        status: res.status,
        data: (body as T) ?? null,
        error:
          (typeof errorFromBody === 'string' && errorFromBody) ||
          `Request failed (${res.status})`,
      };
    }
    // Some routes signal failure with 200 + `{ success: false }`.
    const success =
      body && typeof body === 'object' ? (body as { success?: unknown }).success : undefined;
    if (success === false) {
      return {
        ok: false,
        status: res.status,
        data: (body as T) ?? null,
        error: (typeof errorFromBody === 'string' && errorFromBody) || 'Request failed',
      };
    }
    return { ok: true, status: res.status, data: (body as T) ?? null, error: null };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      data: null,
      error: err instanceof Error ? err.message : 'Network request failed',
    };
  }
}
