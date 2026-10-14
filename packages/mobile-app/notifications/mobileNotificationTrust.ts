import { sha256 } from '@noble/hashes/sha256';
import {
  deviceIdentityFingerprint,
  getManagedDeviceIdentityFingerprint,
} from '@aglit-ai/public-api-client/mobile-remote-session-client';
import * as SecureStore from 'expo-secure-store';
import { mobileDeviceIdentityStorageKey, verifyMobileDeviceIdentitySignature } from '../utils/mobileDeviceIdentity';

type TrustStore = {
  setNotificationTrust(userEmail: string, deviceId: string, publicKeyPem: string): Promise<boolean>;
  clearNotificationTrust(): Promise<boolean>;
};
let trustOperation: Promise<unknown> = Promise.resolve();
export function readMobileNotificationEnvelope(value: unknown): Record<string, unknown> | null {
  if (typeof value === 'string') {
    if (value.length > 16384) return null;
    try { value = JSON.parse(value); } catch { return null; }
  }
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : null;
}
const serialize = <T>(run: () => Promise<T>): Promise<T> => {
  const result = trustOperation.catch(() => {}).then(run);
  trustOperation = result.catch(() => {});
  return result;
};

async function hasVerifiedAnchor(input: {
  accountId: string; deviceId: string; fingerprint: string; publicKeyBase64: string;
}): Promise<boolean> {
  const pinned = getManagedDeviceIdentityFingerprint(input.deviceId) ??
    await SecureStore.getItemAsync(mobileDeviceIdentityStorageKey(input.accountId, input.deviceId));
  const actual = await deviceIdentityFingerprint(input.publicKeyBase64, {
    sha256: bytes => Array.from(sha256(bytes), byte => byte.toString(16).padStart(2, '0')).join(''),
  });
  return Boolean(pinned && pinned === input.fingerprint && actual === pinned);
}

export async function verifyMobileNotificationSource(input: {
  accountId: string; deviceId: string; fingerprint: string; publicKeyBase64: string;
  canonical: string; signature: string; isCurrent(): boolean;
}): Promise<boolean> {
  return input.isCurrent() && await hasVerifiedAnchor(input) && input.isCurrent() &&
    verifyMobileDeviceIdentitySignature(input.publicKeyBase64, input.canonical, input.signature);
}

export function setVerifiedMobileNotificationTrust(input: {
  accountId: string;
  deviceId: string;
  fingerprint: string;
  publicKeyBase64: string;
  store?: TrustStore;
  isCurrent(): boolean;
}): Promise<boolean> {
  return serialize(async () => {
    if (!input.store?.setNotificationTrust || !input.isCurrent()) return false;
    if (!await hasVerifiedAnchor(input) || !input.isCurrent()) {
      return false;
    }
    const lines = input.publicKeyBase64.match(/.{1,64}/g)?.join('\n');
    if (!lines) return false;
    const stored = await input.store.setNotificationTrust(
      input.accountId, input.deviceId, `-----BEGIN PUBLIC KEY-----\n${lines}\n-----END PUBLIC KEY-----`
    );
    return stored && input.isCurrent();
  });
}

export function clearMobileNotificationTrust(store?: TrustStore): Promise<boolean> {
  return serialize(async () => store?.clearNotificationTrust
    ? store.clearNotificationTrust() : false);
}
