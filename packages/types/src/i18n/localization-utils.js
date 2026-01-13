'use strict';
Object.defineProperty(exports, '__esModule', { value: true });
exports.getLocalizedString = getLocalizedString;
exports.getLocalizedEntity = getLocalizedEntity;
exports.createLocalizedString = createLocalizedString;
/**
 * Get a localized string value with fallback.
 *
 * @param localizedMap - Map of language codes to translated strings
 * @param defaultValue - Default value (English) to use if translation not found
 * @param lang - Target language code
 * @returns Localized string or default
 */
function getLocalizedString(localizedMap, defaultValue, lang) {
  return localizedMap?.[lang] ?? defaultValue;
}
/**
 * Get localized name and description for a Localizable entity.
 *
 * @param entity - Entity with name, description, and optional localized versions
 * @param lang - Target language code
 * @returns Object with localized name and description
 */
function getLocalizedEntity(entity, lang) {
  return {
    name: entity.localizedName?.[lang] ?? entity.name,
    description: entity.localizedDescription?.[lang] ?? entity.description,
  };
}
/**
 * Create a localized string map from an object with translations.
 * Useful for creating LocalizedString from inline objects.
 *
 * @example
 * const tool = {
 *   name: 'Browser Session',
 *   localizedName: createLocalizedString({
 *     ko: '브라우저 세션',
 *     ja: 'ブラウザセッション',
 *     zh: '浏览器会话',
 *   }),
 * };
 */
function createLocalizedString(translations) {
  return translations;
}
