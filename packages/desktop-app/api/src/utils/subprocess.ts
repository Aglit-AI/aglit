import type { ExecFileOptions, ExecOptions, SpawnOptions } from 'child_process';

type WindowsHideCapable = { windowsHide?: boolean };

function withWindowsHide<T extends WindowsHideCapable>(options?: T): T {
  if (process.platform !== 'win32') {
    return (options ?? {}) as T;
  }
  if (!options) {
    return { windowsHide: true } as T;
  }
  if (typeof options.windowsHide === 'boolean') {
    return options;
  }
  return { ...options, windowsHide: true };
}

export function withWindowsHideSpawn(options?: SpawnOptions): SpawnOptions {
  return withWindowsHide(options);
}

export function withWindowsHideExec(options?: ExecOptions): ExecOptions {
  return withWindowsHide(options);
}

export function withWindowsHideExecFile(options?: ExecFileOptions): ExecFileOptions {
  return withWindowsHide(options);
}
