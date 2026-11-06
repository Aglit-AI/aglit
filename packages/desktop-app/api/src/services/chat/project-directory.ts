import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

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
  const directories: { name: string; path: string }[] = [];
  let truncated = false;
  let scanned = 0;
  const entries = await fs.opendir(directory);
  for await (const entry of entries) {
    if (++scanned > 2000) { truncated = true; break; }
    if (entry.name.startsWith('.')) continue;
    const target = path.join(directory, entry.name);
    if (!entry.isDirectory() && !(entry.isSymbolicLink() && await fs.stat(target).then(stat => stat.isDirectory()).catch(() => false))) continue;
    if (directories.length === 200) { truncated = true; break; }
    directories.push({ name: entry.name, path: target });
  }
  directories.sort((a, b) => a.name.localeCompare(b.name));
  return { path: directory, parent: path.dirname(directory), directories, truncated };
}
