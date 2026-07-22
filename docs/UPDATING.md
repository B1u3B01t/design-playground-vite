# Updating an installed playground

```sh
node <path-to>/vite-playground/bin/vite-playground.mjs update [--dry-run]
```

Run from inside the host app. The installer wrote
`playground/.playground-manifest.json` at install time — the sha256 of every
framework file as shipped. `update` uses it to decide, per file:

- **disk == current template** → nothing to do.
- **disk == originally shipped** (you never touched it) → re-copy the new
  version.
- **missing on disk** → copy (new framework file).
- **disk differs from both** (you modified it) → left alone and listed; diff
  against `template/` manually if you want the upstream change.
- **in manifest but no longer shipped** → listed as removable, never deleted
  automatically.

Never touched, no matter what: your generated config
(`playground.config.tsx`, `playground.config.json`, `tsconfig.json`,
`theme-map.css`, `registry-modules.gen.ts`) and runtime artifacts
(`discovery.json`, `data/`, `previews/`, `variants/`, `iterations/` content,
`.onboarding.json`).

Host-modified files keep their originally-shipped hash in the refreshed
manifest, so reverting your edit later makes the file updatable again.

If the manifest is missing (pre-manifest install), `update` only reports —
it cannot distinguish your edits from upstream changes safely.
