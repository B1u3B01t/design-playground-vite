# design-playground-vite

An installable **Design Playground** for Vite apps: a dev-only visual canvas
(served at `/__playground` on your existing dev server) where you drop your
app's real components and pages, preview them against mock data, and iterate on
them with a local coding agent (Claude Code, Cursor, or Codex — spawned as CLI
child processes, no API keys stored in the app).

The playground is **vendored into your repo** (shadcn-style): the installer
copies a `playground/` folder into your project, adds one line to your
`vite.config.ts`, generates a host-specific config, and installs the
playground's own dependencies nested inside the folder — your lockfile is never
touched, and nothing ships in production builds (`apply: 'serve'`).

## Requirements

- Vite ≥ 6 (tested on 8)
- React ≥ 18
- Tailwind CSS ≥ 4 (for the playground's own UI; your app's styling is loaded
  separately via `hostCss`)
- Node ≥ 20
- At least one agent CLI on your PATH for the AI features: `claude`, `cursor`,
  or `codex`
- Hosts running Vite's full-bundle dev mode (`experimental.bundledDev`, Vite 8):
  start playground sessions with `PLAYGROUND=1 <your dev command>` — the plugin
  lifts bundledDev for that session (bundled dev serves no on-demand module
  URLs, which the playground needs). Without the variable the playground stays
  dormant: normal dev is untouched and `/__playground` shows an explainer.

## Install

```sh
npx design-playground-vite@latest init
```

(From a clone instead: `node <path-to-clone>/bin/vite-playground.mjs init`.)

Run it from anywhere inside the target app; the installer walks up to the
nearest `package.json` with a `vite` dependency. **Monorepos**: run it from
inside the app package (e.g. `apps/web/` or `frontend/web/`), not the
workspace root — package-manager detection walks up to the root lockfile on
its own. It will:

1. Detect your package manager, router, CSS entry, and `@/` path alias.
2. Copy `template/` → `<your-app>/playground/`.
3. Generate `playground/playground.config.tsx` + `playground.config.json`,
   `playground/tsconfig.json`, `playground/registry-modules.gen.ts`,
   `playground/preview-providers.tsx`, and `playground/theme-map.css` for your
   host.
4. Add `playground()` to your `vite.config.ts` (or print the two lines to add
   manually if your config is unusual).
5. Append playground artifact entries to your `.gitignore`.
6. Run the nested dependency install (`playground/setup.mjs`).

Then start your dev server and open `http://localhost:<port>/__playground`.

Other commands:

```sh
npx design-playground-vite init --dir src/playground   # install under src/ instead
npx design-playground-vite init --css src/styles/app.css
npx design-playground-vite@latest update               # re-copy unmodified framework files
npx design-playground-vite update --dry-run
```

## How it works

- **One integration point** — `playground()` in your Vite plugin list. The
  plugin serves the playground UI as a separate React app on your dev server's
  module graph and handles `/playground/api/*` as dev middleware.
- **Discovery** — an agent CLI scans your routes and components and writes
  `playground/discovery.json`; components load live through `import.meta.glob`
  over your source roots (configurable via `componentRoots`).
- **Component previews** — render in isolation with mock props from
  `playground/data/*.mockData.ts` and host providers you declare as
  `decorators` in `playground.config.tsx`. No network.
- **Page previews** — render your real pages in same-origin iframes with
  `?__pg=1` (plus optional persona/state/scenario params — see
  `docs/PREVIEW-SEAM.md` for the contract your app can implement).
- **Iterations** — the agent writes `playground/iterations/*.iteration-N.tsx`,
  which appear on the canvas via HMR with no codegen step.

## Repo layout

| Path | Purpose |
|------|---------|
| `bin/vite-playground.mjs` | Zero-dependency installer CLI (`init`, `update`) |
| `installer/` | Detection, copy/manifest, per-host generation, vite-config patch |
| `template/` | The playground itself — copied verbatim into hosts |
| `docs/` | INSTALL, PREVIEW-SEAM, ROUTER-ADAPTERS, UPDATING |

## Router support

Page discovery is adapter-based (`template/discovery/router-adapter.ts`):

- **TanStack Router** — full support (static `routeTree.gen.ts` parsing +
  runtime route registration).
- **React Router** — detection stub; pages via manual `routes` config for now.
- **No router / anything else** — declare pages manually in
  `playground.config.json` (`routes: [{ path, name }]`).

Components work the same on every host regardless of router.

## License

Dual regime — see [LICENSE.md](LICENSE.md):

- `bin/`, `installer/`, `docs/`: **MIT**.
- `template/` (the playground itself, including the copy vendored into your
  repo): **PolyForm Shield 1.0.0** — free to use in your own products; don't
  ship a competing playground product with it.
