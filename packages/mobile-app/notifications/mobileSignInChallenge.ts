export type MobileSignInChallenge = {
  challengeId: string;
  userEmail: string;
  deviceLabel: string;
  code: string;
  expiresAt: string;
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
      value.deviceLabel.length > 512) return null;
  return value as MobileSignInChallenge;
}
