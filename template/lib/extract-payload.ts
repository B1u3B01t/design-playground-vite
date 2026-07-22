import type { Segment } from '../ui/inline-reference';
import type { PlaygroundSkill } from '../skills';
import { impeccablePromptFromSegment } from './impeccable-skill';

export interface ExtractedChatPayload {
  text: string;
  skillPrompts: string[];
  skillIds: string[];
}

/**
 * Extract the plain text, resolved skill prompts, and skill ids from a list of
 * inline-reference chat segments. Pure — shared by CursorChat and DockedChatBar
 * so both surfaces produce byte-identical payloads.
 */
export function extractChatPayload(
  segments: Segment[],
  skillsById: Map<string, PlaygroundSkill>,
): ExtractedChatPayload {
  const textParts: string[] = [];
  const skillPrompts: string[] = [];
  const skillIds: string[] = [];

  for (const segment of segments) {
    if (segment.type === 'text') {
      const trimmed = segment.value.trim();
      if (trimmed) textParts.push(trimmed);
    } else if (segment.type === 'reference') {
      skillIds.push(segment.value);
      const impeccablePrompt = impeccablePromptFromSegment(
        segment,
        skillsById.get('impeccable')?.skillPath,
      );
      if (impeccablePrompt) {
        skillPrompts.push(impeccablePrompt);
      } else {
        const skill = skillsById.get(segment.value);
        const p = skill?.skillPath?.trim();
        if (p) skillPrompts.push(p);
      }
    }
  }

  return { text: textParts.join('\n').trim(), skillPrompts, skillIds };
}
