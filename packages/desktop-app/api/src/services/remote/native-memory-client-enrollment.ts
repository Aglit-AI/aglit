import { createHash, createPublicKey, verify } from 'node:crypto';
import type { RemoteClientSession } from '@aglit-ai/types';
import { verifyClientEnrollment, type RemoteClientEnrollment } from '@aglit-ai/crypto/remote-client-enrollment';
import type { FileStorageManager } from '../core/file-storage-manager';
import { currentModelOwner } from '../provider/user-model-connections';
import { getLocalSessionDeviceId } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
import { readEnrolledAccountDevices, personalDeviceEnrollmentTeam } from './personal-device-enrollment';

const database = 'security/native-memory-client-enrollment';
const key = (id: string) => createHash('sha256').update(id).digest('hex');
const email = (value: string) => value.trim().toLowerCase();
type Receipt = { version: 1; ownerId: string; sessionId: string; certificate: RemoteClientEnrollment };

/** Recheck the original certificate against today's Personal roster, never its
 * self-reported issuer or a generic viewer's account claim. The active session
 * supplies the exact client signing/encryption keys whose possession was proved. */
async function verifyPersonalClient(storage: FileStorageManager, session: RemoteClientSession,
  certificate: RemoteClientEnrollment, owner: Awaited<ReturnType<typeof currentModelOwner>>) {
  if (!session.signingPublicKey || !session.encryptionPublicKey || !owner.email ||
      email(session.userEmail) !== email(owner.email) || certificate.signingKeyAlgorithm !== session.signingKeyAlgorithm ||
      JSON.stringify(certificate).length > 65536) return false;
  const own = getLocalSessionDeviceId(), devices = await readEnrolledAccountDevices(storage);
  const team = await personalDeviceEnrollmentTeam(storage, own, devices);
  if (!team || certificate.teamId !== team.teamId) return false;
  const admitted = new Set(team.computers.map(device => device.deviceId));
  const issuer = devices.find(device => device.deviceId === certificate.issuerDeviceId && admitted.has(device.deviceId));
  const target = devices.find(device => device.deviceId === own && admitted.has(device.deviceId));
  if (!issuer || !target) return false;
  const fingerprint = await verifyClientEnrollment(certificate, {
    account: email(owner.email), signingPublicKey: session.signingPublicKey,
    encryptionPublicKey: session.encryptionPublicKey, targetDeviceId: own,
    issuerFingerprint: issuer.publicKeyFingerprint,
  }, {
    sha256: bytes => createHash('sha256').update(bytes).digest('hex'),
    verifyRsa: (encoded, data, signature) => {
      const publicKey = createPublicKey({key:Buffer.from(encoded,'base64'),format:'der',type:'spki'});
      return publicKey.asymmetricKeyType === 'rsa' && (publicKey.asymmetricKeyDetails?.modulusLength ?? 0) >= 2048 &&
        verify('RSA-SHA256',Buffer.from(data),publicKey,Buffer.from(signature,'base64'));
    },
  });
  const current = await currentModelOwner(storage);
  return fingerprint === target.publicKeyFingerprint && current.ownerId === owner.ownerId &&
    current.sessionId === owner.sessionId && email(current.email) === email(owner.email) && getLocalSessionDeviceId() === own;
}

/** Called only after existing mutual pairing, signed session resume, or verified
 * enrollment succeeds. Optional delivery never changes authentication outcomes.
 * Persist only public signed evidence, not bearer tokens or private keys. */
export async function rememberNativeMemoryClientEnrollment(storage: FileStorageManager,
  session: RemoteClientSession, certificate: RemoteClientEnrollment | null) {
  try {
    if (!certificate || !session.sessionId) return;
    const owner = await currentModelOwner(storage);
    if (!await verifyPersonalClient(storage,session,certificate,owner)) return;
    await storage.put<Receipt>(database,key(session.sessionId),{
      version:1,ownerId:owner.ownerId,sessionId:session.sessionId,certificate,
    });
  } catch { /* A failed optional receipt grants no memory access or new session. */ }
}

/** Caller must first validate the live remote session token and request proof.
 * Revocation, account switches, expired certificates and removed/rotated native
 * issuer keys fail closed; a stored receipt is never sufficient on its own. */
export async function isEnrolledNativeMemoryClient(storage: FileStorageManager,
  session: RemoteClientSession): Promise<boolean> {
  try {
    const owner = await currentModelOwner(storage);
    const receipt = await storage.get<Receipt>(database,key(session.sessionId));
    return !!receipt && receipt.version === 1 && receipt.ownerId === owner.ownerId &&
      receipt.sessionId === session.sessionId && !!receipt.certificate &&
      await verifyPersonalClient(storage,session,receipt.certificate,owner);
  } catch { return false; }
}
