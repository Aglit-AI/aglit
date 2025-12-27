/**
 * British English translations
 * Extends base English with UK-specific spellings and terminology
 */
import { en } from './en';

export const enGB = {
  translation: {
    ...en.translation,
    // British English uses the same base translations
    // Add overrides here if needed for UK-specific terminology
    common: {
      ...en.translation.common,
      // Example overrides for British spelling:
      // action: { ...en.translation.common.action, color: 'Colour' },
    },
  },
};
