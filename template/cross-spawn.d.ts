// cross-spawn ships without bundled types. Its default export is a drop-in
// replacement for child_process.spawn with the same signature.
declare module 'cross-spawn' {
  import type { ChildProcess, SpawnOptions } from 'child_process';
  function spawn(command: string, args?: readonly string[], options?: SpawnOptions): ChildProcess;
  export = spawn;
}
