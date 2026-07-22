/**
 * Prompt template for generating JSX iterations from an existing JSX iteration.
 */
import { fillTemplate } from './utility';
import { buildIterationPrompt } from './iteration-core';

const prompt = buildIterationPrompt({ renderMode: 'jsx', fromIteration: true });

export interface JsxIterationFromIterationPromptVars {
  skillSection?: string;
  componentName: string;
  baseFilename: string;
  baseName: string;
  sourceFilename: string;
  iterationCount: string;
  iterationNumbersList: string;
  screenshotSection?: string;
  customInstructionsSection?: string;
}

export function jsxIterationFromIterationPrompt(vars: JsxIterationFromIterationPromptVars): string {
  return fillTemplate(prompt, vars as unknown as Record<string, string>);
}
