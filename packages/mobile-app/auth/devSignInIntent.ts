import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';
import { MOBILE_PINNED_APP_ORIGIN } from '../config/mobileAppIdentity';
import { API_BASE_URL } from '../config/mobileRuntimeConfig';

type DevSignInIntent = { stage: 'account' | 'email' } | { stage: 'code'; email: string };

const issuer = Platform.OS === 'ios' && MOBILE_PINNED_APP_ORIGIN === new URL(API_BASE_URL).origin
  ? MOBILE_PINNED_APP_ORIGIN : null;
const key = 'aglit_dev_sign_in_intent_v1';
const maxAgeSeconds = 5 * 60;
const storageOptions = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY };

// The installed Dev shell can replace the whole JS runtime between any two taps.
export function saveDevSignInIntent(intent: DevSignInIntent | null, lifetimeSeconds = maxAgeSeconds): void {
  if (!issuer) return;
  try {
    const ttl = Math.min(lifetimeSeconds, maxAgeSeconds);
    const value = intent && Number.isFinite(ttl) && ttl > 0
      ? JSON.stringify({ ...intent, issuer, expiresAt: Date.now() + ttl * 1000 }) : '';
    // A synchronous tombstone also wins over a reload immediately after dismissal.
    SecureStore.setItem(key, value, storageOptions);
  } catch { /* Keychain unavailability must leave normal sign-in usable. */ }
}

export function readDevSignInIntent(): DevSignInIntent | null {
  if (!issuer) return null;
  try {
    const raw = SecureStore.getItem(key, storageOptions);
    if (!raw) return null;
    const value = JSON.parse(raw);
    const now = Date.now();
    if (value?.issuer === issuer && Number.isFinite(value.expiresAt) &&
        value.expiresAt > now && value.expiresAt <= now + maxAgeSeconds * 1000) {
      if (value.stage === 'account' || value.stage === 'email') return { stage: value.stage };
      if (value.stage === 'code' && typeof value.email === 'string' && value.email.length <= 320 &&
          /^[^\s@]+@[^\s@]+$/.test(value.email)) return { stage: 'code', email: value.email };
    }
  } catch { /* Ignore an inaccessible or malformed presentation record. */ }
  saveDevSignInIntent(null);
  return null;
}
