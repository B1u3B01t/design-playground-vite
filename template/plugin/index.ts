/**
 * Design Playground — Vite plugin.
 *
 * The Node-side half of the playground. Everything the Next.js version did
 * with API route handlers happens here instead, as dev-server middleware:
 *
 *   - Serves the playground UI as its own HTML entry at /__playground
 *     (the UI is a separate React app on the SAME dev server + module graph,
 *     so it can import host components directly — never a host route).
 *   - Mounts every /playground/api/* endpoint (discovery, generation, files).
 *     Handlers are TS modules under playground/server/, loaded through
 *     `server.ssrLoadModule` so they go through Vite's transform pipeline and
 *     resolve the playground's NESTED node_modules — nothing is bundled into
 *     the host's vite.config load.
 *   - Bridges Vite's chokidar watcher + HMR websocket to the generation loop.
 *
 * `apply: 'serve'` — the plugin (and every endpoint) vanishes from builds.
 *
 * IMPORTANT: this module (and its relative imports) is bundled into the host's
 * vite.config by esbuild at config-load time. Keep top-level imports limited to
 * Node builtins and `vite` types so config load never depends on the nested
 * install having been run.
 */

import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { builtinModules, createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import type { Alias, Connect, Plugin, UserConfig, ViteDevServer } from 'vite';
import { buildBundledDevHtml, buildEntryHtml, buildSetupRequiredHtml } from './html';
import {
  HOST_SHIM_VIRTUAL_ID,
  TSR_VIRTUAL_ID,
  hostShimSource,
  tsrWrapSource,
} from './shim';
import { resolveWithExtensions, salvageHostImport } from './salvage';
import { ensureRegistryModulesGen } from './gen-modules';
import { collectHostThemeTokens, hostThemeBlock } from './host-theme';
import { componentRootPrefixes, getRouterKind } from '../lib/host-paths';
import {
  VARIANTS_VIRTUAL_ID,
  readVariantSlots,
  rewriteVariantImports,
  variantsVirtualSource,
  type VariantSlot,
} from './variants';

const PG_DIR = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

/** UI entry base path: `/__playground` (+ `/iterations/:slug`, `/pdf`). */
const UI_BASE = '/__playground';
/** API prefix — kept identical to the Next version so client code is unchanged. */
const API_BASE = '/playground/api';

function toPosix(p: string): string {
  return p.split(path.sep).join('/');
}

/** True once `node playground/setup.mjs` has installed the nested deps. */
function nestedDepsInstalled(): boolean {
  return fs.existsSync(path.join(PG_DIR, 'node_modules', '@xyflow', 'react', 'package.json'));
}

/** Stable per-project id — port of the Next page.tsx logic (basename + sha1(cwd)). */
function computeProjectId(root: string): string {
  return `${path.basename(root)}-${createHash('sha1').update(root).digest('hex').slice(0, 8)}`;
}

/** Virtual-module prefix that proxies a node builtin past a host alias shim
 * (see builtinAliasOverrides). */
const BUILTIN_PROXY_PREFIX = '\0playground-builtin:';

/** Codegen an ESM proxy for a node builtin. The generated module re-binds the
 * builtin at RUNTIME through process.getBuiltinModule, so no import of the
 * builtin's name ever appears where a host alias could capture it. Only ever
 * evaluated in node-side environments (the SSR module runner) — playground UI
 * code never imports builtins. Named exports are enumerated here, plugin-side,
 * from the real module. */
function builtinProxySource(name: string): string {
  const mod = createRequire(import.meta.url)(name) as Record<string, unknown>;
  const keys = Object.keys(mod).filter(
    (k) => /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(k) && k !== 'default',
  );
  return [
    `const m = process.getBuiltinModule && process.getBuiltinModule(${JSON.stringify(name)});`,
    `if (!m) throw new Error('[playground] Node >= 20.16 (process.getBuiltinModule) is required to load ${name} past a host alias shim.');`,
    ...keys.map((k) => `export const ${k} = m[${JSON.stringify(k)}];`),
    `export default m;`,
  ].join('\n');
}

/**
 * Hosts sometimes alias node builtins to browser shims for their client code
 * (e.g. `path: './vite-stubs/path-stub.ts'`). Vite aliases apply to every
 * environment, so those shims would also hijack the playground's ssr-loaded
 * server modules, whose `path`/`fs`/… imports must stay native. For each host
 * alias entry whose string `find` names a builtin, prepend a higher-priority
 * entry (mergeAlias puts config-hook aliases first) that, when the IMPORTER is
 * a playground module, resolves to a virtual proxy binding the real builtin
 * (the dev plugin container drops `external` from alias results, so
 * externalizing here is not an option), and replays the host's replacement for
 * everything else — host behavior is unchanged. Regex finds that happen to
 * match builtins are left alone.
 */
function builtinAliasOverrides(userConfig: UserConfig, pgDirPosix: string): Alias[] {
  const raw = userConfig.resolve?.alias;
  const hostEntries: { find: string | RegExp; replacement: string }[] = Array.isArray(raw)
    ? raw
    : raw
      ? Object.entries(raw).map(([find, replacement]) => ({ find, replacement }))
      : [];
  const builtinIds = new Set(builtinModules.flatMap((m) => [m, `node:${m}`]));
  const out: Alias[] = [];
  for (const entry of hostEntries) {
    const { find, replacement } = entry;
    if (typeof find !== 'string' || !builtinIds.has(find) || typeof replacement !== 'string')
      continue;
    const customResolver = async function (
      this: {
        resolve: (
          id: string,
          importer: string | undefined,
          opts: Record<string, unknown>,
        ) => Promise<unknown>;
      },
      source: string,
      importer: string | undefined,
      options: Record<string, unknown>,
    ) {
      // `source` is the already-substituted id; our replacement is the
      // identity, so it still names the builtin (possibly a subpath).
      if (importer && toPosix(importer).startsWith(`${pgDirPosix}/`)) {
        const id = source.startsWith('node:') ? source : `node:${source}`;
        return { id: BUILTIN_PROXY_PREFIX + id };
      }
      // Replay the host's own mapping (same first-occurrence substitution and
      // skipSelf the alias plugin, exactly like the stock behavior).
      return this.resolve(source.replace(find, replacement), importer, {
        skipSelf: true,
        ...options,
      });
    };
    out.push({
      find,
      replacement: find,
      customResolver,
    } as unknown as Alias);
  }
  return out;
}

/** PLAYGROUND=1 (any value except ''/'0'/'false') — this dev session was
 * explicitly started for playground work. Only consulted on hosts that enable
 * `experimental.bundledDev`, where the playground must choose between staying
 * dormant and lifting bundledDev for the session. */
function playgroundSessionRequested(): boolean {
  const v = process.env.PLAYGROUND;
  return v !== undefined && v !== '' && v !== '0' && v !== 'false';
}

export function playground(): Plugin[] {
  let pgRelPath = 'playground';
  let rootDir = process.cwd();
  // True when the RESOLVED config runs Vite's full-bundle dev mode
  // (experimental.bundledDev): only pre-bundled HTML entries are served, so
  // the playground UI (and its /@id/ virtuals) can never load. The playground
  // then goes fully dormant: /__playground serves an explainer, and no host
  // HTML/code is touched. PLAYGROUND=1 instead lifts bundledDev for the
  // session (see the config hook).
  let bundledDevActive = false;
  // Swappable-component slots (playground/variants/slots.json), read through an
  // mtime cache so a slot created AT RUNTIME (point-and-pick) takes effect
  // without a dev-server restart. One statSync per transformed src module is
  // noise next to the transform itself. Empty ⇒ the variant transform is a
  // no-op. (The slots route additionally invalidates the module graph on slot
  // creation so already-transformed importers re-run through this.)
  const slotsFile = path.join(PG_DIR, 'variants', 'slots.json');
  let slotsCache: { mtimeMs: number; slots: VariantSlot[] } = { mtimeMs: -2, slots: [] };
  const getSlots = (): VariantSlot[] => {
    let mtimeMs = -1;
    try {
      mtimeMs = fs.statSync(slotsFile).mtimeMs;
    } catch {
      mtimeMs = -1; // missing file — still cache the empty read
    }
    if (mtimeMs !== slotsCache.mtimeMs) {
      slotsCache = { mtimeMs, slots: readVariantSlots(PG_DIR) };
    }
    return slotsCache.slots;
  };

  // Per-session CSRF token: minted once per dev-server process, injected into
  // the /__playground bootstrap, and required on every mutating API request
  // (see lib/api-guard.ts). A cross-origin page cannot read the bootstrap, so
  // it cannot forge the header. `process.env` is the cross-module channel to
  // the ssr-loaded handler modules (same process).
  const sessionToken = randomBytes(24).toString('hex');
  process.env.PLAYGROUND_SESSION_TOKEN = sessionToken;

  const main: Plugin = {
    name: 'design-playground',
    apply: 'serve',

    config(userConfig) {
      const root = userConfig.root ? path.resolve(userConfig.root) : process.cwd();
      rootDir = root;
      pgRelPath = toPosix(path.relative(root, PG_DIR)) || 'playground';

      // Mirror Vite allowedHosts into the API guard so agent routes work when
      // the dev server is accessed via a custom domain (not just loopback).
      const allowedHosts = userConfig.server?.allowedHosts;
      if (Array.isArray(allowedHosts)) {
        const hosts = allowedHosts.filter(
          (h): h is string => typeof h === 'string' && h.length > 0 && h !== 'all',
        );
        if (hosts.length > 0) {
          process.env.PLAYGROUND_TRUSTED_HOSTS = hosts.join(',');
        }
      }

      // `bundledDev` is Vite ≥8 only — read/write it through casts so this
      // module stays typecheck-clean on Vite 6/7 hosts.
      const hostBundledDev = Boolean(
        (userConfig.experimental as Record<string, unknown> | undefined)?.bundledDev,
      );
      if (hostBundledDev && !playgroundSessionRequested()) {
        // Bundled-dev session without PLAYGROUND=1: contribute nothing, so the
        // host's default entry scan and watcher are exactly as configured.
        // configResolved logs the dormant warning; /__playground explains.
        return;
      }

      const overrides: UserConfig = {
        optimizeDeps: {
          // Setting `entries` replaces Vite's default index.html scan — list it
          // explicitly alongside the playground entry so the scanner pre-bundles
          // BOTH the host's deps and the playground's nested deps at startup.
          // Hosts without a root index.html (custom entry setups) still get the
          // playground entry; their own deps optimize on first request.
          entries: [
            ...(fs.existsSync(path.join(root, 'index.html')) ? ['index.html'] : []),
            `${pgRelPath}/ui/main.tsx`,
          ],
        },
        resolve: {
          // Belt-and-braces against a duplicate React sneaking into the nested
          // install (peerDependencies normally keep it out — see setup.mjs).
          dedupe: ['react', 'react-dom'],
          // Keep host browser-shim aliases for node builtins away from the
          // playground's ssr-loaded server modules (see builtinAliasOverrides).
          alias: builtinAliasOverrides(userConfig, toPosix(PG_DIR)),
        },
        server: {
          watch: {
            ignored: [
              `**/${pgRelPath}/node_modules/**`,
              '**/.playground-temp/**',
              `**/${pgRelPath}/iterations/iterations-images/**`,
            ],
          },
        },
      };
      if (hostBundledDev) {
        // PLAYGROUND=1 on a bundledDev host: lift full-bundle mode for this
        // session (config-hook returns override the user config on merge).
        (overrides as { experimental?: unknown }).experimental = { bundledDev: false };
        console.log(
          '[playground] PLAYGROUND session — experimental.bundledDev is off for this dev server.',
        );
      }
      return overrides;
    },

    configResolved(config) {
      // Authoritative check on the final config (a later plugin's config hook
      // could have enabled bundledDev after ours ran).
      bundledDevActive = Boolean(
        (config.experimental as Record<string, unknown> | undefined)?.bundledDev,
      );
      if (bundledDevActive) {
        config.logger.warn(
          playgroundSessionRequested()
            ? '[playground] PLAYGROUND=1 is set, but experimental.bundledDev is still enabled ' +
                'in the resolved config (enabled by a plugin that runs after playground()?). ' +
                'The playground is dormant — move playground() later in the plugin list.'
            : '[playground] experimental.bundledDev is enabled — bundled dev serves no ' +
                'on-demand module URLs, so the playground is dormant this session. ' +
                'Restart with PLAYGROUND=1 to lift bundledDev and use /__playground.',
        );
      }
    },

    resolveId(id, importer) {
      if (id === TSR_VIRTUAL_ID || id === HOST_SHIM_VIRTUAL_ID || id === VARIANTS_VIRTUAL_ID)
        return id;
      if (id.startsWith(BUILTIN_PROXY_PREFIX)) return id;

      // Salvage broken relative imports in agent-generated files: agents
      // sometimes copy a host component's relative imports verbatim, which
      // don't resolve from the playground folder. Only consulted when the
      // naive resolution would fail — everything else stays Vite's business.
      if (!importer || (!id.startsWith('./') && !id.startsWith('../'))) return;
      const importerDir = path.dirname(importer);
      const generatedDirs = [
        path.join(PG_DIR, 'iterations'),
        path.join(PG_DIR, 'canvas-components'),
      ];
      const isGenerated = generatedDirs.some(
        (dir) => importerDir === dir || importerDir.startsWith(dir + path.sep),
      );
      if (!isGenerated) return;
      if (resolveWithExtensions(path.resolve(importerDir, id))) return; // resolves fine
      const salvaged = salvageHostImport(id, rootDir);
      if (salvaged) {
        console.warn(
          `[playground] repaired broken import "${id}" in ${path.relative(rootDir, importer)} → ${path.relative(rootDir, salvaged)}`,
        );
        return salvaged;
      }
    },

    load(id) {
      if (id === TSR_VIRTUAL_ID) return tsrWrapSource();
      if (id === HOST_SHIM_VIRTUAL_ID) return hostShimSource();
      if (id === VARIANTS_VIRTUAL_ID) return variantsVirtualSource(pgRelPath);
      if (id.startsWith(BUILTIN_PROXY_PREFIX))
        return builtinProxySource(id.slice(BUILTIN_PROXY_PREFIX.length));
    },

    // Rewrite host-src imports of a configured swappable component so they bind
    // a variant-aware version (see plugin/variants.ts). No-op when no slots are
    // declared, or on non-src / node_modules modules. Files on disk unchanged.
    transform(code, id) {
      if (bundledDevActive) return;
      const slots = getSlots();
      if (slots.length === 0) return;
      const idPosix = toPosix(id);
      const rootPrefixes = componentRootPrefixes(rootDir, PG_DIR);
      if (!rootPrefixes.some((p) => idPosix.startsWith(p)) || id.includes('node_modules')) return;
      const rewritten = rewriteVariantImports(code, slots);
      return rewritten ? { code: rewritten, map: null } : undefined;
    },

    transformIndexHtml: {
      order: 'post',
      handler(html, ctx) {
        // Dormant under bundledDev — the /@id/ shim URL could never load.
        if (bundledDevActive) return;
        // Inject the runtime-introspection shim into HOST pages only — the
        // playground UI entry (which also flows through this hook) is skipped.
        const url = ctx.originalUrl ?? ctx.path ?? '';
        if (url.startsWith(UI_BASE)) return;
        return {
          html,
          tags: [
            {
              tag: 'script',
              attrs: { type: 'module', src: `/@id/${HOST_SHIM_VIRTUAL_ID}` },
              injectTo: 'body',
            },
          ],
        };
      },
    },

    configureServer(server) {
      const root = server.config.root;
      const projectId = computeProjectId(root);

      // Keep the host-component glob file in sync with componentRoots. Writes
      // only on content change; a componentRoots edit needs a server restart.
      ensureRegistryModulesGen(PG_DIR);

      // ── /__playground — the UI entry ────────────────────────────────────
      server.middlewares.use(async (req, res, next) => {
        const url = (req.url ?? '').split('?')[0] ?? '';
        if (url !== UI_BASE && !url.startsWith(`${UI_BASE}/`)) return next();
        if (req.method !== 'GET' && req.method !== 'HEAD') return next();
        try {
          if (bundledDevActive) {
            res.statusCode = 200;
            res.setHeader('Content-Type', 'text/html');
            res.end(buildBundledDevHtml());
            return;
          }
          if (!nestedDepsInstalled()) {
            res.statusCode = 200;
            res.setHeader('Content-Type', 'text/html');
            res.end(buildSetupRequiredHtml(pgRelPath));
            return;
          }
          const html = buildEntryHtml({
            projectId,
            cursorChatEnabled: await getCursorChatFlag(server),
            pgRelPath,
            sessionToken,
            // Re-scanned per page load so theme edits don't need a restart.
            hostTheme: collectHostThemeTokens(root, PG_DIR),
          });
          const transformed = await server.transformIndexHtml(req.url ?? UI_BASE, html);
          res.statusCode = 200;
          res.setHeader('Content-Type', 'text/html');
          res.end(transformed);
        } catch (err) {
          next(err);
        }
      });

      // ── /playground/api/* — ported route handlers ───────────────────────
      // The router module is ssr-loaded lazily on first request (and re-loaded
      // automatically by Vite's module graph when its files change), so the
      // playground's server code is editable live like any other source file.
      server.middlewares.use(API_BASE, (req, res, next) => {
        if (bundledDevActive) {
          res.statusCode = 503;
          res.setHeader('Content-Type', 'application/json');
          res.end(
            JSON.stringify({
              success: false,
              error:
                'Playground is dormant: experimental.bundledDev is enabled. Restart the dev server with PLAYGROUND=1.',
            }),
          );
          return;
        }
        void handleApi(server, pgRelPath, req, res).catch((err) => {
          if (res.headersSent) {
            res.end();
            console.error('[playground] API handler failed mid-response:', err);
            return;
          }
          next(err);
        });
      });
    },
  };

  // Separate post-enforced plugin: rewrite '@tanstack/react-router' to the
  // registering wrapper in host modules that CREATE a router. Post order so it
  // sees the compiled JS (after the React/TS transform) with intact ESM
  // imports. Conservative predicate — host src only, both the package import
  // and a createRouter call present. Tier-1 is corroborative: if this rewrite
  // ever misfires for an exotic host, discovery still works via the static
  // adapter + config tiers.
  const tsrRewrite: Plugin = {
    name: 'design-playground:tsr-rewrite',
    apply: 'serve',
    enforce: 'post',
    transform(code, id) {
      if (bundledDevActive) return;
      // Only meaningful on TanStack Router hosts; `auto` keeps the rewrite
      // armed and relies on the '@tanstack/react-router' predicate below.
      const routerKind = getRouterKind(PG_DIR);
      if (routerKind !== 'tanstack' && routerKind !== 'auto') return;
      const idPosix = toPosix(id);
      const rootPrefixes = componentRootPrefixes(rootDir, PG_DIR);
      if (!rootPrefixes.some((p) => idPosix.startsWith(p))) return;
      if (!code.includes('createRouter') || !code.includes('@tanstack/react-router')) return;
      if (id.includes('node_modules')) return;
      return {
        code: code
          .split(`'@tanstack/react-router'`)
          .join(`'${TSR_VIRTUAL_ID}'`)
          .split(`"@tanstack/react-router"`)
          .join(`"${TSR_VIRTUAL_ID}"`),
        map: null,
      };
    },
  };

  // Agent-generated files (iterations, canvas components, variants) are
  // written in the HOST's design vocabulary (bg-surface, font-display, …).
  // They render in the playground document, whose utilities compile in the
  // playground's OWN Tailwind unit (playground-tailwind-entry.css, scoped to
  // playground sources) — a unit that knows nothing about the host's @theme,
  // so host-token utilities emit no CSS at all. Bridge it here: append the
  // host's scanned @theme declarations to the playground entry at transform
  // time, as `@theme inline` tokens referencing the LIVE :root variables
  // (hostCss loads in the same document) with the scanned values as
  // fallbacks. In-memory only — no host file is read differently, nothing is
  // written to disk, and the host's own pipeline is never touched. (Injecting
  // @source/@theme into the HOST's stylesheet instead is a dead end: it can
  // break @import ordering, and Tailwind ignores late @source directives.)
  const hostThemeBridge: Plugin = {
    name: 'design-playground:host-theme-bridge',
    apply: 'serve',
    enforce: 'pre',
    transform(code, id) {
      const file = toPosix(id.split('?')[0] ?? id);
      // Both Tailwind units need the bridge: the playground document's entry
      // AND the variants entry that ships into host pages (plugin/variants.ts).
      const isPlaygroundEntry = file === `${toPosix(PG_DIR)}/playground-tailwind-entry.css`;
      const isVariantsEntry = file === `${toPosix(PG_DIR)}/variants-tailwind-entry.css`;
      if (!isPlaygroundEntry && !isVariantsEntry) return;
      const tokens = collectHostThemeTokens(rootDir, PG_DIR);
      if (!tokens) return;
      // The entry already uses @theme after other statements, so appending is
      // safe — unlike @source, late @theme blocks are honored by Tailwind.
      // The variants entry loads into the HOST document, where emitting
      // same-named :root vars would cycle the host's own tokens — reference
      // mode keeps that sheet emission-free (see hostThemeBlock).
      return { code: code + hostThemeBlock(tokens, { reference: isVariantsEntry }), map: null };
    },
  };

  return [main, tsrRewrite, hostThemeBridge];
}

type RouterModule = {
  handleApiRequest: (
    req: Connect.IncomingMessage,
    res: import('node:http').ServerResponse,
    ctx: { server: ViteDevServer; apiBase: string },
  ) => Promise<void>;
};

async function handleApi(
  server: ViteDevServer,
  pgRelPath: string,
  req: Connect.IncomingMessage,
  res: import('node:http').ServerResponse,
): Promise<void> {
  if (!nestedDepsInstalled()) {
    res.statusCode = 503;
    res.setHeader('Content-Type', 'application/json');
    res.end(
      JSON.stringify({
        success: false,
        error: `Playground dependencies missing — run: node ${pgRelPath}/setup.mjs`,
      }),
    );
    return;
  }
  const mod = (await server.ssrLoadModule(`/${pgRelPath}/server/router.ts`)) as RouterModule;
  await mod.handleApiRequest(req, res, { server, apiBase: API_BASE });
}

/** CursorChat is gated behind a PostHog feature flag (defaults off). Loaded
 * through the ssr module so the PostHog client lives in playground code, not
 * the config bundle; any failure means "off". */
async function getCursorChatFlag(server: ViteDevServer): Promise<boolean> {
  try {
    const mod = (await server.ssrLoadModule(
      `/${toPosix(path.relative(server.config.root, PG_DIR))}/lib/telemetry/server.ts`,
    )) as { getFeatureFlag?: (flag: string, fallback: boolean) => Promise<boolean>; initTelemetryNotice?: () => void };
    mod.initTelemetryNotice?.();
    return (await mod.getFeatureFlag?.('playground-cursor-chat', false)) ?? false;
  } catch {
    return false;
  }
}
