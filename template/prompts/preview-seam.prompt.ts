/**
 * Prompt template for the AI preview-seam step (onboarding wizard).
 *
 * The agent wires the host app to interpret the playground's `__pg_*` page
 * preview params. Safety contract: NEW files are written directly, but any
 * change to an EXISTING file is written as a full modified copy under the
 * proposed dir — the wizard shows diffs and the user applies or discards.
 * See server/onboarding.ts.
 */

interface PreviewSeamParams {
  /** Playground dir relative to the host root, e.g. `playground`. */
  playgroundDir: string;
  /** Where full modified copies of existing files go, host-root-relative. */
  proposedDir: string;
  /** The JSON manifest the agent must write, host-root-relative. */
  resultFile: string;
}

export function previewSeamPrompt({ playgroundDir, proposedDir, resultFile }: PreviewSeamParams): string {
  return `You are wiring this app's "preview seam" for its design playground. Work carefully and follow the file rules EXACTLY.

## What the preview seam is

The playground renders this app's real pages in same-origin iframes. To let designers preview pages against mock data states, the playground appends query params to the iframe URL — and THIS APP decides what they mean:

- \`__pg=1\` — always present on playground previews. The app should serve mock data / a mock session so previews never hit a real backend.
- \`__pg_scenario=<value>\` — how much data to show. Conventional values: \`typical\` (default, no param sent), \`empty\`, \`dense\`, \`error\` (every API call fails so error states render).
- \`__pg_user=<value>\` / \`__pg_state=<value>\` — mock persona and journey state. ONLY relevant if the app has real auth/user flows; skip if auth is stubbed or absent.
- \`__pg_force=1\` — seed the mock session even when a real developer session exists.

Params equal to the default preset are omitted — the app's no-param behavior IS the default.

## Step 1: Study the app's data layer

Explore the codebase (host root = current directory). Find where data comes from in dev:
- MSW handlers / fixture builders?
- An axios/fetch client with interceptors?
- Static fixtures or in-memory stores?

Decide the cleanest single point to hook scenario switching in. Prefer the smallest possible change to existing files: typically ONE new module that reads the params, plus 1–3 line hooks where fixtures/handlers/clients are created.

## Step 2: Implement

Scenarios to implement (adapt to what the app can support):
- \`empty\` — collections/lists render their empty states.
- \`dense\` — noticeably more data than usual (stress layouts). Deterministic, no randomness.
- \`error\` — API calls fail with the app's real error shape, so real error paths run.
- Personas/states (\`__pg_user\`/\`__pg_state\`) only if the app has genuine auth flows worth previewing; otherwise leave them out entirely.

**FILE RULES — read twice, follow exactly:**
1. A file that does NOT exist yet (e.g. the new seam module): create it directly at its real path.
2. A file that ALREADY exists (including \`${playgroundDir}/playground.config.tsx\`): NEVER modify it in place. Instead write the COMPLETE modified file to \`${proposedDir}/<original-path>\` (mirror the path, e.g. a change to \`src/mocks/handlers.ts\` goes to \`${proposedDir}/src/mocks/handlers.ts\`). The user reviews these as diffs before anything is applied.
3. Keep existing-file changes minimal — import + hook lines only where possible.

## Step 3: Declare the presets

The playground reads \`previewSeam\` from \`${playgroundDir}/playground.config.tsx\`. Propose (via the rule-2 copy) adding/updating it to declare exactly what you implemented, e.g.:

\`\`\`tsx
previewSeam: {
  scenarios: [
    { value: 'typical', label: 'Typical data', default: true },
    { value: 'empty', label: 'Empty' },
    { value: 'dense', label: 'Dense' },
    { value: 'error', label: 'API errors' },
  ],
  // users/states only if implemented
},
\`\`\`

Only declare lists you actually implemented — the playground hides pickers for absent lists.

## Step 4: Write the result manifest

LAST, write \`${resultFile}\` — a single JSON object, no markdown, no comments:

\`\`\`json
{
  "summary": "<2-4 sentences: what was hooked where, and which scenarios/personas work>",
  "newFiles": ["<host-root-relative paths of files you created directly>"],
  "editedFiles": ["<host-root-relative ORIGINAL paths of files you proposed changes to>"],
  "previewSeam": { "scenarios": [ { "value": "typical", "label": "Typical data", "default": true } ] }
}
\`\`\`

- \`editedFiles\` paths are the ORIGINAL locations (not the \`${proposedDir}/\` copies).
- Every path host-root-relative, forward slashes.

## Hard rules

- NEVER edit an existing file in place (rule 2 above). The ONLY direct writes allowed: brand-new files, files under \`${proposedDir}/\`, and \`${resultFile}\`.
- Do not touch \`${playgroundDir}/\` internals (server/, ui/, lib/, plugin/) — only \`playground.config.tsx\` via a proposed copy.
- No new dependencies. No test changes. Keep the app's code style.
- Behavior without \`__pg=1\` must be byte-for-byte identical to today — normal dev, tests, and production must be unaffected.
`;
}
