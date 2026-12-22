// Projects → Setup → Credentials: each registered project gets one private system
// credentials folder on its original computer, inside the app profile
// (`project-credentials/<project id>`), outside the source tree and never synced.
// This lists names, folders and times only; file contents are never read here.
// Nothing writes to the folder yet, and deploy tooling does not read it.
import fs from 'node:fs/promises';
import path from 'node:path';

export type CredentialFolder = { name: string; local_path: string; role: string; enabled: boolean };
/** Keep project credentials in the native account profile, outside the source tree and chooser. */
export async function ensureProjectCredentialFolder(profile: string, projectId: string): Promise<string> {
  if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(projectId)) {
    throw Error('Registered project required for its credentials folder');
  }
  const originalProfile = await fs.realpath(profile);
  const root = path.join(originalProfile, 'project-credentials');
  const directory = path.join(root, projectId.toLowerCase());
  for (const candidate of [root, directory]) {
    try {
      await fs.mkdir(candidate, { mode: 0o700 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
    const entry = await fs.lstat(candidate);
    if (!entry.isDirectory() || entry.isSymbolicLink() || await fs.realpath(candidate) !== candidate ||
        (process.getuid && (entry.uid !== process.getuid() || (entry.mode & 0o077) !== 0))) {
      throw Error('Original private project credentials folder required');
    }
  }
  return directory;
}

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
