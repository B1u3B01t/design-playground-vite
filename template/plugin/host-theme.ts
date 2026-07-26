/**
 * Host Tailwind-theme discovery (node side).
 *
 * Walks the host's component roots for CSS files declaring `@theme` blocks
 * (Tailwind v4) and collects the token names by namespace. The result is
 * injected into the /__playground bootstrap as `window.__PG_HOST_THEME__` so
 * prompt builders can constrain the agent to utilities that actually exist in
 * the host's theme (see prompts/shared-sections.ts).
 *
 * Kept dependency-free and config-bundle-safe: node builtins only.
 */

import fs from 'node:fs';
import path from 'node:path';
import { resolveComponentRootDirs } from '../lib/host-paths';

export interface HostThemeTokens {
  /** Names from `--color-<name>` declarations, e.g. ['background','surface']. */
  colors: string[];
  /** Names from `--font-<name>` declarations. */
  fonts: string[];
  /** Full declarations, e.g. { '--color-savanna': '#e0a338' }. Used to teach
   * the playground's own Tailwind unit the host theme (see the
   * design-playground:host-theme-bridge plugin). */
  declarations: Record<string, string>;
}

function walkCssFiles(dir: string, out: string[], skipDir: string, depth = 0): void {
  if (depth > 6) return;
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
    const abs = path.join(dir, entry.name);
    if (abs === skipDir) continue;
    if (entry.isDirectory()) walkCssFiles(abs, out, skipDir, depth + 1);
    else if (entry.isFile() && entry.name.endsWith('.css')) out.push(abs);
  }
}

/** Extract token declarations from every `@theme … { … }` block in a
 * stylesheet. Blocks are flat declaration lists, so a non-greedy brace match
 * suffices; values run to the next `;`. */
function collectFromSource(
  source: string,
  colors: Set<string>,
  fonts: Set<string>,
  declarations: Record<string, string>,
): void {
  for (const block of source.matchAll(/@theme[^{]*\{([\s\S]*?)\}/g)) {
    const body = block[1] ?? '';
    for (const decl of body.matchAll(
      /(--(color|font)-([a-z0-9][a-z0-9-]*))\s*:\s*([^;]+);/g,
    )) {
      const [, prop, namespace, name, value] = decl;
      if (namespace === 'color') colors.add(name as string);
      else fonts.add(name as string);
      declarations[prop as string] = (value as string).replace(/\s+/g, ' ').trim();
    }
  }
}

/** Scan the host for Tailwind v4 theme tokens. Returns null when none exist
 * (legacy tailwind.config themes, or no Tailwind theme at all). */
export function collectHostThemeTokens(hostRoot: string, pgDir: string): HostThemeTokens | null {
  const colors = new Set<string>();
  const fonts = new Set<string>();
  const declarations: Record<string, string> = {};
  const files: string[] = [];
  for (const rootDir of resolveComponentRootDirs(hostRoot, pgDir)) {
    walkCssFiles(rootDir, files, pgDir);
  }
  for (const file of files) {
    try {
      collectFromSource(fs.readFileSync(file, 'utf-8'), colors, fonts, declarations);
    } catch {
      /* unreadable file — skip */
    }
  }
  if (colors.size === 0 && fonts.size === 0) return null;
  return { colors: [...colors].sort(), fonts: [...fonts].sort(), declarations };
}

/**
 * The `@theme inline` block appended to the playground's own Tailwind entry.
 *
 * Each token references the LIVE runtime variable (set on :root by the host's
 * stylesheet, which the playground document loads via `hostCss`) with the
 * scanned source value as fallback. `inline` keeps the emitted utilities as
 * direct var() references.
 *
 * `reference` (pass `{ reference: true }`) additionally suppresses the block's
 * own :root emissions. REQUIRED for any sheet loaded into the HOST document
 * (variants-tailwind-entry.css): these mappings are self-named
 * (`--color-x: var(--color-x, …)`), and emitted into the host realm they win
 * the cascade over the host's own declaration — turning the token into a
 * self-reference cycle that invalidates it app-wide. In the playground's own
 * document the host css loads AFTER this sheet, so the host's real values win
 * there and emission is harmless.
 */
export function hostThemeBlock(
  tokens: HostThemeTokens,
  opts: { reference?: boolean } = {},
): string {
  const lines = Object.entries(tokens.declarations).map(
    ([prop, value]) => `  ${prop}: var(${prop}, ${value});`,
  );
  const attrs = opts.reference ? 'inline reference' : 'inline';
  return `\n/* Host theme bridge (injected in-memory by the playground plugin — never on disk).\n   Teaches this Tailwind unit the host's @theme tokens so agent-generated\n   playground files can use host utilities like bg-<token>. */\n@theme ${attrs} {\n${lines.join('\n')}\n}\n`;
}
