import { computerTransferDirectory } from './team-access-catalog';
import type { TeamAccessEnv } from './team-access-state';
import type { KVNamespace } from '@cloudflare/workers-types';
import { createHash, createPublicKey } from 'node:crypto';

export type ComputerIdentityEnv = TeamAccessEnv & { SCOPED_REMOTE_DEVICES?: KVNamespace };
export type ComputerIdentity = {
  deviceId: string; publicKey: string; publicKeyFingerprint: string;
  ownerUserId: string; ownerEmail?: string;
};
// Native phone project credentials do not identify remotely hosted computers.
export const isProjectPhoneDeviceId = (deviceId: string) => /^mobile-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(deviceId);
// Whether a public key text is a >=2048-bit RSA key with this SPKI fingerprint depends only
// on those two strings, so the parse is computed once per distinct pair.
const keyChecks = new Map<string, boolean>();
const KEY_CHECK_LIMIT = 1024;
function rsaKeyMatchesFingerprint(publicKey: string, fingerprint: string): boolean {
  const cacheKey = fingerprint + '\n' + publicKey;
  const known = keyChecks.get(cacheKey);
  if (known !== undefined) return known;
  let matches = false;
  try {
    const key = createPublicKey(publicKey);
    matches = key.asymmetricKeyType === 'rsa' && (key.asymmetricKeyDetails?.modulusLength ?? 0) >= 2048 &&
      createHash('sha256').update(key.export({ type: 'spki', format: 'der' })).digest('hex') === fingerprint;
  } catch { matches = false; }
  if (keyChecks.size >= KEY_CHECK_LIMIT) keyChecks.clear();
  keyChecks.set(cacheKey, matches);
  return matches;
}

const computerKey = (deviceId: string) => `workspace-device:global:device:${encodeURIComponent(deviceId)}`;
export async function hasPublishedComputer(env: ComputerIdentityEnv, deviceId: string) {
  return (await env.SCOPED_REMOTE_DEVICES?.get(computerKey(deviceId), { type: 'text', cacheTtlBypass: true } as any)) != null;
}

/** Public keys are enrolled by the authenticated owner, never by a signed request itself. */
export async function enrolledComputerIdentity(env: ComputerIdentityEnv, deviceId: string, options: { requireEnabled?: boolean } = {}): Promise<ComputerIdentity | undefined> {
  if (isProjectPhoneDeviceId(deviceId)) return;
  const row = await env.SCOPED_REMOTE_DEVICES?.get<ComputerIdentity & { enabled?: boolean }>(
    computerKey(deviceId), { type: 'json', cacheTtlBypass: true } as any);
  if (!row || row.deviceId !== deviceId || row.enabled === false || !row.ownerUserId ||
      typeof row.publicKey !== 'string' || !row.publicKey.trim() ||
      typeof row.publicKeyFingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(row.publicKeyFingerprint)) return;
  if (options.requireEnabled && (row.enabled !== true || row.publicKey.trim().length < 256 || row.publicKey.length > 16384 ||
      !/^-----BEGIN PUBLIC KEY-----[\r\nA-Za-z0-9+/=]+-----END PUBLIC KEY-----$/.test(row.publicKey.trim()))) return;
  if (options.requireEnabled && !rsaKeyMatchesFingerprint(row.publicKey, row.publicKeyFingerprint)) return;
  if (env.TEAM_ACCESS_STATE && !await computerTransferDirectory(env)
      .computerEnrollmentAllowed(deviceId, row.ownerUserId, row.publicKeyFingerprint)) return;
  return { deviceId, publicKey: options.requireEnabled ? row.publicKey.trim() : row.publicKey, publicKeyFingerprint: row.publicKeyFingerprint,
    ownerUserId: row.ownerUserId, ownerEmail: row.ownerEmail };
}
