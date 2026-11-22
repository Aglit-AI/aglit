import { createHash, createPublicKey } from 'node:crypto';
import { signedManagedDeviceRequest } from '@aglit-ai/crypto/managed-device-request';
import type { RemoteClientEnrollment } from '@aglit-ai/crypto/remote-client-enrollment';
import { getPublicApiBaseUrl } from '../../config/remote-config';
import type { FileStorageManager } from '../core/file-storage-manager';
import { readRemoteDeviceIdentity } from './remote-device-identity';
import { currentEnrollmentTeam } from './team-enrollment-trust';
import type { EnrollmentTeam } from './remote-client-enrollment';
import { teamEnrollmentBroadcastPath } from './team-enrollment-route';

const outbox = 'security/team-enrollment-delivery';
type PendingGrant = { certificate: RemoteClientEnrollment; remaining: string[] };
const writers = new WeakMap<FileStorageManager, Promise<unknown>>();
function serialize<T>(storage: FileStorageManager, work: () => Promise<T>) {
  const result = (writers.get(storage) ?? Promise.resolve()).catch(() => undefined).then(work);
  writers.set(storage, result);
  return result;
}

async function deliverGrant(storage: FileStorageManager, key: string, grant: PendingGrant,
  team: EnrollmentTeam, fetchImpl?: typeof fetch) {
  const { certificate } = grant;
  if (team.teamId !== certificate.teamId || !team.computers.some(peer => peer.deviceId === certificate.issuerDeviceId))
    throw Error('Enrollment broadcast scope changed');
  const identity = await readRemoteDeviceIdentity(storage.userDataPath);
  if (identity.publicKey !== certificate.issuerPublicKey) throw Error('Enrollment broadcast source changed');
  const peers = grant.remaining.flatMap(deviceId => {
    const peer = team.computers.find(computer => computer.deviceId === deviceId);
    if (!peer) return [];
    const publicKey = createPublicKey(peer.publicKey).export({type: 'spki', format: 'der'}).toString('base64');
    return certificate.computers.some(original => original.deviceId === deviceId && original.publicKey === publicKey) ? [peer] : [];
  });
  const acknowledged = new Set<string>();
  const deadline = Date.now() + 1500;
  let cursor = 0, delivered = 0;
  await Promise.all(Array.from({ length: Math.min(4, peers.length) }, async () => {
    while (cursor < peers.length && Date.now() < deadline) {
      const peer = peers[cursor++];
      try {
        const result = await signedManagedDeviceRequest({ baseUrl: getPublicApiBaseUrl(),
          path: teamEnrollmentBroadcastPath(team.teamId), method: 'POST',
          deviceId: certificate.issuerDeviceId, privateKey: identity.key.export({ type: 'pkcs8', format: 'pem' }).toString(),
          targetDeviceId: peer.deviceId, targetPublicKey: peer.publicKey,
          body: { type: 'client_enrollment', certificate }, fetchImpl,
          timeoutMs: Math.max(1, deadline - Date.now()) });
        if (result.accepted === true) { acknowledged.add(peer.deviceId); delivered++; }
      } catch { /* Delivery is opportunistic, never an authorization fallback. */ }
    }
  }));
  const remaining = [...peers.slice(cursor), ...peers.slice(0, cursor)]
    .filter(peer => !acknowledged.has(peer.deviceId)).map(peer => peer.deviceId);
  if (remaining.length) await storage.put(outbox, key, {certificate, remaining});
  else await storage.delete(outbox, key);
  return { delivered, deferred: remaining.length };
}

// The signed certificate is durable before the first network attempt. A newer
// certificate for the same client replaces an undelivered older grant.
export function broadcastClientEnrollment(storage: FileStorageManager, certificate: RemoteClientEnrollment,
  team: EnrollmentTeam, fetchImpl?: typeof fetch) {
  return serialize(storage, async () => {
    if (team.teamId !== certificate.teamId) throw Error('Enrollment broadcast scope changed');
    const remaining = team.computers.filter(peer => peer.deviceId !== certificate.issuerDeviceId).map(peer => peer.deviceId);
    const key = createHash('sha256').update(JSON.stringify([team.teamId, certificate.account,
      certificate.issuerDeviceId, certificate.signingPublicKey, certificate.encryptionPublicKey])).digest('hex');
    const previous = await storage.get<PendingGrant>(outbox, key);
    if (previous && previous.certificate.issuedAt > certificate.issuedAt)
      return { delivered: 0, deferred: previous.remaining.length };
    const grant = {certificate, remaining};
    await storage.put(outbox, key, grant);
    return deliverGrant(storage, key, grant, team, fetchImpl);
  });
}

const cursor = new WeakMap<FileStorageManager, string>();
export function retryEnrollmentDelivery(storage: FileStorageManager, getDeviceId: () => Promise<string>) {
  return serialize(storage, async () => {
    const keys = (await storage.list(outbox)).sort();
    if (!keys.length) return;
    const key = keys.find(value => value > (cursor.get(storage) ?? '')) ?? keys[0];
    cursor.set(storage, key);
    const grant = await storage.get<PendingGrant>(outbox, key);
    if (!grant) return;
    if (grant.certificate.expiresAt <= Date.now()) { await storage.delete(outbox, key); return; }
    const deviceId = await getDeviceId();
    if (grant.certificate.issuerDeviceId !== deviceId) return;
    const team = await currentEnrollmentTeam(storage, deviceId, 'required');
    if (team?.teamId === grant.certificate.teamId) await deliverGrant(storage, key, grant, team);
  });
}

export async function cacheTeamClientEnrollment(storage: FileStorageManager, certificate: RemoteClientEnrollment) {
  const key = createHash('sha256').update(JSON.stringify([certificate.teamId, certificate.account,
    certificate.signingPublicKey, certificate.encryptionPublicKey])).digest('hex');
  const current = await storage.get<RemoteClientEnrollment>('security/team-client-enrollments', key);
  if (!current || current.issuedAt < certificate.issuedAt)
    await storage.put('security/team-client-enrollments', key, certificate);
}
