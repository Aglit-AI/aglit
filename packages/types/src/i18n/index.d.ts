/**
 * Internationalization (i18n) exports
 *
 * This module provides all i18n functionality for the Aglit apps:
 * - Language codes and utilities
 * - Language metadata for UI display
 * - Translations for all supported languages
 */
export {
  SUPPORTED_LANGUAGE_CODES,
  PRIMARY_LANGUAGE_CODES,
  DEFAULT_LANGUAGE,
  normalizeLanguageCode,
  isSupportedLanguage,
  isPrimaryLanguage,
  type SupportedLanguageCode,
  type PrimaryLanguageCode,
} from './language-codes';
export {
  LANGUAGE_METADATA,
  getLanguageOptions,
  getAllLanguageOptions,
  type LanguageMetadata,
  type PrimaryLanguageOption,
} from './language-metadata';
export {
  translations,
  type TranslationKeys,
  type TranslationKey,
  type TranslationValue,
} from './translations';
export {
  getLocalizedString,
  getLocalizedEntity,
  createLocalizedString,
} from './localization-utils';
export {
  LANGUAGE_PREFERENCE_KEY,
  SYSTEM_LANGUAGE,
  parseLanguagePreference,
  getEffectiveLanguage,
  type LanguagePreference,
} from './language-preference';
export {
  en,
  enUS,
  enGB,
  zh,
  ja,
  ko,
  hi,
  es,
  fr,
  de,
  it,
  pt,
  ru,
  pl,
  nl,
  yue,
} from './translations';
