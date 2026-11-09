import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** Keep SDK sockets in private directories within sun_path. */
export const resolveLocalSdkUnixEndpoint = (ipcDir: string, endpointName: string): string => {
  const limit = process.platform === 'darwin' ? 103 : 107;
  const endpoint = path.join(ipcDir, `${endpointName}.sock`);
  if (Buffer.byteLength(endpoint) <= limit) return endpoint;

  const hash = crypto.createHash('sha256').update(endpoint).digest('hex').slice(0, 24);
  const shortened = path.join(ipcDir, `${hash}.sock`);
  if (Buffer.byteLength(shortened) <= limit) return shortened;

  const temp = fs.realpathSync(os.tmpdir());
  const profileHash = crypto.createHash('sha256').update(ipcDir).digest('hex').slice(0, 20);
  const directory = path.join(temp, 'a-' + profileHash);
  const fallback = path.join(directory, hash.slice(0, 20));
  if (Buffer.byteLength(fallback) > limit) throw new Error('Local SDK IPC directory is too long for a Unix socket');
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const stat = fs.lstatSync(directory);
  if (!stat.isDirectory() || stat.uid !== process.getuid?.() || (stat.mode & 0o077) !== 0 || fs.realpathSync(directory) !== directory)
    throw new Error('Private Local SDK socket directory required');
  return fallback;
};
