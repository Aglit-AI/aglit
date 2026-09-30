import { createHash, randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import { PathManager } from '../../utils/path-manager';
const digest = (s: string) => createHash('sha256').update(s).digest('hex');
function directory(key: string): string {
  const configured = process.env.AGLIT_SKILLS_BACKUP_DIRECTORY;
  if (configured && !path.isAbsolute(configured))
    throw new Error('AGLIT_SKILLS_BACKUP_DIRECTORY must be absolute');
  return path.join(
    configured || path.join(PathManager.getUserDataPath(), 'skill-backups'),
    digest(key)
  );
}
export async function backupSkills(key: string, payload: unknown): Promise<void> {
  const dir = directory(key);
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  const data = JSON.stringify(payload);
  const snapshot = JSON.stringify({
    version: 1,
    key,
    sha256: digest(data),
    data,
    savedAt: new Date().toISOString(),
  });
  const id = `${Date.now()}-${randomUUID()}`;
  await fs.writeFile(path.join(dir, `${id}.json`), snapshot, { flag: 'wx', mode: 0o600 });
  const temp = path.join(dir, `${id}.tmp`);
  await fs.writeFile(temp, snapshot, { flag: 'wx', mode: 0o600 });
  await fs.rename(temp, path.join(dir, 'latest.json'));
  const old = (await fs.readdir(dir))
    .filter(n => /^\d+-[a-f0-9-]+\.json$/.test(n))
    .sort()
    .slice(0, -20);
  await Promise.all(old.map(n => fs.unlink(path.join(dir, n))));
}
export async function restoreSkills<T>(key: string): Promise<T | null> {
  try {
    const record = JSON.parse(await fs.readFile(path.join(directory(key), 'latest.json'), 'utf8'));
    if (
      record.version !== 1 ||
      record.key !== key ||
      typeof record.data !== 'string' ||
      record.sha256 !== digest(record.data)
    )
      return null;
    return JSON.parse(record.data) as T;
  } catch {
    return null;
  }
}
