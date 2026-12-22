import fs from 'node:fs/promises';
import path from 'node:path';
import { outputDirectory } from './web-output-paths.cjs';

import { BLOG_AUTHOR, BLOG_POSTS, BLOG_TOPICS } from '../src/content/blogPosts.ts';
import { buildHomeStructuredData, cliSetup, docsMarketing, downloadMarketing, homeMarketing, webMarketingHeadline } from '../src/content/marketingSeo.ts';
import { SOURCE_REPO_PUBLIC } from '../src/content/sourceRelease.ts';

type JsonLdValue = Record<string, unknown> | Array<Record<string, unknown>>;

type SeoRoute = {
  routePath: string;
  title: string;
  description: string;
  canonicalUrl: string;
  robots: string;
  keywords?: string;
  ogType?: string;
  ogImage: string;
  ogImageAlt?: string;
  twitterCard?: string;
  twitterSite?: string;
  structuredData?: JsonLdValue;
  additionalMetaByName?: Record<string, string>;
  additionalMetaByProperty?: Record<string, string>;
};

type SitemapEntry = {
  loc: string;
  lastmod?: string;
  changefreq: 'daily' | 'weekly' | 'monthly' | 'yearly';
  priority: string;
};

const distDir = outputDirectory('website');
const indexHtmlPath = path.resolve(distDir, 'index.html');

const HOME_ORIGIN = 'https://aglit.ai';
const HOME_CANONICAL_URL = `${HOME_ORIGIN}/`;
const DOWNLOAD_CANONICAL_URL = `${HOME_ORIGIN}${downloadMarketing.path}`;
const HOME_OG_IMAGE = 'https://aglit.ai/logo.png';
const BLOG_CANONICAL_BASE_URL = 'https://aglit.ai/blog/';
const DEFAULT_ROBOTS =
  'index, follow, max-image-preview:large, max-snippet:-1, max-video-preview:-1';
const SITE_HANDLE = '@aglitai';
const SITE_NAME = 'Aglit AI';
const SITE_LOCALE = 'en_US';
const HTML_LANG = 'en';
const DEFAULT_LANGUAGE = 'en';
const PRIMARY_LANGUAGE_CODES = [
  'en',
  'zh',
  'ja',
  'ko',
  'hi',
  'es',
  'fr',
  'de',
  'it',
  'pt',
  'ru',
  'pl',
  'nl',
  'yue',
] as const;
const OG_LOCALE_BY_LANGUAGE: Record<(typeof PRIMARY_LANGUAGE_CODES)[number], string> = {
  en: 'en_US',
  zh: 'zh_CN',
  ja: 'ja_JP',
  ko: 'ko_KR',
  hi: 'hi_IN',
  es: 'es_ES',
  fr: 'fr_FR',
  de: 'de_DE',
  it: 'it_IT',
  pt: 'pt_BR',
  ru: 'ru_RU',
  pl: 'pl_PL',
  nl: 'nl_NL',
  yue: 'yue_Hant_HK',
};
const TODAY = new Date().toISOString().slice(0, 10);
const MANAGED_ALTERNATE_LINK_ATTR = 'data-aglit-seo-alternate';
const MANAGED_OG_ALT_LOCALE_ATTR = 'data-aglit-seo-og-locale-alt';

const escapeHtml = (value: string): string =>
  value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');

const escapeXml = (value: string): string =>
  value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');

const replaceOrInsert = (
  html: string,
  pattern: RegExp,
  nextValue: string,
  fallbackInsert: (currentHtml: string) => string
): string => {
  if (pattern.test(html)) {
    return html.replace(pattern, () => nextValue);
  }
  return fallbackInsert(html);
};

const upsertTitle = (html: string, title: string): string => {
  const safeTitle = escapeHtml(title);
  return replaceOrInsert(
    html,
    /<title>[\s\S]*?<\/title>/i,
    `<title>${safeTitle}</title>`,
    currentHtml => currentHtml.replace('</head>', `  <title>${safeTitle}</title>\n  </head>`)
  );
};

const upsertMetaByName = (html: string, name: string, content: string): string => {
  const safeName = escapeHtml(name);
  const safeContent = escapeHtml(content);
  const pattern = new RegExp(`<meta\\s+name="${safeName}"\\s+content="[^"]*"\\s*\\/?>`, 'i');
  const nextTag = `<meta name="${safeName}" content="${safeContent}" />`;
  return replaceOrInsert(html, pattern, nextTag, currentHtml =>
    currentHtml.replace('</head>', `  ${nextTag}\n  </head>`)
  );
};

const upsertMetaByProperty = (html: string, property: string, content: string): string => {
  const safeProperty = escapeHtml(property);
  const safeContent = escapeHtml(content);
  const pattern = new RegExp(
    `<meta\\s+property="${safeProperty}"\\s+content="[^"]*"\\s*\\/?>`,
    'i'
  );
  const nextTag = `<meta property="${safeProperty}" content="${safeContent}" />`;
  return replaceOrInsert(html, pattern, nextTag, currentHtml =>
    currentHtml.replace('</head>', `  ${nextTag}\n  </head>`)
  );
};

const upsertCanonical = (html: string, href: string): string => {
  const safeHref = escapeHtml(href);
  const pattern = /<link\s+rel="canonical"\s+href="[^"]*"\s*\/?>/i;
  const nextTag = `<link rel="canonical" href="${safeHref}" />`;
  return replaceOrInsert(html, pattern, nextTag, currentHtml =>
    currentHtml.replace('</head>', `  ${nextTag}\n  </head>`)
  );
};

const upsertHtmlLang = (html: string, lang: string): string => {
  const safeLang = escapeHtml(lang);
  return html.replace(/<html\b([^>]*)>/i, (match, attrs: string) => {
    if (/lang="[^"]*"/i.test(attrs)) {
      return `<html${attrs.replace(/lang="[^"]*"/i, `lang="${safeLang}"`)}>`;
    }
    return `<html lang="${safeLang}"${attrs}>`;
  });
};

const withLanguageQueryParam = (
  url: string,
  languageCode: (typeof PRIMARY_LANGUAGE_CODES)[number]
): string => {
  const parsed = new URL(url);
  if (languageCode === DEFAULT_LANGUAGE) {
    parsed.searchParams.delete('lang');
  } else {
    parsed.searchParams.set('lang', languageCode);
  }
  return parsed.toString();
};

const buildAlternateLanguageLinks = (baseUrl: string): Array<{ hrefLang: string; href: string }> =>
  PRIMARY_LANGUAGE_CODES.map(code => ({
    hrefLang: code,
    href: withLanguageQueryParam(baseUrl, code),
  }));

const upsertAlternateLinks = (
  html: string,
  links: Array<{ hrefLang: string; href: string }>
): string => {
  let nextHtml = html.replace(
    new RegExp(
      `<link\\s+rel="alternate"[^>]*${MANAGED_ALTERNATE_LINK_ATTR}="true"[^>]*>\\s*`,
      'gi'
    ),
    ''
  );

  const tags = links
    .map(
      link =>
        `<link rel="alternate" hreflang="${escapeHtml(link.hrefLang)}" href="${escapeHtml(link.href)}" ${MANAGED_ALTERNATE_LINK_ATTR}="true" />`
    )
    .join('\n  ');
  const xDefaultTag = `<link rel="alternate" hreflang="x-default" href="${escapeHtml(withLanguageQueryParam(links[0]?.href ?? HOME_CANONICAL_URL, DEFAULT_LANGUAGE))}" ${MANAGED_ALTERNATE_LINK_ATTR}="true" />`;

  nextHtml = nextHtml.replace('</head>', `  ${tags}\n  ${xDefaultTag}\n  </head>`);
  return nextHtml;
};

const upsertOgAlternateLocales = (html: string, locales: string[]): string => {
  let nextHtml = html.replace(
    new RegExp(
      `<meta\\s+property="og:locale:alternate"[^>]*${MANAGED_OG_ALT_LOCALE_ATTR}="true"[^>]*>\\s*`,
      'gi'
    ),
    ''
  );

  const tags = locales
    .map(
      locale =>
        `<meta property="og:locale:alternate" content="${escapeHtml(locale)}" ${MANAGED_OG_ALT_LOCALE_ATTR}="true" />`
    )
    .join('\n  ');

  nextHtml = nextHtml.replace('</head>', `  ${tags}\n  </head>`);
  return nextHtml;
};

const renderJsonLd = (html: string, structuredData?: JsonLdValue): string => {
  const pattern = /<script\b[^>]*\bid="aglit-seo-structured-data"[^>]*>[\s\S]*?<\/script>/i;
  if (!structuredData) {
    return html.replace(pattern, '');
  }
  const json = JSON.stringify(structuredData, null, 2).replaceAll('<', '\\u003c');
  const script = `<script type="application/ld+json" id="aglit-seo-structured-data">\n${json}\n    </script>`;
  return replaceOrInsert(html, pattern, script, currentHtml =>
    currentHtml.replace('</head>', () => `    ${script}\n  </head>`)
  );
};

const upsertRssLink = (html: string): string => {
  const pattern =
    /<link\s+rel="alternate"\s+type="application\/rss\+xml"\s+title="Aglit AI Blog RSS"\s+href="https:\/\/aglit\.ai\/rss\.xml"\s*\/?>/i;
  const linkTag =
    '<link rel="alternate" type="application/rss+xml" title="Aglit AI Blog RSS" href="https://aglit.ai/rss.xml" />';
  return replaceOrInsert(html, pattern, linkTag, currentHtml =>
    currentHtml.replace('</head>', `    ${linkTag}\n  </head>`)
  );
};

const renderSeoHtml = (templateHtml: string, route: SeoRoute): string => {
  let html = templateHtml;
  html = upsertHtmlLang(html, HTML_LANG);
  html = upsertTitle(html, route.title);
  html = upsertMetaByName(html, 'description', route.description);
  html = upsertMetaByName(html, 'robots', route.robots);
  html = upsertMetaByName(html, 'googlebot', route.robots);
  html = upsertMetaByName(html, 'twitter:card', route.twitterCard || 'summary_large_image');
  html = upsertMetaByName(html, 'twitter:title', route.title);
  html = upsertMetaByName(html, 'twitter:description', route.description);
  html = upsertMetaByName(html, 'twitter:image', route.ogImage);
  html = upsertMetaByName(html, 'twitter:url', route.canonicalUrl);
  html = upsertMetaByName(html, 'twitter:site', route.twitterSite || SITE_HANDLE);
  html = upsertMetaByName(html, 'twitter:creator', route.twitterSite || SITE_HANDLE);

  if (route.keywords) {
    html = upsertMetaByName(html, 'keywords', route.keywords);
  }

  html = upsertMetaByProperty(html, 'og:type', route.ogType || 'website');
  html = upsertMetaByProperty(html, 'og:title', route.title);
  html = upsertMetaByProperty(html, 'og:description', route.description);
  html = upsertMetaByProperty(html, 'og:url', route.canonicalUrl);
  html = upsertMetaByProperty(html, 'og:image', route.ogImage);
  html = upsertMetaByProperty(html, 'og:site_name', SITE_NAME);
  html = upsertMetaByProperty(html, 'og:locale', SITE_LOCALE);
  html = upsertOgAlternateLocales(
    html,
    PRIMARY_LANGUAGE_CODES.filter(code => code !== DEFAULT_LANGUAGE)
      .map(code => OG_LOCALE_BY_LANGUAGE[code])
      .filter(Boolean)
  );

  if (route.ogImageAlt) {
    html = upsertMetaByProperty(html, 'og:image:alt', route.ogImageAlt);
  }

  if (route.additionalMetaByName) {
    for (const [name, content] of Object.entries(route.additionalMetaByName)) {
      html = upsertMetaByName(html, name, content);
    }
  }

  if (route.additionalMetaByProperty) {
    for (const [property, content] of Object.entries(route.additionalMetaByProperty)) {
      html = upsertMetaByProperty(html, property, content);
    }
  }

  html = upsertCanonical(html, route.canonicalUrl);
  html = upsertAlternateLinks(html, buildAlternateLanguageLinks(route.canonicalUrl));
  html = upsertRssLink(html);

  return renderJsonLd(html, route.structuredData);
};

const getLatestBlogDate = (): string => {
  const sorted = BLOG_POSTS.map(post => post.updatedAt).sort((a, b) => b.localeCompare(a));
  return sorted[0] || TODAY;
};

const blogLastModified = getLatestBlogDate();

const securityStructuredData: JsonLdValue = {
  '@context': 'https://schema.org',
  '@graph': [
    {
      '@type': 'WebPage',
      name: 'Aglit AI Security',
      description:
        'Security overview for Aglit AI computer agents, including approvals, scoped access, and observability.',
      url: 'https://aglit.ai/security',
      inLanguage: 'en-US',
    },
    {
      '@type': 'BreadcrumbList',
      itemListElement: [
        {
          '@type': 'ListItem',
          position: 1,
          name: 'Home',
          item: 'https://aglit.ai/',
        },
        {
          '@type': 'ListItem',
          position: 2,
          name: 'Security',
          item: 'https://aglit.ai/security',
        },
      ],
    },
  ],
};

const blogIndexStructuredData: JsonLdValue = {
  '@context': 'https://schema.org',
  '@graph': [
    {
      '@type': 'Blog',
      name: 'Aglit AI Blog',
      url: BLOG_CANONICAL_BASE_URL,
      description:
        'Practical guides on secure computer agents, automation guardrails, and operating SI systems safely.',
      blogPost: BLOG_POSTS.map(post => ({
        '@type': 'BlogPosting',
        headline: post.title,
        author: { '@type': 'Person', name: BLOG_AUTHOR },
        datePublished: post.publishedAt,
        dateModified: post.updatedAt,
        url: `${BLOG_CANONICAL_BASE_URL}${post.slug}/`,
      })),
    },
    {
      '@type': 'BreadcrumbList',
      itemListElement: [
        {
          '@type': 'ListItem',
          position: 1,
          name: 'Home',
          item: 'https://aglit.ai/',
        },
        {
          '@type': 'ListItem',
          position: 2,
          name: 'Blog',
          item: BLOG_CANONICAL_BASE_URL,
        },
      ],
    },
  ],
};

const staticRoutes: SeoRoute[] = [
  {
    routePath: '/',
    title: homeMarketing.title,
    description: homeMarketing.description,
    canonicalUrl: HOME_CANONICAL_URL,
    robots: DEFAULT_ROBOTS,
    ogImage: HOME_OG_IMAGE,
    ogImageAlt: 'Aglit AI logo',
    twitterCard: 'summary',
    structuredData: buildHomeStructuredData(HOME_ORIGIN),
  },
  {
    routePath: downloadMarketing.path,
    title: downloadMarketing.title,
    description: downloadMarketing.description,
    canonicalUrl: DOWNLOAD_CANONICAL_URL,
    robots: DEFAULT_ROBOTS,
    ogImage: HOME_OG_IMAGE,
    ogImageAlt: 'Aglit AI logo',
    twitterCard: 'summary',
  },
  {
    routePath: '/security',
    title: 'Security | Aglit AI',
    description:
      'Learn how Aglit AI secures computer agent automation with approval gates, scoped permissions, and auditable actions.',
    canonicalUrl: 'https://aglit.ai/security',
    robots: DEFAULT_ROBOTS,
    ogImage: HOME_OG_IMAGE,
    ogImageAlt: 'Aglit AI security overview',
    structuredData: securityStructuredData,
  },
  {
    routePath: '/privacy',
    title: 'Privacy Policy | Aglit AI',
    description:
      'Read how Aglit AI handles data, analytics, retention, and security for its secure computer agent platform.',
    canonicalUrl: 'https://aglit.ai/privacy',
    robots: DEFAULT_ROBOTS,
    ogImage: HOME_OG_IMAGE,
    ogImageAlt: 'Aglit AI privacy policy',
    structuredData: {
      '@context': 'https://schema.org',
      '@type': 'WebPage',
      name: 'Privacy Policy | Aglit AI',
      url: 'https://aglit.ai/privacy',
      inLanguage: 'en-US',
    },
  },
  {
    routePath: '/docs',
    title: docsMarketing.title,
    description: docsMarketing.description,
    canonicalUrl: `${HOME_ORIGIN}${docsMarketing.path}`,
    robots: DEFAULT_ROBOTS,
    ogImage: HOME_OG_IMAGE,
    ogImageAlt: 'Aglit Docs',
  },
  {
    routePath: '/terms',
    title: 'Terms of Service | Aglit AI',
    description:
      'Review the Aglit AI terms of service, including security warnings and responsibilities for computer agent usage.',
    canonicalUrl: 'https://aglit.ai/terms',
    robots: DEFAULT_ROBOTS,
    ogImage: HOME_OG_IMAGE,
    ogImageAlt: 'Aglit AI terms of service',
    structuredData: {
      '@context': 'https://schema.org',
      '@type': 'WebPage',
      name: 'Terms of Service | Aglit AI',
      url: 'https://aglit.ai/terms',
      inLanguage: 'en-US',
    },
  },
  {
    routePath: '/accessibility',
    title: 'Accessibility | Aglit AI',
    description: 'How Aglit AI supports keyboard, screen reader and reduced-motion use, and how to report an accessibility problem.',
    canonicalUrl: 'https://aglit.ai/accessibility',
    robots: DEFAULT_ROBOTS,
    ogImage: HOME_OG_IMAGE,
    ogImageAlt: 'Aglit AI accessibility statement',
  },
  {
    routePath: '/blog',
    title: 'Aglit AI Blog | Real Computer Automation',
    description:
      'Read practical guides on real computer automation, automation safety, and operating SI workflows with control.',
    canonicalUrl: BLOG_CANONICAL_BASE_URL,
    robots: DEFAULT_ROBOTS,
    ogImage: HOME_OG_IMAGE,
    ogImageAlt: 'Aglit AI blog',
    structuredData: blogIndexStructuredData,
  },
];

const blogRoutes: SeoRoute[] = BLOG_POSTS.map(post => {
  const canonicalUrl = `${BLOG_CANONICAL_BASE_URL}${post.slug}/`;
  return {
    routePath: `/blog/${post.slug}`,
    title: `${post.title} | Aglit AI Blog`,
    description: post.description,
    canonicalUrl,
    keywords: post.targetKeywords.join(', '),
    robots: DEFAULT_ROBOTS,
    ogType: 'article',
    ogImage: HOME_OG_IMAGE,
    ogImageAlt: post.title,
    additionalMetaByProperty: {
      'article:author': BLOG_AUTHOR,
      'article:published_time': post.publishedAt,
      'article:modified_time': post.updatedAt,
    },
    structuredData: {
      '@context': 'https://schema.org',
      '@graph': [
        {
          '@type': 'BlogPosting',
          headline: post.title,
          description: post.description,
          datePublished: post.publishedAt,
          dateModified: post.updatedAt,
          inLanguage: 'en-US',
          author: { '@type': 'Person', name: BLOG_AUTHOR },
          publisher: {
            '@type': 'Organization',
            name: 'Aglit AI Inc.',
            logo: {
              '@type': 'ImageObject',
              url: HOME_OG_IMAGE,
            },
          },
          mainEntityOfPage: canonicalUrl,
          url: canonicalUrl,
        },
        {
          '@type': 'BreadcrumbList',
          itemListElement: [
            {
              '@type': 'ListItem',
              position: 1,
              name: 'Home',
              item: 'https://aglit.ai/',
            },
            {
              '@type': 'ListItem',
              position: 2,
              name: 'Blog',
              item: BLOG_CANONICAL_BASE_URL,
            },
            {
              '@type': 'ListItem',
              position: 3,
              name: post.title,
              item: canonicalUrl,
            },
          ],
        },
      ],
    },
  };
});

const topicRoutes: SeoRoute[] = BLOG_TOPICS.map(topic => {
  const canonicalUrl = `${BLOG_CANONICAL_BASE_URL}topic/${topic.slug}/`;
  const topicPosts = BLOG_POSTS.filter(post => post.topic === topic.slug);

  return {
    routePath: `/blog/topic/${topic.slug}`,
    title: `${topic.title} | Aglit AI Blog`,
    description: topic.description,
    canonicalUrl,
    keywords: topic.keywords,
    robots: DEFAULT_ROBOTS,
    ogImage: HOME_OG_IMAGE,
    ogImageAlt: topic.title,
    structuredData: {
      '@context': 'https://schema.org',
      '@graph': [
        {
          '@type': 'CollectionPage',
          name: topic.title,
          description: topic.description,
          url: canonicalUrl,
          mainEntity: {
            '@type': 'ItemList',
            itemListElement: topicPosts.map((post, index) => ({
              '@type': 'ListItem',
              position: index + 1,
              url: `${BLOG_CANONICAL_BASE_URL}${post.slug}/`,
              name: post.title,
            })),
          },
        },
        {
          '@type': 'BreadcrumbList',
          itemListElement: [
            {
              '@type': 'ListItem',
              position: 1,
              name: 'Home',
              item: 'https://aglit.ai/',
            },
            {
              '@type': 'ListItem',
              position: 2,
              name: 'Blog',
              item: BLOG_CANONICAL_BASE_URL,
            },
            {
              '@type': 'ListItem',
              position: 3,
              name: topic.title,
              item: canonicalUrl,
            },
          ],
        },
      ],
    },
  };
});

const ensureDistExists = async (): Promise<void> => {
  try {
    await fs.access(indexHtmlPath);
  } catch {
    throw new Error(
      `Cannot find ${indexHtmlPath}. Run the marketing build first so SEO artifacts can be generated.`
    );
  }
};

const routeToOutputPath = (routePath: string): string => {
  if (routePath === '/') {
    return indexHtmlPath;
  }
  const normalized = routePath.replace(/^\/+/, '').replace(/\/+$/, '');
  return path.join(distDir, normalized, 'index.html');
};

// React replaces this content on mount. Keep the articles readable without JavaScript.
const blogMarkup = (route: SeoRoute): string => {
  const link = (href: string, text: string) =>
    `<a href="${escapeHtml(href)}">${escapeHtml(text)}</a>`;
  const setup = `<nav>${link(cliSetup.href, cliSetup.label)} · ${link(downloadMarketing.path, downloadMarketing.label)}</nav>`;
  const post = BLOG_POSTS.find(entry => route.routePath === `/blog/${entry.slug}`);
  if (post) {
    const sections = post.sections.map(section => [
      `<h2>${escapeHtml(section.heading)}</h2>`,
      ...section.paragraphs.map(text => `<p>${escapeHtml(text)}</p>`),
      section.code ? `<pre><code>${escapeHtml(section.code)}</code></pre>` : '',
      ...(section.links ?? []).map(item => `<p>${link(item.url, item.label)}</p>`),
      section.bullets ? `<ul>${section.bullets.map(text => `<li>${escapeHtml(text)}</li>`).join('')}</ul>` : '',
    ].join('')).join('');
    return `<article>${link('/blog/', 'Aglit Blog')}<h1>${escapeHtml(post.title)}</h1><p>By ${escapeHtml(BLOG_AUTHOR)}</p><p>${escapeHtml(post.summary)}</p>${sections}${setup}</article>`;
  }
  const topic = BLOG_TOPICS.find(entry => route.routePath === `/blog/topic/${entry.slug}`);
  const entries = BLOG_POSTS.filter(entry => !topic || entry.topic === topic.slug);
  const posts = entries.map(entry =>
    `<h2>${link(`/blog/${entry.slug}/`, entry.title)}</h2><p>By ${escapeHtml(BLOG_AUTHOR)}</p><p>${escapeHtml(entry.summary)}</p>`
  ).join('');
  return `<main><h1>${escapeHtml(topic?.title ?? 'Aglit Blog')}</h1>${setup}${posts}</main>`;
};

// Give the initial HTML a usable path to the same setup instructions as the app.
function initialContent(route: SeoRoute): string {
  const path = route.routePath;
  if (path === '/blog' || path.startsWith('/blog/')) return blogMarkup(route);
  const guide = `<a href="${cliSetup.href}">${escapeHtml(cliSetup.label)}</a>`;
  if (path === '/') {
    return `<main><h1>${escapeHtml(webMarketingHeadline)}</h1><p>${escapeHtml(route.description)}</p><nav>${guide} · <a href="/blog/">Aglit Blog</a></nav></main>`;
  }
  if (path !== '/docs' && path !== downloadMarketing.path) return '';
  const instructions = [cliSetup.mac, cliSetup.windows, cliSetup.check]
    .map(text => `<p>${escapeHtml(text)}</p>`).join('');
  return `<main><h1 id="initialize-a-device">${escapeHtml(cliSetup.label)}</h1>` +
    `<a href="/docs/index.md">View the CLI commands and setup instructions</a>${instructions}` +
    (path === '/docs' ? `<a href="${downloadMarketing.path}">${escapeHtml(downloadMarketing.label)}</a>` : guide) + '</main>';
}

const writeRouteHtml = async (templateHtml: string, route: SeoRoute): Promise<void> => {
  const outputPath = routeToOutputPath(route.routePath);
  const outputDir = path.dirname(outputPath);
  await fs.mkdir(outputDir, { recursive: true });
  const content = initialContent(route);
  const template = content
    ? templateHtml.replace('<div id="root"></div>', () => `<div id="root">${content}</div>`)
    : templateHtml;
  const seoHtml = renderSeoHtml(template, route);
  const docsLinks = '  <link rel="alternate" type="text/markdown" href="/docs/index.md" />\n'
    + '  <link rel="describedby" href="/llms.txt" />\n';
  const html = route.routePath === '/docs' ? seoHtml.replace('</head>', docsLinks + '</head>') : seoHtml;
  await fs.writeFile(outputPath, html, 'utf8');
};

const buildSitemap = (): string => {
  const entries: SitemapEntry[] = [
    { loc: HOME_CANONICAL_URL, changefreq: 'weekly', priority: '1.0' },
    { loc: DOWNLOAD_CANONICAL_URL, changefreq: 'monthly', priority: '0.8' },
    {
      loc: 'https://aglit.ai/security',
      changefreq: 'weekly',
      priority: '0.8',
    },
    {
      loc: BLOG_CANONICAL_BASE_URL,
      lastmod: blogLastModified,
      changefreq: 'weekly',
      priority: '0.8',
    },
    ...BLOG_TOPICS.map(topic => ({
      loc: `${BLOG_CANONICAL_BASE_URL}topic/${topic.slug}/`,
      lastmod: blogLastModified,
      changefreq: 'weekly' as const,
      priority: '0.75',
    })),
    ...BLOG_POSTS.map(post => ({
      loc: `${BLOG_CANONICAL_BASE_URL}${post.slug}/`,
      lastmod: post.updatedAt,
      changefreq: 'monthly' as const,
      priority: '0.7',
    })),
    {
      loc: 'https://aglit.ai/privacy',
      changefreq: 'monthly',
      priority: '0.5',
    },
    {
      loc: `${HOME_ORIGIN}${docsMarketing.path}`,
      changefreq: 'monthly',
      priority: '0.7',
    },
    {
      loc: 'https://aglit.ai/terms',
      changefreq: 'monthly',
      priority: '0.5',
    },
    {
      loc: 'https://aglit.ai/accessibility',
      changefreq: 'monthly',
      priority: '0.3',
    },
  ];

  const xmlEntries = entries
    .map(
      entry => `  <url>
    <loc>${escapeXml(entry.loc)}</loc>${entry.lastmod ? `\n    <lastmod>${escapeXml(entry.lastmod)}</lastmod>` : ''}
    <changefreq>${entry.changefreq}</changefreq>
    <priority>${entry.priority}</priority>
  </url>`
    )
    .join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${xmlEntries}
</urlset>
`;
};

const buildRss = (): string => {
  const sortedPosts = [...BLOG_POSTS].sort((a, b) => b.publishedAt.localeCompare(a.publishedAt));
  const items = sortedPosts
    .map(post => {
      // Keep the original slashless GUID so feed readers do not resend old articles.
      const link = `${BLOG_CANONICAL_BASE_URL}${post.slug}/`;
      return `    <item>
      <title>${escapeXml(post.title)}</title>
      <link>${escapeXml(link)}</link>
      <guid isPermaLink="true">${escapeXml(link.slice(0, -1))}</guid>
      <description>${escapeXml(post.description)}</description>
      <dc:creator>${escapeXml(BLOG_AUTHOR)}</dc:creator>
      <pubDate>${new Date(post.publishedAt).toUTCString()}</pubDate>
    </item>`;
    })
    .join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:dc="http://purl.org/dc/elements/1.1/">
  <channel>
    <title>Aglit AI Blog</title>
    <link>${BLOG_CANONICAL_BASE_URL}</link>
    <description>Practical guides on secure computer agents and automation safety.</description>
    <language>en-us</language>
    <lastBuildDate>${new Date(blogLastModified).toUTCString()}</lastBuildDate>
${items}
  </channel>
</rss>
`;
};

const buildMarketingRobots = (): string =>
  [
    '# https://www.robotstxt.org/robotstxt.html',
    'User-agent: *',
    'Allow: /',
    '',
    '# Sitemaps',
    'Sitemap: https://aglit.ai/sitemap.xml',
    '',
  ].join('\n');

const main = async (): Promise<void> => {
  await ensureDistExists();
  const templateHtml = await fs.readFile(indexHtmlPath, 'utf8');
  const allRoutes = [...staticRoutes, ...topicRoutes, ...blogRoutes];
  await Promise.all(allRoutes.map(route => writeRouteHtml(templateHtml, route)));

  const docsMarkdown = path.join(distDir, 'docs', 'index.md');
  await fs.copyFile(new URL('../../cli/README.md', import.meta.url), docsMarkdown);
  await fs.appendFile(docsMarkdown, '\n' + await fs.readFile(new URL('../src/content/selfHosting.md', import.meta.url), 'utf8'));
  if (SOURCE_REPO_PUBLIC) {
    await fs.appendFile(docsMarkdown, '\n' + await fs.readFile(new URL('../src/content/openSource.md', import.meta.url), 'utf8'));
  }

  // A top-level 404 disables Pages' implicit SPA fallback for the marketing
  // site. Static content has its own HTML. Only these browser routes need the SPA.
  const browserRoutes = [
    '/oauth/callback', '/auth/apple/callback', '/mobile/open',
    '/subscription-success', '/subscription-cancelled', '/app-welcome', '/setup/local-employee',
    '/agents', '/remote-access', '/tasks', '/projects', '/code', '/desktop', '/files', '/chats',
    '/oauth/callback/*', '/invitations/:teamId', '/agents/*', '/remote-access/*',
  ];
  const redirects = await fs.readFile(new URL('../public/_redirects', import.meta.url), 'utf8');
  await fs.writeFile(path.join(distDir, '_redirects'), [
    redirects.trimEnd(), ...browserRoutes.map(route => route + ' / 200'), '',
  ].join('\n'));
  await fs.writeFile(path.join(distDir, '404.html'),
    '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="robots" content="noindex">' +
    '<title>Page not found | Aglit</title><h1>Page not found</h1><a href="/">Aglit home</a></html>');

  await fs.writeFile(path.join(distDir, 'sitemap.xml'), buildSitemap(), 'utf8');
  await fs.writeFile(path.join(distDir, 'rss.xml'), buildRss(), 'utf8');
  await fs.writeFile(path.join(distDir, 'robots.txt'), buildMarketingRobots(), 'utf8');

  console.log(`Generated SEO artifacts for ${allRoutes.length} marketing routes in ${distDir}`);
};

main().catch(error => {
  console.error('[build-seo-artifacts] Failed:', error);
  process.exit(1);
});
