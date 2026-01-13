import type { PrimaryLanguageCode, SupportedLanguageCode } from './language-codes';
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
export declare const LANGUAGE_METADATA: Record<SupportedLanguageCode, LanguageMetadata>;
/**
 * Get language metadata by code.
 */
export declare function getLanguageMetadata(code: SupportedLanguageCode): LanguageMetadata;
/**
 * Get all languages including regional variants.
 */
export declare function getAllLanguageOptions(): LanguageMetadata[];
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
export declare function getLanguageOptions(): PrimaryLanguageOption[];
