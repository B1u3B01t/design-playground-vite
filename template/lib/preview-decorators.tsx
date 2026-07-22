/**
 * Storybook-style preview decorators from playground.config.tsx.
 *
 * Every in-document component preview (canvas nodes, iteration previews, the
 * standalone iteration viewer) is wrapped with the host's context providers so
 * components using Link/useQuery/etc. render without crashing — the same role
 * main.tsx plays for real pages. Pages themselves render in iframes at their
 * real URL and never need these.
 */

import type { ReactNode } from 'react';
import { playgroundConfig } from '../playground.config';

export function withPreviewDecorators(children: ReactNode): ReactNode {
  const decorators = playgroundConfig.decorators ?? [];
  if (decorators.length === 0) return children;
  try {
    // First decorator in the list is outermost.
    return decorators.reduceRight((acc, decorate) => decorate(acc), children);
  } catch (err) {
    console.error('[playground] preview decorator failed — rendering undecorated:', err);
    return children;
  }
}
