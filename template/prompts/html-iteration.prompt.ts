/**
 * Prompt template for generating HTML page iterations from the original source page.
 */
import { fillTemplate } from './utility';
import { buildIterationPrompt } from './iteration-core';

const prompt = buildIterationPrompt({ renderMode: 'html', fromIteration: false });

export interface HtmlIterationPromptVars {
  skillSection?: string;
  pageName: string;
  pageFolder: string;
  iterationCount: string;
  iterationNumbersList: string;
  screenshotSection?: string;
  customInstructionsSection?: string;
}

export function htmlIterationPrompt(vars: HtmlIterationPromptVars): string {
  return fillTemplate(prompt, vars as unknown as Record<string, string>);
}
