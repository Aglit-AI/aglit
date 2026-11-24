// Project page Credentials tab: the files in this computer's synced credentials
// folders (`.aglit-config` `{"project":{"kind":"credentials"}}`), which deploy
// tooling reads in place (docs/development/deploy-secrets.md). Names, folders and
// times only; file contents are never read here.
import fs from 'node:fs/promises';
import path from 'node:path';

export type CredentialFolder = { name: string; local_path: string; role: string; enabled: boolean };
type File = { path: string; modified: string };

const limit = 500;

async function listFiles(root: string) {
  const files: File[] = [];
  const walk = async (directory: string, depth: number): Promise<void> => {
    const entries = await fs.readdir(directory, { withFileTypes: true });
    for (const entry of entries) {
      if (files.length >= limit) return;
      if (entry.name.startsWith('.')) continue;
      const full = path.join(directory, entry.name);
      // Symlinks are skipped: a link could point outside the folder.
      if (entry.isDirectory() && depth < 3) await walk(full, depth + 1).catch(() => undefined);
      else if (entry.isFile()) {
        const stat = await fs.lstat(full).catch(() => null);
        if (stat?.isFile()) files.push({ path: path.relative(root, full).split(path.sep).join('/'), modified: stat.mtime.toISOString() });
      }
    }
  };
  await walk(root, 0);
  return { files: files.sort((a, b) => a.path.localeCompare(b.path)), truncated: files.length >= limit };
}

export async function listCredentialFolderFiles(folders: CredentialFolder[]) {
  return {
    folders: await Promise.all(folders.map(async folder => {
      const base = { name: folder.name, role: folder.role, enabled: folder.enabled };
      // A followed folder may need mounting first; do not wait on it.
      const listing = await Promise.race([
        listFiles(folder.local_path).catch(() => null),
        new Promise<null>(resolve => setTimeout(() => resolve(null), 5_000).unref?.()),
      ]);
      return listing ? { ...base, available: true, ...listing } : { ...base, available: false, files: [], truncated: false };
    })),
  };
}
