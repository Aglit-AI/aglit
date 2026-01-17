/**
 * Supported language codes matching TTS capabilities.
 * This is the Single Source of Truth for all i18n language support.
 */
export const SUPPORTED_LANGUAGE_CODES = [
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
] as const;

export type SupportedLanguageCode = (typeof SUPPORTED_LANGUAGE_CODES)[number];

/**
 * Primary language codes (without regional variants).
 * Used for fallback resolution.
 */
export const PRIMARY_LANGUAGE_CODES = [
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
] as const;

export type PrimaryLanguageCode = (typeof PRIMARY_LANGUAGE_CODES)[number];

/**
 * Branded language code type - prevents accidental mixing with session IDs or other strings.
 * Use `asLanguageCode()` to create branded values from validated strings.
 */
export type BrandedLanguageCode = PrimaryLanguageCode & { readonly __brand: 'LanguageCode' };

/**
 * Convert a validated primary language code to a branded type.
 * Only use after validation - this is a type assertion helper.
 */
export function asLanguageCode(code: PrimaryLanguageCode): BrandedLanguageCode {
  return code as BrandedLanguageCode;
}

/**
 * Default language for the application.
 */
export const DEFAULT_LANGUAGE: PrimaryLanguageCode = 'en';

/**
 * Check if a language code is supported.
 */
export function isSupportedLanguage(code: string): code is SupportedLanguageCode {
  return SUPPORTED_LANGUAGE_CODES.includes(code.toLowerCase() as SupportedLanguageCode);
}

/**
 * Check if a language code is a primary (base) language.
 */
export function isPrimaryLanguage(code: string): code is PrimaryLanguageCode {
  return PRIMARY_LANGUAGE_CODES.includes(code.toLowerCase() as PrimaryLanguageCode);
}

/**
 * Normalize a language code to a supported primary language code.
 * Always returns a base language (e.g., 'en-US' -> 'en', 'zh-CN' -> 'zh').
 * This provides clean fallback behavior without warnings.
 */
export function normalizeLanguageCode(code: string | null | undefined): PrimaryLanguageCode {
  if (!code) return DEFAULT_LANGUAGE;

  const lower = code.toLowerCase();

  // Extract base language (e.g., 'en-US' -> 'en', 'zh-Hans' -> 'zh')
  const base = lower.split(/[-_]/)[0];

  // Check if base is a primary language
  if (isPrimaryLanguage(base)) {
    return base;
  }

  // Fallback to default
  return DEFAULT_LANGUAGE;
}
