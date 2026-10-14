import { accessSync, constants, statSync } from 'fs';
import * as path from 'path';

let resolvedWindowsExecutable: string | null = null;
/** Backend-owned installed Podman resolution shared by interactive and command paths. */
export function resolvePodmanExecutable(): string {
  if (process.platform === 'darwin') {
    const candidates = new Set<string>();
    for (const configured of [process.env.AGLIT_PODMAN_PATH, process.env.PODMAN_PATH]) {
      const value = configured?.trim().replace(/^"+|"+$/g, '');
      if (!value || !path.isAbsolute(value)) continue;
      candidates.add(path.basename(value) === 'podman' ? value : path.join(value, 'podman'));
    }
    for (const entry of (process.env.PATH || '').split(path.delimiter)) {
      if (entry.trim() && path.isAbsolute(entry.trim())) candidates.add(path.join(entry.trim(), 'podman'));
    }
    // The macOS installer places its client here without guaranteeing GUI PATH.
    candidates.add('/opt/podman/bin/podman');
    for (const candidate of candidates) {
      try {
        if (!statSync(candidate).isFile()) continue;
        accessSync(candidate, constants.X_OK);
        return candidate;
      } catch { /* Continue through configured paths, PATH, then installer fallback. */ }
    }
    return 'podman';
  }
  if (process.platform !== 'win32') return 'podman';
  if (resolvedWindowsExecutable) return resolvedWindowsExecutable;
    const explicitCandidates = [process.env.AGLIT_PODMAN_PATH, process.env.PODMAN_PATH];
    const programFilesBases = [
      process.env.ProgramFiles,
      process.env.ProgramW6432,
      'C:\\Program Files',
    ];
    const pathEntries = (process.env.Path ?? process.env.PATH ?? '')
      .split(path.delimiter)
      .map(entry => entry.trim())
      .filter(Boolean);

    const candidates = new Set<string>();

    for (const candidate of explicitCandidates) {
      if (!candidate || !candidate.trim()) continue;
      const trimmed = candidate.trim().replace(/^"+|"+$/g, '');
      if (trimmed.toLowerCase().endsWith('.exe')) {
        candidates.add(trimmed);
      } else {
        candidates.add(path.join(trimmed, 'podman.exe'));
      }
    }

    for (const base of programFilesBases) {
      if (!base || !base.trim()) continue;
      const normalizedBase = base.trim();
      candidates.add(path.join(normalizedBase, 'RedHat', 'Podman', 'podman.exe'));
      candidates.add(path.join(normalizedBase, 'Podman', 'podman.exe'));
    }

    for (const entry of pathEntries) {
      candidates.add(path.join(entry, 'podman.exe'));
    }

    for (const candidate of candidates) {
      try {
        if (statSync(candidate).isFile()) {
          resolvedWindowsExecutable = candidate;
          return candidate;
        }
      } catch {
        // Ignore invalid candidate path entries and continue probing.
      }
    }

  resolvedWindowsExecutable = 'podman.exe';
  return resolvedWindowsExecutable;
}
