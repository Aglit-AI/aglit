'use strict';
/**
 * Internationalization (i18n) exports
 *
 * This module provides all i18n functionality for the Aglit apps:
 * - Language codes and utilities
 * - Language metadata for UI display
 * - Translations for all supported languages
 */
Object.defineProperty(exports, '__esModule', { value: true });
exports.yue =
  exports.nl =
  exports.pl =
  exports.ru =
  exports.pt =
  exports.it =
  exports.de =
  exports.fr =
  exports.es =
  exports.hi =
  exports.ko =
  exports.ja =
  exports.zh =
  exports.enGB =
  exports.enUS =
  exports.en =
  exports.getEffectiveLanguage =
  exports.parseLanguagePreference =
  exports.SYSTEM_LANGUAGE =
  exports.LANGUAGE_PREFERENCE_KEY =
  exports.createLocalizedString =
  exports.getLocalizedEntity =
  exports.getLocalizedString =
  exports.translations =
  exports.getAllLanguageOptions =
  exports.getLanguageOptions =
  exports.LANGUAGE_METADATA =
  exports.isPrimaryLanguage =
  exports.isSupportedLanguage =
  exports.normalizeLanguageCode =
  exports.DEFAULT_LANGUAGE =
  exports.PRIMARY_LANGUAGE_CODES =
  exports.SUPPORTED_LANGUAGE_CODES =
    void 0;
// Language codes and utilities
const language_codes_1 = require('./language-codes');
Object.defineProperty(exports, 'SUPPORTED_LANGUAGE_CODES', {
  enumerable: true,
  get: function () {
    return language_codes_1.SUPPORTED_LANGUAGE_CODES;
  },
});
Object.defineProperty(exports, 'PRIMARY_LANGUAGE_CODES', {
  enumerable: true,
  get: function () {
    return language_codes_1.PRIMARY_LANGUAGE_CODES;
  },
});
Object.defineProperty(exports, 'DEFAULT_LANGUAGE', {
  enumerable: true,
  get: function () {
    return language_codes_1.DEFAULT_LANGUAGE;
  },
});
Object.defineProperty(exports, 'normalizeLanguageCode', {
  enumerable: true,
  get: function () {
    return language_codes_1.normalizeLanguageCode;
  },
});
Object.defineProperty(exports, 'isSupportedLanguage', {
  enumerable: true,
  get: function () {
    return language_codes_1.isSupportedLanguage;
  },
});
Object.defineProperty(exports, 'isPrimaryLanguage', {
  enumerable: true,
  get: function () {
    return language_codes_1.isPrimaryLanguage;
  },
});
// Language metadata
const language_metadata_1 = require('./language-metadata');
Object.defineProperty(exports, 'LANGUAGE_METADATA', {
  enumerable: true,
  get: function () {
    return language_metadata_1.LANGUAGE_METADATA;
  },
});
Object.defineProperty(exports, 'getLanguageOptions', {
  enumerable: true,
  get: function () {
    return language_metadata_1.getLanguageOptions;
  },
});
Object.defineProperty(exports, 'getAllLanguageOptions', {
  enumerable: true,
  get: function () {
    return language_metadata_1.getAllLanguageOptions;
  },
});
// Translations
const translations_1 = require('./translations');
Object.defineProperty(exports, 'translations', {
  enumerable: true,
  get: function () {
    return translations_1.translations;
  },
});
// Localization utilities for dynamic content
const localization_utils_1 = require('./localization-utils');
Object.defineProperty(exports, 'getLocalizedString', {
  enumerable: true,
  get: function () {
    return localization_utils_1.getLocalizedString;
  },
});
Object.defineProperty(exports, 'getLocalizedEntity', {
  enumerable: true,
  get: function () {
    return localization_utils_1.getLocalizedEntity;
  },
});
Object.defineProperty(exports, 'createLocalizedString', {
  enumerable: true,
  get: function () {
    return localization_utils_1.createLocalizedString;
  },
});
// Language preference utilities
const language_preference_1 = require('./language-preference');
Object.defineProperty(exports, 'LANGUAGE_PREFERENCE_KEY', {
  enumerable: true,
  get: function () {
    return language_preference_1.LANGUAGE_PREFERENCE_KEY;
  },
});
Object.defineProperty(exports, 'SYSTEM_LANGUAGE', {
  enumerable: true,
  get: function () {
    return language_preference_1.SYSTEM_LANGUAGE;
  },
});
Object.defineProperty(exports, 'parseLanguagePreference', {
  enumerable: true,
  get: function () {
    return language_preference_1.parseLanguagePreference;
  },
});
Object.defineProperty(exports, 'getEffectiveLanguage', {
  enumerable: true,
  get: function () {
    return language_preference_1.getEffectiveLanguage;
  },
});
// Re-export individual translations for convenience
const translations_2 = require('./translations');
Object.defineProperty(exports, 'en', {
  enumerable: true,
  get: function () {
    return translations_2.en;
  },
});
Object.defineProperty(exports, 'enUS', {
  enumerable: true,
  get: function () {
    return translations_2.enUS;
  },
});
Object.defineProperty(exports, 'enGB', {
  enumerable: true,
  get: function () {
    return translations_2.enGB;
  },
});
Object.defineProperty(exports, 'zh', {
  enumerable: true,
  get: function () {
    return translations_2.zh;
  },
});
Object.defineProperty(exports, 'ja', {
  enumerable: true,
  get: function () {
    return translations_2.ja;
  },
});
Object.defineProperty(exports, 'ko', {
  enumerable: true,
  get: function () {
    return translations_2.ko;
  },
});
Object.defineProperty(exports, 'hi', {
  enumerable: true,
  get: function () {
    return translations_2.hi;
  },
});
Object.defineProperty(exports, 'es', {
  enumerable: true,
  get: function () {
    return translations_2.es;
  },
});
Object.defineProperty(exports, 'fr', {
  enumerable: true,
  get: function () {
    return translations_2.fr;
  },
});
Object.defineProperty(exports, 'de', {
  enumerable: true,
  get: function () {
    return translations_2.de;
  },
});
Object.defineProperty(exports, 'it', {
  enumerable: true,
  get: function () {
    return translations_2.it;
  },
});
Object.defineProperty(exports, 'pt', {
  enumerable: true,
  get: function () {
    return translations_2.pt;
  },
});
Object.defineProperty(exports, 'ru', {
  enumerable: true,
  get: function () {
    return translations_2.ru;
  },
});
Object.defineProperty(exports, 'pl', {
  enumerable: true,
  get: function () {
    return translations_2.pl;
  },
});
Object.defineProperty(exports, 'nl', {
  enumerable: true,
  get: function () {
    return translations_2.nl;
  },
});
Object.defineProperty(exports, 'yue', {
  enumerable: true,
  get: function () {
    return translations_2.yue;
  },
});
