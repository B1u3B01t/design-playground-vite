# Router adapters

Pages render as same-origin iframes at their real URLs, so **any router works
for viewing**. Adapters only affect *discovery* — how the playground learns
which routes exist and which source file owns each one.

## The tiers

1. **Runtime** — a dev-only shim injected into host pages reports the live
   router's route tree to `/playground/api/routes/runtime`. (Currently wired
   for TanStack Router via an import rewrite of `createRouter`.)
2. **Static adapter** — parses router artifacts on disk. Authoritative for
   route → source-file mapping (which AI iteration needs to edit pages).
3. **Config** — manual `routes` in `playground.config.json`:
   ```json
   "routes": [{ "routePath": "/settings", "filePath": "src/pages/Settings.tsx" }]
   ```
4. **AI discovery** — the agent scan can propose routes too.

## Shipped adapters (`template/discovery/adapters/`)

- **`tanstack`** — full support: parses `routeTree.gen.ts`, falls back to
  file-convention scanning of `src/routes` (`.` nesting, `$param`, `_pathless`,
  `index`), and the runtime shim corroborates. `routesDir()` excludes the
  routes dir from component scanning.
- **`react-router`** — detection only. React Router routes are usually
  code-defined with no manifest to parse; pages come from manual `routes`
  config (or a future runtime shim). `getRoutes()` returning `[]` is the
  intended extension point — framework-mode `routes.ts` parsing would slot in
  there.

## Selection

`playground.config.json` → `"router"`:

- `"auto"` (default) — first adapter whose `detect()` matches host deps.
- `"tanstack"` / `"react-router"` — pin an adapter.
- `"none"` — disable static page discovery; manual `routes` still work, and
  components are unaffected.

## Writing an adapter

Implement the `RouterAdapter` interface
(`template/discovery/router-adapter.ts`): `id`, `detect(hostRoot)`,
`getRoutes(hostRoot)` (best-effort, never throw), `routesDir(hostRoot)`.
Register it in the `adapters` array in the same file.
