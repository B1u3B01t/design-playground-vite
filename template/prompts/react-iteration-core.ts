// ---------------------------------------------------------------------------
// React iteration prompt core composer
// ---------------------------------------------------------------------------
// Unifies the React iteration prompt pair (base + from-iteration) behind a
// single template composer, mirroring the html/jsx composer in iteration-core.
// The composed template strings (with `{{...}}` placeholders intact) are
// byte-identical to the two original standalone templates; the base/from-iter
// builders delegate here and pass the result through fillTemplate.
//
// The React pair diverges more than the html/jsx pair (different headers, info
// block, INSTRUCTIONS steps 2-4, metadata step, tree-parent placeholder, and a
// wholly different requirements/checklist tail), so the composer threads those
// divergent regions as per-case fragments while sharing the common scaffold.
// ---------------------------------------------------------------------------

import { PROPS_CONSTRAINT, getComponentReuseNudge } from './shared-sections';

export interface BuildReactIterationTemplateParams {
  /** true → derive from an existing iteration; false → derive from the base source. */
  fromIteration: boolean;
}

function buildBaseTemplate(): string {
  const header = `ITERATION REQUEST
═════════════════`;

  const infoBlock = `Source: {{sourcePath}}
Iterations requested: {{iterationCount}}`;

  const readSteps = `2. Read the source component at the path above
3. Understand its structure, props interface, and current design
4. Generate {{iterationCount}} **compatible** variations numbered {{iterationNumbersList}} (you may change both layout and visual design)`;

  const metadataStep = '   b. Include metadata comment with @iteration, @parent, and @description';

  const treeParent = '{{componentId}}';

  // Base tail: an IMPORTANT nudge, CRITICAL REQUIREMENTS + PROPS_CONSTRAINT,
  // then the creative-freedom + quality-checklist blocks.
  const tail = `
IMPORTANT
- Iteration numbers MUST be {{iterationNumbersList}} — do NOT reuse existing iteration numbers
{{customInstructionsSection}}
CRITICAL REQUIREMENTS
${PROPS_CONSTRAINT}

if iterationCount > 1 then:
  CREATIVE LAYOUT & THEME FREEDOM
  - Explore bold, unconventional layouts: asymmetric grids, overlapping elements, unusual spacing, and creative alignments.
  - {{stylingConstraint}}
  - ${getComponentReuseNudge()}
  - Each iteration must be structurally and/or visually distinct from the original and from other iterations.

{{qualityChecklist}}
- [ ] Layout and/or visual design is meaningfully different and creatively structured
- [ ] Iteration is distinct from all other iterations`;

  return assembleReactTemplate({ header, infoBlock, readSteps, metadataStep, treeParent, tail });
}

function buildFromIterationTemplate(): string {
  const header = `ITERATION REQUEST (from existing iteration)
═════════════════════════════════════════════`;

  const infoBlock = `Original source: {{sourcePath}}
Base iteration: {{iterationSourcePath}}
Iterations requested: {{iterationCount}} (numbered {{startNumber}}–{{endNumber}})`;

  const readSteps = `2. Read the BASE ITERATION at: {{iterationSourcePath}}
3. Also read the ORIGINAL component for context: {{sourcePath}}
4. Generate {{iterationCount}} new variations based on the base iteration`;

  const metadataStep = '   b. Include metadata comment with @iteration, @parent, @sourceIteration {{sourceIterationFilename}}, and @description';

  const treeParent = '{{treeParent}}';

  // From-iteration tail: a longer IMPORTANT block then a CONSTRAINTS block.
  // Note the {{customInstructionsSection}} sits *before* IMPORTANT here (right
  // after the file list), unlike the base template.
  const tail = `{{customInstructionsSection}}
IMPORTANT
- Use the BASE ITERATION as your starting point, NOT the original component
- Each new variation should diverge from the base iteration in meaningful ways
- Iteration numbers MUST be {{iterationNumbersList}} (continuing from existing iterations)
- Include @sourceIteration {{sourceIterationFilename}} in each file's metadata comment

CONSTRAINTS
- Keep props interface identical
- {{stylingConstraint}}
- ${getComponentReuseNudge()}
- Include metadata comment in each file (with correct @iteration number AND @sourceIteration)
- Make each iteration meaningfully different from the base and from each other`;

  return assembleReactTemplate({ header, infoBlock, readSteps, metadataStep, treeParent, tail });
}

interface ReactTemplateParts {
  header: string;
  infoBlock: string;
  readSteps: string;
  metadataStep: string;
  treeParent: string;
  tail: string;
}

function assembleReactTemplate({
  header,
  infoBlock,
  readSteps,
  metadataStep,
  treeParent,
  tail,
}: ReactTemplateParts): string {
  return `
{{skillSection}}
${header}

Component: {{componentName}}
${infoBlock}
Depth: {{depthLabel}}
{{childrenSection}}
Props interface (DO NOT MODIFY):
{{propsInterface}}
{{screenshotSection}}
{{referenceNodesSection}}
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

INSTRUCTIONS

1. Read the generation guide: src/app/playground/docs/iterations/guide.mdc
${readSteps}
5. Process iterations ONE AT A TIME in the order listed below. For each iteration, complete ALL of the following steps before moving to the next:
   a. Create and save the iteration file — it is auto-discovered by the playground as soon as it is written; do NOT edit src/app/playground/iterations/index.ts

   IMPORT RULES (iteration files live in src/app/playground/iterations/, NOT next to the source component):
   - NEVER copy the source component's relative import paths verbatim — they resolve from the component's directory and will break from the iterations folder.
   - If you reuse host-app imports, REWRITE each path relative to the iterations folder (count the directory hops from src/app/playground/iterations/ to the target file).
   - Bare package imports (react, @tanstack/react-router, etc.) are fine as-is.
   - When in doubt, prefer a fully self-contained iteration (inline the markup/styles instead of importing).
${metadataStep}
   c. Immediately add a matching entry to src/app/playground/iterations/tree.json with parent set to "${treeParent}"
   d. Only then start the next iteration

   This sequential approach ensures each iteration is visible on the canvas as soon as it's done.

Files to create (in this order):
{{iterationSavesBlock}}
${tail}

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

Generate the iterations now.`;
}

/**
 * Returns the full React iteration prompt *template* (with `{{...}}`
 * placeholders intact) for the given from-iteration flag. Callers pass the
 * result through `fillTemplate` with their vars.
 */
export function buildReactIterationTemplate({ fromIteration }: BuildReactIterationTemplateParams): string {
  return fromIteration ? buildFromIterationTemplate() : buildBaseTemplate();
}
