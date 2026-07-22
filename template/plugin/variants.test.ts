import { describe, it, expect } from 'vitest';

import { rewriteVariantImports, readVariantSlots, type VariantSlot } from './variants';

const SLOTS: VariantSlot[] = [
  {
    slot: 'discover',
    moduleSuffix: 'sections/discovery/components/discovery-panel',
    export: 'DiscoveryPanel',
  },
];

describe('variant import rewrite', () => {
  it('wraps a plain named import of the swappable export', () => {
    const out = rewriteVariantImports(
      `import { DiscoveryPanel } from '@/sections/discovery/components/discovery-panel';`,
      SLOTS,
    );
    expect(out).toContain('DiscoveryPanel as __pgReal_DiscoveryPanel');
    expect(out).toContain('resolvePreviewVariant as __pgRV_discover');
    expect(out).toContain("const DiscoveryPanel = __pgRV_discover('discover', __pgReal_DiscoveryPanel)");
  });

  it('does not touch a different export from a similar path (the sheet)', () => {
    const out = rewriteVariantImports(
      `import { DiscoveryPanelSheet } from '@/sections/discovery/components/discovery-panel-sheet';`,
      SLOTS,
    );
    expect(out).toBeNull();
  });

  it('preserves other named imports on the same line', () => {
    const out = rewriteVariantImports(
      `import { DiscoveryPanel, Foo } from '@/sections/discovery/components/discovery-panel';`,
      SLOTS,
    );
    expect(out).toContain('Foo');
    expect(out).toContain('DiscoveryPanel as __pgReal_DiscoveryPanel');
  });

  it('returns null when no slot matches', () => {
    expect(rewriteVariantImports(`import { Bar } from './bar';`, SLOTS)).toBeNull();
  });

  it('reads the shipped discover slot from slots.json', () => {
    const slots = readVariantSlots(`${process.cwd()}/playground`);
    expect(slots.some((s) => s.slot === 'discover' && s.export === 'DiscoveryPanel')).toBe(true);
  });
});

describe('kebab-case slot ids', () => {
  it('generates a VALID JS identifier for hyphenated slots (regression: forecast-panel)', () => {
    const out = rewriteVariantImports(
      `import { ForecastPanel } from '@/sections/forecast/components/forecast-panel';`,
      [
        {
          slot: 'forecast-panel',
          moduleSuffix: 'sections/forecast/components/forecast-panel',
          export: 'ForecastPanel',
        },
      ],
    );
    expect(out).toContain('__pgRV_forecast_panel');
    expect(out).not.toContain('__pgRV_forecast-panel');
    // The slot STRING keeps its real id — only the identifier is sanitized.
    expect(out).toContain(`'forecast-panel', __pgReal_ForecastPanel`);
  });
});
