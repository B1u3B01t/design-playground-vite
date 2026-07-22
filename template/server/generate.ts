
import fs from 'fs';
import path from 'path';
import type { ProviderId } from '../lib/providers';
import {
  spawnAgent,
  getProviderNotFoundMessage,
  getProviderDisplayName,
  resolveAgentModel,
} from '../lib/providers';
import { readDesignMd, buildSystemPromptAddon } from '../lib/design-md-helpers';
import { NO_BROWSER_INSTRUCTIONS } from '../prompts/shared-sections';
import {
  capture,
  diffTotalsDelta,
  getGitDiffTotals,
  isLocalRequest,
  isTelemetryEnabled,
} from '../lib/telemetry/server';
import { safeModel, safeSkills } from '../lib/telemetry/schema';
import type { GenerationSource } from '../lib/telemetry/constants';
import {
  resolvePlaygroundDirRelative,
  resolveHostRoot,
  resolveHostAppDir,
} from '../lib/resolve-playground-dir';
import { guardMutatingRoute } from '../lib/api-guard';
import { collectUnexpectedWrites } from './write-confinement';
import { startFileWatcher, stopFileWatcher } from './generate-watcher';
import { createEventStreamResponse } from './generate-stream';
import {
  shouldStreamJsonForPreview,
  appendAssistantTextFromJsonlLines,
  extractStreamJsonError,
  formatAgentErrorMessage,
} from './generate-jsonl-preview';
import {
  TEMP_DIR,
  genState,
  currentIterationFiles,
  generationEvents,
  ensureTempDir,
  writeLockfile,
  removeLockfile,
  getGenerationStatus,
  openLogStream,
  closeLogStream,
  clearGenerationTimer,
  startGenerationTimer,
} from './generate-state';

/**
 * Playground generation API - Agent CLI Integration
 *
 * POST: Start generation (spawns agent CLI, waits for completion)
 * DELETE: Cancel running generation
 * GET?action=download-chat: Download agent output log
 * GET?action=events: SSE stream for progressive iteration detection
 * GET?action=status: Check generation status
 */

/**
 * Line/file totals of iteration files this generation wrote (numbers only —
 * the paths never leave this function). New files are untracked, so they are
 * invisible to `git diff --numstat`; this covers that gap.
 */
function readNewFileLineTotals(paths: Set<string>): { lines: number; files: number } {
  let lines = 0;
  let files = 0;
  for (const filePath of paths) {
    try {
      const content = fs.readFileSync(filePath, 'utf-8');
      files += 1;
      lines += content.split('\n').length;
    } catch {
      // moved/deleted mid-read — skip
    }
  }
  return { lines, files };
}

/** Sum a numstat delta with new-file additions (null only if neither exists). */
function combineLineStat(deltaValue: number | null, extra: number): number | null {
  if (deltaValue === null && extra === 0) return null;
  return (deltaValue ?? 0) + extra;
}

const GENERATION_SOURCE_VALUES: GenerationSource[] = [
  'dialog', 'drag', 'chat', 'chat_edit', 'chat_freeform', 'new_page', 'adopt',
];

// ---------------------------------------------------------------------------
// API handlers
// ---------------------------------------------------------------------------

export async function POST(req: Request) {
  const blocked = guardMutatingRoute(req);
  if (blocked) return blocked;

  // Check if already generating, then IMMEDIATELY claim the slot synchronously.
  // The claim must happen before the first `await` — otherwise two concurrent
  // POSTs both pass the check (the old code only set `isGenerating = true` much
  // later, after `await req.json()`), yielding a TOCTOU race that spawns two
  // agents. Any early-return/error path below MUST release the claim
  // (`isGenerating = false`) so a validation failure doesn't wedge the route.
  if (genState.isGenerating) {
    return Response.json(
      { success: false, error: 'A generation is already in progress. Cancel it first or wait for completion.' },
      { status: 409 }
    );
  }
  genState.isGenerating = true;

  try {
    const body = (await req.json().catch(() => null)) as {
      prompt?: string;
      componentId?: string;
      iterationCount?: number;
      model?: string;
      provider?: ProviderId;
      effort?: string;
      maxBudgetUsd?: number;
      maxTurns?: number;
      /** Claude Code: when not `false`, use stream-json JSONL stdout (default true). */
      claudeDetailedStdout?: boolean;
      /** Codex: sandbox policy for `codex exec -s`. */
      codexSandbox?: 'workspace-write' | 'danger-full-access';
      /** Codex: reasoning effort via config override. */
      codexReasoningEffort?: 'low' | 'medium' | 'high' | 'xhigh';
      /** Codex: when not `false`, use `--json` JSONL stdout (default true). */
      codexDetailedStdout?: boolean;
      htmlFolder?: string;
      jsxFile?: string;
      /** Telemetry-only: how this generation was initiated (see TELEMETRY.md). */
      source?: string;
      /** Telemetry-only: skill ids in use (reported as builtin id or 'custom'). */
      skillIds?: string[];
    } | null;

    if (!body || !body.prompt || !body.componentId) {
      // Release the synchronous claim taken above — this early return would
      // otherwise leave isGenerating stuck true, wedging all future generations.
      genState.isGenerating = false;
      return Response.json(
        { success: false, error: 'Missing required fields. Ensure `prompt` and `componentId` are provided.' },
        { status: 400 }
      );
    }

    let { prompt } = body;

    // Prompts (and client-built file paths embedded in them) hardcode the
    // conventional `src/app/...` layout — both the playground save location
    // (`src/app/playground/...`) and, for the create-page flow, the app dir
    // itself (`src/app/{slug}/page.tsx`, `src/app/layout.tsx`,
    // `src/app/globals.css`). When this host uses a different layout (e.g. a
    // root `app/` dir), rewrite those paths to the real directories so
    // generated files land in the right place instead of spawning a sparse,
    // duplicate `src/app/` tree. No-op on the common `src/app/` layout. This is
    // the single chokepoint that corrects every prompt path regardless of which
    // builder produced it.
    const playgroundRelativeDir = resolvePlaygroundDirRelative();
    // The host source dir relative to the host root. In the Vite layout the
    // playground sits at the project root, so derive this from the resolved
    // host source dir (`src` when present) instead of the playground's parent.
    const appDirRelative = path.posix
      .relative(resolveHostRoot(), resolveHostAppDir())
      .split(path.sep)
      .join('/') || '.';
    if (prompt && playgroundRelativeDir !== 'src/app/playground') {
      // Rewrite the playground path first (most specific), then any remaining
      // bare `src/app/` app-dir references. Guard the app-dir rewrite so it
      // only runs when the host app dir actually differs from `src/app`.
      prompt = prompt.split('src/app/playground/').join(`${playgroundRelativeDir}/`);
      if (appDirRelative && appDirRelative !== 'src/app') {
        prompt = prompt.split('src/app/').join(`${appDirRelative}/`);
      }
    }

    const providerId: ProviderId = body.provider ?? 'cursor';
    const model = resolveAgentModel(providerId, body.model);

    // Codex's `danger-full-access` removes the workspace sandbox entirely (the
    // agent can write anywhere on the machine). Never let a client body field
    // alone opt into that — require an explicit server-side env opt-in, else
    // fall back to the sandboxed default. See SETUP.md.
    const codexSandbox: 'workspace-write' | 'danger-full-access' =
      body.codexSandbox === 'danger-full-access' &&
      process.env.PLAYGROUND_ALLOW_FULL_ACCESS === '1'
        ? 'danger-full-access'
        : 'workspace-write';
    if (body.codexSandbox === 'danger-full-access' && codexSandbox !== 'danger-full-access') {
      console.warn(
        '[Playground][generate] Ignoring codexSandbox=danger-full-access — set PLAYGROUND_ALLOW_FULL_ACCESS=1 to permit it.',
      );
    }

    // Prepend the parsed DESIGN.md (when one exists) as a system-prompt addon.
    // ON BY DEFAULT — the Design System modal's toggle writes `pg-design-inject=0`
    // to opt out. With no DESIGN.md, readDesignMd() is null so this is a no-op.
    const cookieHeader = req.headers.get('cookie') ?? '';
    const designInjectDisabled = /(?:^|;\s*)pg-design-inject=0(?:;|$)/.test(cookieHeader);
    if (!designInjectDisabled) {
      const md = readDesignMd();
      if (md) {
        prompt = buildSystemPromptAddon(md) + '\n' + prompt;
      }
    }
    if (providerId === 'codex') {
      prompt = `${prompt}\n\n${NO_BROWSER_INSTRUCTIONS}`;
    }
    const streamJsonProvider = shouldStreamJsonForPreview(providerId, body);
    const streamJsonForPreview = streamJsonProvider !== null;
    /** Same string the client sends (e.g. `html:checkout`) — must match presence bubbles / SSE consumers. */
    const clientComponentId = String(body.componentId).slice(0, 400);
    // Sanitize for file paths / lockfile only (colon and other chars → `_`)
    const componentId = clientComponentId.replace(/[^A-Za-z0-9-_]/g, '_').slice(0, 200) || 'component';
    const timestamp = Date.now();
    const generationId = `${componentId}-${timestamp}`;

    // -- Telemetry (anonymous, content-free; never recorded for tunnel/guest
    //    requests). Snapshot working-tree numstat totals so the completion
    //    event can attribute the churn of THIS generation's writes.
    const telemetryActive = isLocalRequest(req) && isTelemetryEnabled();
    genState.wasCancelled = false;
    genState.timedOut = false;
    genState.genFirstIterationAt = null;
    currentIterationFiles.clear();
    const diffBefore = telemetryActive ? await getGitDiffTotals() : null;
    const genSource: GenerationSource = GENERATION_SOURCE_VALUES.includes(
      body.source as GenerationSource,
    )
      ? (body.source as GenerationSource)
      : 'unknown';
    const genBaseProps = {
      provider: providerId,
      model: safeModel(model),
      iteration_count: typeof body.iterationCount === 'number' ? body.iterationCount : 0,
      source: genSource,
      skills: safeSkills(body.skillIds),
      render_mode: body.htmlFolder ? 'html' : body.jsxFile ? 'jsx' : 'react',
      effort:
        (providerId === 'codex' ? body.codexReasoningEffort : body.effort) || 'default',
    };

    // Create chat log file
    ensureTempDir();
    genState.currentChatLogPath = path.join(TEMP_DIR, `chat-${componentId}-${timestamp}.txt`);

    // Initialize log file with header
    const providerName = getProviderDisplayName(providerId);
    const header = [
      `=== Generation started at ${new Date().toISOString()} ===`,
      `Provider: ${providerName}`,
      `Component: ${clientComponentId}`,
      ...(model ? [`Model: ${model}`] : []),
      ``,
      `=== Prompt ===`,
      prompt,
      ``,
      `=== Agent Output ===`,
      ...(streamJsonForPreview
        ? [
            '(Raw stream-json is not written to this file. Live assistant text appears in the presence-bubble tooltip.)',
            '',
          ]
        : ['']),
    ].join('\n');
    
    fs.writeFileSync(genState.currentChatLogPath, header);
    genState.currentLogStream = openLogStream(genState.currentChatLogPath);

    // Idempotent — the slot was already claimed synchronously at the top of POST
    // (before the first await) to close the TOCTOU race. Kept for clarity.
    genState.isGenerating = true;

    // Spawn agent process via provider abstraction
    return new Promise<Response>((resolve) => {
      try {
        genState.currentProcess = spawnAgent(providerId, {
          model,
          effort: body.effort as 'low' | 'medium' | 'high' | 'max' | undefined,
          maxBudgetUsd: body.maxBudgetUsd,
          maxTurns: body.maxTurns,
          ...(providerId === 'claude-code'
            ? { claudeDetailedStdout: body.claudeDetailedStdout !== false }
            : {}),
          ...(providerId === 'codex'
            ? {
                codexSandbox,
                codexReasoningEffort: body.codexReasoningEffort,
                codexDetailedStdout: body.codexDetailedStdout !== false,
              }
            : {}),
        }, process.cwd());

        // Write lockfile so we can recover from HMR
        if (genState.currentProcess.pid) {
          writeLockfile(genState.currentProcess.pid, componentId);
        }

        // Start watching iterations directory for progressive detection
        startFileWatcher(body.htmlFolder, body.jsxFile);

        // Start generation timeout watchdog
        startGenerationTimer();

        const onTelemetryIteration = () => {
          if (genState.genFirstIterationAt === null) genState.genFirstIterationAt = Date.now();
        };
        if (telemetryActive) {
          generationEvents.on('iteration-added', onTelemetryIteration);
          capture('generation_started', genBaseProps);
        }

        let stderr = '';
        const stdoutLinesForErrors: string[] = [];

        const assistantPreview = { value: '' };
        let agentSessionId: string | null = null;
        let stdoutLineBuf = '';
        let previewThrottleTimer: ReturnType<typeof setTimeout> | null = null;

        const flushAgentPreview = () => {
          generationEvents.emit('agent-preview', {
            componentId: clientComponentId,
            text: assistantPreview.value,
          });
        };

        const scheduleAgentPreview = () => {
          if (previewThrottleTimer) return;
          previewThrottleTimer = setTimeout(() => {
            previewThrottleTimer = null;
            flushAgentPreview();
          }, 80);
        };

        // Stream stdout: plain text goes to chat log; stream-json is parsed for UI only (not logged).
        genState.currentProcess.stdout?.on('data', (data: Buffer) => {
          const chunk = data.toString('utf8');
          if (!streamJsonForPreview) {
            genState.currentLogStream?.write(data);
            return;
          }
          stdoutLineBuf += chunk;
          const parts = stdoutLineBuf.split('\n');
          stdoutLineBuf = parts.pop() ?? '';
          for (const part of parts) {
            if (part.trim()) stdoutLinesForErrors.push(part);
          }
          const parsed = appendAssistantTextFromJsonlLines(
            parts,
            assistantPreview,
            streamJsonProvider!,
          );
          if (!agentSessionId && parsed.sessionId) {
            agentSessionId = parsed.sessionId;
            const sessionLabel =
              streamJsonProvider === 'codex' ? 'Codex Thread ID' : 'Claude Session ID';
            genState.currentLogStream?.write(`\n${sessionLabel}: ${agentSessionId}\n`);
          }
          if (parsed.textChanged) {
            scheduleAgentPreview();
          }
        });

        // Stream stderr to log file (non-blocking)
        genState.currentProcess.stderr?.on('data', (data: Buffer) => {
          const text = data.toString();
          stderr += text;
          genState.currentLogStream?.write(`[STDERR] ${text}`);
        });

        // Send prompt to stdin and close
        genState.currentProcess.stdin?.write(prompt);
        genState.currentProcess.stdin?.end();

        // Handle process exit
        genState.currentProcess.on('close', (code) => {
          clearGenerationTimer();
          if (streamJsonForPreview && stdoutLineBuf.trim().length > 0) {
            stdoutLinesForErrors.push(stdoutLineBuf);
            const parsed = appendAssistantTextFromJsonlLines(
              [stdoutLineBuf],
              assistantPreview,
              streamJsonProvider!,
            );
            if (!agentSessionId && parsed.sessionId) {
              agentSessionId = parsed.sessionId;
              const sessionLabel =
                streamJsonProvider === 'codex' ? 'Codex Thread ID' : 'Claude Session ID';
              genState.currentLogStream?.write(`\n${sessionLabel}: ${agentSessionId}\n`);
            }
            stdoutLineBuf = '';
          }
          if (previewThrottleTimer) {
            clearTimeout(previewThrottleTimer);
            previewThrottleTimer = null;
          }
          if (streamJsonForPreview) {
            flushAgentPreview();
          }

          genState.currentLogStream?.write(`\n=== Generation ended with code ${code} at ${new Date().toISOString()} ===\n`);
          closeLogStream();
          removeLockfile();
          stopFileWatcher();
          generationEvents.emit('done');
          generationEvents.removeListener('iteration-added', onTelemetryIteration);

          genState.isGenerating = false;
          genState.currentProcess = null;

          // User-initiated cancel: the process is killed by DELETE, so `code`
          // is null (or a signal-derived non-zero). Report this as a benign
          // cancel — NOT a failure — so the client shows no red error toast.
          // The client's error handler special-cases the exact string
          // 'Cancelled by user' (and the `cancelled` flag) and skips the toast.
          if (genState.wasCancelled) {
            if (telemetryActive) {
              capture('generation_failed', {
                ...genBaseProps,
                duration_ms: Date.now() - timestamp,
                error_category: 'cancelled',
              });
            }
            resolve(Response.json(
              {
                success: false,
                cancelled: true,
                error: 'Cancelled by user',
                generationId,
                claudeSessionId: agentSessionId,
              },
              { status: 200 }
            ));
            return;
          }

          if (code === 0) {
            if (telemetryActive) {
              const firstIterationAt = genState.genFirstIterationAt;
              const newFiles = new Set(currentIterationFiles);
              void (async () => {
                const delta = diffTotalsDelta(diffBefore, await getGitDiffTotals());
                const fileTotals = readNewFileLineTotals(newFiles);
                const diffProps = {
                  lines_added: combineLineStat(delta.lines_added, fileTotals.lines),
                  lines_removed: delta.lines_removed,
                  files_changed: combineLineStat(delta.files_changed, fileTotals.files),
                };
                capture('generation_completed', {
                  ...genBaseProps,
                  duration_ms: Date.now() - timestamp,
                  time_to_first_iteration_ms: firstIterationAt
                    ? firstIterationAt - timestamp
                    : null,
                  iterations_detected: newFiles.size,
                  ...diffProps,
                });
                if (genSource === 'adopt') {
                  capture('code_adopted', { kind: 'iteration', ...diffProps });
                }
              })();
            }
            // Advisory confinement check — list any working-tree writes outside
            // the expected area (the agent runs with permission-skipping flags,
            // so only the prompt confines it). Reported so the client can warn.
            void (async () => {
              const expectedRoots = [
                `${playgroundRelativeDir}/iterations`,
                `${playgroundRelativeDir}/canvas-components`,
                '.playground-temp',
                'public/.playground',
                ...(body.htmlFolder ? [`public/${body.htmlFolder}`] : []),
                // create-page / adopt intentionally write host source.
                ...(genSource === 'new_page' || genSource === 'adopt' ? [appDirRelative] : []),
              ];
              const unexpectedWrites = await collectUnexpectedWrites(expectedRoots);
              if (unexpectedWrites && unexpectedWrites.length > 0) {
                console.warn(
                  `[Playground][generate] Agent wrote ${unexpectedWrites.length} file(s) outside the expected area:`,
                  unexpectedWrites.slice(0, 20),
                );
              }
              resolve(Response.json({
                success: true,
                generationId,
                claudeSessionId: agentSessionId,
                // Number of iteration files this generation wrote (paths never
                // leave the server). Lets the client warn when an agent exits 0
                // having written nothing.
                filesWritten: currentIterationFiles.size,
                // Present only when the agent escaped the expected write area.
                ...(unexpectedWrites && unexpectedWrites.length > 0
                  ? { unexpectedWrites }
                  : {}),
                message: 'Generation completed successfully',
              }));
            })();
          } else {
            const streamError = streamJsonForPreview
              ? extractStreamJsonError(stdoutLinesForErrors, streamJsonProvider!)
              : null;
            const previewError = assistantPreview.value.trim();
            const errorMessage = formatAgentErrorMessage(
              providerId,
              stderr,
              streamError,
              previewError,
              code,
              providerName,
            );
            if (telemetryActive) {
              const authPattern =
                /not\s+logged\s+in|unauthorized|authentication|auth\s+required|invalid\s+api\s+key|login/i;
              capture('generation_failed', {
                ...genBaseProps,
                duration_ms: Date.now() - timestamp,
                error_category: genState.wasCancelled
                  ? 'cancelled'
                  : genState.timedOut
                    ? 'timeout'
                    : authPattern.test(stderr) || authPattern.test(streamError ?? '')
                      ? 'auth_error'
                      : 'exit_nonzero',
              });
            }
            resolve(Response.json(
              {
                success: false,
                error: errorMessage,
                generationId,
                claudeSessionId: agentSessionId,
              },
              { status: 500 }
            ));
          }
        });

        // Handle process errors
        genState.currentProcess.on('error', (error) => {
          clearGenerationTimer();
          if (streamJsonForPreview && stdoutLineBuf.trim().length > 0) {
            const parsed = appendAssistantTextFromJsonlLines(
              [stdoutLineBuf],
              assistantPreview,
              streamJsonProvider!,
            );
            if (!agentSessionId && parsed.sessionId) {
              agentSessionId = parsed.sessionId;
              const sessionLabel =
                streamJsonProvider === 'codex' ? 'Codex Thread ID' : 'Claude Session ID';
              genState.currentLogStream?.write(`\n${sessionLabel}: ${agentSessionId}\n`);
            }
            stdoutLineBuf = '';
          }
          if (previewThrottleTimer) {
            clearTimeout(previewThrottleTimer);
            previewThrottleTimer = null;
          }
          if (streamJsonForPreview) {
            flushAgentPreview();
          }

          const errorMessage = error.message.includes('ENOENT')
            ? getProviderNotFoundMessage(providerId)
            : error.message;

          genState.currentLogStream?.write(`\n=== Error: ${errorMessage} ===\n`);
          closeLogStream();
          removeLockfile();
          stopFileWatcher();
          generationEvents.emit('done');
          generationEvents.removeListener('iteration-added', onTelemetryIteration);

          if (telemetryActive) {
            capture('generation_failed', {
              ...genBaseProps,
              duration_ms: Date.now() - timestamp,
              error_category: error.message.includes('ENOENT')
                ? 'cli_not_found'
                : 'spawn_error',
            });
          }

          genState.isGenerating = false;
          genState.currentProcess = null;

          resolve(Response.json(
            { success: false, error: errorMessage },
            { status: 500 }
          ));
        });

      } catch (spawnError) {
        clearGenerationTimer();
        closeLogStream();
        removeLockfile();
        genState.isGenerating = false;
        genState.currentProcess = null;

        if (telemetryActive) {
          capture('generation_failed', {
            ...genBaseProps,
            duration_ms: Date.now() - timestamp,
            error_category: 'spawn_error',
          });
        }

        const message = spawnError instanceof Error ? spawnError.message : `Failed to spawn ${providerName} agent`;
        resolve(Response.json(
          { success: false, error: message },
          { status: 500 }
        ));
      }
    });

  } catch (error) {
    clearGenerationTimer();
    closeLogStream();
    removeLockfile();
    genState.isGenerating = false;
    const message = error instanceof Error ? error.message : 'Unknown error in generate route';
    console.error('[Playground][generate] POST error:', error);
    if (isLocalRequest(req)) {
      capture('error_occurred', { area: 'generate_route', category: 'route_exception' });
    }
    return Response.json(
      { success: false, error: message },
      { status: 500 }
    );
  }
}

export async function DELETE(req: Request) {
  const blocked = guardMutatingRoute(req);
  if (blocked) return blocked;

  if (!genState.isGenerating || !genState.currentProcess) {
    return Response.json(
      { success: false, error: 'No generation currently running' },
      { status: 400 }
    );
  }

  try {
    // Mark for telemetry so the close handler reports 'cancelled', not failure.
    genState.wasCancelled = true;
    // Send SIGTERM to gracefully terminate
    genState.currentProcess.kill('SIGTERM');

    // Give it a moment, then force kill if still running
    setTimeout(() => {
      if (genState.currentProcess && !genState.currentProcess.killed) {
        genState.currentProcess.kill('SIGKILL');
      }
    }, 2000);

    genState.currentLogStream?.write(`\n=== Cancelled by user at ${new Date().toISOString()} ===\n`);

    return Response.json({
      success: true,
      message: 'Generation cancelled',
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Failed to cancel generation';
    return Response.json(
      { success: false, error: message },
      { status: 500 }
    );
  }
}

export async function GET(req: Request) {
  const url = new URL(req.url);
  const action = url.searchParams.get('action');

  if (action === 'download-chat') {
    // Find the most recent chat log
    if (!fs.existsSync(TEMP_DIR)) {
      return Response.json(
        { success: false, error: 'No chat logs available' },
        { status: 404 }
      );
    }

    const files = fs.readdirSync(TEMP_DIR)
      .filter(f => f.startsWith('chat-') && f.endsWith('.txt'))
      .sort()
      .reverse();

    if (files.length === 0) {
      return Response.json(
        { success: false, error: 'No chat logs available' },
        { status: 404 }
      );
    }

    const latestLog = path.join(TEMP_DIR, files[0]);
    const content = fs.readFileSync(latestLog, 'utf-8');

    // Return as downloadable text file
    return new Response(content, {
      headers: {
        'Content-Type': 'text/plain',
        'Content-Disposition': `attachment; filename="${files[0]}"`,
      },
    });
  }

  if (action === 'events') {
    return createEventStreamResponse();
  }

  if (action === 'status') {
    return Response.json(getGenerationStatus());
  }

  return Response.json(
    { success: false, error: 'Unsupported action. Use ?action=download-chat, ?action=events, or ?action=status' },
    { status: 400 }
  );
}
