import { normalizeLanguageCode, translations, type PrimaryLanguageCode } from '@aglit-ai/types';

const webModelLabels: Record<PrimaryLanguageCode, Pick<typeof translations.en.translation.settings, 'chatAi'>> = {
  en: { chatAi: 'Chat SI' },
  zh: { chatAi: '聊天 SI' },
  ja: { chatAi: 'チャット SI' },
  ko: { chatAi: '채팅 SI' },
  hi: { chatAi: 'चैट SI' },
  es: { chatAi: 'SI para chat' },
  fr: { chatAi: 'SI pour la conversation' },
  de: { chatAi: 'SI für Chats' },
  it: { chatAi: 'SI per la chat' },
  pt: { chatAi: 'SI para chat' },
  ru: { chatAi: 'SI для чата' },
  pl: { chatAi: 'SI do czatu' },
  nl: { chatAi: 'SI voor chat' },
  yue: { chatAi: '對話 SI' },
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
