# Design Playground (Vite edition)

> Drag components and pages onto a canvas and generate AI-powered layout and style variations — right inside your Vite project.

## Quick Start

```bash
# 1. Run the setup script (installs nested deps, configures .gitignore)
node playground/setup.mjs

# 2. Register the plugin in vite.config.ts
#    import { playground } from './playground/plugin'
#    …and add playground() to the plugins array

# 3. Start your dev server
npm run dev

# 4. Open the playground
# Visit http://localhost:5173/__playground (your dev server's port)
```

## Requirements

- **Vite 6+** (tested on Vite 8) with `@vitejs/plugin-react`
- **React 18+** (and matching `react-dom`)
- **Tailwind CSS v4** (for the playground's own UI; your app's styling loads separately via `hostCss`)
- **Node.js 20+** (whatever your Vite requires)
- At least one AI provider CLI installed (see [Providers](#providers) below)

`setup.mjs` enforces these floors by reading the *installed* versions from your host `node_modules` — React 17 or Tailwind v3 are hard-incompatible and setup will refuse to continue.

### Compatibility notes

- **Dev-only by construction** — the plugin is `apply: 'serve'`: the playground, its endpoints, and its code are completely absent from `vite build` output. Nothing ships to production.
- **Vite `base`** — supported. All same-origin requests (fetch, `EventSource`, iframe/anchor URLs, public assets) route through `pgUrl()`, which reads `import.meta.env.BASE_URL`.
- **Routers** — pages render as live iframes at their real URL, so ANY router works for viewing. Route *discovery* is tiered: a TanStack Router adapter (file conventions + `routeTree.gen.ts`) ships today; a dev-only shim reports routes from the live router instance for other setups; `playground.config.json` accepts manual routes as the universal fallback.
- **Layout** — the playground folder lives at the project root (`playground/`) or under `src/playground/`; generated file paths resolve to the actual location.
- **Windows** — supported. CLI providers are spawned through a Windows-safe wrapper.
- **`experimental.bundledDev` (Vite 8 full-bundle dev)** — bundled dev serves only pre-bundled HTML entries, no on-demand module URLs, so the playground cannot run under it. On such hosts, start playground sessions with `PLAYGROUND=1 <your dev command>` — the plugin lifts bundledDev for that session only. Without the variable the playground is dormant (no shim injection, no transforms; `/__playground` shows an explainer) and normal dev is untouched.

## What Gets Installed

The playground lives entirely in `playground/` plus ONE line in your `vite.config.ts`. To uninstall, delete the folder and remove that line: its dependencies live nested inside it and are removed with it. Your `package.json` is never touched.

The setup script checks your project, detects your package manager, and installs the playground's dependencies **nested** under `playground/node_modules/` (so your host `package.json` and lockfile stay clean). It also **configures `.gitignore`** so the playground and generated artifacts (iterations, HTML frames, temp files) are not committed. Run `node playground/setup.mjs --untrack` if playground files were already tracked. To deliberately commit the playground sources (e.g. in the repo where the playground itself is developed), create a `playground/.git-keep-tracked` sentinel file — the managed gitignore block then covers artifacts only. See [SETUP.md](SETUP.md) for details.

---

## How It Works

1. **Discover** your project's existing components with one click
2. **Drag** components onto an infinite canvas
3. **Iterate** — the AI generates layout and style variations automatically
4. **Compare** variations side-by-side on the canvas
5. **Copy** the code you like back into your project

Everything happens locally. Your code stays on your machine.

---

## Providers

The playground supports three AI provider CLIs — Cursor, Claude Code, and Codex. You can switch between them from **Model Settings** in the toolbar.

### Cursor (Default)

The Cursor editor's agent CLI. If you use Cursor as your editor, this is already available.

- [Install Cursor](https://cursor.com)
- Enable the CLI: Cursor → Settings → Enable CLI

### Claude Code

Anthropic's command-line coding agent.

```bash
npm install -g @anthropic-ai/claude-code
```

Claude Code offers additional options you can configure in Model Settings:

| Option       | Description                              | Default |
| ------------ | ---------------------------------------- | ------- |
| Effort Level | How thoroughly the AI explores solutions | High    |
| Budget Limit | Maximum spend per generation (USD)       | No limit|
| Max Turns    | Maximum conversation turns per generation| No limit|

### Codex

OpenAI's command-line coding agent. Configure sandbox and reasoning-effort options in Model Settings.

---

## Canvas Basics

- **Pan** — Drag with the middle mouse button, or use the scroll wheel (a left-drag on empty space rubber-band selects)
- **Zoom** — Pinch or Ctrl/Cmd + scroll
- **Select** — Click a component card
- **Multi-select** — Shift + click, or drag a selection box
- **Delete** — Select a card and press Backspace/Delete

### Component Cards

Each card on the canvas shows a live preview of a component variation. Cards display:

- A rendered preview of the component
- The model that generated it
- The iteration number
- Actions: copy code, iterate further, view full screen

---

## Generating Variations

### From the Canvas

1. Select a component card
2. Click the **⚡** button to open the iterate popover
3. Optionally add a prompt describing what you want changed
4. Choose how many variations to generate
5. New variations appear as connected cards on the canvas

### From Chat

Use the built-in chat panel to describe what you want in natural language. The AI will generate or modify components based on your description.

- **Shift + Tab** — Cycle through available models in chat
- **Enter** — Send your message
- **Shift + Enter** — New line

---

## Project Discovery

Open **Discover** from the sidebar to scan your project for existing React components. The playground will:

1. Find all component files in your project
2. Analyze each component's props, variants, and structure
3. Add them to your component library for use on the canvas

---

## Skills

The playground includes built-in prompt templates (called "skills") for common tasks:

| Skill             | What It Does                                        |
| ----------------- | --------------------------------------------------- |
| **Iterate**       | Generate style and layout variations of a component |
| **Landing Page**  | Create full landing page designs                    |
| **Design System** | Build consistent component libraries                |
| **Dashboard**     | Generate data dashboard layouts                     |

Skills provide optimized prompts so you get better results without needing to write detailed instructions yourself.

---

## Model Settings

Open **Model Settings** from the toolbar gear icon to:

- Switch between Cursor and Claude Code providers
- Enable or disable specific AI models
- Configure Claude Code advanced options (effort, budget, turns)
- Refresh the available model list

Your provider and model preferences are saved in your browser and persist across sessions.

---

## Project Structure

```
playground/
├── plugin/            # The Vite plugin (dev-server middleware, virtual modules)
├── server/            # Backend handlers (generate, discover, models) — dev-server only
├── discovery/         # Router adapters + tiered page discovery
├── ui/                # Playground app entry (/__playground), registry, viewers
├── lib/               # Shared utilities, stores, provider configs
├── nodes/             # Canvas node components (cards, groups)
├── skills/            # Built-in prompt templates
├── docs/              # Technical documentation
├── playground.config.tsx   # Host config, browser side (hostCss, decorators, previewSeam)
├── playground.config.json  # Host config, plain data (router, componentRoots, exclude, routes)
└── setup.mjs          # Setup script
```

---

## Telemetry

The playground collects **anonymous, content-free usage telemetry** in dev only
(feature usage counts, generation durations, error categories — never prompts,
code, file paths, or names; multiplayer guests are never recorded; production
builds of your app send nothing). Disable anytime with
`PLAYGROUND_TELEMETRY_DISABLED=1`, `DO_NOT_TRACK=1`, or editing
`~/.config/design-playground/telemetry.json`. Full event list, guarantees, and
audit pointers: [TELEMETRY.md](TELEMETRY.md).

---

## Troubleshooting

**"Provider not found" error**
Make sure your chosen CLI is installed and available in your terminal's PATH. Run `cursor --version` or `claude --version` to verify.

**Models not loading**
Click the refresh button in Model Settings. If using Cursor, make sure the Cursor app is running.

**Generation seems stuck**
Check your terminal for error output. You can cancel an in-progress generation from the canvas toolbar.

**Components not discovered**
Make sure your components are standard React/JSX files. The discovery scan looks for `.tsx` and `.jsx` files with default exports.
