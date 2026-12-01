import { createHash, createPublicKey, sign, verify } from 'node:crypto';
import * as path from 'node:path';
import { enrollmentData, ENROLLMENT_LIFETIME_MS, verifyClientEnrollment,
  type RemoteClientEnrollment, type RemoteClientEnrollmentRequest } from '@aglit-ai/crypto/remote-client-enrollment';
import { verifyRemoteRequestProof } from '@aglit-ai/crypto/request-proof';
import { readRemoteDeviceIdentity } from './remote-device-identity';
import { RemoteRequestReplayGuard } from './remote-request-replay-guard';

export type EnrollmentTeam = { teamId: string; account?: string; computers: Array<{ deviceId: string; publicKey: string }> };
const der = (pem: string) => {
  const key = pem.startsWith('-----BEGIN') ? createPublicKey(pem) :
    createPublicKey({ key: Buffer.from(pem, 'base64'), type: 'spki', format: 'der' });
  if (key.asymmetricKeyType !== 'rsa' || (key.asymmetricKeyDetails?.modulusLength ?? 0) < 2048)
    throw new Error('Enrollment identity unavailable');
  return key.export({ type: 'spki', format: 'der' }).toString('base64');
};

/** The same locally approved team keys used for encrypted employee communication. */
async function trustedComputers(profile: string, deviceId: string, team: EnrollmentTeam | null) {
  if (!team || !team.teamId || !team.computers.length || team.computers.length > 50) return null;
  const identity = await readRemoteDeviceIdentity(profile);
  const computers = team.computers.map(computer => ({ deviceId: computer.deviceId, publicKey: der(computer.publicKey) }));
  const own = computers.filter(computer => computer.deviceId === deviceId);
  if (own.length !== 1 || own[0].publicKey !== identity.publicKey ||
    new Set(computers.map(computer => computer.deviceId)).size !== computers.length)
    throw new Error('Team enrollment identity unavailable');
  return { identity, computers, teamId: team.teamId };
}

export async function issueClientEnrollment(input: {
  profile: string; deviceId: string; account: string; team: EnrollmentTeam | null;
  clientInstanceId: string; signingPublicKey: string; signingKeyAlgorithm: 'Ed25519' | 'RSA-SHA256';
  encryptionPublicKey: string;
  teamRequestId?: string;
  security?: RemoteClientEnrollment['security'];
  /** Only after this request's account passed the current team membership check.
   * Otherwise a Personal roster issues grants for its owner alone. */
  acceptedMember?: boolean;
}): Promise<RemoteClientEnrollment | null> {
  if (input.team?.account && input.team.account !== input.account && input.acceptedMember !== true)
    throw new Error('Native enrollment account changed');
  const trusted = await trustedComputers(input.profile, input.deviceId, input.team);
  if (!trusted) return null;
  const issuedAt = Date.now();
  const certificate: RemoteClientEnrollment = { version: 1, teamId: trusted.teamId, issuerDeviceId: input.deviceId,
    ...(input.teamRequestId ? { teamRequestId: input.teamRequestId } : {}),
    ...(input.security ? { security: input.security } : {}),
    issuerPublicKey: trusted.identity.publicKey, account: input.account,
    clientInstanceId: input.clientInstanceId, signingPublicKey: input.signingPublicKey,
    signingKeyAlgorithm: input.signingKeyAlgorithm, encryptionPublicKey: input.encryptionPublicKey,
    issuedAt, expiresAt: issuedAt + ENROLLMENT_LIFETIME_MS,
    computers: trusted.computers, signature: 'AA==' };
  certificate.signature = sign('RSA-SHA256', Buffer.from(enrollmentData(certificate)), trusted.identity.key).toString('base64');
  return certificate;
}

/** Update the peer roster after proof of the same browser key, preserving its approval window.
 * The caller has already checked this account's current access to the computer. */
export async function refreshClientEnrollmentRoster(
  profile: string, deviceId: string, team: EnrollmentTeam | null, original: RemoteClientEnrollment
): Promise<RemoteClientEnrollment> {
  if (original.teamRequestId || original.security || team?.teamId !== original.teamId) return original;
  const trusted = await trustedComputers(profile, deviceId, team);
  if (!trusted || trusted.computers.length < 2 || (
    original.computers.length === trusted.computers.length &&
    trusted.computers.every(peer => original.computers.some(previous =>
      previous.deviceId === peer.deviceId && previous.publicKey === peer.publicKey))
  )) return original;
  const current: RemoteClientEnrollment = { ...original, issuerDeviceId: deviceId,
    issuerPublicKey: trusted.identity.publicKey, computers: trusted.computers, signature: 'AA==' };
  current.signature = sign('RSA-SHA256', Buffer.from(enrollmentData(current)), trusted.identity.key).toString('base64');
  return current;
}

/** Proves the grant and key possession only. The caller must then require that the
 * account owns the roster or is currently an accepted team member. */
export async function verifyEnrollmentRequest(input: {
  profile: string; deviceId: string; account: string; team: EnrollmentTeam | null;
  request: RemoteClientEnrollmentRequest;
}) {
  const { request } = input;
  if (!request || Object.keys(request).length !== 2 || !request.certificate || !request.proof ||
    Object.keys(request.proof).sort().join(',') !== 'nonce,signature,timestamp') throw new Error('Invalid enrollment request');
  const certificate = request.certificate;
  const trusted = await trustedComputers(input.profile, input.deviceId, input.team);
  if (!trusted) throw new Error('Enrollment roster unavailable');
  if (certificate.teamId !== trusted.teamId) throw new Error('Enrollment team changed');
  const issuer = trusted.computers.find(computer => computer.deviceId === certificate.issuerDeviceId);
  if (!issuer) throw new Error('Enrollment issuer is not locally trusted');
  // Same outcome as the signature check below; named so a refusal can be diagnosed.
  if (typeof certificate.expiresAt === 'number' && certificate.expiresAt <= Date.now()) throw new Error('Enrollment grant expired');
  if (!Array.isArray(certificate.computers) || !certificate.computers.some(computer => computer.deviceId === input.deviceId))
    throw new Error('Enrollment grant does not include this computer');
  const fingerprint = (value: string) => createHash('sha256').update(Buffer.from(value, 'base64')).digest('hex');
  const targetFingerprint = await verifyClientEnrollment(certificate, {
    account: input.account, signingPublicKey: certificate.signingPublicKey,
    encryptionPublicKey: certificate.encryptionPublicKey, targetDeviceId: input.deviceId,
    issuerFingerprint: fingerprint(issuer.publicKey),
  }, { sha256: bytes => createHash('sha256').update(bytes).digest('hex'),
    verifyRsa: (key, data, signature) => verify('RSA-SHA256', Buffer.from(data),
      createPublicKey({ key: Buffer.from(key, 'base64'), type: 'spki', format: 'der' }), Buffer.from(signature, 'base64')) });
  if (targetFingerprint !== trusted.identity.fingerprint) throw new Error('Enrollment destination changed');
  const key = createPublicKey({ key: Buffer.from(certificate.signingPublicKey, 'base64'), type: 'spki', format: 'der' });
  if (certificate.signingKeyAlgorithm === 'Ed25519' ? key.asymmetricKeyType !== 'ed25519' :
    key.asymmetricKeyType !== 'rsa' || (key.asymmetricKeyDetails?.modulusLength ?? 0) < 2048)
    throw new Error('Invalid enrollment signing key');
  const guard = new RemoteRequestReplayGuard(path.join(input.profile, 'security', 'enrollment-nonces'));
  const result = await verifyRemoteRequestProof({
    body: { certificate, targetDeviceId: input.deviceId }, nonce: request.proof.nonce,
    signature: request.proof.signature, context: { version: '2', timestamp: request.proof.timestamp,
      method: 'POST', path: '/auth/enrollment', sessionToken: certificate.signature },
    verifySignature: (data, signature) => verify(key.asymmetricKeyType === 'ed25519' ? null : 'RSA-SHA256',
      Buffer.from(data), key, Buffer.from(signature, 'base64')),
    claimNonce: async (nonce, expiry) => {
      await guard.cleanup();
      return guard.claim(fingerprint(certificate.signingPublicKey), nonce, expiry);
    },
  });
  if (!result.valid) throw new Error('Enrollment possession proof failed');
  return certificate;
}
