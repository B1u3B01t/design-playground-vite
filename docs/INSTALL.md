# Installing

```sh
# from anywhere inside the target Vite app
node <path-to>/vite-playground/bin/vite-playground.mjs init
```

Flags:

| Flag | Meaning |
|---|---|
| `--dir src/playground` | Install under `src/` instead of the repo root |
| `--css src/styles/app.css` | Override the detected Tailwind CSS entry |
| `--dry-run` | Show detection + planned actions without writing |
| `--no-setup` | Skip the nested dependency install (run `node playground/setup.mjs` later) |

## What init does

1. **Locates the host** — nearest ancestor `package.json` with a `vite` dep.
2. **Detects** package manager (lockfiles), router (`@tanstack/react-router` /
   `react-router`), the Tailwind CSS entry (first stylesheet importing
   tailwindcss under `src/`), the `@/*` tsconfig alias, and source dirs with
   no components (pre-filled as scan excludes).
3. **Copies** `template/` → `<host>/playground/`.
4. **Generates** `playground.config.tsx` (hostCss + decorators assembled from
   detected libs: TanStack Query client, Jotai provider, TanStack stub
   router), `playground.config.json` (router/componentRoots/exclude/routes),
   and rewrites the playground `tsconfig.json` `@/*` paths to your alias.
5. **Patches** `vite.config.*` — the `playground` import + `playground(),` in
   the plugins array. If your config's shape isn't recognized, it prints the
   two lines to add manually and continues.
6. **.gitignore** — the playground folder is ignored by default (it's an
   installed tool). Create `playground/.git-keep-tracked` before running if
   you want the sources committed; then only generated artifacts are ignored.
7. **Nested install** — runs `playground/setup.mjs`, which validates version
   floors (Vite 6+, React 18+, Tailwind 4+), detects your package manager,
   and installs the playground's dependencies **nested** under
   `playground/node_modules/` (your lockfile is never touched). Inside a pnpm
   workspace it uses `--ignore-workspace`.

## Requirements

Vite ≥ 6, React ≥ 18, Tailwind CSS ≥ 4 (for the playground's own UI), Node ≥
20, and at least one agent CLI on PATH (`claude`, `cursor`, or `codex`) for
the AI features.

## Uninstall

Delete the `playground/` folder and remove the two lines from
`vite.config.ts`. Nested deps live inside the folder and go with it.
