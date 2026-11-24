import { generateKeyPairSync, randomUUID } from 'node:crypto';
import type { RemoteClientEnrollment } from '@aglit-ai/crypto/remote-client-enrollment';
import type { FileStorageManager } from '../core/file-storage-manager';
import type { NativeTeamClientIdentity } from './private-account-device-channel';

/**
 * A computer that revoked this installation's shared client key keeps that key's
 * tombstone forever and never accepts a peer-issued grant for it. The native client
 * then talks to that one computer with its own fresh identity. Only a local-code
 * pairing on that computer authorizes it; the certificate the computer issues at
 * pairing restores later sessions without another code.
 */
export type PeerRecoveryClient = {
  identity: NativeTeamClientIdentity;
  certificate?: RemoteClientEnrollment;
  createdAt: number;
};

const NAMESPACE = 'security/peer-recovery-clients';
const recoveryKey = (ownerId: string, deviceId: string) => JSON.stringify([ownerId, deviceId]);

export async function readPeerRecoveryClient(storage: FileStorageManager, ownerId: string, deviceId: string) {
  return await storage.get<PeerRecoveryClient>(NAMESPACE, recoveryKey(ownerId, deviceId)) ?? null;
}

/** Replaces only the identity that was refused; a newer one started by a concurrent
 * request is kept, so an in-progress pairing is never orphaned. */
export async function startPeerRecoveryClient(storage: FileStorageManager, ownerId: string, deviceId: string,
  revokedClientInstanceId: string): Promise<PeerRecoveryClient> {
  const current = await readPeerRecoveryClient(storage, ownerId, deviceId);
  if (current && current.identity.clientInstanceId !== revokedClientInstanceId) return current;
  const encryption = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const client: PeerRecoveryClient = {
    identity: {
      clientInstanceId: randomUUID(),
      privateKey: generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
      encryptionPrivateKey: encryption.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
      encryptionPublicKey: encryption.publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
    },
    createdAt: Date.now(),
  };
  await storage.put(NAMESPACE, recoveryKey(ownerId, deviceId), client);
  return client;
}

export async function rememberPeerRecoveryCertificate(storage: FileStorageManager, ownerId: string, deviceId: string,
  certificate: RemoteClientEnrollment): Promise<void> {
  const current = await readPeerRecoveryClient(storage, ownerId, deviceId);
  if (!current || current.identity.clientInstanceId !== certificate.clientInstanceId) return;
  await storage.put(NAMESPACE, recoveryKey(ownerId, deviceId), { ...current, certificate });
}
