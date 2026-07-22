/**
 * @name: create-page-prompt
 * @description: Prompt used to scaffold a brand-new TanStack Router page from a user description by creating src/routes/{slug}.tsx, so it becomes a real public route. No playground registration is needed — pages are picked up automatically by discovery.
 * @variables :
 *   skillSection: Optional skill context block to prepend to the prompt.
 *   description: The user's natural-language description of the page they want.
 *   stylingConstraint: Standard styling constraint block from shared-sections.
 *   reservedSlugs: Comma-separated list of slugs that must never be used.
 */

import { fillTemplate } from './utility';

const prompt = `
{{skillSection}}
CREATE NEW PAGE (TANSTACK ROUTER)
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

You are creating a brand-new page from the user's description below. This is a Vite SPA using TanStack Router file-based routing — the page becomes a real route at /{slug}.

USER DESCRIPTION
{{description}}
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

CONTEXT YOU MUST KNOW

- Reserved slugs (NEVER use these — even with a suffix): {{reservedSlugs}}
- Route files live in src/routes/. A file at src/routes/{slug}.tsx that exports a Route created with createFileRoute('/{slug}') becomes the route /{slug}.
- The route tree regenerates automatically in dev: the TanStack Router Vite plugin watches src/routes/ and rewrites src/routeTree.gen.ts on save. NEVER edit src/routeTree.gen.ts by hand, and do not run any codegen command.
- The new page renders inside the root route (src/routes/__root.tsx), which already provides global providers, fonts, theme CSS variables, and the global stylesheet. Do NOT create any layout or pathless-layout route of your own.
- The page also appears in the playground automatically via discovery — there is NO registry to edit and NO registration step.
- On the playground canvas the page is wrapped in an .app-theme div, so the host app's global CSS variables apply both on canvas and on the live route.
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

INSTRUCTIONS

1. Pick a slug
   - List the contents of src/routes/ first (use your file-listing tool / glob or read of the directory). Treat every existing route path as TAKEN. Remember TanStack flat-file conventions when reading route paths: dots nest segments ("_marketing.pricing.tsx" claims /pricing), directories nest too ("app/settings.tsx" claims /app/settings), "_"-prefixed segments are pathless layouts (no URL part), and "$param" segments are dynamic.
   - Derive a short, descriptive kebab-case slug from the user description (e.g., "pricing-comparison", "founder-story", "case-study-acme").
   - Sanitize: lowercase, [a-z0-9-] only, no leading/trailing hyphens, no consecutive hyphens, max 40 chars.
   - If the slug appears in the reserved list above, pick a different one.
   - If /{slug} collides with an existing route, append "-2"; if "-2" is also taken, "-3"; up to "-99". If you cannot find a free slug, abort and explain.

2. Pick a PascalCase component name from the slug
   - Convert kebab-case to PascalCase (e.g., "pricing-comparison" → "PricingComparison").
   - This will be the page component's name (exported as a named export).

3. Write the page file at src/routes/{slug}.tsx
   Use exactly this structure:

      import { createFileRoute } from '@tanstack/react-router';

      export const Route = createFileRoute('/{slug}')({
        component: {PascalName},
      });

      export function {PascalName}() {
        return (
          /* the page */
        );
      }

   - The createFileRoute path literal MUST match the file location exactly: src/routes/{slug}.tsx → createFileRoute('/{slug}').
   - Export the page component as a NAMED export (as shown) — the playground registers it by that export.
   - Keep the page self-contained: no loader, no route params, no required props — content is internal, so it renders identically at /{slug} and on the playground canvas.
   - Use Tailwind utility classes for layout and spacing.
   - Use the host app's semantic theme tokens (from its global stylesheet; the canvas inherits them through .app-theme) for colors and fonts — e.g., text-foreground, bg-background, bg-primary, text-primary-foreground, border-border, text-muted-foreground, font-sans. ALWAYS prefer these tokens over hardcoded hex/rgb so the page matches the host app in both light and dark mode.
   - The page is a fully standalone landing/route surface. The root route provides global chrome — do NOT add your own duplicate site-wide navbar or footer unless the description asks for one.
   - Make the page substantively reflect the user's description (real content, real layout, real interactions where they make sense). Avoid placeholder text like "Lorem ipsum" — write content that fits the description.
   - Prefer composing with the host's existing UI primitives (e.g., its design-system or components/ui exports) where they exist; otherwise inline JSX is fine.
   - Avoid heavy external dependencies. Stick to React, Tailwind, and what is already in package.json.
   - Do NOT create any layout, pathless-layout, or additional route files.
   - Do NOT add document head/meta handling unless the description asks for it.

4. Do NOT register the page anywhere
   - The playground discovers pages automatically from the route tree. Do NOT edit registry.tsx, registry.generated.ts, discovery.json, or src/routeTree.gen.ts. The only file you create is src/routes/{slug}.tsx.

{{stylingConstraint}}
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

QUALITY CHECKLIST

- [ ] Slug is unique against the existing routes AND not in the reserved list
- [ ] src/routes/{slug}.tsx exists, exports Route via createFileRoute('/{slug}'), and exports a named {PascalName} component wired as the route's component
- [ ] No layout, pathless-layout, or extra route files were created
- [ ] No edits to src/routeTree.gen.ts, registry files, or discovery.json
- [ ] All imports resolve, no TypeScript errors
- [ ] Page content meaningfully reflects the user description (not generic placeholder)
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

Create the page now.`;

export const RESERVED_TOP_LEVEL_SLUGS = [
  'api',
  'app',
  'playground',
  'pricing',
  'search',
  'public',
  'static',
  'assets',
  'routes',
];

export interface CreatePagePromptVars {
  skillSection?: string;
  description: string;
  stylingConstraint: string;
  reservedSlugs: string;
}

export function createPagePrompt(vars: CreatePagePromptVars): string {
  return fillTemplate(prompt, vars as unknown as Record<string, string>);
}
