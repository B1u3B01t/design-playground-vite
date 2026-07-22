/**
 * Template copy + manifest hashing.
 *
 * The install manifest (`.playground-manifest.json` inside the installed
 * playground dir) records the sha256 of every file as shipped, so `update`
 * can tell untouched framework files (safe to re-copy) from host-modified
 * ones (report, never clobber).
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const MANIFEST_NAME = '.playground-manifest.json';

/** Files the installer generates per host — update must never touch them. */
export const GENERATED_FILES = new Set([
  'playground.config.tsx',
  'playground.config.json',
  'tsconfig.json',
  'theme-map.css',
  'registry-modules.gen.ts',
]);

/** Shipped files that become runtime artifacts — update must never touch. */
export const ARTIFACT_FILES = new Set(['iterations/tree.json']);

const COPY_SKIP = new Set(['node_modules', '.playground-temp', MANIFEST_NAME]);

export function sha256(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

/** Every file in the template, as host-playground-relative POSIX paths. */
export function listTemplateFiles(templateDir) {
  const out = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (COPY_SKIP.has(entry.name)) continue;
      const abs = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) walk(abs);
      else if (entry.isFile()) {
        out.push(path.relative(templateDir, abs).split(path.sep).join('/'));
      }
    }
  };
  walk(templateDir);
  return out.sort();
}

/** Copy the full template into destDir (which must not exist). */
export function copyTemplate(templateDir, destDir, { dryRun = false } = {}) {
  const files = listTemplateFiles(templateDir);
  if (!dryRun) {
    for (const rel of files) {
      const from = path.join(templateDir, rel);
      const to = path.join(destDir, rel);
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.copyFileSync(from, to);
    }
  }
  return files;
}

export function buildManifest(templateDir, files, installerVersion) {
  const hashes = {};
  for (const rel of files) {
    hashes[rel] = sha256(fs.readFileSync(path.join(templateDir, rel)));
  }
  return { version: 1, installerVersion, installedAt: new Date().toISOString(), files: hashes };
}

export function writeManifest(pgDir, manifest) {
  fs.writeFileSync(path.join(pgDir, MANIFEST_NAME), `${JSON.stringify(manifest, null, 2)}\n`);
}

export function readManifest(pgDir) {
  try {
    return JSON.parse(fs.readFileSync(path.join(pgDir, MANIFEST_NAME), 'utf8'));
  } catch {
    return null;
  }
}

/**
 * Plan an update: compare the current template against the installed copy.
 * Returns { copy, added, modified, removed } of playground-relative paths.
 *   copy     — unmodified (or missing) framework files to re-copy
 *   added    — subset of copy that didn't exist on disk
 *   modified — host-edited files that differ from both shipped and new content
 *   removed  — files in the manifest that the template no longer ships
 */
export function planUpdate(templateDir, pgDir, manifest) {
  const templateFiles = listTemplateFiles(templateDir);
  const shipped = manifest?.files ?? {};
  const copy = [];
  const added = [];
  const modified = [];

  for (const rel of templateFiles) {
    if (GENERATED_FILES.has(rel) || ARTIFACT_FILES.has(rel)) continue;
    const templateHash = sha256(fs.readFileSync(path.join(templateDir, rel)));
    const diskPath = path.join(pgDir, rel);
    if (!fs.existsSync(diskPath)) {
      copy.push(rel);
      added.push(rel);
      continue;
    }
    const diskHash = sha256(fs.readFileSync(diskPath));
    if (diskHash === templateHash) continue; // already current
    if (shipped[rel] === undefined || diskHash === shipped[rel]) {
      copy.push(rel); // unmodified since install (or unknown → assume framework)
    } else {
      modified.push(rel);
    }
  }

  const removed = Object.keys(shipped).filter(
    (rel) =>
      !templateFiles.includes(rel) && !GENERATED_FILES.has(rel) && !ARTIFACT_FILES.has(rel),
  );

  return { copy, added, modified, removed };
}
