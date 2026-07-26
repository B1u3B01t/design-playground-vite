
import fs from 'fs';
import path from 'path';
import type { ProviderId } from '../lib/providers';
import { spawnAgent, getProviderNotFoundMessage, resolveAgentModel } from '../lib/providers';
import { resolvePlaygroundDir } from '../lib/resolve-playground-dir';
import { guardMutatingRoute, guardDevOnlyRoute } from '../lib/api-guard';
import {
  createRun,
  updateRun,
  finishRun,
  getRun,
  listRuns,
  queuePosition,
  enqueueRun,
  type VariantRun,
} from './variant-runs';
import { ensureTypecheckWarm, validateVariantFile } from './variant-validate';
import {
  withProvenanceHeader,
  parseProvenanceHeader,
  stripProvenanceHeader,
} from '../lib/variant-provenance';
import { getStylingConstraint, getComponentReuseNudge } from '../prompts/shared-sections';
import { collectHostThemeTokens } from '../plugin/host-theme';

/**
 * Section-variant generation for the playground's "spawn variant nodes" flow.
 *
 * Variants live in `playground/variants/<slot>/<id>.tsx` (default-export a
 * component with the swappable component's props). This route lets the agent
 * WRITE those files, so "give me variations of the discover section" turns into
 * new variant files → nodes on the canvas.
 *
 * Runs are ASYNC (see server/variant-runs.ts): POST enqueues and returns 202
 * with a runId immediately; a per-slot queue worker spawns the agent, restores
 * any pre-existing variant the agent clobbered, VALIDATES every created file
 * (parse → imports → types, see server/variant-validate.ts), retries failures
 * once with the error text, quarantines what still fails, and stamps survivors
 * with a provenance header. Clients poll `?action=run&runId=`.
 *
 * GET                      → { slots, variants, meta } (meta = provenance per id)
 * GET ?action=runs         → recent run records, newest first
 * GET ?action=run&runId=X  → one run record + a log tail
 * POST { slot, prompt?, count?, provider?, model? } → 202 { runId, queuePosition }
 * POST { restoreTrashId }  → undo a DELETE (works mid-run)
 * DELETE { slot, id }      → soft-delete one variant file (canvas node removed)
 */

const VARIANTS_DIR = path.join(resolvePlaygroundDir(), 'variants');
const SLOTS_FILE = path.join(VARIANTS_DIR, 'slots.json');
const SLOT_PATTERN = /^[a-z][a-z0-9-]{0,39}$/;
/** Variant ids are bare basenames — no separators, no dots, so no traversal. */
const VARIANT_ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9-_]{0,63}$/;
const MAX_COUNT = 6;
const GENERATION_TIMEOUT_MS = 10 * 60 * 1000;

interface VariantSlot {
  slot: string;
  moduleSuffix: string;
  export: string;
  /** Full import specifier for the agent prompt, when known (e.g. '@/...'). */
  module?: string;
  /** The swappable component's exact root sizing className, embedded in the
   * prompt so variants preserve the layout contract without reading the file. */
  rootClassName?: string;
  /** Props + data-shape summary embedded in the prompt so the agent can
   * REIMPLEMENT the component's layout without reverse-engineering the source. */
  dataHint?: string;
  /** Human name for UI copy ("Discovery panel"). */
  label?: string;
  /** Prop names the component consumes — drives the props-coverage rule. */
  props?: string[];
  /** Measured width (px) of the component's pane at pick time — grounds the
   * container-size guidance in the prompt. */
  rootWidth?: number;
}

const TEMP_DIR = path.join(process.cwd(), '.playground-temp');
const MAX_CAPTURE = 8000;
/** Soft-deleted variants live here as `variant-<slot>-<trashId>/<id>.tsx`. */
const TRASH_DIR = path.join(TEMP_DIR, 'trash');
const TRASH_PREFIX = 'variant-';
const TRASH_ID_PATTERN = /^\d{10,}-[a-z0-9]{4,12}$/;

/**
 * Undo a variant DELETE: move every file in that trash batch back into its slot
 * dir. The slot is recovered from the batch dir name, so one trashId restores
 * exactly what that delete removed. Returns the restored ids.
 */
function restoreVariantTrash(trashId: string): string[] {
  if (!TRASH_ID_PATTERN.test(trashId)) return [];
  let batches: string[];
  try {
    batches = fs.readdirSync(TRASH_DIR);
  } catch {
    return [];
  }
  const restored: string[] = [];
  for (const name of batches) {
    if (!name.startsWith(TRASH_PREFIX) || !name.endsWith(`-${trashId}`)) continue;
    const slot = name.slice(TRASH_PREFIX.length, name.length - trashId.length - 1);
    if (!SLOT_PATTERN.test(slot)) continue;

    const batchDir = path.join(TRASH_DIR, name);
    const destDir = path.join(VARIANTS_DIR, slot);
    fs.mkdirSync(destDir, { recursive: true });
    for (const file of fs.readdirSync(batchDir)) {
      if (!file.endsWith('.tsx')) continue;
      const src = path.join(batchDir, file);
      const dest = path.join(destDir, file);
      try {
        fs.renameSync(src, dest);
      } catch {
        fs.copyFileSync(src, dest);
        fs.unlinkSync(src);
      }
      restored.push(file.replace(/\.tsx$/, ''));
    }
    fs.rmSync(batchDir, { recursive: true, force: true });
  }
  return restored;
}

function readSlots(): VariantSlot[] {
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(SLOTS_FILE, 'utf-8'));
    return Array.isArray(parsed)
      ? (parsed.filter(
          (s) =>
            s &&
            typeof (s as VariantSlot).slot === 'string' &&
            typeof (s as VariantSlot).moduleSuffix === 'string' &&
            typeof (s as VariantSlot).export === 'string',
        ) as VariantSlot[])
      : [];
  } catch {
    return [];
  }
}

/** { slot: [id, ...] } from the variant files on disk. */
function listVariants(): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  let slotDirs: fs.Dirent[];
  try {
    slotDirs = fs.readdirSync(VARIANTS_DIR, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const dir of slotDirs) {
    if (!dir.isDirectory()) continue;
    const ids: string[] = [];
    for (const f of fs.readdirSync(path.join(VARIANTS_DIR, dir.name))) {
      if (f.endsWith('.tsx')) ids.push(f.slice(0, -4));
    }
    if (ids.length) out[dir.name] = ids.sort();
  }
  return out;
}

/** Last `bytes` of a run's log file — enough context to debug without shipping MBs. */
function readLogTail(logFile: string, bytes = 4096): string {
  try {
    const content = fs.readFileSync(logFile, 'utf-8');
    return content.length > bytes ? content.slice(-bytes) : content;
  } catch {
    return '';
  }
}

export async function GET(req: Request): Promise<Response> {
  const blocked = guardDevOnlyRoute(req);
  if (blocked) return blocked;

  const url = new URL(req.url);
  const action = url.searchParams.get('action');

  if (action === 'runs') {
    return Response.json({ success: true, runs: listRuns(50) });
  }
  if (action === 'run') {
    const runId = (url.searchParams.get('runId') ?? '').trim();
    const run = runId ? getRun(runId) : null;
    if (!run) {
      return Response.json({ success: false, error: 'Unknown run' }, { status: 404 });
    }
    return Response.json({ success: true, run, logTail: readLogTail(run.logFile) });
  }

  // Bare GET: `slots` = declared swappable sections (drives the chat-bar
  // selector and the on-node spawner); `variants` = files per slot; `meta` =
  // provenance headers per id (null for files predating provenance).
  const variants = listVariants();
  const meta: Record<string, Record<string, unknown>> = {};
  for (const [slotName, ids] of Object.entries(variants)) {
    meta[slotName] = {};
    for (const id of ids) {
      try {
        const content = fs.readFileSync(path.join(VARIANTS_DIR, slotName, `${id}.tsx`), 'utf-8');
        meta[slotName][id] = parseProvenanceHeader(content);
      } catch {
        meta[slotName][id] = null;
      }
    }
  }
  const slotRecords = readSlots();
  return Response.json({
    success: true,
    slots: slotRecords.map((s) => s.slot),
    labels: Object.fromEntries(slotRecords.map((s) => [s.slot, s.label ?? s.slot])),
    variants,
    meta,
  });
}

function buildVariantPrompt(
  slot: VariantSlot,
  variantsRelDir: string,
  count: number,
  userPrompt: string,
  existingIds: string[],
): string {
  const moduleRef = slot.module ?? `@/${slot.moduleSuffix}`;
  // Known ⇒ embed it so the agent needn't read the (large) source to preserve
  // the layout contract; unknown ⇒ tell it to copy the real root className.
  const rootClass = slot.rootClassName;
  const rootClassLine = rootClass
    ? `Use this EXACT root className (the component's own sizing contract) plus your extra classes: "${rootClass}".`
    : `First open "${moduleRef}" and copy ${slot.export}'s outer element sizing className (e.g. "flex h-full min-h-0 w-full min-w-0 flex-col") onto your root.`;
  const exampleClass = rootClass ?? 'flex h-full min-h-0 w-full min-w-0 flex-col';
  const dataHintLine = slot.dataHint
    ? `DATA CONTRACT (what the props carry — build your layout from this):\n${slot.dataHint}`
    : `Open "${moduleRef}" and read ${slot.export}'s Props type + the data it renders, so your reimplementation consumes the same props.`;
  const paneWidth = slot.rootWidth && slot.rootWidth > 100 ? Math.round(slot.rootWidth) : 750;
  // Server-side prompt build: the browser-injected __PG_HOST_THEME__ global is
  // absent here, so scan the host theme directly — the constraint then names
  // the host's REAL tokens instead of the generic shadcn vocabulary.
  const hostTheme = collectHostThemeTokens(process.cwd(), path.dirname(VARIANTS_DIR));
  const headerText = slot.label ?? slot.export;

  return [
    `TASK: create EXACTLY ${count} new React file(s) NOW under "${variantsRelDir}/".`,
    `Each is a STRUCTURAL variation of "${slot.export}" (from "${moduleRef}") — a genuinely`,
    `different LAYOUT of the same data, not a restyle.`,
    `Variation direction: ${userPrompt || 'give each a clearly different structure (e.g. card grid, dense table, kanban-by-status, split master/detail, gallery)'}.`,
    ``,
    `THE KEY IDEA — REIMPLEMENT, DON'T WRAP:`,
    `- Do NOT render <${slot.export} .../> and decorate it. It is opaque and fills the box,`,
    `  so wrapping it can only tint/ring the frame — the layout never changes. That is the`,
    `  failure mode; avoid it entirely.`,
    `- Instead, WRITE YOUR OWN component that takes the SAME props and renders the data with`,
    `  a different structure. The plugin swaps your component in for the real one per iframe,`,
    `  so the page shows your layout in real context.`,
    ``,
    dataHintLine,
    ``,
    `TEMPLATE for EACH file (keep the props signature; change the LAYOUT):`,
    ``,
    `// ${variantsRelDir}/<kebab-name>.tsx`,
    `import type { ComponentProps } from 'react';`,
    `import { ${slot.export} } from '${moduleRef}';`,
    ``,
    `type Props = ComponentProps<typeof ${slot.export}>;`,
    ``,
    `export default function <PascalName>({ snapshot, onToggleShortlist }: Props) {`,
    `  const results = snapshot?.results ?? [];`,
    `  return (`,
    `    <div className="@container ${exampleClass} bg-background">`,
    `      <header className="border-b px-5 py-4 text-sm font-semibold text-foreground">${headerText}</header>`,
    `      <div className="min-h-0 flex-1 overflow-y-auto p-4">`,
    `        {/* YOUR distinct layout of \`results\` — e.g. grid-cols-1 @md:grid-cols-2 @xl:grid-cols-3 */}`,
    `      </div>`,
    `    </div>`,
    `  );`,
    `}`,
    ``,
    `SIZING CONTEXT (critical — read carefully):`,
    `- This component renders inside a ~${paneWidth}px pane of a MUCH wider window (~1470px).`,
    `- Therefore viewport breakpoints (sm:/md:/lg:/xl:) LIE here: "lg:grid-cols-4" would fire`,
    `  from the window width and cram 4 columns into ${paneWidth}px. NEVER use them.`,
    `- Use CONTAINER variants instead: keep "@container" on the root (as in the template) and`,
    `  write @sm:/@md:/@lg:/@xl: for responsive styling — they react to the pane, not the window.`,
    `- Design for ${paneWidth}px first; container variants handle wider/narrower panes.`,
    ``,
    `LAYOUT CONTRACT (do not break it):`,
    `- ${rootClassLine}`,
    `- The root fills a flex/grid cell; keep h-full / min-h-0 / min-w-0 / w-full so it shrinks`,
    `  and scrolls. Put the scrolling list in an inner "min-h-0 flex-1 overflow-y-auto" region.`,
    `- ${getStylingConstraint('tailwind', hostTheme)}`,
    `- ${getComponentReuseNudge()}`,
    ``,
    `RULES:`,
    `- Create the files now — do not just describe them.`,
    `- Each file MUST render a visibly different STRUCTURE from the others and from the stock`,
    `  vertical row list (e.g. #1 card grid, #2 dense ranked table, #3 gallery/kanban).`,
    ...(existingIds.length > 0
      ? [
          `- ALREADY BUILT for this slot (previous runs): ${existingIds.join(', ')}.`,
          `  Every new file must ALSO differ structurally from ALL of these — do not recreate`,
          `  their archetypes under new names; explore layouts this slot has not tried yet.`,
        ]
      : []),
    `- Handle empty results gracefully; guard optional fields (many creators lack avatars).`,
    `- Unique descriptive kebab-case filenames; unique PascalCase component names.`,
    `- Write ONLY new .tsx files under "${variantsRelDir}/". Modify NO other file, no routes,`,
    `  and do not change "${moduleRef}".`,
    `- Each file must be self-contained and TypeScript-valid.`,
  ].join('\n');
}

/**
 * Refine prompt: the user liked ONE design and wants it adjusted. New files
 * only (`<base>-r<k>.tsx`) — editing the base in place would be undone by the
 * additive-run snapshot guard, and keeping the base preserves the trail.
 */
function buildRefinePrompt(
  slot: VariantSlot,
  variantsRelDir: string,
  count: number,
  userPrompt: string,
  baseId: string,
  baseSource: string,
): string {
  const paneWidth = slot.rootWidth && slot.rootWidth > 100 ? Math.round(slot.rootWidth) : 750;
  return [
    `TASK: create EXACTLY ${count} NEW React file(s) NOW under "${variantsRelDir}/",`,
    `named "${baseId}-r1.tsx"${count > 1 ? `, "${baseId}-r2.tsx", …` : ''} (if a name is taken, use the next number).`,
    ``,
    `The user LIKES the design below and wants it adjusted — keep its overall structure`,
    `and character; apply only this change:`,
    `${userPrompt || 'polish spacing and hierarchy'}`,
    ``,
    `BASE DESIGN (from "${variantsRelDir}/${baseId}.tsx"):`,
    '',
    '```tsx',
    baseSource,
    '```',
    ``,
    `RULES:`,
    `- Do NOT edit "${baseId}.tsx" — write NEW file(s) only, nothing else.`,
    `- Same props signature as the base; keep its imports working.`,
    `- This renders in a ~${paneWidth}px pane inside a wider window: keep "@container" on the`,
    `  root and use container variants (@sm:/@md:/@lg:), NEVER viewport breakpoints (sm:/md:).`,
    `- Each file self-contained and TypeScript-valid.`,
  ].join('\n');
}

/** Variant .tsx basenames (no extension) currently in a slot dir. */
function readVariantFiles(slotDir: string): Set<string> {
  try {
    return new Set(fs.readdirSync(slotDir).filter((f) => f.endsWith('.tsx')));
  } catch {
    return new Set();
  }
}

/**
 * Snapshot every existing variant's contents before a generation run.
 *
 * Generation is contractually ADDITIVE ("write ONLY new .tsx files"), but agents
 * have been observed deleting/rewriting the previous batch anyway — which
 * silently reverts every spawned node still pointing at those ids (a missing
 * variant falls back to the real component). Snapshot + restore makes the
 * contract enforced rather than merely requested.
 */
function snapshotVariants(slotDir: string): Map<string, string> {
  const snapshot = new Map<string, string>();
  try {
    for (const file of fs.readdirSync(slotDir)) {
      if (!file.endsWith('.tsx')) continue;
      try {
        snapshot.set(file, fs.readFileSync(path.join(slotDir, file), 'utf-8'));
      } catch {
        /* unreadable — skip rather than fail the run */
      }
    }
  } catch {
    /* no dir yet */
  }
  return snapshot;
}

/**
 * Put back any pre-existing variant the agent deleted or rewrote. Returns the
 * ids it had to rescue, so the caller can surface the contract violation.
 */
function restoreSnapshot(slotDir: string, snapshot: Map<string, string>): string[] {
  const rescued: string[] = [];
  for (const [file, content] of snapshot) {
    const filePath = path.join(slotDir, file);
    let current: string | null = null;
    try {
      current = fs.readFileSync(filePath, 'utf-8');
    } catch {
      current = null; // deleted
    }
    if (current === content) continue;
    try {
      fs.mkdirSync(slotDir, { recursive: true });
      fs.writeFileSync(filePath, content, 'utf-8');
      rescued.push(file.replace(/\.tsx$/, ''));
    } catch {
      /* best-effort */
    }
  }
  return rescued;
}

function writeGenLog(slot: string, content: string): void {
  try {
    fs.mkdirSync(TEMP_DIR, { recursive: true });
    // The slot reaches here unvalidated on the reject paths — keep it filename-safe.
    const safeSlot = (slot || 'unknown').replace(/[^a-zA-Z0-9-]/g, '_').slice(0, 40);
    fs.writeFileSync(
      path.join(TEMP_DIR, `variant-gen-${safeSlot}-${Date.now()}.txt`),
      content,
      'utf-8',
    );
  } catch {
    /* best-effort */
  }
}

/**
 * Log a request REJECTED before the agent ever spawned (bad slot, busy lock,
 * spawn failure). Without this these paths returned an error to the toast and
 * left no trace on disk, so a failed run looked identical to no run at all.
 */
function logGenRejected(slot: string, reason: string): void {
  writeGenLog(slot, `REJECTED (no agent spawned)\nreason: ${reason}\nslot: ${slot || '(empty)'}`);
}

/** Append to a run's log file (created lazily; every stage logs here). */
function appendRunLog(run: VariantRun, content: string): void {
  try {
    fs.mkdirSync(TEMP_DIR, { recursive: true });
    fs.appendFileSync(run.logFile, content.endsWith('\n') ? content : `${content}\n`, 'utf-8');
  } catch {
    /* best-effort */
  }
}

/** Timeout for the single fix-it retry attempt (shorter — it's targeted edits). */
const RETRY_TIMEOUT_MS = 5 * 60 * 1000;

interface AttemptResult {
  code: number | null;
  timedOut: boolean;
  stdout: string;
  stderr: string;
}

/**
 * Spawn one agent attempt and wait for it. Records the child PID on the run so
 * the wall-clock guard (variant-runs.ts) and orphan cleanup can kill it.
 * Rejects on spawn failure; resolves with the exit snapshot otherwise.
 */
function spawnAttempt(
  runId: string,
  providerId: ProviderId,
  model: string,
  prompt: string,
  timeoutMs: number,
): Promise<AttemptResult> {
  return new Promise((resolve, reject) => {
    let child: ReturnType<typeof spawnAgent>;
    try {
      child = spawnAgent(providerId, { model }, process.cwd());
    } catch (err) {
      reject(err instanceof Error ? err : new Error('Failed to spawn agent'));
      return;
    }
    updateRun(runId, { childPid: child.pid ?? null });

    let stdout = '';
    let stderr = '';
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        child.kill('SIGTERM');
      } catch {
        /* already gone */
      }
    }, timeoutMs);

    child.stdout?.on('data', (d: Buffer) => {
      if (stdout.length < MAX_CAPTURE) stdout += d.toString();
    });
    child.stderr?.on('data', (d: Buffer) => {
      if (stderr.length < MAX_CAPTURE) stderr += d.toString();
    });
    child.stdin?.write(prompt);
    child.stdin?.end();

    child.on('error', (error) => {
      clearTimeout(timer);
      updateRun(runId, { childPid: null });
      const message = error.message.includes('ENOENT')
        ? getProviderNotFoundMessage(providerId)
        : error.message;
      reject(new Error(message));
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      updateRun(runId, { childPid: null });
      resolve({ code, timedOut, stdout, stderr });
    });
  });
}

/** The retry prompt: exact per-file errors, fix in place, touch nothing else. */
function buildFixPrompt(variantsRelDir: string, failures: Map<string, string[]>): string {
  const sections = [...failures].map(
    ([id, errs]) => `FILE: ${variantsRelDir}/${id}.tsx\n${errs.map((e) => `- ${e}`).join('\n')}`,
  );
  return [
    `You just created variant files, but some have errors. Fix them IN PLACE now.`,
    `Edit ONLY the files listed below. Do not create new files, do not rename anything,`,
    `and do not touch any other file.`,
    ``,
    sections.join('\n\n'),
    ``,
    `Open each file, fix every listed error, keep the design intent unchanged, and save.`,
  ].join('\n');
}

/**
 * The whole lifecycle of one generation run, executed by the queue worker:
 * generate → restore clobbered pre-existing files → validate → retry once →
 * quarantine still-broken files → stamp provenance → settle the run.
 */
async function executeGenerateRun(
  runId: string,
  slot: VariantSlot,
  providerId: ProviderId,
  model: string,
  count: number,
  userPrompt: string,
): Promise<void> {
  const run = getRun(runId);
  if (!run) return;

  const slotDir = path.join(VARIANTS_DIR, slot.slot);
  fs.mkdirSync(slotDir, { recursive: true });
  const variantsRelDir = path.relative(process.cwd(), slotDir).split(path.sep).join('/');
  // Refine runs carry the base design's source; the base must still exist.
  let prompt: string;
  if (run.baseVariantId) {
    let baseSource: string;
    try {
      baseSource = stripProvenanceHeader(
        fs.readFileSync(path.join(slotDir, `${run.baseVariantId}.tsx`), 'utf-8'),
      );
    } catch {
      finishRun(runId, 'failed', {
        error: 'That design no longer exists — pick another version to improve.',
      });
      return;
    }
    prompt = buildRefinePrompt(slot, variantsRelDir, count, userPrompt, run.baseVariantId, baseSource);
  } else {
    const existingIds = [...readVariantFiles(slotDir)].map((f) => f.replace(/\.tsx$/, '')).sort();
    prompt = buildVariantPrompt(slot, variantsRelDir, count, userPrompt, existingIds);
  }
  const log = (text: string) => {
    const live = getRun(runId);
    if (live) appendRunLog(live, text);
  };

  updateRun(runId, { status: 'generating', startedAt: Date.now() });
  const before = readVariantFiles(slotDir);
  // Generation must be purely additive — keep the bytes so we can undo any
  // delete/rewrite the agent performs on the existing batch.
  const snapshot = snapshotVariants(slotDir);
  const rescuedAll = new Set<string>();
  const diffCreated = () =>
    [...readVariantFiles(slotDir)]
      .filter((f) => !before.has(f))
      .map((f) => f.replace(/\.tsx$/, ''))
      .sort();

  log(
    `=== RUN ${runId} · slot=${slot.slot} · provider=${providerId} · model=${model} · count=${count} ===`,
  );
  log(`=== PROMPT ===\n${prompt}`);

  // ── Attempt 1 ─────────────────────────────────────────────────────────────
  const attempt1 = await spawnAttempt(runId, providerId, model, prompt, GENERATION_TIMEOUT_MS);
  for (const id of restoreSnapshot(slotDir, snapshot)) rescuedAll.add(id);
  log(
    `=== ATTEMPT 1 exit=${attempt1.code} timedOut=${attempt1.timedOut} ===\n` +
      `=== STDOUT ===\n${attempt1.stdout}\n=== STDERR ===\n${attempt1.stderr}`,
  );

  const rescuedIds = () => [...rescuedAll].sort();
  if (attempt1.timedOut) {
    finishRun(runId, 'failed', {
      rescuedIds: rescuedIds(),
      error: 'This took too long and was stopped. Try again.',
    });
    return;
  }
  if (attempt1.code !== 0) {
    const tail = (attempt1.stderr || attempt1.stdout).slice(-500).trim();
    finishRun(runId, 'failed', {
      rescuedIds: rescuedIds(),
      createdIds: [],
      error: `The design assistant hit a problem. ${tail ? `Details: ${tail}` : ''}`.trim(),
    });
    return;
  }

  let created = diffCreated();
  if (created.length === 0) {
    finishRun(runId, 'failed', {
      rescuedIds: rescuedIds(),
      error:
        "The assistant finished but didn't produce any designs. Try again with a more specific request.",
    });
    return;
  }

  // ── Validate ──────────────────────────────────────────────────────────────
  updateRun(runId, { status: 'validating' });
  const passed = new Set<string>();
  const failures = new Map<string, string[]>();
  const warningsAll: string[] = [];
  const validate = async (id: string, finalPass: boolean) => {
    const result = await validateVariantFile(
      path.join(slotDir, `${id}.tsx`),
      `/playground/variants/${slot.slot}/${id}.tsx`,
      { slot: slot.slot, id, slotProps: slot.props },
    );
    warningsAll.push(...result.warnings.map((w) => `${id}: ${w}`));
    // Soft failures (style rules like viewport breakpoints) block on the first
    // pass so the retry fixes them; on the final pass a working design ships
    // with them downgraded to warnings.
    const blocking = finalPass ? result.errors : [...result.errors, ...result.softErrors];
    if (blocking.length > 0) {
      failures.set(id, blocking);
    } else {
      if (finalPass && result.softErrors.length > 0) {
        warningsAll.push(...result.softErrors.map((w) => `${id}: ${w}`));
      }
      passed.add(id);
    }
  };
  for (const id of created) await validate(id, false);
  log(
    `=== VALIDATION ===\npassed: [${[...passed].join(', ')}]\n` +
      [...failures].map(([id, errs]) => `FAILED ${id}:\n  ${errs.join('\n  ')}`).join('\n'),
  );

  // ── Retry once with the exact errors ─────────────────────────────────────
  if (failures.size > 0) {
    updateRun(runId, { status: 'retrying' });
    const fixPrompt = buildFixPrompt(variantsRelDir, failures);
    log(`=== FIX PROMPT ===\n${fixPrompt}`);
    try {
      const attempt2 = await spawnAttempt(runId, providerId, model, fixPrompt, RETRY_TIMEOUT_MS);
      log(
        `=== ATTEMPT 2 exit=${attempt2.code} timedOut=${attempt2.timedOut} ===\n` +
          `=== STDOUT ===\n${attempt2.stdout}\n=== STDERR ===\n${attempt2.stderr}`,
      );
    } catch (err) {
      log(`=== ATTEMPT 2 SPAWN FAILED: ${err instanceof Error ? err.message : String(err)} ===`);
    }
    for (const id of restoreSnapshot(slotDir, snapshot)) rescuedAll.add(id);

    // The retry may (against instructions) add files — fold them in so nothing
    // unvalidated ever reaches the canvas.
    created = diffCreated();
    updateRun(runId, { status: 'validating' });
    failures.clear();
    for (const id of created) {
      if (!passed.has(id)) await validate(id, true);
    }
    log(
      `=== RE-VALIDATION ===\npassed: [${[...passed].join(', ')}]\n` +
        [...failures].map(([id, errs]) => `STILL FAILING ${id}:\n  ${errs.join('\n  ')}`).join('\n'),
    );
  }

  // ── Quarantine still-broken files (recoverable via trash restore) ─────────
  const failedIds = [...failures.keys()].sort();
  let quarantineTrashId: string | undefined;
  if (failedIds.length > 0) {
    quarantineTrashId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const trashDir = path.join(TRASH_DIR, `${TRASH_PREFIX}${slot.slot}-${quarantineTrashId}`);
    try {
      fs.mkdirSync(trashDir, { recursive: true });
      for (const id of failedIds) {
        const src = path.join(slotDir, `${id}.tsx`);
        const dest = path.join(trashDir, `${id}.tsx`);
        try {
          fs.renameSync(src, dest);
        } catch {
          try {
            fs.copyFileSync(src, dest);
            fs.unlinkSync(src);
          } catch {
            /* already gone */
          }
        }
      }
      log(`=== QUARANTINED [${failedIds.join(', ')}] → trash ${quarantineTrashId} ===`);
    } catch {
      /* trash unavailable — files stay put; survivors logic below still holds */
    }
  }

  // ── Provenance on survivors, then settle ─────────────────────────────────
  const survivors = created.filter((id) => passed.has(id)).sort();
  const createdISO = new Date().toISOString();
  for (const id of survivors) {
    const filePath = path.join(slotDir, `${id}.tsx`);
    // This file's own warnings ride in the header so node badges can show them
    // without a run lookup (warningsAll entries are "<id>: <message>").
    const fileWarnings = warningsAll
      .filter((w) => w.startsWith(`${id}: `))
      .map((w) => w.slice(id.length + 2));
    try {
      const content = fs.readFileSync(filePath, 'utf-8');
      fs.writeFileSync(
        filePath,
        withProvenanceHeader(content, {
          slot: slot.slot,
          runId,
          provider: providerId,
          model,
          created: createdISO,
          base: run.baseVariantId,
          prompt: userPrompt,
          warnings: fileWarnings,
        }),
        'utf-8',
      );
    } catch {
      /* header is metadata — never fail the run over it */
    }
  }

  if (survivors.length === 0) {
    finishRun(runId, 'failed', {
      failedIds,
      rescuedIds: rescuedIds(),
      warnings: warningsAll,
      quarantineTrashId,
      error:
        'The new designs had problems that could not be fixed automatically. They were set aside — try again, maybe with a different request.',
    });
    return;
  }
  finishRun(runId, 'done', {
    createdIds: survivors,
    failedIds,
    rescuedIds: rescuedIds(),
    warnings: warningsAll,
    quarantineTrashId,
  });
}

export async function POST(req: Request): Promise<Response> {
  const blocked = guardMutatingRoute(req);
  if (blocked) return blocked;

  const body = (await req.json().catch(() => null)) as {
    slot?: string;
    prompt?: string;
    count?: number;
    provider?: ProviderId;
    model?: string;
    /** Refine: adjust THIS existing design (new files, base untouched). */
    baseVariantId?: string;
    /** Canvas node the run started from — echoed on the run record so a
     * reloaded tab can re-spawn nodes for runs that finished while it was away. */
    sourceNodeId?: string;
    /** Undo a DELETE: move that trash batch's files back into their slot. */
    restoreTrashId?: string;
  } | null;

  // Restore branch first — it's cheap and must work even mid-generation.
  if (body?.restoreTrashId) {
    const restored = restoreVariantTrash(body.restoreTrashId.trim());
    return Response.json({ success: true, restored, variants: listVariants() });
  }

  const slotName = (body?.slot ?? '').trim();
  if (!slotName || !SLOT_PATTERN.test(slotName)) {
    logGenRejected(slotName, 'invalid slot (400)');
    return Response.json({ success: false, error: 'Invalid slot' }, { status: 400 });
  }
  const slot = readSlots().find((s) => s.slot === slotName);
  if (!slot) {
    logGenRejected(slotName, `unknown slot — not declared in slots.json (404)`);
    return Response.json({ success: false, error: `Unknown slot '${slotName}'` }, { status: 404 });
  }

  const baseVariantId = (body?.baseVariantId ?? '').trim() || undefined;
  if (baseVariantId) {
    if (!VARIANT_ID_PATTERN.test(baseVariantId)) {
      return Response.json({ success: false, error: 'Invalid base design' }, { status: 400 });
    }
    if (!fs.existsSync(path.join(VARIANTS_DIR, slotName, `${baseVariantId}.tsx`))) {
      return Response.json(
        { success: false, error: 'That design no longer exists.' },
        { status: 404 },
      );
    }
  }
  // Refining one design defaults to one improved version; fresh batches to 3.
  const count = Math.min(Math.max(Math.floor(body?.count ?? (baseVariantId ? 1 : 3)), 1), MAX_COUNT);
  const providerId: ProviderId = body?.provider ?? 'cursor';
  // resolveAgentModel THROWS on unknown providers — surface clean JSON, not a
  // Vite error page.
  let model: string;
  try {
    model = resolveAgentModel(providerId, body?.model);
  } catch {
    logGenRejected(slotName, `unknown provider '${String(providerId)}' (400)`);
    return Response.json(
      { success: false, error: `Unknown provider '${String(providerId)}'.` },
      { status: 400 },
    );
  }
  const userPrompt = (body?.prompt ?? '').trim();

  // Start building the typecheck program NOW — it overlaps the agent run, so
  // per-file diagnostics cost seconds by the time files exist.
  ensureTypecheckWarm();

  const run = createRun({
    kind: baseVariantId ? 'refine' : 'generate',
    slot: slotName,
    prompt: userPrompt,
    provider: providerId,
    model,
    count,
    baseVariantId,
    sourceNodeId: typeof body?.sourceNodeId === 'string' ? body.sourceNodeId.slice(0, 200) : undefined,
  });
  enqueueRun(run.runId, () =>
    executeGenerateRun(run.runId, slot, providerId, model, count, userPrompt),
  );

  return Response.json(
    {
      success: true,
      runId: run.runId,
      status: 'queued',
      queuePosition: queuePosition(run.runId),
    },
    { status: 202 },
  );
}

/**
 * Soft-delete one variant file — called when the last canvas node pointing at it
 * is removed. Moves the file into a timestamped trash batch (same idea as the
 * iterations route) rather than unlinking, so a mis-fired delete is recoverable
 * from `.playground-temp/trash/<trashId>/`.
 */
export async function DELETE(req: Request): Promise<Response> {
  const blocked = guardMutatingRoute(req);
  if (blocked) return blocked;

  const body = (await req.json().catch(() => null)) as { slot?: string; id?: string } | null;
  const slotName = (body?.slot ?? '').trim();
  const id = (body?.id ?? '').trim();

  if (!SLOT_PATTERN.test(slotName)) {
    return Response.json({ success: false, error: 'Invalid slot' }, { status: 400 });
  }
  if (!VARIANT_ID_PATTERN.test(id)) {
    return Response.json({ success: false, error: 'Invalid variant id' }, { status: 400 });
  }
  // Only slots the manifest actually declares can be touched.
  if (!readSlots().some((s) => s.slot === slotName)) {
    return Response.json({ success: false, error: `Unknown slot '${slotName}'` }, { status: 404 });
  }

  const slotDir = path.join(VARIANTS_DIR, slotName);
  const filePath = path.join(slotDir, `${id}.tsx`);
  // Belt-and-braces confinement: the resolved path must sit inside the slot dir
  // even if the patterns above are ever loosened.
  const resolved = path.resolve(filePath);
  if (!resolved.startsWith(path.resolve(slotDir) + path.sep)) {
    return Response.json({ success: false, error: 'Path outside variants dir' }, { status: 400 });
  }
  if (!fs.existsSync(resolved)) {
    // Already gone — treat as success so a double-delete isn't an error.
    return Response.json({ success: true, slot: slotName, deleted: null, variants: listVariants() });
  }

  try {
    const trashId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const trashDir = path.join(TRASH_DIR, `${TRASH_PREFIX}${slotName}-${trashId}`);
    fs.mkdirSync(trashDir, { recursive: true });
    const dest = path.join(trashDir, path.basename(resolved));
    try {
      fs.renameSync(resolved, dest);
    } catch {
      // Cross-volume fallback.
      fs.copyFileSync(resolved, dest);
      fs.unlinkSync(resolved);
    }
    return Response.json({
      success: true,
      slot: slotName,
      deleted: id,
      trashId,
      variants: listVariants(),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Failed to delete variant';
    return Response.json({ success: false, error: message }, { status: 500 });
  }
}
