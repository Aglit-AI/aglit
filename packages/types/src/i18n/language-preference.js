'use strict';
Object.defineProperty(exports, '__esModule', { value: true });
exports.SYSTEM_LANGUAGE = exports.LANGUAGE_PREFERENCE_KEY = void 0;
exports.parseLanguagePreference = parseLanguagePreference;
exports.getEffectiveLanguage = getEffectiveLanguage;
const language_codes_1 = require('./language-codes');
/** Storage key for language preference */
exports.LANGUAGE_PREFERENCE_KEY = 'aglit_language_preference';
/** Special value indicating "use device language" */
exports.SYSTEM_LANGUAGE = 'system';
/**
 * Parse a stored language preference value.
 * Returns 'system' for null/undefined or invalid values.
 */
function parseLanguagePreference(value) {
  if (!value || value === exports.SYSTEM_LANGUAGE) {
    return exports.SYSTEM_LANGUAGE;
  }
  if ((0, language_codes_1.isPrimaryLanguage)(value)) {
    return value;
  }
  return exports.SYSTEM_LANGUAGE;
}
/**
 * Get the effective language code to use.
 * If preference is 'system', uses the detected device language.
 * Otherwise uses the preference.
 */
function getEffectiveLanguage(preference, detectedLanguage) {
  if (preference === exports.SYSTEM_LANGUAGE) {
    return detectedLanguage;
  }
  return preference;
}
