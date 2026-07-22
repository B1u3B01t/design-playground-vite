/**
 * Prompt template for generating JSX canvas-component iterations from the original source.
 */
import { fillTemplate } from './utility';
import { buildIterationPrompt } from './iteration-core';

const prompt = buildIterationPrompt({ renderMode: 'jsx', fromIteration: false });

export interface JsxIterationPromptVars {
  skillSection?: string;
  componentName: string;
  baseFilename: string;
  baseName: string;
  iterationCount: string;
  iterationNumbersList: string;
  screenshotSection?: string;
  customInstructionsSection?: string;
}

export function jsxIterationPrompt(vars: JsxIterationPromptVars): string {
  return fillTemplate(prompt, vars as unknown as Record<string, string>);
}
