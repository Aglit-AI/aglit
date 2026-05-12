import { useEffect } from 'react';

type JsonLdValue = Record<string, unknown> | Array<Record<string, unknown>>;

type SeoHeadProps = {
  title: string;
  description?: string;
  canonicalUrl?: string;
  alternateLinks?: Array<{ hrefLang: string; href: string }>;
  keywords?: string;
  robots?: string;
  ogType?: string;
  siteName?: string;
  locale?: string;
  ogLocale?: string;
  ogAlternateLocales?: string[];
  ogImage?: string;
  ogImageAlt?: string;
  twitterCard?: string;
  twitterSite?: string;
  structuredData?: JsonLdValue;
  iconHref?: string;
  appleTouchIconHref?: string;
};

const STRUCTURED_DATA_SCRIPT_ID = 'aglit-seo-structured-data';
const MANAGED_ALTERNATE_LINK_ATTR = 'data-aglit-seo-alternate';
const MANAGED_OG_ALT_LOCALE_ATTR = 'data-aglit-seo-og-locale-alt';

const upsertMetaByName = (name: string, content?: string) => {
  if (typeof document === 'undefined') {
    return;
  }

  let tag = document.head.querySelector<HTMLMetaElement>(`meta[name="${name}"]`);
  if (!content) {
    tag?.remove();
    return;
  }

  if (!tag) {
    tag = document.createElement('meta');
    tag.setAttribute('name', name);
    document.head.appendChild(tag);
  }
  tag.setAttribute('content', content);
};

const upsertMetaByProperty = (property: string, content?: string) => {
  if (typeof document === 'undefined') {
    return;
  }

  let tag = document.head.querySelector<HTMLMetaElement>(`meta[property="${property}"]`);
  if (!content) {
    tag?.remove();
    return;
  }

  if (!tag) {
    tag = document.createElement('meta');
    tag.setAttribute('property', property);
    document.head.appendChild(tag);
  }
  tag.setAttribute('content', content);
};

const upsertCanonicalLink = (href?: string) => {
  if (typeof document === 'undefined') {
    return;
  }

  let link = document.head.querySelector<HTMLLinkElement>('link[rel="canonical"]');
  if (!href) {
    link?.remove();
    return;
  }

  if (!link) {
    link = document.createElement('link');
    link.setAttribute('rel', 'canonical');
    document.head.appendChild(link);
  }
  link.setAttribute('href', href);
};

const upsertLinkByRel = (rel: string, href?: string) => {
  if (typeof document === 'undefined') {
    return;
  }

  let link = document.head.querySelector<HTMLLinkElement>(`link[rel="${rel}"]`);
  if (!href) {
    link?.remove();
    return;
  }

  if (!link) {
    link = document.createElement('link');
    link.setAttribute('rel', rel);
    document.head.appendChild(link);
  }
  link.setAttribute('href', href);
};

const upsertHtmlLang = (lang?: string) => {
  if (typeof document === 'undefined') {
    return;
  }
  if (!lang) {
    return;
  }
  document.documentElement.setAttribute('lang', lang);
};

const upsertAlternateLinks = (links?: Array<{ hrefLang: string; href: string }>) => {
  if (typeof document === 'undefined') {
    return;
  }

  const existing = document.head.querySelectorAll<HTMLLinkElement>(
    `link[rel="alternate"][${MANAGED_ALTERNATE_LINK_ATTR}="true"]`
  );
  existing.forEach(link => link.remove());

  if (!links || links.length === 0) {
    return;
  }

  links.forEach(({ hrefLang, href }) => {
    const link = document.createElement('link');
    link.setAttribute('rel', 'alternate');
    link.setAttribute('hreflang', hrefLang);
    link.setAttribute('href', href);
    link.setAttribute(MANAGED_ALTERNATE_LINK_ATTR, 'true');
    document.head.appendChild(link);
  });
};

const upsertOgAlternateLocales = (locales?: string[]) => {
  if (typeof document === 'undefined') {
    return;
  }

  const existing = document.head.querySelectorAll<HTMLMetaElement>(
    `meta[property="og:locale:alternate"][${MANAGED_OG_ALT_LOCALE_ATTR}="true"]`
  );
  existing.forEach(tag => tag.remove());

  if (!locales || locales.length === 0) {
    return;
  }

  locales.forEach(locale => {
    const tag = document.createElement('meta');
    tag.setAttribute('property', 'og:locale:alternate');
    tag.setAttribute('content', locale);
    tag.setAttribute(MANAGED_OG_ALT_LOCALE_ATTR, 'true');
    document.head.appendChild(tag);
  });
};

const upsertStructuredData = (structuredData?: JsonLdValue) => {
  if (typeof document === 'undefined') {
    return;
  }

  const existing = document.getElementById(STRUCTURED_DATA_SCRIPT_ID);
  if (!structuredData) {
    existing?.remove();
    return;
  }

  const script =
    existing instanceof HTMLScriptElement
      ? existing
      : (() => {
          const created = document.createElement('script');
          created.id = STRUCTURED_DATA_SCRIPT_ID;
          created.type = 'application/ld+json';
          document.head.appendChild(created);
          return created;
        })();

  script.text = JSON.stringify(structuredData);
};

export function SeoHead({
  title,
  description,
  canonicalUrl,
  alternateLinks,
  keywords,
  robots,
  ogType = 'website',
  siteName = 'Aglit AI',
  locale,
  ogLocale = 'en_US',
  ogAlternateLocales,
  ogImage,
  ogImageAlt,
  twitterCard = 'summary_large_image',
  twitterSite = '@aglitai',
  structuredData,
  iconHref = '/favicon.png',
  appleTouchIconHref = '/favicon.png',
}: SeoHeadProps): null {
  useEffect(() => {
    if (typeof document === 'undefined') {
      return;
    }

    document.title = title;

    upsertMetaByName('description', description);
    upsertMetaByName('keywords', keywords);
    upsertMetaByName('robots', robots);
    upsertMetaByName('googlebot', robots);
    upsertMetaByName('twitter:card', twitterCard);
    upsertMetaByName('twitter:title', title);
    upsertMetaByName('twitter:description', description);
    upsertMetaByName('twitter:image', ogImage);
    upsertMetaByName('twitter:url', canonicalUrl);
    upsertMetaByName('twitter:site', twitterSite);
    upsertMetaByName('twitter:creator', twitterSite);

    upsertMetaByProperty('og:type', ogType);
    upsertMetaByProperty('og:title', title);
    upsertMetaByProperty('og:description', description);
    upsertMetaByProperty('og:url', canonicalUrl);
    upsertMetaByProperty('og:image', ogImage);
    upsertMetaByProperty('og:image:alt', ogImageAlt);
    upsertMetaByProperty('og:site_name', siteName);
    upsertMetaByProperty('og:locale', ogLocale);

    upsertHtmlLang(locale);
    upsertCanonicalLink(canonicalUrl);
    upsertLinkByRel('icon', iconHref);
    upsertLinkByRel('shortcut icon', iconHref);
    upsertLinkByRel('apple-touch-icon', appleTouchIconHref ?? iconHref);
    upsertAlternateLinks(alternateLinks);
    upsertOgAlternateLocales(ogAlternateLocales);
    upsertStructuredData(structuredData);
  }, [
    alternateLinks,
    appleTouchIconHref,
    canonicalUrl,
    description,
    iconHref,
    keywords,
    locale,
    ogAlternateLocales,
    ogLocale,
    ogImage,
    ogImageAlt,
    ogType,
    robots,
    siteName,
    structuredData,
    title,
    twitterCard,
    twitterSite,
  ]);

  return null;
}
