import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const UPDATE_ZIP_NAME = 'update.zip';

export function getBaseCachePath(): string {
  const homeDir = os.homedir();
  if (process.platform === 'win32') {
    return process.env.LOCALAPPDATA || path.join(homeDir, 'AppData', 'Local');
  }
  if (process.platform === 'darwin') {
    return path.join(homeDir, 'Library', 'Caches');
  }
  return process.env.XDG_CACHE_HOME || path.join(homeDir, '.cache');
}

export function resolveUpdaterCacheDirName(
  appName: string,
  updateConfigPath?: string | null
): string {
  if (updateConfigPath && fs.existsSync(updateConfigPath)) {
    try {
      const raw = fs.readFileSync(updateConfigPath, 'utf8');
      const match = raw.match(/^updaterCacheDirName:\s*(.+)$/m);
      if (match) {
        const value = match[1].trim().replace(/^['"]|['"]$/g, '');
        if (value) {
          return value;
        }
      }
    } catch {
      // ignore; fall back to app name
    }
  }
  return appName;
}

export function getUpdaterCacheDir(appName: string, updateConfigPath?: string | null): string {
  return path.join(getBaseCachePath(), resolveUpdaterCacheDirName(appName, updateConfigPath));
}

export function hasCachedUpdateZip(appName: string, updateConfigPath?: string | null): boolean {
  const cacheDir = getUpdaterCacheDir(appName, updateConfigPath);
  return fs.existsSync(path.join(cacheDir, UPDATE_ZIP_NAME));
}
