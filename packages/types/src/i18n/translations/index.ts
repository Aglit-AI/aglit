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
import { manualLocalizationAgentsUiBatch5 } from './manual-localization-agents-ui-batch5';
import { manualLocalizationAgentsUiBatch6 } from './manual-localization-agents-ui-batch6';
import { manualLocalizationAgentsUiBatch7 } from './manual-localization-agents-ui-batch7';
import { manualLocalizationAgentsUiBatch8 } from './manual-localization-agents-ui-batch8';
import { manualLocalizationAgentsUiBatch9 } from './manual-localization-agents-ui-batch9';
import { manualLocalizationCommonTouchId } from './manual-localization-common-touch-id';
import { manualLocalizationCommonUiBatch1 } from './manual-localization-common-ui-batch1';
import { manualLocalizationHomeUiBatch1 } from './manual-localization-home-ui-batch1';
import { manualLocalizationAdditions } from './manual-localization-additions';
import { manualLocalizationSetupWizardBatch1 } from './manual-localization-setup-wizard-batch1';
import { manualLocalizationSettingsUiBatch1 } from './manual-localization-settings-ui-batch1';
import { manualLocalizationToolRequestUiBatch1 } from './manual-localization-tool-request-ui-batch1';
import { manualLocalizationToolPreviewsBatch1 } from './manual-localization-tool-previews-batch1';
import { manualLocalizationChatVoiceBatch1 } from './manual-localization-chat-voice-batch1';
import { manualLocalizationChatAutopilotBatch1 } from './manual-localization-chat-autopilot-batch1';
import { manualLocalizationChatMirroringBatch1 } from './manual-localization-chat-mirroring-batch1';
import { manualLocalizationChatDialogErrorsBatch1 } from './manual-localization-chat-dialog-errors-batch1';
import { manualLocalizationChatTimelineBatch1 } from './manual-localization-chat-timeline-batch1';
import { manualLocalizationChatDialogsBatch2 } from './manual-localization-chat-dialogs-batch2';
import { manualLocalizationLiveStreamUiBatch1 } from './manual-localization-live-stream-ui-batch1';
import { manualLocalizationLiveStreamUiBatch2 } from './manual-localization-live-stream-ui-batch2';
import { manualLocalizationLiveStreamUiBatch3 } from './manual-localization-live-stream-ui-batch3';
import { manualLocalizationSessionHistory } from './manual-localization-session-history';
import { manualLocalizationSchemaEditor } from './manual-localization-schema-editor';
import { manualLocalizationTaskUiBatch1 } from './manual-localization-task-ui-batch1';
import { manualLocalizationToolsSampleUtterances } from './manual-localization-tools-sample-utterances';
import { manualLocalizationToolsTouchId } from './manual-localization-tools-touch-id';
import { manualLocalizationToolsUi } from './manual-localization-tools-ui';
import { manualLocalizationToolsUiBatch2 } from './manual-localization-tools-ui-batch2';
import { manualLocalizationProfilesFields } from './manual-localization-profiles-fields';
import { manualLocalizationWidgetsManagementBatch1 } from './manual-localization-widgets-management-batch1';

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
  const agentsUiBatch5Additions =
    manualLocalizationAgentsUiBatch5[language as keyof typeof manualLocalizationAgentsUiBatch5];
  const agentsUiBatch6Additions =
    manualLocalizationAgentsUiBatch6[language as keyof typeof manualLocalizationAgentsUiBatch6];
  const agentsUiBatch7Additions =
    manualLocalizationAgentsUiBatch7[language as keyof typeof manualLocalizationAgentsUiBatch7];
  const agentsUiBatch8Additions =
    manualLocalizationAgentsUiBatch8[language as keyof typeof manualLocalizationAgentsUiBatch8];
  const agentsUiBatch9Additions =
    manualLocalizationAgentsUiBatch9[language as keyof typeof manualLocalizationAgentsUiBatch9];
  const commonUiBatch1Additions =
    manualLocalizationCommonUiBatch1[language as keyof typeof manualLocalizationCommonUiBatch1];
  const homeUiBatch1Additions =
    manualLocalizationHomeUiBatch1[language as keyof typeof manualLocalizationHomeUiBatch1];
  const setupWizardBatch1Additions =
    manualLocalizationSetupWizardBatch1[
      language as keyof typeof manualLocalizationSetupWizardBatch1
    ];
  const settingsUiBatch1Additions =
    manualLocalizationSettingsUiBatch1[language as keyof typeof manualLocalizationSettingsUiBatch1];
  const toolRequestUiBatch1Additions =
    manualLocalizationToolRequestUiBatch1[
      language as keyof typeof manualLocalizationToolRequestUiBatch1
    ];
  const toolPreviewsBatch1Additions =
    manualLocalizationToolPreviewsBatch1[
      language as keyof typeof manualLocalizationToolPreviewsBatch1
    ];
  const chatVoiceBatch1Additions =
    manualLocalizationChatVoiceBatch1[language as keyof typeof manualLocalizationChatVoiceBatch1];
  const chatAutopilotBatch1Additions =
    manualLocalizationChatAutopilotBatch1[
      language as keyof typeof manualLocalizationChatAutopilotBatch1
    ];
  const chatMirroringBatch1Additions =
    manualLocalizationChatMirroringBatch1[
      language as keyof typeof manualLocalizationChatMirroringBatch1
    ];
  const chatTimelineBatch1Additions =
    manualLocalizationChatTimelineBatch1[
      language as keyof typeof manualLocalizationChatTimelineBatch1
    ];
  const chatDialogErrorsBatch1Additions =
    manualLocalizationChatDialogErrorsBatch1[
      language as keyof typeof manualLocalizationChatDialogErrorsBatch1
    ];
  const chatDialogsBatch2Additions =
    manualLocalizationChatDialogsBatch2[
      language as keyof typeof manualLocalizationChatDialogsBatch2
    ];
  const liveStreamUiBatch1Additions =
    manualLocalizationLiveStreamUiBatch1[
      language as keyof typeof manualLocalizationLiveStreamUiBatch1
    ];
  const liveStreamUiBatch2Additions =
    manualLocalizationLiveStreamUiBatch2[
      language as keyof typeof manualLocalizationLiveStreamUiBatch2
    ];
  const liveStreamUiBatch3Additions =
    manualLocalizationLiveStreamUiBatch3[
      language as keyof typeof manualLocalizationLiveStreamUiBatch3
    ];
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
  const widgetsManagementBatch1Additions =
    manualLocalizationWidgetsManagementBatch1[
      language as keyof typeof manualLocalizationWidgetsManagementBatch1
    ];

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
  if (agentsUiBatch5Additions) {
    mergedTranslation = deepMerge(mergedTranslation, agentsUiBatch5Additions.translation);
  }
  if (agentsUiBatch6Additions) {
    mergedTranslation = deepMerge(mergedTranslation, agentsUiBatch6Additions.translation);
  }
  if (agentsUiBatch7Additions) {
    mergedTranslation = deepMerge(mergedTranslation, agentsUiBatch7Additions.translation);
  }
  if (agentsUiBatch8Additions) {
    mergedTranslation = deepMerge(mergedTranslation, agentsUiBatch8Additions.translation);
  }
  if (agentsUiBatch9Additions) {
    mergedTranslation = deepMerge(mergedTranslation, agentsUiBatch9Additions.translation);
  }
  if (commonUiBatch1Additions) {
    mergedTranslation = deepMerge(mergedTranslation, commonUiBatch1Additions.translation);
  }
  if (homeUiBatch1Additions) {
    mergedTranslation = deepMerge(mergedTranslation, homeUiBatch1Additions.translation);
  }
  if (setupWizardBatch1Additions) {
    mergedTranslation = deepMerge(mergedTranslation, setupWizardBatch1Additions.translation);
  }
  if (settingsUiBatch1Additions) {
    mergedTranslation = deepMerge(mergedTranslation, settingsUiBatch1Additions.translation);
  }
  if (toolRequestUiBatch1Additions) {
    mergedTranslation = deepMerge(mergedTranslation, toolRequestUiBatch1Additions.translation);
  }
  if (toolPreviewsBatch1Additions) {
    mergedTranslation = deepMerge(mergedTranslation, toolPreviewsBatch1Additions.translation);
  }
  if (chatVoiceBatch1Additions) {
    mergedTranslation = deepMerge(mergedTranslation, chatVoiceBatch1Additions.translation);
  }
  if (chatAutopilotBatch1Additions) {
    mergedTranslation = deepMerge(mergedTranslation, chatAutopilotBatch1Additions.translation);
  }
  if (chatMirroringBatch1Additions) {
    mergedTranslation = deepMerge(mergedTranslation, chatMirroringBatch1Additions.translation);
  }
  if (chatTimelineBatch1Additions) {
    mergedTranslation = deepMerge(mergedTranslation, chatTimelineBatch1Additions.translation);
  }
  if (chatDialogErrorsBatch1Additions) {
    mergedTranslation = deepMerge(mergedTranslation, chatDialogErrorsBatch1Additions.translation);
  }
  if (chatDialogsBatch2Additions) {
    mergedTranslation = deepMerge(mergedTranslation, chatDialogsBatch2Additions.translation);
  }
  if (liveStreamUiBatch1Additions) {
    mergedTranslation = deepMerge(mergedTranslation, liveStreamUiBatch1Additions.translation);
  }
  if (liveStreamUiBatch2Additions) {
    mergedTranslation = deepMerge(mergedTranslation, liveStreamUiBatch2Additions.translation);
  }
  if (liveStreamUiBatch3Additions) {
    mergedTranslation = deepMerge(mergedTranslation, liveStreamUiBatch3Additions.translation);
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
  if (widgetsManagementBatch1Additions) {
    mergedTranslation = deepMerge(mergedTranslation, widgetsManagementBatch1Additions.translation);
  }

  if (
    !additions &&
    !aglitsUiBatch1Additions &&
    !agentsUiBatch1Additions &&
    !agentsUiBatch2Additions &&
    !agentsUiBatch3Additions &&
    !agentsUiBatch4Additions &&
    !agentsUiBatch5Additions &&
    !agentsUiBatch6Additions &&
    !agentsUiBatch7Additions &&
    !agentsUiBatch8Additions &&
    !agentsUiBatch9Additions &&
    !commonUiBatch1Additions &&
    !homeUiBatch1Additions &&
    !setupWizardBatch1Additions &&
    !settingsUiBatch1Additions &&
    !toolRequestUiBatch1Additions &&
    !toolPreviewsBatch1Additions &&
    !chatVoiceBatch1Additions &&
    !chatAutopilotBatch1Additions &&
    !chatMirroringBatch1Additions &&
    !chatTimelineBatch1Additions &&
    !chatDialogErrorsBatch1Additions &&
    !chatDialogsBatch2Additions &&
    !liveStreamUiBatch1Additions &&
    !liveStreamUiBatch2Additions &&
    !liveStreamUiBatch3Additions &&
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
const englishTranslations = applyManualAdditions('en', en);

function withEnglishFallback<T extends { translation: Record<string, unknown> }>(resource: T): T {
  return {
    ...resource,
    translation: deepMerge(englishTranslations.translation, resource.translation),
  };
}

export const translations = {
  en: englishTranslations,
  'en-us': applyManualAdditions('en-us', withEnglishFallback(enUS)),
  'en-gb': applyManualAdditions('en-gb', withEnglishFallback(enGB)),
  zh: applyManualAdditions('zh', withEnglishFallback(zh)),
  ja: applyManualAdditions('ja', withEnglishFallback(ja)),
  ko: applyManualAdditions('ko', withEnglishFallback(ko)),
  hi: applyManualAdditions('hi', withEnglishFallback(hi)),
  es: applyManualAdditions('es', withEnglishFallback(es)),
  fr: applyManualAdditions('fr', withEnglishFallback(fr)),
  de: applyManualAdditions('de', withEnglishFallback(de)),
  it: applyManualAdditions('it', withEnglishFallback(it)),
  pt: applyManualAdditions('pt', withEnglishFallback(pt)),
  ru: applyManualAdditions('ru', withEnglishFallback(ru)),
  pl: applyManualAdditions('pl', withEnglishFallback(pl)),
  nl: applyManualAdditions('nl', withEnglishFallback(nl)),
  yue: applyManualAdditions('yue', withEnglishFallback(yue)),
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
