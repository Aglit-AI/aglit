import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readNativePhysicalHost } from '../services/user/local-host-hardware';

/** Lightweight entry boundary. Imports no storage, SDK client, router or runtime startup. */
export function assertUnmanagedHostShellEnvironment(): void {
  if (
    process.env.NODE_ENV !== 'development' ||
    ['AGLIT_MANAGED_DEVICE', 'AGLIT_MANAGED_RUNTIME', 'AGLIT_LOCAL_GUEST'].some(
      k => Boolean(process.env[k]) && process.env[k] !== '0'
    ) ||
    [
      'AGLIT_MANAGED_DEVICE_ID',
      'AGLIT_REMOTE_ACCESS_DEVICE_ID',
      'AGLIT_DEPLOY_GENERATION_ID',
      'AGLIT_RUNTIME_SUPERVISOR_MAIN_PORT',
    ].some(k => Boolean(process.env[k])) ||
    ['AGLIT_REMOTE_ACCESS_ENABLED', 'AGLIT_REMOTE_TUNNELS_ENABLED'].some(
      k => process.env[k] !== '0'
    )
  )
    throw new Error('Explicit unmanaged non-production host environment required');
}

function assertFreshHostShellProfileEnvironment(): void {
  assertUnmanagedHostShellEnvironment();
  if (process.env.AGLIT_USER_DATA_PATH || process.env.AGLIT_API_SDK_IPC_CONFIG_PATH) {
    throw new Error('Inherited runtime storage or SDK identity is forbidden');
  }
}

/** Native entry preflight. Reject a guest before creating storage or SDK identity. */
export async function createFreshPhysicalHostShellProfile(): Promise<string> {
  assertFreshHostShellProfileEnvironment();
  await readNativePhysicalHost();
  // Recheck after the async native probe, before any filesystem side effect.
  return createFreshHostShellProfile();
}

/** Fresh process only. Never import/copy an installed profile or SDK credential. */
export function createFreshHostShellProfile(): string {
  assertFreshHostShellProfileEnvironment();
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'aglit-local-host-shell-'));
  fs.chmodSync(root, 0o700);
  const sdkPath = path.join(root, 'local-sdk.json');
  fs.writeFileSync(
    sdkPath,
    JSON.stringify({ token: crypto.randomBytes(32).toString('base64url') }),
    { flag: 'wx', mode: 0o600 }
  );
  process.env.AGLIT_USER_DATA_PATH = root;
  process.env.AGLIT_API_SDK_IPC_CONFIG_PATH = sdkPath;
  return root;
}
