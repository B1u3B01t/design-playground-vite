/**
 * @name: iteration-from-iteration-prompt
 * @description: Prompt used to generate new component iterations derived from an existing iteration file in the playground.
 * @variables :
 *   skillSection: Optional skill context block to prepend to the prompt, usually derived from a SKILL.md file.
 *   componentName: Human-readable component name without qualifiers, e.g. "Pricing Card".
 *   sourcePath: Relative path to the original source component file.
 *   iterationSourcePath: Relative path to the base iteration file used as a starting point.
 *   iterationCount: Number of new iterations the agent should generate.
 *   startNumber: First iteration number to use for the new files.
 *   endNumber: Last iteration number to use for the new files.
 *   depthLabel: Human-readable description of the iteration depth (e.g. "Shell only").
 *   childrenSection: Optional formatted list of child components that should remain stable.
 *   propsInterface: The TypeScript props interface for the component, rendered as text.
 *   iterationSavesBlock: Preformatted bullet list of the save paths for each new iteration file.
 *   treeParent: Parent identifier to use in tree.json for the new iterations, usually the source iteration filename.
 *   customInstructionsSection: Optional custom instructions block provided by the user.
 *   iterationNumbersList: Comma-separated list of iteration numbers to generate (e.g. "3, 4, 5").
 *   sourceIterationFilename: Filename of the base iteration, used in @sourceIteration metadata.
 *
 */
import { fillTemplate } from './utility';
import { buildReactIterationTemplate } from './react-iteration-core';

// Template scaffold moved to ./react-iteration-core (shared with the base
// iteration variant). The composed template is byte-identical to the former
// inline template; verified by diffing rendered output.
const prompt = buildReactIterationTemplate({ fromIteration: true });

export interface IterationFromIterationPromptVars {
  skillSection?: string;
  componentName: string;
  sourcePath: string;
  iterationSourcePath: string;
  iterationCount: string;
  startNumber: string;
  endNumber: string;
  depthLabel: string;
  childrenSection?: string;
  propsInterface: string;
  iterationSavesBlock: string;
  treeParent: string;
  customInstructionsSection?: string;
  iterationNumbersList: string;
  sourceIterationFilename: string;
  stylingConstraint: string;
  screenshotSection?: string;
  referenceNodesSection?: string;
}

export function iterationFromIterationPrompt(
  vars: IterationFromIterationPromptVars,
): string {
  return fillTemplate(prompt, vars as unknown as Record<string, string>);
}

