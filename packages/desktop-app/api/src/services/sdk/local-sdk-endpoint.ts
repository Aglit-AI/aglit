import crypto from 'node:crypto';
import path from 'node:path';

/** Keep generation sockets inside the private IPC directory and within sun_path. */
export const resolveLocalSdkUnixEndpoint = (ipcDir: string, endpointName: string): string => {
  const limit = process.platform === 'darwin' ? 103 : 107;
  const endpoint = path.join(ipcDir, `${endpointName}.sock`);
  if (Buffer.byteLength(endpoint) <= limit) return endpoint;

  const hash = crypto.createHash('sha256').update(endpoint).digest('hex').slice(0, 24);
  const shortened = path.join(ipcDir, `sdk-${hash}.sock`);
  if (Buffer.byteLength(shortened) > limit) {
    throw new Error('Local SDK IPC directory is too long for a Unix socket');
  }
  return shortened;
};
