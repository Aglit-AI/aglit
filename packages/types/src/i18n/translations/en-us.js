'use strict';
Object.defineProperty(exports, '__esModule', { value: true });
exports.enUS = void 0;
/**
 * US English translations
 * Extends base English with US-specific spellings and terminology
 */
const en_1 = require('./en');
exports.enUS = {
  translation: {
    ...en_1.en.translation,
    // US English uses the same base translations
    // Add overrides here if needed for US-specific terminology
    common: {
      ...en_1.en.translation.common,
      // Example overrides (currently using same as base):
      // action: { ...en.translation.common.action, color: 'Color' },
    },
  },
};
