
import { ChildProcess } from 'child_process';
import fs from 'fs';
import path from 'path';
import {
  TEMP_DIR_RELATIVE,
  DISCOVERY_LOCKFILE_FILENAME,
  DISCOVERY_MANIFEST_FILENAME,
} from '../lib/constants';
import { resolvePlaygroundDir, resolveHostRoot } from '../lib/resolve-playground-dir';
import { discoveryPrompt } from '../prompts/discovery.prompt';
import { scanProjectStatic, type StaticDiscoveryEntry } from '../lib/discovery-scan';
import type { ProviderId } from '../lib/providers';
import { spawnAgent, getProviderNotFoundMessage, getProviderDisplayName } from '../lib/providers';
import { captureFromRequest } from '../lib/telemetry/server';
import { guardMutatingRoute } from '../lib/api-guard';

/**
 * Discovery API — HYBRID discovery.
 *
 * A fast, FREE, deterministic STATIC scan (pure fs) populates the list
 * instantly. The expensive AGENT enrichment (classification / naming /
 * mock-data) is an explicit, consent-gated action.
 *
 * GET:  Returns the static inventory merged with any stored discovery.json
 *       (no agent spawn). `?static=1` returns a fresh static scan only.
 * POST: "AI enrich" — spawns the agent, bounded to the static inventory.
 * DELETE: cancels a running enrich.
 */

const LOG_PREFIX = '[Playground][discover]';
const DEBUG = process.env.NODE_ENV !== 'production';
const log = (...args: unknown[]) => { if (DEBUG) console.log(LOG_PREFIX, ...args); };

// ---------------------------------------------------------------------------
// Path resolution
// ---------------------------------------------------------------------------

const PLAYGROUND_DIR = resolvePlaygroundDir();
const DISCOVERY_JSON_PATH = path.join(PLAYGROUND_DIR, DISCOVERY_MANIFEST_FILENAME);
const TEMP_DIR = path.join(process.cwd(), TEMP_DIR_RELATIVE);
const LOCKFILE_PATH = path.join(TEMP_DIR, DISCOVERY_LOCKFILE_FILENAME);

log(` Playground dir resolved to: ${PLAYGROUND_DIR}`);
log(` Discovery JSON path: ${DISCOVERY_JSON_PATH}`);

// ---------------------------------------------------------------------------
// Global state
// ---------------------------------------------------------------------------

/** Watchdog: kill a hung enrich agent after this long (mirrors api/generate). */
const ENRICH_TIMEOUT_MS = 10 * 60 * 1000;

let currentProcess: ChildProcess | null = null;
let isScanning = false;
let scanCancelled = false;
let scanTimedOut = false;
let watchdogTimer: NodeJS.Timeout | null = null;

function clearWatchdog() {
  if (watchdogTimer) {
    clearTimeout(watchdogTimer);
    watchdogTimer = null;
  }
}

/**
 * Start (or restart) the enrich watchdog. If the agent is still alive after
 * ENRICH_TIMEOUT_MS, it's SIGTERM'd (then SIGKILL'd) and `isScanning` is
 * cleared — a hung scan can never wedge the lock forever.
 */
function startWatchdog() {
  clearWatchdog();
  watchdogTimer = setTimeout(() => {
    if (currentProcess && !currentProcess.killed) {
      scanTimedOut = true;
      console.warn(`${LOG_PREFIX} Enrich agent timed out after ${ENRICH_TIMEOUT_MS / 60000}m — killing PID=${currentProcess.pid}`);
      currentProcess.kill('SIGTERM');
      setTimeout(() => {
        if (currentProcess && !currentProcess.killed) currentProcess.kill('SIGKILL');
      }, 2000);
    }
  }, ENRICH_TIMEOUT_MS);
}

function ensureTempDir() {
  if (!fs.existsSync(TEMP_DIR)) {
    fs.mkdirSync(TEMP_DIR, { recursive: true });
  }
}

// ---------------------------------------------------------------------------
// Lockfile-based process recovery (survives HMR)
// ---------------------------------------------------------------------------

interface LockfileData {
  pid: number;
  startTime: number;
}

function writeLockfile(pid: number) {
  ensureTempDir();
  const data: LockfileData = { pid, startTime: Date.now() };
  fs.writeFileSync(LOCKFILE_PATH, JSON.stringify(data), 'utf-8');
  log(` Wrote lockfile for PID=${pid}`);
}

function removeLockfile() {
  try {
    if (fs.existsSync(LOCKFILE_PATH)) {
      fs.unlinkSync(LOCKFILE_PATH);
      log(` Removed lockfile`);
    }
  } catch { /* ignore */ }
}

function cleanupOrphanedProcess() {
  try {
    if (!fs.existsSync(LOCKFILE_PATH)) return;
    const data: LockfileData = JSON.parse(fs.readFileSync(LOCKFILE_PATH, 'utf-8'));
    try {
      process.kill(data.pid, 0);
      console.warn(`${LOG_PREFIX} Killing orphaned scan process PID=${data.pid} (started at ${new Date(data.startTime).toISOString()})`);
      process.kill(data.pid, 'SIGTERM');
      setTimeout(() => {
        try { process.kill(data.pid, 'SIGKILL'); } catch { /* already dead */ }
      }, 2000);
    } catch {
      log(` Orphaned process PID=${data.pid} already dead, cleaning up lockfile`);
    }
    removeLockfile();
  } catch {
    removeLockfile();
  }
}

// Only run at dev-server startup, not during build
if (typeof globalThis !== 'undefined' && process.env.NODE_ENV !== 'production') {
  cleanupOrphanedProcess();
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function readDiscoveryJson(): Record<string, unknown> | null {
  try {
    if (fs.existsSync(DISCOVERY_JSON_PATH)) {
      const raw = fs.readFileSync(DISCOVERY_JSON_PATH, 'utf-8');
      const data = JSON.parse(raw);
      const entryCount = Array.isArray(data?.entries) ? data.entries.length : 0;
      log(` Read discovery.json — ${entryCount} entries, scanned at ${data?.scannedAt || 'unknown'}`);
      return data;
    }
  } catch (e) {
    console.error(`${LOG_PREFIX} Error reading discovery.json:`, e);
  }
  return null;
}

function getPlaygroundRelativePath(): string {
  const root = process.cwd();
  return path.relative(root, PLAYGROUND_DIR).replace(/\\/g, '/');
}

/** Best-effort check: does a project-root-relative path exist on disk? */
function fileExistsOnDisk(relPath: string): boolean {
  try {
    return fs.existsSync(path.join(resolveHostRoot(), relPath));
  } catch {
    return false;
  }
}

interface StoredEntry {
  id: string;
  path: string;
  status: string;
  enriched?: boolean;
  [key: string]: unknown;
}

/**
 * Merge the deterministic static inventory with any stored discovery.json.
 *
 * Rules:
 *   - Stored entries win, keyed by `path` (they carry enrichment / analysis /
 *     added-skipped-error status). Any stored entry with no `enriched` field is
 *     treated as enriched (back-compat — it came from the old agent scan).
 *   - Static-only files (not in the store) appear as fresh `discovered` +
 *     `enriched:false` entries so the list is instantly complete.
 *   - Stored entries whose file no longer exists on disk are flagged
 *     `missing:true` (kept, not dropped, so an added-then-deleted component is
 *     visibly stale rather than silently vanishing).
 */
/** When several stored entries share one file path (e.g. an added component
 * plus a child entry promoted during a parent's analysis), the richest record
 * must win — otherwise a bare duplicate shadows the analyzed one and the
 * component silently drops out of the sidebar. */
const STORED_STATUS_RANK: Record<string, number> = {
  added: 3,
  enriched: 2,
  skipped: 1,
  discovered: 0,
};

function storedRank(e: StoredEntry): number {
  return STORED_STATUS_RANK[e.status ?? ''] ?? 0;
}

function mergeStaticWithStored(
  staticEntries: StaticDiscoveryEntry[],
  stored: StoredEntry[],
): (StaticDiscoveryEntry | StoredEntry)[] {
  const byPath = new Map<string, StoredEntry>();
  for (const e of stored) {
    if (!e || typeof e.path !== 'string') continue;
    const prev = byPath.get(e.path);
    if (!prev || storedRank(e) > storedRank(prev)) byPath.set(e.path, e);
  }

  const merged: (StaticDiscoveryEntry | StoredEntry)[] = [];
  const usedPaths = new Set<string>();

  // Static inventory drives ordering; stored entries win where paths match.
  for (const s of staticEntries) {
    const hit = byPath.get(s.path);
    if (hit) {
      usedPaths.add(s.path);
      merged.push({
        ...hit,
        // `route` is deterministic ground truth from the static inventory —
        // the agent flow never persists it, so a stored page would otherwise
        // shadow the static record and vanish from the sidebar's Pages
        // section the moment enrichment completes.
        ...(s.route !== undefined && hit.route === undefined ? { route: s.route } : {}),
        // Back-compat: a stored entry without `enriched` came from the agent.
        enriched: hit.enriched ?? true,
      });
    } else {
      merged.push(s);
    }
  }

  // Stored entries with no matching static file: children (colocated/promoted)
  // and files that moved/were deleted. Keep the per-path winners; flag
  // genuinely missing files.
  for (const e of byPath.values()) {
    if (usedPaths.has(e.path)) continue;
    merged.push({
      ...e,
      enriched: e.enriched ?? true,
      missing: !fileExistsOnDisk(e.path),
    });
  }

  return merged;
}

// ---------------------------------------------------------------------------
// GET — free, instant static inventory (merged with any stored enrichment)
// ---------------------------------------------------------------------------

export async function GET(req: Request) {
  const staticOnly = new URL(req.url).searchParams.get('static') === '1';
  log(` GET request — isScanning=${isScanning}, staticOnly=${staticOnly}, discoveryExists=${fs.existsSync(DISCOVERY_JSON_PATH)}`);

  // Always compute the deterministic static inventory first — it's free and
  // fast, and it's the ground truth for what's browsable right now.
  let staticEntries: StaticDiscoveryEntry[] = [];
  try {
    staticEntries = await scanProjectStatic();
  } catch (e) {
    console.error(`${LOG_PREFIX} Static scan failed:`, e);
  }

  if (staticOnly) {
    log(` Returning fresh static scan — ${staticEntries.length} entries`);
    return Response.json({
      status: 'complete',
      version: 1,
      scannedAt: new Date().toISOString(),
      entries: staticEntries,
      scanning: isScanning,
    });
  }

  const data = readDiscoveryJson();
  const stored = Array.isArray((data as { entries?: StoredEntry[] } | null)?.entries)
    ? ((data as { entries: StoredEntry[] }).entries)
    : [];

  const entries = mergeStaticWithStored(staticEntries, stored);
  log(` Returning merged discovery — ${entries.length} entries (${staticEntries.length} static, ${stored.length} stored), scanning=${isScanning}`);

  return Response.json({
    status: 'complete',
    version: (data as { version?: number } | null)?.version ?? 1,
    scannedAt: (data as { scannedAt?: string } | null)?.scannedAt ?? new Date().toISOString(),
    entries,
    // Whether an AI enrichment is currently running (the modal polls on this).
    scanning: isScanning,
  });
}

// ---------------------------------------------------------------------------
// POST — AI enrichment (consent-gated). The static inventory is ground truth;
// the agent may only reclassify / rename / annotate the files it finds. Any
// agent-returned entry whose path isn't in the static inventory (or isn't on
// disk) is dropped.
// ---------------------------------------------------------------------------

export async function POST(req: Request) {
  const blocked = guardMutatingRoute(req);
  if (blocked) return blocked;

  log(` POST request — starting AI enrichment`);

  if (isScanning) {
    console.warn(`${LOG_PREFIX} Enrichment already in progress — rejecting`);
    return Response.json(
      { success: false, error: 'A discovery scan is already in progress.' },
      { status: 409 },
    );
  }

  // Static inventory is the bound: the agent may not invent entries for files
  // outside it. Build a fast lookup of allowed project-relative paths.
  const inventoryPaths = new Set<string>();
  try {
    for (const s of await scanProjectStatic()) inventoryPaths.add(s.path);
  } catch (e) {
    console.warn(`${LOG_PREFIX} Could not build inventory bound for enrichment:`, e);
  }

  let model: string | undefined;
  let providerId: ProviderId = 'cursor';
  try {
    const body = await req.json().catch(() => null);
    model = body?.model;
    if (body?.provider) providerId = body.provider;
  } catch { /* no body */ }

  // Collect IDs of already-resolved entries to preserve them during re-enrich.
  // These carry human/agent decisions (added, or intentionally skipped/errored)
  // and must not be reset back to 'discovered' by the enrich agent.
  const existing = readDiscoveryJson() as { entries?: { id: string; status: string }[] } | null;
  const preserveIds = (existing?.entries ?? [])
    .filter((e) => e.status === 'added' || e.status === 'skipped' || e.status === 'error')
    .map((e) => e.id);

  if (preserveIds.length > 0) {
    log(` Preserving ${preserveIds.length} already-added entries: ${preserveIds.join(', ')}`);
  }

  const playgroundRelPath = getPlaygroundRelativePath();
  const prompt = discoveryPrompt({
    playgroundDir: playgroundRelPath,
    existingEntryIds: preserveIds.length > 0 ? preserveIds : undefined,
  });

  log(` Generated discovery prompt (${prompt.length} chars)`);
  log(` Playground relative path: ${playgroundRelPath}`);

  isScanning = true;
  scanCancelled = false;
  scanTimedOut = false;

  const providerName = getProviderDisplayName(providerId);
  if (model) log(` Using model: ${model}`);
  log(` Using provider: ${providerName}`);

  const startTime = Date.now();

  /**
   * Bound agent-returned entries to the static inventory: drop any entry whose
   * path isn't a known source file (or no longer on disk). Enriched entries
   * that already have `analysis` (status added/skipped/error) are preserved.
   */
  const boundToInventory = (entries: unknown[]): unknown[] => {
    if (!Array.isArray(entries)) return [];
    return entries.filter((e) => {
      const entry = e as { path?: string; parentId?: string; status?: string };
      if (typeof entry?.path !== 'string') return false;
      // Promoted children (parentId) and already-enriched entries can legitimately
      // reference colocated files not surfaced by the top-level static walk —
      // keep them if the file exists on disk.
      if (inventoryPaths.has(entry.path)) return true;
      if (entry.parentId || entry.status === 'added' || entry.status === 'skipped') {
        return fileExistsOnDisk(entry.path);
      }
      return fileExistsOnDisk(entry.path);
    });
  };

  // Telemetry: anonymous counts + duration only (see TELEMETRY.md). The
  // request handle gates out tunnel/guest-origin scans.
  const recordDiscovery = (
    outcome: 'success' | 'agent_error' | 'spawn_error' | 'manifest_missing' | 'cancelled',
    entries?: unknown[],
  ) => {
    const list = Array.isArray(entries) ? (entries as { type?: string }[]) : [];
    captureFromRequest(req, 'discovery_run', {
      duration_ms: Date.now() - startTime,
      outcome,
      components_found: list.filter((e) => e.type === 'component').length,
      pages_found: list.filter((e) => e.type === 'page').length,
    });
  };

  return new Promise<Response>((resolve) => {
    try {
      currentProcess = spawnAgent(providerId, {
        model,
        ...(providerId === 'claude-code' ? { claudeDetailedStdout: false } : {}),
        ...(providerId === 'codex' ? { codexDetailedStdout: false } : {}),
      }, process.cwd());

      if (currentProcess.pid) {
        writeLockfile(currentProcess.pid);
        log(` Agent process started — PID=${currentProcess.pid}`);
      }

      // Watchdog: kill a hung enrich agent so it can't wedge isScanning forever.
      startWatchdog();

      let stdout = '';
      let stderr = '';

      currentProcess.stdout?.on('data', (data: Buffer) => {
        const chunk = data.toString();
        stdout += chunk;
        const lines = chunk.trim().split('\n');
        for (const line of lines) {
          if (line.trim()) log(` [stdout] ${line}`);
        }
      });

      currentProcess.stderr?.on('data', (data: Buffer) => {
        const chunk = data.toString();
        stderr += chunk;
        const lines = chunk.trim().split('\n');
        for (const line of lines) {
          if (line.trim()) log(` [stderr] ${line}`);
        }
      });

      currentProcess.stdin?.write(prompt);
      currentProcess.stdin?.end();
      log(` Prompt written to stdin and closed`);

      currentProcess.on('close', (code) => {
        const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
        log(` Agent exited — code=${code}, elapsed=${elapsed}s, stdout=${stdout.length} chars, stderr=${stderr.length} chars`);

        clearWatchdog();
        removeLockfile();
        isScanning = false;
        currentProcess = null;

        if (scanTimedOut) {
          console.error(`${LOG_PREFIX} Enrichment timed out and was killed`);
          recordDiscovery('agent_error');
          resolve(Response.json(
            { success: false, error: 'Enrichment timed out and was cancelled.' },
            { status: 504 },
          ));
          return;
        }

        if (code === 0) {
          const data = readDiscoveryJson() as { entries?: unknown[]; [k: string]: unknown } | null;
          if (data) {
            // Bound the agent's manifest to the static inventory: drop any entry
            // whose path isn't a known source file (or is off-disk).
            const bounded = boundToInventory(data.entries ?? []);
            const droppedCount = (Array.isArray(data.entries) ? data.entries.length : 0) - bounded.length;
            if (droppedCount > 0) {
              log(` Dropped ${droppedCount} agent entries outside the static inventory`);
            }
            log(` Enrichment complete — ${bounded.length} entries`);
            recordDiscovery('success', bounded);
            resolve(Response.json({ success: true, status: 'complete', ...data, entries: bounded }));
          } else {
            console.error(`${LOG_PREFIX} Agent completed but discovery.json was not created`);
            recordDiscovery('manifest_missing');
            resolve(Response.json(
              { success: false, error: 'Agent completed but discovery.json was not created.' },
              { status: 500 },
            ));
          }
        } else {
          console.error(`${LOG_PREFIX} Agent failed — code=${code}, stderr: ${stderr.slice(0, 500)}`);
          recordDiscovery(scanCancelled ? 'cancelled' : 'agent_error');
          resolve(Response.json(
            { success: false, error: stderr || `${providerName} agent exited with code ${code}` },
            { status: 500 },
          ));
        }
      });

      currentProcess.on('error', (error) => {
        const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
        console.error(`${LOG_PREFIX} Agent process error after ${elapsed}s:`, error.message);

        clearWatchdog();
        removeLockfile();
        isScanning = false;
        currentProcess = null;

        const message = error.message.includes('ENOENT')
          ? getProviderNotFoundMessage(providerId)
          : error.message;

        recordDiscovery('spawn_error');
        resolve(Response.json({ success: false, error: message }, { status: 500 }));
      });
    } catch (spawnError) {
      console.error(`${LOG_PREFIX} Failed to spawn agent:`, spawnError);
      clearWatchdog();
      removeLockfile();
      isScanning = false;
      currentProcess = null;
      recordDiscovery('spawn_error');
      const message = spawnError instanceof Error ? spawnError.message : `Failed to spawn ${providerName} agent`;
      resolve(Response.json({ success: false, error: message }, { status: 500 }));
    }
  });
}

// ---------------------------------------------------------------------------
// DELETE — cancel running scan
// ---------------------------------------------------------------------------

export async function DELETE(req: Request) {
  const blocked = guardMutatingRoute(req);
  if (blocked) return blocked;

  log(` DELETE request — cancelling scan`);

  if (!isScanning || !currentProcess) {
    console.warn(`${LOG_PREFIX} No scan running to cancel`);
    return Response.json(
      { success: false, error: 'No scan currently running' },
      { status: 400 },
    );
  }

  try {
    scanCancelled = true;
    clearWatchdog();
    log(` Sending SIGTERM to PID=${currentProcess.pid}`);
    currentProcess.kill('SIGTERM');
    setTimeout(() => {
      if (currentProcess && !currentProcess.killed) {
        log(` Force killing PID=${currentProcess.pid}`);
        currentProcess.kill('SIGKILL');
      }
    }, 2000);

    return Response.json({ success: true, message: 'Scan cancelled' });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Failed to cancel scan';
    console.error(`${LOG_PREFIX} Error cancelling:`, message);
    return Response.json({ success: false, error: message }, { status: 500 });
  }
}
