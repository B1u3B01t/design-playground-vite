import fs from 'fs';
import os from 'os';
import path from 'path';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';

/**
 * The parse check + rules registry, in isolation: PG_VARIANT_TYPECHECK=off
 * skips the LanguageService (building the full host program is integration
 * territory), and with no live Vite server the transform check is a no-op —
 * so what's under test is exactly check 1 and the rule plumbing.
 */

process.env.PG_VARIANT_TYPECHECK = 'off';

import { validateVariantFile, registerVariantRule } from './variant-validate';

let dir: string;

beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-variant-validate-'));
});

afterAll(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

function writeFixture(name: string, content: string): string {
  const filePath = path.join(dir, name);
  fs.writeFileSync(filePath, content, 'utf-8');
  return filePath;
}

const CTX = { slot: 'discover', id: 'test' };

describe('validateVariantFile — parse gate', () => {
  it('passes a valid component', async () => {
    const p = writeFixture(
      'valid.tsx',
      `export default function Valid() {\n  return <div className="x">ok</div>;\n}\n`,
    );
    const result = await validateVariantFile(p, '/playground/variants/discover/valid.tsx', CTX);
    expect(result.errors).toEqual([]);
  });

  it('rejects prose / markdown-fence output', async () => {
    const p = writeFixture(
      'prose.tsx',
      'Here is your component:\n```tsx\nexport default function X() {}\n```\n',
    );
    const result = await validateVariantFile(p, '/playground/variants/discover/prose.tsx', CTX);
    expect(result.errors.length).toBeGreaterThan(0);
  });

  it('rejects truncated output', async () => {
    const p = writeFixture(
      'truncated.tsx',
      `export default function X() {\n  return (\n    <div>\n`,
    );
    const result = await validateVariantFile(p, '/playground/variants/discover/truncated.tsx', CTX);
    expect(result.errors.length).toBeGreaterThan(0);
  });

  it('reports a missing file as an error, not a crash', async () => {
    const result = await validateVariantFile(
      path.join(dir, 'nope.tsx'),
      '/playground/variants/discover/nope.tsx',
      CTX,
    );
    expect(result.errors[0]).toContain('missing');
  });
});

describe('rule registry', () => {
  it('fail rules land in errors, warn rules in warnings', async () => {
    registerVariantRule({
      name: 'test-fail',
      level: 'fail',
      check: (content) => (content.includes('FORBIDDEN') ? 'contains FORBIDDEN' : null),
    });
    registerVariantRule({
      name: 'test-warn',
      level: 'warn',
      check: (content) => (content.includes('SUSPECT') ? 'contains SUSPECT' : null),
    });

    const p = writeFixture(
      'ruled.tsx',
      `// FORBIDDEN SUSPECT\nexport default function X() {\n  return null;\n}\n`,
    );
    const result = await validateVariantFile(p, '/playground/variants/discover/ruled.tsx', CTX);
    expect(result.errors).toContain('contains FORBIDDEN');
    expect(result.warnings).toContain('contains SUSPECT');
  });

  it('a throwing rule never blocks validation', async () => {
    registerVariantRule({
      name: 'test-broken',
      level: 'fail',
      check: () => {
        throw new Error('rule bug');
      },
    });
    const p = writeFixture('clean.tsx', `export default function X() {\n  return null;\n}\n`);
    const result = await validateVariantFile(p, '/playground/variants/discover/clean.tsx', CTX);
    expect(result.errors).toEqual([]);
  });
});
