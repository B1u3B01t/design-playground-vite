/**
 * next/dynamic replacement for the Vite playground.
 *
 * Unlike React.lazy, this needs no <Suspense> boundary up the tree (parity with
 * next/dynamic's default behavior): it renders null while loading and swaps in
 * the component when the module resolves. A `.preload()` method matches the
 * next/dynamic API that `preloadAllComponents()` relies on to warm modules
 * before first canvas drop.
 */

import { useEffect, useState, type ComponentType } from 'react';

type AnyProps = Record<string, unknown>;
type Loader = () => Promise<{ default: ComponentType<AnyProps> } | ComponentType<AnyProps>>;

export type LazyComponent = ComponentType<AnyProps> & {
  preload: () => Promise<ComponentType<AnyProps> | null>;
};

function resolveExport(
  mod: { default: ComponentType<AnyProps> } | ComponentType<AnyProps>,
): ComponentType<AnyProps> {
  return typeof mod === 'function' ? mod : mod.default;
}

export function createLazyComponent(loader: Loader, displayName?: string): LazyComponent {
  let resolved: ComponentType<AnyProps> | null = null;
  let pending: Promise<ComponentType<AnyProps> | null> | null = null;

  const preload = (): Promise<ComponentType<AnyProps> | null> => {
    if (resolved) return Promise.resolve(resolved);
    if (!pending) {
      pending = loader()
        .then((mod) => {
          resolved = resolveExport(mod);
          return resolved;
        })
        .catch((err) => {
          console.error(`[playground] failed to load ${displayName ?? 'component'}:`, err);
          pending = null; // allow retry on next render
          return null;
        });
    }
    return pending;
  };

  function Lazy(props: AnyProps) {
    // NOTE: functional initializer — `resolved` is itself a function (the
    // component), and a bare useState(resolved) would CALL it as a lazy
    // initializer, crashing components that destructure required props.
    const [Component, setComponent] = useState<ComponentType<AnyProps> | null>(() => resolved);
    useEffect(() => {
      if (Component) return;
      let mounted = true;
      void preload().then((c) => {
        if (mounted && c) setComponent(() => c);
      });
      return () => {
        mounted = false;
      };
    }, [Component]);
    if (!Component) return null;
    return <Component {...props} />;
  }

  Lazy.displayName = displayName ? `Lazy(${displayName})` : 'LazyComponent';
  Lazy.preload = preload;
  return Lazy as LazyComponent;
}
