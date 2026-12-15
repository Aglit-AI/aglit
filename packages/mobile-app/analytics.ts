import type { FirebaseAnalyticsTypes } from '@react-native-firebase/analytics';
import { Platform } from 'react-native';
import * as SecureStore from 'expo-secure-store';
import {
  getAnalytics,
  logEvent as logFirebaseAnalyticsEvent,
  setAnalyticsCollectionEnabled,
  setDefaultEventParameters,
} from '@react-native-firebase/analytics';

export type MobileAnalyticsParamValue = string | number | boolean | null | undefined;
export type MobileAnalyticsParams = Record<string, MobileAnalyticsParamValue>;

const EVENT_NAME_MAX_LENGTH = 40;
const PARAM_NAME_MAX_LENGTH = 40;
const STRING_VALUE_MAX_LENGTH = 100;

const RESERVED_PARAM_PREFIXES = ['firebase_', 'google_', 'ga_'];

let analyticsModulePromise: Promise<FirebaseAnalyticsTypes.Module | null> | null = null;
let analyticsInitDone = false;

/**
 * Analytics is optional and off until the person turns it on. Firebase collection is also
 * disabled in the native build (firebase.json), so nothing is sent at install or launch.
 */
const ANALYTICS_CONSENT_KEY = 'aglit_analytics_consent';
export type MobileAnalyticsConsent = 'granted' | 'denied' | 'pending';
let consentState: MobileAnalyticsConsent | null = null;

export const getMobileAnalyticsConsent = async (): Promise<MobileAnalyticsConsent> => {
  if (consentState) return consentState;
  try {
    const stored = await SecureStore.getItemAsync(ANALYTICS_CONSENT_KEY);
    consentState = stored === 'granted' || stored === 'denied' ? stored : 'pending';
  } catch {
    consentState = 'pending';
  }
  return consentState;
};

/** Records the person's choice and switches Firebase collection to match it immediately. */
export const setMobileAnalyticsConsent = async (granted: boolean): Promise<void> => {
  consentState = granted ? 'granted' : 'denied';
  try {
    await SecureStore.setItemAsync(ANALYTICS_CONSENT_KEY, consentState);
  } catch (error) {
    console.warn('[analytics] Failed to save analytics choice', error);
  }
  const analytics = await getAnalyticsModule();
  if (!analytics) return;
  try {
    await setAnalyticsCollectionEnabled(analytics as any, granted);
  } catch (error) {
    console.warn('[analytics] Failed to update Firebase analytics collection', error);
  }
};

const sanitizeName = (raw: string, fallback: string, maxLength: number): string => {
  const normalized = raw
    .toLowerCase()
    .replace(/[^a-z0-9_]/g, '_')
    .replace(/_{2,}/g, '_')
    .replace(/^_+|_+$/g, '');

  const withPrefix = /^[a-z]/.test(normalized) ? normalized : `e_${normalized}`;
  const candidate = withPrefix || fallback;
  return candidate.slice(0, maxLength);
};

const sanitizeEventName = (raw: string): string =>
  sanitizeName(raw, 'event_unknown', EVENT_NAME_MAX_LENGTH);

const sanitizeParamName = (raw: string): string => {
  const base = sanitizeName(raw, 'param_unknown', PARAM_NAME_MAX_LENGTH);
  if (RESERVED_PARAM_PREFIXES.some(prefix => base.startsWith(prefix))) {
    return `app_${base}`.slice(0, PARAM_NAME_MAX_LENGTH);
  }
  return base;
};

const sanitizeParamValue = (value: MobileAnalyticsParamValue): string | number | undefined => {
  if (value === null || value === undefined) {
    return undefined;
  }

  if (typeof value === 'boolean') {
    return value ? 1 : 0;
  }

  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      return undefined;
    }
    return value;
  }

  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) {
      return undefined;
    }
    return trimmed.slice(0, STRING_VALUE_MAX_LENGTH);
  }

  return undefined;
};

const normalizeParams = (params: MobileAnalyticsParams): FirebaseAnalyticsTypes.EventParams => {
  const normalizedEntries: Array<[string, string | number]> = [];

  for (const [rawKey, rawValue] of Object.entries(params)) {
    const value = sanitizeParamValue(rawValue);
    if (value === undefined) {
      continue;
    }

    normalizedEntries.push([sanitizeParamName(rawKey), value]);
  }

  return Object.fromEntries(normalizedEntries);
};

const getAnalyticsModule = async (): Promise<FirebaseAnalyticsTypes.Module | null> => {
  if (Platform.OS === 'web') {
    return null;
  }

  if (!analyticsModulePromise) {
    analyticsModulePromise = Promise.resolve()
      .then(async () => {
        try {
          return getAnalytics() as FirebaseAnalyticsTypes.Module;
        } catch (modularError) {
          const mod = require('@react-native-firebase/analytics') as {
            default?: (() => FirebaseAnalyticsTypes.Module) | undefined;
          };
          const factory = mod?.default;
          if (typeof factory !== 'function') {
            console.warn('[analytics] Firebase analytics factory is unavailable');
            return null;
          }
          console.warn(
            '[analytics] Falling back to namespaced Firebase analytics instance',
            modularError
          );
          return factory();
        }
      })
      .catch(error => {
        console.warn('[analytics] Failed to load Firebase analytics module', error);
        return null;
      });
  }

  return analyticsModulePromise;
};

export const initMobileAnalytics = async (defaults: MobileAnalyticsParams = {}): Promise<void> => {
  if (analyticsInitDone) {
    return;
  }

  const analytics = await getAnalyticsModule();
  if (!analytics) {
    return;
  }

  analyticsInitDone = true;

  const granted = (await getMobileAnalyticsConsent()) === 'granted';
  try {
    await setAnalyticsCollectionEnabled(analytics as any, granted);
  } catch (error) {
    console.warn('[analytics] Failed to set Firebase analytics collection', error);
  }
  if (!granted) {
    return;
  }

  try {
    await setDefaultEventParameters(
      analytics as any,
      normalizeParams({
        mobile_platform: Platform.OS === 'android' ? 'android' : 'ios',
        ...defaults,
      })
    );
  } catch (error) {
    console.warn('[analytics] Failed to set Firebase default event parameters', error);
  }
};

export const trackMobileEvent = async (
  eventName: string,
  params: MobileAnalyticsParams = {}
): Promise<void> => {
  if ((await getMobileAnalyticsConsent()) !== 'granted') {
    return;
  }
  const analytics = await getAnalyticsModule();
  if (!analytics) {
    return;
  }

  try {
    await logFirebaseAnalyticsEvent(
      analytics as any,
      sanitizeEventName(eventName),
      normalizeParams({
        mobile_platform: Platform.OS === 'android' ? 'android' : 'ios',
        ...params,
      })
    );
  } catch (error) {
    console.warn('[analytics] Failed to log Firebase event', eventName, error);
  }
};
