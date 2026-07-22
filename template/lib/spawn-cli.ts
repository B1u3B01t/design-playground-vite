// ============================================================================
// Cross-platform CLI spawn wrapper.
//
// On Windows, npm-global CLIs (`claude`, `codex`, `cursor`) are installed as
// `.cmd`/`.ps1` shims. Since Node 18.20 / 20.12 (the CVE-2024-27980 mitigation),
// `child_process.spawn`/`execFile` refuse to launch `.cmd` files without
// `shell: true` — so the playground's core feature (spawning an agent) fails on
// Windows with EINVAL/ENOENT. `cross-spawn` resolves the shim and invokes it
// correctly while still passing args as an array (no shell interpolation, so no
// injection risk — user prompts continue to travel via stdin).
//
// On non-Windows platforms this is a pass-through to native `spawn`/`execFile`,
// so there is zero behavior change on macOS/Linux.
// ============================================================================

import {
  spawn as nodeSpawn,
  execFile as nodeExecFile,
  type ChildProcess,
  type SpawnOptions,
  type ExecFileOptions,
  type ExecFileOptionsWithStringEncoding,
  type ExecFileException,
} from 'child_process';
import crossSpawn from 'cross-spawn';

const isWindows = process.platform === 'win32';

/** Cross-platform `spawn`. Use for all CLI invocations in the playground. */
export function spawnCli(
  command: string,
  args: readonly string[] = [],
  options: SpawnOptions = {},
): ChildProcess {
  if (isWindows) {
    return crossSpawn(command, args, options);
  }
  return nodeSpawn(command, args, options);
}

type ExecFileCallback = (
  error: ExecFileException | null,
  stdout: string,
  stderr: string,
) => void;

/**
 * Cross-platform `execFile` (buffered). On Windows, routes through cross-spawn
 * + manual buffering so `.cmd` shims launch correctly; elsewhere delegates to
 * native `execFile`. Callback-style to match existing call sites.
 */
export function execFileCli(
  command: string,
  args: readonly string[],
  options: ExecFileOptions,
  callback: ExecFileCallback,
): ChildProcess {
  if (!isWindows) {
    const stringOpts: ExecFileOptionsWithStringEncoding = { ...options, encoding: 'utf8' };
    return nodeExecFile(command, args as string[], stringOpts, callback);
  }

  const child = crossSpawn(command, args, { ...options, stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = '';
  let stderr = '';
  const maxBuffer = typeof options.maxBuffer === 'number' ? options.maxBuffer : 1024 * 1024 * 10;
  let killedForBuffer = false;

  child.stdout?.on('data', (d: Buffer) => {
    stdout += d.toString();
    if (stdout.length > maxBuffer) {
      killedForBuffer = true;
      child.kill();
    }
  });
  child.stderr?.on('data', (d: Buffer) => {
    stderr += d.toString();
  });

  let timedOut = false;
  const timeout = typeof options.timeout === 'number' ? options.timeout : 0;
  const timer =
    timeout > 0
      ? setTimeout(() => {
          timedOut = true;
          child.kill();
        }, timeout)
      : null;

  child.on('error', (err) => {
    if (timer) clearTimeout(timer);
    callback(err as Error, stdout, stderr);
  });
  child.on('close', (code) => {
    if (timer) clearTimeout(timer);
    if (timedOut) {
      callback(Object.assign(new Error('Command timed out'), { code: 'ETIMEDOUT' }), stdout, stderr);
    } else if (killedForBuffer) {
      callback(Object.assign(new Error('stdout maxBuffer exceeded'), { code: 'ENOBUFS' }), stdout, stderr);
    } else if (code && code !== 0) {
      callback(Object.assign(new Error(`Command failed with code ${code}`), { code }), stdout, stderr);
    } else {
      callback(null, stdout, stderr);
    }
  });

  return child;
}
