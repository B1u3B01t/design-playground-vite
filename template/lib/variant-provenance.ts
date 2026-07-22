/**
 * Provenance headers for generated variant files.
 *
 * The SERVER prepends this comment block to every file that survives a
 * generation run — agent compliance is never required, so provenance is
 * reliable. Pure string functions (no fs) so the parser is usable client-side
 * (e.g. node badges, activity panel) as well as in server routes.
 *
 * Shape (first block of the file):
 *
 *   /* @pg-variant
 *    * @slot discover
 *    * @run run-1784...-ab12cd
 *    * @provider cursor
 *    * @model gpt-5.3-codex
 *    * @created 2026-07-21T04:12:00.000Z
 *    * @base dense-ranked-table          (refine runs only)
 *    * @prompt make the cards denser      (truncated to 200 chars, newlines flattened)
 *    *​/
 */

export interface VariantProvenance {
  slot: string;
  runId: string;
  provider: string;
  model: string;
  /** ISO timestamp. */
  created: string;
  /** Base variant id when this file came from a refine run. */
  base?: string;
  /** User prompt, truncated. */
  prompt?: string;
  /** Plain-language quality notes ("This design leaves out: onSearch"). */
  warnings?: string[];
}

const MARKER = '@pg-variant';
const PROMPT_MAX = 200;

/** Flatten + truncate a prompt so it can never break out of the comment. */
function sanitizePrompt(prompt: string): string {
  return prompt.replace(/\s+/g, ' ').replace(/\*\//g, '*​/').trim().slice(0, PROMPT_MAX);
}

export function buildProvenanceHeader(meta: VariantProvenance): string {
  const lines = [
    `/* ${MARKER}`,
    ` * @slot ${meta.slot}`,
    ` * @run ${meta.runId}`,
    ` * @provider ${meta.provider}`,
    ` * @model ${meta.model}`,
    ` * @created ${meta.created}`,
  ];
  if (meta.base) lines.push(` * @base ${meta.base}`);
  const prompt = meta.prompt ? sanitizePrompt(meta.prompt) : '';
  if (prompt) lines.push(` * @prompt ${prompt}`);
  const warnings = (meta.warnings ?? [])
    .map((w) => sanitizePrompt(w))
    .filter(Boolean)
    .join(' | ')
    .slice(0, 400);
  if (warnings) lines.push(` * @warnings ${warnings}`);
  lines.push(' */');
  return lines.join('\n');
}

/** Prepend the header (idempotent — a file that already carries one is returned unchanged). */
export function withProvenanceHeader(content: string, meta: VariantProvenance): string {
  if (content.includes(MARKER)) return content;
  return `${buildProvenanceHeader(meta)}\n${content}`;
}

function tag(block: string, name: string): string | undefined {
  const match = block.match(new RegExp(`@${name}[ \\t]+([^\\n*]+)`));
  return match?.[1].trim() || undefined;
}

/** Parse the header from file content; null when absent/malformed. */
export function parseProvenanceHeader(content: string): VariantProvenance | null {
  const start = content.indexOf(`/* ${MARKER}`);
  if (start === -1 || start > 10) return null; // must be the leading block
  const end = content.indexOf('*/', start);
  if (end === -1) return null;
  const block = content.slice(start, end);
  const slot = tag(block, 'slot');
  const runId = tag(block, 'run');
  const provider = tag(block, 'provider');
  const model = tag(block, 'model');
  const created = tag(block, 'created');
  if (!slot || !runId || !provider || !model || !created) return null;
  const warnings = tag(block, 'warnings');
  return {
    slot,
    runId,
    provider,
    model,
    created,
    base: tag(block, 'base'),
    prompt: tag(block, 'prompt'),
    ...(warnings ? { warnings: warnings.split(' | ').filter(Boolean) } : {}),
  };
}

/** Content with the provenance block removed (for embedding in agent prompts). */
export function stripProvenanceHeader(content: string): string {
  const parsed = parseProvenanceHeader(content);
  if (!parsed) return content;
  const end = content.indexOf('*/');
  return content.slice(end + 2).replace(/^\n/, '');
}
