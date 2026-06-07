const i18n = {
  language: 'en',
  changeLanguage: jest.fn(async (language: string) => {
    i18n.language = language;
    return i18n;
  }),
  t: jest.fn((key: string) => key),
  use: jest.fn(() => i18n),
  init: jest.fn(async () => i18n),
};

const translate = jest.fn((key: string) => key);

export const setLanguagePreference = jest.fn();
export const getLanguagePreference = jest.fn(() => 'system');
export const getSystemLanguage = jest.fn(() => 'en');
export const useTypedTranslation = jest.fn(() => ({
  t: translate,
  i18n,
}));
export type TypedTFunction = (key: string, options?: Record<string, unknown>) => string;

export default i18n;
