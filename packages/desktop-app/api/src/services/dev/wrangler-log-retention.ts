import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

const execute = promisify(execFile);
const DAY = 24 * 60 * 60 * 1000;

async function openFiles(directory: string): Promise<ReadonlySet<string>> {
  // Windows denies deletion of open files, but cannot supply this inventory. Fail closed
  // there until the platform's open-file inventory is available.
  if (process.platform === 'win32') throw new Error('Open-file inventory unavailable');
  let stdout: string;
  try {
    const inventory = await execute('lsof', ['-nP', '-Fn', '+d', directory], {
      timeout: 10_000,
      maxBuffer: 4 * 1024 * 1024,
    });
    if (inventory.stderr.trim()) throw new Error('Incomplete open-file inventory');
    stdout = inventory.stdout;
  } catch (error) {
    const result = error as { code?: number; stdout?: string; stderr?: string };
    // lsof returns 1 for a complete inventory with no open files.
    if (result.code !== 1 || result.stderr?.trim()) throw error;
    stdout = result.stdout ?? '';
  }
  return new Set(stdout.split('\n').filter(line => line.startsWith('n')).map(line => line.slice(1)));
}

/** Bound disposable CLI diagnostics without touching provider histories or proof assets. */
export async function pruneWranglerLogs(
  directory: string,
  options: {
    now?: number;
    budgetBytes?: number;
    listOpenFiles?: (directory: string) => Promise<ReadonlySet<string>>;
  } = {}
): Promise<{ deleted: number; freedBytes: number }> {
  const empty = { deleted: 0, freedBytes: 0 };
  try {
    // Do not follow a redirected log root into another user's storage.
    if ((await fs.realpath(directory)) !== path.resolve(directory)) return empty;
    const entries = await fs.readdir(directory, { withFileTypes: true });
    const files = [];
    for (const entry of entries) {
      if (!entry.isFile() || !/^wrangler-[\d_-]+\.log$/.test(entry.name)) continue;
      const filePath = path.join(directory, entry.name);
      const stat = await fs.lstat(filePath);
      if (stat.isFile()) files.push({ filePath, stat });
    }
    let total = files.reduce((sum, file) => sum + file.stat.size, 0);
    const budget = options.budgetBytes ?? 256 * 1024 * 1024;
    if (total <= budget) return empty;
    const protectedFiles = await (options.listOpenFiles ?? openFiles)(directory);
    const cutoff = (options.now ?? Date.now()) - DAY;
    const result = { ...empty };
    for (const file of files.sort((a, b) => a.stat.mtimeMs - b.stat.mtimeMs)) {
      if (total <= budget) break;
      if (file.stat.mtimeMs >= cutoff || protectedFiles.has(file.filePath)) continue;
      const current = await fs.lstat(file.filePath);
      if (
        !current.isFile() || current.ino !== file.stat.ino ||
        current.size !== file.stat.size || current.mtimeMs !== file.stat.mtimeMs
      ) continue;
      await fs.unlink(file.filePath);
      total -= current.size;
      result.deleted += 1;
      result.freedBytes += current.size;
    }
    return result;
  } catch {
    // Missing paths and incomplete inventories must never broaden cleanup scope.
    return empty;
  }
}
