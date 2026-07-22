/**
 * Prompt template for per-component AI analysis.
 *
 * The agent NO LONGER edits registry.tsx or discovery.json. It only:
 *   1. Writes `data/<Name>.mockData.ts` with realistic mock props.
 *   2. (Optionally) adds a props fetcher for live-data components.
 *   3. Writes the analysis JSON to a result file (and echoes it as an
 *      `ANALYSIS_RESULT: {json}` stdout line as a fallback channel — CLIs
 *      that summarize their final message drop the literal line, but file
 *      writes land verbatim).
 *
 * The analyze ROUTE reads the file (or the line), validates it, writes it
 * into discovery.json, and runs the deterministic registry codegen. This
 * keeps registry.tsx untouched by the agent — a bad agent edit can no longer
 * brick the whole playground.
 */

interface DiscoveryAnalyzeParams {
  id: string;
  name: string;
  componentPath: string;
  type: 'page' | 'component';
  playgroundDir: string;
  /** Project-root-relative path the agent must write the analysis JSON to. */
  resultFile: string;
  /** Real data fetched from the app's data source. Use verbatim for mock props. */
  propsSnapshot?: Record<string, unknown>;
  /** If this is a child component, the parent's registry ID. */
  parentId?: string;
}

export function discoveryAnalyzePrompt({
  id,
  name,
  componentPath,
  type,
  playgroundDir,
  resultFile,
  propsSnapshot,
  parentId,
}: DiscoveryAnalyzeParams): string {
  const cleanName = name.replace(/\s+/g, '');
  const mockDataFilename = `${cleanName}.mockData.ts`;

  const pageInstructions = `This is a page — a TanStack Router route file (from the app's routes directory, e.g. \`src/routes/**\`). Examine its structure carefully:

**CRITICAL — route files export a \`Route\`, not a renderable component:**
Route files export a \`Route\` object created via \`createFileRoute(...)\` (or \`createRootRoute\`). That \`Route\` is a ROUTE definition — it is NOT directly renderable and must NEVER be registered. What you register is the page's underlying **presentational component**:
- The component function passed to the route (\`component: PageComponent\`) — often defined in the same file. If it is a named export, register it via that named export.
- Or a child component that renders the page's actual content (imported and rendered by the route's component).

**If the route file's component is NOT exported** (only the \`Route\` is exported) and no importable child component renders the page content, do NOT invent an import: emit \`ANALYSIS_RESULT\` with a \`"skipped"\` object explaining why (see Step 4) — a good reason suggests extracting the component to a named export. Do NOT write a mock data file in that case.

**Router-coupled components crash outside the router.** A component that calls router hooks (\`useParams\`, \`useLoaderData\`, \`useSearch\`, \`useNavigate\`, \`Route.useParams()\`, \`Route.useLoaderData()\`, etc.) needs the router's context and its data — in the playground it renders standalone and will crash or show nothing. Prefer registering a presentational child component that receives its data via props. If the only candidate is router-coupled and there is no presentational child, emit a \`"skipped"\` result instead.

For pages that CAN be safely registered:
1. **If the route's component renders a SINGLE primary UI component** (e.g. \`<InsightsView />\`), register that imported component directly — use its actual import path and export name.
2. **If the route's component renders MULTIPLE components or significant inline JSX**, is exported, and takes its data via props (no router hooks), register it via its export.
3. **If the route file merely wraps a presentational component with minimal additions**, register the presentational component directly.`;

  const componentInstructions = `This is a standalone component. Register it directly using its actual import path and export name.

If it depends on router context (calls \`useParams\`, \`useLoaderData\`, \`useSearch\`, or a route's \`Route.useX()\` hooks), find the underlying presentational component that takes its data via props and register that instead. If none exists, emit \`ANALYSIS_RESULT\` with a \`"skipped"\` object (see Step 4).`;

  const snapshotSection = propsSnapshot
    ? `## Real data snapshot — use this for mock props

The following is live data fetched directly from this app's data source.
**Use these exact values** when writing the mock props. Do NOT copy any fetch logic — just inline the data as constants.

\`\`\`json
${JSON.stringify(propsSnapshot, null, 2)}
\`\`\`

`
    : '';

  return `You are preparing a component for the design playground. Follow each step exactly.

## Component to prepare

- **Name**: ${name}
- **Path**: ${componentPath}
- **Type**: ${type}

## Step 1: Determine what to register

${type === 'page' ? pageInstructions : componentInstructions}

Decide on the **registry ID** for the component you are registering:
- The registry \`id\` MUST be the PascalCase name of the React component you are registering, converted to kebab-case.
  - Examples: \`Team\` → \`team\`, \`ArticleCard\` → \`article-card\`, \`InsightsView\` → \`insights-view\`
  - Do NOT use the page/route name (e.g. do NOT use \`team-page\` or \`insights-page\`).
- This single kebab-case \`registryId\` is used EVERYWHERE — it links mock data, the props snapshot, iteration variants, and sidebar nesting. Use it consistently.

${snapshotSection}## Step 2: Create the mock data file

Create a file at: \`${playgroundDir}/data/${mockDataFilename}\`

Requirements:
- Export a single \`mockData\` const containing every prop needed to render the component.
- All values must be realistic (real names, real-looking dates, plausible copy — NOT "Lorem ipsum" or "test123").
- No imports. Data values only — EXCEPT callback props: for every required function prop (\`onChange\`, \`onSelect\`, \`onClick\`, …) include a no-op arrow function (\`onChange: () => {}\`) so the component doesn't crash when it calls them.
- Include any enum/variant props (e.g. \`variant: 'expanded'\`) needed for the ideal default preview.

\`\`\`ts
/**
 * Mock data for the ${name} component.
 * Auto-populated by the playground discovery flow — edit freely.
 */

export const mockData = {
  // spread all props the component needs
};
\`\`\`

**Background colour (important):** Some page components have no explicit background — they inherit \`bg-background\` from \`<body>\`. In the playground the component renders inside a wrapper, NOT a \`<body>\`, so that inheritance is lost. If the component relies on the page background colour, include a \`className: 'bg-background'\` prop (never a hardcoded \`bg-white\`) in the mock data if the component accepts one.

## Step 3: Add a props fetcher (only if the component uses real data)

Open \`${playgroundDir}/lib/props-fetchers.server.ts\`.

- **If the component fetches real data** (database, API, CMS, etc.), add an async fetcher entry to the \`propsFetchers\` map. The key MUST be the kebab-case \`registryId\` from Step 1.
  - Mirror the real data-fetching logic — same imports, same client, same query.
  - Return data shaped exactly like the props the component expects (same shape as the mock data).
  - Keep the snapshot small: cap lists to 5–10 items with \`.limit()\`/\`.slice()\`.
  - Only import what the host app already has. Do NOT add new dependencies.
- **If the component is purely static**, skip this step entirely.

## Step 4: Write the analysis result

Create a file at: \`${resultFile}\` (create its directory if needed).

The file must contain a SINGLE JSON object — no markdown fences, no comments,
no surrounding text. Two shapes are allowed.

**Success** (the component was prepared):

\`\`\`json
{
  "registryId": "<kebab-case id, e.g. team, article-card, insights-view>",
  "label": "${name}",
  "importPath": "<project-root-relative path to the component file being registered, e.g. src/components/Team.tsx>",
  "exportName": "<'default' or the named export identifier>",
  "propsInterface": "<the component's TypeScript props interface as a single string>",
  "sourcePath": "<project-root-relative path to the component's source file>",
  "size": "<one of: default | laptop | tablet | mobile>",
  "mockDataName": "${cleanName}"${parentId ? `,\n  "parentId": "${parentId}"` : ''}
}
\`\`\`

**Skipped** (the component cannot be safely registered — e.g. a route file whose component is not exported, or a component inseparable from router context):

\`\`\`json
{ "registryId": "<kebab-case id>", "label": "${name}", "skipped": { "reason": "<short explanation>" } }
\`\`\`

Rules for the analysis result:
- Write \`${resultFile}\` LAST, after every other file.
- ALSO print the same JSON to stdout on one line as \`ANALYSIS_RESULT: {json}\`
  (a fallback channel in case the file write is sandboxed away).
- \`importPath\`/\`sourcePath\` MUST be correct relative to the project root (\`@/\` maps to \`src/\`; write them WITHOUT the alias, e.g. \`src/components/Team.tsx\`).
- \`exportName\` is \`"default"\` for default-exported components, otherwise the exact named export.
- \`registryId\` MUST be the kebab-case component name from Step 1 (NOT the discovery entry id \`${id}\`).
- \`mockDataName\` MUST be \`${cleanName}\` (the basename of the mock data file you wrote), or omit it if you skipped writing mock data.

Size guidelines:
- \`laptop\` — full-page layouts, dashboards, landing pages.
- \`default\` — cards, sections, small/medium components.
- \`tablet\` / \`mobile\` — only if the component targets that specific viewport.

## Rules

- Do NOT modify the original component at \`${componentPath}\`.
- Do NOT edit \`${playgroundDir}/registry.tsx\` — it is auto-generated from your ANALYSIS_RESULT. Editing it will be overwritten and can break the app.
- Do NOT edit \`${playgroundDir}/discovery.json\` — the analyze route owns it.
- Do NOT create any wrapper or \`discovered/\` files — there is no \`discovered/\` directory.
- Only touch: \`${playgroundDir}/data/${mockDataFilename}\`, \`${resultFile}\`, and (if the component fetches data) \`${playgroundDir}/lib/props-fetchers.server.ts\`.
- The props fetcher key MUST match the kebab-case \`registryId\` exactly.
`;
}
