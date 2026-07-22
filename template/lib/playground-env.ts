/**
 * Browser-side environment injected by the plugin's /__playground entry HTML.
 * (The Next.js version derived these in a server component from process.cwd();
 * here the Vite plugin knows them and inlines them into the bootstrap script.)
 */

declare global {
  interface Window {
    __PG_PROJECT_ID__?: string;
    __PG_CURSOR_CHAT_ENABLED__?: boolean;
    __PG_REL_PATH__?: string;
    __PG_SESSION_TOKEN__?: string;
  }
}

/** Playground dir relative to the host root, POSIX separators (e.g. "playground").
 * Used anywhere a path is embedded into agent prompts or API payloads. */
export const PLAYGROUND_REL: string =
  (typeof window !== 'undefined' && window.__PG_REL_PATH__) || 'playground';

/** Stable per-project id (basename + cwd hash) for scoping localStorage. */
export const PROJECT_ID: string | undefined =
  typeof window !== 'undefined' ? window.__PG_PROJECT_ID__ : undefined;

export const CURSOR_CHAT_ENABLED: boolean =
  typeof window !== 'undefined' && window.__PG_CURSOR_CHAT_ENABLED__ === true;

/** Per-session CSRF token, injected by the plugin bootstrap. Attached as the
 * `x-playground-token` header on mutating API requests (see api-guard.ts). */
export const SESSION_TOKEN: string | undefined =
  typeof window !== 'undefined' ? window.__PG_SESSION_TOKEN__ : undefined;

/** Header name kept in sync with api-guard's SESSION_TOKEN_HEADER. */
export const SESSION_TOKEN_HEADER = 'x-playground-token';

/**
 * Merge the session-token header into a fetch `init`. Applied by every
 * playground request helper so mutating routes accept the call. Preserves any
 * headers the caller already set (Headers, array, or plain-object forms).
 */
export function withSessionToken(init?: RequestInit): RequestInit {
  if (!SESSION_TOKEN) return init ?? {};
  const headers = new Headers(init?.headers);
  headers.set(SESSION_TOKEN_HEADER, SESSION_TOKEN);
  return { ...init, headers };
}
