import { execFile } from 'node:child_process';
import { realpath } from 'node:fs/promises';
import { basename, dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);

async function git(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await run('git', ['--no-optional-locks', ...args], {
    cwd,
    env: { ...process.env, LC_ALL: 'C' },
    encoding: 'utf8',
    maxBuffer: 4 * 1024 * 1024,
    timeout: 10_000,
    windowsHide: true,
  });
  return stdout;
}

async function canonicalEntryPath(path: string): Promise<string> {
  const parent = dirname(path);
  if (parent === path) return path;
  try {
    return resolve(await realpath(parent), basename(path));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return resolve(await canonicalEntryPath(parent), basename(path));
  }
}

export async function listUncommittedTaskPaths(
  workspace: string,
  attributedPaths: Iterable<string>
): Promise<string[]> {
  const paths = [...new Set(attributedPaths)].filter(path => isAbsolute(path));
  if (paths.length === 0) return [];

  let root: string;
  try {
    root = await realpath((await git(workspace, ['rev-parse', '--show-toplevel'])).replace(/\r?\n$/, ''));
  } catch (error) {
    const stderr = (error as { stderr?: string }).stderr;
    if (stderr?.startsWith('fatal: not a git repository')) return [];
    throw error;
  }

  const owned = new Set<string>();
  for (const path of paths) {
    const entry = relative(root, await canonicalEntryPath(path));
    if (entry && entry !== '..' && !entry.startsWith(`..${sep}`) && !isAbsolute(entry)) {
      owned.add(entry.split(sep).join('/'));
    }
  }
  if (owned.size === 0) return [];

  const status = await git(root, [
    '--literal-pathspecs', 'status', '--porcelain=v1', '-z', '--no-renames', '--untracked-files=all', '--', ...owned,
  ]);
  return status.split('\0').flatMap(record => {
    const path = record.slice(3);
    return owned.has(path) ? [path] : [];
  });
}
