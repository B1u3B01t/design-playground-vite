import fs from 'fs';
import os from 'os';
import path from 'path';
import { describe, it, expect, beforeEach, afterAll } from 'vitest';

/**
 * Queue/store semantics for variant runs. The module keeps its state on
 * `globalThis` (ssrLoadModule-reload survival) and mirrors to a temp dir taken
 * from PG_VARIANT_RUNS_DIR — both are reset per test so runs can't leak
 * between tests or into the real dev `.playground-temp`.
 */

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-variant-runs-'));
process.env.PG_VARIANT_RUNS_DIR = TMP;

type RunsModule = typeof import('./variant-runs');

function resetSingleton(): void {
  delete (globalThis as { __pgVariantRuns?: unknown }).__pgVariantRuns;
}

async function loadModule(): Promise<RunsModule> {
  return import('./variant-runs');
}

/** A controllable executor: resolves when you call its release(). */
function deferredExecutor() {
  let release!: () => void;
  let started = false;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const execute = async () => {
    started = true;
    await gate;
  };
  return { execute, release, isStarted: () => started };
}

const INIT = {
  kind: 'generate' as const,
  prompt: 'p',
  provider: 'cursor',
  model: 'auto',
  count: 3,
};

/** Let the microtask/timer queue settle so pump() side effects land. */
const settle = () => new Promise((r) => setTimeout(r, 20));

beforeEach(() => {
  resetSingleton();
  fs.rmSync(path.join(TMP, 'variant-runs.json'), { force: true });
});

afterAll(() => {
  fs.rmSync(TMP, { recursive: true, force: true });
});

describe('variant run queue', () => {
  it('serializes runs on the same slot (FIFO)', async () => {
    const m = await loadModule();
    const a = deferredExecutor();
    const b = deferredExecutor();
    const runA = m.createRun({ ...INIT, slot: 'discover' });
    const runB = m.createRun({ ...INIT, slot: 'discover' });
    m.enqueueRun(runA.runId, a.execute);
    m.enqueueRun(runB.runId, b.execute);
    await settle();

    expect(a.isStarted()).toBe(true);
    expect(b.isStarted()).toBe(false); // same slot — must wait

    m.finishRun(runA.runId, 'done');
    a.release();
    await settle();
    expect(b.isStarted()).toBe(true);
    m.finishRun(runB.runId, 'done');
    b.release();
  });

  it('runs different slots in parallel, capped at 2', async () => {
    const m = await loadModule();
    const execs = [deferredExecutor(), deferredExecutor(), deferredExecutor()];
    const runs = ['a', 'b', 'c'].map((slot) => m.createRun({ ...INIT, slot }));
    runs.forEach((run, i) => m.enqueueRun(run.runId, execs[i].execute));
    await settle();

    expect(execs[0].isStarted()).toBe(true);
    expect(execs[1].isStarted()).toBe(true);
    expect(execs[2].isStarted()).toBe(false); // cap 2

    m.finishRun(runs[0].runId, 'done');
    execs[0].release();
    await settle();
    expect(execs[2].isStarted()).toBe(true);
    m.finishRun(runs[1].runId, 'done');
    m.finishRun(runs[2].runId, 'done');
    execs[1].release();
    execs[2].release();
  });

  it('reports queue position for waiting runs', async () => {
    const m = await loadModule();
    const a = deferredExecutor();
    const runA = m.createRun({ ...INIT, slot: 'discover' });
    m.enqueueRun(runA.runId, a.execute);
    await settle();
    const runB = m.createRun({ ...INIT, slot: 'discover' });
    m.enqueueRun(runB.runId, () => Promise.resolve());
    expect(m.queuePosition(runB.runId)).toBe(0); // next in line
    m.finishRun(runA.runId, 'done');
    m.finishRun(runB.runId, 'done');
    a.release();
    await settle();
  });

  it('a throwing executor settles the run as failed', async () => {
    const m = await loadModule();
    const run = m.createRun({ ...INIT, slot: 'discover' });
    m.enqueueRun(run.runId, () => Promise.reject(new Error('agent exploded')));
    await settle();
    const settled = m.getRun(run.runId);
    expect(settled?.status).toBe('failed');
    expect(settled?.error).toContain('agent exploded');
  });

  it('an executor that resolves without settling is failed defensively', async () => {
    const m = await loadModule();
    const run = m.createRun({ ...INIT, slot: 'discover' });
    m.enqueueRun(run.runId, () => Promise.resolve());
    await settle();
    const settled = m.getRun(run.runId);
    expect(settled?.status).toBe('failed');
    expect(settled?.error).toContain('without a result');
  });

  it('terminal runs cannot be updated or re-settled', async () => {
    const m = await loadModule();
    const run = m.createRun({ ...INIT, slot: 'discover' });
    m.finishRun(run.runId, 'done', { createdIds: ['x'] });
    m.updateRun(run.runId, { status: 'generating' });
    m.finishRun(run.runId, 'failed', { error: 'late timer' });
    const settled = m.getRun(run.runId);
    expect(settled?.status).toBe('done');
    expect(settled?.createdIds).toEqual(['x']);
    expect(settled?.error).toBeNull();
  });
});

describe('boot reconciliation', () => {
  it('marks runs that were live at shutdown as failed with plain copy', async () => {
    const m = await loadModule();
    const run = m.createRun({ ...INIT, slot: 'discover' });
    m.updateRun(run.runId, { status: 'generating', startedAt: Date.now() });

    // Simulate a dev-server restart: fresh singleton, same mirror on disk.
    resetSingleton();
    const m2 = await loadModule();
    const revived = m2.getRun(run.runId);
    expect(revived?.status).toBe('failed');
    expect(revived?.error).toContain('restarted');
  });

  it('leaves finished runs untouched across restarts', async () => {
    const m = await loadModule();
    const run = m.createRun({ ...INIT, slot: 'discover' });
    m.finishRun(run.runId, 'done', { createdIds: ['card-grid'] });

    resetSingleton();
    const m2 = await loadModule();
    const revived = m2.getRun(run.runId);
    expect(revived?.status).toBe('done');
    expect(revived?.createdIds).toEqual(['card-grid']);
  });

  it('survives a corrupt mirror', async () => {
    fs.mkdirSync(TMP, { recursive: true });
    fs.writeFileSync(path.join(TMP, 'variant-runs.json'), '{not json', 'utf-8');
    const m = await loadModule();
    expect(m.listRuns()).toEqual([]);
    const run = m.createRun({ ...INIT, slot: 'discover' });
    expect(m.getRun(run.runId)?.status).toBe('queued');
    m.finishRun(run.runId, 'done');
  });
});
