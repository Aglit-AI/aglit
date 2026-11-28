import { execFile } from 'node:child_process';
import { lstat, readFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

const stat = promisify(execFile);
const UF_HIDDEN = 0x8000;

export function isHiddenProjectName(name: string) {
  const value = name.trim();
  return value.startsWith('.') || value.startsWith('_') ||
    /^provider accounts(?: \([0-9a-f]+\))?$/i.test(value) || /\bcredentials$/i.test(value);
}

export async function nativeHiddenProjectPaths(paths: readonly string[]): Promise<Set<string>> {
  const hidden = new Set<string>();
  if (process.platform !== 'darwin') return hidden;
  const candidates = [...new Set(paths.filter(file => path.isAbsolute(file) && !/[\r\n]/.test(file)))];
  const names = new Set(candidates);
  for (let start = 0; start < candidates.length; start += 64) {
    const args = ['-f', '%f %N', ...candidates.slice(start, start + 64)];
    const output = await stat('/usr/bin/stat', args).then(result => result.stdout,
      error => typeof error.stdout === 'string' ? error.stdout : '');
    for (const line of output.split('\n')) {
      const match = /^(\d+) (.+)$/.exec(line);
      if (match && (Number(match[1]) & UF_HIDDEN) !== 0 && names.has(match[2])) hidden.add(match[2]);
    }
  }
  return hidden;
}

// A hidden project stays registered and remains available to explicit consumers.
export async function hasHiddenProjectMarker(directory: string) {
  try {
    const file = path.join(directory, '.aglit-config');
    const info = await lstat(file);
    if (!info.isFile() || info.size > 65536) return false;
    const project = (JSON.parse(await readFile(file, 'utf8')) as {project?: {kind?: unknown; hidden?: unknown}} | null)?.project;
    return project?.kind === 'credentials' || project?.hidden === true;
  } catch {
    return false;
  }
}
