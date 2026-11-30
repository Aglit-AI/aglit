import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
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
  const electron = (process as any).type === 'browser' && !require('electron').app.isPackaged;
  const sourceElectron = electron && entry === path.join(__dirname, 'main.js');
  let computerUseProfile: string | undefined;
  if (electron && process.env.AGLIT_DEV_COMPUTER_USE_ROOT) {
    const receipt = require('../shared/computer-use-development.cjs').readComputerUseDevelopment();
    const appPath = require('electron').app.getAppPath();
    const manifest = JSON.parse(fs.readFileSync(path.join(appPath, 'package.json'), 'utf8'));
    // This module can be externalized into api/*.ts by the source loader.
    // Its __dirname then describes source, not the executing Electron generation.
    // Require the manifest's native main to be loaded in Node's module cache.
    // Electron's require.main can remain its bootstrap; importer order can vary.
    const main = typeof manifest.main === 'string' ? require.cache[manifest.main]?.filename : undefined;
    const nativeMain = typeof main === 'string' && path.isAbsolute(main) &&
      fs.realpathSync(main) === main && path.basename(main) === 'main.js' &&
      path.basename(path.dirname(main)) === 'electron' &&
      path.basename(path.dirname(path.dirname(main))) === 'desktop-app';
    if (receipt && entry === appPath && appPath === path.join(receipt.root, 'source-app') &&
        fs.realpathSync(process.execPath) === receipt.executable &&
        manifest.name === 'aglit-computer-use-source' && nativeMain && manifest.main === main &&
        createHash('sha256').update(fs.readFileSync(receipt.executable)).digest('hex') === receipt.sha256)
      computerUseProfile = receipt.profile;
  }
  if (process.env.NODE_ENV !== 'development' || enrolledRuntime() ||
      (!sourceServer && !sourceElectron && !computerUseProfile)) return;
  const resolved = path.resolve(profile);
  if ((!path.basename(resolved).includes('(Dev)') && resolved !== computerUseProfile) ||
      path.resolve(configPath) !== path.join(resolved, 'ipc', 'sdk-ipc.json')) return;
  const stat = fs.lstatSync(resolved);
  if (!stat.isDirectory() || stat.isSymbolicLink() || fs.realpathSync(resolved) !== resolved) return;
  if (process.platform === 'win32') {
    try {
      require('./src/services/deploy/runtime-release-windows-custody.cjs').verify(resolved, resolved);
    } catch { return; }
  } else if (stat.uid !== process.getuid?.() || (stat.mode & 0o022)) return;
  sourceProfile = { path: resolved, configPath, dev: stat.dev, ino: stat.ino };
}

export const isSourceDevelopmentSdkRuntime = (): boolean => !!sourceProfile;

// Each Dev request re-proves custody (about seven filesystem calls). After the root
// identity check below, reuse a successful full proof for one second. Failures are never reused.
const OWNER_PROOF_REUSE_MS = 1000;
let ownerProvenAt = 0;

/** Recheck the actual source owner's custody for private local model transports. */
export function assertSourceDevelopmentSdkOwner(): void {
  const owner = sourceProfile;
  if (!owner || process.env.NODE_ENV !== 'development' || enrolledRuntime() ||
      process.env.AGLIT_API_SDK_IPC_CONFIG_PATH !== owner.configPath) {
    throw new Error('Private source development owner required');
  }
  const root = fs.lstatSync(owner.path);
  if (root.dev !== owner.dev || root.ino !== owner.ino)
    throw new Error('Private source development custody changed');
  if (Date.now() - ownerProvenAt < OWNER_PROOF_REUSE_MS) return;
  ownerProvenAt = 0;
  if (process.platform === 'win32') {
    require('./src/services/deploy/runtime-release-windows-custody.cjs').verify(
      path.dirname(owner.configPath), owner.path, { file: owner.configPath }
    );
    ownerProvenAt = Date.now();
    return;
  }
  if (![owner.path, path.dirname(owner.configPath), owner.configPath].every((file, index) => {
        const stat = fs.lstatSync(file);
        return fs.realpathSync(file) === file && !stat.isSymbolicLink() &&
          stat.uid === process.getuid?.() && !(stat.mode & (index === 0 ? 0o022 : 0o077)) &&
          (index < 2 ? stat.isDirectory() : stat.isFile() && stat.nlink === 1);
      })) throw new Error('Private source development custody changed');
  ownerProvenAt = Date.now();
}

/** Called only after the consolidated middleware authenticates the SDK credential. */
export function isSourceDevelopmentSdkOperator(req: Request, profile: string): boolean {
  const owner = sourceProfile;
  if (!owner || process.env.NODE_ENV !== 'development' || enrolledRuntime() ||
      path.resolve(profile) !== owner.path ||
      process.env.AGLIT_API_SDK_IPC_CONFIG_PATH !== owner.configPath ||
      !['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress ?? '') ||
      req.path.startsWith('/remote-access/')) return false;
  try {
    assertSourceDevelopmentSdkOwner();
    return true;
  } catch { return false; }
}
