/**
 * i18n configuration for the mobile app
 * Uses centralized translations from @aglit-ai/types
 */
import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import * as Localization from 'expo-localization';
import * as SecureStore from 'expo-secure-store';
import {
  translations,
  DEFAULT_LANGUAGE,
  PRIMARY_LANGUAGE_CODES,
  normalizeLanguageCode,
  LANGUAGE_PREFERENCE_KEY,
  SYSTEM_LANGUAGE,
  parseLanguagePreference,
  getEffectiveLanguage,
  type LanguagePreference,
  type PrimaryLanguageCode,
} from '@aglit-ai/types';

/**
 * Detect user's language from the device
 * Falls back to English if not supported
 */
function detectDeviceLanguage(): PrimaryLanguageCode {
  const locales = Localization.getLocales();
  const deviceLocale = locales?.[0]?.languageTag ?? 'en';
  return normalizeLanguageCode(deviceLocale);
}

/**
 * Get the initial language to use.
 * Checks for stored preference, falls back to device language.
 */
function getInitialLanguage(): PrimaryLanguageCode {
  // Note: SecureStore.getItem is sync in newer versions but we use getItemAsync for compatibility
  // Initial load uses device language, then async load updates if preference exists
  return detectDeviceLanguage();
}

/**
 * Load and apply stored language preference.
 * Call this after app initialization.
 */
export async function loadLanguagePreference(): Promise<void> {
  try {
    const stored = await SecureStore.getItemAsync(LANGUAGE_PREFERENCE_KEY);
    const preference = parseLanguagePreference(stored);
    const deviceLang = detectDeviceLanguage();
    const effectiveLang = getEffectiveLanguage(preference, deviceLang);

    if (i18n.language !== effectiveLang) {
      await i18n.changeLanguage(effectiveLang);
      if (__DEV__) {
        console.log('[i18n] Loaded preference:', preference, '-> Using:', effectiveLang);
      }
    }
  } catch (error) {
    console.error('[i18n] Failed to load language preference:', error);
  }
}

/**
 * Set language preference and apply it.
 * @param preference - Language code or 'system' for device default
 */
export async function setLanguagePreference(preference: LanguagePreference): Promise<void> {
  try {
    await SecureStore.setItemAsync(LANGUAGE_PREFERENCE_KEY, preference);

    const deviceLang = detectDeviceLanguage();
    const effectiveLang = getEffectiveLanguage(preference, deviceLang);
    await i18n.changeLanguage(effectiveLang);

    if (__DEV__) {
      console.log('[i18n] Set preference:', preference, '-> Using:', effectiveLang);
    }
  } catch (error) {
    console.error('[i18n] Failed to set language preference:', error);
    throw error;
  }
}

/**
 * Get current language preference from storage.
 */
export async function getLanguagePreference(): Promise<LanguagePreference> {
  try {
    const stored = await SecureStore.getItemAsync(LANGUAGE_PREFERENCE_KEY);
    return parseLanguagePreference(stored);
  } catch (error) {
    console.error('[i18n] Failed to get language preference:', error);
    return SYSTEM_LANGUAGE;
  }
}

/**
 * Get the current device language (for display purposes).
 */
export function getDeviceLanguage(): PrimaryLanguageCode {
  return detectDeviceLanguage();
}

// Initialize i18next with react-i18next (synchronous since resources are bundled)
i18n
  .use(initReactI18next)
  .init({
    // Synchronous initialization since resources are pre-loaded
    initImmediate: true,

    // Load all translations from the centralized types package
    resources: translations,

    // Initial language (device default, preference loaded async after init)
    lng: getInitialLanguage(),

    // Fallback language if detection fails or translation is missing
    fallbackLng: DEFAULT_LANGUAGE,

    // Supported languages (primary codes only for clean fallback)
    supportedLngs: [...PRIMARY_LANGUAGE_CODES],

    // Namespace configuration
    defaultNS: 'translation',
    ns: ['translation'],

    // Interpolation settings
    interpolation: {
      escapeValue: false, // React already escapes values
    },

    // React i18next specific options
    react: {
      useSuspense: false, // Disable suspense to avoid loading states
    },

    // Compatibility mode for React Native
    compatibilityJSON: 'v4',

    // Debug mode (disable in production)
    debug: __DEV__,
  })
  .then(() => {
    if (__DEV__) {
      console.log('[i18n] Initialized, language:', i18n.language);
    }
    // Load stored language preference after init
    void loadLanguagePreference();
  })
  .catch(err => {
    console.error('[i18n] Initialization failed:', err);
  });

export default i18n;

// Re-export Trans component for complex translations with embedded components
export { Trans } from 'react-i18next';
// NOTE: useTranslation is intentionally NOT exported - use useTypedTranslation instead

// Re-export TranslationKey type for type-safe translations
export type { TranslationKey } from '@aglit-ai/types';

import type { TranslationKey } from '@aglit-ai/types';
import { useEffect, useMemo, useState } from 'react';

/**
 * Typed translation function that enforces valid translation keys at compile time.
 */
export type TypedTFunction = (key: TranslationKey, options?: Record<string, unknown>) => string;

/**
 * Hook that returns a typed translation function.
 * The returned `t` function only accepts valid translation keys from the English source.
 */
export function useTypedTranslation(): { t: TypedTFunction; i18n: typeof i18n } {
  const [, setVersion] = useState(0);

  useEffect(() => {
    const bump = () => setVersion(version => version + 1);
    i18n.on('languageChanged', bump);
    i18n.on('loaded', bump);
    return () => {
      i18n.off('languageChanged', bump);
      i18n.off('loaded', bump);
    };
  }, []);

  const t = useMemo<TypedTFunction>(
    () => ((key, options) => i18n.t(key, options)) as TypedTFunction,
    [i18n.language]
  );

  return { t, i18n };
}

// Re-export language utilities for settings UI
export {
  LANGUAGE_METADATA,
  getLanguageOptions,
  PRIMARY_LANGUAGE_CODES,
  SYSTEM_LANGUAGE,
  type LanguagePreference,
  type PrimaryLanguageCode,
} from '@aglit-ai/types';
