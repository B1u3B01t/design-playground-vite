/**
 * vite.config patcher — a conservative string edit, not an AST rewrite.
 *
 * Adds the playground import after the last top-level import and
 * `playground(),` at the head of the first `plugins: [` array. When the file
 * doesn't match those shapes, we print the two lines to add manually and
 * carry on — a wrong guess in someone's build config is worse than a TODO.
 */

import fs from 'node:fs';
import path from 'node:path';

export function buildImportLine(pgRelDir) {
  return `import { playground } from './${pgRelDir}/plugin';`;
}

/**
 * @returns {{ status: 'patched' | 'already' | 'manual', message?: string }}
 */
export function patchViteConfig(viteConfigPath, pgRelDir, { dryRun = false } = {}) {
  const source = fs.readFileSync(viteConfigPath, 'utf8');
  if (/\bplayground\s*\(/.test(source)) return { status: 'already' };

  const importLine = buildImportLine(pgRelDir);
  const manual = {
    status: 'manual',
    message:
      `Add these two lines to ${path.basename(viteConfigPath)} yourself:\n` +
      `  ${importLine}\n` +
      `  …and \`playground(),\` inside the plugins array.`,
  };

  // Last top-level import statement (multi-line imports end at a quote + ;).
  const importPattern = /^import[\s\S]*?from\s+['"][^'"]+['"];?[ \t]*$|^import\s+['"][^'"]+['"];?[ \t]*$/gm;
  let lastImportEnd = -1;
  for (const match of source.matchAll(importPattern)) {
    lastImportEnd = match.index + match[0].length;
  }
  if (lastImportEnd === -1) return manual;

  // First plugins array — capture its indentation for a clean insert.
  const pluginsMatch = /\n([ \t]*)plugins:\s*\[/.exec(source);
  if (!pluginsMatch) return manual;

  const indent = pluginsMatch[1];
  const insertAt = pluginsMatch.index + pluginsMatch[0].length;
  if (insertAt <= lastImportEnd) return manual;
  const patched =
    source.slice(0, lastImportEnd) +
    `\n${importLine}` +
    source.slice(lastImportEnd, insertAt) +
    `\n${indent}  playground(),` +
    source.slice(insertAt);

  if (!dryRun) fs.writeFileSync(viteConfigPath, patched);
  return { status: 'patched' };
}
