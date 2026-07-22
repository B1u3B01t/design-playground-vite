// ============================================================================
// Provider preflight status route.
//
// Reports, for every registered CLI provider, whether its binary is installed
// (a cheap `<binary> --version` spawn that exits without ENOENT) and — for
// Cursor — whether the CLI is authenticated. Consumed by the first-run
// provider-preflight gate (ProviderSetupScreen) and by PlaygroundClient's
// silent auto-verify / background re-check.
//
// Local + dev only: it spawns agent CLIs, so it is guarded exactly like the
// other CLI-spawning routes (404 in prod, 403 for tunnel/LAN guests). Results
// are cached module-side for ~60s so the client can poll / re-check without
// re-spawning a process on every request.
// ============================================================================

import { guardLocalReadRoute } from '../lib/api-guard';
import { getAllProviders } from '../lib/providers/registry';
import { spawnCli } from '../lib/spawn-cli';
import { checkCursorAuth } from '../lib/providers/cursor-auth';
import type { ProviderId } from '../lib/providers/types';

const VERSION_TIMEOUT_MS = 3_000;
const CURSOR_AUTH_TIMEOUT_MS = 5_500;
const CACHE_TTL_MS = 60_000;

interface ProviderStatus {
  id: ProviderId;
  displayName: string;
  installed: boolean;
  version?: string;
  authOk?: boolean;
  error?: string;
}

interface StatusPayload {
  providers: ProviderStatus[];
}

let cache: { at: number; payload: StatusPayload } | null = null;

/**
 * Run `<binary> <versionFlag>` and resolve with install state + version string.
 * "installed" means the process launched and did not fail with ENOENT — a
 * non-zero exit still counts as installed (the binary exists). ENOENT (binary
 * not on PATH) and spawn errors count as not installed.
 */
function probeVersion(
  binary: string,
  versionFlag: string,
): Promise<{ installed: boolean; version?: string; error?: string }> {
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let settled = false;

    const finish = (result: { installed: boolean; version?: string; error?: string }) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };

    let child;
    try {
      child = spawnCli(binary, [versionFlag], {
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: VERSION_TIMEOUT_MS,
      });
    } catch (err) {
      finish({ installed: false, error: err instanceof Error ? err.message : String(err) });
      return;
    }

    const timer = setTimeout(() => {
      // Timed out but the process launched, so the binary exists.
      child?.kill();
      finish({ installed: true });
    }, VERSION_TIMEOUT_MS);

    child.stdout?.on('data', (d: Buffer) => {
      stdout += d.toString();
    });
    child.stderr?.on('data', (d: Buffer) => {
      stderr += d.toString();
    });

    child.on('error', (err: NodeJS.ErrnoException) => {
      clearTimeout(timer);
      // ENOENT => binary missing; any other spawn error also treated as not usable.
      finish({ installed: false, error: err.message });
    });

    child.on('close', () => {
      clearTimeout(timer);
      const version = stdout.trim() || stderr.trim() || undefined;
      finish({ installed: true, version });
    });
  });
}

async function computeStatus(): Promise<StatusPayload> {
  const providers = getAllProviders();

  const results = await Promise.allSettled(
    providers.map(async (config): Promise<ProviderStatus> => {
      const probe = await probeVersion(config.binary, config.versionFlag);
      const status: ProviderStatus = {
        id: config.id,
        displayName: config.displayName,
        installed: probe.installed,
      };
      if (probe.version) status.version = probe.version;
      if (probe.error && !probe.installed) status.error = probe.error;

      // Cursor is the only provider with an auth step. Reuse the existing
      // server-side probe (install + login) so the gate can require a signed-in
      // CLI. claude-code / codex have no interactive auth — installed is enough.
      if (config.id === 'cursor') {
        try {
          // Cap the auth probe: checkCursorAuth() can spawn several sequential
          // CLI calls (each with its own multi-second timeout), which would
          // otherwise make the whole gate wait ~10s. If it doesn't answer
          // quickly, fall back to the version-probe install state and leave
          // authOk undefined so the client drives Cursor auth via ConnectCursorPanel.
          const auth = await Promise.race([
            checkCursorAuth(),
            new Promise<never>((_, reject) =>
              setTimeout(() => reject(new Error('cursor-auth-timeout')), CURSOR_AUTH_TIMEOUT_MS),
            ),
          ]);
          status.installed = auth.cliInstalled;
          status.authOk = auth.cliInstalled ? auth.authenticated : false;
          if (auth.error && !auth.cliInstalled) status.error = auth.error;
        } catch {
          status.authOk = undefined;
        }
      }

      return status;
    }),
  );

  const list: ProviderStatus[] = results.map((r, i) => {
    if (r.status === 'fulfilled') return r.value;
    const config = providers[i];
    return {
      id: config.id,
      displayName: config.displayName,
      installed: false,
      error: r.reason instanceof Error ? r.reason.message : String(r.reason),
    };
  });

  return { providers: list };
}

export async function GET(req: Request) {
  const blocked = guardLocalReadRoute(req);
  if (blocked) return blocked;

  const now = Date.now();
  if (cache && now - cache.at < CACHE_TTL_MS) {
    return Response.json(cache.payload);
  }

  const payload = await computeStatus();
  cache = { at: now, payload };
  return Response.json(payload);
}
