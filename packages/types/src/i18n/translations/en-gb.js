'use strict';
Object.defineProperty(exports, '__esModule', { value: true });
exports.enGB = void 0;
/**
 * British English translations
 * Extends base English with UK-specific spellings and terminology
 */
const en_1 = require('./en');
exports.enGB = {
  translation: {
    ...en_1.en.translation,
    // British English uses the same base translations
    // Add overrides here if needed for UK-specific terminology
    common: {
      ...en_1.en.translation.common,
      // Example overrides for British spelling:
      // action: { ...en.translation.common.action, color: 'Colour' },
    },
  },
};
