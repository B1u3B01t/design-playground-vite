
import fs from 'fs';
import path from 'path';
import { resolvePlaygroundDir, resolveHostAppDir } from '../lib/resolve-playground-dir';
import { guardMutatingRoute } from '../lib/api-guard';
import { withRegistryLock } from './discovery-file-lock';

const REGISTRY_FILE = path.join(resolvePlaygroundDir(), 'registry.tsx');
// The host app dir (`src/app` or `app`) — the playground lives directly inside it.
const APP_DIR = resolveHostAppDir();

const SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{0,39}$/;

interface PagesGroupBounds {
  groupOpen: number;
  childrenOpen: number;
  childrenClose: number;
}

function locatePagesGroup(source: string): PagesGroupBounds | null {
  const groupMatch = /id:\s*['"]pages['"][\s\S]*?children:\s*\[/.exec(source);
  if (!groupMatch) return null;
  const groupOpen = groupMatch.index;
  const childrenOpen = groupMatch.index + groupMatch[0].length;

  let depth = 1;
  let pos = childrenOpen;
  while (pos < source.length && depth > 0) {
    const ch = source[pos];
    if (ch === '[' || ch === '{') depth++;
    else if (ch === ']' || ch === '}') {
      depth--;
      if (depth === 0) break;
    }
    pos++;
  }
  if (depth !== 0) return null;
  return { groupOpen, childrenOpen, childrenClose: pos };
}

function findLeafBounds(source: string, slug: string, bounds: PagesGroupBounds): [number, number] | null {
  const childrenSlice = source.slice(bounds.childrenOpen, bounds.childrenClose);
  const idRegex = new RegExp(`id:\\s*['"]${slug.replace(/[-/\\^$*+?.()|[\]{}]/g, '\\$&')}['"]`);
  const idMatch = idRegex.exec(childrenSlice);
  if (!idMatch) return null;
  const idPos = bounds.childrenOpen + idMatch.index;

  // Walk back to find the leaf's opening '{'
  let openPos = idPos;
  let openDepth = 0;
  while (openPos > bounds.childrenOpen) {
    openPos--;
    const ch = source[openPos];
    if (ch === '}') openDepth++;
    else if (ch === '{') {
      if (openDepth === 0) break;
      openDepth--;
    }
  }
  if (source[openPos] !== '{') return null;

  // Walk forward to find matching '}'
  let closePos = openPos;
  let closeDepth = 0;
  while (closePos < bounds.childrenClose) {
    const ch = source[closePos];
    if (ch === '{') closeDepth++;
    else if (ch === '}') {
      closeDepth--;
      if (closeDepth === 0) break;
    }
    closePos++;
  }
  if (source[closePos] !== '}') return null;

  // Expand to include trailing comma + whitespace + newline
  let endPos = closePos + 1;
  while (endPos < source.length && (source[endPos] === ',' || source[endPos] === ' ' || source[endPos] === '\t')) endPos++;
  if (source[endPos] === '\n') endPos++;

  // Include leading indent
  let startPos = openPos;
  while (startPos > 0 && (source[startPos - 1] === ' ' || source[startPos - 1] === '\t')) startPos--;

  return [startPos, endPos];
}

/**
 * Cheap structural check that a source span is bracket-balanced, ignoring
 * brackets inside string/template literals. The leaf excision relies on
 * hand-rolled brace matching; if that matcher picks the wrong span, the removed
 * slice won't balance — so we refuse to write rather than corrupt registry.tsx.
 */
function isBracketBalanced(span: string): boolean {
  const withoutStrings = span
    .replace(/'(?:\\.|[^'\\])*'/g, "''")
    .replace(/"(?:\\.|[^"\\])*"/g, '""')
    .replace(/`(?:\\.|[^`\\])*`/g, '``');
  let curly = 0;
  let square = 0;
  let paren = 0;
  for (const ch of withoutStrings) {
    if (ch === '{') curly++;
    else if (ch === '}') curly--;
    else if (ch === '[') square++;
    else if (ch === ']') square--;
    else if (ch === '(') paren++;
    else if (ch === ')') paren--;
    if (curly < 0 || square < 0 || paren < 0) return false;
  }
  return curly === 0 && square === 0 && paren === 0;
}

function removeDynamicImportLine(source: string, slug: string): string {
  const escaped = slug.replace(/[-/\\^$*+?.()|[\]{}]/g, '\\$&');
  const importRegex = new RegExp(
    `^[ \\t]*const\\s+\\w+\\s*=\\s*dynamic\\(\\s*\\(\\)\\s*=>\\s*import\\(\\s*['"]@/app/${escaped}/page['"]\\s*\\)[\\s\\S]*?;\\s*\\n`,
    'gm',
  );
  return source.replace(importRegex, '');
}

export async function DELETE(req: Request): Promise<Response> {
  const blocked = guardMutatingRoute(req);
  if (blocked) return blocked;

  const url = new URL(req.url);
  const slug = (url.searchParams.get('slug') || '').trim();

  if (!slug || !SLUG_PATTERN.test(slug)) {
    return Response.json({ success: false, error: 'Invalid slug' }, { status: 400 });
  }

  // Serialize the whole read-modify-write so two rapid deletes can't interleave
  // and clobber each other's edits (last-writer-wins losing an entry).
  return withRegistryLock(() => {
    if (!fs.existsSync(REGISTRY_FILE)) {
      return Response.json({ success: false, error: 'Registry file not found' }, { status: 500 });
    }

    const source = fs.readFileSync(REGISTRY_FILE, 'utf-8');
    const bounds = locatePagesGroup(source);
    if (!bounds) {
      return Response.json({ success: false, error: 'Pages group not found in registry' }, { status: 500 });
    }

    const leafBounds = findLeafBounds(source, slug, bounds);
    if (!leafBounds) {
      return Response.json(
        { success: false, error: `Slug '${slug}' not found in Pages group — refusing to delete` },
        { status: 404 },
      );
    }

    // DATA-LOSS GUARD: a generated page and a *discovered* real route both live at
    // `src/app/<slug>/`, so path alone can't tell them apart. Only remove files
    // from disk when the registry leaf is explicitly marked as playground-owned
    // (`origin: 'generated'`). Anything else — including every discovered page —
    // is removed from the playground registry only; the user's source is never
    // touched. (WS-6 writes the origin marker when create-page generates a page.)
    const leafSource = source.slice(leafBounds[0], leafBounds[1]);
    const isGenerated = /origin:\s*['"]generated['"]/.test(leafSource);

    // CORRUPTION GUARD: the leaf bounds come from hand-rolled brace matching. If
    // they picked the wrong span (e.g. a brace inside a comment threw off the
    // counter), the removed slice won't be bracket-balanced — refuse to write a
    // broken registry.tsx rather than silently corrupt the source file.
    if (!isBracketBalanced(leafSource)) {
      return Response.json(
        { success: false, error: 'Refusing to edit registry: computed a malformed edit range.' },
        { status: 500 },
      );
    }

    const withoutLeaf = source.slice(0, leafBounds[0]) + source.slice(leafBounds[1]);
    const finalSource = removeDynamicImportLine(withoutLeaf, slug);
    fs.writeFileSync(REGISTRY_FILE, finalSource, 'utf-8');

    if (!isGenerated) {
      return Response.json({
        success: true,
        slug,
        removedFromRegistryOnly: true,
        message:
          'Removed from the playground. Source files were left on disk because this ' +
          'page was not created by the playground.',
      });
    }

    const pageDir = path.join(APP_DIR, slug);
    // Extra containment: never rm outside the app dir even with the marker present.
    const resolvedPageDir = path.resolve(pageDir);
    const resolvedAppDir = path.resolve(APP_DIR);
    if (!resolvedPageDir.startsWith(resolvedAppDir + path.sep)) {
      return Response.json(
        { success: true, slug, removedFromRegistryOnly: true },
      );
    }
    if (fs.existsSync(pageDir)) {
      try {
        fs.rmSync(pageDir, { recursive: true, force: true });
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Failed to remove page directory';
        return Response.json(
          { success: false, error: `Registry updated but failed to remove ${pageDir}: ${message}` },
          { status: 500 },
        );
      }
    }

    return Response.json({ success: true, slug });
  });
}
