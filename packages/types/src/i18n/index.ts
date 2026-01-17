/**
 * Internationalization (i18n) exports
 *
 * This module provides all i18n functionality for the Aglit apps:
 * - Language codes and utilities
 * - Language metadata for UI display
 * - Translations for all supported languages
 */

// Language codes and utilities
export {
  SUPPORTED_LANGUAGE_CODES,
  PRIMARY_LANGUAGE_CODES,
  DEFAULT_LANGUAGE,
  normalizeLanguageCode,
  isSupportedLanguage,
  isPrimaryLanguage,
  asLanguageCode,
  type SupportedLanguageCode,
  type PrimaryLanguageCode,
  type BrandedLanguageCode,
} from './language-codes';

// Language metadata
export {
  LANGUAGE_METADATA,
  getLanguageOptions,
  getAllLanguageOptions,
  type LanguageMetadata,
  type PrimaryLanguageOption,
} from './language-metadata';

// Translations
export {
  translations,
  type TranslationKeys,
  type TranslationKey,
  type TranslationValue,
} from './translations';

// Localization utilities for dynamic content
export {
  getLocalizedString,
  getLocalizedEntity,
  createLocalizedString,
} from './localization-utils';

// Language preference utilities
export {
  LANGUAGE_PREFERENCE_KEY,
  SYSTEM_LANGUAGE,
  parseLanguagePreference,
  getEffectiveLanguage,
  type LanguagePreference,
} from './language-preference';

// Re-export individual translations for convenience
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
