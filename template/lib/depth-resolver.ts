// ---------------------------------------------------------------------------
// Depth resolver
// ---------------------------------------------------------------------------
// Resolves the effective iteration depth for a generation. The default is
// 'all' (iterate the whole subtree), EXCEPT for layout-oriented work where a
// shallow 'shell' pass is more appropriate. Users can always override:
//   - explicitly via a UI control (e.g. the IterateDialog depth dropdown), or
//   - inline in their prompt text, e.g. "depth: shell" / "depth 1-level".
// ---------------------------------------------------------------------------

export type Depth = 'shell' | '1-level' | 'all';

export interface ResolveDepthOptions {
  /** An explicit depth chosen via UI — highest precedence. */
  explicit?: Depth;
  /** The user's freeform prompt text; scanned for a "depth: <value>" token. */
  promptText?: string;
  /** Skill ids attached to the request (e.g. from the skill picker). */
  skillIds?: string[];
  /** Human-readable skill labels attached to the request. */
  skillLabels?: string[];
}

/** Normalize a raw captured depth token to the canonical union value. */
function normalizeDepth(raw: string): Depth {
  const v = raw.trim().toLowerCase().replace(/\s+/g, '-');
  if (v === 'shell') return 'shell';
  if (v === '1-level') return '1-level';
  return 'all';
}

/**
 * Resolve the effective iteration depth.
 *
 * Precedence:
 *   (a) explicit depth (from a UI control) wins outright;
 *   (b) an inline "depth: <shell|1-level|all>" token in the prompt text;
 *   (c) any layout-oriented skill (id/label matches /\blayout\b/i) → 'shell';
 *   (d) default → 'all'.
 */
export function resolveDepth(opts: ResolveDepthOptions): Depth {
  const { explicit, promptText, skillIds, skillLabels } = opts;

  // (a) Explicit UI choice.
  if (explicit) return explicit;

  // (b) Inline prompt-text override, e.g. "depth: shell", "depth=1 level".
  if (promptText) {
    const match = promptText.match(/\bdepth\s*[:=]?\s*(shell|1[- ]level|all)\b/i);
    if (match) return normalizeDepth(match[1]);
  }

  // (c) Layout-oriented skills default to a shallow shell pass.
  const layoutRe = /\blayout\b/i;
  const skillHit =
    (skillIds ?? []).some((s) => layoutRe.test(s)) ||
    (skillLabels ?? []).some((s) => layoutRe.test(s));
  if (skillHit) return 'shell';

  // (d) Default.
  return 'all';
}
