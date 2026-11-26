import { normalizeLanguageCode, translations, type PrimaryLanguageCode } from '@aglit-ai/types';

const webModelLabels: Record<PrimaryLanguageCode, Pick<typeof translations.en.translation.settings, 'chatAi' | 'visionAi'>> = {
  en: { chatAi: 'Chat SI (Super Intelligence)', visionAi: 'Vision SI' },
  zh: { chatAi: '聊天 SI（超级智能）', visionAi: '视觉 SI' },
  ja: { chatAi: 'チャット SI（超知能）', visionAi: '画像認識 SI' },
  ko: { chatAi: '채팅 SI(초지능)', visionAi: '시각 인식 SI' },
  hi: { chatAi: 'चैट SI (सुपर इंटेलिजेंस)', visionAi: 'दृश्य पहचान SI' },
  es: { chatAi: 'SI (superinteligencia) para chat', visionAi: 'SI para visión' },
  fr: { chatAi: 'SI (superintelligence) pour la conversation', visionAi: 'SI pour la vision' },
  de: { chatAi: 'SI (Superintelligenz) für Chats', visionAi: 'SI für Bilderkennung' },
  it: { chatAi: 'SI (superintelligenza) per la chat', visionAi: 'SI per la visione' },
  pt: { chatAi: 'SI (superinteligência) para chat', visionAi: 'SI para visão' },
  ru: { chatAi: 'SI (сверхинтеллект) для чата', visionAi: 'SI для распознавания изображений' },
  pl: { chatAi: 'SI (superinteligencja) do czatu', visionAi: 'SI do analizy obrazu' },
  nl: { chatAi: 'SI (superintelligentie) voor chat', visionAi: 'SI voor beeldherkenning' },
  yue: { chatAi: '對話 SI（超級智能）', visionAi: '視覺 SI' },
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
