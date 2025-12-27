/**
 * US English translations
 * Extends base English with US-specific spellings and terminology
 */
import { en } from './en';

export const enUS = {
  translation: {
    ...en.translation,
    // US English uses the same base translations
    // Add overrides here if needed for US-specific terminology
    common: {
      ...en.translation.common,
      // Example overrides (currently using same as base):
      // action: { ...en.translation.common.action, color: 'Color' },
    },
  },
};
