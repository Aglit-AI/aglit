import { lstat } from 'node:fs/promises';
import { join } from 'node:path';

async function occupied(file: string) {
  try {
    await lstat(file);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return false;
  }
}

// A disconnected client can leave ordinary folders at both previous display
// names. Never adopt, merge or delete them. Only reuse an owned link name
// after the projection has checked its receipt and removed the old link.
export async function* availableProjectLinks(root: string, name: string, suffix: string,
  previous: string | undefined, remote: boolean) {
  if (!/^[0-9a-f]{12}$/.test(suffix) || !name || /[\\/:]/.test(name) || /^\.{1,2}$/.test(name))
    throw Error('Invalid project link identity');
  const alternate = name.slice(0, 75) + ' (' + suffix + ')';
  const candidates = [name, alternate];
  if (remote) candidates.push(name.slice(0, 75) + ' (Shared ' + suffix + ')');
  if (previous && candidates.includes(previous)) candidates.unshift(previous);
  for (const candidate of new Set(candidates)) {
    const link = join(root, candidate);
    if (!await occupied(link) && !await occupied(link + '.lnk')) yield candidate;
  }
}
