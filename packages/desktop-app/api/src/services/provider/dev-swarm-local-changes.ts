import { execFile } from 'node:child_process';
import { lstat, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
const options = { timeout: 10_000, maxBuffer: 4 * 1024 * 1024, windowsHide: true };
type Change = { path: string; additions: number; deletions: number; patch?: string };

export async function readDevSwarmLocalChanges(projectPath: string) {
  const git = async (args: string[]) => (await run('git', ['--literal-pathspecs', '-C', projectPath, ...args], options)).stdout;
  // Compare HEAD to the working tree, including the index, without external diff drivers.
  const [tracked, untracked] = await Promise.all([
    git(['diff', '--no-ext-diff', '--no-textconv', '--no-renames', '--numstat', '-z', 'HEAD', '--']),
    git(['ls-files', '--others', '--exclude-standard', '-z']),
  ]);
  const changes: Change[] = tracked.split('\0').filter(Boolean).map(row => {
    const first = row.indexOf('\t'), second = row.indexOf('\t', first + 1);
    return { path: row.slice(second + 1), additions: Number(row.slice(0, first)) || 0,
      deletions: Number(row.slice(first + 1, second)) || 0 };
  });
  const newPaths = new Set(untracked.split('\0').filter(Boolean));
  for (const path of newPaths) changes.push({ path, additions: 0, deletions: 0 });
  const files = changes.slice(0, 300);
  let budget = 512_000;
  for (const [index, file] of files.entries()) {
    // Keep large repositories responsive; list every selected file even without a patch.
    if (index >= 50 || budget <= 0) continue;
    if (newPaths.has(file.path)) {
      const path = join(projectPath, file.path);
      const stat = await lstat(path).catch(() => undefined);
      if (!stat?.isFile() || stat.size > 24_000) continue;
      const content = await readFile(path, 'utf8').catch(() => undefined);
      if (content === undefined || content.includes('\0')) continue;
      const lines = content.split('\n');
      if (lines.at(-1) === '') lines.pop();
      file.additions = lines.length;
      file.patch = lines.length ? `--- /dev/null\n+++ b/${file.path}\n@@ -0,0 +1,${lines.length} @@\n${lines.map(line => '+' + line).join('\n')}\n` : undefined;
    } else {
      const patch = await git(['diff', '--no-ext-diff', '--no-textconv', '--no-renames', '--no-color', '--unified=3', 'HEAD', '--', file.path]).catch(() => undefined);
      if (patch && patch.length <= 24_000) file.patch = patch;
    }
    if (file.patch && file.patch.length <= budget) budget -= file.patch.length;
    else file.patch = undefined;
  }
  return { files, files_limited: changes.length > files.length };
}
