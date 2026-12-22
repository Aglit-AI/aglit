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
const PARAM_VALUE_MAX_LENGTH = 100; // Firebase truncates or drops longer strings.
// The native app may receive events from an older Console. Accept known categories
// and counters only, even if the sender predates diagnostic redaction. The exceptions
// are a failure's text and its reason code, which must always arrive (see failureText).
const analyticsCategories = new Map<string, Set<string>>([
  ['mobile_platform', new Set(['android', 'ios'])],
  ['analytics_platform', new Set(['android', 'ios', 'web', 'desktop'])],
  ['analytics_source', new Set(['webview'])],
  ['source', new Set(['remote_surface', 'chat_webview'])],
  ['surface', new Set(['mobile_email_ineligible'])],
  ['step', new Set(['computer_list'])],
  ['status', new Set(['success', 'error'])],
  ['provider', new Set(['apple', 'email', 'facebook', 'google', 'x'])],
  ['provider_name', new Set(['openai', 'codex', 'anthropic', 'claude', 'gemini', 'google', 'xai', 'grok'])],
  ['error_type', new Set(['provider_error', 'provider_quota_exceeded'])],
  ['error_class', new Set(['quota', 'rate_limit', 'timeout', 'auth', 'permission', 'not_found',
    'cancelled', 'network', 'invalid_request', 'server', 'other'])],
]);
const analyticsCounters = new Set([
  'success', 'signed_in', 'has_session', 'granted', 'draftlength', 'error_status',
  'duration_ms', 'message_count', 'session_duration_ms', 'is_mobile_embed',
]);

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

// The phone app is part of the signed-in product, which always reports usage. An earlier
// stored refusal is cleared so collection resumes.
export const getMobileAnalyticsConsent = async (): Promise<MobileAnalyticsConsent> => {
  if (consentState) return consentState;
  consentState = 'granted';
  SecureStore.deleteItemAsync(ANALYTICS_CONSENT_KEY).catch(() => undefined);
  return consentState;
};

// Serialize startup and preference changes so a late Firebase response cannot undo a refusal.
let collectionUpdate = Promise.resolve();
let consentRevision = 0;
const updateCollection = (operation: () => Promise<void>): Promise<void> => {
  const update = collectionUpdate.then(operation);
  collectionUpdate = update.catch(() => undefined);
  return update;
};

const turnOff = async (): Promise<void> => {
  consentState = 'denied';
  const results = await Promise.allSettled([
    SecureStore.setItemAsync(ANALYTICS_CONSENT_KEY, 'denied').catch(() =>
      SecureStore.deleteItemAsync(ANALYTICS_CONSENT_KEY)
    ),
    getAnalyticsModule().then(analytics => {
      if (!analytics) throw Error('Analytics unavailable');
      return setAnalyticsCollectionEnabled(analytics as any, false);
    }),
  ]);
  if (results.some(result => result.status === 'rejected')) throw Error('Analytics update failed');
};

export const setMobileAnalyticsConsent = (granted: boolean): Promise<void> => {
  const revision = ++consentRevision;
  // Pause app events immediately, including while a previous update is finishing.
  consentState = 'denied';
  return updateCollection(async () => {
    if (!granted) return turnOff();
    try {
      const analytics = await getAnalyticsModule();
      if (!analytics) throw Error('Analytics unavailable');
      await SecureStore.setItemAsync(ANALYTICS_CONSENT_KEY, 'granted');
      if (revision !== consentRevision) return;
      await setAnalyticsCollectionEnabled(analytics as any, true);
      if (revision === consentRevision) consentState = 'granted';
    } catch {
      await turnOff();
      throw Error('Analytics update failed');
    }
  });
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

const sanitizeParamValue = (key: string, value: MobileAnalyticsParamValue): string | number | undefined => {
  if (typeof value === 'string') {
    if (key === 'usage_country' && /^[A-Z]{2}$/.test(value) && value !== 'XX' && value !== 'ZZ') return value;
    if (key === 'app_version' && /^\d{1,6}(?:\.\d{1,6}){1,3}$/.test(value)) return value;
    // A code such as ERR_REQUEST_UNKNOWN or PublicApiClientError, never a sentence.
    if (key === 'reason') return /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,59}$/.test(value) && !/\d{5,}/.test(value) ? value : 'other';
    return analyticsCategories.get(key)?.has(value) ? value : undefined;
  }
  if (!analyticsCounters.has(key)) return undefined;
  if (typeof value === 'boolean') return value ? 1 : 0;
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
};

/** Keep an error's wording and replace only what identifies a person, place or secret. */
const redactErrorText = (text: string): string =>
  text
    .replace(/https?:\/\/[^\s"'<>)]+/g, '<url>')
    .replace(/[^\s"'<>()]+@[^\s"'<>()]+/g, '<email>')
    .replace(/\beyJ[\w-]+(?:\.[\w-]+)*/g, '<token>')
    .replace(/\b(token|key|secret|code|password)=[^\s&]+/gi, '$1=<redacted>')
    .replace(/(^|[\s"'(=])(?:~|[A-Za-z]:)?[\\/][^\n"',;:)]*/g, '$1<path>')
    .replace(/\b[0-9a-f]{8,}(?:-[0-9a-f]+)*\b/gi, '<id>')
    .replace(/\s+/g, ' ')
    .trim();

/**
 * Every event that reports a failure carries its text in error_message, so Analytics can
 * say why people were stopped. Other events never do: their text may be chat content.
 */
const failureText = (eventName: string, params: MobileAnalyticsParams): string | undefined => {
  if (!/error|fail|rejection/.test(eventName)) return undefined;
  const causes = [params.error_message, params.error_text, params.message]
    .filter((value): value is string => typeof value === 'string' && value.trim().length > 0)
    .map(value => value.trim());
  return redactErrorText([...new Set(causes)].join(' | ')).slice(0, PARAM_VALUE_MAX_LENGTH) || undefined;
};

const normalizeParams = (params: MobileAnalyticsParams): FirebaseAnalyticsTypes.EventParams => {
  const normalizedEntries: Array<[string, string | number]> = [];

  for (const [rawKey, rawValue] of Object.entries(params)) {
    const key = sanitizeParamName(rawKey);
    const value = sanitizeParamValue(key, rawValue);
    if (value === undefined) {
      continue;
    }

    normalizedEntries.push([key, value]);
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
        } catch {
          const mod = require('@react-native-firebase/analytics') as {
            default?: (() => FirebaseAnalyticsTypes.Module) | undefined;
          };
          const factory = mod?.default;
          if (typeof factory !== 'function') {
            console.warn('[analytics] Firebase analytics factory is unavailable');
            return null;
          }
          console.warn('[analytics] Falling back to namespaced Firebase analytics instance');
          return factory();
        }
      })
      .catch(() => {
        console.warn('[analytics] Failed to load Firebase analytics module');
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

  try {
    await updateCollection(async () => {
      const granted = (await getMobileAnalyticsConsent()) === 'granted';
      await setAnalyticsCollectionEnabled(analytics as any, granted);
    });
  } catch {
    consentState = 'denied';
    console.warn('[analytics] Failed to set Firebase analytics collection');
    return;
  }
  if (consentState !== 'granted') {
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
  } catch {
    console.warn('[analytics] Failed to set Firebase default event parameters');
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
  // Consent may have changed while Firebase was loading.
  if (!analytics || consentState !== 'granted') {
    return;
  }

  const errorMessage = failureText(sanitizeEventName(eventName), params);
  try {
    await logFirebaseAnalyticsEvent(
      analytics as any,
      sanitizeEventName(eventName),
      {
        ...normalizeParams({
          mobile_platform: Platform.OS === 'android' ? 'android' : 'ios',
          ...params,
        }),
        ...(errorMessage ? { error_message: errorMessage } : {}),
      }
    );
  } catch {
    console.warn('[analytics] Failed to log Firebase event');
  }
};
