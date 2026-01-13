/**
 * Supported language codes matching TTS capabilities.
 * This is the Single Source of Truth for all i18n language support.
 */
export declare const SUPPORTED_LANGUAGE_CODES: readonly [
  'en',
  'en-us',
  'en-gb',
  'zh',
  'ja',
  'ko',
  'hi',
  'es',
  'fr',
  'de',
  'it',
  'pt',
  'ru',
  'pl',
  'nl',
  'yue',
];
export type SupportedLanguageCode = (typeof SUPPORTED_LANGUAGE_CODES)[number];
/**
 * Primary language codes (without regional variants).
 * Used for fallback resolution.
 */
export declare const PRIMARY_LANGUAGE_CODES: readonly [
  'en',
  'zh',
  'ja',
  'ko',
  'hi',
  'es',
  'fr',
  'de',
  'it',
  'pt',
  'ru',
  'pl',
  'nl',
  'yue',
];
export type PrimaryLanguageCode = (typeof PRIMARY_LANGUAGE_CODES)[number];
/**
 * Default language for the application.
 */
export declare const DEFAULT_LANGUAGE: PrimaryLanguageCode;
/**
 * Check if a language code is supported.
 */
export declare function isSupportedLanguage(code: string): code is SupportedLanguageCode;
/**
 * Check if a language code is a primary (base) language.
 */
export declare function isPrimaryLanguage(code: string): code is PrimaryLanguageCode;
/**
 * Normalize a language code to a supported primary language code.
 * Always returns a base language (e.g., 'en-US' -> 'en', 'zh-CN' -> 'zh').
 * This provides clean fallback behavior without warnings.
 */
export declare function normalizeLanguageCode(code: string | null | undefined): PrimaryLanguageCode;
