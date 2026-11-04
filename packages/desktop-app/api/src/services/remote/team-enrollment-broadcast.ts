import { createHash } from 'node:crypto';
import { signedManagedDeviceRequest } from '@aglit-ai/crypto/managed-device-request';
import type { RemoteClientEnrollment } from '@aglit-ai/crypto/remote-client-enrollment';
import { getPublicApiBaseUrl } from '../../config/remote-config';
import type { FileStorageManager } from '../core/file-storage-manager';
import { readRemoteDeviceIdentity } from './remote-device-identity';
import type { EnrollmentTeam } from './remote-client-enrollment';

/** Same sealed team transport as employee communication, with one bounded attempt.
 * Offline peers recover from the certificate carried by the client; no polling.
 */
export async function broadcastClientEnrollment(storage: FileStorageManager, certificate: RemoteClientEnrollment,
  team: EnrollmentTeam, fetchImpl?: typeof fetch) {
  if (team.teamId !== certificate.teamId || !team.computers.some(peer => peer.deviceId === certificate.issuerDeviceId))
    throw Error('Enrollment broadcast scope changed');
  const identity = await readRemoteDeviceIdentity(storage.userDataPath);
  if (identity.publicKey !== certificate.issuerPublicKey) throw Error('Enrollment broadcast source changed');
  const peers = team.computers.filter(peer => peer.deviceId !== certificate.issuerDeviceId);
  const deadline = Date.now() + 1500;
  let cursor = 0, delivered = 0;
  await Promise.all(Array.from({ length: Math.min(4, peers.length) }, async () => {
    while (cursor < peers.length && Date.now() < deadline) {
      const peer = peers[cursor++];
      try {
        const result = await signedManagedDeviceRequest({ baseUrl: getPublicApiBaseUrl(),
          path: `/remote-access/api/teams/${encodeURIComponent(team.teamId)}/enrollment-broadcast`, method: 'POST',
          deviceId: certificate.issuerDeviceId, privateKey: identity.key.export({ type: 'pkcs8', format: 'pem' }).toString(),
          targetDeviceId: peer.deviceId, targetPublicKey: peer.publicKey,
          body: { type: 'client_enrollment', certificate }, fetchImpl,
          timeoutMs: Math.max(1, deadline - Date.now()) });
        if (result.accepted === true) delivered++;
      } catch { /* Delivery is opportunistic, never an authorization fallback. */ }
    }
  }));
  return { delivered, deferred: peers.length - delivered };
}

export async function cacheTeamClientEnrollment(storage: FileStorageManager, certificate: RemoteClientEnrollment) {
  const key = createHash('sha256').update(JSON.stringify([certificate.teamId, certificate.account,
    certificate.signingPublicKey, certificate.encryptionPublicKey])).digest('hex');
  const current = await storage.get<RemoteClientEnrollment>('security/team-client-enrollments', key);
  if (!current || current.issuedAt < certificate.issuedAt)
    await storage.put('security/team-client-enrollments', key, certificate);
}
