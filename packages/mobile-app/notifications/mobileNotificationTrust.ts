import { sha256 } from '@noble/hashes/sha256';
import {
  deviceIdentityFingerprint,
  getManagedDeviceIdentityFingerprint,
} from '@aglit-ai/public-api-client/mobile-remote-session-client';
import * as SecureStore from 'expo-secure-store';
import { logPushDiagnostic } from './mobilePushRegistration';
import { API_BASE_URL } from '../config/mobileRuntimeConfig';
import { APP_VERSION } from '../config/mobileAppConstants';

const trustReceipt = (check: string, outcome: string) => {
  void logPushDiagnostic({ apiBaseUrl: API_BASE_URL, appVersion: APP_VERSION },
    'notification_trust_check', { check, outcome });
};
import { mobileDeviceIdentityStorageKey, verifyMobileDeviceIdentitySignature } from '../utils/mobileDeviceIdentity';

type TrustStore = {
  setNotificationTrust(userEmail: string, deviceId: string, publicKeyPem: string): Promise<boolean>;
  clearNotificationTrust(): Promise<boolean>;
  activateNotificationAccount?(userEmail: string): Promise<boolean>;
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
  trustReceipt("anchor_read", "started");
  const pinned = getManagedDeviceIdentityFingerprint(input.deviceId) ??
    await SecureStore.getItemAsync(mobileDeviceIdentityStorageKey(input.accountId, input.deviceId));
  trustReceipt("anchor_read", pinned ? "present" : "missing");
  const actual = await deviceIdentityFingerprint(input.publicKeyBase64, {
    sha256: bytes => Array.from(sha256(bytes), byte => byte.toString(16).padStart(2, '0')).join(''),
  });
  const verified = Boolean(pinned && pinned === input.fingerprint && actual === pinned);
  trustReceipt('anchor', verified ? 'verified' : 'mismatch');
  return verified;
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
    if (!input.store?.setNotificationTrust) {
      trustReceipt('bridge', 'method_unavailable');
      return false;
    }
    if (!input.isCurrent()) return false;
    trustReceipt("bridge", "available");
    if (!await hasVerifiedAnchor(input) || !input.isCurrent()) {
      return false;
    }
    const lines = input.publicKeyBase64.match(/.{1,64}/g)?.join('\n');
    if (!lines) return false;
    try {
      const stored = await input.store.setNotificationTrust(
        input.accountId, input.deviceId, `-----BEGIN PUBLIC KEY-----\n${lines}\n-----END PUBLIC KEY-----`
      );
      trustReceipt('storage', stored ? 'stored' : 'returned_false');
      return stored && input.isCurrent();
    } catch (error) {
      const code = error && typeof error === 'object' && 'code' in error ? error.code : null;
      const message = error instanceof Error ? error.message : '';
      const keychainOutcome = message.includes('Cannot persist notification deny marker') ? 'deny_marker_failed' :
        message.includes('Cannot activate notification trust') ? 'activation_failed' :
        message.includes('Cannot persist verified notification trust') ? 'trust_write_failed' : 'keychain_error';
      trustReceipt('storage', code === 'KEYCHAIN_ERROR' ? keychainOutcome :
        code === 'INVALID_TRUST' ? 'invalid_trust' : 'native_error');
      throw error;
    }
  });
}

export function clearMobileNotificationTrust(store?: TrustStore): Promise<boolean> {
  return serialize(async () => store?.clearNotificationTrust
    ? store.clearNotificationTrust() : false);
}

/** Restore only the authenticated account's already verified native anchors. */
export function reconcileMobileNotificationAccount(input: {
  bootstrapReady: boolean;
  isRestoringSession: boolean;
  hasSession: boolean;
  userEmail: string | null;
  store?: TrustStore;
  isCurrent(): boolean;
}): Promise<boolean> {
  // The initial hasSession=false is unresolved state, not a sign-out. Deleting
  // trust here made delivery depend on every desktop reconnecting after launch.
  if (!input.bootstrapReady || input.isRestoringSession) return Promise.resolve(false);
  return serialize(async () => {
    if (!input.isCurrent()) return false;
    const accountId = input.hasSession ? input.userEmail?.trim().toLowerCase() : null;
    if (accountId && input.store?.activateNotificationAccount) {
      const restored = await input.store.activateNotificationAccount(accountId);
      trustReceipt('account', restored ? 'restored' : 'needs_enrollment');
      return restored && input.isCurrent();
    }
    // Older native bridges cannot safely retain an account-bound trust record.
    // Clear it and require independently verified enrollment on those versions.
    const cleared = await input.store?.clearNotificationTrust?.() ?? false;
    trustReceipt('account', cleared ? 'cleared' : 'clear_unavailable');
    return false;
  });
}
