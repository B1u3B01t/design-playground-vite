/**
 * Component-variant swap — the host-free half of "page iterations that use a
 * different sub-component".
 *
 * A route iframe renders the real app. To show variant N of a section (e.g. the
 * Discover panel) in a given iframe WITHOUT editing host source, the plugin
 * rewrites — at dev-serve time, in memory — the host module's import of the
 * swappable component so it binds a variant-aware version instead:
 *
 *   import { DiscoveryPanel } from '.../discovery-panel'
 *     ↓ (dev only)
 *   import { DiscoveryPanel as __pgReal_DiscoveryPanel } from '.../discovery-panel'
 *   import { resolvePreviewVariant as __pgRV_discover } from 'virtual:playground/variants'
 *   const DiscoveryPanel = __pgRV_discover('discover', __pgReal_DiscoveryPanel)
 *
 * Each canvas iframe is its own JS realm, so `resolvePreviewVariant` reads that
 * iframe's own `?__pg_variant_<slot>=<id>` and returns a different variant per
 * iframe — all from the same rewritten module. Files on disk are never touched;
 * the rewrite vanishes from production builds (the plugin is `apply: 'serve'`).
 *
 * Variants live in `playground/variants/<slot>/<id>.tsx` (playground-owned,
 * gitignored) and default-export a component with the real one's props.
 */

import fs from 'node:fs';
import path from 'node:path';

export const VARIANTS_VIRTUAL_ID = 'virtual:playground/variants';

export interface VariantSlot {
  /** Logical slot, e.g. 'discover' — the URL param is `__pg_variant_<slot>`. */
  slot: string;
  /** Import-specifier suffix identifying the swappable module. */
  moduleSuffix: string;
  /** Named export to wrap. */
  export: string;
}

function isVariantSlot(value: unknown): value is VariantSlot {
  const v = value as Partial<VariantSlot> | null;
  return (
    !!v &&
    typeof v.slot === 'string' &&
    typeof v.moduleSuffix === 'string' &&
    typeof v.export === 'string'
  );
}

/** Read the slot manifest (`playground/variants/slots.json`). Empty when absent. */
export function readVariantSlots(pgDir: string): VariantSlot[] {
  try {
    const raw = fs.readFileSync(path.join(pgDir, 'variants', 'slots.json'), 'utf-8');
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter(isVariantSlot) : [];
  } catch {
    return [];
  }
}

/**
 * The virtual module source. Backed by a glob over the variants folder; the
 * eager map is what lets `resolvePreviewVariant` return a component
 * synchronously (needed since the injected `const` runs at module eval).
 *
 * `pgRelPath` is the playground dir relative to the Vite root (usually
 * `playground`, but `src/playground` is supported too) — the glob pattern must
 * be a root-anchored literal, so the source is built per install.
 */
export function variantsVirtualSource(pgRelPath = 'playground'): string {
  const base = `/${pgRelPath.replace(/^\/+|\/+$/g, '')}/variants/`;
  const baseRegex = base.replace(/[.*+?^${}()|[\]\\]/g, '\\\\$&');
  // Variant components execute in the HOST document, whose Tailwind never
  // scans the (gitignored) playground dir — this companion sheet compiles
  // their utilities and travels with the module that mounts them.
  const entryCss = base.replace(/variants\/$/, 'variants-tailwind-entry.css');
  return `
import ${JSON.stringify(entryCss)};
const VARIANTS_BASE = ${JSON.stringify(base)};
const modules = import.meta.glob(${JSON.stringify(`${base}**/*.tsx`)}, { eager: true });

function keyFor(slot, id) {
  return VARIANTS_BASE + slot + '/' + id + '.tsx';
}

/** { slot: [id, ...] } derived from the variant files — used by the page-node control. */
export function listVariantSlots() {
  const out = {};
  const pattern = new RegExp('^${baseRegex}([^/]+)/([^/]+)\\\\.tsx$');
  for (const key of Object.keys(modules)) {
    const m = pattern.exec(key);
    if (!m) continue;
    (out[m[1]] = out[m[1]] || []).push(m[2]);
  }
  for (const slot of Object.keys(out)) out[slot].sort();
  return out;
}

/** The component for a slot, from THIS realm's URL param, else the real one. */
export function resolvePreviewVariant(slot, real) {
  try {
    if (typeof window === 'undefined') return real;
    const id = new URLSearchParams(window.location.search).get('__pg_variant_' + slot);
    if (!id) return real;
    const mod = modules[keyFor(slot, id)];
    return (mod && mod.default) || real;
  } catch {
    return real;
  }
}
`;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Rewrite a host module's plain named import of a swappable export so it binds a
 * variant-aware component. Pure string transform (dev only). Returns rewritten
 * code, or null when nothing matched. Only a plain `Export` (not already
 * aliased) is handled; other named imports on the line are preserved.
 */
export function rewriteVariantImports(code: string, slots: VariantSlot[]): string | null {
  let out = code;
  let changed = false;
  for (const s of slots) {
    const importRe = new RegExp(
      `import\\s*\\{([^}]*)\\}\\s*from\\s*['"]([^'"]*${escapeRegExp(s.moduleSuffix)})['"];?`,
      'g',
    );
    out = out.replace(importRe, (full, names: string, source: string) => {
      const parts = names
        .split(',')
        .map((n) => n.trim())
        .filter(Boolean);
      const idx = parts.findIndex((p) => p === s.export);
      if (idx === -1) return full;
      changed = true;
      const realName = `__pgReal_${s.export}`;
      parts[idx] = `${s.export} as ${realName}`;
      // Slot ids are kebab-case ('forecast-panel') but the alias must be a
      // valid JS identifier — a raw hyphen here is a SyntaxError that takes
      // down every module importing the component (i.e. whole page iframes).
      const rvAlias = `__pgRV_${s.slot.replace(/[^A-Za-z0-9_$]/g, '_')}`;
      return (
        `import { ${parts.join(', ')} } from '${source}';\n` +
        `import { resolvePreviewVariant as ${rvAlias} } from '${VARIANTS_VIRTUAL_ID}';\n` +
        `const ${s.export} = ${rvAlias}('${s.slot}', ${realName});`
      );
    });
  }
  return changed ? out : null;
}
