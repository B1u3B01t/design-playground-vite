/**
 * @name: iteration-prompt
 * @description: Prompt used to generate new component iterations from the original source component in the playground
 * @variables :
 *   skillSection: Optional skill context block to prepend to the prompt, usually derived from a SKILL.md file.
 *   componentName: Human-readable component name without qualifiers, e.g. "Pricing Card".
 *   sourcePath: Relative path to the original source component file.
 *   iterationCount: Number of iterations the agent should generate.
 *   depthLabel: Human-readable description of the iteration depth (e.g. "Shell only").
 *   childrenSection: Optional formatted list of child components that should remain stable.
 *   propsInterface: The TypeScript props interface for the component, rendered as text.
 *   cleanComponentName: PascalCase component name derived from registry ID, used in iteration filenames (must match default export name).
 *   componentId: Registry ID for the component, used as the parent in the tree manifest.
 *   customInstructionsSection: Optional custom instructions block provided by the user.
 */
import { fillTemplate } from './utility';
import { buildReactIterationTemplate } from './react-iteration-core';

// Template scaffold moved to ./react-iteration-core (shared with the
// from-iteration variant). The composed template is byte-identical to the
// former inline template; verified by diffing rendered output.
const prompt = buildReactIterationTemplate({ fromIteration: false });

export interface IterationPromptVars {
  skillSection?: string;
  componentName: string;
  sourcePath: string;
  iterationCount: string;
  depthLabel: string;
  childrenSection?: string;
  propsInterface: string;
  cleanComponentName: string;
  componentId: string;
  customInstructionsSection?: string;
  stylingConstraint: string;
  qualityChecklist: string;
  iterationNumbersList: string;
  iterationSavesBlock: string;
  screenshotSection?: string;
  referenceNodesSection?: string;
}

export function iterationPrompt(vars: IterationPromptVars): string {
  return fillTemplate(prompt, vars as unknown as Record<string, string>);
}

