import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

import { guardMutatingRoute, guardDevOnlyRoute } from '../lib/api-guard';
import { resolvePlaygroundDir } from '../lib/resolve-playground-dir';
import { primaryComponentRoot } from '../lib/host-paths';
import { spawnAgent, getProviderNotFoundMessage, resolveAgentModel, type ProviderId } from '../lib/providers';
import { stripProvenanceHeader } from '../lib/variant-provenance';
import { diffStrings } from './diff';
import { readSlotRecords } from './slots';
import { createRun, updateRun, finishRun, getRun, enqueueRun, queuePosition } from './variant-runs';
import { ensureTypecheckWarm, validateVirtualFile } from './variant-validate';

/**
 * "Keep this design" — promotion of a chosen variant into the REAL host
 * component, with confirm-before-write ordering:
 *
 *   1. POST {slot, variantId}      → a 'promote' run STAGES the change: the
 *      host file is copied into `.playground-temp/promote-<runId>/staged.tsx`,
 *      an agent rewrites the STAGED copy to render the variant's layout (same
 *      props, every other export kept), the result is typechecked as-if at the
 *      real path (virtual overlay — nothing on disk) plus an export census,
 *      and a unified diff is produced. src/ is untouched.
 *   2. GET ?action=result&runId=   → the diff + summary for the confirm modal.
 *   3. POST ?action=apply {runId}  → staleness check (host file unchanged since
 *      staging), then a plain byte write of the staged content. The promoted
 *      variant file is archived to trash (nodes pointing at it fall back to
 *      the real component — which now IS this design).
 *   4. POST ?action=revert {runId} → restore the saved original bytes (NOT
 *      `git checkout` — that would destroy unrelated uncommitted edits), and
 *      bring the variant file back from trash.
 */

const HOST_ROOT = process.cwd();
const SRC_DIR = path.join(HOST_ROOT, primaryComponentRoot());
const TEMP_DIR = path.join(HOST_ROOT, '.playground-temp');
const TRASH_DIR = path.join(TEMP_DIR, 'trash');
const VARIANTS_DIR = path.join(resolvePlaygroundDir(), 'variants');
const RUN_ID_PATTERN = /^run-\d{10,}-[a-z0-9]{4,12}$/;
const VARIANT_ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9-_]{0,63}$/;
const STAGE_TIMEOUT_MS = 8 * 60 * 1000;
const MAX_CAPTURE = 8000;

interface PromoteMeta {
  slot: string;
  slotLabel: string;
  variantId: string;
  /** Repo-relative host file path, e.g. "src/sections/.../discovery-panel.tsx". */
  hostPath: string;
  /** sha256 of the host file at staging time — the staleness check. */
  originalHash: string;
  /** Set on apply. */
  applied?: { at: number; variantTrashId: string | null; stagedHash: string };
  /** Set on revert. */
  reverted?: { at: number };
}

const promoteDir = (runId: string) => path.join(TEMP_DIR, `promote-${runId}`);
const metaPath = (runId: string) => path.join(promoteDir(runId), 'meta.json');

function sha256(content: string): string {
  return crypto.createHash('sha256').update(content).digest('hex');
}

function readMeta(runId: string): PromoteMeta | null {
  try {
    return JSON.parse(fs.readFileSync(metaPath(runId), 'utf-8')) as PromoteMeta;
  } catch {
    return null;
  }
}

function writeMeta(runId: string, meta: PromoteMeta): void {
  fs.writeFileSync(metaPath(runId), JSON.stringify(meta, null, 2) + '\n', 'utf-8');
}

/** Resolve a slot's moduleSuffix to the real host file. */
function resolveHostFile(moduleSuffix: string): string | null {
  for (const ext of ['.tsx', '.ts']) {
    const candidate = path.join(SRC_DIR, `${moduleSuffix}${ext}`);
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

/** Export identifiers of a module — the census the staged rewrite must keep. */
export function exportCensus(content: string): Set<string> {
  const names = new Set<string>();
  const patterns = [
    /export\s+(?:async\s+)?function\s+([A-Za-z_$][\w$]*)/g,
    /export\s+const\s+([A-Za-z_$][\w$]*)/g,
    /export\s+let\s+([A-Za-z_$][\w$]*)/g,
    /export\s+class\s+([A-Za-z_$][\w$]*)/g,
    /export\s+(?:type|interface|enum)\s+([A-Za-z_$][\w$]*)/g,
  ];
  for (const re of patterns) {
    for (const match of content.matchAll(re)) names.add(match[1]);
  }
  for (const match of content.matchAll(/export\s*\{([^}]*)\}/g)) {
    for (const raw of match[1].split(',')) {
      const name = raw.trim().split(/\s+as\s+/).pop()?.trim();
      if (name) names.add(name);
    }
  }
  if (/export\s+default/.test(content)) names.add('default');
  return names;
}

function buildPromotePrompt(
  stagedRelPath: string,
  hostRelPath: string,
  exportName: string,
  variantSource: string,
): string {
  return [
    `PROMOTE A DESIGN VARIANT INTO THE REAL COMPONENT`,
    ``,
    `Rewrite the file "${stagedRelPath}" NOW so that its exported component "${exportName}"`,
    `renders exactly the layout of the variant below — same visual structure, same`,
    `information hierarchy.`,
    ``,
    `CRITICAL CONTEXT: "${stagedRelPath}" is a STAGED COPY of "${hostRelPath}". After review`,
    `it will be placed back at "${hostRelPath}", so every import in it must be written as if`,
    `the file lives at "${hostRelPath}" (keep the existing relative imports style — do NOT`,
    `rewrite them to point at the staging folder).`,
    ``,
    `RULES:`,
    `- Keep the EXACT same props interface, prop types, and export names.`,
    `- Keep EVERY other export in the file (types, helpers, sibling components) working.`,
    `- Keep existing behavior: handlers, effects, data flow. This is a LAYOUT swap, not a`,
    `  logic rewrite — reuse the original's state and callbacks inside the new structure.`,
    `- The variant may ignore some props/behavior; the REAL component must not. Wire the`,
    `  original's interactivity into the variant's layout.`,
    `- Edit ONLY "${stagedRelPath}". Do not touch "${hostRelPath}" or any other file.`,
    `- No TypeScript errors.`,
    ``,
    `THE VARIANT'S LAYOUT (reference implementation, may use container queries — keep them):`,
    ``,
    '```tsx',
    variantSource,
    '```',
  ].join('\n');
}

async function executePromoteRun(
  runId: string,
  meta: PromoteMeta,
  providerId: ProviderId,
  model: string,
  variantSource: string,
  exportName: string,
): Promise<void> {
  const dir = promoteDir(runId);
  const stagedPath = path.join(dir, 'staged.tsx');
  const originalPath = path.join(dir, 'original.tsx');
  const hostAbs = path.join(HOST_ROOT, meta.hostPath);
  const log = (text: string) => {
    const run = getRun(runId);
    if (run) {
      try {
        fs.appendFileSync(run.logFile, text.endsWith('\n') ? text : `${text}\n`, 'utf-8');
      } catch {
        /* best-effort */
      }
    }
  };

  updateRun(runId, { status: 'generating', startedAt: Date.now() });

  const originalContent = fs.readFileSync(hostAbs, 'utf-8');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(originalPath, originalContent, 'utf-8');
  fs.writeFileSync(stagedPath, originalContent, 'utf-8');
  writeMeta(runId, { ...meta, originalHash: sha256(originalContent) });

  const stagedRel = path.relative(HOST_ROOT, stagedPath).split(path.sep).join('/');
  const prompt = buildPromotePrompt(stagedRel, meta.hostPath, exportName, variantSource);
  log(`=== PROMOTE ${runId} · ${meta.slot}/${meta.variantId} → ${meta.hostPath} ===`);
  log(`=== PROMPT ===\n${prompt}`);

  // ── Agent rewrites the STAGED copy ────────────────────────────────────────
  const attempt = await new Promise<{ code: number | null; timedOut: boolean; tail: string }>(
    (resolve, reject) => {
      let child: ReturnType<typeof spawnAgent>;
      try {
        child = spawnAgent(providerId, { model }, HOST_ROOT);
      } catch (err) {
        reject(err instanceof Error ? err : new Error('Failed to spawn agent'));
        return;
      }
      updateRun(runId, { childPid: child.pid ?? null });
      let out = '';
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        try {
          child.kill('SIGTERM');
        } catch {
          /* gone */
        }
      }, STAGE_TIMEOUT_MS);
      child.stdout?.on('data', (d: Buffer) => {
        if (out.length < MAX_CAPTURE) out += d.toString();
      });
      child.stderr?.on('data', (d: Buffer) => {
        if (out.length < MAX_CAPTURE) out += d.toString();
      });
      child.stdin?.write(prompt);
      child.stdin?.end();
      child.on('error', (error) => {
        clearTimeout(timer);
        updateRun(runId, { childPid: null });
        reject(
          new Error(
            error.message.includes('ENOENT') ? getProviderNotFoundMessage(providerId) : error.message,
          ),
        );
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        updateRun(runId, { childPid: null });
        resolve({ code, timedOut, tail: out.slice(-1500) });
      });
    },
  );
  log(`=== AGENT exit=${attempt.code} timedOut=${attempt.timedOut} ===\n${attempt.tail}`);

  // The agent must never touch the real file — restore if it did.
  const hostNow = fs.readFileSync(hostAbs, 'utf-8');
  if (sha256(hostNow) !== sha256(originalContent)) {
    fs.writeFileSync(hostAbs, originalContent, 'utf-8');
    log('=== PROTECTED: agent modified the real file directly — restored original bytes ===');
  }

  if (attempt.timedOut) {
    finishRun(runId, 'failed', { error: 'This took too long and was stopped. Try again.' });
    return;
  }

  const stagedContent = fs.readFileSync(stagedPath, 'utf-8');
  if (stagedContent === originalContent) {
    finishRun(runId, 'failed', {
      error: "The assistant didn't produce a change. Try again.",
    });
    return;
  }

  // ── Validate: types (as-if at the real path) + export census ─────────────
  updateRun(runId, { status: 'validating' });
  const virtualPath = path.join(
    path.dirname(hostAbs),
    `.pg-staged-${path.basename(hostAbs)}`,
  );
  const validation = await validateVirtualFile(virtualPath, stagedContent);
  const missingExports = [...exportCensus(originalContent)].filter(
    (name) => !exportCensus(stagedContent).has(name),
  );
  if (missingExports.length > 0) {
    validation.errors.push(
      `the rewrite lost export${missingExports.length === 1 ? '' : 's'}: ${missingExports.join(', ')}`,
    );
  }
  log(
    `=== VALIDATION ===\nerrors: ${validation.errors.join(' | ') || '(none)'}\nwarnings: ${validation.warnings.join(' | ') || '(none)'}`,
  );
  if (validation.errors.length > 0) {
    finishRun(runId, 'failed', {
      warnings: validation.warnings,
      error:
        'The rewrite had problems and was not applied. Nothing in your app changed — try again.',
    });
    return;
  }

  // ── Diff for the confirm modal ────────────────────────────────────────────
  const diff = await diffStrings(originalContent, stagedContent, meta.hostPath);
  fs.writeFileSync(path.join(dir, 'diff.patch'), diff, 'utf-8');

  finishRun(runId, 'done', {
    createdIds: [meta.variantId],
    warnings: validation.warnings,
  });
}

// ---------------------------------------------------------------------------
// Handlers
// ---------------------------------------------------------------------------

export async function GET(req: Request): Promise<Response> {
  const blocked = guardDevOnlyRoute(req);
  if (blocked) return blocked;

  const url = new URL(req.url);
  if (url.searchParams.get('action') === 'result') {
    const runId = (url.searchParams.get('runId') ?? '').trim();
    if (!RUN_ID_PATTERN.test(runId)) {
      return Response.json({ success: false, error: 'Invalid run' }, { status: 400 });
    }
    const run = getRun(runId);
    const meta = readMeta(runId);
    if (!run || !meta) {
      return Response.json({ success: false, error: 'Unknown promotion' }, { status: 404 });
    }
    let diff = '';
    try {
      diff = fs.readFileSync(path.join(promoteDir(runId), 'diff.patch'), 'utf-8');
    } catch {
      /* not staged yet / failed */
    }
    return Response.json({
      success: true,
      run,
      diff,
      hostPath: meta.hostPath,
      slotLabel: meta.slotLabel,
      variantId: meta.variantId,
      applied: !!meta.applied && !meta.reverted,
    });
  }
  return Response.json({ success: false, error: 'Unknown action' }, { status: 400 });
}

export async function POST(req: Request): Promise<Response> {
  const blocked = guardMutatingRoute(req);
  if (blocked) return blocked;

  const url = new URL(req.url);
  const action = url.searchParams.get('action');
  const body = (await req.json().catch(() => null)) as {
    slot?: string;
    variantId?: string;
    runId?: string;
    provider?: ProviderId;
    model?: string;
  } | null;

  // ── apply ────────────────────────────────────────────────────────────────
  if (action === 'apply') {
    const runId = (body?.runId ?? '').trim();
    if (!RUN_ID_PATTERN.test(runId)) {
      return Response.json({ success: false, error: 'Invalid run' }, { status: 400 });
    }
    const meta = readMeta(runId);
    const run = getRun(runId);
    if (!meta || run?.status !== 'done') {
      return Response.json({ success: false, error: 'Nothing ready to apply' }, { status: 404 });
    }
    if (meta.applied && !meta.reverted) {
      return Response.json({ success: true, alreadyApplied: true });
    }
    const hostAbs = path.join(HOST_ROOT, meta.hostPath);
    let current: string;
    try {
      current = fs.readFileSync(hostAbs, 'utf-8');
    } catch {
      return Response.json({ success: false, error: 'The real file is missing.' }, { status: 404 });
    }
    if (sha256(current) !== meta.originalHash) {
      return Response.json(
        {
          success: false,
          stale: true,
          error:
            'The real page changed while you were deciding — redo the preview to keep this design.',
        },
        { status: 409 },
      );
    }
    const stagedContent = fs.readFileSync(path.join(promoteDir(runId), 'staged.tsx'), 'utf-8');
    fs.writeFileSync(hostAbs, stagedContent, 'utf-8');

    // Archive the promoted variant file — nodes pointing at it fall back to
    // the real component, which now IS this design. Recoverable from trash.
    let variantTrashId: string | null = null;
    const variantFile = path.join(VARIANTS_DIR, meta.slot, `${meta.variantId}.tsx`);
    if (fs.existsSync(variantFile)) {
      try {
        variantTrashId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
        const trashDir = path.join(TRASH_DIR, `variant-${meta.slot}-${variantTrashId}`);
        fs.mkdirSync(trashDir, { recursive: true });
        fs.renameSync(variantFile, path.join(trashDir, `${meta.variantId}.tsx`));
      } catch {
        variantTrashId = null;
      }
    }
    writeMeta(runId, {
      ...meta,
      applied: { at: Date.now(), variantTrashId, stagedHash: sha256(stagedContent) },
      reverted: undefined,
    });
    return Response.json({ success: true, hostPath: meta.hostPath });
  }

  // ── revert ───────────────────────────────────────────────────────────────
  if (action === 'revert') {
    const runId = (body?.runId ?? '').trim();
    if (!RUN_ID_PATTERN.test(runId)) {
      return Response.json({ success: false, error: 'Invalid run' }, { status: 400 });
    }
    const meta = readMeta(runId);
    if (!meta?.applied || meta.reverted) {
      return Response.json({ success: false, error: 'Nothing to put back' }, { status: 404 });
    }
    const hostAbs = path.join(HOST_ROOT, meta.hostPath);
    let current: string;
    try {
      current = fs.readFileSync(hostAbs, 'utf-8');
    } catch {
      current = '';
    }
    // Don't destroy edits made AFTER the apply.
    if (sha256(current) !== meta.applied.stagedHash) {
      return Response.json(
        {
          success: false,
          error:
            'The file has changed since this design was kept — undoing now could lose newer work.',
        },
        { status: 409 },
      );
    }
    const originalContent = fs.readFileSync(path.join(promoteDir(runId), 'original.tsx'), 'utf-8');
    fs.writeFileSync(hostAbs, originalContent, 'utf-8');
    // Bring the variant file back so its nodes render the variant again.
    if (meta.applied.variantTrashId) {
      const trashDir = path.join(
        TRASH_DIR,
        `variant-${meta.slot}-${meta.applied.variantTrashId}`,
      );
      const trashed = path.join(trashDir, `${meta.variantId}.tsx`);
      try {
        if (fs.existsSync(trashed)) {
          fs.mkdirSync(path.join(VARIANTS_DIR, meta.slot), { recursive: true });
          fs.renameSync(trashed, path.join(VARIANTS_DIR, meta.slot, `${meta.variantId}.tsx`));
          fs.rmSync(trashDir, { recursive: true, force: true });
        }
      } catch {
        /* variant restore is best-effort; the source revert already happened */
      }
    }
    writeMeta(runId, { ...meta, reverted: { at: Date.now() } });
    return Response.json({ success: true, hostPath: meta.hostPath });
  }

  // ── stage (default) ──────────────────────────────────────────────────────
  const slotName = (body?.slot ?? '').trim();
  const variantId = (body?.variantId ?? '').trim();
  if (!VARIANT_ID_PATTERN.test(variantId)) {
    return Response.json({ success: false, error: 'Invalid variant' }, { status: 400 });
  }
  const slot = readSlotRecords().find((s) => s.slot === slotName);
  if (!slot) {
    return Response.json({ success: false, error: `Unknown section '${slotName}'` }, { status: 404 });
  }
  const variantFile = path.join(VARIANTS_DIR, slotName, `${variantId}.tsx`);
  if (!fs.existsSync(variantFile)) {
    return Response.json({ success: false, error: 'That design no longer exists.' }, { status: 404 });
  }
  const hostAbs = resolveHostFile(slot.moduleSuffix);
  if (!hostAbs) {
    return Response.json(
      { success: false, error: 'Could not find the real component file.' },
      { status: 404 },
    );
  }

  const providerId: ProviderId = body?.provider ?? 'cursor';
  let model: string;
  try {
    model = resolveAgentModel(providerId, body?.model);
  } catch {
    return Response.json({ success: false, error: `Unknown provider '${String(providerId)}'.` }, { status: 400 });
  }

  const variantSource = stripProvenanceHeader(fs.readFileSync(variantFile, 'utf-8'));
  const hostRel = path.relative(HOST_ROOT, hostAbs).split(path.sep).join('/');

  ensureTypecheckWarm();
  const run = createRun({
    kind: 'promote',
    slot: slotName,
    prompt: `keep design "${variantId}"`,
    provider: providerId,
    model,
    count: 1,
    baseVariantId: variantId,
  });
  const meta: PromoteMeta = {
    slot: slotName,
    slotLabel: slot.label ?? slotName,
    variantId,
    hostPath: hostRel,
    originalHash: '', // set at stage time inside the executor
  };
  fs.mkdirSync(promoteDir(run.runId), { recursive: true });
  writeMeta(run.runId, meta);
  enqueueRun(run.runId, () =>
    executePromoteRun(run.runId, meta, providerId, model, variantSource, slot.export),
  );

  return Response.json(
    { success: true, runId: run.runId, queuePosition: queuePosition(run.runId) },
    { status: 202 },
  );
}
