/**
 * First-run onboarding state + the AI preview-seam step.
 *
 * GET   — onboarding state merged with self-healing derived facts (a step
 *         whose artifact already exists on disk counts as done, so installs
 *         that ran flows before the wizard existed don't re-run them), plus
 *         the pending seam proposal (with unified diffs) when one exists.
 * PATCH — update the chosen provider / step statuses.
 * POST  — ?action=preview-seam  spawn the seam agent (single-flight)
 *         ?action=seam-apply    apply the agent's proposed edits (backup first)
 *         ?action=seam-discard  drop the proposal (and the agent's new files)
 *
 * The seam agent writes NEW files directly but must never touch existing
 * files: for those it writes full modified copies under
 * `.playground-temp/seam-proposed/<original path>` and lists everything in
 * `.playground-temp/seam-result.json`. The wizard shows the diffs and the
 * user explicitly applies or discards — an agent run alone can never change
 * existing host code.
 */

import fs from 'fs';
import path from 'path';
import { guardLocalReadRoute, guardMutatingRoute } from '../lib/api-guard';
import { resolveHostRoot, resolvePlaygroundDir } from '../lib/resolve-playground-dir';
import { designMdExists } from '../lib/design-md-helpers';
import { getProviderDisplayName, spawnAgent, type ProviderId } from '../lib/providers';
import { previewSeamPrompt } from '../prompts/preview-seam.prompt';
import { diffStrings } from './diff';

const LOG_PREFIX = '[Playground][onboarding]';
const log = (msg: string) => console.log(`${LOG_PREFIX} ${msg}`);

const HOST_ROOT = resolveHostRoot();
const PG_DIR = resolvePlaygroundDir();
const STATE_FILE = path.join(PG_DIR, '.onboarding.json');
const TEMP_DIR = path.join(HOST_ROOT, '.playground-temp');
const SEAM_PROPOSED_DIR = path.join(TEMP_DIR, 'seam-proposed');
const SEAM_BACKUP_DIR = path.join(TEMP_DIR, 'seam-backup');
const SEAM_RESULT_FILE = path.join(TEMP_DIR, 'seam-result.json');
const SEAM_TIMEOUT_MS = 10 * 60 * 1000;
const SEAM_LOG_TAIL = 4000;

// ---------------------------------------------------------------------------
// Persisted state
// ---------------------------------------------------------------------------

export type StepId = 'discovery' | 'mockData' | 'previewSeam' | 'designMd';
export type StepStatus = 'pending' | 'running' | 'done' | 'failed' | 'skipped';

const STEP_IDS: StepId[] = ['discovery', 'mockData', 'previewSeam', 'designMd'];

interface StepState {
  status: StepStatus;
  finishedAt?: string;
  detail?: string;
}

interface OnboardingState {
  version: 1;
  provider?: string;
  /** Set once the user finishes or skips the whole wizard. */
  dismissed?: boolean;
  steps: Record<StepId, StepState>;
}

function defaultState(): OnboardingState {
  return {
    version: 1,
    steps: {
      discovery: { status: 'pending' },
      mockData: { status: 'pending' },
      previewSeam: { status: 'pending' },
      designMd: { status: 'pending' },
    },
  };
}

function readState(): OnboardingState {
  try {
    const raw = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')) as OnboardingState;
    const state = defaultState();
    if (raw && typeof raw === 'object') {
      if (typeof raw.provider === 'string') state.provider = raw.provider;
      if (raw.dismissed === true) state.dismissed = true;
      for (const id of STEP_IDS) {
        const step = raw.steps?.[id];
        if (step && typeof step.status === 'string') state.steps[id] = step;
      }
    }
    return state;
  } catch {
    return defaultState();
  }
}

function writeState(state: OnboardingState): void {
  try {
    fs.writeFileSync(STATE_FILE, `${JSON.stringify(state, null, 2)}\n`);
  } catch (err) {
    console.warn(`${LOG_PREFIX} could not persist state:`, err);
  }
}

// ---------------------------------------------------------------------------
// Derived facts (self-healing)
// ---------------------------------------------------------------------------

function safeCount(dir: string, suffix: string): number {
  try {
    return fs.readdirSync(dir).filter((f) => f.endsWith(suffix)).length;
  } catch {
    return 0;
  }
}

function readDiscoveryCounts(): { exists: boolean; entries: number; added: number } {
  try {
    const raw = JSON.parse(
      fs.readFileSync(path.join(PG_DIR, 'discovery.json'), 'utf8'),
    ) as { entries?: { status?: string }[] };
    const entries = Array.isArray(raw.entries) ? raw.entries : [];
    return {
      exists: true,
      entries: entries.length,
      added: entries.filter((e) => e.status === 'added').length,
    };
  } catch {
    return { exists: false, entries: 0, added: 0 };
  }
}

function configDeclaresSeam(): boolean {
  try {
    const source = fs.readFileSync(path.join(PG_DIR, 'playground.config.tsx'), 'utf8');
    // Strip comments first — the generated config's doc comment mentions
    // `previewSeam:` and must not count as a declaration.
    const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
    return /previewSeam\s*:/.test(code);
  } catch {
    return false;
  }
}

/** Stored user decisions (done/skipped/failed) win; otherwise artifacts on disk count. */
function effectiveStatus(id: StepId, stored: StepStatus, facts: DerivedFacts): StepStatus {
  if (stored === 'done' || stored === 'skipped' || stored === 'failed') return stored;
  // A stored 'running' that no live agent backs (finished run, server restart)
  // must not wedge the step — normalize it back to pending so the proposal
  // review (or a retry) can render.
  if (id === 'previewSeam' && stored === 'running' && !seamRunning) stored = 'pending';
  if (id === 'discovery' && facts.discoveryEntries > 0) return 'done';
  if (id === 'mockData' && facts.mockDataCount > 0) return 'done';
  if (id === 'previewSeam' && facts.seamDeclared) return 'done';
  if (id === 'designMd' && facts.designMdExists) return 'done';
  return stored;
}

interface DerivedFacts {
  discoveryExists: boolean;
  discoveryEntries: number;
  addedCount: number;
  mockDataCount: number;
  seamDeclared: boolean;
  designMdExists: boolean;
}

function deriveFacts(): DerivedFacts {
  const discovery = readDiscoveryCounts();
  return {
    discoveryExists: discovery.exists,
    discoveryEntries: discovery.entries,
    addedCount: discovery.added,
    mockDataCount: safeCount(path.join(PG_DIR, 'data'), '.mockData.ts'),
    seamDeclared: configDeclaresSeam(),
    designMdExists: designMdExists(),
  };
}

// ---------------------------------------------------------------------------
// Seam proposal (result file + diffs)
// ---------------------------------------------------------------------------

interface SeamResult {
  summary?: string;
  newFiles?: string[];
  editedFiles?: string[];
  previewSeam?: unknown;
}

/** Reject absolute/escaping paths and anything outside the host root. */
function safeHostRelPath(rel: unknown): string | null {
  if (typeof rel !== 'string' || rel.length === 0 || rel.length > 500) return null;
  const posix = rel.replace(/\\/g, '/');
  if (posix.startsWith('/') || posix.includes('..') || posix.includes('\0')) return null;
  const resolved = path.resolve(HOST_ROOT, posix);
  if (!resolved.startsWith(HOST_ROOT + path.sep)) return null;
  if (posix.split('/').includes('node_modules')) return null;
  return posix;
}

function readSeamResult(): SeamResult | null {
  try {
    const raw = JSON.parse(fs.readFileSync(SEAM_RESULT_FILE, 'utf8')) as SeamResult;
    if (!raw || typeof raw !== 'object') return null;
    return {
      summary: typeof raw.summary === 'string' ? raw.summary : undefined,
      newFiles: (Array.isArray(raw.newFiles) ? raw.newFiles : [])
        .map(safeHostRelPath)
        .filter((p): p is string => p !== null),
      editedFiles: (Array.isArray(raw.editedFiles) ? raw.editedFiles : [])
        .map(safeHostRelPath)
        .filter((p): p is string => p !== null),
      previewSeam: raw.previewSeam,
    };
  } catch {
    return null;
  }
}

async function buildProposal() {
  const result = readSeamResult();
  if (!result) return null;

  const edits: { path: string; diff: string; missing?: boolean }[] = [];
  for (const rel of result.editedFiles ?? []) {
    const proposedPath = path.join(SEAM_PROPOSED_DIR, rel);
    const originalPath = path.join(HOST_ROOT, rel);
    try {
      const proposed = fs.readFileSync(proposedPath, 'utf8');
      const original = fs.existsSync(originalPath)
        ? fs.readFileSync(originalPath, 'utf8')
        : '';
      const diff = await diffStrings(original, proposed, rel);
      edits.push({ path: rel, diff });
    } catch {
      edits.push({ path: rel, diff: '', missing: true });
    }
  }
  return {
    summary: result.summary ?? '',
    newFiles: result.newFiles ?? [],
    edits,
  };
}

// ---------------------------------------------------------------------------
// Seam agent run (single-flight, background; GET polls)
// ---------------------------------------------------------------------------

let seamRunning = false;
let seamLog = '';
let seamError: string | null = null;

function appendSeamLog(chunk: string): void {
  seamLog = (seamLog + chunk).slice(-SEAM_LOG_TAIL * 4);
}

function startSeamAgent(providerId: ProviderId, model?: string): void {
  seamRunning = true;
  seamLog = '';
  seamError = null;

  fs.mkdirSync(SEAM_PROPOSED_DIR, { recursive: true });
  fs.rmSync(SEAM_RESULT_FILE, { force: true });

  const pgRelPath = path.relative(HOST_ROOT, PG_DIR).replace(/\\/g, '/');
  const prompt = previewSeamPrompt({
    playgroundDir: pgRelPath,
    proposedDir: '.playground-temp/seam-proposed',
    resultFile: '.playground-temp/seam-result.json',
  });

  const providerName = getProviderDisplayName(providerId);
  log(`preview-seam agent starting — provider=${providerName}${model ? ` model=${model}` : ''}`);

  let child;
  try {
    child = spawnAgent(
      providerId,
      {
        model,
        ...(providerId === 'claude-code' ? { claudeDetailedStdout: false } : {}),
        ...(providerId === 'codex' ? { codexDetailedStdout: false } : {}),
      },
      HOST_ROOT,
    );
  } catch (err) {
    seamRunning = false;
    seamError = err instanceof Error ? err.message : String(err);
    return;
  }

  const timer = setTimeout(() => {
    seamError = `Timed out after ${SEAM_TIMEOUT_MS / 60000} minutes`;
    try {
      child.kill();
    } catch {
      /* already gone */
    }
  }, SEAM_TIMEOUT_MS);

  child.stdout?.on('data', (d: Buffer) => appendSeamLog(d.toString()));
  child.stderr?.on('data', (d: Buffer) => appendSeamLog(d.toString()));
  child.on('error', (err: Error) => {
    clearTimeout(timer);
    seamRunning = false;
    seamError = err.message;
    log(`preview-seam agent failed to spawn: ${err.message}`);
  });
  child.on('close', (code) => {
    clearTimeout(timer);
    seamRunning = false;
    if (code !== 0 && !seamError) seamError = `Agent exited with code ${code}`;
    if (!fs.existsSync(SEAM_RESULT_FILE) && !seamError) {
      seamError = 'Agent finished but wrote no seam-result.json';
    }
    log(`preview-seam agent exited — code=${code}`);
  });

  child.stdin?.write(prompt);
  child.stdin?.end();
}

// ---------------------------------------------------------------------------
// Apply / discard
// ---------------------------------------------------------------------------

function applySeamProposal(): { applied: string[]; errors: string[] } {
  const result = readSeamResult();
  const applied: string[] = [];
  const errors: string[] = [];
  if (!result) return { applied, errors: ['No seam proposal found.'] };

  for (const rel of result.editedFiles ?? []) {
    const proposedPath = path.join(SEAM_PROPOSED_DIR, rel);
    const targetPath = path.join(HOST_ROOT, rel);
    try {
      if (!fs.existsSync(proposedPath)) {
        errors.push(`${rel}: proposed copy missing`);
        continue;
      }
      if (fs.existsSync(targetPath)) {
        const backupPath = path.join(SEAM_BACKUP_DIR, rel);
        fs.mkdirSync(path.dirname(backupPath), { recursive: true });
        fs.copyFileSync(targetPath, backupPath);
      }
      fs.mkdirSync(path.dirname(targetPath), { recursive: true });
      fs.copyFileSync(proposedPath, targetPath);
      applied.push(rel);
    } catch (err) {
      errors.push(`${rel}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  if (errors.length === 0) {
    fs.rmSync(SEAM_PROPOSED_DIR, { recursive: true, force: true });
    fs.rmSync(SEAM_RESULT_FILE, { force: true });
  }
  return { applied, errors };
}

function discardSeamProposal(): void {
  const result = readSeamResult();
  // The agent's new files are additive and unreferenced until edits apply,
  // but a discard should leave no trace.
  for (const rel of result?.newFiles ?? []) {
    fs.rmSync(path.join(HOST_ROOT, rel), { force: true });
  }
  fs.rmSync(SEAM_PROPOSED_DIR, { recursive: true, force: true });
  fs.rmSync(SEAM_RESULT_FILE, { force: true });
}

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------

export async function GET(req: Request) {
  const blocked = guardLocalReadRoute(req);
  if (blocked) return blocked;

  const state = readState();
  const facts = deriveFacts();
  const steps = {} as Record<StepId, StepState & { effectiveStatus: StepStatus }>;
  for (const id of STEP_IDS) {
    steps[id] = { ...state.steps[id], effectiveStatus: effectiveStatus(id, state.steps[id].status, facts) };
  }
  const complete =
    state.dismissed === true ||
    STEP_IDS.every((id) => steps[id].effectiveStatus === 'done' || steps[id].effectiveStatus === 'skipped');

  const proposal = seamRunning ? null : await buildProposal();

  return Response.json({
    provider: state.provider ?? null,
    dismissed: state.dismissed === true,
    complete,
    steps,
    facts,
    seam: {
      running: seamRunning,
      error: seamError,
      logTail: seamLog.slice(-SEAM_LOG_TAIL),
      proposal,
    },
  });
}

export async function PATCH(req: Request) {
  const blocked = guardMutatingRoute(req);
  if (blocked) return blocked;

  let body: {
    provider?: string;
    dismissed?: boolean;
    steps?: Partial<Record<StepId, StepStatus>>;
  } | null = null;
  try {
    body = await req.json();
  } catch {
    return Response.json({ success: false, error: 'Invalid JSON body' }, { status: 400 });
  }

  const state = readState();
  if (typeof body?.provider === 'string') state.provider = body.provider;
  if (typeof body?.dismissed === 'boolean') state.dismissed = body.dismissed;
  for (const id of STEP_IDS) {
    const status = body?.steps?.[id];
    if (
      status === 'pending' || status === 'running' || status === 'done' ||
      status === 'failed' || status === 'skipped'
    ) {
      state.steps[id] = {
        status,
        ...(status === 'done' || status === 'skipped' || status === 'failed'
          ? { finishedAt: new Date().toISOString() }
          : {}),
      };
    }
  }
  writeState(state);
  return Response.json({ success: true });
}

export async function POST(req: Request) {
  const blocked = guardMutatingRoute(req);
  if (blocked) return blocked;

  const url = new URL(req.url, 'http://localhost');
  const action = url.searchParams.get('action');

  if (action === 'preview-seam') {
    if (seamRunning) {
      return Response.json(
        { success: false, error: 'The preview-seam agent is already running.' },
        { status: 409 },
      );
    }
    let body: { provider?: ProviderId; model?: string } | null = null;
    try {
      body = await req.json();
    } catch {
      /* empty body is fine */
    }
    startSeamAgent(body?.provider ?? 'cursor', body?.model);
    return Response.json({ success: true, started: true });
  }

  if (action === 'seam-apply') {
    const { applied, errors } = applySeamProposal();
    if (errors.length > 0) {
      return Response.json({ success: false, applied, errors }, { status: 500 });
    }
    const state = readState();
    state.steps.previewSeam = {
      status: 'done',
      finishedAt: new Date().toISOString(),
      detail: `Applied edits to ${applied.length} file(s)`,
    };
    writeState(state);
    return Response.json({ success: true, applied });
  }

  if (action === 'seam-discard') {
    discardSeamProposal();
    seamError = null;
    return Response.json({ success: true });
  }

  return Response.json({ success: false, error: `Unknown action "${action}"` }, { status: 400 });
}
