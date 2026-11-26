import { normalizeLanguageCode, translations, type PrimaryLanguageCode } from '@aglit-ai/types';

const webModelLabels: Record<PrimaryLanguageCode, Pick<typeof translations.en.translation.settings, 'chatAi' | 'visionAi'>> = {
  en: { chatAi: 'Chat SI', visionAi: 'Vision SI' },
  zh: { chatAi: '聊天 SI', visionAi: '视觉 SI' },
  ja: { chatAi: 'チャット SI', visionAi: '画像認識 SI' },
  ko: { chatAi: '채팅 SI', visionAi: '시각 인식 SI' },
  hi: { chatAi: 'चैट SI', visionAi: 'दृश्य पहचान SI' },
  es: { chatAi: 'SI para chat', visionAi: 'SI para visión' },
  fr: { chatAi: 'SI pour la conversation', visionAi: 'SI pour la vision' },
  de: { chatAi: 'SI für Chats', visionAi: 'SI für Bilderkennung' },
  it: { chatAi: 'SI per la chat', visionAi: 'SI per la visione' },
  pt: { chatAi: 'SI para chat', visionAi: 'SI para visão' },
  ru: { chatAi: 'SI для чата', visionAi: 'SI для распознавания изображений' },
  pl: { chatAi: 'SI do czatu', visionAi: 'SI do analizy obrazu' },
  nl: { chatAi: 'SI voor chat', visionAi: 'SI voor beeldherkenning' },
  yue: { chatAi: '對話 SI', visionAi: '視覺 SI' },
};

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
