import { retiredEnrollment } from './team-access-catalog';
import type { TeamAccessEnv } from './team-access-state';
import type { KVNamespace } from '@cloudflare/workers-types';
import { createHash, createPublicKey } from 'node:crypto';

export type ComputerIdentityEnv = TeamAccessEnv & { SCOPED_REMOTE_DEVICES?: KVNamespace };
export type ComputerIdentity = {
  deviceId: string; publicKey: string; publicKeyFingerprint: string;
  ownerUserId: string; ownerEmail?: string;
};
/** Public keys are enrolled by the authenticated owner, never by a signed request itself. */
export async function enrolledComputerIdentity(env: ComputerIdentityEnv, deviceId: string, options: { requireEnabled?: boolean } = {}): Promise<ComputerIdentity | undefined> {
  const row = await env.SCOPED_REMOTE_DEVICES?.get<ComputerIdentity & { enabled?: boolean }>(
    `workspace-device:global:device:${encodeURIComponent(deviceId)}`, { type: 'json', cacheTtlBypass: true } as any);
  if (!row || row.deviceId !== deviceId || row.enabled === false || !row.ownerUserId ||
      typeof row.publicKey !== 'string' || !row.publicKey.trim() ||
      typeof row.publicKeyFingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(row.publicKeyFingerprint)) return;
  if (options.requireEnabled && (row.enabled !== true || row.publicKey.trim().length < 256 || row.publicKey.length > 16384 ||
      !/^-----BEGIN PUBLIC KEY-----[\r\nA-Za-z0-9+/=]+-----END PUBLIC KEY-----$/.test(row.publicKey.trim()))) return;
  if (options.requireEnabled) {
    try {
      const key = createPublicKey(row.publicKey);
      if (key.asymmetricKeyType !== 'rsa' || (key.asymmetricKeyDetails?.modulusLength ?? 0) < 2048 ||
          createHash('sha256').update(key.export({ type: 'spki', format: 'der' })).digest('hex') !== row.publicKeyFingerprint) return;
    } catch { return; }
  }
  if (env.TEAM_ACCESS_STATE && await retiredEnrollment(env, row.ownerUserId, deviceId)) return;
  return { deviceId, publicKey: options.requireEnabled ? row.publicKey.trim() : row.publicKey, publicKeyFingerprint: row.publicKeyFingerprint,
    ownerUserId: row.ownerUserId, ownerEmail: row.ownerEmail };
}
