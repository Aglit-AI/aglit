import { normalizeLanguageCode, translations } from '@aglit-ai/types';

import { webModelLabels } from './web-model-labels';

export const webTranslations = Object.fromEntries(
  Object.entries(translations).map(([language, resource]) => [language, {
    ...resource,
    translation: {
      ...resource.translation,
      settings: {
        ...('settings' in resource.translation ? resource.translation.settings : {}),
        ...webModelLabels[normalizeLanguageCode(language)],
      },
    },
  }]),
);
