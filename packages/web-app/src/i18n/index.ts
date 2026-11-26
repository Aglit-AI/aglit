/**
 * i18n configuration for the web app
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
  isPrimaryLanguage,
  type LanguagePreference,
  type PrimaryLanguageCode,
} from '@aglit-ai/types';

/**
 * Detect user's language from the browser
 * Falls back to English if not supported
 */
function detectBrowserLanguage(): PrimaryLanguageCode {
  const browserLang = navigator.language || navigator.languages?.[0];
  return normalizeLanguageCode(browserLang);
}

function detectQueryLanguage(): PrimaryLanguageCode | null {
  if (typeof window === 'undefined') {
    return null;
  }

  const params = new URLSearchParams(window.location.search);
  const candidate = params.get('lang')?.trim().toLowerCase();
  if (!candidate || !isPrimaryLanguage(candidate)) {
    return null;
  }
  return candidate;
}

/**
 * Get the initial language to use.
 * Checks localStorage for preference, falls back to browser language.
 */
function getInitialLanguage(): PrimaryLanguageCode {
  const queryLanguage = detectQueryLanguage();
  if (queryLanguage) {
    return queryLanguage;
  }

  try {
    const stored = localStorage.getItem(LANGUAGE_PREFERENCE_KEY);
    const preference = parseLanguagePreference(stored);
    const browserLang = detectBrowserLanguage();
    return getEffectiveLanguage(preference, browserLang);
  } catch {
    return detectBrowserLanguage();
  }
}

/**
 * Set language preference and apply it.
 * @param preference - Language code or 'system' for browser default
 */
export function setLanguagePreference(preference: LanguagePreference): void {
  try {
    localStorage.setItem(LANGUAGE_PREFERENCE_KEY, preference);
    const browserLang = detectBrowserLanguage();
    const effectiveLang = getEffectiveLanguage(preference, browserLang);
    void i18n.changeLanguage(effectiveLang);

    if (import.meta.env.DEV) {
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
 * Get the current browser language (for display purposes).
 */
export function getBrowserLanguage(): PrimaryLanguageCode {
  return detectBrowserLanguage();
}

const webModelLabels: Record<PrimaryLanguageCode, Pick<typeof translations.en.translation.settings, 'chatAi' | 'visionAi'>> = {
  en: { chatAi: 'Chat SI (Super Intelligence)', visionAi: 'Vision SI' },
  zh: { chatAi: '聊天 SI（超级智能）', visionAi: '视觉 SI' },
  ja: { chatAi: 'チャット SI（超知能）', visionAi: '画像認識 SI' },
  ko: { chatAi: '채팅 SI(초지능)', visionAi: '시각 인식 SI' },
  hi: { chatAi: 'चैट SI (सुपर इंटेलिजेंस)', visionAi: 'दृश्य पहचान SI' },
  es: { chatAi: 'SI (superinteligencia) para chat', visionAi: 'SI para visión' },
  fr: { chatAi: 'SI (superintelligence) pour la conversation', visionAi: 'SI pour la vision' },
  de: { chatAi: 'SI (Superintelligenz) für Chats', visionAi: 'SI für Bilderkennung' },
  it: { chatAi: 'SI (superintelligenza) per la chat', visionAi: 'SI per la visione' },
  pt: { chatAi: 'SI (superinteligência) para chat', visionAi: 'SI para visão' },
  ru: { chatAi: 'SI (сверхинтеллект) для чата', visionAi: 'SI для распознавания изображений' },
  pl: { chatAi: 'SI (superinteligencja) do czatu', visionAi: 'SI do analizy obrazu' },
  nl: { chatAi: 'SI (superintelligentie) voor chat', visionAi: 'SI voor beeldherkenning' },
  yue: { chatAi: '對話 SI（超級智能）', visionAi: '視覺 SI' },
};

const webTranslations = Object.fromEntries(
  Object.entries(translations).map(([language, resource]) => [language, {
    ...resource,
    translation: {
      ...resource.translation,
      settings: {
        ...('settings' in resource.translation ? resource.translation.settings : {}),
        ...webModelLabels[normalizeLanguageCode(language)],
      },
    },
  }]),
);

// Initialize i18next with react-i18next
i18n
  .use(initReactI18next)
  .init({
    resources: webTranslations,

    // Initial language (checks preference, falls back to browser)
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
    debug: import.meta.env.DEV,
  })
  .then(() => {
    if (import.meta.env.DEV) {
      console.log('[i18n] Initialized, language:', i18n.language);
    }
  });

export default i18n;

// Re-export Trans component for complex translations with embedded components
export { Trans } from 'react-i18next';
// NOTE: useTranslation is intentionally NOT exported - use useTypedTranslation instead

// Re-export TranslationKey type for type-safe translations
export type { TranslationKey } from '@aglit-ai/types';

import type { TranslationKey } from '@aglit-ai/types';
import { useTranslation as useI18nTranslation } from 'react-i18next';

/**
 * Typed translation function that enforces valid translation keys at compile time.
 */
export type TypedTFunction = (key: TranslationKey, options?: Record<string, unknown>) => string;

/**
 * Hook that returns a typed translation function.
 * The returned `t` function only accepts valid translation keys from the English source.
 */
export function useTypedTranslation(): { t: TypedTFunction; i18n: typeof i18n } {
  const { t: originalT, i18n: i18nInstance } = useI18nTranslation();
  return { t: originalT as unknown as TypedTFunction, i18n: i18nInstance };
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
