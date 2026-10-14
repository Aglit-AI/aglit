import { managedDeviceIdentityAnchors } from './managed-device-identity-anchors';

/** Bundled independently of the runtime/relay proof. This grants no account access. */
export const getManagedDeviceIdentityFingerprint = (deviceId: string): string | null =>
  Object.prototype.hasOwnProperty.call(managedDeviceIdentityAnchors.fingerprints, deviceId)
    ? managedDeviceIdentityAnchors.fingerprints[deviceId as keyof typeof managedDeviceIdentityAnchors.fingerprints]
    : null;

export type DeviceIdentityTranscript = {
  protocol: 'aglit-bootstrap-v2';
  deviceId: string;
  authenticatedEmail: string;
  sessionId: string;
  sessionTokenHash: string;
  clientEncryptionPublicKey: string;
  clientSigningPublicKey: string;
  serverEncryptionPublicKey: string;
  issuedAt: number;
  expiresAt: number;
};
export type DeviceIdentityProof = {
  version: 2;
  identityPublicKey: string;
  signature: string;
  transcript: DeviceIdentityTranscript;
};
export type ExpectedDeviceIdentity = {
  /** Local account/device trust namespace; never obtained from the remote proof. */
  identityScope?: string;
  deviceId: string;
  authenticatedEmail: string;
  sessionId: string;
  sessionToken: string;
  clientEncryptionPublicKey: string;
  clientSigningPublicKey: string;
  serverEncryptionPublicKey: string;
};
export type DeviceIdentityCrypto = {
  sha256?: (bytes: Uint8Array) => string | Promise<string>;
  verifyRsa?: (
    publicKeyBase64: string,
    data: string,
    signatureBase64: string
  ) => boolean | Promise<boolean>;
};
const bytes = (base64: string): Uint8Array => Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
export const deviceIdentityProofData = (t: DeviceIdentityTranscript): string =>
  JSON.stringify([
    t.protocol,
    t.deviceId,
    t.authenticatedEmail,
    t.sessionId,
    t.sessionTokenHash,
    t.clientEncryptionPublicKey,
    t.clientSigningPublicKey,
    t.serverEncryptionPublicKey,
    t.issuedAt,
    t.expiresAt,
  ]);
const digest = async (value: Uint8Array, ops: DeviceIdentityCrypto): Promise<string> =>
  ops.sha256
    ? ops.sha256(value)
    : Array.from(
        new Uint8Array(await crypto.subtle.digest('SHA-256', value as Uint8Array<ArrayBuffer>)),
        (byte) => byte.toString(16).padStart(2, '0')
      ).join('');
export const deviceIdentityFingerprint = (
  publicKeyBase64: string,
  ops: DeviceIdentityCrypto = {}
) => digest(bytes(publicKeyBase64), ops);
export const normalizeDeviceFingerprint = (value: string): string =>
  value.toLowerCase().replace(/[\s:-]/g, '');

/** A self-signed proof is insufficient: the anchor must have been verified outside this relay. */
export async function verifyDeviceIdentityProof(
  proof: DeviceIdentityProof,
  expected: ExpectedDeviceIdentity,
  verifiedFingerprint: string,
  ops: DeviceIdentityCrypto = {},
  now = Date.now()
): Promise<void> {
  const t = proof?.transcript;
  const pin = normalizeDeviceFingerprint(verifiedFingerprint);
  if (!/^[0-9a-f]{64}$/.test(pin))
    throw new Error('Device identity requires local fingerprint verification');
  if (
    proof?.version !== 2 ||
    t?.protocol !== 'aglit-bootstrap-v2' ||
    !Number.isSafeInteger(t.issuedAt) ||
    !Number.isSafeInteger(t.expiresAt) ||
    t.issuedAt > now + 30_000 ||
    t.expiresAt < now ||
    t.expiresAt <= t.issuedAt ||
    t.expiresAt - t.issuedAt > 300_000 ||
    !expected.deviceId ||
    !expected.sessionId ||
    !expected.sessionToken ||
    !expected.authenticatedEmail ||
    expected.authenticatedEmail !== expected.authenticatedEmail.trim().toLowerCase() ||
    t.authenticatedEmail !== expected.authenticatedEmail ||
    !expected.clientEncryptionPublicKey ||
    !expected.clientSigningPublicKey ||
    t.deviceId !== expected.deviceId ||
    t.sessionId !== expected.sessionId ||
    t.clientEncryptionPublicKey !== expected.clientEncryptionPublicKey ||
    t.clientSigningPublicKey !== expected.clientSigningPublicKey ||
    t.serverEncryptionPublicKey !== expected.serverEncryptionPublicKey ||
    t.sessionTokenHash !== (await digest(new TextEncoder().encode(expected.sessionToken), ops)) ||
    (await deviceIdentityFingerprint(proof.identityPublicKey, ops)) !== pin
  ) {
    throw new Error('Remote device identity verification failed');
  }
  const data = deviceIdentityProofData(t);
  let valid: boolean;
  if (ops.verifyRsa) valid = await ops.verifyRsa(proof.identityPublicKey, data, proof.signature);
  else {
    const key = await crypto.subtle.importKey(
      'spki',
      bytes(proof.identityPublicKey) as Uint8Array<ArrayBuffer>,
      { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
      false,
      ['verify']
    );
    if ((key.algorithm as RsaKeyAlgorithm).modulusLength < 2048)
      throw new Error('Weak device identity key');
    valid = await crypto.subtle.verify(
      'RSASSA-PKCS1-v1_5',
      key,
      bytes(proof.signature) as Uint8Array<ArrayBuffer>,
      new TextEncoder().encode(data)
    );
  }
  if (!valid) throw new Error('Invalid remote device identity signature');
}
