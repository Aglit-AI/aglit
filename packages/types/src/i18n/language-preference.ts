/**
 * Language preference utilities for storing user's language override.
 * When set, this overrides device language detection.
 */
import type { PrimaryLanguageCode } from './language-codes';
import { isPrimaryLanguage } from './language-codes';

/** Storage key for language preference */
export const LANGUAGE_PREFERENCE_KEY = 'aglit_language_preference';

/** Special value indicating "use device language" */
export const SYSTEM_LANGUAGE = 'system' as const;

export type LanguagePreference = PrimaryLanguageCode | typeof SYSTEM_LANGUAGE;

/**
 * Parse a stored language preference value.
 * Returns 'system' for null/undefined or invalid values.
 */
export function parseLanguagePreference(value: string | null | undefined): LanguagePreference {
  if (!value || value === SYSTEM_LANGUAGE) {
    return SYSTEM_LANGUAGE;
  }
  if (isPrimaryLanguage(value)) {
    return value;
  }
  return SYSTEM_LANGUAGE;
}

/**
 * Get the effective language code to use.
 * If preference is 'system', uses the detected device language.
 * Otherwise uses the preference.
 */
export function getEffectiveLanguage(
  preference: LanguagePreference,
  detectedLanguage: PrimaryLanguageCode
): PrimaryLanguageCode {
  if (preference === SYSTEM_LANGUAGE) {
    return detectedLanguage;
  }
  return preference;
}
