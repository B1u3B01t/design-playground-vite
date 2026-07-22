import { ChildProcess } from 'child_process';
import { EventEmitter } from 'events';
import fs from 'fs';
import path from 'path';
import {
  TEMP_DIR_RELATIVE,
  GENERATION_LOCKFILE_FILENAME,
} from '../lib/constants';

/**
 * Module-level generation state for the playground generate route.
 *
 * This module OWNS the single shared mutable state for "is a generation
 * running on this Node process?". ES modules are singletons per process, so
 * every importer (route.ts POST/DELETE/GET + the file watcher) reads/writes the
 * SAME instances here. Do not copy these values into another module — mutate
 * `genState`'s fields and use the exported `generationEvents` / `currentIterationFiles`
 * references directly.
 *
 * Note: in serverless or multi-worker setups, in-memory state and even the
 * lockfile may not be visible across instances — use shared storage if you deploy that way.
 */

export const TEMP_DIR = path.join(process.cwd(), TEMP_DIR_RELATIVE);
export const LOCKFILE_PATH = path.join(TEMP_DIR, GENERATION_LOCKFILE_FILENAME);

// Maximum generation duration (10 minutes)
export const GENERATION_TIMEOUT_MS = 10 * 60 * 1000;

// A lockfile older than one full generation lifetime (plus margin) cannot still
// describe a live agent of ours, so its PID may have been reused by an unrelated
// process. We refuse to signal such a PID to avoid killing a bystander.
const ORPHAN_KILL_MAX_AGE_MS = GENERATION_TIMEOUT_MS + 60 * 1000;

/**
 * Scalar mutable state for the (single) running generation. Held on one object
 * so importers share a stable reference and mutate fields in place — an
 * imported `let` binding could not be reassigned across module boundaries.
 */
export const genState: {
  currentProcess: ChildProcess | null;
  currentChatLogPath: string | null;
  currentLogStream: fs.WriteStream | null;
  isGenerating: boolean;
  generationTimer: NodeJS.Timeout | null;
  // Telemetry lifecycle flags for the (single) running generation. Only event
  // metadata (durations, counts, enum categories) is recorded — never prompts,
  // code, or file contents. See TELEMETRY.md.
  wasCancelled: boolean;
  timedOut: boolean;
  genFirstIterationAt: number | null;
} = {
  currentProcess: null,
  currentChatLogPath: null,
  currentLogStream: null,
  isGenerating: false,
  generationTimer: null,
  wasCancelled: false,
  timedOut: false,
  genFirstIterationAt: null,
};

/** Iteration files this generation wrote (stable Set reference; cleared per run). */
export const currentIterationFiles = new Set<string>();

// ---------------------------------------------------------------------------
// File-watching event emitter for progressive iteration detection
// ---------------------------------------------------------------------------
// When the cursor agent writes tree.json (the last step per iteration),
// a debounced event is emitted so SSE clients can trigger a scan immediately.
export const generationEvents = new EventEmitter();

// Ensure temp directory exists
export function ensureTempDir() {
  if (!fs.existsSync(TEMP_DIR)) {
    fs.mkdirSync(TEMP_DIR, { recursive: true });
  }
}

// ---------------------------------------------------------------------------
// Lockfile-based process recovery (survives HMR)
// ---------------------------------------------------------------------------

interface LockfileData {
  pid: number;
  componentId: string;
  startTime: number;
}

interface LockfileStatus {
  lockfilePresent: boolean;
  lockPid: number | null;
  lockPidAlive: boolean;
}

export function writeLockfile(pid: number, componentId: string) {
  ensureTempDir();
  const data: LockfileData = { pid, componentId, startTime: Date.now() };
  fs.writeFileSync(LOCKFILE_PATH, JSON.stringify(data), 'utf-8');
}

export function removeLockfile() {
  try {
    if (fs.existsSync(LOCKFILE_PATH)) {
      fs.unlinkSync(LOCKFILE_PATH);
    }
  } catch {
    // ignore
  }
}

function cleanupOrphanedProcess() {
  try {
    if (!fs.existsSync(LOCKFILE_PATH)) return;

    const raw = fs.readFileSync(LOCKFILE_PATH, 'utf-8');
    const data: LockfileData = JSON.parse(raw);

    // PID-reuse guard: only signal a PID we can still plausibly own. A stale
    // lockfile whose startTime is older than a full generation lifetime (or is
    // missing) may point at a recycled PID belonging to some other program.
    const age = typeof data.startTime === 'number' ? Date.now() - data.startTime : Infinity;
    const safeToSignal = age >= 0 && age <= ORPHAN_KILL_MAX_AGE_MS;

    try {
      process.kill(data.pid, 0); // signal 0 = check if alive
      if (!safeToSignal) {
        console.warn(
          `[Playground][generate] Stale lockfile PID=${data.pid} is older than a generation lifetime — not signalling (possible PID reuse).`,
        );
      } else {
        console.warn(`[Playground][generate] Killing orphaned generation process PID=${data.pid} (component: ${data.componentId})`);
        process.kill(data.pid, 'SIGTERM');
        setTimeout(() => {
          try { process.kill(data.pid, 'SIGKILL'); } catch { /* already dead */ }
        }, 2000);
      }
    } catch {
      // Process is already dead, just clean up lockfile
    }

    removeLockfile();
  } catch (e) {
    console.error('[Playground][generate] Error cleaning up orphaned process:', e);
    removeLockfile();
  }
}

// Run cleanup on module load (handles HMR restarts)
cleanupOrphanedProcess();

// Eager cleanup: best-effort synchronous kill of the live agent when THIS dev
// process exits normally (or via process.exit). This complements the lazy
// lockfile sweep above, which only runs on the next module load. We deliberately
// do NOT install SIGINT/SIGTERM handlers — registering them changes Node's
// default termination semantics and races Vite's own signal handling (see the
// note in lib/telemetry/server.ts); on Ctrl-C the child, sharing our process
// group, already receives the signal.
type ExitFlaggedProcess = NodeJS.Process & { __pgGenerateExitHookInstalled?: boolean };
function installExitHook() {
  const p = process as ExitFlaggedProcess;
  if (p.__pgGenerateExitHookInstalled) return; // survive HMR re-import
  p.__pgGenerateExitHookInstalled = true;
  process.once('exit', () => {
    const child = genState.currentProcess;
    if (child && !child.killed) {
      try { child.kill('SIGTERM'); } catch { /* nothing we can do on exit */ }
    }
  });
}
installExitHook();

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function getLockfileStatus(): LockfileStatus {
  if (!fs.existsSync(LOCKFILE_PATH)) {
    return {
      lockfilePresent: false,
      lockPid: null,
      lockPidAlive: false,
    };
  }

  try {
    const raw = fs.readFileSync(LOCKFILE_PATH, 'utf-8');
    const parsed = JSON.parse(raw) as Partial<LockfileData>;
    const pid = typeof parsed.pid === 'number' && Number.isFinite(parsed.pid) ? parsed.pid : null;
    const alive = pid !== null ? isPidAlive(pid) : false;
    return {
      lockfilePresent: true,
      lockPid: pid,
      lockPidAlive: alive,
    };
  } catch {
    return {
      lockfilePresent: true,
      lockPid: null,
      lockPidAlive: false,
    };
  }
}

/**
 * Single source of truth for "is a generation running?" on this Node process.
 * Note: in serverless or multi-worker setups, in-memory state and even the
 * lockfile may not be visible across instances — use shared storage if you deploy that way.
 */
export function getGenerationStatus() {
  const lock = getLockfileStatus();
  const hasProcess = genState.currentProcess !== null;
  const generationActive = genState.isGenerating || hasProcess || (lock.lockfilePresent && lock.lockPidAlive);

  // Stale lockfile cleanup: if no in-memory generation state and lock PID is dead,
  // remove the lockfile so status stays truthful after HMR and crashes.
  if (!generationActive && lock.lockfilePresent) {
    removeLockfile();
    return {
      success: true,
      isGenerating: genState.isGenerating,
      hasProcess,
      lockfilePresent: false,
      lockPid: lock.lockPid,
      lockPidAlive: false,
      generationActive: false,
    };
  }

  return {
    success: true,
    isGenerating: genState.isGenerating,
    hasProcess,
    lockfilePresent: lock.lockfilePresent,
    lockPid: lock.lockPid,
    lockPidAlive: lock.lockPidAlive,
    generationActive,
  };
}

// ---------------------------------------------------------------------------
// Log stream helpers
// ---------------------------------------------------------------------------

export function openLogStream(logPath: string): fs.WriteStream {
  return fs.createWriteStream(logPath, { flags: 'a' });
}

export function closeLogStream() {
  if (genState.currentLogStream) {
    genState.currentLogStream.end();
    genState.currentLogStream = null;
  }
}

export function clearGenerationTimer() {
  if (genState.generationTimer) {
    clearTimeout(genState.generationTimer);
    genState.generationTimer = null;
  }
}

export function startGenerationTimer() {
  clearGenerationTimer();
  genState.generationTimer = setTimeout(() => {
    if (genState.currentProcess && !genState.currentProcess.killed) {
      genState.timedOut = true;
      genState.currentLogStream?.write(`\n=== Generation timed out after ${GENERATION_TIMEOUT_MS / 60000} minutes at ${new Date().toISOString()} ===\n`);
      genState.currentProcess.kill('SIGTERM');
      setTimeout(() => {
        if (genState.currentProcess && !genState.currentProcess.killed) {
          genState.currentProcess.kill('SIGKILL');
        }
      }, 2000);
    }
  }, GENERATION_TIMEOUT_MS);
}
