import type { ReactNode } from 'react';

import { translations } from '@aglit-ai/types';

const EN_TRANSLATIONS = translations.en.translation as Record<string, any>;

const resolveTranslation = (key: string): string | undefined => {
  if (!key) {
    return undefined;
  }
  const segments = key.split('.');
  let current: any = EN_TRANSLATIONS;
  for (const segment of segments) {
    if (!current || typeof current !== 'object') {
      return undefined;
    }
    current = current[segment];
  }
  return typeof current === 'string' ? current : undefined;
};

const interpolate = (value: string, options?: Record<string, any>): string => {
  if (!options) {
    return value;
  }
  return value.replace(/\{\{\s*([\w.-]+)\s*\}\}/g, (_match, key) => {
    const replacement = options[key];
    if (replacement === undefined || replacement === null) {
      return '';
    }
    return String(replacement);
  });
};

const translate = (key: string, options?: Record<string, any>): string => {
  const count = options?.count;
  if (typeof count === 'number') {
    if (count === 1) {
      const singular = resolveTranslation(`${key}_one`);
      if (singular) {
        return interpolate(singular, options);
      }
    } else {
      const plural = resolveTranslation(`${key}_other`);
      if (plural) {
        return interpolate(plural, options);
      }
    }
  }

  const resolved = resolveTranslation(key);
  if (resolved) {
    return interpolate(resolved, options);
  }
  if (options?.defaultValue) {
    return interpolate(String(options.defaultValue), options);
  }
  return key;
};

export const useTranslation = () => ({
  t: (key: string, options?: Record<string, any>) => translate(key, options),
  i18n: {
    language: 'en',
    changeLanguage: async () => undefined,
  },
});

export const initReactI18next = {
  type: '3rdParty',
  init: () => undefined,
};

export const Trans = ({
  i18nKey,
  values,
  children,
}: {
  i18nKey?: string;
  values?: Record<string, any>;
  children?: ReactNode;
}) => {
  if (i18nKey) {
    return translate(i18nKey, values);
  }
  return children ?? null;
};

export const withTranslation = () => (Component: any) => Component;
