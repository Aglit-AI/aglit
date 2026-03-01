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
import { manualAdditions } from './manual-additions';

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function deepMerge<T extends Record<string, unknown>>(
  base: T,
  override: Record<string, unknown> | undefined
): T {
  if (!override) {
    return base;
  }

  const output: Record<string, unknown> = { ...base };
  for (const [key, overrideValue] of Object.entries(override)) {
    const baseValue = output[key];
    if (isPlainObject(baseValue) && isPlainObject(overrideValue)) {
      output[key] = deepMerge(baseValue, overrideValue);
    } else {
      output[key] = overrideValue;
    }
  }
  return output as T;
}

function applyManualAdditions<T extends { translation: Record<string, unknown> }>(
  language: keyof typeof manualAdditions | string,
  resource: T
): T {
  const additions = manualAdditions[language as keyof typeof manualAdditions];
  if (!additions) {
    return resource;
  }

  return {
    ...resource,
    translation: deepMerge(resource.translation, additions.translation),
  };
}

/**
 * All translations organized by language code
 * Ready for use with i18next resources configuration
 */
export const translations = {
  en: applyManualAdditions('en', en),
  'en-us': applyManualAdditions('en-us', enUS),
  'en-gb': applyManualAdditions('en-gb', enGB),
  zh: applyManualAdditions('zh', zh),
  ja: applyManualAdditions('ja', ja),
  ko: applyManualAdditions('ko', ko),
  hi: applyManualAdditions('hi', hi),
  es: applyManualAdditions('es', es),
  fr: applyManualAdditions('fr', fr),
  de: applyManualAdditions('de', de),
  it: applyManualAdditions('it', it),
  pt: applyManualAdditions('pt', pt),
  ru: applyManualAdditions('ru', ru),
  pl: applyManualAdditions('pl', pl),
  nl: applyManualAdditions('nl', nl),
  yue: applyManualAdditions('yue', yue),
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

// Type utility to flatten nested object keys into dot-notation paths
type FlattenKeys<T, Prefix extends string = ''> = T extends object
  ? {
      [K in keyof T]: K extends string
        ? T[K] extends object
          ? T[K] extends Array<any>
            ? `${Prefix}${K}`
            : FlattenKeys<T[K], `${Prefix}${K}.`>
          : `${Prefix}${K}`
        : never;
    }[keyof T]
  : never;

// Type for all valid translation key paths (e.g., "common.action.save")
type TranslationKeyCompatOverrides =
  | 'agents.searchPlaceholder'
  | 'agents.noResultsTitle'
  | 'agents.noResultsDescription'
  | 'agents.selectAgent'
  | 'agents.chooseFromList'
  | 'agents.agentNotFound'
  | 'agents.selectedAgentLoadError'
  | 'agents.clone.modalTitle'
  | 'agents.clone.modalDescription'
  | 'agents.clone.modalAction'
  | 'home.builderFallback.agent'
  | 'home.builderFallback.task'
  | 'home.builderFallback.tool'
  | 'home.tasks.title'
  | 'home.tasks.untitledTask'
  | 'home.tasks.launchTask'
  | 'home.tasks.launching'
  | 'home.tasks.launchedToast'
  | 'home.tasks.launchFailedToast'
  | 'home.anywhereAccess.downloadAndroidApp'
  | 'home.anywhereAccess.or'
  | 'home.wakeWordSummonHint'
  | 'webApp.store.seo.siteName'
  | 'webApp.store.seo.title'
  | 'webApp.store.seo.description'
  | 'webApp.store.seo.keywords'
  | 'webApp.store.seo.agentDetailsTitle'
  | 'webApp.store.seo.agentDetailsDescription'
  | 'webApp.store.seo.ogImageAlt'
  | 'webApp.store.landing.title'
  | 'webApp.store.landing.subtitle'
  | 'webApp.store.landing.learnMore';

export type TranslationKey =
  | FlattenKeys<TranslationKeys['translation']>
  | TranslationKeyCompatOverrides;

// Helper type to get the value type at a nested path
type GetNestedValue<T, K extends string> = K extends `${infer First}.${infer Rest}`
  ? First extends keyof T
    ? GetNestedValue<T[First], Rest>
    : never
  : K extends keyof T
    ? T[K]
    : never;

// Type for getting the translation value at a specific key path
export type TranslationValue<K extends TranslationKey> = GetNestedValue<
  TranslationKeys['translation'],
  K
>;
