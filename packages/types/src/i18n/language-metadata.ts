import type { PrimaryLanguageCode, SupportedLanguageCode } from './language-codes';
import { PRIMARY_LANGUAGE_CODES } from './language-codes';

export interface LanguageMetadata {
  /** ISO language code */
  code: SupportedLanguageCode;
  /** Native name (shown to users in language selector) */
  nativeName: string;
  /** English name (for accessibility) */
  englishName: string;
  /** Whether the language is RTL */
  rtl: boolean;
  /** BCP 47 locale tag for date/number formatting */
  localeTag: string;
}

export const LANGUAGE_METADATA: Record<SupportedLanguageCode, LanguageMetadata> = {
  en: {
    code: 'en',
    nativeName: 'English',
    englishName: 'English',
    rtl: false,
    localeTag: 'en',
  },
  'en-us': {
    code: 'en-us',
    nativeName: 'English (US)',
    englishName: 'English (US)',
    rtl: false,
    localeTag: 'en-US',
  },
  'en-gb': {
    code: 'en-gb',
    nativeName: 'English (UK)',
    englishName: 'English (UK)',
    rtl: false,
    localeTag: 'en-GB',
  },
  zh: {
    code: 'zh',
    nativeName: '中文',
    englishName: 'Chinese',
    rtl: false,
    localeTag: 'zh-CN',
  },
  ja: {
    code: 'ja',
    nativeName: '日本語',
    englishName: 'Japanese',
    rtl: false,
    localeTag: 'ja-JP',
  },
  ko: {
    code: 'ko',
    nativeName: '한국어',
    englishName: 'Korean',
    rtl: false,
    localeTag: 'ko-KR',
  },
  hi: {
    code: 'hi',
    nativeName: 'हिन्दी',
    englishName: 'Hindi',
    rtl: false,
    localeTag: 'hi-IN',
  },
  es: {
    code: 'es',
    nativeName: 'Español',
    englishName: 'Spanish',
    rtl: false,
    localeTag: 'es-ES',
  },
  fr: {
    code: 'fr',
    nativeName: 'Français',
    englishName: 'French',
    rtl: false,
    localeTag: 'fr-FR',
  },
  de: {
    code: 'de',
    nativeName: 'Deutsch',
    englishName: 'German',
    rtl: false,
    localeTag: 'de-DE',
  },
  it: {
    code: 'it',
    nativeName: 'Italiano',
    englishName: 'Italian',
    rtl: false,
    localeTag: 'it-IT',
  },
  pt: {
    code: 'pt',
    nativeName: 'Português',
    englishName: 'Portuguese',
    rtl: false,
    localeTag: 'pt-BR',
  },
  ru: {
    code: 'ru',
    nativeName: 'Русский',
    englishName: 'Russian',
    rtl: false,
    localeTag: 'ru-RU',
  },
  pl: {
    code: 'pl',
    nativeName: 'Polski',
    englishName: 'Polish',
    rtl: false,
    localeTag: 'pl-PL',
  },
  nl: {
    code: 'nl',
    nativeName: 'Nederlands',
    englishName: 'Dutch',
    rtl: false,
    localeTag: 'nl-NL',
  },
  yue: {
    code: 'yue',
    nativeName: '粵語',
    englishName: 'Cantonese',
    rtl: false,
    localeTag: 'yue-Hant-HK',
  },
};

/**
 * Get language metadata by code.
 */
export function getLanguageMetadata(code: SupportedLanguageCode): LanguageMetadata {
  return LANGUAGE_METADATA[code];
}

/**
 * Get all languages including regional variants.
 */
export function getAllLanguageOptions(): LanguageMetadata[] {
  return Object.values(LANGUAGE_METADATA);
}

/** Language option for language selector (primary languages only) */
export interface PrimaryLanguageOption {
  /** ISO language code (primary only) */
  code: PrimaryLanguageCode;
  /** Native name (shown to users in language selector) */
  nativeName: string;
  /** English name (for accessibility) */
  englishName: string;
  /** Whether the language is RTL */
  rtl: boolean;
}

/**
 * Get primary languages for language selector UI.
 * Excludes regional variants like 'en-us' and 'en-gb'.
 */
export function getLanguageOptions(): PrimaryLanguageOption[] {
  return PRIMARY_LANGUAGE_CODES.map(code => {
    const meta = LANGUAGE_METADATA[code];
    return {
      code,
      nativeName: meta.nativeName,
      englishName: meta.englishName,
      rtl: meta.rtl,
    };
  });
}
