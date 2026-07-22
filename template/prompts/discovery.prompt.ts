/**
 * Prompt template for AI-powered repository scanning.
 * The Cursor agent uses this to discover visual components and pages
 * worth showcasing in the playground.
 */

interface DiscoveryPromptParams {
  playgroundDir: string;
  existingEntryIds?: string[];
}

export function discoveryPrompt({ playgroundDir, existingEntryIds }: DiscoveryPromptParams): string {
  const preserveClause = existingEntryIds?.length
    ? `\n## Preserve existing entries\nThe following entry IDs already have status "added" in discovery.json. Keep them exactly as-is (do NOT overwrite their status or analysis). Only add or update entries with status "discovered".\nPreserve IDs: ${existingEntryIds.join(', ')}\n`
    : '';

  return `You are scanning a Vite + React project (TanStack Router, file-based routing) to discover visual UI components and pages that can be showcased in a design playground.

## Task

Scan the project and create (or update) a discovery manifest at \`${playgroundDir}/discovery.json\`.

## Step 1 — Build the full inventory FIRST

**1a. Pages — build the route inventory.** Pages are ROUTES, not free-floating files:

- If \`src/routeTree.gen.ts\` exists, read it — its \`FileRoutesByFullPath\` interface is an authoritative map of every URL path to its route, and its import lines map each route to its source file under \`src/routes/\`.
- Otherwise, list \`src/routes/\` recursively and derive routes from TanStack file conventions: dots in a filename nest segments (\`_marketing.pricing.tsx\` → \`/pricing\`), directories nest too (\`app/settings.tsx\` → \`/app/settings\`), \`_\`-prefixed segments are pathless layouts (contribute NO URL part), \`(group)\` segments are route groups (also no URL part), \`$param\` segments are dynamic, and \`index\`/\`route\` filename segments contribute no URL part (\`index\` is the parent path's page; \`route\` and \`__root\` are layouts).

**1b. Components — enumerate every candidate file.** Build a complete list of every \`.tsx\`/\`.jsx\` file by running:

\`\`\`bash
find . -type f \\( -name "*.tsx" -o -name "*.jsx" \\) -not -path "./node_modules/*" -not -path "./dist/*" -not -path "./${playgroundDir}/*"
\`\`\`

You MUST run this command and look at every file in the output. Do not rely on memory of conventional project layouts — components may live anywhere under \`src/\` (e.g. \`src/components/**\`, \`src/features/**\`, \`src/marketing/**\`, \`src/design-system/**\`). All of those are in scope.

## What is in scope

1. **Pages**: every route from the Step 1a inventory that renders a page (layouts — \`__root\`, \`route\` files, pathless \`_\`-prefixed layout files — are NOT pages).
2. **Components**: every visual \`.tsx\`/\`.jsx\` under \`src/\` (or the project's source roots) at any depth, EXCLUDING the routes directory (\`src/routes/\`) — route files are covered as pages, and the whole routes dir is excluded from the component scan. Nested subdirectories like \`src/components/editor/\`, \`src/design-system/primitives/\`, **and shadcn-style UI primitives (button, card, dialog, etc.) ARE in scope**.

## What to INCLUDE

- Every route that renders a page — auth-gated pages (e.g. \`/account\`), admin/edit pages (e.g. \`/app/settings\`), legal/static pages (e.g. \`/privacy\`), and dynamic-segment pages (e.g. \`/customers/$slug\`) are ALL in scope. Do not filter by perceived "showcase value" — if it renders JSX with visual content, include it.
- Standalone visual components — cards, banners, modals, navbars, footers, players, badges, editors, toolbars, sections, grids, carousels, FABs, etc.
- Components are eligible **even if they also appear as \`childComponents\`** of another entry. A component appearing as a child in some entry's \`childComponents\` array does NOT exclude it from being its own standalone entry. (Example: \`MobileNavigation\` is rendered by \`Navbar\`, but it is also a standalone component and must be its own entry.)

## What to SKIP

- Everything inside \`${playgroundDir}/\`
- The routes directory (\`src/routes/\`) when scanning for COMPONENTS — route files only ever appear as page entries, never as component entries
- Generated files: anything matching \`*.gen.*\` (e.g. \`src/routeTree.gen.ts\`) and \`.d.ts\` declaration files
- Tests and stories: \`*.test.*\`, \`*.spec.*\`, anything under \`__tests__/\`, and \`*.stories.*\`
- The Vite entry point \`src/main.tsx\` (bootstrapping, not a component)
- Pure non-visual files: hooks (\`use-*.ts(x)\`), utilities, contexts, stores, types, constants
- True wrappers — defined precisely as: components whose JSX is **only** \`{children}\` (or \`{children}\` plus a single layout wrapper) with no visual elements of their own. \`ConditionalNavbar\`-style components that conditionally render another component without contributing visuals are wrappers and should be skipped. **Do NOT use "wrapper" loosely** — components that render real visual JSX (text, buttons, images, banners, players) are NOT wrappers, even if they also accept children.
- Pure provider/script-loader components: e.g. \`MixpanelProvider\`, \`GoogleOneTap\` (script injection only).
- Files that only re-export other components with no JSX of their own.
- Files smaller than 10 lines.
${preserveClause}
## Step 2 — How to decide per file

Every page route from the Step 1a inventory becomes a "page" entry directly (its \`path\` is the route's source file). For each COMPONENT candidate from the \`find\` output (Step 1b), OPEN AND READ THE FILE, then ask:

1. Does it default-export or named-export a React component?
2. Does its JSX contain real visual elements — DOM tags with content/styling, images, custom visual components, motion elements? (Not just \`{children}\`, not just an effect/script.)
3. Is it not in the SKIP list above?

If all three are yes, include it as an entry. **Err on the side of including** — coverage is more important than curation. If you are unsure, include it.

## Step 3 — Naming and description rules (read once, apply to every entry)

### Page name — mechanical, no editorializing

Derive the page \`name\` from the URL route, not the rendered content. Procedure:

1. Drop the leading \`/\`.
2. Split on \`/\`.
3. Replace every dynamic segment (\`$slug\`, \`$id\`, \`$ticketId\`, etc.) with the literal word \`Detail\`.
4. Title-case each remaining segment as-is — no synonyms, no rebranding.
5. Join with spaces. Empty result (the \`/\` route) → \`Home\`.

| Route file | Route | Name |
|---|---|---|
| \`src/routes/_marketing.index.tsx\` | \`/\` | Home |
| \`src/routes/_marketing.pricing.tsx\` | \`/pricing\` | Pricing |
| \`src/routes/_marketing.customers.$slug.tsx\` | \`/customers/$slug\` | Customers Detail |
| \`src/routes/app/index.tsx\` | \`/app\` | App |
| \`src/routes/app/helpdesk/$ticketId.tsx\` | \`/app/helpdesk/$ticketId\` | App Helpdesk Detail |
| \`src/routes/login.tsx\` | \`/login\` | Login |

Forbidden: "Gallery" for \`/browse\`, "Product Studio" for \`/products\`, "Rewind 2025" for \`/2025\`, "Customer Story" or "Ticket Detail" for any \`$param\` route.

### Component name — mechanical from filename

\`BiteDetailCard.tsx\` → \`"Bite Detail Card"\`. Do not editorialize.

### Two different name fields

- \`entries[].name\` — display name. Title Case With Spaces.
- \`childComponents[].name\` — import identifier. PascalCase, copied verbatim from the parent's \`import\` statement. Never spaced.

\`\`\`json
{
  "name": "Home",
  "childComponents": [
    { "name": "Hero",         "path": "src/marketing/Hero.tsx" },
    { "name": "BitesPreview", "path": "src/marketing/BitesPreview.tsx" }
  ]
}
\`\`\`

The \`BitesPreview\` component has its OWN entry with \`"name": "Bites Preview"\` (display) and \`"path": "src/marketing/BitesPreview.tsx"\`.

### Description — what's on screen, not what's in the code

One sentence. Describe color, layout, type, imagery, motion. Never name libraries, hooks, providers, or rendering strategy.

If the description contains any of these tokens, rewrite it:
\`Server-rendered\`, \`SSR\`, \`Client-rendered\`, \`Memoized\`, \`Suspense\`, \`Zustand\`, \`useState\`, \`useEffect\`, \`useMemo\`, \`TipTap\`, \`Tiptap\`, \`ConvertKit\`, \`Bunny\`, \`Mixpanel\`, \`Supabase\`, \`postMessage\`, \`Exports \`, \`Uses \`, \`Renders \`, \`Imports \`, \`Passes \`, \`via a \`, \`-based\`, \`auto-resize\`, \`store\`, \`hook\`, \`context\`, \`provider\`, \`embed form\`, \`SSR data\`.

## Step 4 — Final validation (DO NOT SKIP)

After writing \`discovery.json\`, re-read the file and verify EVERY box below. If any check fails, fix and rewrite. Do not stop until all pass.

\`\`\`
☐  Top-level "version" is the integer 1 (not "1", not "1.0.0")
☐  Top-level "scannedAt" is an ISO 8601 string
☐  Top-level "entries" is an array

Per entry:
☐  Has all of: id, name, path, type, description, status, childComponents
☐  type is exactly "page" or "component"
☐  If type === "page":     has a "route" field (string starting with "/")
☐  If type === "component": does NOT have a "route" field
☐  status is exactly the string "discovered" (not "active", not "added", not "ready")
☐  id is unique across all entries, kebab-case
☐  path resolves to an existing file on disk (verify by listing the file)
☐  ONE entry per .tsx file — even if the file exports multiple components
☐  description contains NONE of the blocklist tokens above

Per childComponents[] entry:
☐  Is an OBJECT with exactly two keys: "name" and "path"
☐  "name" is PascalCase (no spaces) — the import identifier from the parent's source
☐  "path" resolves to an existing file on disk
☐  "path" also appears as a top-level entries[].path

Coverage:
☐  Every page route in the Step 1a route inventory is either a "page" entry
   OR matches a SKIP rule with a stated reason (layouts are skipped)
☐  Every .tsx/.jsx returned by the \`find\` command (Step 1b), outside the
   routes dir, is either an entry OR matches a SKIP rule
☐  Borderline files (script-loaders like ConvertKitEmbed, editor extensions,
   skeleton sub-components) are INCLUDED, not skipped
\`\`\`

Run through every box. Treat unchecked boxes as a failure that requires rewriting the file.

## Output format

Write the following JSON to \`${playgroundDir}/discovery.json\`:

\`\`\`json
{
  "version": 1,
  "scannedAt": "<current ISO 8601 timestamp>",
  "entries": [
    {
      "id": "<unique-kebab-case-slug>",
      "name": "<Human Friendly Name>",
      "path": "<relative/path/to/file.tsx>",
      "type": "page",
      "route": "/url-path",
      "description": "<One sentence describing what this looks like>",
      "status": "discovered",
      "childComponents": [
        { "name": "<PascalCaseComponentName>", "path": "<relative/path/to/ChildComponent.tsx>" }
      ]
    },
    {
      "id": "<unique-kebab-case-slug>",
      "name": "<Human Friendly Name>",
      "path": "<relative/path/to/file.tsx>",
      "type": "component",
      "description": "<One sentence describing what this looks like>",
      "status": "discovered",
      "childComponents": []
    }
  ]
}
\`\`\`

## Naming rules

- For pages: derive the name from the URL route. Examples:
  - \`/pricing\` → "Pricing"
  - \`/browse\` → "Browse"
  - \`/customers/$slug\` → "Customers Detail"
  - \`/\` → "Home"
- For components: derive from the filename with spaces between words. Examples:
  - \`HeroSection.tsx\` → "Hero Section"
  - \`BitesGrid.tsx\` → "Bites Grid"
- Always use title case

## Field rules

- \`id\`: unique, kebab-case (e.g., "pricing-page", "hero-section")
- \`type\`: "page" for route-inventory entries (their \`path\` is the route file, e.g. \`src/routes/_marketing.pricing.tsx\`), "component" for everything else
- \`route\`: only include for "page" type entries (the URL path, e.g., "/pricing" or "/customers/$slug" — keep the \`$param\` syntax verbatim). Omit for "component" type.
- \`status\`: always set to "discovered" for new entries
- \`description\`: one sentence, describe the visual appearance (not the code)
- \`childComponents\`: array of visual child components imported and rendered by this entry. For each child:
  - \`name\`: the PascalCase React component name as imported (e.g., "Hero", "SignupForm", "PlanCards")
  - \`path\`: relative path to the child component file (e.g., "src/features/auth/SignupForm.tsx")
  - Only include children that are **visual UI components** — skip hooks, utilities, context providers, icons, and pure wrappers. (shadcn primitives from \`components/ui/\` ARE allowed as children.)
  - Only include children that live **within the project** (not from node_modules)
  - Read the file to identify which components it imports and renders in its JSX — list those as children
  - A child component listed here MUST also exist as its own top-level entry in \`entries[]\`. Children and standalone entries are not mutually exclusive.
  - If the entry has no visual child components, use an empty array \`[]\`

## Important

- Do NOT modify any files other than \`${playgroundDir}/discovery.json\`
- Read each candidate file before including it — do not guess based on filename alone
- **Coverage is the primary goal.** It is better to include a borderline file than to miss it. The user can prune later.
`;
}
