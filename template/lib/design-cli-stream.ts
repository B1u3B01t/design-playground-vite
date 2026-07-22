import { pgUrl } from './pg-url';
import { withSessionToken } from './playground-env';

// Shared reader for the design streaming routes (e.g.
// /playground/api/design/generate-from-codebase). Those routes stream a plain
// text/plain body: agent stdout/stderr interleaved with status lines the route
// prefixes (`> …`, `[warn] …`, `[error] …`) and a terminal `[done]` marker.
//
// Extracted from DesignSystemModal so multiple callers (the modal's
// "Generate from codebase" button AND the background first-launch autogen in
// PlaygroundClient) share ONE decode/read loop with consistent abort handling.

export interface DesignCliStreamHandlers {
  /** Called for status/control lines the route emits (a chunk may contain several). */
  onStatus?: (line: string) => void;
  /** Called for every raw decoded chunk (full stream text, including status lines). */
  onChunk?: (chunk: string) => void;
  /** Called once the stream ends normally (reader reported done). */
  onDone?: () => void;
  /** Called on a non-abort failure (network / parse). Aborts do NOT call this. */
  onError?: (error: Error) => void;
}

/** True for lines the streaming route emits as status/control markers. */
function isStatusLine(line: string): boolean {
  const t = line.trimStart();
  return (
    t.startsWith('>') ||
    t.startsWith('[warn]') ||
    t.startsWith('[error]') ||
    t.startsWith('[failed]') ||
    t.startsWith('[done]')
  );
}

/**
 * POST `body` to a design streaming endpoint and drive the provided handlers as
 * the response streams in. Resolves when the stream ends (or is aborted).
 *
 * Abort semantics: pass `signal` (from an AbortController). When aborted mid-read
 * the fetch rejects with an AbortError, which is swallowed here (no `onError`,
 * no `onDone`) so callers can treat cancellation as a first-class outcome.
 */
export async function runDesignCliStream(
  path: string,
  body: unknown,
  handlers: DesignCliStreamHandlers,
  signal?: AbortSignal,
): Promise<void> {
  try {
    const res = await fetch(pgUrl(path), withSessionToken({
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body ?? {}),
      signal,
    }));

    if (!res.body) {
      handlers.onStatus?.('No response from server.');
      handlers.onDone?.();
      return;
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let pending = '';

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      const chunk = decoder.decode(value, { stream: true });
      handlers.onChunk?.(chunk);

      if (handlers.onStatus) {
        // Emit status/control lines individually, buffering any partial trailing
        // line until the next chunk completes it.
        pending += chunk;
        const lines = pending.split('\n');
        pending = lines.pop() ?? '';
        for (const line of lines) {
          if (isStatusLine(line)) handlers.onStatus(line.trim());
        }
      }
    }

    if (handlers.onStatus && pending && isStatusLine(pending)) {
      handlers.onStatus(pending.trim());
    }

    handlers.onDone?.();
  } catch (error) {
    if ((error as Error).name === 'AbortError') return;
    handlers.onError?.(error as Error);
  }
}
