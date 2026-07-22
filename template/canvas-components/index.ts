// On-canvas JSX component lookup — Vite glob-driven (this file is NO LONGER
// auto-generated). Same pattern as iterations/index.ts: file writes invalidate
// this module via HMR; callers poll until the component appears.

import type { ComponentType } from 'react';

const modules = import.meta.glob('./*.tsx') as Record<
  string,
  () => Promise<Record<string, unknown>>
>;

const cache: Record<string, ComponentType<Record<string, unknown>>> = {};

/** True for function components and React.memo / forwardRef wrappers. */
function isReactComponent(value: unknown): value is ComponentType<Record<string, unknown>> {
  if (typeof value === 'function') return true;
  // memo()/forwardRef() return objects with a Symbol $$typeof — not plain functions.
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { $$typeof?: unknown }).$$typeof === 'symbol'
  );
}

/** Prefer the default export; tolerate agents that emitted a named export. */
function pickComponent(mod: Record<string, unknown>): ComponentType<Record<string, unknown>> | null {
  if (isReactComponent(mod.default)) return mod.default;
  const namedPreferred = Object.entries(mod).find(
    ([key, value]) => key !== 'default' && /^[A-Z]/.test(key) && isReactComponent(value),
  );
  if (namedPreferred) return namedPreferred[1] as ComponentType<Record<string, unknown>>;
  const named = Object.values(mod).find(isReactComponent);
  return named ?? null;
}

for (const [path, loader] of Object.entries(modules)) {
  const filename = path.replace(/^\.\//, '');
  void loader()
    .then((mod) => {
      const component = pickComponent(mod);
      if (component) cache[filename] = component;
      else console.warn(`[playground] canvas component ${filename} has no component export`);
    })
    .catch((err) => {
      console.warn(`[playground] failed to load canvas component ${filename}:`, err);
    });
}

export const canvasComponents = cache;

export function getOnCanvasComponent(
  filename: string,
): ComponentType<Record<string, unknown>> | undefined {
  return cache[filename];
}
