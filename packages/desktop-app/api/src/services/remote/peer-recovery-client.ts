import { generateKeyPair, randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import type { RemoteClientEnrollment } from '@aglit-ai/crypto/remote-client-enrollment';
import type { FileStorageManager } from '../core/file-storage-manager';
import type { NativeTeamClientIdentity } from './private-account-device-channel';

const generateRecoveryKeyPair = promisify(generateKeyPair);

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

export type NativePeerPairing = {
  certificate: RemoteClientEnrollment;
  encryptionPrivateKey: string;
};

const NAMESPACE = 'security/peer-recovery-clients';
const recoveryKey = (ownerId: string, deviceId: string) => JSON.stringify([ownerId, deviceId]);
const pendingWrites = new WeakMap<FileStorageManager, Map<string, Promise<unknown>>>();

function writeRecoveryClient<Result>(storage: FileStorageManager, key: string, write: () => Promise<Result>) {
  let writes = pendingWrites.get(storage);
  if (!writes) {
    writes = new Map();
    pendingWrites.set(storage, writes);
  }
  const pending = (writes.get(key) ?? Promise.resolve()).catch(() => undefined).then(write);
  writes.set(key, pending);
  return pending.finally(() => {
    if (writes.get(key) === pending) writes.delete(key);
  });
}

const nativePairingKey = (ownerId: string, deviceId: string) => JSON.stringify(['native', ownerId, deviceId]);

export async function readNativePeerPairing(storage: FileStorageManager, ownerId: string, deviceId: string) {
  return await storage.get<NativePeerPairing>(NAMESPACE, nativePairingKey(ownerId, deviceId)) ?? null;
}

export async function rememberNativePeerPairing(
  storage: FileStorageManager, ownerId: string, deviceId: string, pairing: NativePeerPairing,
): Promise<void> {
  const key = nativePairingKey(ownerId, deviceId);
  await writeRecoveryClient(storage, key, async () => {
    const current = await readNativePeerPairing(storage, ownerId, deviceId);
    if (current && current.certificate.issuedAt > pairing.certificate.issuedAt) return;
    await storage.put(NAMESPACE, key, pairing);
  });
}

export async function readPeerRecoveryClient(storage: FileStorageManager, ownerId: string, deviceId: string) {
  return await storage.get<PeerRecoveryClient>(NAMESPACE, recoveryKey(ownerId, deviceId)) ?? null;
}

/** Replaces only the identity that was refused; a newer one started by a concurrent
 * request is kept, so an in-progress pairing is never orphaned. */
export async function startPeerRecoveryClient(storage: FileStorageManager, ownerId: string, deviceId: string,
  revokedClientInstanceId: string): Promise<PeerRecoveryClient> {
  const key = recoveryKey(ownerId, deviceId);
  return writeRecoveryClient(storage, key, async () => {
    const current = await readPeerRecoveryClient(storage, ownerId, deviceId);
    if (current && current.identity.clientInstanceId !== revokedClientInstanceId) return current;
    const [signing, encryption] = await Promise.all([
      generateRecoveryKeyPair('rsa', { modulusLength: 2048 }),
      generateRecoveryKeyPair('ec', { namedCurve: 'prime256v1' }),
    ]);
    const client: PeerRecoveryClient = {
      identity: {
        clientInstanceId: randomUUID(),
        privateKey: signing.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
        encryptionPrivateKey: encryption.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
        encryptionPublicKey: encryption.publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
      },
      createdAt: Date.now(),
    };
    await storage.put(NAMESPACE, key, client);
    return client;
  });
}

export async function rememberPeerRecoveryCertificate(storage: FileStorageManager, ownerId: string, deviceId: string,
  certificate: RemoteClientEnrollment): Promise<void> {
  const key = recoveryKey(ownerId, deviceId);
  await writeRecoveryClient(storage, key, async () => {
    const current = await readPeerRecoveryClient(storage, ownerId, deviceId);
    if (!current || current.identity.clientInstanceId !== certificate.clientInstanceId) return;
    await storage.put(NAMESPACE, key, { ...current, certificate });
  });
}
