# Playground Setup (Vite edition)

## Quick Start

1. Copy the `playground/` folder into your Vite project's root directory
2. Open a terminal in your project root
3. Run the setup script:
   ```
   node playground/setup.mjs
   ```
4. Register the plugin in your `vite.config.ts`:
   ```ts
   import { playground } from './playground/plugin'

   export default defineConfig({
     plugins: [/* your existing plugins */, playground()],
   })
   ```
5. Start your project (`npm run dev`)
6. Open `http://localhost:5173/__playground`

## Manual Install

If you prefer to skip the script, install the playground's dependencies **nested** —
from inside the playground folder, so nothing lands in your host `package.json`:

```
cd playground
npm install --legacy-peer-deps
```

Use your project's package manager if different: `pnpm install --config.auto-install-peers=false`,
`yarn install`, or `bun install`. The `--legacy-peer-deps` / `auto-install-peers=false` flag keeps
React out of the nested `node_modules` so it resolves to your app's single copy (no "invalid hook
call"). An `.npmrc` in the folder already sets this for npm, so a bare `npm install` there works too.

## Prerequisites

Your project needs these already installed (the setup script verifies the *installed* versions and explains what to do if one is too old):

- **Node.js** — whatever your Vite requires (`engines.node`, e.g. `>=20.19` for Vite 7+). If your Node is too old and you use nvm/fnm/volta, the script offers to install a compatible version and re-run itself; pass `--install-node` (or `--yes`) to skip the prompt.
- **Vite** 6+ with `@vitejs/plugin-react`
- **React** 19+
- **Tailwind CSS** v4 via `@tailwindcss/vite` — v3 won't work (the playground uses v4's CSS-first config: `@import "tailwindcss"`, `@theme`, `@source`, `@plugin`). Migrate with the official codemod: `npx @tailwindcss/upgrade`.

The playground UI is **self-contained** — it ships its own neutral theme (a private `--pg-*` token namespace) and needs **no color setup**. Your own components, when rendered on the canvas, inherit **your app's** theme tokens automatically: `playground.config.tsx` points the playground at your global stylesheet (`hostCss`), and preview decorators wrap every in-document render with your app's providers.

## Host configuration (`playground.config.tsx`)

The playground ships a generated default config at the playground root:

- `hostCss` — your global stylesheet path(s), imported by the playground UI so host components render with their real theme.
- `decorators` — Storybook-style wrappers applied around every in-document component preview (query client, a stub router so `Link`/`useNavigate` don't crash, tooltip provider, …).
- `componentRoots` / `exclude` — where component discovery scans (default `['src']`, minus your routes dir, tests, and generated files).
- `routes` — manual page routes, merged into discovery for routers without an adapter.

## How It Works

1. **Drag** components — or whole pages (rendered live at their real URL) — from the sidebar onto the canvas
2. **Generate variations** by clicking the sparkle icon on any component (requires an agent CLI — Cursor, Claude Code, or Codex)
3. **Compare** variations side-by-side on the canvas
4. **Use a variation** by clicking "Use this" to copy the import path
5. **Delete** variations you don't want — files are removed from your project automatically

## AI Generation

The variation generator runs an agent CLI as a subprocess. At least one of the following must be installed and in your PATH:

- **Cursor** — [Cursor CLI](https://cursor.com/docs/cli/installation), then `cursor agent login`
- **Claude Code** — `npm install -g @anthropic-ai/claude-code`
- **Codex** — `npm install -g @openai/codex`, then `codex login`

Switch providers in the Model Settings dialog (gear icon in the header). Codex runs sandboxed (`workspace-write`) by default — it can read everything but only write inside the repo; this and the reasoning effort are configurable under Advanced Options. The unsandboxed `danger-full-access` mode is **ignored unless** you set `PLAYGROUND_ALLOW_FULL_ACCESS=1` in the dev-server environment, so a stray client toggle can't drop the sandbox on its own.

## Security note (local dev)

The playground's file-writing / CLI-spawning API routes are guarded four ways: they 404 in production, 403 for tunnel/LAN guests, reject cross-site requests, and require a per-session token minted into the `/__playground` page (so a cross-origin page can't forge a request via DNS-rebinding/CSRF). No configuration needed — this is automatic under `vite dev`.

The setup script (`node playground/setup.mjs`) checks for installed providers and will tell you what's missing. Without one, everything else works — you just won't be able to generate new variations from the UI.

## Git

Setup updates your project's `.gitignore` so playground files stay out of version control:

- The full `playground/` (or `src/playground/`) folder
- Runtime artifacts: `.playground-temp/`, `public/.playground/`, uploaded images/PDFs
- HTML design frames under `public/{slug}/` (including iterations)
- Skills installed by the playground (`skills-lock.json`, `.claude/skills/`)

**Your host `package.json` and lockfile are untouched.** The playground's dependencies install nested under `playground/node_modules/` (gitignored), so setup produces no dependency diff for your project to commit.

To deliberately commit the playground sources (e.g. in the repo where the playground itself is developed), create a `playground/.git-keep-tracked` sentinel file before running setup — the managed gitignore block then covers generated artifacts only (nested `node_modules/`, iterations, mock data, `discovery.json`).

**Create Page routes** (route files created from the playground) are host-app pages and remain tracked unless you ignore them yourself.

If you previously committed playground files, stop tracking them (files stay on disk):

```
node playground/setup.mjs --untrack
```

New HTML frames are added to `.gitignore` automatically when created or after generation.

## Removing the Playground

Delete the `playground/` folder and remove the `playground()` line from your `vite.config.ts`. Its nested `node_modules/` (and everything the playground installed) goes with it — there is **nothing else to uninstall**, because the playground never added anything to your `package.json`.
