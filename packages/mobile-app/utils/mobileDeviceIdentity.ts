import { signRaw } from './mobileSessionCrypto';
import { scopedMobileStorageKey } from '../config/mobileStorageKeys';
import { sha256 } from '@noble/hashes/sha256';
// @ts-ignore -- node-forge has no bundled declarations in the mobile workspace.
import forge from 'node-forge';
import * as SecureStore from 'expo-secure-store';
import { enrollmentData, verifyClientEnrollment, buildRemoteRequestProof, generateNonce, logRemoteAuthDiagnostic,
  type RemoteClientEnrollment } from '@aglit-ai/public-api-client/mobile-remote-session-client';
import {
  normalizeDeviceFingerprint,
  verifyDeviceIdentityProof,
  type DeviceIdentityProof,
  type ExpectedDeviceIdentity,
} from '@aglit-ai/public-api-client/mobile-remote-session-client';

const hex = (bytes: Uint8Array) =>
  Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
let identityPinRevision = 0;
let pendingIdentityPinWrites = 0;
const identityPinListeners = new Set<() => void>();
export const readMobileIdentityPinState = () => ({revision:identityPinRevision,pendingWrites:pendingIdentityPinWrites});
export function subscribeMobileIdentityPinChanges(listener:()=>void):()=>void {
  identityPinListeners.add(listener);return ()=>{identityPinListeners.delete(listener);};
}
const invalidateIdentityPins=()=>{identityPinRevision++;for(const listener of identityPinListeners){try{listener();}catch{/* One observer cannot prevent revocation. */}}};
// Every legitimate pin mutation must cross this hook, including any future deletion.
async function mutateIdentityPin(write:()=>Promise<void>):Promise<void> {
  pendingIdentityPinWrites++;invalidateIdentityPins();
  try{await write();}finally{pendingIdentityPinWrites--;invalidateIdentityPins();}
}

export const mobileDeviceIdentityStorageKey = (accountId: string, deviceId: string) =>
  scopedMobileStorageKey(`aglit_verified_device_identity_${hex(sha256(JSON.stringify([accountId.trim().toLowerCase(), deviceId])))}`);

export function verifyPinnedStreamRoute(pin: string, publicKey: string, data: string, signature: string) {
  const der = forge.util.binary.raw.decode(forge.util.decode64(publicKey));
  return hex(sha256(der)) === pin && verifyMobileDeviceIdentitySignature(publicKey, data, signature);
}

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

const enrollmentStorageKey = (account: string) => scopedMobileStorageKey(`aglit_client_enrollment_${hex(sha256(account))}`);
async function cachedNativeEnrollments(account: string, storage: Pick<typeof SecureStore, 'getItemAsync'> = SecureStore): Promise<RemoteClientEnrollment[]> {
  try {
    const raw = await storage.getItemAsync(enrollmentStorageKey(account));
    if (!raw) return [];
    if (raw.length > 1500000) {
      logRemoteAuthDiagnostic('grant_cache_rejected', { reason: 'cache_oversized', native: true });
      return [];
    }
    const saved = JSON.parse(raw);
    // Read the original single-certificate format without discarding its grant.
    const values = Array.isArray(saved) ? saved : [saved];
    if (values.length > 4) {
      logRemoteAuthDiagnostic('grant_cache_rejected', { reason: 'cache_invalid_shape', native: true });
      return [];
    }
    const valid = values.filter(value => {
      try { enrollmentData(value); return value.account === account; } catch { return false; }
    });
    if (valid.length !== values.length) logRemoteAuthDiagnostic('grant_cache_rejected', {
      reason: 'cache_entries_rejected', candidates: values.length, rejected: values.length - valid.length, native: true,
    });
    return valid;
  } catch {
    logRemoteAuthDiagnostic('grant_cache_rejected', { reason: 'cache_read_failed', native: true });
    return [];
  }
}

/** A presentation hint from the phone's own saved, verified grants. */
export async function readMobilePairedDevices(account: string, clientInstanceId: string,
  signingPublicKey: string | undefined, encryptionPublicKey: string | undefined): Promise<Set<string>> {
  const grants = await cachedNativeEnrollments(account);
  return new Set(grants.filter(grant => grant.clientInstanceId === clientInstanceId &&
    grant.signingPublicKey === signingPublicKey && grant.encryptionPublicKey === encryptionPublicKey)
    .flatMap(grant => grant.computers.map(device => device.deviceId)));
}

export async function verifyNativeClientEnrollment(certificate: RemoteClientEnrollment, input: {
  account: string; targetDeviceId: string; signingPublicKey: string; encryptionPublicKey: string;
}) {
  const stored = await SecureStore.getItemAsync(mobileDeviceIdentityStorageKey(input.account, certificate.issuerDeviceId));
  const issuerFingerprint = stored;
  if (!issuerFingerprint) {
    logRemoteAuthDiagnostic('grant_proof_unavailable', { reason: 'issuer_unpinned', native: true });
    throw Error('Native enrollment issuer is not paired');
  }
  return verifyClientEnrollment(certificate, { ...input, issuerFingerprint }, nativeIdentityCrypto);
}

/** Native pre-enrollment signing never exports the private key to the WebView. */
export async function prepareMobileClientEnrollment(input: {
  account: string; targetDeviceId: string; clientInstanceId: string;
  signingPublicKey: string; encryptionPublicKey: string; privateKey: string;
  algorithm: 'Ed25519' | 'RSA-SHA256';
}) {
  const certificates = await cachedNativeEnrollments(input.account);
  let matchingClients = 0;
  for (const certificate of certificates) {
    if (certificate.clientInstanceId !== input.clientInstanceId) continue;
    matchingClients += 1;
    try {
      const fingerprint = await verifyNativeClientEnrollment(certificate, input);
      const body = { certificate, targetDeviceId: input.targetDeviceId };
      const timestamp = String(Date.now()), nonce = generateNonce();
      const data = buildRemoteRequestProof({ version: '2', method: 'POST', path: '/auth/enrollment',
        timestamp, sessionToken: certificate.signature }, nonce,
        hex(sha256(JSON.stringify(body))), hex(sha256(certificate.signature)));
      return { fingerprint, request: { certificate, proof: { timestamp, nonce,
        signature: signRaw(input.privateKey, data, input.algorithm) } } };
    } catch { /* Try another existing grant; none can expand the signed roster. */ }
  }
  logRemoteAuthDiagnostic('grant_proof_unavailable', {
    reason: !certificates.length ? 'missing_pairing' : !matchingClients ? 'no_matching_client' : 'grant_verification_failed',
    candidates: certificates.length, native: true,
  });
  return null;
}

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
    /** From the native account's authenticated computer inventory. */
    registeredDeviceFingerprint?: string;
    clientEnrollment?: RemoteClientEnrollment;
    isScopeCurrent: () => boolean;
  }): Promise<string> => {
    const operation = pending
      .catch(() => {})
      .then(async () => {
        if (!input.isScopeCurrent()) throw new Error('native_crypto_scope_mismatch');
        const storageKey = mobileDeviceIdentityStorageKey(input.accountId, input.expected.deviceId);
        const existingPin = await storage.getItemAsync(storageKey);
        if (!input.isScopeCurrent()) throw new Error('native_crypto_scope_mismatch');
        const enrollmentFingerprint = input.clientEnrollment && input.clientEnrollment.issuerDeviceId !== input.expected.deviceId ? await verifyNativeClientEnrollment(input.clientEnrollment, {
          account: input.accountId.trim().toLowerCase(), targetDeviceId: input.expected.deviceId,
          signingPublicKey: input.expected.clientSigningPublicKey, encryptionPublicKey: input.expected.clientEncryptionPublicKey,
        }) : null;
        const registeredFingerprint = input.registeredDeviceFingerprint;
        // A saved pin that the account's signed enrollment or inventory contradicts means the
        // computer was re-enrolled with a new key. Never accept it silently: send the user
        // through pairing on the computer itself, which replaces the pin once they confirm.
        const anchor = enrollmentFingerprint ?? registeredFingerprint ?? null;
        if (input.identityVerifiedByUser !== true && existingPin && anchor && anchor !== existingPin)
          throw Object.assign(new Error('Device identity changed'), { code: 'MOBILE_DEVICE_IDENTITY_CHANGED' });
        const candidate =
          (input.identityVerifiedByUser === true
            ? normalizeDeviceFingerprint(input.verifiedIdentityFingerprint ?? '')
            : (existingPin ?? enrollmentFingerprint ?? registeredFingerprint ?? ''));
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
        // Replacement requires the trusted pairing UI to verify the target identity.
        if (candidate !== existingPin) await mutateIdentityPin(()=>storage.setItemAsync(storageKey, candidate));
        if (input.clientEnrollment && input.clientEnrollment.issuerDeviceId === input.expected.deviceId) {
          // Bound to the now-verified source identity and exact native public keys.
          await verifyClientEnrollment(input.clientEnrollment, {
            account: input.accountId.trim().toLowerCase(), targetDeviceId: input.expected.deviceId,
            signingPublicKey: input.expected.clientSigningPublicKey, encryptionPublicKey: input.expected.clientEncryptionPublicKey,
            issuerFingerprint: candidate,
          }, nativeIdentityCrypto);
          enrollmentData(input.clientEnrollment);
          const account = input.accountId.trim().toLowerCase();
          const previous = (await cachedNativeEnrollments(account, storage)).filter(value =>
            value.issuerDeviceId !== input.clientEnrollment!.issuerDeviceId ||
            value.signingPublicKey !== input.clientEnrollment!.signingPublicKey);
          await storage.setItemAsync(enrollmentStorageKey(account),
            JSON.stringify([input.clientEnrollment, ...previous].slice(0, 4)));
        }
        if (!input.isScopeCurrent()) throw new Error('native_crypto_scope_mismatch');
        return candidate;
      });
    pending = operation;
    return operation;
  };
}

export const verifyMobileDeviceIdentity = createMobileDeviceIdentityVerifier(SecureStore);

/** Forget a removed computer's saved identity so a re-enrolled computer can pair again. */
export async function forgetMobileDeviceIdentity(accountId: string, deviceId: string): Promise<void> {
  await mutateIdentityPin(() => SecureStore.deleteItemAsync(mobileDeviceIdentityStorageKey(accountId, deviceId)));
}
