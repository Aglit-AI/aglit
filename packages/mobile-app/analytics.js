import { Platform } from 'react-native';

import {
  getAnalytics,
  logEvent as logFirebaseAnalyticsEvent,
  setAnalyticsCollectionEnabled,
  setDefaultEventParameters,
} from '@react-native-firebase/analytics';

const EVENT_NAME_MAX_LENGTH = 40;
const PARAM_NAME_MAX_LENGTH = 40;
const STRING_VALUE_MAX_LENGTH = 100;
const RESERVED_PARAM_PREFIXES = ['firebase_', 'google_', 'ga_'];
let analyticsModulePromise = null;
let analyticsInitDone = false;
const sanitizeName = (raw, fallback, maxLength) => {
  const normalized = raw
    .toLowerCase()
    .replace(/[^a-z0-9_]/g, '_')
    .replace(/_{2,}/g, '_')
    .replace(/^_+|_+$/g, '');
  const withPrefix = /^[a-z]/.test(normalized) ? normalized : `e_${normalized}`;
  const candidate = withPrefix || fallback;
  return candidate.slice(0, maxLength);
};
const sanitizeEventName = raw => sanitizeName(raw, 'event_unknown', EVENT_NAME_MAX_LENGTH);
const sanitizeParamName = raw => {
  const base = sanitizeName(raw, 'param_unknown', PARAM_NAME_MAX_LENGTH);
  if (RESERVED_PARAM_PREFIXES.some(prefix => base.startsWith(prefix))) {
    return `app_${base}`.slice(0, PARAM_NAME_MAX_LENGTH);
  }
  return base;
};
const sanitizeParamValue = value => {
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
const normalizeParams = params => {
  const normalizedEntries = [];
  for (const [rawKey, rawValue] of Object.entries(params)) {
    const value = sanitizeParamValue(rawValue);
    if (value === undefined) {
      continue;
    }
    normalizedEntries.push([sanitizeParamName(rawKey), value]);
  }
  return Object.fromEntries(normalizedEntries);
};
const getAnalyticsModule = async () => {
  if (Platform.OS === 'web') {
    return null;
  }
  if (!analyticsModulePromise) {
    analyticsModulePromise = Promise.resolve()
      .then(async () => {
        try {
          return getAnalytics();
        } catch (modularError) {
          const mod = require('@react-native-firebase/analytics');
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
export const initMobileAnalytics = async (defaults = {}) => {
  if (analyticsInitDone) {
    return;
  }
  const analytics = await getAnalyticsModule();
  if (!analytics) {
    return;
  }
  analyticsInitDone = true;
  try {
    await setAnalyticsCollectionEnabled(analytics, true);
  } catch (error) {
    console.warn('[analytics] Failed to enable Firebase analytics collection', error);
  }
  try {
    await setDefaultEventParameters(
      analytics,
      normalizeParams({
        mobile_platform: Platform.OS === 'android' ? 'android' : 'ios',
        ...defaults,
      })
    );
  } catch (error) {
    console.warn('[analytics] Failed to set Firebase default event parameters', error);
  }
};
export const trackMobileEvent = async (eventName, params = {}) => {
  const analytics = await getAnalyticsModule();
  if (!analytics) {
    return;
  }
  try {
    await logFirebaseAnalyticsEvent(
      analytics,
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
