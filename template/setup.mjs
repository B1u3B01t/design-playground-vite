#!/usr/bin/env node

/**
 * Playground Setup Script
 *
 * Installs the playground's dependencies NESTED under playground/node_modules
 * (declared in this folder's own package.json), so the host project's package.json and
 * lockfile are never touched. Detects your package manager and only installs what's
 * missing. Configures the host .gitignore so playground files stay out of git.
 *
 * Usage:
 *   node playground/setup.mjs
 *   node playground/setup.mjs --untrack        # stop tracking already-committed playground files
 *   node playground/setup.mjs --install-node   # if Node is too old, install a compatible
 *                                                      # version via nvm/fnm/volta without prompting
 *                                                      # (--yes is an alias)
 */

import { readFileSync, existsSync, mkdirSync, writeFileSync, readSync } from 'fs';
import { execSync } from 'child_process';
import { join, dirname, isAbsolute, relative } from 'path';
import { fileURLToPath } from 'url';
import { homedir, tmpdir } from 'os';
import { randomUUID } from 'crypto';
import {
  ensureHostGitignore,
} from './lib/host-gitignore.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));

// ── Colors (ANSI) ──────────────────────────────────────────────────────────
const bold  = (s) => `\x1b[1m${s}\x1b[0m`;
const green = (s) => `\x1b[32m${s}\x1b[0m`;
const red   = (s) => `\x1b[31m${s}\x1b[0m`;
const dim   = (s) => `\x1b[2m${s}\x1b[0m`;
const cyan  = (s) => `\x1b[36m${s}\x1b[0m`;

// ── Find project root ──────────────────────────────────────────────────────
function findProjectRoot(startDir) {
  let dir = startDir;
  while (dir !== dirname(dir)) {
    if (existsSync(join(dir, 'package.json'))) return dir;
    dir = dirname(dir);
  }
  return null;
}

// ── Walk up from startDir looking for a file; returns its dir or null ──────
function findUp(startDir, fileName) {
  let dir = startDir;
  while (dir !== dirname(dir)) {
    if (existsSync(join(dir, fileName))) return dir;
    dir = dirname(dir);
  }
  return null;
}

// ── Detect package manager ─────────────────────────────────────────────────
// Walks up from the host root so monorepos keeping the lockfile at the
// workspace root (host package nested below) detect correctly. Nearest marker
// wins; the walk stops at the repo boundary (.git) so an unrelated lockfile in
// a parent directory can't leak in. Keep in sync with installer/detect.mjs.
function detectPackageManager(root) {
  let dir = root;
  while (true) {
    const has = (f) => existsSync(join(dir, f));
    if (has('bun.lockb') || has('bun.lock')) return 'bun';
    if (has('pnpm-lock.yaml') || has('pnpm-workspace.yaml')) return 'pnpm';
    if (has('yarn.lock')) return 'yarn';
    if (has('package-lock.json')) return 'npm';
    const parent = dirname(dir);
    if (has('.git') || parent === dir) return 'npm';
    dir = parent;
  }
}

// ── Anonymous telemetry (content-free; see TELEMETRY.md) ───────────────────
// This standalone script can't import the TS module in lib/telemetry/, so the
// write-only key (PostHog EU project 199903) and gates are mirrored inline.
// Keep the key in sync with lib/telemetry/server.ts on rotation.
const POSTHOG_KEY = 'phc_zqGRtWzdvEqAf2UY2fyWJcogg5nM74V5BHtZhpxrKco8';
const POSTHOG_HOST = 'https://eu.i.posthog.com';

function telemetryConfigPath() {
  const base =
    process.platform === 'win32' && process.env.APPDATA
      ? process.env.APPDATA
      : process.env.XDG_CONFIG_HOME || join(homedir(), '.config');
  // A relative base (relative XDG_CONFIG_HOME per spec must be ignored; some
  // sandboxes hand out a relative HOME) would silently write inside the host
  // repo — divert to the OS tmpdir instead. Keep in sync with lib/telemetry/server.ts.
  const absBase = isAbsolute(base) ? base : join(tmpdir(), 'design-playground-config');
  return join(absBase, 'design-playground', 'telemetry.json');
}

const CI_ENV_VARS = [
  'CI', 'CONTINUOUS_INTEGRATION', 'GITHUB_ACTIONS', 'GITLAB_CI', 'CIRCLECI',
  'TRAVIS', 'BUILDKITE', 'JENKINS_URL', 'TEAMCITY_VERSION', 'APPVEYOR',
  'CODEBUILD_BUILD_ID', 'VERCEL', 'NETLIFY',
];

function isCI() {
  return CI_ENV_VARS.some(
    (n) => process.env[n] && process.env[n] !== 'false' && process.env[n] !== '0',
  );
}

function telemetryDisabled() {
  const truthy = (v) => v === '1' || v === 'true' || v === 'yes';
  if (truthy(process.env.DO_NOT_TRACK)) return true;
  if (truthy(process.env.PLAYGROUND_TELEMETRY_DISABLED)) return true;
  if (isCI()) return true;
  if (!POSTHOG_KEY.startsWith('phc_') || POSTHOG_KEY.includes('PLACEHOLDER')) return true;
  return false;
}

function loadOrCreateAnonymousId() {
  const file = telemetryConfigPath();
  try {
    const config = JSON.parse(readFileSync(file, 'utf-8'));
    if (config.enabled === false) return null;
    if (typeof config.anonymousId === 'string' && config.anonymousId.length >= 8) {
      return config.anonymousId;
    }
  } catch { /* missing/corrupt — create below */ }
  try {
    const config = {
      anonymousId: randomUUID(),
      enabled: true,
      notifiedAt: null,
      schemaVersion: 1,
    };
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify(config, null, 2) + '\n', 'utf-8');
    return config.anonymousId;
  } catch {
    return null;
  }
}

// ── Installed version helpers ──────────────────────────────────────────────
// Prerequisites are validated against the ACTUAL installed version (read from
// the host's node_modules/<pkg>/package.json "version"), not the semver range
// in package.json — a range like "^18" tells us nothing about what resolved.
// Best-effort: if node_modules is missing we warn rather than crash.

/** Read the installed "version" of a host package, or null if unavailable. */
function readInstalledVersion(hostRoot, pkg) {
  try {
    const pkgJsonPath = join(hostRoot, 'node_modules', pkg, 'package.json');
    if (!existsSync(pkgJsonPath)) return null;
    const parsed = JSON.parse(readFileSync(pkgJsonPath, 'utf-8'));
    return typeof parsed.version === 'string' ? parsed.version : null;
  } catch {
    return null;
  }
}

/** Parse the leading integer of a semver string (major), or null. */
function majorOf(version) {
  if (!version) return null;
  const m = String(version).trim().replace(/^[^0-9]*/, '').match(/^(\d+)/);
  return m ? parseInt(m[1], 10) : null;
}

// Minimum supported major versions. The playground uses modern React APIs
// (18-compatible: createRoot, forwardRef, Suspense), Vite dev-server plugin
// APIs (configureServer middleware, import.meta.glob), and Tailwind v4
// (`@import "tailwindcss"` + CSS-first config). Below these floors the
// playground will not work correctly.
const VERSION_FLOORS = {
  vite: { min: 6, label: 'Vite', hard: true },
  react: { min: 18, label: 'React', hard: true },
  'react-dom': { min: 18, label: 'React DOM', hard: true },
  tailwindcss: { min: 4, label: 'Tailwind CSS', hard: true },
};

// ── Node version gate ───────────────────────────────────────────────────────
// The playground runs inside the host's Vite dev server, so it inherits
// Vite's Node requirement (engines.node). An old Node fails later with opaque
// errors, so we check up front. If a Node version manager is available we
// offer to install a compatible version and re-run setup under it.

/** Extract the first X(.Y(.Z)) triple from a semver range, or null. */
function parseMinSemver(range) {
  if (!range) return null;
  const m = String(range).match(/(\d+)(?:\.(\d+))?(?:\.(\d+))?/);
  if (!m) return null;
  return [parseInt(m[1], 10), parseInt(m[2] || '0', 10), parseInt(m[3] || '0', 10)];
}

/** Tuple-compare the running Node against a [major, minor, patch] minimum. */
function nodeSatisfies(min) {
  const cur = process.versions.node.split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) {
    if (cur[i] > min[i]) return true;
    if (cur[i] < min[i]) return false;
  }
  return true;
}

/** The Node requirement comes from the host's installed Vite (engines.node). */
function getRequiredNode(hostRoot) {
  try {
    const vitePkgPath = join(hostRoot, 'node_modules', 'vite', 'package.json');
    if (existsSync(vitePkgPath)) {
      const vitePkg = JSON.parse(readFileSync(vitePkgPath, 'utf-8'));
      const range = vitePkg?.engines?.node;
      const min = parseMinSemver(range);
      if (min) {
        return { min, raw: String(range).trim(), source: `Vite ${vitePkg.version || ''}`.trim() };
      }
    }
  } catch { /* fall through to the floor */ }
  return { min: [20, 0, 0], raw: '>=20', source: 'the playground' };
}

/**
 * Detect the user's Node version manager. nvm is a sourced shell function —
 * invisible to `which` — so it's detected via NVM_DIR / ~/.nvm/nvm.sh instead.
 * `auto: false` managers only get printed instructions (asdf's CLI differs
 * across its own versions, so we don't script it).
 */
function detectNodeManager() {
  if (process.env.NVM_DIR || existsSync(join(homedir(), '.nvm', 'nvm.sh'))) {
    return {
      name: 'nvm',
      auto: true,
      manual: (major) => [`nvm install ${major}`, `nvm use ${major}`],
      reexecCmd: (major, script, args) =>
        `bash -lc '. "\${NVM_DIR:-$HOME/.nvm}/nvm.sh" && nvm install ${major} && nvm exec ${major} node "${script}"${args}'`,
    };
  }
  if (hasBinary('fnm')) {
    return {
      name: 'fnm',
      auto: true,
      manual: (major) => [`fnm install ${major}`, `fnm use ${major}`],
      reexecCmd: (major, script, args) =>
        `bash -lc 'fnm install ${major} && fnm exec --using=${major} node "${script}"${args}'`,
    };
  }
  if (hasBinary('volta')) {
    return {
      name: 'volta',
      auto: true,
      manual: (major) => [`volta install node@${major}`],
      // volta repoints the `node` shim on install, so a plain re-exec picks it up.
      preInstall: (major) => `volta install node@${major}`,
      reexecCmd: (major, script, args) => `node "${script}"${args}`,
    };
  }
  if (hasBinary('asdf')) {
    return {
      name: 'asdf',
      auto: false,
      manual: (major) => [
        `asdf install nodejs latest:${major}`,
        `asdf set nodejs latest:${major}   # older asdf: asdf local nodejs latest:${major}`,
      ],
    };
  }
  return null;
}

/** Synchronous y/N prompt; defaults to no on empty input or read failure. */
function promptYesNo(question) {
  process.stdout.write(question);
  try {
    const buf = Buffer.alloc(1024);
    const n = readSync(0, buf, 0, 1024, null);
    const answer = buf.toString('utf-8', 0, n).trim().toLowerCase();
    return answer === 'y' || answer === 'yes';
  } catch {
    return false;
  }
}

function printManualNodeHelp(mgr, major, raw) {
  console.log('');
  console.log(dim(`  Install Node ${raw} manually, then re-run this script:`));
  if (mgr) {
    for (const line of mgr.manual(major)) console.log(dim(`    ${line}`));
  } else {
    console.log(dim(`    - nvm:   https://github.com/nvm-sh/nvm  (nvm install ${major})`));
    console.log(dim(`    - fnm:   https://github.com/Schniz/fnm  (fnm install ${major})`));
    console.log(dim(`    - volta: https://volta.sh  (volta install node@${major})`));
    console.log(dim('    - or download from https://nodejs.org'));
  }
}

/** Install the target Node via the manager and re-run this script under it. */
function reexecWithNode(mgr, major, scriptPath, forwardArgs) {
  const args = forwardArgs.length ? ' ' + forwardArgs.join(' ') : '';
  const env = { ...process.env, PLAYGROUND_NODE_REEXEC: '1' };
  if (mgr.preInstall) execSync(mgr.preInstall(major), { stdio: 'inherit' });
  execSync(mgr.reexecCmd(major, scriptPath, args), { stdio: 'inherit', env });
}

/** Prints a Node status line; exits (or re-execs) if the running Node is too old. */
function checkNodeVersion(hostRoot) {
  const req = getRequiredNode(hostRoot);
  console.log('');
  console.log(bold('  Node:'));
  if (nodeSatisfies(req.min)) {
    console.log(`    ${green('+')} node v${process.versions.node} ${dim(`(needs ${req.raw})`)}`);
    return;
  }

  console.log(`    ${red('x')} node v${process.versions.node} ${red(`— ${req.source} requires Node ${req.raw}`)}`);
  console.log(dim('      The playground runs inside your Vite dev server, which will not'));
  console.log(dim('      boot on this Node version.'));

  const targetMajor = req.min[0];

  if (process.env.PLAYGROUND_NODE_REEXEC === '1') {
    console.log('');
    console.log(red('  Still on an unsupported Node after re-exec — aborting to avoid a loop.'));
    printManualNodeHelp(null, targetMajor, req.raw);
    process.exit(1);
  }

  const mgr = detectNodeManager();
  const autoRequested = process.argv.includes('--yes') || process.argv.includes('--install-node');
  const interactive = process.stdin.isTTY && process.stdout.isTTY;
  const canAuto = Boolean(mgr && mgr.auto) && !isCI() && process.platform !== 'win32';

  if (
    canAuto &&
    (autoRequested ||
      (interactive &&
        promptYesNo(`\n  Install Node ${targetMajor} with ${mgr.name} and re-run setup? [y/N] `)))
  ) {
    console.log('');
    console.log(dim(`  Installing Node ${targetMajor} via ${mgr.name} and re-running setup…`));
    console.log('');
    try {
      reexecWithNode(mgr, targetMajor, join(__dirname, 'setup.mjs'), process.argv.slice(2));
      process.exit(0);
    } catch (err) {
      const status = typeof err?.status === 'number' && err.status !== 0 ? err.status : 1;
      console.log('');
      console.log(dim(`  Setup under Node ${targetMajor} exited with code ${status} — see output above.`));
      process.exit(status);
    }
  }

  printManualNodeHelp(mgr, targetMajor, req.raw);
  process.exit(1);
}

function hasBinary(bin) {
  try {
    execSync(`${process.platform === 'win32' ? 'where' : 'which'} ${bin}`, {
      stdio: 'ignore',
      timeout: 1500,
    });
    return true;
  } catch {
    return false;
  }
}

/** One anonymous "installs" event (booleans + platform only) — never blocks setup. */
async function sendSetupTelemetry() {
  try {
    if (telemetryDisabled() || typeof fetch !== 'function') return;
    const anonymousId = loadOrCreateAnonymousId();
    if (!anonymousId) return;
    await fetch(`${POSTHOG_HOST}/capture/`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        api_key: POSTHOG_KEY,
        event: 'setup_completed',
        distinct_id: anonymousId,
        properties: {
          $process_person_profile: false,
          $geoip_disable: true,
          $lib: 'design-playground',
          schema_version: 1,
          os: process.platform,
          node_major: parseInt(process.versions.node, 10) || 0,
          provider_cursor: hasBinary('cursor'),
          provider_claude_code: hasBinary('claude'),
          provider_codex: hasBinary('codex'),
        },
        timestamp: new Date().toISOString(),
      }),
      signal: AbortSignal.timeout(2000),
    });
  } catch { /* telemetry must never break setup */ }
}

function printTelemetryNote() {
  console.log(dim('  Note: the playground collects anonymous usage telemetry in dev'));
  console.log(dim('  (counts and timings only — never prompts, code, or file names).'));
  console.log(dim('  Opt out: PLAYGROUND_TELEMETRY_DISABLED=1 · details in TELEMETRY.md'));
  console.log('');
}

function configureGitignore(hostRoot, includePdfWorker) {
  const untrack = process.argv.includes('--untrack');

  try {
    const result = ensureHostGitignore(hostRoot, { untrack, includePdfWorker });
    console.log('');
    console.log(bold('  Git:'));
    console.log(`    ${green('+')} Updated .gitignore (playground + artifacts)`);
    if (result.untracked) {
      console.log(`    ${green('+')} Removed previously tracked playground files from git index`);
    } else if (result.trackedWarning) {
      const relSetup = relative(hostRoot, join(__dirname, 'setup.mjs')).split('\\').join('/');
      console.log(`    ${dim('!')} Some playground files are still tracked by git.`);
      console.log(dim(`      Run: node ${relSetup} --untrack`));
    }
    console.log(dim('  Note: setup makes no changes to your host package.json or lockfile —'));
    console.log(dim('  dependencies install nested under playground/node_modules/ (gitignored).'));
  } catch (err) {
    console.log('');
    console.log(bold('  Git:'));
    console.log(`    ${red('x')} Could not update .gitignore: ${err instanceof Error ? err.message : String(err)}`);
  }
}

// ── React dedup check ──────────────────────────────────────────────────────
//
// react/react-dom are peerDependencies and must NOT install nested: the
// playground UI and the host app share one Vite module graph, and a second
// React copy inside playground/node_modules would produce the classic
// "Invalid hook call" crash. The peer flag passed to the installer normally
// prevents this; fail loudly if it didn't.
function checkReactDedup(installDir) {
  const nestedReact = join(installDir, 'node_modules', 'react');
  if (existsSync(nestedReact)) {
    console.log('');
    console.log(red('  Error: a nested copy of react was installed under playground/node_modules.'));
    console.log(dim('  The playground must share the host\'s React. Fix with:'));
    console.log(cyan(`    rm -rf ${relative(process.cwd(), nestedReact)} ${relative(process.cwd(), join(installDir, 'node_modules', 'react-dom'))}`));
    process.exit(1);
  }
}

// ── Vite config check ───────────────────────────────────────────────────────
// The plugin must be registered in the host vite config. We only detect and
// instruct — auto-editing user configs is riskier than a two-line manual step.
function checkViteConfig(hostRoot, installDir) {
  const candidates = ['vite.config.ts', 'vite.config.js', 'vite.config.mts', 'vite.config.mjs'];
  const configPath = candidates.map((c) => join(hostRoot, c)).find((p) => existsSync(p));
  console.log('');
  console.log(bold('  Vite config:'));
  if (!configPath) {
    console.log(`    ${dim('!')} No vite.config found in the host root — add the plugin manually.`);
    return;
  }
  const source = readFileSync(configPath, 'utf-8');
  if (source.includes('playground/plugin') || /\bplayground\s*\(\s*\)/.test(source)) {
    console.log(`    ${green('+')} playground() plugin is registered in ${relative(hostRoot, configPath)}`);
    return;
  }
  const relPlugin = './' + relative(hostRoot, join(installDir, 'plugin')).split('\\').join('/');
  console.log(`    ${dim('!')} Add the playground plugin to ${relative(hostRoot, configPath)}:`);
  console.log('');
  console.log(cyan(`      import { playground } from '${relPlugin}'`));
  console.log(cyan('      // …and add playground() to the plugins array'));
}

async function finishSetup(hostRoot, includePdfWorker, installDir) {
  configureGitignore(hostRoot, includePdfWorker);
  checkReactDedup(installDir);
  checkViteConfig(hostRoot, installDir);
  console.log('');
  console.log(green('  Done! Start your dev server and visit /__playground'));
  console.log('');
  printTelemetryNote();
  await sendSetupTelemetry();
}

// ── Main ───────────────────────────────────────────────────────────────────
async function main() {
  console.log('');
  console.log(bold('  Playground Setup'));
  console.log(dim('  ─────────────────────────────────'));

  // 1. The playground folder owns its deps — read THIS folder's package.json.
  //    Dependencies install nested here; the host package.json is never touched.
  const installDir = __dirname;
  const manifestPath = join(installDir, 'package.json');
  if (!existsSync(manifestPath)) {
    console.log(red('  Error: playground/package.json not found.'));
    console.log(dim('  The playground ships its own package.json so its deps install nested.'));
    process.exit(1);
  }

  const manifest = JSON.parse(readFileSync(manifestPath, 'utf-8'));
  const required = Object.keys(manifest.dependencies || {});
  const assumed  = Object.keys(manifest.peerDependencies || {});
  const includePdfWorker = Boolean((manifest.dependencies || {})['pdfjs-dist']);

  // 2. Find the HOST root (first package.json ABOVE the playground folder).
  //    Used only for prerequisite checks + .gitignore — never written to.
  const hostRoot = findProjectRoot(dirname(installDir));
  if (!hostRoot) {
    console.log(red('  Error: Could not find the host project root above the playground.'));
    process.exit(1);
  }

  // 2b. Node version gate — derived from the host Next's engines.node.
  //     Exits (or installs a compatible Node and re-execs) if too old.
  checkNodeVersion(hostRoot);

  // 3. Read the HOST package.json (to confirm prerequisites like react/next/tailwind).
  const hostPkg = JSON.parse(readFileSync(join(hostRoot, 'package.json'), 'utf-8'));
  const hostDeps = {
    ...hostPkg.dependencies,
    ...hostPkg.devDependencies,
  };

  // 4. Check assumed prerequisites — presence AND version floor.
  //    The peerDependencies key existing is not enough: the playground uses
  //    React-19 / Next-15 / Tailwind-4 APIs, so we validate the *installed*
  //    version (from the host node_modules) against a minimum major.
  console.log('');
  console.log(bold('  Prerequisites:'));
  let prerequisitesMet = true;
  const versionFailures = [];
  for (const dep of assumed) {
    if (!hostDeps[dep]) {
      console.log(`    ${red('x')} ${dep} ${red('(not found — please install it first)')}`);
      prerequisitesMet = false;
      continue;
    }

    const floor = VERSION_FLOORS[dep];
    if (!floor) {
      console.log(`    ${green('+')} ${dep}`);
      continue;
    }

    const installed = readInstalledVersion(hostRoot, dep);
    const major = majorOf(installed);
    if (major === null) {
      // Can't read node_modules (not installed yet, hoisted elsewhere, monorepo).
      // Best-effort: warn but don't block — the range may still resolve fine.
      console.log(
        `    ${dim('!')} ${dep} ${dim(`(installed version unknown — needs ${floor.label} ${floor.min}+)`)}`,
      );
      continue;
    }

    if (major >= floor.min) {
      console.log(`    ${green('+')} ${dep} ${dim(`(${installed})`)}`);
    } else {
      console.log(
        `    ${red('x')} ${dep} ${red(`(${installed} — the playground requires ${floor.label} ${floor.min}+)`)}`,
      );
      if (floor.hard) {
        versionFailures.push(dep);
      } else {
        prerequisitesMet = false;
      }
    }
  }

  if (versionFailures.length > 0) {
    console.log('');
    console.log(red('  Incompatible dependency versions detected.'));
    console.log(red(`    The playground needs Vite 6+, React 18+, and Tailwind CSS 4+.`));
    console.log(dim('    It uses concurrent-React APIs, Vite dev-server plugin APIs, and'));
    console.log(dim('    Tailwind v4 CSS-first config — earlier majors (notably Tailwind v3'));
    console.log(dim('    and React 17) will not work.'));
    if (versionFailures.includes('tailwindcss')) {
      console.log('');
      console.log(dim('    Tailwind fix: the official codemod migrates v3 → v4 automatically —'));
      console.log(`      ${cyan('npx @tailwindcss/upgrade')}`);
      console.log(dim('    (it rewrites your globals.css and postcss.config — review the diff,'));
      console.log(dim('     then re-run this script).  https://tailwindcss.com/docs/upgrade-guide'));
    }
    if (versionFailures.some((dep) => dep !== 'tailwindcss')) {
      console.log(dim('    Upgrade the host project, then re-run this script.'));
    }
    process.exit(1);
  }

  if (!prerequisitesMet) {
    console.log('');
    console.log(red('  Some prerequisites are missing. Install them first, then re-run this script.'));
    process.exit(1);
  }

  // 4b. Check for agent CLI providers (at least one needed for generation)
  console.log('');
  console.log(bold('  Agent CLI Providers:'));

  const providers = [
    { name: 'Cursor', cmd: 'cursor --version', installHint: 'https://cursor.com/docs/cli/installation' },
    { name: 'Claude Code', cmd: 'claude --version', installHint: 'npm install -g @anthropic-ai/claude-code' },
    { name: 'Codex', cmd: 'codex --version', installHint: 'npm install -g @openai/codex — then run `codex login`' },
  ];

  let anyProviderFound = false;
  for (const p of providers) {
    let found = false;
    try {
      execSync(p.cmd, { encoding: 'utf-8', timeout: 5000 });
      found = true;
    } catch {
      // not in PATH or not installed
    }
    if (found) {
      console.log(`    ${green('+')} ${p.name} (found)`);
      anyProviderFound = true;
    } else {
      console.log(`    ${dim('-')} ${p.name} ${dim('(not found)')}`);
    }
  }

  if (!anyProviderFound) {
    console.log('');
    console.log(dim('  At least one agent CLI provider is required for generating variations.'));
    console.log(dim('  Install one of:'));
    for (const p of providers) {
      console.log(dim(`    - ${p.name}: ${p.installHint}`));
    }
    console.log('');
  }

  // 5. Find missing dependencies — check the NESTED node_modules, not host deps.
  const isInstalledNested = (dep) =>
    existsSync(join(installDir, 'node_modules', dep, 'package.json'));
  const missing = required.filter((dep) => !isInstalledNested(dep));

  if (missing.length === 0) {
    console.log('');
    console.log(bold('  Dependencies:'));
    console.log(`    ${green('+')} All ${required.length} packages already installed (nested).`);
    await finishSetup(hostRoot, includePdfWorker, installDir);
    process.exit(0);
  }

  // 6. Detect the host's package manager; install NESTED into the playground folder.
  //    The peer flag keeps react/react-dom out of the nested tree (npm 7+ would
  //    otherwise auto-install them as transitive peers), so they resolve up to the
  //    host's single copy. A bare install reads this folder's package.json.
  const pm = detectPackageManager(hostRoot);
  const peerFlag = {
    npm: '--legacy-peer-deps',
    pnpm: '--config.auto-install-peers=false',
    yarn: '',
    bun: '',
  }[pm] || '';
  // A pnpm-workspace.yaml anywhere above the playground (even a settings-only
  // one) makes pnpm treat that directory as the install root, so the nested
  // install would land in the wrong place. --ignore-workspace scopes it here.
  const inPnpmWorkspace = pm === 'pnpm' && findUp(installDir, 'pnpm-workspace.yaml') !== null;
  const installCmd = [
    pm === 'yarn' ? 'yarn install' : `${pm} install`,
    peerFlag,
    inPnpmWorkspace ? '--ignore-workspace' : '',
  ]
    .filter(Boolean)
    .join(' ');
  const relInstall = relative(hostRoot, installDir).split('\\').join('/');

  console.log('');
  console.log(bold('  Dependencies:'));
  for (const dep of required) {
    if (missing.includes(dep)) {
      console.log(`    ${cyan('~')} ${dep} ${dim('(installing)')}`);
    } else {
      console.log(`    ${green('+')} ${dep}`);
    }
  }

  console.log('');
  console.log(dim(`  Running: ${installCmd}  (in ${relInstall}/)`));
  console.log('');

  try {
    execSync(installCmd, { cwd: installDir, stdio: 'inherit' });
  } catch {
    console.log('');
    console.log(red('  Installation failed. Try running manually:'));
    console.log(`    cd ${relInstall} && ${installCmd}`);
    process.exit(1);
  }

  await finishSetup(hostRoot, includePdfWorker, installDir);
}

main();
