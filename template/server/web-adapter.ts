/**
 * Bridges Node/connect (IncomingMessage/ServerResponse) to the Web
 * Request/Response API the ported handlers use.
 *
 * The Next.js route handlers were already written against Web Request/Response
 * — this adapter lets them run unchanged as Vite dev-server middleware. It
 * streams response bodies chunk-by-chunk, which is what keeps the generation
 * SSE stream (`text/event-stream`) flushing in real time.
 */

import type { IncomingMessage, ServerResponse } from 'node:http';
import { Readable } from 'node:stream';

export type WebHandler = (req: Request) => Response | Promise<Response>;
export type HandlerMap = Partial<
  Record<'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'HEAD' | 'OPTIONS', WebHandler>
>;

export function toWebRequest(req: IncomingMessage): Request {
  // Under HTTP/2 (e.g. Vite dev with https) the host arrives as the
  // `:authority` pseudo-header instead of `host`.
  const host = req.headers.host ?? (req.headers[':authority'] as string | undefined) ?? 'localhost';
  const url = new URL(req.url ?? '/', `http://${host}`);
  const method = (req.method ?? 'GET').toUpperCase();
  const headers = new Headers();
  for (const [key, value] of Object.entries(req.headers)) {
    if (value === undefined) continue;
    // HTTP/2 pseudo-headers (:method, :path, …) are invalid Header names.
    if (key.startsWith(':')) continue;
    if (Array.isArray(value)) for (const v of value) headers.append(key, v);
    else headers.set(key, value);
  }
  // Synthesize `host` from `:authority` so handlers that read it (e.g. the
  // local-request guard) behave the same under HTTP/2 as under HTTP/1.
  if (!headers.has('host')) headers.set('host', host);
  const hasBody = method !== 'GET' && method !== 'HEAD';
  return new Request(url, {
    method,
    headers,
    body: hasBody ? (Readable.toWeb(req) as unknown as BodyInit) : undefined,
    // @ts-expect-error — required by undici for streaming request bodies.
    duplex: 'half',
  });
}

export async function writeWebResponse(res: ServerResponse, webRes: Response): Promise<void> {
  res.statusCode = webRes.status;
  webRes.headers.forEach((value, key) => {
    // Multiple Set-Cookie headers survive via getSetCookie below.
    if (key.toLowerCase() !== 'set-cookie') res.setHeader(key, value);
  });
  const cookies = webRes.headers.getSetCookie?.() ?? [];
  if (cookies.length > 0) res.setHeader('set-cookie', cookies);

  if (!webRes.body) {
    res.end();
    return;
  }
  const reader = webRes.body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      // Eager write per chunk — no buffering — so SSE events flush immediately.
      res.write(value);
    }
  } finally {
    res.end();
  }
}

/** Wrap a per-method handler map as a single connect-style async handler. */
export async function dispatch(
  handlers: HandlerMap,
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  const method = (req.method ?? 'GET').toUpperCase() as keyof HandlerMap;
  const handler = handlers[method];
  if (!handler) {
    res.statusCode = 405;
    res.setHeader('Allow', Object.keys(handlers).join(', '));
    res.end();
    return;
  }
  const webRes = await handler(toWebRequest(req));
  await writeWebResponse(res, webRes);
}
