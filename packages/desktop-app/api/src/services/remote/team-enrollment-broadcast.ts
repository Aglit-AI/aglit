import { createHash } from 'node:crypto';
import type { RemoteClientEnrollment } from '@aglit-ai/crypto/remote-client-enrollment';
import type { FileStorageManager } from '../core/file-storage-manager';

// Compatibility for inbound grants from older peers.
export async function cacheTeamClientEnrollment(storage: FileStorageManager, certificate: RemoteClientEnrollment) {
  const key = createHash('sha256').update(JSON.stringify([certificate.teamId, certificate.account,
    certificate.signingPublicKey, certificate.encryptionPublicKey])).digest('hex');
  const current = await storage.get<RemoteClientEnrollment>('security/team-client-enrollments', key);
  if (!current || current.issuedAt < certificate.issuedAt)
    await storage.put('security/team-client-enrollments', key, certificate);
}
