/**
 * Standalone iteration viewer at /__playground/iterations/:slug — port of the
 * Next.js iterations/[slug]/page.tsx (use(params) → pathname parsing;
 * notFound() → inline empty state).
 */

import { useEffect, useState, type ComponentType } from 'react';
import { flatRegistry } from '../registry';
import { getIterationComponent } from '../iterations';
import type { ComponentSize } from '../lib/constants';
import {
  previewSchemeClass,
  previewSchemeDataTheme,
  usePreviewColorSchemeStore,
} from '../lib/preview-color-scheme-store';
import { withPreviewDecorators } from '../lib/preview-decorators';

/** The glob-driven iteration cache fills asynchronously — poll briefly before
 * concluding an iteration doesn't exist (canvas nodes do the same). */
function useIterationComponent(filename: string) {
  const [state, setState] = useState<{
    Component: ComponentType<Record<string, unknown>> | null;
    settled: boolean;
  }>(() => ({ Component: getIterationComponent(filename) ?? null, settled: false }));

  useEffect(() => {
    if (state.Component) return;
    let cancelled = false;
    const started = Date.now();
    const tick = () => {
      if (cancelled) return;
      const found = getIterationComponent(filename);
      if (found) {
        setState({ Component: found, settled: true });
      } else if (Date.now() - started > 8000) {
        setState({ Component: null, settled: true });
      } else {
        setTimeout(tick, 250);
      }
    };
    tick();
    return () => {
      cancelled = true;
    };
  }, [filename, state.Component]);

  return state;
}

function getRegistryItemForIteration(filename: string) {
  const baseName = filename.replace(/\.tsx$/, '').split('.')[0]; // e.g. "PricingCard"
  const kebab = baseName.replace(/([A-Z])/g, '-$1').toLowerCase().replace(/^-/, '');

  const possibleIds = [
    kebab,
    `${kebab}-expanded`,
    `${kebab}-minimal`,
  ];

  for (const id of possibleIds) {
    const item = flatRegistry[id];
    if (item) return item;
  }

  return undefined;
}

const isFullPage = (size?: ComponentSize) => size === 'laptop' || size === 'tablet' || size === 'mobile';

function ScreenFrame({ children, size }: { children: React.ReactNode; size?: ComponentSize }) {
  const full = isFullPage(size);
  const scheme = usePreviewColorSchemeStore((s) => s.scheme);
  const schemeClass = previewSchemeClass(scheme);

  return (
    <div className="playground-iteration-view fixed inset-0 bg-gray-100 p-4">
      <div
        className={`app-theme w-full h-full overflow-auto rounded-2xl border border-gray-300 bg-background shadow-sm ${schemeClass}`}
        data-theme={previewSchemeDataTheme(scheme)}
      >
        <div className={full ? 'min-h-full' : 'grid min-h-full place-items-center p-[5%]'}>
          {withPreviewDecorators(children)}
        </div>
      </div>
    </div>
  );
}

function NotFound({ slug }: { slug: string }) {
  return (
    <div
      className="fixed inset-0 flex items-center justify-center bg-stone-100 text-sm text-stone-500"
      style={{ fontFamily: 'var(--pg-font-sans)' }}
    >
      No iteration or component named “{slug}” was found.
    </div>
  );
}

export default function IterationViewer({ slug }: { slug: string }) {
  // 1) Try to resolve as an iteration first (by filename)
  const iterationFilename = `${slug}.tsx`;
  const { Component: IterationComponent, settled } = useIterationComponent(iterationFilename);

  if (!IterationComponent && !settled && !flatRegistry[slug]) {
    return (
      <div
        className="fixed inset-0 flex items-center justify-center bg-stone-100 text-sm text-stone-500"
        style={{ fontFamily: 'var(--pg-font-sans)' }}
      >
        Loading iteration…
      </div>
    );
  }

  if (IterationComponent) {
    const registryItem = getRegistryItemForIteration(iterationFilename);
    const props = (registryItem?.props ?? {}) as Record<string, unknown>;

    return (
      <ScreenFrame size={registryItem?.size}>
        <IterationComponent {...props} />
      </ScreenFrame>
    );
  }

  // 2) Fall back to rendering a registry component by id
  const registryItem = flatRegistry[slug];
  if (!registryItem) {
    return <NotFound slug={slug} />;
  }

  return <RegistryComponentView item={registryItem} />;
}

/** Registry components load their mock props asynchronously (getProps) —
 * render once they arrive so required-prop components don't crash on {}. */
function RegistryComponentView({ item }: { item: (typeof flatRegistry)[string] }) {
  const [asyncProps, setAsyncProps] = useState<Record<string, unknown> | null>(
    item.getProps ? null : {},
  );

  useEffect(() => {
    let mounted = true;
    if (!item.getProps) {
      setAsyncProps({});
      return;
    }
    void Promise.resolve(item.getProps())
      .then((props) => {
        if (mounted) setAsyncProps(props ?? {});
      })
      .catch(() => {
        if (mounted) setAsyncProps({});
      });
    return () => {
      mounted = false;
    };
  }, [item]);

  if (asyncProps === null) {
    return (
      <div
        className="fixed inset-0 flex items-center justify-center bg-stone-100 text-sm text-stone-500"
        style={{ fontFamily: 'var(--pg-font-sans)' }}
      >
        Loading mock data…
      </div>
    );
  }

  const { Component, props, size } = item;
  const effectiveProps = { ...(props ?? {}), ...asyncProps } as Record<string, unknown>;

  return (
    <ScreenFrame size={size}>
      <Component {...effectiveProps} />
    </ScreenFrame>
  );
}
