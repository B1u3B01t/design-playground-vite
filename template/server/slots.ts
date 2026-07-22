import fs from 'fs';
import path from 'path';

import { guardMutatingRoute, guardDevOnlyRoute } from '../lib/api-guard';
import { resolvePlaygroundDir } from '../lib/resolve-playground-dir';
import { primaryComponentRoot } from '../lib/host-paths';
import { spawnAgent, resolveAgentModel, type ProviderId } from '../lib/providers';
import { rewriteVariantImports } from '../plugin/variants';
import { getViteServer } from './router';
import { createRun, updateRun, finishRun, enqueueRun } from './variant-runs';

/**
 * Swappable-section ("slot") management — the server half of point-and-pick.
 *
 * A slot declares one host component as swappable (slots.json). Historically
 * hand-authored; this route lets the CLIENT create one from a click in a page
 * preview: the pick pipeline sends candidate component names, `?action=resolve`
 * maps them to source files and checks each is actually swappable (some src
 * importer matches the plugin's rewrite shape), and POST writes the entry —
 * usable immediately (the plugin re-reads slots.json via an mtime cache, and
 * this route invalidates the module graph so open previews re-render through
 * the new rewrite; no dev-server restart).
 *
 * Slot creation never blocks on understanding the component: a background
 * "enrich" run (the Phase-1 queue) summarizes the props into `dataHint` +
 * `props[]` afterwards — the generation prompt has a fallback until then.
 *
 * GET                       → { slots: SlotRecord[] } (full objects, incl. labels)
 * POST ?action=resolve      → { candidates } for a list of component names
 * POST { name, path, export, rootClassName? } → create slot
 * PATCH { slot, dataHint?, props?, label? }   → update slot fields
 * DELETE { slot }           → remove the entry (variant files are left alone)
 */

export interface SlotRecord {
  slot: string;
  moduleSuffix: string;
  export: string;
  module?: string;
  rootClassName?: string;
  dataHint?: string;
  /** Human name for UI ("Discovery panel") — never show `slot` ids to users. */
  label?: string;
  /** Prop names the component consumes (drives the props-coverage rule). */
  props?: string[];
  /** Measured width (px) of the component's pane at pick time. */
  rootWidth?: number;
}

const HOST_ROOT = process.cwd();
const SRC_DIR = path.join(HOST_ROOT, primaryComponentRoot());
const PG_DIR = resolvePlaygroundDir();
const SLOTS_FILE = path.join(PG_DIR, 'variants', 'slots.json');
const DISCOVERY_FILE = path.join(PG_DIR, 'discovery.json');
const SLOT_ID_PATTERN = /^[a-z][a-z0-9-]{0,39}$/;
const NAME_PATTERN = /^[A-Z][A-Za-z0-9]{1,63}$/;
const MAX_FILE_BYTES = 400_000;
const ENRICH_TIMEOUT_MS = 4 * 60 * 1000;

// ---------------------------------------------------------------------------
// slots.json IO — serialized writes (promise-chain mutex, one dev-server
// owner) + atomic tmp+rename so concurrent readers never see partial JSON.
// ---------------------------------------------------------------------------

const g = globalThis as typeof globalThis & { __pgSlotsLock?: Promise<unknown> };

function withSlotsLock<T>(fn: () => Promise<T> | T): Promise<T> {
  const prev = g.__pgSlotsLock ?? Promise.resolve();
  const next = prev.then(fn, fn);
  g.__pgSlotsLock = next.catch(() => undefined);
  return next;
}

export function readSlotRecords(): SlotRecord[] {
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(SLOTS_FILE, 'utf-8'));
    return Array.isArray(parsed)
      ? (parsed.filter(
          (s) =>
            s &&
            typeof (s as SlotRecord).slot === 'string' &&
            typeof (s as SlotRecord).moduleSuffix === 'string' &&
            typeof (s as SlotRecord).export === 'string',
        ) as SlotRecord[])
      : [];
  } catch {
    return [];
  }
}

function writeSlotRecords(records: SlotRecord[]): void {
  fs.mkdirSync(path.dirname(SLOTS_FILE), { recursive: true });
  const tmp = `${SLOTS_FILE}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(records, null, 2) + '\n', 'utf-8');
  fs.renameSync(tmp, SLOTS_FILE);
}

/** After slots change, invalidate the module graph so FRESH loads (spawned
 * variant iframes, remounts) re-transform with the new slot list. Deliberately
 * NO `full-reload` broadcast: that reloads every connected client INCLUDING
 * the playground tab itself — killing the picker/toast mid-interaction.
 * Already-open plain previews keep stale (rewrite-free) code until their next
 * reload, which is invisible: without a variant param the rewrite is a no-op. */
function reloadHostModules(): void {
  const server = getViteServer();
  if (!server) return;
  try {
    server.moduleGraph.invalidateAll();
  } catch {
    /* best-effort */
  }
}

// ---------------------------------------------------------------------------
// Name → source resolution
// ---------------------------------------------------------------------------

/** All src/ component files, bounded walk (no node_modules under src). */
function walkSrcFiles(): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (/\.(tsx|ts)$/.test(entry.name) && !/\.test\.|\.spec\./.test(entry.name)) {
        out.push(full);
      }
    }
  };
  walk(SRC_DIR);
  return out;
}

function readSmall(file: string): string | null {
  try {
    if (fs.statSync(file).size > MAX_FILE_BYTES) return null;
    return fs.readFileSync(file, 'utf-8');
  } catch {
    return null;
  }
}

interface ResolveCandidate {
  name: string;
  /** Repo-relative source path, e.g. "src/sections/discovery/components/discovery-panel.tsx". */
  path: string;
  export: string;
  swappable: boolean;
  /** Machine reason when not swappable — the UI translates to plain language. */
  reason?: 'no-plain-import' | 'already-a-slot';
  /** Existing slot id + label when reason === 'already-a-slot' — lets the UI
   * select that section instead of dead-ending. */
  existingSlot?: string;
  existingLabel?: string;
}

function moduleSuffixFor(repoRelPath: string): string {
  return repoRelPath.replace(/^src\//, '').replace(/\.(tsx|ts)$/, '');
}

/** Does any OTHER src module import this export in the plugin-rewritable shape? */
function isSwappable(files: string[], selfAbs: string, suffix: string, exportName: string): boolean {
  const probe = [{ slot: 'probe', moduleSuffix: suffix, export: exportName }];
  for (const file of files) {
    if (file === selfAbs) continue;
    const content = readSmall(file);
    if (!content || !content.includes(exportName)) continue;
    if (rewriteVariantImports(content, probe) !== null) return true;
  }
  return false;
}

/** discovery.json child-component hints: name → repo-relative paths. */
function discoveryHints(): Map<string, Set<string>> {
  const hints = new Map<string, Set<string>>();
  try {
    const parsed = JSON.parse(fs.readFileSync(DISCOVERY_FILE, 'utf-8')) as {
      entries?: Array<{
        name?: string;
        path?: string;
        childComponents?: Array<{ name?: string; path?: string }>;
      }>;
    };
    const add = (name?: string, p?: string) => {
      if (!name || !p) return;
      if (!hints.has(name)) hints.set(name, new Set());
      hints.get(name)!.add(p);
    };
    for (const entry of parsed.entries ?? []) {
      add(entry.name, entry.path);
      for (const child of entry.childComponents ?? []) add(child.name, child.path);
    }
  } catch {
    /* no discovery data — grep tier still works */
  }
  return hints;
}

function resolveNames(names: string[]): ResolveCandidate[] {
  const files = walkSrcFiles();
  const hints = discoveryHints();
  const slots = readSlotRecords();
  const results: ResolveCandidate[] = [];

  for (const name of names) {
    if (!NAME_PATTERN.test(name)) continue;
    // Runtime fiber names are often the INNER function of a memo/forwardRef
    // wrapper (e.g. fiber says "DiscoveryPanelImpl", the export is
    // "DiscoveryPanel" = memo(DiscoveryPanelImpl)) — so accept either a direct
    // export of `name`, or an export that wraps `name`.
    const directExportRe = new RegExp(`export\\s+(?:function|const)\\s+${name}\\b`);
    const definitionRe = new RegExp(`(?:function|const)\\s+${name}\\b`);
    const wrapperExportRe = new RegExp(
      `export\\s+const\\s+([A-Z][A-Za-z0-9]*)\\s*=\\s*(?:React\\.)?(?:memo|forwardRef)\\(\\s*${name}\\b`,
    );
    // Tier 1: discovery hints (verified against the file); Tier 2: full grep.
    const hinted = [...(hints.get(name) ?? [])].map((p) => path.join(HOST_ROOT, p));
    const pool = new Set<string>([...hinted, ...files]);
    for (const file of pool) {
      const content = readSmall(file);
      if (!content || !definitionRe.test(content)) continue;
      let exportName: string | null = null;
      if (directExportRe.test(content)) exportName = name;
      else {
        const wrapped = content.match(wrapperExportRe);
        if (wrapped) exportName = wrapped[1];
      }
      if (!exportName) continue; // defined here but never exported — not swappable
      const repoRel = path.relative(HOST_ROOT, file).split(path.sep).join('/');
      if (!repoRel.startsWith('src/')) continue;
      const suffix = moduleSuffixFor(repoRel);
      const existing = slots.find((s) => s.moduleSuffix === suffix && s.export === exportName);
      if (existing) {
        results.push({
          name,
          path: repoRel,
          export: exportName,
          swappable: false,
          reason: 'already-a-slot',
          existingSlot: existing.slot,
          existingLabel: existing.label ?? existing.slot,
        });
        continue;
      }
      const swappable = isSwappable(files, file, suffix, exportName);
      results.push({
        name,
        path: repoRel,
        export: exportName,
        swappable,
        reason: swappable ? undefined : 'no-plain-import',
      });
    }
  }
  return results;
}

// ---------------------------------------------------------------------------
// Slot creation helpers
// ---------------------------------------------------------------------------

function kebab(name: string): string {
  return name
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
}

function humanize(name: string): string {
  const words = name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** Background props-summary for a new slot — the generation prompt has a
 * fallback until this lands, so slot creation never waits on an agent. */
function enqueueEnrichRun(slotId: string, repoRelPath: string, exportName: string): void {
  const providerId: ProviderId = 'cursor';
  let model: string;
  try {
    model = resolveAgentModel(providerId, undefined);
  } catch {
    return; // no provider — slot simply stays un-enriched
  }
  const run = createRun({
    kind: 'enrich',
    slot: slotId,
    prompt: `summarize props of ${exportName}`,
    provider: providerId,
    model,
    count: 0,
  });
  enqueueRun(run.runId, async () => {
    updateRun(run.runId, { status: 'generating', startedAt: Date.now() });
    const prompt = [
      `Read the file "${repoRelPath}".`,
      `Summarize the props of the exported component "${exportName}" for another AI that will`,
      `REIMPLEMENT this component's layout from the same props.`,
      `Respond with ONLY a single-line JSON object, no markdown fences, shaped exactly:`,
      `{"dataHint":"<max 120 words: each prop, its shape, which fields matter for layout; call out callbacks>","props":["propA","propB"]}`,
    ].join('\n');

    const output = await new Promise<string>((resolve, reject) => {
      let child: ReturnType<typeof spawnAgent>;
      try {
        child = spawnAgent(providerId, { model }, HOST_ROOT);
      } catch (err) {
        reject(err instanceof Error ? err : new Error('spawn failed'));
        return;
      }
      updateRun(run.runId, { childPid: child.pid ?? null });
      let stdout = '';
      const timer = setTimeout(() => {
        try {
          child.kill('SIGTERM');
        } catch {
          /* gone */
        }
      }, ENRICH_TIMEOUT_MS);
      child.stdout?.on('data', (d: Buffer) => {
        stdout += d.toString();
      });
      child.stdin?.write(prompt);
      child.stdin?.end();
      child.on('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });
      child.on('close', () => {
        clearTimeout(timer);
        updateRun(run.runId, { childPid: null });
        resolve(stdout);
      });
    });

    // The JSON object is somewhere in the agent's prose — take the last one.
    const matches = output.match(/\{[^{}]*"dataHint"[\s\S]*?\}/g);
    const parsed = (() => {
      for (const candidate of (matches ?? []).reverse()) {
        try {
          return JSON.parse(candidate) as { dataHint?: string; props?: string[] };
        } catch {
          continue;
        }
      }
      return null;
    })();
    if (!parsed?.dataHint) {
      finishRun(run.runId, 'failed', { error: 'Could not summarize this section.' });
      return;
    }
    await withSlotsLock(() => {
      const records = readSlotRecords();
      const target = records.find((s) => s.slot === slotId);
      if (!target) return; // slot deleted meanwhile
      target.dataHint = String(parsed.dataHint).slice(0, 2000);
      if (Array.isArray(parsed.props)) {
        target.props = parsed.props
          .filter((p): p is string => typeof p === 'string' && /^[a-zA-Z_$][\w$]*$/.test(p))
          .slice(0, 40);
      }
      writeSlotRecords(records);
    });
    finishRun(run.runId, 'done');
  });
}

// ---------------------------------------------------------------------------
// Handlers
// ---------------------------------------------------------------------------

export async function GET(req: Request): Promise<Response> {
  const blocked = guardDevOnlyRoute(req);
  if (blocked) return blocked;
  return Response.json({ success: true, slots: readSlotRecords() });
}

export async function POST(req: Request): Promise<Response> {
  const blocked = guardMutatingRoute(req);
  if (blocked) return blocked;

  const url = new URL(req.url);
  if (url.searchParams.get('action') === 'resolve') {
    const body = (await req.json().catch(() => null)) as { names?: string[] } | null;
    const names = (body?.names ?? []).filter((n): n is string => typeof n === 'string').slice(0, 12);
    return Response.json({ success: true, candidates: resolveNames(names) });
  }

  const body = (await req.json().catch(() => null)) as {
    name?: string;
    path?: string;
    export?: string;
    rootClassName?: string;
    /** Measured width (px) of the picked component's box — grounds the
     * container-size guidance in the generation prompt. */
    rootWidth?: number;
  } | null;

  const exportName = (body?.export ?? body?.name ?? '').trim();
  const repoRel = (body?.path ?? '').trim().split(path.sep).join('/');
  if (!NAME_PATTERN.test(exportName)) {
    return Response.json({ success: false, error: 'Invalid component name' }, { status: 400 });
  }
  if (!repoRel.startsWith('src/') || repoRel.includes('..') || !/\.(tsx|ts)$/.test(repoRel)) {
    return Response.json({ success: false, error: 'Invalid source path' }, { status: 400 });
  }
  const abs = path.resolve(HOST_ROOT, repoRel);
  if (!abs.startsWith(SRC_DIR + path.sep) || !fs.existsSync(abs)) {
    return Response.json({ success: false, error: 'Source file not found' }, { status: 404 });
  }
  const content = readSmall(abs) ?? '';
  if (!new RegExp(`export\\s+(?:function|const)\\s+${exportName}\\b`).test(content)) {
    return Response.json(
      { success: false, error: `"${exportName}" is not exported from that file` },
      { status: 400 },
    );
  }

  const suffix = moduleSuffixFor(repoRel);
  const result = await withSlotsLock(() => {
    const records = readSlotRecords();
    const existing = records.find((s) => s.moduleSuffix === suffix && s.export === exportName);
    if (existing) {
      return {
        status: 409 as const,
        error: `That part is already changeable as "${existing.label ?? existing.slot}".`,
      };
    }
    let slotId = kebab(exportName);
    if (!SLOT_ID_PATTERN.test(slotId)) slotId = `section-${records.length + 1}`;
    while (records.some((s) => s.slot === slotId)) slotId = `${slotId}-2`;

    const record: SlotRecord = {
      slot: slotId,
      moduleSuffix: suffix,
      export: exportName,
      module: `@/${suffix}`,
      label: humanize(exportName),
      ...(body?.rootClassName && typeof body.rootClassName === 'string'
        ? { rootClassName: body.rootClassName.slice(0, 500) }
        : {}),
      ...(typeof body?.rootWidth === 'number' && body.rootWidth > 100 && body.rootWidth < 4000
        ? { rootWidth: Math.round(body.rootWidth) }
        : {}),
    };
    records.push(record);
    writeSlotRecords(records);
    return { status: 200 as const, record };
  });

  if (result.status !== 200) {
    return Response.json({ success: false, error: result.error }, { status: result.status });
  }

  // Open previews re-render through the new rewrite; background props summary.
  reloadHostModules();
  enqueueEnrichRun(result.record.slot, repoRel, exportName);

  return Response.json({ success: true, slot: result.record });
}

export async function PATCH(req: Request): Promise<Response> {
  const blocked = guardMutatingRoute(req);
  if (blocked) return blocked;

  const body = (await req.json().catch(() => null)) as {
    slot?: string;
    dataHint?: string;
    props?: string[];
    label?: string;
  } | null;
  const slotId = (body?.slot ?? '').trim();
  if (!SLOT_ID_PATTERN.test(slotId)) {
    return Response.json({ success: false, error: 'Invalid slot' }, { status: 400 });
  }

  const updated = await withSlotsLock(() => {
    const records = readSlotRecords();
    const target = records.find((s) => s.slot === slotId);
    if (!target) return null;
    if (typeof body?.dataHint === 'string') target.dataHint = body.dataHint.slice(0, 2000);
    if (typeof body?.label === 'string') target.label = body.label.slice(0, 80);
    if (Array.isArray(body?.props)) {
      target.props = body.props
        .filter((p): p is string => typeof p === 'string' && /^[a-zA-Z_$][\w$]*$/.test(p))
        .slice(0, 40);
    }
    writeSlotRecords(records);
    return target;
  });

  if (!updated) {
    return Response.json({ success: false, error: `Unknown slot '${slotId}'` }, { status: 404 });
  }
  return Response.json({ success: true, slot: updated });
}

export async function DELETE(req: Request): Promise<Response> {
  const blocked = guardMutatingRoute(req);
  if (blocked) return blocked;

  const body = (await req.json().catch(() => null)) as { slot?: string } | null;
  const slotId = (body?.slot ?? '').trim();
  if (!SLOT_ID_PATTERN.test(slotId)) {
    return Response.json({ success: false, error: 'Invalid slot' }, { status: 400 });
  }

  const removed = await withSlotsLock(() => {
    const records = readSlotRecords();
    const idx = records.findIndex((s) => s.slot === slotId);
    if (idx === -1) return false;
    records.splice(idx, 1);
    writeSlotRecords(records);
    return true;
  });

  if (!removed) {
    return Response.json({ success: false, error: `Unknown slot '${slotId}'` }, { status: 404 });
  }
  reloadHostModules();
  return Response.json({ success: true });
}
