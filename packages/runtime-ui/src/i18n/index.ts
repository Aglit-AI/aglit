/**
 * i18n configuration for the desktop app
 * Uses centralized translations from @aglit-ai/types
 */
import i18n, { type BackendModule } from 'i18next';
import { initReactI18next } from 'react-i18next';
import {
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
import { privateNativeRuntimeBridge } from '../api/private-native-runtime';
import { isElectronDesktopContext } from '../config/electron-desktop-context';
import { webModelLabels } from './web-model-labels';
import english from 'virtual:aglit-console-locale/en';
import localeLoaders from 'virtual:aglit-console-locale/loaders';

const isDevelopmentEnvironment = (): boolean => {
  const nodeEnv = (
    globalThis as {
      process?: {
        env?: Record<string, string | undefined>;
      };
    }
  ).process?.env?.NODE_ENV;

  if (typeof nodeEnv === 'string') {
    return nodeEnv === 'development';
  }

  return Boolean((import.meta as { env?: { DEV?: unknown } }).env?.DEV);
};

const IS_DEV = isDevelopmentEnvironment();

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

    if (IS_DEV) {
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

function consoleTranslation(language: PrimaryLanguageCode, resource: Record<string, unknown>) {
  if (typeof window === 'undefined' || isElectronDesktopContext() || privateNativeRuntimeBridge()) {
    return resource;
  }
  return { ...resource, settings: { ...(resource.settings as Record<string, unknown>), ...webModelLabels[language] } };
}

const consoleLocaleBackend: BackendModule = {
  type: 'backend',
  init() {},
  read(language, _namespace, callback) {
    const primary = normalizeLanguageCode(language);
    const load = localeLoaders[primary];
    if (!load) {
      callback(null, consoleTranslation(DEFAULT_LANGUAGE, english));
      return;
    }
    void load().then(
      module => callback(null, consoleTranslation(primary, module.default)),
      error => callback(error, false)
    );
  },
};

// English covers fallback labels while i18next loads only the active locale.
// The website configures this shared instance first, including its ?lang= choice, and then loads
// this module with the homepage demos. Initializing again would reset the visitor's language.
if (!i18n.isInitialized) {
  i18n
    .use(initReactI18next)
    .use(consoleLocaleBackend)
    .init({
      resources: { [DEFAULT_LANGUAGE]: { translation: consoleTranslation(DEFAULT_LANGUAGE, english) } },
      partialBundledLanguages: true,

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
      debug: IS_DEV,
    })
    .then(() => {
      if (IS_DEV) {
        console.log('[i18n] Initialized, language:', i18n.language);
      }
    });
}

export default i18n;

// Re-export Trans component for complex translations with embedded components
export { Trans } from 'react-i18next';
// NOTE: useTranslation is intentionally NOT exported - use useTypedTranslation instead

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

import type { TranslationKey } from '@aglit-ai/types';
import { useTranslation as useI18nTranslation } from 'react-i18next';

/**
 * Typed translation function that enforces valid translation keys at compile time.
 * Use this instead of `t()` to catch missing translations during development.
 */
export type TypedTFunction = (key: TranslationKey, options?: Record<string, unknown>) => string;

/**
 * Hook that returns a typed translation function.
 * The returned `t` function only accepts valid translation keys from the English source.
 *
 * @example
 * const { t } = useTypedTranslation();
 * t('common.action.save'); // OK
 * t('invalid.key'); // TypeScript error
 */
export function useTypedTranslation(): { t: TypedTFunction; i18n: typeof i18n } {
  const { t: originalT, i18n: i18nInstance } = useI18nTranslation();
  // Cast to enforce typing - the actual function works the same way
  return { t: originalT as unknown as TypedTFunction, i18n: i18nInstance };
}
