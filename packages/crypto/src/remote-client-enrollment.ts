import type { RemoteClientEnrollment, RemoteClientEnrollmentRequest, TeamEnrollmentProposal } from '@aglit-ai/types';
import { sha256 } from '@noble/hashes/sha256';
import { deviceIdentityFingerprint, type DeviceIdentityCrypto } from './device-identity';

export type { RemoteClientEnrollment, RemoteClientEnrollmentRequest, TeamEnrollmentProposal };
/** Written into each approval because older versions refuse a longer window. Nothing here
 * enforces it: an approved device stays approved until it is removed or signs out. */
export const ENROLLMENT_LIFETIME_MS = 30 * 24 * 60 * 60 * 1000;
const reject = () => new Error('Device enrollment verification failed');
const exact = (value: unknown, keys: string[]): value is Record<string, any> =>
  !!value && typeof value === 'object' && !Array.isArray(value) &&
  Object.keys(value).length === keys.length && keys.every(key => Object.prototype.hasOwnProperty.call(value, key));
const key = (value: unknown) => typeof value === 'string' && value.length <= 16384 &&
  /^[A-Za-z0-9+/]+={0,2}$/.test(value);
const id = (value: unknown) => typeof value === 'string' && /^[A-Za-z0-9._:-]{1,128}$/.test(value);

/** Bind the human code exchange to the exact roster, not an identity-server claim. */
export function teamEnrollmentHash(value: TeamEnrollmentProposal): string {
  const security = value && Object.prototype.hasOwnProperty.call(value, 'security');
  if (security && (!exact(value.security, ['requireTwoFactor', 'revision']) || typeof value.security.requireTwoFactor !== 'boolean' || !Number.isSafeInteger(value.security.revision) || value.security.revision < 1)) throw reject();
  if (!exact(value, ['teamId', 'requestId', 'computers', ...(security ? ['security'] : [])]) || !id(value.teamId) ||
    !/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(value.requestId) ||
    !Array.isArray(value.computers) || !value.computers.length || value.computers.length > 50) throw reject();
  const seen = new Set<string>();
  for (const computer of value.computers) {
    if (!exact(computer, ['deviceId', 'publicKey']) || !id(computer.deviceId) ||
      !key(computer.publicKey) || seen.has(computer.deviceId)) throw reject();
    seen.add(computer.deviceId);
  }
  const data = JSON.stringify(['aglit-team-enrollment-v1', value.teamId, value.requestId,
    [...value.computers].sort((a, b) => a.deviceId < b.deviceId ? -1 : a.deviceId > b.deviceId ? 1 : 0)
      .map(computer => [computer.deviceId, computer.publicKey]), ...(security ? [['team-security-v1', value.security!.requireTwoFactor, value.security!.revision]] : [])]);
  return Array.from(sha256(new TextEncoder().encode(data)), byte => byte.toString(16).padStart(2, '0')).join('');
}

/** Bounded, canonical signed data; unknown fields must never affect trust. */
export function enrollmentData(value: unknown, now = Date.now()): string {
  const security = !!value && typeof value === 'object' && Object.prototype.hasOwnProperty.call(value, 'security');
  if (security) {
    const candidate = value as RemoteClientEnrollment;
    teamEnrollmentHash({ teamId: candidate.teamId, requestId: candidate.teamRequestId!, computers: candidate.computers, security: candidate.security });
  }
  const hasTeamRequest = !!value && typeof value === 'object' && Object.prototype.hasOwnProperty.call(value, 'teamRequestId');
  if (!exact(value, ['version', 'teamId', 'issuerDeviceId', 'issuerPublicKey', 'account', 'clientInstanceId',
    'signingPublicKey', 'signingKeyAlgorithm', 'encryptionPublicKey', 'issuedAt', 'expiresAt', 'computers', 'signature',
    ...(hasTeamRequest ? ['teamRequestId'] : []), ...(security ? ['security'] : [])]) ||
    (hasTeamRequest && !id(value.teamRequestId)) ||
    value.version !== 1 || !id(value.teamId) || !id(value.issuerDeviceId) || !key(value.issuerPublicKey) ||
    typeof value.account !== 'string' || value.account.length > 254 ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.account) || value.account !== value.account.toLowerCase() ||
    typeof value.clientInstanceId !== 'string' || !value.clientInstanceId.trim() || value.clientInstanceId.length > 256 ||
    !key(value.signingPublicKey) || !key(value.encryptionPublicKey) ||
    !['Ed25519', 'RSA-SHA256'].includes(value.signingKeyAlgorithm) ||
    !Number.isSafeInteger(value.issuedAt) || !Number.isSafeInteger(value.expiresAt) ||
    value.issuedAt > now + 30000 || value.expiresAt <= value.issuedAt ||
    !Array.isArray(value.computers) || !value.computers.length || value.computers.length > 50 ||
    !key(value.signature)) throw reject();
  const ids = new Set<string>();
  for (const computer of value.computers) {
    if (!exact(computer, ['deviceId', 'publicKey']) || !id(computer.deviceId) ||
      !key(computer.publicKey) || ids.has(computer.deviceId)) throw reject();
    ids.add(computer.deviceId);
  }
  if (!value.computers.some((computer: any) => computer.deviceId === value.issuerDeviceId &&
    computer.publicKey === value.issuerPublicKey)) throw reject();
  return JSON.stringify(['aglit-client-enrollment-v1', value.teamId, value.issuerDeviceId, value.issuerPublicKey,
    value.account, value.clientInstanceId, value.signingPublicKey, value.signingKeyAlgorithm,
    value.encryptionPublicKey, value.issuedAt, value.expiresAt,
    value.computers.map((computer: any) => [computer.deviceId, computer.publicKey]),
    ...(hasTeamRequest ? [value.teamRequestId] : []), ...(security ? [['team-security-v1', value.security.requireTwoFactor, value.security.revision]] : [])]);
}

/** Caller supplies an independently trusted issuer fingerprint, never one from the certificate. */
export async function verifyClientEnrollment(certificate: RemoteClientEnrollment, expected: {
  account: string; signingPublicKey: string; encryptionPublicKey: string;
  targetDeviceId: string; issuerFingerprint: string;
}, ops: DeviceIdentityCrypto = {}): Promise<string> {
  const data = enrollmentData(certificate);
  if (certificate.account !== expected.account || certificate.signingPublicKey !== expected.signingPublicKey ||
    certificate.encryptionPublicKey !== expected.encryptionPublicKey ||
    !/^[a-f0-9]{64}$/.test(expected.issuerFingerprint) ||
    await deviceIdentityFingerprint(certificate.issuerPublicKey, ops) !== expected.issuerFingerprint) throw reject();
  const target = certificate.computers.find(computer => computer.deviceId === expected.targetDeviceId);
  if (!target) throw reject();
  let valid: boolean;
  if (ops.verifyRsa) valid = await ops.verifyRsa(certificate.issuerPublicKey, data, certificate.signature);
  else {
    const bytes = (value: string) => Uint8Array.from(atob(value), char => char.charCodeAt(0));
    const publicKey = await crypto.subtle.importKey('spki', bytes(certificate.issuerPublicKey),
      { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
    if ((publicKey.algorithm as RsaKeyAlgorithm).modulusLength < 2048) throw reject();
    valid = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', publicKey,
      bytes(certificate.signature), new TextEncoder().encode(data));
  }
  if (!valid) throw reject();
  return deviceIdentityFingerprint(target.publicKey, ops);
}
