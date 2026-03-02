import {
  DEFAULT_LANGUAGE,
  LANGUAGE_METADATA,
  PRIMARY_LANGUAGE_CODES,
  normalizeLanguageCode,
  type PrimaryLanguageCode,
} from '@aglit-ai/types';

export interface SeoLocaleInfo {
  languageCode: PrimaryLanguageCode;
  htmlLang: string;
  ogLocale: string;
}

const toOgLocale = (localeTag: string): string => localeTag.replace(/-/g, '_');

export function resolveSeoLocale(language?: string | null): SeoLocaleInfo {
  const languageCode = normalizeLanguageCode(language);
  const metadata = LANGUAGE_METADATA[languageCode] ?? LANGUAGE_METADATA[DEFAULT_LANGUAGE];
  return {
    languageCode,
    htmlLang: metadata.localeTag,
    ogLocale: toOgLocale(metadata.localeTag),
  };
}

export function withLanguageQueryParam(url: string, languageCode: PrimaryLanguageCode): string {
  const parsed = new URL(url);
  if (languageCode === DEFAULT_LANGUAGE) {
    parsed.searchParams.delete('lang');
  } else {
    parsed.searchParams.set('lang', languageCode);
  }
  return parsed.toString();
}

export function buildAlternateLanguageLinks(
  baseUrl: string
): Array<{ hrefLang: string; href: string }> {
  return PRIMARY_LANGUAGE_CODES.map(code => ({
    hrefLang: code,
    href: withLanguageQueryParam(baseUrl, code),
  }));
}

export function buildOgAlternateLocales(currentLanguage: PrimaryLanguageCode): string[] {
  return PRIMARY_LANGUAGE_CODES.filter(code => code !== currentLanguage).map(code => {
    const metadata = LANGUAGE_METADATA[code] ?? LANGUAGE_METADATA[DEFAULT_LANGUAGE];
    return toOgLocale(metadata.localeTag);
  });
}
