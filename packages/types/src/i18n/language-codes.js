'use strict';
Object.defineProperty(exports, '__esModule', { value: true });
exports.DEFAULT_LANGUAGE =
  exports.PRIMARY_LANGUAGE_CODES =
  exports.SUPPORTED_LANGUAGE_CODES =
    void 0;
exports.isSupportedLanguage = isSupportedLanguage;
exports.isPrimaryLanguage = isPrimaryLanguage;
exports.normalizeLanguageCode = normalizeLanguageCode;
/**
 * Supported language codes matching TTS capabilities.
 * This is the Single Source of Truth for all i18n language support.
 */
exports.SUPPORTED_LANGUAGE_CODES = [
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
/**
 * Primary language codes (without regional variants).
 * Used for fallback resolution.
 */
exports.PRIMARY_LANGUAGE_CODES = [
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
/**
 * Default language for the application.
 */
exports.DEFAULT_LANGUAGE = 'en';
/**
 * Check if a language code is supported.
 */
function isSupportedLanguage(code) {
  return exports.SUPPORTED_LANGUAGE_CODES.includes(code.toLowerCase());
}
/**
 * Check if a language code is a primary (base) language.
 */
function isPrimaryLanguage(code) {
  return exports.PRIMARY_LANGUAGE_CODES.includes(code.toLowerCase());
}
/**
 * Normalize a language code to a supported primary language code.
 * Always returns a base language (e.g., 'en-US' -> 'en', 'zh-CN' -> 'zh').
 * This provides clean fallback behavior without warnings.
 */
function normalizeLanguageCode(code) {
  if (!code) return exports.DEFAULT_LANGUAGE;
  const lower = code.toLowerCase();
  // Extract base language (e.g., 'en-US' -> 'en', 'zh-Hans' -> 'zh')
  const base = lower.split(/[-_]/)[0];
  // Check if base is a primary language
  if (isPrimaryLanguage(base)) {
    return base;
  }
  // Fallback to default
  return exports.DEFAULT_LANGUAGE;
}
