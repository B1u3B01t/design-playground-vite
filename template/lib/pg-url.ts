// ============================================================================
// Base-path aware URL builder.
//
// The playground makes ~100 same-origin requests to `/playground/...` (API
// routes, the SSE event stream, iframe srcs, full-screen links). None of these
// are auto-prefixed when the host sets a Vite `base` — routing every such URL
// through `pgUrl()` keeps the playground working under any base.
//
// `import.meta.env.BASE_URL` is the value Vite inlines into the client bundle
// (`'/'` when no base is configured).
// ============================================================================

/** The host's configured base path (e.g. `/docs`), or `''` when unset. */
export function getBasePath(): string {
  const raw = typeof import.meta !== 'undefined' ? (import.meta.env?.BASE_URL ?? '') : '';
  // Normalize: no trailing slash, leading slash guaranteed when non-empty.
  // Vite's default base is '/', which means "no prefix" for our purposes.
  if (!raw || raw === '/') return '';
  const trimmed = raw.replace(/\/+$/, '');
  return trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
}

/**
 * Prefix an absolute app-relative path with the host basePath.
 *
 * Idempotent: passing an already-prefixed path returns it unchanged, so it is
 * safe to wrap a URL that may or may not have been built with `pgUrl` already.
 *
 * @example pgUrl('/playground/api/generate')  // -> '/docs/playground/api/generate' under basePath '/docs'
 */
export function pgUrl(path: string): string {
  // Leave absolute URLs, protocol-relative URLs, and data/blob URIs untouched.
  if (/^([a-z]+:)?\/\//i.test(path) || path.startsWith('data:') || path.startsWith('blob:')) {
    return path;
  }
  const basePath = getBasePath();
  if (!basePath) return path;
  const withLeading = path.startsWith('/') ? path : `/${path}`;
  if (withLeading === basePath || withLeading.startsWith(`${basePath}/`)) {
    return withLeading; // already prefixed
  }
  return `${basePath}${withLeading}`;
}
