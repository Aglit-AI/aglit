import fs from 'node:fs';
import path from 'node:path';
import type { Request } from 'express';

let sourceProfile: { path: string; configPath: string; dev: number; ino: number } | undefined;

const enrolledRuntime = (): boolean =>
  process.env.AGLIT_LOCAL_GUEST === '1' || process.env.AGLIT_MANAGED_DEVICE === '1' ||
  process.env.AGLIT_MANAGED_RUNTIME === '1' || !!process.env.AGLIT_MANAGED_DEVICE_ID ||
  process.env.AGLIT_DEV_SIGNED_CUSTOMER_CONTAINER === '1';

/** Only the actual standalone source entry can enable its local operator scope.
 * An environment flag or request-supplied identity cannot enable it.
 * This module lives outside the HMR source cache so reloads retain the same profile.
 */
export function configureSourceDevelopmentSdkOperator(profile: string, configPath: string): void {
  const entry = path.resolve(process.argv[1] ?? '');
  const sourceServer = entry === path.join(__dirname, 'dev-server.ts');
  const sourceElectron = (process as any).type === 'browser' &&
    entry === path.join(__dirname, 'main.js') && !require('electron').app.isPackaged;
  if (process.env.NODE_ENV !== 'development' || enrolledRuntime() ||
      (!sourceServer && !sourceElectron)) return;
  const resolved = path.resolve(profile);
  if (!path.basename(resolved).includes('(Dev)') ||
      path.resolve(configPath) !== path.join(resolved, 'ipc', 'sdk-ipc.json')) return;
  const stat = fs.lstatSync(resolved);
  if (!stat.isDirectory() || stat.isSymbolicLink() || stat.uid !== process.getuid?.() ||
      (stat.mode & 0o022) || fs.realpathSync(resolved) !== resolved) return;
  sourceProfile = { path: resolved, configPath, dev: stat.dev, ino: stat.ino };
}

export const isSourceDevelopmentSdkRuntime = (): boolean => !!sourceProfile;

/** Called only after the consolidated middleware authenticates the SDK credential. */
export function isSourceDevelopmentSdkOperator(req: Request, profile: string): boolean {
  const owner = sourceProfile;
  if (!owner || process.env.NODE_ENV !== 'development' || enrolledRuntime() ||
      path.resolve(profile) !== owner.path ||
      process.env.AGLIT_API_SDK_IPC_CONFIG_PATH !== owner.configPath ||
      !['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress ?? '') ||
      req.path.startsWith('/remote-access/')) return false;
  try {
    const root = fs.lstatSync(owner.path);
    if (root.dev !== owner.dev || root.ino !== owner.ino) return false;
    return [owner.path, path.dirname(owner.configPath), owner.configPath].every((file, index) => {
      const stat = fs.lstatSync(file);
      return fs.realpathSync(file) === file && !stat.isSymbolicLink() &&
        stat.uid === process.getuid?.() && !(stat.mode & (index === 0 ? 0o022 : 0o077)) &&
        (index < 2 ? stat.isDirectory() : stat.isFile() && stat.nlink === 1);
    });
  } catch { return false; }
}
