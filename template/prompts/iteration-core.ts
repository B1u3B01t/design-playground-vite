// ---------------------------------------------------------------------------
// Iteration prompt core composer
// ---------------------------------------------------------------------------
// Unifies the near-identical HTML and JSX iteration prompt families (base +
// from-iteration) behind a single template composer. The four html/jsx builders
// delegate here; the composed template strings are byte-identical to the
// original standalone templates (verified by diffing rendered output).
//
// NOTE: the React iteration prompts (iteration.prompt.ts /
// iteration-from-iteration.prompt.ts) are intentionally NOT routed through this
// composer — their scaffolds diverge substantially (different headers,
// INSTRUCTIONS steps, CRITICAL REQUIREMENTS vs CONSTRAINTS blocks, quality
// checklist wiring), so folding them in without changing output text would be
// error-prone. They remain standalone.
// ---------------------------------------------------------------------------

/** Render mode for the iteration prompt family handled by this composer. */
export type IterationRenderMode = 'html' | 'jsx';

export interface BuildIterationTemplateParams {
  renderMode: IterationRenderMode;
  /** true → derive from an existing iteration; false → derive from the base source. */
  fromIteration: boolean;
}

// --- HTML fragments ---------------------------------------------------------

const HTML_CRITICAL_AND_FREEDOM = `CRITICAL REQUIREMENTS
- Output must be a complete, self-contained HTML file
- All CSS must be inline (<style> tags or style="" attributes) — no external <link> stylesheets
- No JavaScript frameworks or build tools
- Preserve the page's semantic structure
- Asset paths: use absolute paths like /{{pageFolder}}/image.png for shared assets
{{customInstructionsSection}}

CREATIVE LAYOUT & THEME FREEDOM (when iterationCount > 1)
- Explore bold layouts: asymmetric grids, overlapping elements, creative spacing
- Each iteration must be structurally and/or visually distinct from the source and other iterations`;

function buildHtmlTemplate(fromIteration: boolean): string {
  const header = fromIteration
    ? `HTML PAGE ITERATION REQUEST (FROM ITERATION)
═════════════════════════════════════════════`
    : `HTML PAGE ITERATION REQUEST
════════════════════════════`;

  const sourceLine = fromIteration
    ? 'Source iteration: public/{{pageFolder}}/{{sourceIterationFolder}}/index.html'
    : 'Source: public/{{pageFolder}}/index.html';

  const readStep = fromIteration
    ? '1. Read the source iteration at public/{{pageFolder}}/{{sourceIterationFolder}}/index.html'
    : '1. Read the source HTML page at public/{{pageFolder}}/index.html';

  const copyStep = fromIteration
    ? '   c. Copy any local assets as needed (images, fonts, etc.)'
    : `   c. Copy any local assets from public/{{pageFolder}}/ to public/{{pageFolder}}/iteration-{{N}}/
      (images, fonts, etc. — adjust relative paths accordingly)`;

  const treeParent = fromIteration ? '{{sourceIterationFolder}}' : 'html:{{pageFolder}}';

  // The base (not-from-iteration) template carries a "FAST FAST FAST" nudge
  // between the INSTRUCTIONS block and CRITICAL REQUIREMENTS.
  const fastLine = fromIteration ? '' : `FAST FAST FAST FAST!!!!!! MAKE IT FAST AND MAKE IT GOOD.

`;

  const treeChecklistLine = fromIteration
    ? '- [ ] Entry added to public/.playground/html-tree.json with correct parent'
    : '- [ ] Entry added to public/.playground/html-tree.json';

  return `
{{skillSection}}
${header}

Page: {{pageName}}
${sourceLine}
Iterations requested: {{iterationCount}}
{{screenshotSection}}

INSTRUCTIONS

${readStep}
2. Understand its structure, layout, and visual design
3. Generate {{iterationCount}} variations numbered {{iterationNumbersList}}
4. For each iteration, complete ALL steps before starting the next:
   a. Create folder: public/{{pageFolder}}/iteration-{{N}}/
   b. Save as: public/{{pageFolder}}/iteration-{{N}}/index.html
${copyStep}
   d. Add entry to public/.playground/html-tree.json:
      { "version": 1, "entries": { "{{pageFolder}}/iteration-{{N}}": { "parent": "${treeParent}" } } }
   e. Only then start the next iteration

${fastLine}${HTML_CRITICAL_AND_FREEDOM}

QUALITY CHECKLIST
- [ ] Valid, complete HTML document
- [ ] Inline CSS only (no external stylesheets)
- [ ] Asset references resolve correctly
${treeChecklistLine}
- [ ] Visually distinct from source and other iterations`;
}

// --- JSX fragments ----------------------------------------------------------

const JSX_BODY = `CRITICAL REQUIREMENTS
- Each file MUST start with 'use client';
- Each file MUST have a default export (export default function ComponentName() { ... })
- Components MUST be fully self-contained units:
  • Use ONLY inline styles or style objects — NO external CSS imports, NO Tailwind, NO CSS modules
  • The ONLY allowed import is 'react' (e.g. import React, { useState } from 'react')
  • Do NOT import any UI library: no shadcn/ui, no @radix-ui, no lucide-react, no @/components, no next/image, no next/link, no framer-motion, no any other package
  • Do NOT import anything from the playground codebase — these components render inside the playground and must not affect its UI
  • All icons, images, and assets must be inline SVG or CSS-based
- Preserve the component's core functionality and structure
- Each variation should be a complete, working React component
{{customInstructionsSection}}

CREATIVE LAYOUT & THEME FREEDOM (when iterationCount > 1)
- Explore bold layouts: asymmetric grids, overlapping elements, creative spacing
- Vary color schemes, typography, and visual hierarchy
- Each iteration must be structurally and/or visually distinct from the source and other iterations

QUALITY CHECKLIST
- [ ] File starts with 'use client';
- [ ] Has a default export
- [ ] Only imports from 'react' — zero other packages
- [ ] Self-contained styles (inline/style objects only, no Tailwind, no CSS imports)
- [ ] No UI library imports (no shadcn, radix, lucide, next/*, @/components, etc.)
- [ ] Renders without errors
- [ ] Visually distinct from source and other iterations`;

function buildJsxTemplate(fromIteration: boolean): string {
  const header = fromIteration
    ? `JSX COMPONENT ITERATION REQUEST (FROM ITERATION)
═════════════════════════════════════════════════`
    : `JSX COMPONENT ITERATION REQUEST
════════════════════════════════`;

  const sourceLine = fromIteration
    ? 'Source iteration: src/app/playground/canvas-components/{{sourceFilename}}'
    : 'Source: src/app/playground/canvas-components/{{baseFilename}}';

  const readStep = fromIteration
    ? '1. Read the source iteration at src/app/playground/canvas-components/{{sourceFilename}}'
    : '1. Read the source component at src/app/playground/canvas-components/{{baseFilename}}';

  return `
{{skillSection}}
${header}

Component: {{componentName}}
${sourceLine}
Iterations requested: {{iterationCount}}
{{screenshotSection}}

INSTRUCTIONS

${readStep}
2. Understand its structure, layout, visual design, and behavior
3. Generate {{iterationCount}} variations numbered {{iterationNumbersList}}
4. For each iteration N, save as: src/app/playground/canvas-components/{{baseName}}.iteration-N.tsx
5. Complete each iteration fully before starting the next

${JSX_BODY}`;
}

/**
 * Returns the full iteration prompt *template* (with `{{...}}` placeholders
 * intact) for the given render mode + from-iteration flag. Callers pass the
 * result through `fillTemplate` with their vars.
 */
export function buildIterationPrompt({ renderMode, fromIteration }: BuildIterationTemplateParams): string {
  return renderMode === 'html'
    ? buildHtmlTemplate(fromIteration)
    : buildJsxTemplate(fromIteration);
}
