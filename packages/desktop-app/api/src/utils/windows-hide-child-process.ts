/*
 * windows-hide-child-process.ts
 *
 * Force windowsHide=true for child_process spawns on Windows when the
 * AGLIT_WINDOWS_HIDE_SHELL env flag is enabled.
 */

import type * as ChildProcess from 'child_process';
import { promisify } from 'node:util';

if (process.platform === 'win32' && process.env.AGLIT_WINDOWS_HIDE_SHELL === undefined) {
  process.env.AGLIT_WINDOWS_HIDE_SHELL = '1';
}

const SHOULD_FORCE_HIDE =
  process.platform === 'win32' && process.env.AGLIT_WINDOWS_HIDE_SHELL !== '0';

if (SHOULD_FORCE_HIDE) {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const childProcess = require('child_process') as typeof import('child_process');
  const patchKey = '__aglit_windows_hide_patch__';

  if (!(childProcess as unknown as Record<string, unknown>)[patchKey]) {
    (childProcess as unknown as Record<string, unknown>)[patchKey] = true;

    const forceWindowsHide = <T extends { windowsHide?: boolean }>(options?: T): T => {
      return { ...(options ?? {}), windowsHide: true } as T;
    };

    const wrapSpawn = (original: typeof childProcess.spawn): typeof childProcess.spawn => {
      return ((command: any, args?: any, options?: any) => {
        if (Array.isArray(args)) {
          return original(command, args, forceWindowsHide(options));
        }
        return original(command, forceWindowsHide(args));
      }) as typeof childProcess.spawn;
    };

    const wrapSpawnSync = (
      original: typeof childProcess.spawnSync
    ): typeof childProcess.spawnSync => {
      return ((command: any, args?: any, options?: any) => {
        if (Array.isArray(args)) {
          return original(command, args, forceWindowsHide(options));
        }
        return original(command, forceWindowsHide(args));
      }) as typeof childProcess.spawnSync;
    };

    const wrapExec = (original: typeof childProcess.exec): typeof childProcess.exec => {
      const execute = promisify(original);
      const wrapped = ((command: any, options?: any, callback?: any) => {
        if (typeof options === 'function') {
          return original(command, forceWindowsHide(), options);
        }
        return original(command, forceWindowsHide(options), callback);
      }) as typeof childProcess.exec;
      // Node's custom Promise carries the child process and resolves both output streams.
      Object.defineProperty(wrapped, promisify.custom, {
        value: (command: string, options?: ChildProcess.ExecOptions) =>
          execute(command, forceWindowsHide(options)),
      });
      return wrapped;
    };

    const wrapExecSync = (original: typeof childProcess.execSync): typeof childProcess.execSync => {
      return ((command: any, options?: any) => {
        return original(command, forceWindowsHide(options));
      }) as typeof childProcess.execSync;
    };

    const wrapExecFile = (original: typeof childProcess.execFile): typeof childProcess.execFile => {
      const execute = promisify(original);
      const wrapped = ((file: any, args?: any, options?: any, callback?: any) => {
        if (typeof args === 'function') {
          return original(file, [], forceWindowsHide(), args);
        }
        if (Array.isArray(args)) {
          if (typeof options === 'function') {
            return original(file, args, forceWindowsHide(), options);
          }
          return original(file, args, forceWindowsHide(options), callback);
        }
        return original(file, [], forceWindowsHide(args), options);
      }) as typeof childProcess.execFile;
      Object.defineProperty(wrapped, promisify.custom, {
        value: (file: string, args?: string[] | ChildProcess.ExecFileOptions, options?: ChildProcess.ExecFileOptions) =>
          Array.isArray(args)
            ? execute(file, args, forceWindowsHide(options))
            : execute(file, forceWindowsHide(args ?? options)),
      });
      return wrapped;
    };

    const wrapExecFileSync = (
      original: typeof childProcess.execFileSync
    ): typeof childProcess.execFileSync => {
      return ((file: any, args?: any, options?: any) => {
        if (Array.isArray(args)) {
          return original(file, args, forceWindowsHide(options));
        }
        return original(file, [], forceWindowsHide(args));
      }) as typeof childProcess.execFileSync;
    };

    const wrapFork = (original: typeof childProcess.fork): typeof childProcess.fork => {
      return ((modulePath: any, args?: any, options?: any) => {
        if (Array.isArray(args)) {
          return original(modulePath, args, forceWindowsHide(options));
        }
        return original(modulePath, [], forceWindowsHide(args));
      }) as typeof childProcess.fork;
    };

    childProcess.spawn = wrapSpawn(childProcess.spawn);
    childProcess.spawnSync = wrapSpawnSync(childProcess.spawnSync);
    childProcess.exec = wrapExec(childProcess.exec);
    childProcess.execSync = wrapExecSync(childProcess.execSync);
    childProcess.execFile = wrapExecFile(childProcess.execFile);
    childProcess.execFileSync = wrapExecFileSync(childProcess.execFileSync);
    childProcess.fork = wrapFork(childProcess.fork);
  }
}

export type WindowsHideChildProcessPatch = ChildProcess.ChildProcess;
