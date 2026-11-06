import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';

const release = require('./scrcpy-server-release.json') as {
  version: string; sha256: string; bytes: number;
};
let verified: { identity: string; serverPath: string; serverVersion: string } | undefined;

/** Optional, explicitly installed public encoder. Never downloads or starts ADB. */
export function installedAndroidVideoServer() {
  const serverPath = path.join(os.homedir(), '.aglit-ai/tools/scrcpy', release.version, 'scrcpy-server');
  let fd: number;
  try { fd = fs.openSync(serverPath, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error; }
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size !== release.bytes ||
        fs.realpathSync(serverPath) !== serverPath ||
        process.platform !== 'win32' && (stat.uid !== process.getuid?.() || (stat.mode & 0o022)))
      throw Error('Original-user Android video encoder required');
    const identity = JSON.stringify([stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs]);
    if (verified?.identity === identity) return verified;
    if (createHash('sha256').update(fs.readFileSync(fd)).digest('hex') !== release.sha256)
      throw Error('Android video encoder does not match its pinned official release');
    const named = fs.lstatSync(serverPath), held = fs.fstatSync(fd);
    if ([named, held].some(value => value.ino !== stat.ino || value.dev !== stat.dev ||
        value.size !== stat.size || value.mtimeMs !== stat.mtimeMs || value.ctimeMs !== stat.ctimeMs))
      throw Error('Android video encoder changed during verification');
    verified = { identity, serverPath, serverVersion: release.version };
    return verified;
  } finally { fs.closeSync(fd); }
}
