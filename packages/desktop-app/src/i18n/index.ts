/**
 * i18n configuration for the desktop app
 * Uses centralized translations from @aglit-ai/types
 */
import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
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
 * Detect user's language from the browser/system
 * Falls back to English if not supported
 */
function detectSystemLanguage(): PrimaryLanguageCode {
  const browserLang = navigator.language || navigator.languages?.[0];
  return normalizeLanguageCode(browserLang);
}

/**
 * Get the initial language to use.
 * Checks localStorage for preference, falls back to system language.
 */
function getInitialLanguage(): PrimaryLanguageCode {
  try {
    const stored = localStorage.getItem(LANGUAGE_PREFERENCE_KEY);
    const preference = parseLanguagePreference(stored);
    const systemLang = detectSystemLanguage();
    return getEffectiveLanguage(preference, systemLang);
  } catch {
    return detectSystemLanguage();
  }
}

/**
 * Set language preference and apply it.
 * @param preference - Language code or 'system' for device default
 */
export function setLanguagePreference(preference: LanguagePreference): void {
  try {
    localStorage.setItem(LANGUAGE_PREFERENCE_KEY, preference);
    const systemLang = detectSystemLanguage();
    const effectiveLang = getEffectiveLanguage(preference, systemLang);
    void i18n.changeLanguage(effectiveLang);

    if (process.env.NODE_ENV === 'development') {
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
export function getLanguagePreference(): LanguagePreference {
  try {
    const stored = localStorage.getItem(LANGUAGE_PREFERENCE_KEY);
    return parseLanguagePreference(stored);
  } catch {
    return SYSTEM_LANGUAGE;
  }
}

/**
 * Get the current system language (for display purposes).
 */
export function getSystemLanguage(): PrimaryLanguageCode {
  return detectSystemLanguage();
}

// Initialize i18next with react-i18next
i18n
  .use(initReactI18next)
  .init({
    // Load all translations from the centralized types package
    resources: translations,

    // Initial language (checks preference, falls back to system)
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

    // Debug mode (disable in production)
    debug: process.env.NODE_ENV === 'development',
  })
  .then(() => {
    if (process.env.NODE_ENV === 'development') {
      console.log('[i18n] Initialized, language:', i18n.language);
    }
  });

export default i18n;

// Re-export commonly used functions for convenience
export { useTranslation, Trans } from 'react-i18next';
export type { TFunction } from 'i18next';

// Re-export language utilities for settings UI
export {
  LANGUAGE_METADATA,
  getLanguageOptions,
  PRIMARY_LANGUAGE_CODES,
  SYSTEM_LANGUAGE,
  type LanguagePreference,
  type PrimaryLanguageCode,
} from '@aglit-ai/types';

// Re-export TranslationKey type for type-safe translations
// Usage: t('common.action.save' satisfies TranslationKey)
// This provides compile-time checking for translation keys
export type { TranslationKey } from '@aglit-ai/types';
