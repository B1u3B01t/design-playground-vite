#!/usr/bin/env node
/**
 * design-playground-vite installer CLI.
 *
 *   npx design-playground-vite init   [--dir <rel>] [--css <path>] [--dry-run] [--no-setup]
 *   npx design-playground-vite update [--dry-run]
 *
 * Zero dependencies — runs equally via npx or `node bin/vite-playground.mjs`
 * from a clone. `init` vendors template/ into the host repo as <host>/<dir>
 * (default `playground/`), generates the host config, patches vite.config,
 * maintains .gitignore, and runs the nested dependency install.
 */

import fs from 'node:fs';
import path from 'node:path';
import { execSync, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  detectAliasPaths,
  detectCssEntry,
  detectExcludeDirs,
  detectPackageManager,
  detectRouter,
  findHostRoot,
  findViteConfig,
  hostDeps,
} from '../installer/detect.mjs';
import {
  ARTIFACT_FILES,
  GENERATED_FILES,
  MANIFEST_NAME,
  buildManifest,
  copyTemplate,
  planUpdate,
  readManifest,
  writeManifest,
} from '../installer/copy.mjs';
import { generateConfigJson, generateConfigTsx, generateThemeMap, rewriteTsconfigPaths } from '../installer/generate.mjs';
import { patchViteConfig } from '../installer/patch-vite.mjs';

const SELF_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_DIR = path.dirname(SELF_DIR);
const TEMPLATE_DIR = path.join(REPO_DIR, 'template');

const bold = (s) => `\x1b[1m${s}\x1b[0m`;
const green = (s) => `\x1b[32m${s}\x1b[0m`;
const red = (s) => `\x1b[31m${s}\x1b[0m`;
const dim = (s) => `\x1b[2m${s}\x1b[0m`;
const cyan = (s) => `\x1b[36m${s}\x1b[0m`;

function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--dry-run') args.dryRun = true;
    else if (arg === '--no-setup') args.noSetup = true;
    else if (arg === '--dir') args.dir = argv[++i];
    else if (arg === '--css') args.css = argv[++i];
    else if (arg === '--help' || arg === '-h') args.help = true;
    else args._.push(arg);
  }
  return args;
}

function installerVersion() {
  try {
    return JSON.parse(fs.readFileSync(path.join(REPO_DIR, 'package.json'), 'utf8')).version ?? '0.0.0';
  } catch {
    return '0.0.0';
  }
}

function usage() {
  console.log(`
${bold('design-playground-vite')} — install the Design Playground into a Vite app

  ${cyan('npx design-playground-vite init')}   [--dir <rel>] [--css <path>] [--dry-run] [--no-setup]
  ${cyan('npx design-playground-vite update')} [--dry-run]

Run from anywhere inside the target app. init copies the playground into
<host>/playground (or --dir, e.g. src/playground), generates host config,
patches vite.config.ts, updates .gitignore, and installs nested deps.
update re-copies framework files you haven't modified; your config and
generated artifacts are never touched.
`);
}

function resolveHost() {
  const hostRoot = findHostRoot(process.cwd());
  if (!hostRoot) {
    console.error(red('No Vite app found — walked up from cwd looking for a package.json with a vite dependency.'));
    process.exit(1);
  }
  if (path.resolve(hostRoot) === path.resolve(REPO_DIR)) {
    console.error(red('Refusing to install into the design-playground-vite repo itself.'));
    process.exit(1);
  }
  return hostRoot;
}

function findInstalledPlayground(hostRoot) {
  for (const rel of ['playground', path.join('src', 'playground')]) {
    const dir = path.join(hostRoot, rel);
    if (fs.existsSync(path.join(dir, 'PlaygroundClient.tsx'))) return dir;
  }
  return null;
}

async function init(args) {
  const hostRoot = resolveHost();
  const pgRelDir = (args.dir ?? 'playground').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  const pgDir = path.join(hostRoot, pgRelDir);
  const dryRun = Boolean(args.dryRun);

  console.log('');
  console.log(bold('  design-playground-vite init'));
  console.log(`    host:    ${hostRoot}`);
  console.log(`    target:  ${pgRelDir}/`);
  if (dryRun) console.log(dim('    (dry run — nothing will be written)'));

  if (fs.existsSync(pgDir)) {
    console.error(red(`\n  ${pgRelDir}/ already exists. Use \`npx design-playground-vite update\` to refresh it.`));
    process.exit(1);
  }

  // ── Detection ─────────────────────────────────────────────────────────────
  const pm = detectPackageManager(hostRoot);
  const router = detectRouter(hostRoot);
  const componentRoots = ['src'];
  const cssEntry = args.css
    ? args.css.replace(/^\/+/, '')
    : detectCssEntry(hostRoot, componentRoots);
  const alias = detectAliasPaths(hostRoot);
  const exclude = detectExcludeDirs(hostRoot, componentRoots);
  const deps = hostDeps(hostRoot);

  console.log('');
  console.log(bold('  Detected:'));
  console.log(`    package manager:  ${pm}`);
  console.log(`    router:           ${router}`);
  console.log(`    css entry:        ${cssEntry ?? dim('none found — set hostCss in playground.config.tsx')}`);
  console.log(`    @/* alias:        ${alias.detected ? alias.playgroundPathsTarget : dim('none (default)')}`);
  if (exclude.length > 0) console.log(`    scan excludes:    ${exclude.join(', ')}`);

  // ── Copy + generate ───────────────────────────────────────────────────────
  const files = copyTemplate(TEMPLATE_DIR, pgDir, { dryRun });
  console.log('');
  console.log(`  ${green('+')} copied ${files.length} template files → ${pgRelDir}/`);

  if (!dryRun) {
    fs.writeFileSync(
      path.join(pgDir, 'playground.config.json'),
      generateConfigJson({ router, componentRoots, exclude }),
    );
    fs.writeFileSync(
      path.join(pgDir, 'playground.config.tsx'),
      generateConfigTsx({ cssEntry, router, deps }),
    );
    if (alias.detected) rewriteTsconfigPaths(pgDir, alias.playgroundPathsTarget);
    const themeAliases = generateThemeMap(pgDir, hostRoot, componentRoots);
    if (themeAliases > 0) {
      console.log(`  ${green('+')} theme-map.css: aliased ${themeAliases} host theme token(s) for previews`);
    }
    writeManifest(pgDir, buildManifest(TEMPLATE_DIR, files, installerVersion()));
  }
  console.log(`  ${green('+')} generated playground.config.tsx / playground.config.json / tsconfig paths`);

  // ── vite.config ───────────────────────────────────────────────────────────
  const viteConfig = findViteConfig(hostRoot);
  if (!viteConfig) {
    console.log(`  ${red('x')} no vite.config found — add the plugin manually (see ${pgRelDir}/README.md)`);
  } else {
    const result = patchViteConfig(viteConfig, pgRelDir, { dryRun });
    if (result.status === 'patched') {
      console.log(`  ${green('+')} added playground() to ${path.basename(viteConfig)}`);
    } else if (result.status === 'already') {
      console.log(`  ${dim('=')} ${path.basename(viteConfig)} already registers playground()`);
    } else {
      console.log(`  ${red('!')} ${result.message}`);
    }
  }

  // ── .gitignore ────────────────────────────────────────────────────────────
  if (!dryRun) {
    try {
      const gitignore = await import(
        pathToFileURL(path.join(pgDir, 'lib', 'host-gitignore.mjs')).href
      );
      gitignore.ensureHostGitignore(hostRoot);
      console.log(`  ${green('+')} .gitignore updated (playground is ignored by default; add ${pgRelDir}/.git-keep-tracked to commit it)`);
    } catch (err) {
      console.log(`  ${red('!')} could not update .gitignore: ${err?.message ?? err}`);
    }
  }

  // ── Nested dependency install (setup.mjs owns PM detection + floors) ──────
  if (dryRun || args.noSetup) {
    console.log(dim(`\n  Skipping nested install — run: node ${pgRelDir}/setup.mjs`));
  } else {
    console.log('');
    console.log(bold('  Running nested dependency setup…'));
    const setup = spawnSync(process.execPath, [path.join(pgDir, 'setup.mjs')], {
      cwd: hostRoot,
      stdio: 'inherit',
    });
    if (setup.status !== 0) {
      console.log(red(`\n  setup.mjs exited with ${setup.status} — fix the issue and re-run: node ${pgRelDir}/setup.mjs`));
      process.exit(setup.status ?? 1);
    }
  }

  console.log('');
  console.log(bold('  Done.'));
  console.log(`    1. Start your dev server`);
  console.log(`    2. Open ${cyan('/__playground')} on it`);
  console.log('');
}

function update(args) {
  const hostRoot = resolveHost();
  const pgDir = findInstalledPlayground(hostRoot);
  if (!pgDir) {
    console.error(red('No installed playground found (looked for playground/ and src/playground/).'));
    process.exit(1);
  }
  const dryRun = Boolean(args.dryRun);
  const manifest = readManifest(pgDir);
  if (!manifest) {
    console.log(red(`  No ${MANIFEST_NAME} found — treating every differing file as host-modified is unsafe,`));
    console.log(red('  so update will only report. Re-install into a fresh dir to get a manifest.'));
  }

  const plan = planUpdate(TEMPLATE_DIR, pgDir, manifest);
  const rel = (p) => path.relative(hostRoot, path.join(pgDir, p)).split(path.sep).join('/');

  console.log('');
  console.log(bold(`  vite-playground update${dryRun ? ' (dry run)' : ''}`));
  console.log(`    playground: ${path.relative(hostRoot, pgDir)}/`);
  console.log('');

  if (plan.copy.length === 0 && plan.modified.length === 0 && plan.removed.length === 0) {
    console.log(`  ${green('=')} everything is up to date.`);
    return;
  }

  for (const file of plan.copy) {
    const label = plan.added.includes(file) ? 'new' : 'update';
    console.log(`  ${green('+')} ${label}: ${rel(file)}`);
    if (!dryRun && manifest) {
      const to = path.join(pgDir, file);
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.copyFileSync(path.join(TEMPLATE_DIR, file), to);
    }
  }
  for (const file of plan.modified) {
    console.log(`  ${red('!')} modified by you, left alone: ${rel(file)} ${dim('(diff against the template manually)')}`);
  }
  for (const file of plan.removed) {
    console.log(`  ${dim('-')} no longer shipped (delete if unused): ${rel(file)}`);
  }
  console.log('');
  console.log(dim(`  Generated files are never touched: ${[...GENERATED_FILES, ...ARTIFACT_FILES].join(', ')}`));

  if (!dryRun && manifest) {
    const files = copyTemplate(TEMPLATE_DIR, pgDir, { dryRun: true });
    const next = buildManifest(TEMPLATE_DIR, files, installerVersion());
    // Host-modified files keep their originally-shipped hash so a later revert
    // to shipped content is still recognized as unmodified.
    for (const file of plan.modified) {
      if (manifest.files?.[file]) next.files[file] = manifest.files[file];
    }
    writeManifest(pgDir, next);
    console.log(`  ${green('+')} manifest refreshed`);
  }
}

const args = parseArgs(process.argv.slice(2));
const command = args._[0];

if (args.help || !command) {
  usage();
  process.exit(command ? 0 : 1);
} else if (command === 'init') {
  await init(args);
} else if (command === 'update') {
  update(args);
} else {
  console.error(red(`Unknown command: ${command}`));
  usage();
  process.exit(1);
}
