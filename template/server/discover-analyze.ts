
import fs from 'fs';
import path from 'path';
import { DISCOVERY_MANIFEST_FILENAME } from '../lib/constants';
import { resolvePlaygroundDir } from '../lib/resolve-playground-dir';
import { discoveryAnalyzePrompt } from '../prompts/discovery-analyze.prompt';
import { fetchPropsSnapshot } from '../lib/props-fetchers.server';
import type { ProviderId } from '../lib/providers';
import { spawnAgent, getProviderNotFoundMessage, getProviderDisplayName } from '../lib/providers';
import { guardMutatingRoute } from '../lib/api-guard';
import { regenerateRegistryModule } from './registry-sync';
import { withDiscoveryLock } from './discovery-file-lock';

/**
 * Discovery Analyze API — prepares a single discovered component
 * for the playground by running an agent CLI (Cursor or Claude Code).
 *
 * POST: Analyze a component, create wrapper file, update discovery.json
 * DELETE: Remove a discovered component wrapper and reset its status
 */

const LOG_PREFIX = '[Playground][analyze]';
const DEBUG = process.env.NODE_ENV !== 'production';
const log = (...args: unknown[]) => { if (DEBUG) console.log(LOG_PREFIX, ...args); };

// ---------------------------------------------------------------------------
// Path resolution
// ---------------------------------------------------------------------------

const PLAYGROUND_DIR = resolvePlaygroundDir();
const DISCOVERY_JSON_PATH = path.join(PLAYGROUND_DIR, DISCOVERY_MANIFEST_FILENAME);
const DATA_DIR = path.join(PLAYGROUND_DIR, 'data');
const TEMP_DIR = path.join(process.cwd(), '.playground-temp');

// Track in-progress analyses to prevent duplicates
const analyzingIds = new Set<string>();

interface DiscoveryEntry {
  id: string;
  name: string;
  path: string;
  type: 'page' | 'component';
  status: string;
  parentId?: string;
  childComponents?: { name: string; path: string }[];
  analysis?: {
    discoveredFilename?: string;
    componentName?: string;
    [key: string]: unknown;
  };
}

/**
 * The structured analysis the agent prints as `ANALYSIS_RESULT: {json}`. The
 * agent no longer edits registry.tsx/discovery.json — the route validates this
 * and owns both.
 */
interface AnalysisResult {
  registryId: string;
  label: string;
  importPath?: string;
  exportName?: string;
  propsInterface?: string;
  sourcePath?: string;
  size?: string;
  parentId?: string;
  childComponents?: string[];
  mockDataName?: string;
  skipped?: { reason: string };
}

const VALID_REGISTRY_ID_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** Project-root-relative path the agent writes its analysis result to. */
function analysisResultRelPath(id: string): string {
  const safe = id.replace(/[^a-zA-Z0-9_-]/g, '_');
  return `.playground-temp/analysis-result-${safe}.json`;
}

/**
 * Read (and remove) the agent-written result file. The file is the PRIMARY
 * channel: agent CLIs reliably write files but tend to summarize their final
 * message, swallowing the literal `ANALYSIS_RESULT:` stdout line.
 */
function readAnalysisResultFile(id: string): AnalysisResult | null {
  const file = path.join(process.cwd(), analysisResultRelPath(id));
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as AnalysisResult;
    fs.rmSync(file, { force: true });
    if (parsed && typeof parsed === 'object') return parsed;
  } catch {
    // Absent or unparseable — fall back to the stdout marker.
  }
  return null;
}

/**
 * Extract and parse the last `ANALYSIS_RESULT: {json}` line from agent stdout.
 * Returns null when absent or unparseable.
 */
function parseAnalysisResult(stdout: string): AnalysisResult | null {
  const lines = stdout.split('\n');
  // Walk from the end so a re-printed line wins.
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i];
    const idx = line.indexOf('ANALYSIS_RESULT:');
    if (idx === -1) continue;
    const jsonPart = line.slice(idx + 'ANALYSIS_RESULT:'.length).trim();
    try {
      const parsed = JSON.parse(jsonPart) as AnalysisResult;
      if (parsed && typeof parsed === 'object') return parsed;
    } catch {
      // Try the next candidate line.
    }
  }
  return null;
}

/** Validate a success-shaped analysis result. Returns an error string or null. */
function validateAnalysis(a: AnalysisResult): string | null {
  if (typeof a.registryId !== 'string' || !VALID_REGISTRY_ID_RE.test(a.registryId)) {
    return `invalid registryId "${String(a.registryId)}"`;
  }
  if (typeof a.label !== 'string' || a.label.length === 0) {
    return 'missing label';
  }
  if (typeof a.importPath !== 'string' || a.importPath.length === 0) {
    return 'missing importPath';
  }
  const exportName = a.exportName || 'default';
  if (exportName !== 'default' && !/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(exportName)) {
    return `invalid exportName "${exportName}"`;
  }
  if (a.size != null && !['default', 'laptop', 'tablet', 'mobile'].includes(a.size)) {
    return `invalid size "${a.size}"`;
  }
  return null;
}

function toKebabCase(str: string): string {
  return str
    .replace(/([a-z])([A-Z])/g, '$1-$2')
    .replace(/\s+/g, '-')
    .toLowerCase();
}

const MOCK_DATA_CLEAN_NAME_RE = /^[A-Za-z0-9._-]+$/;

/**
 * Resolve `${cleanName}.mockData.ts` inside DATA_DIR from a component name.
 * `.replace(/\s+/g, '')` alone does NOT strip `/` or `..`, so a crafted entry
 * name could escape DATA_DIR when the path is unlinked/checked. Reject any name
 * that isn't a plain filename token and assert containment. Returns null when
 * the name is unsafe.
 */
function resolveMockDataPath(name: string): string | null {
  const cleanName = name.replace(/\s+/g, '');
  if (!MOCK_DATA_CLEAN_NAME_RE.test(cleanName)) return null;
  const resolved = path.resolve(DATA_DIR, `${cleanName}.mockData.ts`);
  if (!resolved.startsWith(path.resolve(DATA_DIR) + path.sep)) return null;
  return resolved;
}

// ---------------------------------------------------------------------------
// POST — analyze a specific component
// ---------------------------------------------------------------------------

export async function POST(req: Request) {
  const blocked = guardMutatingRoute(req);
  if (blocked) return blocked;

  let body: { id?: string; path?: string; name?: string; type?: 'page' | 'component'; model?: string; parentId?: string; provider?: ProviderId; deferRegistry?: boolean } | null = null;

  try {
    body = await req.json();
  } catch {
    return Response.json(
      { success: false, error: 'Invalid JSON body' },
      { status: 400 },
    );
  }

  if (!body?.id || !body?.path || !body?.name || !body?.type) {
    return Response.json(
      { success: false, error: 'Missing required fields: id, path, name, type' },
      { status: 400 },
    );
  }

  const { id, name, type, model, parentId } = body;
  const providerId: ProviderId = body.provider ?? 'cursor';
  const componentPath = body.path;
  const deferRegistry = body.deferRegistry === true;

  log(` POST — analyzing component "${name}" (id=${id}, type=${type})`);
  log(`   Source: ${componentPath}`);

  if (analyzingIds.has(id)) {
    console.warn(`${LOG_PREFIX} Analysis already in progress for "${name}" — rejecting`);
    return Response.json(
      { success: false, error: `Analysis already in progress for "${name}"` },
      { status: 409 },
    );
  }

  // Ensure data directory exists
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    log(` Created data directory`);
  }

  const playgroundRelPath = path.relative(process.cwd(), PLAYGROUND_DIR).replace(/\\/g, '/');

  // Try to fetch a real-data snapshot so the agent can use live values for mock props.
  let propsSnapshot: Record<string, unknown> | undefined;
  try {
    const snapshot = await fetchPropsSnapshot(id);
    if (snapshot) {
      propsSnapshot = snapshot;
      log(` Got real props snapshot for "${id}" — injecting into prompt`);
    }
  } catch (e) {
    console.warn(`${LOG_PREFIX} Props snapshot fetch failed for "${id}" — continuing without it:`, e);
  }

  // The result file is the primary reporting channel — clear any stale one.
  fs.mkdirSync(TEMP_DIR, { recursive: true });
  fs.rmSync(path.join(process.cwd(), analysisResultRelPath(id)), { force: true });

  const prompt = discoveryAnalyzePrompt({
    id,
    name,
    componentPath,
    type,
    playgroundDir: playgroundRelPath,
    resultFile: analysisResultRelPath(id),
    propsSnapshot,
    parentId,
  });

  log(` Generated analysis prompt (${prompt.length} chars)`);

  analyzingIds.add(id);

  const providerName = getProviderDisplayName(providerId);
  if (model) log(` Using model: ${model}`);
  log(` Using provider: ${providerName}`);

  const startTime = Date.now();

  return new Promise<Response>((resolve) => {
    try {
      const agentProcess = spawnAgent(providerId, {
        model,
        ...(providerId === 'claude-code' ? { claudeDetailedStdout: false } : {}),
        ...(providerId === 'codex' ? { codexDetailedStdout: false } : {}),
      }, process.cwd());

      log(` Agent process started — PID=${agentProcess.pid}`);

      let stdout = '';
      let stderr = '';

      agentProcess.stdout?.on('data', (data: Buffer) => {
        const chunk = data.toString();
        stdout += chunk;
        const lines = chunk.trim().split('\n');
        for (const line of lines) {
          if (line.trim()) log(` [stdout] ${line}`);
        }
      });

      agentProcess.stderr?.on('data', (data: Buffer) => {
        const chunk = data.toString();
        stderr += chunk;
        const lines = chunk.trim().split('\n');
        for (const line of lines) {
          if (line.trim()) log(` [stderr] ${line}`);
        }
      });

      agentProcess.stdin?.write(prompt);
      agentProcess.stdin?.end();
      log(` Prompt written to stdin and closed`);

      agentProcess.on('close', async (code) => {
        const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
        log(` Agent exited — code=${code}, elapsed=${elapsed}s`);
        log(`   stdout: ${stdout.length} chars, stderr: ${stderr.length} chars`);

        analyzingIds.delete(id);

        if (code !== 0) {
          console.error(`${LOG_PREFIX} Analysis failed for "${name}" — code=${code}`);
          if (stderr) console.error(`${LOG_PREFIX} stderr: ${stderr.slice(0, 1000)}`);
          resolve(Response.json(
            { success: false, error: stderr || `${providerName} agent exited with code ${code}` },
            { status: 500 },
          ));
          return;
        }

        // The agent no longer edits registry.tsx/discovery.json. It reports
        // through the result file (primary) or a single `ANALYSIS_RESULT:
        // {json}` stdout line (fallback). A missing/invalid result is a hard
        // failure (no more silent exit-0 "success").
        const analysis = readAnalysisResultFile(id) ?? parseAnalysisResult(stdout);
        if (!analysis) {
          console.error(`${LOG_PREFIX} No analysis result (file or stdout line) from agent for "${name}"`);
          resolve(Response.json(
            {
              success: false,
              error:
                'Analysis completed but the agent reported no result (neither the ' +
                'result file nor an ANALYSIS_RESULT line). The component was not added.',
            },
            { status: 500 },
          ));
          return;
        }

        const isSkipped = !!analysis.skipped;
        if (!isSkipped) {
          const invalid = validateAnalysis(analysis);
          if (invalid) {
            console.error(`${LOG_PREFIX} Invalid ANALYSIS_RESULT for "${name}": ${invalid}`);
            resolve(Response.json(
              { success: false, error: `Invalid analysis result: ${invalid}` },
              { status: 500 },
            ));
            return;
          }
        }

        // Log mock-data presence for debugging.
        if (fs.existsSync(DATA_DIR)) {
          log(` Data dir contents: [${fs.readdirSync(DATA_DIR).join(', ')}]`);
        }

        // Write the analysis into discovery.json + set status; promote children.
        // Serialized via withDiscoveryLock: concurrent Adds each rewrite the
        // whole manifest, and unserialized read-modify-write loses entries.
        let entry: DiscoveryEntry | null = null;
        const childEntries: DiscoveryEntry[] = [];
        try {
          await withDiscoveryLock(async () => {
          // discovery.json is now populated on demand by enrich-on-add: a purely
          // STATIC entry (from the free scan) has no stored record yet, and the
          // manifest itself may not exist. Read what's there (or start fresh),
          // then upsert this entry so a static entry can be added directly.
          let data: { version?: number; scannedAt?: string; entries?: DiscoveryEntry[] };
          try {
            data = JSON.parse(fs.readFileSync(DISCOVERY_JSON_PATH, 'utf-8'));
          } catch {
            data = { version: 1, scannedAt: new Date().toISOString(), entries: [] };
          }
          if (!Array.isArray(data.entries)) data.entries = [];

          entry = data.entries.find((e: DiscoveryEntry) => e.id === id) || null;

          if (!entry) {
            // Insert a record for this static entry from the request context so the
            // analysis below has something to attach to.
            entry = {
              id,
              name,
              path: componentPath,
              type,
              status: 'discovered',
              ...(parentId ? { parentId } : {}),
            };
            data.entries.push(entry);
            log(` Inserted new entry "${id}" for enrich-on-add`);
          }

          {
            if (isSkipped) {
              entry.status = 'skipped';
              entry.analysis = {
                registryId: analysis.registryId,
                componentName: analysis.registryId,
                skippedReason: analysis.skipped?.reason ?? 'skipped',
              };
            } else {
              entry.status = 'added';
              entry.analysis = {
                registryId: analysis.registryId,
                componentName: analysis.registryId,
                label: analysis.label,
                importPath: analysis.importPath,
                exportName: analysis.exportName || 'default',
                propsInterface: analysis.propsInterface ?? '',
                sourcePath: analysis.sourcePath || analysis.importPath,
                size: analysis.size,
                mockDataName: analysis.mockDataName ?? name.replace(/\s+/g, ''),
                childComponents: analysis.childComponents,
                // Compat: the discovery modal type references these.
                showcasePath: analysis.sourcePath || analysis.importPath,
              };
              // Preserve an existing parentId; otherwise honor the analysis's.
              if (!entry.parentId && analysis.parentId) entry.parentId = analysis.parentId;
            }
            log(` Updated entry "${name}" — status=${entry.status}`);
          }

          // Promote scan-time child components (with paths) to top-level entries.
          if (entry?.childComponents && entry.childComponents.length > 0) {
            const existingIds = new Set((data.entries || []).map((e: DiscoveryEntry) => e.id));
            for (const child of entry.childComponents) {
              const childId = `${id}--${toKebabCase(child.name)}`;
              if (!existingIds.has(childId)) {
                const childEntry: DiscoveryEntry = {
                  id: childId,
                  name: child.name,
                  path: child.path,
                  type: 'component',
                  parentId: id,
                  status: 'discovered',
                };
                data.entries.push(childEntry);
                childEntries.push(childEntry);
                existingIds.add(childId);
                log(` Promoted child component "${child.name}" as "${childId}"`);
              }
            }
          }

          fs.writeFileSync(DISCOVERY_JSON_PATH, JSON.stringify(data, null, 2) + '\n', 'utf-8');
          });
        } catch (e) {
          console.error(`${LOG_PREFIX} Error updating discovery.json after analysis:`, e);
          resolve(Response.json(
            { success: false, error: 'Analysis completed but discovery.json could not be updated' },
            { status: 500 },
          ));
          return;
        }

        // Regenerate registry.generated.ts unless the caller defers it (Add-All
        // batches the regen into a single final commit → one HMR reload).
        if (!deferRegistry) {
          try {
            const result = await regenerateRegistryModule();
            log(` Regenerated registry — written=${result.written}, skipped=${result.skipped.length}`);
          } catch (e) {
            console.error(`${LOG_PREFIX} Registry regeneration failed:`, e);
          }
        }

        resolve(Response.json({
          success: true,
          entry,
          childEntries,
          deferredRegistry: deferRegistry,
        }));
      });

      agentProcess.on('error', (error) => {
        const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
        console.error(`${LOG_PREFIX} Agent process error after ${elapsed}s:`, error.message);

        analyzingIds.delete(id);
        const message = error.message.includes('ENOENT')
          ? getProviderNotFoundMessage(providerId)
          : error.message;
        resolve(Response.json({ success: false, error: message }, { status: 500 }));
      });
    } catch (spawnError) {
      console.error(`${LOG_PREFIX} Failed to spawn agent:`, spawnError);
      analyzingIds.delete(id);
      const message = spawnError instanceof Error ? spawnError.message : `Failed to spawn ${providerName} agent`;
      resolve(Response.json({ success: false, error: message }, { status: 500 }));
    }
  });
}

// ---------------------------------------------------------------------------
// DELETE — remove a discovered component
// ---------------------------------------------------------------------------

export async function DELETE(req: Request) {
  const blocked = guardMutatingRoute(req);
  if (blocked) return blocked;

  let body: { id?: string } | null = null;
  try {
    body = await req.json();
  } catch {
    return Response.json({ success: false, error: 'Invalid JSON body' }, { status: 400 });
  }

  if (!body?.id) {
    return Response.json({ success: false, error: 'Missing required field: id' }, { status: 400 });
  }

  const { id } = body;
  log(` DELETE — removing discovered component "${id}"`);

  try {
    const outcome = await withDiscoveryLock(() => {
      if (!fs.existsSync(DISCOVERY_JSON_PATH)) {
        return { status: 404, error: 'discovery.json not found' };
      }

      const data = JSON.parse(fs.readFileSync(DISCOVERY_JSON_PATH, 'utf-8'));
      const entry = (data.entries || []).find((e: DiscoveryEntry) => e.id === id);

      if (!entry) {
        console.warn(`${LOG_PREFIX} Entry "${id}" not found for deletion`);
        return { status: 404, error: `Entry "${id}" not found` };
      }

      // Delete mock data file if it exists. The path is derived from the stored
      // entry name — resolve it through a containment check so a poisoned name
      // (e.g. "../../secret") can never unlink a file outside DATA_DIR.
      const mockDataPath = resolveMockDataPath(entry.name as string);
      if (mockDataPath && fs.existsSync(mockDataPath)) {
        fs.unlinkSync(mockDataPath);
        log(` Deleted mock data file: ${path.basename(mockDataPath)}`);
      }

      // Reset entry status
      entry.status = 'discovered';
      delete entry.analysis;

      fs.writeFileSync(DISCOVERY_JSON_PATH, JSON.stringify(data, null, 2) + '\n', 'utf-8');
      log(` Reset entry "${id}" to discovered`);
      return null;
    });
    if (outcome) {
      return Response.json({ success: false, error: outcome.error }, { status: outcome.status });
    }

    // Regenerate registry.generated.ts so the removed component drops out of the
    // registry (agents no longer hand-edit registry.tsx on delete).
    try {
      const result = await regenerateRegistryModule();
      log(` Regenerated registry after delete — written=${result.written}, skipped=${result.skipped.length}`);
    } catch (e) {
      console.error(`${LOG_PREFIX} Registry regeneration failed after delete:`, e);
    }

    return Response.json({ success: true });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Failed to remove component';
    console.error(`${LOG_PREFIX} Error removing component:`, message);
    return Response.json({ success: false, error: message }, { status: 500 });
  }
}
