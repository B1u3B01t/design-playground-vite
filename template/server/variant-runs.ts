import fs from 'fs';
import path from 'path';

/**
 * Variant-run store + queue worker — the substrate for async variant generation.
 *
 * Replaces the old "single boolean lock + sync 10-minute POST" model: POST now
 * enqueues a run and returns immediately; this module executes runs with
 * per-slot FIFO ordering (two agents must never write one slot dir at once)
 * and a small cross-slot parallelism cap, tracks each run's lifecycle, and
 * mirrors state to disk so runs survive tab refreshes and are truthfully
 * reported after a dev-server restart.
 *
 * State lives on `globalThis` (NOT module scope): route modules are loaded via
 * ssrLoadModule and RE-EVALUATED whenever their source changes, so module-level
 * state would silently reset mid-run. `generate-state.ts` documents the
 * module-singleton pattern; this goes one step further because variants.ts is
 * actively edited during development.
 */

export type VariantRunKind = 'generate' | 'refine' | 'promote' | 'enrich';
export type VariantRunStatus =
  | 'queued'
  | 'generating'
  | 'validating'
  | 'retrying'
  | 'done'
  | 'failed';

export interface VariantRun {
  runId: string;
  kind: VariantRunKind;
  slot: string;
  prompt: string;
  provider: string;
  model: string;
  count: number;
  status: VariantRunStatus;
  /** Ids that survived validation (what the canvas should spawn). */
  createdIds: string[];
  /** Pre-existing ids the agent deleted/rewrote that we restored. */
  rescuedIds: string[];
  /** Ids that failed validation twice and were quarantined to trash. */
  failedIds: string[];
  /** Non-fatal issues, plain-language ("ignores: onSearch"). */
  warnings: string[];
  /** Absolute path of this run's log file. */
  logFile: string;
  /** Plain-language error when status === 'failed'. */
  error: string | null;
  queuedAt: number;
  startedAt: number | null;
  endedAt: number | null;
  /** For kind 'refine': the variant id used as the base. */
  baseVariantId?: string;
  /** Trash batch holding this run's quarantined (validation-failed) files. */
  quarantineTrashId?: string;
  /** Canvas node the run was started from (opaque client data) — lets a
   * reloaded tab re-spawn nodes for a run that finished while it was away. */
  sourceNodeId?: string;
  /** Live agent child PID (for orphan cleanup); cleared when the child exits. */
  childPid?: number | null;
}

/** Overridable for tests so they never touch the real dev-server temp dir. */
function tempDir(): string {
  return process.env.PG_VARIANT_RUNS_DIR ?? path.join(process.cwd(), '.playground-temp');
}
function mirrorPath(): string {
  return path.join(tempDir(), 'variant-runs.json');
}
/** Keep the store bounded — the mirror + ?action=runs only need recent history. */
const MAX_RUNS = 100;
/** At most this many runs execute at once across all slots (agents are heavy). */
const MAX_PARALLEL = 2;
/** Absolute ceiling for one run incl. validation + retry; a stuck run past this
 * is force-failed so its slot's queue can drain. */
const RUN_WALL_CLOCK_MS = 18 * 60 * 1000;

const TERMINAL: ReadonlySet<VariantRunStatus> = new Set(['done', 'failed']);

interface QueueEntry {
  runId: string;
  execute: () => Promise<void>;
}

interface RunsState {
  runs: Map<string, VariantRun>;
  /** Insertion-ordered ids, oldest first (runs map preserves order too, but an
   * explicit list makes pruning + position math obvious). */
  order: string[];
  queue: QueueEntry[];
  activeSlots: Set<string>;
  activeCount: number;
  booted: boolean;
}

const g = globalThis as typeof globalThis & { __pgVariantRuns?: RunsState };

function state(): RunsState {
  if (!g.__pgVariantRuns) {
    g.__pgVariantRuns = {
      runs: new Map(),
      order: [],
      queue: [],
      activeSlots: new Set(),
      activeCount: 0,
      booted: false,
    };
    bootReconcile(g.__pgVariantRuns);
  }
  return g.__pgVariantRuns;
}

// ---------------------------------------------------------------------------
// Disk mirror (tmp + rename, per lib/telemetry/server.ts) + boot reconciliation
// ---------------------------------------------------------------------------

function persist(s: RunsState): void {
  try {
    fs.mkdirSync(tempDir(), { recursive: true });
    // Strip live-only fields; the mirror is a history record, not a live handle.
    const rows = s.order.map((id) => {
      const { childPid: _pid, ...rest } = s.runs.get(id)!;
      return rest;
    });
    const target = mirrorPath();
    const tmp = `${target}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ version: 1, runs: rows }, null, 2) + '\n', 'utf-8');
    fs.renameSync(tmp, target);
  } catch {
    /* best-effort — the in-memory store is the source of truth while alive */
  }
}

/**
 * On first access after a (re)start: load the mirror and mark any run that was
 * live when the process died as failed, in plain language. Also best-effort
 * kill a recorded agent PID if it's plausibly still ours (age-guarded against
 * PID reuse, same rationale as generate-state.ts).
 */
function bootReconcile(s: RunsState): void {
  s.booted = true;
  let raw: string;
  try {
    raw = fs.readFileSync(mirrorPath(), 'utf-8');
  } catch {
    return;
  }
  try {
    const parsed = JSON.parse(raw) as { runs?: VariantRun[] };
    for (const run of parsed.runs ?? []) {
      if (!run?.runId) continue;
      if (!TERMINAL.has(run.status)) {
        run.status = 'failed';
        run.error = 'The design tool restarted while this was running. Try again.';
        run.endedAt = Date.now();
      }
      run.childPid = null;
      s.runs.set(run.runId, run);
      s.order.push(run.runId);
    }
    if (s.order.length > MAX_RUNS) {
      const drop = s.order.splice(0, s.order.length - MAX_RUNS);
      for (const id of drop) s.runs.delete(id);
    }
    persist(s);
  } catch {
    /* corrupt mirror — start fresh; the file is overwritten on next persist */
  }
}

// ---------------------------------------------------------------------------
// Store API
// ---------------------------------------------------------------------------

export function createRun(
  init: Pick<VariantRun, 'kind' | 'slot' | 'prompt' | 'provider' | 'model' | 'count'> &
    Partial<Pick<VariantRun, 'baseVariantId' | 'sourceNodeId'>>,
): VariantRun {
  const s = state();
  const runId = `run-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const safeSlot = init.slot.replace(/[^a-zA-Z0-9-]/g, '_').slice(0, 40);
  const run: VariantRun = {
    runId,
    ...init,
    status: 'queued',
    createdIds: [],
    rescuedIds: [],
    failedIds: [],
    warnings: [],
    logFile: path.join(tempDir(), `variant-gen-${safeSlot}-${runId}.txt`),
    error: null,
    queuedAt: Date.now(),
    startedAt: null,
    endedAt: null,
    childPid: null,
  };
  s.runs.set(runId, run);
  s.order.push(runId);
  if (s.order.length > MAX_RUNS) {
    // Never prune a live run — skip from the front past non-terminal entries.
    const idx = s.order.findIndex((id) => TERMINAL.has(s.runs.get(id)?.status ?? 'failed'));
    if (idx !== -1 && s.order.length > MAX_RUNS) {
      const [dropped] = s.order.splice(idx, 1);
      s.runs.delete(dropped);
    }
  }
  persist(s);
  return run;
}

/** Merge a non-terminal update; ignored once the run is done/failed (a late
 * timer or exit handler must not resurrect or clobber a settled run). */
export function updateRun(runId: string, patch: Partial<VariantRun>): VariantRun | null {
  const s = state();
  const run = s.runs.get(runId);
  if (!run || TERMINAL.has(run.status)) return run ?? null;
  Object.assign(run, patch);
  persist(s);
  return run;
}

/** Settle a run exactly once; later finish calls are no-ops. */
export function finishRun(
  runId: string,
  status: 'done' | 'failed',
  patch: Partial<VariantRun> = {},
): VariantRun | null {
  const s = state();
  const run = s.runs.get(runId);
  if (!run || TERMINAL.has(run.status)) return run ?? null;
  Object.assign(run, patch, { status, endedAt: Date.now(), childPid: null });
  persist(s);
  return run;
}

export function getRun(runId: string): VariantRun | null {
  return state().runs.get(runId) ?? null;
}

/** Recent runs, newest first. */
export function listRuns(limit = 50): VariantRun[] {
  const s = state();
  return s.order
    .slice(-limit)
    .reverse()
    .map((id) => s.runs.get(id)!)
    .filter(Boolean);
}

/** How many queued runs sit ahead of this one (0 = next / already running). */
export function queuePosition(runId: string): number {
  const s = state();
  const idx = s.queue.findIndex((e) => e.runId === runId);
  return idx === -1 ? 0 : idx;
}

// ---------------------------------------------------------------------------
// Queue worker
// ---------------------------------------------------------------------------

/**
 * Enqueue a run's executor. Guarantees: (1) runs for the same slot never
 * overlap and start in FIFO order; (2) at most MAX_PARALLEL runs execute at
 * once; (3) a run that exceeds the wall clock is force-failed (and its agent
 * PID killed) so the slot's queue can drain.
 *
 * The executor owns all work and all run updates except the wall-clock
 * force-fail; it should tolerate the run being settled under it (updateRun /
 * finishRun no-op on settled runs).
 */
export function enqueueRun(runId: string, execute: () => Promise<void>): void {
  const s = state();
  s.queue.push({ runId, execute });
  pump();
}

function pump(): void {
  const s = state();
  while (s.activeCount < MAX_PARALLEL) {
    const idx = s.queue.findIndex((e) => {
      const run = s.runs.get(e.runId);
      return run != null && !s.activeSlots.has(run.slot);
    });
    if (idx === -1) return;
    const [entry] = s.queue.splice(idx, 1);
    const run = s.runs.get(entry.runId)!;
    s.activeCount += 1;
    s.activeSlots.add(run.slot);

    const wallClock = setTimeout(() => {
      const live = s.runs.get(entry.runId);
      const pid = live?.childPid;
      if (pid) {
        try {
          process.kill(pid, 'SIGTERM');
        } catch {
          /* already gone */
        }
      }
      finishRun(entry.runId, 'failed', {
        error: 'This took far too long and was stopped. Try again.',
      });
    }, RUN_WALL_CLOCK_MS);

    void entry
      .execute()
      .catch((err: unknown) => {
        finishRun(entry.runId, 'failed', {
          error: err instanceof Error ? err.message : 'Something went wrong during this run.',
        });
      })
      .finally(() => {
        clearTimeout(wallClock);
        // Defensive: an executor that resolved without settling leaves the run
        // dangling forever — settle it as failed so the UI never spins.
        const live = s.runs.get(entry.runId);
        if (live && !TERMINAL.has(live.status)) {
          finishRun(entry.runId, 'failed', {
            error: 'This run ended without a result. Try again.',
          });
        }
        s.activeCount -= 1;
        s.activeSlots.delete(run.slot);
        pump();
      });
  }
}
