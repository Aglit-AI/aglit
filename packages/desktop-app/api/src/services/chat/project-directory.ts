import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isHiddenProjectName, nativeHiddenProjectPaths } from './project-visibility';

export async function resolveProjectDirectory(value: unknown): Promise<string> {
  if (typeof value !== 'string' || !value.trim() || value.length > 4096 || value.includes('\0'))
    throw new Error('Choose an existing absolute folder path on this computer.');
  const input = value.trim();
  const expanded = input === '~' ? os.homedir() : /^~[\\/]/.test(input) ? path.join(os.homedir(), input.slice(2)) : input;
  if (!path.isAbsolute(expanded)) throw new Error('Use an absolute folder path on this computer.');
  const directory = await fs.realpath(expanded);
  if (!(await fs.stat(directory)).isDirectory()) throw new Error('Choose a folder, rather than a file.');
  await fs.access(directory, fs.constants.R_OK | fs.constants.X_OK);
  return directory;
}

export async function browseProjectDirectory(value: unknown) {
  const directory = await resolveProjectDirectory(value);
  if (isHiddenProjectName(path.basename(directory)) || (await nativeHiddenProjectPaths([directory])).has(directory))
    throw new Error('Choose a visible project folder.');
  const directories: { name: string; path: string }[] = [];
  let truncated = false;
  let scanned = 0;
  let candidates: { name: string; path: string; resolved: string }[] = [];
  const collectVisible = async () => {
    const hidden = await nativeHiddenProjectPaths(candidates.flatMap(entry => [entry.path, entry.resolved]));
    for (const entry of candidates) {
      if (hidden.has(entry.path) || hidden.has(entry.resolved)) continue;
      if (directories.length === 200) { truncated = true; break; }
      directories.push({ name: entry.name, path: entry.path });
    }
    candidates = [];
  };
  const entries = await fs.opendir(directory);
  for await (const entry of entries) {
    if (++scanned > 2000) { truncated = true; break; }
    if (isHiddenProjectName(entry.name)) continue;
    const target = path.join(directory, entry.name);
    const resolved = entry.isDirectory() ? target : entry.isSymbolicLink()
      ? await fs.realpath(target).catch(() => undefined) : undefined;
    if (!resolved || isHiddenProjectName(path.basename(resolved)) ||
        entry.isSymbolicLink() && !(await fs.stat(resolved).then(stat => stat.isDirectory()).catch(() => false))) continue;
    candidates.push({ name: entry.name, path: target, resolved });
    if (candidates.length === 64) {
      await collectVisible();
      if (truncated) break;
    }
  }
  if (candidates.length) await collectVisible();
  directories.sort((a, b) => a.name.localeCompare(b.name));
  return { path: directory, parent: path.dirname(directory), directories, truncated };
}
