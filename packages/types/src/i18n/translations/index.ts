/**
 * Centralized translations for all supported languages
 * Import and use these translations with react-i18next
 */

import { en } from './en';
import { enUS } from './en-us';
import { enGB } from './en-gb';
import { zh } from './zh';
import { ja } from './ja';
import { ko } from './ko';
import { hi } from './hi';
import { es } from './es';
import { fr } from './fr';
import { de } from './de';
import { it } from './it';
import { pt } from './pt';
import { ru } from './ru';
import { pl } from './pl';
import { nl } from './nl';
import { yue } from './yue';

/**
 * All translations organized by language code
 * Ready for use with i18next resources configuration
 */
export const translations = {
  en,
  'en-us': enUS,
  'en-gb': enGB,
  zh,
  ja,
  ko,
  hi,
  es,
  fr,
  de,
  it,
  pt,
  ru,
  pl,
  nl,
  yue,
} as const;

// Re-export individual translations for direct imports
export { en } from './en';
export { enUS } from './en-us';
export { enGB } from './en-gb';
export { zh } from './zh';
export { ja } from './ja';
export { ko } from './ko';
export { hi } from './hi';
export { es } from './es';
export { fr } from './fr';
export { de } from './de';
export { it } from './it';
export { pt } from './pt';
export { ru } from './ru';
export { pl } from './pl';
export { nl } from './nl';
export { yue } from './yue';

// Type for translation keys (based on English as the source)
export type TranslationKeys = typeof en;
