// Iteration component lookup — Vite glob-driven (this file is NO LONGER
// auto-generated; the Next.js version regenerated it after every generation).
//
// `import.meta.glob` keeps the map current by itself: when an agent writes a
// new `*.iteration-N.tsx`, Vite invalidates this module via HMR and the eager
// load below repopulates the cache. Callers (IterationNode, StageNode,
// FlowSimulator) already poll `getIterationComponent` until the component
// shows up, which papers over the async load — same contract as before.

import type { ComponentType } from 'react';

const modules = import.meta.glob('./*.iteration-*.tsx') as Record<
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
  // Prefer a PascalCase named export that matches the iteration filename prefix.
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
      else console.warn(`[playground] iteration ${filename} has no component export`);
    })
    .catch((err) => {
      console.warn(`[playground] failed to load iteration ${filename}:`, err);
    });
}

export const iterationComponents = cache;

export function getIterationComponent(
  filename: string,
): ComponentType<Record<string, unknown>> | undefined {
  return cache[filename];
}
