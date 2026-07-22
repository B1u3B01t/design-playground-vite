/**
 * Prompt template for generating HTML iterations from an existing HTML iteration.
 */
import { fillTemplate } from './utility';
import { buildIterationPrompt } from './iteration-core';

const prompt = buildIterationPrompt({ renderMode: 'html', fromIteration: true });

export interface HtmlIterationFromIterationPromptVars {
  skillSection?: string;
  pageName: string;
  pageFolder: string;
  sourceIterationFolder: string;
  iterationCount: string;
  iterationNumbersList: string;
  screenshotSection?: string;
  customInstructionsSection?: string;
}

export function htmlIterationFromIterationPrompt(vars: HtmlIterationFromIterationPromptVars): string {
  return fillTemplate(prompt, vars as unknown as Record<string, string>);
}
