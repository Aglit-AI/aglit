import { sha256 } from '@noble/hashes/sha256';
// @ts-ignore -- node-forge has no bundled declarations in the mobile workspace.
import forge from 'node-forge';
import * as SecureStore from 'expo-secure-store';
import {
  normalizeDeviceFingerprint,
  getManagedDeviceIdentityFingerprint,
  verifyDeviceIdentityProof,
  type DeviceIdentityProof,
  type ExpectedDeviceIdentity,
} from '@aglit-ai/public-api-client/mobile-remote-session-client';

const hex = (bytes: Uint8Array) =>
  Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
export const mobileDeviceIdentityStorageKey = (accountId: string, deviceId: string) =>
  `aglit_verified_device_identity_${hex(sha256(JSON.stringify([accountId.trim().toLowerCase(), deviceId])))}`;

export function verifyMobileDeviceIdentitySignature(
  publicKeyBase64: string,
  data: string,
  signatureBase64: string
): boolean {
  try {
    const publicKey = forge.pki.publicKeyFromAsn1(
      forge.asn1.fromDer(forge.util.decode64(publicKeyBase64))
    );
    if (publicKey.n.bitLength() < 2048) throw new Error('Weak device identity key');
    const digest = String.fromCharCode(...sha256(data));
    // RFC 8017 EMSA-PKCS1-v1_5 SHA-256 DigestInfo, including the required NULL.
    // Compare the entire encoded block, bypassing Forge's permissive DigestInfo
    // parser (GHSA-86w9-cpqp-85rv), including all padding and nested DER bytes.
    const digestInfo = forge.util.hexToBytes('3031300d060960864801650304020105000420') + digest;
    const modulusBytes = Math.ceil(publicKey.n.bitLength() / 8);
    const paddingLength = modulusBytes - digestInfo.length - 3;
    if (paddingLength < 8) return false;
    const expected = '\x00\x01' + '\xff'.repeat(paddingLength) + '\x00' + digestInfo;
    return publicKey.verify(digest, forge.util.decode64(signatureBase64), {
      verify(_digest: string, encoded: string): boolean {
        if (encoded.length !== expected.length) return false;
        let difference = 0;
        for (let index = 0; index < expected.length; index += 1) {
          difference |= encoded.charCodeAt(index) ^ expected.charCodeAt(index);
        }
        return difference === 0;
      },
    });
  } catch {
    return false;
  }
}

const nativeIdentityCrypto = {
  sha256: (bytes: Uint8Array) => hex(sha256(bytes)),
  verifyRsa: verifyMobileDeviceIdentitySignature,
};

export function createMobileDeviceIdentityVerifier(
  storage: {
    getItemAsync(key: string): Promise<string | null>;
    setItemAsync(key: string, value: string): Promise<void>;
  },
  verify = verifyDeviceIdentityProof
) {
  let pending: Promise<unknown> = Promise.resolve();
  return (input: {
    accountId: string;
    expected: ExpectedDeviceIdentity;
    proof: DeviceIdentityProof;
    verifiedIdentityFingerprint?: string;
    identityVerifiedByUser?: boolean;
    isScopeCurrent: () => boolean;
  }): Promise<string> => {
    const operation = pending
      .catch(() => {})
      .then(async () => {
        if (!input.isScopeCurrent()) throw new Error('native_crypto_scope_mismatch');
        const storageKey = mobileDeviceIdentityStorageKey(input.accountId, input.expected.deviceId);
        const existingPin = await storage.getItemAsync(storageKey);
        if (!input.isScopeCurrent()) throw new Error('native_crypto_scope_mismatch');
        const managedFingerprint = getManagedDeviceIdentityFingerprint(input.expected.deviceId);
        if (managedFingerprint && existingPin && existingPin !== managedFingerprint)
          throw new Error('Managed computer identity changed. Connection refused.');
        const candidate =
          managedFingerprint ?? (input.identityVerifiedByUser === true
            ? normalizeDeviceFingerprint(input.verifiedIdentityFingerprint ?? '')
            : (existingPin ?? ''));
        await verify(
          input.proof,
          {
            ...input.expected,
            authenticatedEmail: input.accountId.trim().toLowerCase(),
          },
          candidate,
          nativeIdentityCrypto
        );
        if (!input.isScopeCurrent()) throw new Error('native_crypto_scope_mismatch');
        // Managed anchors are independently bundled in native JS; personal replacement still
        // requires the trusted pairing UI to collect the target-local fingerprint again.
        if (candidate !== existingPin) await storage.setItemAsync(storageKey, candidate);
        if (!input.isScopeCurrent()) throw new Error('native_crypto_scope_mismatch');
        return candidate;
      });
    pending = operation;
    return operation;
  };
}

export const verifyMobileDeviceIdentity = createMobileDeviceIdentityVerifier(SecureStore);
