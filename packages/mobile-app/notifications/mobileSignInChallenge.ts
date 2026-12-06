import { sha256 } from '@noble/hashes/sha256';

export type MobileSignInChallenge = {
  challengeId: string;
  userEmail: string;
  deviceLabel: string;
  code: string;
  expiresAt: string;
  /** SHA-256 hex of the requesting client's instance ID, when the computer knows it. */
  requesterClientHash?: string;
};

/** Input must already have passed the current-account notification signature
 * and decryption checks. Never call this with outer APNs/FCM routing data. */
export function readMobileSignInChallenge(
  verified: Record<string, unknown>, accountId: string | null
): MobileSignInChallenge | null {
  if (verified.type !== 'sign_in_requested' || !accountId) return null;
  const value = verified.signInChallenge as Partial<MobileSignInChallenge> | undefined;
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      typeof value.challengeId !== 'string' || !/^[0-9a-f-]{36}$/i.test(value.challengeId) ||
      value.userEmail !== accountId.trim().toLowerCase() ||
      typeof value.code !== 'string' || !/^\d{6}$/.test(value.code) ||
      typeof value.expiresAt !== 'string' || !Number.isFinite(Date.parse(value.expiresAt)) ||
      Date.parse(value.expiresAt) <= Date.now() || Date.parse(value.expiresAt) > Date.now() + 300_000 ||
      typeof value.deviceLabel !== 'string' || !value.deviceLabel.trim() ||
      value.deviceLabel.length > 512 ||
      (value.requesterClientHash !== undefined &&
        (typeof value.requesterClientHash !== 'string' || !/^[0-9a-f]{64}$/.test(value.requesterClientHash)))) return null;
  return value as MobileSignInChallenge;
}

// A phone waiting for its own security code must never be shown one: only another
// verified device may reveal it. The verification page renews this while it is open,
// so a reloaded WebView cannot leave codes hidden for long.
const OWN_VERIFICATION_TTL_MS = 90_000;
let ownVerificationActiveUntil = 0;
const ownVerificationListeners = new Set<(active: boolean) => void>();
export function setOwnDeviceVerificationActive(active: boolean): void {
  ownVerificationActiveUntil = active ? Date.now() + OWN_VERIFICATION_TTL_MS : 0;
  for (const listener of ownVerificationListeners) listener(active);
}
export const isOwnDeviceVerificationActive = (): boolean => Date.now() < ownVerificationActiveUntil;
export function onOwnDeviceVerificationActive(listener: (active: boolean) => void): () => void {
  ownVerificationListeners.add(listener);
  return () => { ownVerificationListeners.delete(listener); };
}

/** True when this phone's own client asked for the code, for example its embedded
 * Console verifying a computer. Such a code belongs only on the computer itself. */
export function isOwnSignInRequest(challenge: MobileSignInChallenge, clientInstanceId: string | null): boolean {
  const own = clientInstanceId?.trim();
  if (!challenge.requesterClientHash || !own) return false;
  const hash = Array.from(sha256(own), byte => byte.toString(16).padStart(2, '0')).join('');
  return hash === challenge.requesterClientHash;
}
