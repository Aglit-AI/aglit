import type { KVNamespace } from '@cloudflare/workers-types';

export type ComputerIdentityEnv = { SCOPED_REMOTE_DEVICES?: KVNamespace };
export type ComputerIdentity = {
  deviceId: string; publicKey: string; publicKeyFingerprint: string;
  ownerUserId: string; ownerEmail?: string;
};
/** Public keys are enrolled by the authenticated owner, never by a signed request itself. */
export async function enrolledComputerIdentity(env: ComputerIdentityEnv, deviceId: string): Promise<ComputerIdentity | undefined> {
  const row = await env.SCOPED_REMOTE_DEVICES?.get<ComputerIdentity & { enabled?: boolean }>(
    `workspace-device:global:device:${encodeURIComponent(deviceId)}`, { type: 'json', cacheTtlBypass: true } as any);
  if (!row || row.deviceId !== deviceId || row.enabled === false || !row.ownerUserId ||
      typeof row.publicKey !== 'string' || !row.publicKey.trim() ||
      typeof row.publicKeyFingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(row.publicKeyFingerprint)) return;
  return { deviceId, publicKey: row.publicKey, publicKeyFingerprint: row.publicKeyFingerprint,
    ownerUserId: row.ownerUserId, ownerEmail: row.ownerEmail };
}
