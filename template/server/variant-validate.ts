import fs from 'fs';
import path from 'path';
import * as ts from 'typescript';

import { getViteServer } from './router';

/**
 * Validation gate for agent-generated variant files — nothing broken reaches
 * the canvas. Three checks per file, cheapest first:
 *
 *   1. Parse  — `ts.transpileModule` with diagnostics (~ms). Catches output that
 *      isn't even TypeScript (truncated files, markdown fences, prose).
 *   2. Imports — `server.transformRequest()` through the RUNNING dev server.
 *      Vite's import-analysis throws on unresolvable specifiers, the classic
 *      agent failure (copied relative imports that don't exist from the
 *      variants dir). Deliberately NOT salvaged like iterations are — the
 *      retry pass makes the agent fix its own imports instead.
 *   3. Types — semantic diagnostics from a persistent `ts.LanguageService`
 *      over the HOST tsconfig (its include covers the whole repo and it maps
 *      the `@/` alias, so variant files resolve natively). Building the
 *      program is the
 *      expensive part (30–60s cold), so `ensureTypecheckWarm()` is kicked at
 *      ENQUEUE time — the build overlaps the minutes-long agent run and
 *      per-file diagnostics cost seconds by validation time. If it still
 *      isn't warm, we wait a bounded time then degrade to checks 1+2 with a
 *      warning rather than block the run.
 *
 * Kill-switch: PG_VARIANT_TYPECHECK=off skips check 3 (the LanguageService
 * holds a full host program in the dev-server process — hundreds of MB).
 *
 * Also hosts the pluggable rule registry (Phase 2: container-breakpoint and
 * props-coverage rules) so quality checks live beside correctness checks.
 */

export interface VariantRuleContext {
  slot: string;
  id: string;
  /** Prop names the original component consumes (from the slot record), when known. */
  slotProps?: string[];
}

export interface VariantRule {
  name: string;
  /** 'fail' feeds the retry loop; 'warn' surfaces on the run + node badge. */
  level: 'fail' | 'warn';
  /** A soft fail feeds the retry, but if the retry doesn't clear it the file
   * still ships (downgraded to a warning) — a working design isn't discarded
   * over a mechanical style rule. */
  soft?: boolean;
  /** Message when tripped, null when clean. */
  check(content: string, ctx: VariantRuleContext): string | null;
}

export interface FileValidation {
  /** Blocking problems — the file must be fixed or quarantined. */
  errors: string[];
  /** Fixable-style problems: retried like errors, shipped as warnings if the
   * retry doesn't clear them. */
  softErrors: string[];
  /** Non-blocking, plain-language notes surfaced on the run/node. */
  warnings: string[];
}

const TYPECHECK_OFF = () => process.env.PG_VARIANT_TYPECHECK === 'off';
/** How long validation will wait for a cold program before degrading. */
const WARM_WAIT_MS = 20_000;
const HOST_ROOT = process.cwd();

// ---------------------------------------------------------------------------
// Rule registry (Map by name — re-registration across ssrLoadModule reloads
// replaces rather than duplicates)
// ---------------------------------------------------------------------------

const g = globalThis as typeof globalThis & {
  __pgVariantRules?: Map<string, VariantRule>;
  __pgVariantLS?: {
    service: ts.LanguageService;
    extraFiles: Set<string>;
    /** Bumped per tracked-file change so the LS re-reads just those. */
    versions: Map<string, number>;
    /** In-memory staged files, keyed by normalized virtual abs path. */
    overlays: Map<string, { content: string; version: number }>;
    warmPromise: Promise<void> | null;
    warm: boolean;
  };
};

function rules(): Map<string, VariantRule> {
  if (!g.__pgVariantRules) g.__pgVariantRules = new Map();
  return g.__pgVariantRules;
}

export function registerVariantRule(rule: VariantRule): void {
  rules().set(rule.name, rule);
}

// ---------------------------------------------------------------------------
// Language service (persistent, globalThis-cached)
// ---------------------------------------------------------------------------

function normalize(p: string): string {
  return p.split(path.sep).join('/');
}

function createLanguageService() {
  const configPath = path.join(HOST_ROOT, 'tsconfig.json');
  const configFile = ts.readConfigFile(configPath, ts.sys.readFile);
  const parsed = ts.parseJsonConfigFileContent(
    configFile.config ?? {},
    ts.sys,
    HOST_ROOT,
    undefined,
    configPath,
  );

  const extraFiles = new Set<string>();
  const versions = new Map<string, number>();
  const snapshots = new Map<string, { version: number; snap: ts.IScriptSnapshot }>();
  // In-memory files validated as-if at a real src path (promotion staging):
  // relative imports resolve against the real directory with NOTHING written
  // to disk. keyed by normalized abs path.
  const overlays = new Map<string, { content: string; version: number }>();

  const host: ts.LanguageServiceHost = {
    getCompilationSettings: () => parsed.options,
    getScriptFileNames: () => [...parsed.fileNames, ...extraFiles, ...overlays.keys()],
    // Host files are pinned at version 0 for the process lifetime — only files
    // we explicitly notify (the variant files under validation) re-read. Host
    // edits mid-run can yield slightly stale diagnostics; acceptable for a
    // validation gate and it keeps synchronization O(changed) not O(project).
    getScriptVersion: (fileName) => {
      const key = normalize(fileName);
      const overlay = overlays.get(key);
      if (overlay) return `overlay-${overlay.version}`;
      return String(versions.get(key) ?? 0);
    },
    getScriptSnapshot: (fileName) => {
      const key = normalize(fileName);
      const overlay = overlays.get(key);
      if (overlay) return ts.ScriptSnapshot.fromString(overlay.content);
      const version = versions.get(key) ?? 0;
      const cached = snapshots.get(key);
      if (cached && cached.version === version) return cached.snap;
      let text: string;
      try {
        text = fs.readFileSync(fileName, 'utf-8');
      } catch {
        return undefined;
      }
      const snap = ts.ScriptSnapshot.fromString(text);
      snapshots.set(key, { version, snap });
      return snap;
    },
    getCurrentDirectory: () => HOST_ROOT,
    getDefaultLibFileName: (options) => ts.getDefaultLibFilePath(options),
    fileExists: (fileName) => overlays.has(normalize(fileName)) || ts.sys.fileExists(fileName),
    readFile: ts.sys.readFile,
    readDirectory: ts.sys.readDirectory,
    directoryExists: ts.sys.directoryExists,
    getDirectories: ts.sys.getDirectories,
  };

  return {
    service: ts.createLanguageService(host, ts.createDocumentRegistry()),
    extraFiles,
    versions,
    overlays,
    warmPromise: null as Promise<void> | null,
    warm: false,
  };
}

function ls() {
  // Shape guard, not just existence: the cache survives ssrLoadModule reloads,
  // so after an upgrade of THIS module an old cache may lack newer fields (the
  // overlay map) — recreate rather than crash mid-run.
  if (!g.__pgVariantLS || !g.__pgVariantLS.overlays) g.__pgVariantLS = createLanguageService();
  return g.__pgVariantLS;
}

/**
 * Kick the expensive program build in the background. Call at ENQUEUE time so
 * the build overlaps the agent run. Idempotent; safe to call often.
 */
export function ensureTypecheckWarm(): void {
  if (TYPECHECK_OFF()) return;
  const l = ls();
  if (l.warm || l.warmPromise) return;
  l.warmPromise = new Promise((resolve) => {
    setImmediate(() => {
      try {
        l.service.getProgram(); // builds the full program — the slow part
        l.warm = true;
      } catch (err) {
        console.warn('[playground] variant typecheck warm-up failed:', err);
      } finally {
        l.warmPromise = null;
        resolve();
      }
    });
  });
}

/** Mark a (possibly new) file so the LS includes it and re-reads its content. */
function trackFile(absPath: string): void {
  const l = ls();
  const key = normalize(absPath);
  l.extraFiles.add(absPath);
  l.versions.set(key, (l.versions.get(key) ?? 0) + 1);
}

function formatDiagnostics(diags: readonly ts.Diagnostic[], absPath: string): string[] {
  return diags
    .filter((d) => d.category === ts.DiagnosticCategory.Error)
    .slice(0, 12)
    .map((d) => {
      const message = ts.flattenDiagnosticMessageText(d.messageText, '\n');
      if (d.file && typeof d.start === 'number') {
        const { line } = d.file.getLineAndCharacterOfPosition(d.start);
        return `${path.basename(absPath)}:${line + 1} — ${message}`;
      }
      return `${path.basename(absPath)} — ${message}`;
    });
}

// ---------------------------------------------------------------------------
// The gate
// ---------------------------------------------------------------------------

/**
 * Validate one variant file. `url` is its dev-server path
 * (`/playground/variants/<slot>/<id>.tsx`) for the Vite transform check.
 */
export async function validateVariantFile(
  absPath: string,
  url: string,
  ctx: VariantRuleContext,
): Promise<FileValidation> {
  const errors: string[] = [];
  const softErrors: string[] = [];
  const warnings: string[] = [];

  let content: string;
  try {
    content = fs.readFileSync(absPath, 'utf-8');
  } catch {
    return {
      errors: [`${path.basename(absPath)} — file missing or unreadable`],
      softErrors,
      warnings,
    };
  }

  // 1. Parse — instant rejection of non-code output.
  const transpiled = ts.transpileModule(content, {
    reportDiagnostics: true,
    compilerOptions: { jsx: ts.JsxEmit.Preserve, target: ts.ScriptTarget.ES2022 },
    fileName: absPath,
  });
  errors.push(...formatDiagnostics(transpiled.diagnostics ?? [], absPath));
  if (errors.length > 0) return { errors, softErrors, warnings }; // unparseable — later checks are noise

  // 2. Imports — through the live dev server.
  const server = getViteServer();
  if (server) {
    try {
      await server.transformRequest(url);
    } catch (err) {
      const message = err instanceof Error ? err.message.split('\n')[0] : String(err);
      errors.push(`${path.basename(absPath)} — ${message}`);
    }
  }

  // 3. Types — persistent LanguageService (skippable via PG_VARIANT_TYPECHECK=off).
  if (!TYPECHECK_OFF()) {
    const l = ls();
    if (!l.warm && l.warmPromise) {
      await Promise.race([l.warmPromise, new Promise((r) => setTimeout(r, WARM_WAIT_MS))]);
    }
    if (l.warm) {
      try {
        trackFile(absPath);
        const semantic = l.service.getSemanticDiagnostics(absPath);
        const syntactic = l.service.getSyntacticDiagnostics(absPath);
        errors.push(...formatDiagnostics([...syntactic, ...semantic], absPath));
      } catch (err) {
        warnings.push(
          `Type check skipped (${err instanceof Error ? err.message : 'internal error'}).`,
        );
      }
    } else {
      ensureTypecheckWarm(); // rearm for the next file/run
      warnings.push('Type check skipped — the checker was still starting up.');
    }
  }

  // 4. Registered rules (Phase 2: breakpoints, props coverage, …).
  for (const rule of rules().values()) {
    let message: string | null = null;
    try {
      message = rule.check(content, ctx);
    } catch {
      continue; // a broken rule must never block a run
    }
    if (!message) continue;
    if (rule.level === 'fail') {
      if (rule.soft) softErrors.push(message);
      else errors.push(message);
    } else {
      warnings.push(message);
    }
  }

  return { errors, softErrors, warnings };
}

// ---------------------------------------------------------------------------
// Built-in quality rules
// ---------------------------------------------------------------------------

// Viewport breakpoints lie inside a split pane: the Discover pane is ~750px
// wide inside a 1470px viewport, so `lg:grid-cols-4` renders four columns in
// half the space it assumed. Variants must use container variants instead
// (the host already does — see src/sections/forecast/components/
// forecast-creator-card.tsx). Soft: retried, but a working design ships with a
// warning rather than being discarded over it.
registerVariantRule({
  name: 'no-viewport-breakpoints',
  level: 'fail',
  soft: true,
  check(content) {
    const matches = content.match(/(?<!@)\b(?:sm|md|lg|xl|2xl):/g);
    if (!matches) return null;
    const unique = [...new Set(matches)].join(' ');
    return (
      `uses viewport breakpoints (${unique}) — this section renders in a ~half-width pane, ` +
      `so these react to the WINDOW size, not the section. Convert every sm:/md:/lg:/xl: ` +
      `utility to container variants (@sm:/@md:/@lg:) and keep "@container" on the root element.`
    );
  },
});

// A variant that ignores callbacks the real component wires up is a static
// picture, not a working section. Warn-only — presentation-first exploration
// is legitimate — but the gap must be visible on the node.
registerVariantRule({
  name: 'props-coverage',
  level: 'warn',
  check(content, ctx) {
    const callbacks = (ctx.slotProps ?? []).filter((p) => /^on[A-Z]/.test(p));
    if (callbacks.length === 0) return null;
    const missing = callbacks.filter((p) => !content.includes(p));
    if (missing.length === 0) return null;
    return `This design leaves out: ${missing.join(', ')}`;
  },
});

/**
 * Typecheck CONTENT as if it lived at `virtualAbsPath` (a real src directory)
 * without writing anything to disk — promotion validates its staged rewrite
 * this way, so the staged file's relative imports resolve against the real
 * tree. Types-only: there is no Vite URL to transform, and module-resolution
 * failures surface as semantic diagnostics anyway.
 */
export async function validateVirtualFile(
  virtualAbsPath: string,
  content: string,
): Promise<{ errors: string[]; warnings: string[] }> {
  const errors: string[] = [];
  const warnings: string[] = [];

  const transpiled = ts.transpileModule(content, {
    reportDiagnostics: true,
    compilerOptions: { jsx: ts.JsxEmit.Preserve, target: ts.ScriptTarget.ES2022 },
    fileName: virtualAbsPath,
  });
  errors.push(...formatDiagnostics(transpiled.diagnostics ?? [], virtualAbsPath));
  if (errors.length > 0) return { errors, warnings };

  if (TYPECHECK_OFF()) return { errors, warnings };
  const l = ls();
  ensureTypecheckWarm();
  if (!l.warm && l.warmPromise) {
    await Promise.race([l.warmPromise, new Promise((r) => setTimeout(r, WARM_WAIT_MS))]);
  }
  if (!l.warm) {
    warnings.push('Type check skipped — the checker was still starting up.');
    return { errors, warnings };
  }
  const key = normalize(virtualAbsPath);
  const previous = l.overlays.get(key);
  l.overlays.set(key, { content, version: (previous?.version ?? 0) + 1 });
  try {
    const semantic = l.service.getSemanticDiagnostics(virtualAbsPath);
    const syntactic = l.service.getSyntacticDiagnostics(virtualAbsPath);
    errors.push(...formatDiagnostics([...syntactic, ...semantic], virtualAbsPath));
  } catch (err) {
    warnings.push(`Type check skipped (${err instanceof Error ? err.message : 'internal error'}).`);
  } finally {
    l.overlays.delete(key);
  }
  return { errors, warnings };
}
