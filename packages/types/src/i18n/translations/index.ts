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
import { manualLocalizationAglitsUiBatch1 } from './manual-localization-aglits-ui-batch1';
import { manualLocalizationAgentsUiBatch1 } from './manual-localization-agents-ui-batch1';
import { manualLocalizationAgentsUiBatch2 } from './manual-localization-agents-ui-batch2';
import { manualLocalizationAgentsUiBatch3 } from './manual-localization-agents-ui-batch3';
import { manualLocalizationAgentsUiBatch4 } from './manual-localization-agents-ui-batch4';
import { manualLocalizationCommonTouchId } from './manual-localization-common-touch-id';
import { manualLocalizationAdditions } from './manual-localization-additions';
import { manualLocalizationSessionHistory } from './manual-localization-session-history';
import { manualLocalizationSchemaEditor } from './manual-localization-schema-editor';
import { manualLocalizationTaskUiBatch1 } from './manual-localization-task-ui-batch1';
import { manualLocalizationToolsSampleUtterances } from './manual-localization-tools-sample-utterances';
import { manualLocalizationToolsTouchId } from './manual-localization-tools-touch-id';
import { manualLocalizationToolsUi } from './manual-localization-tools-ui';
import { manualLocalizationToolsUiBatch2 } from './manual-localization-tools-ui-batch2';
import { manualLocalizationProfilesFields } from './manual-localization-profiles-fields';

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
  const aglitsUiBatch1Additions =
    manualLocalizationAglitsUiBatch1[language as keyof typeof manualLocalizationAglitsUiBatch1];
  const agentsUiBatch1Additions =
    manualLocalizationAgentsUiBatch1[language as keyof typeof manualLocalizationAgentsUiBatch1];
  const agentsUiBatch2Additions =
    manualLocalizationAgentsUiBatch2[language as keyof typeof manualLocalizationAgentsUiBatch2];
  const agentsUiBatch3Additions =
    manualLocalizationAgentsUiBatch3[language as keyof typeof manualLocalizationAgentsUiBatch3];
  const agentsUiBatch4Additions =
    manualLocalizationAgentsUiBatch4[language as keyof typeof manualLocalizationAgentsUiBatch4];
  const commonTouchIdAdditions =
    manualLocalizationCommonTouchId[language as keyof typeof manualLocalizationCommonTouchId];
  const localizationPassAdditions =
    manualLocalizationAdditions[language as keyof typeof manualLocalizationAdditions];
  const sessionHistoryAdditions =
    manualLocalizationSessionHistory[language as keyof typeof manualLocalizationSessionHistory];
  const schemaEditorAdditions =
    manualLocalizationSchemaEditor[language as keyof typeof manualLocalizationSchemaEditor];
  const taskUiBatch1Additions =
    manualLocalizationTaskUiBatch1[language as keyof typeof manualLocalizationTaskUiBatch1];
  const toolsSampleUtterancesAdditions =
    manualLocalizationToolsSampleUtterances[
      language as keyof typeof manualLocalizationToolsSampleUtterances
    ];
  const toolsTouchIdAdditions =
    manualLocalizationToolsTouchId[language as keyof typeof manualLocalizationToolsTouchId];
  const toolsUiAdditions =
    manualLocalizationToolsUi[language as keyof typeof manualLocalizationToolsUi];
  const toolsUiBatch2Additions =
    manualLocalizationToolsUiBatch2[language as keyof typeof manualLocalizationToolsUiBatch2];
  const profilesFieldsAdditions =
    manualLocalizationProfilesFields[language as keyof typeof manualLocalizationProfilesFields];

  let mergedTranslation = resource.translation;
  if (aglitsUiBatch1Additions) {
    mergedTranslation = deepMerge(mergedTranslation, aglitsUiBatch1Additions.translation);
  }
  if (agentsUiBatch1Additions) {
    mergedTranslation = deepMerge(mergedTranslation, agentsUiBatch1Additions.translation);
  }
  if (agentsUiBatch2Additions) {
    mergedTranslation = deepMerge(mergedTranslation, agentsUiBatch2Additions.translation);
  }
  if (agentsUiBatch3Additions) {
    mergedTranslation = deepMerge(mergedTranslation, agentsUiBatch3Additions.translation);
  }
  if (agentsUiBatch4Additions) {
    mergedTranslation = deepMerge(mergedTranslation, agentsUiBatch4Additions.translation);
  }
  if (commonTouchIdAdditions) {
    mergedTranslation = deepMerge(mergedTranslation, commonTouchIdAdditions.translation);
  }
  if (additions) {
    mergedTranslation = deepMerge(mergedTranslation, additions.translation);
  }
  if (localizationPassAdditions) {
    mergedTranslation = deepMerge(mergedTranslation, localizationPassAdditions.translation);
  }
  if (sessionHistoryAdditions) {
    mergedTranslation = deepMerge(mergedTranslation, sessionHistoryAdditions.translation);
  }
  if (schemaEditorAdditions) {
    mergedTranslation = deepMerge(mergedTranslation, schemaEditorAdditions.translation);
  }
  if (taskUiBatch1Additions) {
    mergedTranslation = deepMerge(mergedTranslation, taskUiBatch1Additions.translation);
  }
  if (toolsSampleUtterancesAdditions) {
    mergedTranslation = deepMerge(mergedTranslation, toolsSampleUtterancesAdditions.translation);
  }
  if (toolsTouchIdAdditions) {
    mergedTranslation = deepMerge(mergedTranslation, toolsTouchIdAdditions.translation);
  }
  if (toolsUiAdditions) {
    mergedTranslation = deepMerge(mergedTranslation, toolsUiAdditions.translation);
  }
  if (toolsUiBatch2Additions) {
    mergedTranslation = deepMerge(mergedTranslation, toolsUiBatch2Additions.translation);
  }
  if (profilesFieldsAdditions) {
    mergedTranslation = deepMerge(mergedTranslation, profilesFieldsAdditions.translation);
  }

  if (
    !additions &&
    !aglitsUiBatch1Additions &&
    !agentsUiBatch1Additions &&
    !agentsUiBatch2Additions &&
    !agentsUiBatch3Additions &&
    !agentsUiBatch4Additions &&
    !commonTouchIdAdditions &&
    !localizationPassAdditions &&
    !sessionHistoryAdditions &&
    !schemaEditorAdditions &&
    !taskUiBatch1Additions &&
    !toolsSampleUtterancesAdditions &&
    !toolsTouchIdAdditions &&
    !toolsUiAdditions &&
    !toolsUiBatch2Additions &&
    !profilesFieldsAdditions
  ) {
    return resource;
  }

  return { ...resource, translation: mergedTranslation };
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
