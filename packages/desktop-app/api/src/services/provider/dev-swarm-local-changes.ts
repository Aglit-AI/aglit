import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
const options = { timeout: 10_000, maxBuffer: 4 * 1024 * 1024, windowsHide: true };
type Change = { path: string; additions: number; deletions: number; patch?: string };

export async function readDevSwarmLocalChanges(projectPath: string, base = 'HEAD') {
  const git = async (args: string[]) => (await run('git', ['--literal-pathspecs', '-C', projectPath, ...args], options)).stdout;
  const [tracked, untracked] = await Promise.all([
    git(['diff', '--no-ext-diff', '--no-textconv', '--no-renames', '--numstat', '-z', base, '--']),
    git(['ls-files', '--others', '--exclude-standard', '-z']),
  ]);
  const changes: Change[] = tracked.split('\0').filter(Boolean).map(row => {
    const first = row.indexOf('\t'), second = row.indexOf('\t', first + 1);
    return { path: row.slice(second + 1), additions: Number(row.slice(0, first)) || 0,
      deletions: Number(row.slice(first + 1, second)) || 0 };
  });
  const trackedPaths = new Set(changes.map(file => file.path));
  const newPaths = new Set(untracked.split('\0').filter(path => path && !trackedPaths.has(path)));
  for (const path of newPaths) changes.push({ path, additions: 0, deletions: 0 });
  const files = changes.slice(0, 300);
  let budget = 512_000;
  const readPatch = async (file: Change, limit: number) => {
    if (!newPaths.has(file.path)) {
      return git(['diff', '--no-ext-diff', '--no-textconv', '--no-renames', '--no-color', '--unified=3', base, '--', file.path]);
    }
    const path = join(projectPath, file.path);
    const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    try {
      if (!(await handle.stat()).isFile()) return;
      const buffer = Buffer.alloc(limit + 1);
      const { bytesRead } = await handle.read(buffer);
      const content = buffer.subarray(0, bytesRead).toString('utf8');
      if (content.includes('\0')) return;
      const lines = content.split('\n');
      if (lines.at(-1) === '') lines.pop();
      if (bytesRead < buffer.length) file.additions = lines.length;
      if (lines.length) return `--- /dev/null\n+++ b/${file.path}\n@@ -0,0 +1,${lines.length} @@\n${lines.map(line => '+' + line).join('\n')}\n`;
    } finally {
      await handle.close();
    }
  };
  // Reserve part of the response for every listed file before spending extra
  // space on early files. Bound Git process concurrency on busy projects.
  const reserve = Math.floor(budget / Math.max(files.length, 1));
  const notice = '\n Preview shortened. Open the file in the project to see the rest.';
  for (let index = 0; index < files.length; index += 8) {
    const batch = files.slice(index, index + 8);
    const limit = Math.min(24_000, reserve + Math.floor((budget - reserve * (files.length - index)) / batch.length));
    const patches = await Promise.all(batch.map(file => readPatch(file, limit).catch(() => undefined)));
    for (const [offset, patch] of patches.entries()) {
      if (!patch) continue;
      const prefix = patch.slice(0, limit - notice.length);
      const newline = prefix.lastIndexOf('\n');
      batch[offset].patch = patch.length <= limit ? patch
        : (newline > 0 && prefix.length - newline < 256 ? prefix.slice(0, newline) : prefix) + notice;
      budget -= batch[offset].patch!.length;
    }
  }
  return { files, files_limited: changes.length > files.length };
}
