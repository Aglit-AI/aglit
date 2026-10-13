import { sha256 } from '@noble/hashes/sha256';
import forge from 'node-forge';
import * as SecureStore from 'expo-secure-store';
import {
  normalizeDeviceFingerprint,
  verifyDeviceIdentityProof,
  type DeviceIdentityProof,
  type ExpectedDeviceIdentity,
} from '@aglit-ai/public-api-client/mobile-remote-session-client';

const hex = (bytes: Uint8Array) => Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
export const mobileDeviceIdentityStorageKey = (accountId: string, deviceId: string) =>
  `aglit_verified_device_identity_${hex(sha256(JSON.stringify([accountId.trim().toLowerCase(), deviceId])))}`;

const nativeIdentityCrypto = {
  sha256: (bytes: Uint8Array) => hex(sha256(bytes)),
  verifyRsa(publicKeyBase64: string, data: string, signatureBase64: string): boolean {
    const publicKey = forge.pki.publicKeyFromAsn1(forge.asn1.fromDer(forge.util.decode64(publicKeyBase64)));
    if (publicKey.n.bitLength() < 2048) throw new Error('Weak device identity key');
    const digest = forge.md.sha256.create();
    digest.update(data, 'utf8');
    return publicKey.verify(digest.digest().bytes(), forge.util.decode64(signatureBase64));
  },
};

export function createMobileDeviceIdentityVerifier(
  storage: { getItemAsync(key: string): Promise<string | null>; setItemAsync(key: string, value: string): Promise<void> },
  verify = verifyDeviceIdentityProof
) {
  let pending: Promise<unknown> = Promise.resolve();
  return (input: {
    accountId: string; expected: ExpectedDeviceIdentity; proof: DeviceIdentityProof;
    verifiedIdentityFingerprint?: string; identityVerifiedByUser?: boolean;
    isScopeCurrent: () => boolean;
  }): Promise<string> => {
    const operation = pending.catch(() => {}).then(async () => {
      const storageKey = mobileDeviceIdentityStorageKey(input.accountId, input.expected.deviceId);
      const existingPin = await storage.getItemAsync(storageKey);
      const candidate = input.identityVerifiedByUser === true
        ? normalizeDeviceFingerprint(input.verifiedIdentityFingerprint ?? '') : (existingPin ?? '');
      await verify(input.proof, input.expected, candidate, nativeIdentityCrypto);
      if (!input.isScopeCurrent()) throw new Error('native_crypto_scope_mismatch');
      // Replacement requires the trusted pairing UI to collect the full target-local fingerprint again.
      if (candidate !== existingPin) await storage.setItemAsync(storageKey, candidate);
      if (!input.isScopeCurrent()) throw new Error('native_crypto_scope_mismatch');
      return candidate;
    });
    pending = operation;
    return operation;
  };
}

export const verifyMobileDeviceIdentity = createMobileDeviceIdentityVerifier(SecureStore);
