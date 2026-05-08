/**
 * i18n configuration for the mobile app
 * Uses centralized translations from @aglit-ai/types
 */
import { initReactI18next } from 'react-i18next';
import { useTranslation as useI18nTranslation } from 'react-i18next';

import {
  DEFAULT_LANGUAGE,
  LANGUAGE_PREFERENCE_KEY,
  PRIMARY_LANGUAGE_CODES,
  SYSTEM_LANGUAGE,
  getEffectiveLanguage,
  normalizeLanguageCode,
  parseLanguagePreference,
  translations,
} from '@aglit-ai/types';
import * as Localization from 'expo-localization';
import * as SecureStore from 'expo-secure-store';
import i18n from 'i18next';

/**
 * Detect user's language from the device
 * Falls back to English if not supported
 */
function detectDeviceLanguage() {
  const locales = Localization.getLocales();
  const deviceLocale = locales?.[0]?.languageTag ?? 'en';
  return normalizeLanguageCode(deviceLocale);
}
/**
 * Get the initial language to use.
 * Checks for stored preference, falls back to device language.
 */
function getInitialLanguage() {
  // Note: SecureStore.getItem is sync in newer versions but we use getItemAsync for compatibility
  // Initial load uses device language, then async load updates if preference exists
  return detectDeviceLanguage();
}
/**
 * Load and apply stored language preference.
 * Call this after app initialization.
 */
export async function loadLanguagePreference() {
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
export async function setLanguagePreference(preference) {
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
export async function getLanguagePreference() {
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
export function getDeviceLanguage() {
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

/**
 * Hook that returns a typed translation function.
 * The returned `t` function only accepts valid translation keys from the English source.
 */
export function useTypedTranslation() {
  const { t: originalT, i18n: i18nInstance } = useI18nTranslation();
  return { t: originalT, i18n: i18nInstance };
}
// Re-export language utilities for settings UI
export {
  LANGUAGE_METADATA,
  getLanguageOptions,
  PRIMARY_LANGUAGE_CODES,
  SYSTEM_LANGUAGE,
} from '@aglit-ai/types';
