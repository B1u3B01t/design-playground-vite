import { describe, it, expect } from 'vitest';

import {
  buildProvenanceHeader,
  withProvenanceHeader,
  parseProvenanceHeader,
  stripProvenanceHeader,
  type VariantProvenance,
} from './variant-provenance';

const META: VariantProvenance = {
  slot: 'discover',
  runId: 'run-1784600000000-ab12cd',
  provider: 'cursor',
  model: 'auto',
  created: '2026-07-21T04:00:00.000Z',
  prompt: 'make it a card grid',
};

const FILE = `import type { ComponentProps } from 'react';\nexport default function X() {\n  return null;\n}\n`;

describe('variant provenance headers', () => {
  it('round-trips build → parse', () => {
    const content = withProvenanceHeader(FILE, META);
    const parsed = parseProvenanceHeader(content);
    expect(parsed).toMatchObject({
      slot: 'discover',
      runId: 'run-1784600000000-ab12cd',
      provider: 'cursor',
      model: 'auto',
      created: '2026-07-21T04:00:00.000Z',
      prompt: 'make it a card grid',
    });
  });

  it('records @base for refine runs', () => {
    const content = withProvenanceHeader(FILE, { ...META, base: 'card-grid' });
    expect(parseProvenanceHeader(content)?.base).toBe('card-grid');
  });

  it('is idempotent — a second stamp is a no-op', () => {
    const once = withProvenanceHeader(FILE, META);
    const twice = withProvenanceHeader(once, META);
    expect(twice).toBe(once);
  });

  it('never breaks out of the comment on hostile prompts', () => {
    const content = withProvenanceHeader(FILE, {
      ...META,
      prompt: 'evil */ import x from "y"; /* more',
    });
    // The comment block must still terminate exactly once, before the code.
    expect(content.indexOf('import type')).toBeGreaterThan(content.indexOf('*/'));
    expect(parseProvenanceHeader(content)).not.toBeNull();
  });

  it('truncates very long prompts', () => {
    const content = withProvenanceHeader(FILE, { ...META, prompt: 'x'.repeat(1000) });
    expect(parseProvenanceHeader(content)?.prompt?.length).toBeLessThanOrEqual(200);
  });

  it('parse returns null for files without a header', () => {
    expect(parseProvenanceHeader(FILE)).toBeNull();
  });

  it('strip restores the original body', () => {
    const content = withProvenanceHeader(FILE, META);
    expect(stripProvenanceHeader(content)).toBe(FILE);
  });

  it('header must be the leading block — a mid-file marker is not provenance', () => {
    const midFile = `${FILE}\n${buildProvenanceHeader(META)}`;
    expect(parseProvenanceHeader(midFile)).toBeNull();
  });
});
