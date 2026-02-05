import type { ExecFileOptions, ExecOptions, SpawnOptions } from 'child_process';
import path from 'path';

type WindowsHideCapable = { windowsHide?: boolean };

function withWindowsHide<T extends WindowsHideCapable>(options?: T): T {
  if (process.platform !== 'win32') {
    return (options ?? {}) as T;
  }
  if (process.env.AGLIT_WINDOWS_HIDE_SHELL === '0') {
    return (options ?? {}) as T;
  }
  if (process.env.AGLIT_WINDOWS_HIDE_SHELL === '1') {
    return { ...(options ?? {}), windowsHide: true } as T;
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

export function buildPathEnv(extraEntries: string[] = [], basePath?: string | null): string {
  const base = basePath ?? process.env.PATH ?? process.env.Path ?? '';
  const entries = base.split(path.delimiter).filter(Boolean);
  const normalizedExtra = extraEntries.filter(Boolean);

  if (process.platform === 'win32') {
    const systemRoot = process.env.SystemRoot || process.env.WINDIR;
    if (systemRoot) {
      const system32 = path.join(systemRoot, 'System32');
      if (!entries.some(entry => entry.toLowerCase() === system32.toLowerCase())) {
        entries.unshift(system32);
      }
    }
  }

  for (const entry of normalizedExtra.reverse()) {
    entries.unshift(entry);
  }

  const seen = new Set<string>();
  const deduped = entries.filter(entry => {
    const key = process.platform === 'win32' ? entry.toLowerCase() : entry;
    if (seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });

  return deduped.join(path.delimiter);
}
