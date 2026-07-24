/**
 * The /__playground HTML entry.
 *
 * The playground UI is its own single-page React app served by the dev-server
 * middleware — NOT a route inside the host app's router. It shares the host's
 * Vite module graph (same React instance, same transform pipeline), which is
 * what lets canvas nodes import host components directly.
 */

/** Runs synchronously in HTML — patches fetch before any bundled JS runs.
 * Adds the ngrok skip-warning header to same-origin requests when the
 * playground is viewed through a tunnel. Ported from the Next layout.tsx. */
const TUNNEL_FETCH_PATCH = `(function(){if(typeof window==="undefined"||window.__playgroundTunnelFetchPatched)return;var h=location.hostname;if(h==="localhost"||h==="127.0.0.1"||h==="[::1]")return;window.__playgroundTunnelFetchPatched=true;var o=window.fetch.bind(window);function s(u){if(u.charAt(0)==="/")return true;try{return new URL(u,location.origin).origin===location.origin}catch(e){return false}}window.fetch=function(i,n){var u=typeof i==="string"?i:i instanceof Request?i.url:i.href;if(!s(u))return o(i,n);if(i instanceof Request){var rh=new Headers(i.headers);rh.set("ngrok-skip-browser-warning","true");return o(new Request(i,{headers:rh}),n)}var h2=new Headers(n&&n.headers);h2.set("ngrok-skip-browser-warning","true");return o(i,Object.assign({},n,{headers:h2}))}})();`;

export interface EntryHtmlOptions {
  /** Stable per-project id (basename + cwd hash) for scoping localStorage. */
  projectId: string;
  /** PostHog-gated CursorChat feature flag. */
  cursorChatEnabled: boolean;
  /** Playground dir relative to the Vite root, POSIX separators, no slashes at ends. */
  pgRelPath: string;
  /** Per-session CSRF token required on mutating API requests. */
  sessionToken: string;
  /** Tailwind v4 theme tokens discovered in the host's CSS (null = none found).
   * Read by prompt builders to keep the agent on the host's palette. */
  hostTheme?: { colors: string[]; fonts: string[] } | null;
}

export function buildEntryHtml(opts: EntryHtmlOptions): string {
  const bootstrap =
    `window.__PG_PROJECT_ID__=${JSON.stringify(opts.projectId)};` +
    `window.__PG_CURSOR_CHAT_ENABLED__=${JSON.stringify(opts.cursorChatEnabled)};` +
    `window.__PG_REL_PATH__=${JSON.stringify(opts.pgRelPath)};` +
    `window.__PG_SESSION_TOKEN__=${JSON.stringify(opts.sessionToken)};` +
    (opts.hostTheme ? `window.__PG_HOST_THEME__=${JSON.stringify(opts.hostTheme)};` : '');
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>Playground</title>
    <script>${TUNNEL_FETCH_PATCH}</script>
    <script>${bootstrap}</script>
  </head>
  <body>
    <div id="pg-root"></div>
    <script type="module" src="/${opts.pgRelPath}/ui/main.tsx"></script>
  </body>
</html>
`;
}

/** Shown when the host dev server runs Vite's full-bundle dev mode
 * (`experimental.bundledDev`): only pre-bundled HTML entries are served, so
 * the playground's on-demand module URLs can never load. The plugin lifts
 * bundledDev for sessions started with PLAYGROUND=1 (see plugin/index.ts). */
export function buildBundledDevHtml(): string {
  return `<!doctype html>
<html lang="en">
  <head><meta charset="UTF-8" /><title>Playground — bundledDev is enabled</title></head>
  <body style="font-family: ui-sans-serif, system-ui; background:#0b0e14; color:#e8ebf1; display:grid; place-items:center; min-height:100vh; margin:0">
    <div style="max-width:36rem; padding:2rem">
      <h1 style="font-size:1.25rem; margin:0 0 0.75rem">Playground is dormant: experimental.bundledDev</h1>
      <p style="opacity:.8; line-height:1.6">This dev server runs Vite's full-bundle dev mode (<code>experimental.bundledDev</code>), which serves only pre-bundled HTML entries. The playground needs on-demand module serving, so it stays dormant on this session.</p>
      <p style="opacity:.8; line-height:1.6">Restart the dev server with <code>PLAYGROUND=1</code> — the playground plugin then disables bundledDev for that session only:</p>
      <pre style="background:#161b26; padding:1rem; border-radius:8px; overflow:auto">PLAYGROUND=1 &lt;your dev command&gt;</pre>
      <p style="opacity:.8">Dev runs without the variable keep bundledDev on and are untouched by the playground.</p>
    </div>
  </body>
</html>
`;
}

/** Friendly page shown when the nested install has not been run yet. */
export function buildSetupRequiredHtml(pgRelPath: string): string {
  return `<!doctype html>
<html lang="en">
  <head><meta charset="UTF-8" /><title>Playground — setup required</title></head>
  <body style="font-family: ui-sans-serif, system-ui; background:#0b0e14; color:#e8ebf1; display:grid; place-items:center; min-height:100vh; margin:0">
    <div style="max-width:36rem; padding:2rem">
      <h1 style="font-size:1.25rem; margin:0 0 0.75rem">Playground setup required</h1>
      <p style="opacity:.8; line-height:1.6">The playground's dependencies are not installed yet. They install nested inside the playground folder — your package.json and lockfile are never touched.</p>
      <pre style="background:#161b26; padding:1rem; border-radius:8px; overflow:auto">node ${pgRelPath}/setup.mjs</pre>
      <p style="opacity:.8">Then restart the dev server and reload this page.</p>
    </div>
  </body>
</html>
`;
}
