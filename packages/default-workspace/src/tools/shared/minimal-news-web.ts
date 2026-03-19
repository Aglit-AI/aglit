export type MinimalNewsActionContext = {
  toolId: string;
  action: string;
  input: Record<string, unknown>;
};

export type MinimalNewsActionResult = {
  success: boolean;
  action: string;
  url?: string;
  title?: string;
  windowId?: string;
  tabId?: string;
  appId?: string;
  capturePath?: string;
  screenshotPath?: string;
  view?: {
    indexPath?: string;
    indexUri?: string;
    windowId?: string;
  };
  data?: Record<string, unknown>;
  error?: string;
};

type RuntimeFns = {
  runTool: (request: {
    toolName: string;
    args: Record<string, unknown>;
    reason: string;
    timeoutMs?: number;
    hiddenFromConversation?: boolean;
  }) => Promise<unknown>;
  unwrapToolResult: (response: unknown) => any;
  sleep: (ms: number) => Promise<void>;
};

type Target = {
  tabId?: string | number;
  windowId?: string;
  appId?: string;
};

type NavigationResult = Target & {
  url?: string;
  title?: string;
  capturePath?: string;
  screenshotPath?: string;
};

type MinimalNewsConfig = {
  appId: string;
  baseUrl: string;
  newsUrl?: string;
  headlineLimit?: number;
  headlineSelectors?: string[];
};

const DEFAULT_WAIT_MS = 1_200;
const MAX_WAIT_MS = 10_000;
const DEFAULT_HEADLINE_LIMIT = 10;
const DEFAULT_ARTICLE_LIMIT = 1;
const DEFAULT_MAX_PARAGRAPHS = 8;
const STORY_ACTIONS = new Set(['latest_news', 'get_news_stores', 'get_news_stories']);
const ARTICLE_ACTIONS = new Set(['get_news_article', 'get_news_articles']);

const toNonEmptyString = (value: unknown): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
};

const toFiniteNumber = (value: unknown): number | undefined => {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return undefined;
    const parsed = Number(trimmed);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
};

const parseStringArray = (value: unknown): string[] => {
  if (!Array.isArray(value)) return [];
  return value
    .map(entry => toNonEmptyString(entry))
    .filter((entry): entry is string => Boolean(entry));
};

const toTabId = (value: unknown): string | number | undefined => {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return Math.trunc(value);
  }
  const text = toNonEmptyString(value);
  if (!text) return undefined;
  return /^\d+$/.test(text) ? Number(text) : text;
};

const simpleStableHash = (input: string): string => {
  let hash = 0;
  for (let i = 0; i < input.length; i += 1) {
    hash = (hash * 31 + input.charCodeAt(i)) | 0;
  }
  return Math.abs(hash).toString(36);
};

const slugifyIdPart = (value: string): string => {
  const normalized = value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return normalized || 'article';
};

const deriveArticleIdFromUrl = (url: string | undefined, fallbackTitle?: string): string => {
  const cleanFallback = toNonEmptyString(fallbackTitle);
  if (!url) {
    return slugifyIdPart(cleanFallback || 'article');
  }
  try {
    const parsed = new URL(url);
    const segments = parsed.pathname
      .split('/')
      .map(segment => segment.trim())
      .filter(Boolean);
    const leaf = segments[segments.length - 1] || cleanFallback || parsed.hostname;
    const idBase = slugifyIdPart(leaf);
    const hash = simpleStableHash(
      `${parsed.hostname}${parsed.pathname}${parsed.search}${parsed.hash}`.toLowerCase()
    );
    return `${idBase}-${hash}`;
  } catch {
    const fallback = cleanFallback || url;
    return `${slugifyIdPart(fallback)}-${simpleStableHash(String(url).toLowerCase())}`;
  }
};

const toTargetArgs = (target: Target): Record<string, unknown> => ({
  ...(target.windowId ? { windowId: target.windowId } : {}),
  ...(target.tabId !== undefined ? { tabId: target.tabId } : {}),
});

const sameTabId = (a: string | number | undefined, b: string | number | undefined): boolean => {
  if (a === undefined || b === undefined) return false;
  return String(a).trim() === String(b).trim();
};

const browserCall = async (
  runtime: RuntimeFns,
  action: string,
  args: Record<string, unknown>,
  reason: string,
  timeoutMs = 30_000
): Promise<any> => {
  const shouldRetryTransientBrowserError = (error: unknown): boolean => {
    const message = error instanceof Error ? error.message : String(error || '');
    const normalized = message.toLowerCase();
    return (
      normalized.includes('native extension connection closed') ||
      normalized.includes('native messaging timeout') ||
      normalized.includes('local sdk ipc timeout')
    );
  };

  const maxAttempts =
    action === 'navigate' || action === 'execute_javascript' || action === 'query_dom' ? 2 : 1;
  let lastError: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      const response = await runtime.runTool({
        toolName: 'p1_browser',
        args: { action, ...args },
        reason,
        timeoutMs,
        hiddenFromConversation: true,
      });
      return runtime.unwrapToolResult(response) || {};
    } catch (error) {
      lastError = error;
      if (attempt >= maxAttempts || !shouldRetryTransientBrowserError(error)) {
        throw error;
      }
      await runtime.sleep(450);
    }
  }
  throw lastError instanceof Error ? lastError : new Error('Unknown browser call failure');
};

const parsePayload = (result: any): any =>
  result?.returnValue ?? result?.structuredResponse?.result ?? result?.result ?? result;

const extractTarget = (value: any, fallback?: Target): Target => ({
  tabId: toTabId(value?.tabId) ?? fallback?.tabId,
  windowId: toNonEmptyString(value?.windowId) ?? fallback?.windowId,
  appId: toNonEmptyString(value?.appId) ?? fallback?.appId,
});

const extractNavigationResult = (value: any, fallback: Target): NavigationResult => {
  const target = extractTarget(value, fallback);
  return {
    ...target,
    url: toNonEmptyString(value?.url),
    title: toNonEmptyString(value?.title),
    capturePath: toNonEmptyString(value?.capturePath),
    screenshotPath: toNonEmptyString(value?.screenshotPath),
  };
};

const ensureTab = async (
  runtime: RuntimeFns,
  target: Target,
  url: string,
  reasonPrefix: string,
  navigationOverrides: Record<string, unknown>
): Promise<NavigationResult> => {
  const resolveTabIdFromListTabs = async (
    inputTarget: Target
  ): Promise<string | number | undefined> => {
    const parsedBrowserWindowId =
      typeof inputTarget.windowId === 'string' && /^\d+$/.test(inputTarget.windowId)
        ? Number(inputTarget.windowId)
        : undefined;
    const list = await browserCall(
      runtime,
      'list_tabs',
      {
        ...toTargetArgs(inputTarget),
        ...(typeof parsedBrowserWindowId === 'number'
          ? { browserWindowId: parsedBrowserWindowId }
          : {}),
        includeAllWindows: true,
      },
      `${reasonPrefix}: resolve tab id`,
      20_000
    ).catch(() => ({}));
    const payload = parsePayload(list);
    const tabs = Array.isArray(payload?.tabs) ? payload.tabs : [];
    const active = tabs.find((entry: any) => entry && entry.isActive);
    const fallback = tabs.find((entry: any) => entry && entry.tabId !== undefined);
    return toTabId(active?.tabId ?? fallback?.tabId);
  };

  const navigateArgs = (inputTarget: Target): Record<string, unknown> => ({
    ...toTargetArgs(inputTarget),
    ...navigationOverrides,
    url,
    openInBackground: true,
    background: true,
    active: false,
  });

  if (target.tabId !== undefined) {
    const nav = await browserCall(
      runtime,
      'navigate',
      navigateArgs(target),
      `${reasonPrefix}: navigate existing tab`
    );
    const resolved = extractNavigationResult(nav, target);
    if (resolved.tabId !== undefined && !sameTabId(resolved.tabId, target.tabId)) {
      throw new Error(
        `Tab mismatch for explicit tabId ${String(target.tabId)} while navigating ${url}`
      );
    }
    return { ...resolved, tabId: target.tabId };
  }

  if (target.windowId) {
    const existingTabId = await resolveTabIdFromListTabs(target);
    if (existingTabId !== undefined) {
      const pinnedTarget = { ...target, tabId: existingTabId };
      const nav = await browserCall(
        runtime,
        'navigate',
        navigateArgs(pinnedTarget),
        `${reasonPrefix}: navigate resolved window tab`
      );
      const resolved = extractNavigationResult(nav, pinnedTarget);
      if (resolved.tabId !== undefined && !sameTabId(resolved.tabId, existingTabId)) {
        throw new Error(
          `Tab mismatch for resolved window tabId ${String(existingTabId)} while navigating ${url}`
        );
      }
      return { ...resolved, tabId: existingTabId };
    }
  }

  const opened = await browserCall(
    runtime,
    'navigate',
    {
      ...navigateArgs({ windowId: target.windowId }),
      openInNewTab: true,
      openInBackground: true,
      background: true,
      active: false,
    },
    `${reasonPrefix}: open dedicated tab`
  );
  const resolved = extractNavigationResult(opened, target);
  if (resolved.tabId === undefined) {
    const discoveredTabId = await resolveTabIdFromListTabs(resolved);
    if (discoveredTabId !== undefined) {
      return { ...resolved, tabId: discoveredTabId };
    }
    throw new Error(`Failed to resolve tabId while opening ${url}`);
  }
  return resolved;
};

const readPageInfo = async (
  runtime: RuntimeFns,
  target: Target,
  reasonPrefix: string
): Promise<{ url?: string; title?: string }> => {
  const result = await browserCall(
    runtime,
    'execute_javascript',
    {
      ...toTargetArgs(target),
      code: `(() => ({ url: String(location.href || ''), title: String(document.title || '') }))()`,
      timeout: 10_000,
    },
    `${reasonPrefix}: read page info`,
    20_000
  ).catch(() => ({}));
  const payload = parsePayload(result);
  return {
    url: toNonEmptyString(payload?.url),
    title: toNonEmptyString(payload?.title),
  };
};

const extractHeadlines = async (
  runtime: RuntimeFns,
  target: Target,
  reasonPrefix: string,
  headlineLimit: number,
  selectors: string[]
): Promise<Record<string, unknown>> => {
  const safeLimit = Math.max(1, Math.min(50, Math.floor(headlineLimit)));
  const script = `(() => {
    const MAX = ${safeLimit};
    const selectors = ${JSON.stringify(selectors)};
    const normalize = value => String(value || '').replace(/\\s+/g, ' ').trim();
    const simpleHash = value => {
      let hash = 0;
      for (let i = 0; i < value.length; i += 1) {
        hash = (hash * 31 + value.charCodeAt(i)) | 0;
      }
      return Math.abs(hash).toString(36);
    };
    const slugify = value =>
      normalize(value)
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '') || 'article';
    const articleIdFromHref = (href, fallbackTitle) => {
      try {
        const parsed = new URL(href);
        const segments = parsed.pathname.split('/').map(part => part.trim()).filter(Boolean);
        const leaf = segments[segments.length - 1] || fallbackTitle || parsed.hostname;
        const idBase = slugify(leaf);
        const hash = simpleHash(
          String(parsed.hostname + parsed.pathname + parsed.search + parsed.hash).toLowerCase()
        );
        return idBase + '-' + hash;
      } catch {
        const fallback = fallbackTitle || href || 'article';
        return slugify(fallback) + '-' + simpleHash(String(href || fallback).toLowerCase());
      }
    };
    const blacklist = /^(home|video|watch|live|latest|news|menu)$/i;
    const pathBlacklist = /(\\/audio\\/|\\/podcasts?\\/|\\/video\\/|\\/videos\\/|\\/interactive\\/|\\/cnn-underscored\\/)/i;
    const knownArticlePath = /(\\/news\\/(articles|stories)\\/|\\/article\\/|\\/world\\/[a-z0-9-]+-\\d{4}-\\d{2}-\\d{2}\\/)/i;
    const headlines = [];
    const seen = new Set();
    const push = (title, href) => {
      const cleanTitle = normalize(title);
      const cleanHref = normalize(href);
      if (!cleanTitle || cleanTitle.length < 12) return;
      if (/[{};]/.test(cleanTitle)) return;
      if (/\\b(function|const|let|var)\\b|=>/i.test(cleanTitle)) return;
      const titleWords = cleanTitle.toLowerCase().match(/[a-z0-9']+/g) || [];
      if (titleWords.length < 4) return;
      if (blacklist.test(cleanTitle)) return;
      if (!cleanHref || !/^https?:/i.test(cleanHref)) return;
      let looksLikeArticlePath = false;
      try {
        const parsed = new URL(cleanHref);
        const pathname = parsed.pathname.toLowerCase();
        if (pathBlacklist.test(pathname)) return;
        const segments = parsed.pathname.split('/').filter(Boolean);
        if (knownArticlePath.test(pathname)) {
          looksLikeArticlePath = true;
        }
        if (!looksLikeArticlePath && segments.length <= 2 && !/\\d{4}/.test(pathname)) return;
        if (segments.length >= 2) {
          const last = segments[segments.length - 1] || '';
          const slugWords = last.split('-').filter(Boolean);
          const slugLooksSpecific =
            slugWords.length >= 4 && slugWords.every(word => word.length >= 2);
          looksLikeArticlePath =
            looksLikeArticlePath ||
            /\\d{4}\\/\\d{2}\\/\\d{2}/.test(pathname) || (segments.length >= 3 && slugLooksSpecific);
        }
      } catch {
        looksLikeArticlePath = false;
      }
      if (!looksLikeArticlePath) return;
      const key = cleanTitle.toLowerCase();
      if (seen.has(key)) return;
      seen.add(key);
      headlines.push({
        articleId: articleIdFromHref(cleanHref, cleanTitle),
        title: cleanTitle,
        url: cleanHref
      });
    };

    for (const selector of selectors) {
      const nodes = Array.from(document.querySelectorAll(selector));
      for (const node of nodes) {
        if (headlines.length >= MAX) break;
        if (!(node instanceof Element)) continue;
        const anchor =
          (node.matches('a[href]') ? node : null) ||
          node.closest('a[href]') ||
          node.querySelector('a[href]');
        const title = normalize(node.textContent || anchor?.textContent || '');
        const href = normalize(anchor?.href || anchor?.getAttribute?.('href') || '');
        push(title, href);
      }
      if (headlines.length >= MAX) break;
    }

    if (headlines.length < MAX) {
      const links = Array.from(document.querySelectorAll('a[href]'));
      for (const link of links) {
        if (headlines.length >= MAX) break;
        if (!(link instanceof HTMLAnchorElement)) continue;
        push(link.textContent || '', link.href || '');
      }
    }

    return {
      fetchedAt: new Date().toISOString(),
      pageUrl: String(location.href || ''),
      pageTitle: String(document.title || ''),
      headlineCount: headlines.length,
      headlines
    };
  })()`;

  try {
    const result = await browserCall(
      runtime,
      'execute_javascript',
      {
        ...toTargetArgs(target),
        code: script,
        timeout: 15_000,
      },
      `${reasonPrefix}: extract headlines`,
      25_000
    );
    const payload = parsePayload(result);
    if (payload && typeof payload === 'object') {
      return payload as Record<string, unknown>;
    }
  } catch {
    // Fallback for extension/native-messaging instability: query anchor nodes via query_dom.
    const dom = await browserCall(
      runtime,
      'query_dom',
      {
        ...toTargetArgs(target),
        selector: 'a[href]',
        limit: Math.max(40, safeLimit * 15),
        includeText: true,
        attributes: ['href'],
      },
      `${reasonPrefix}: extract headlines fallback`,
      25_000
    ).catch(() => ({}));
    const payload = parsePayload(dom);
    const queryDom = payload?.queryDom || payload || {};
    const matches = Array.isArray(queryDom?.matches) ? queryDom.matches : [];
    const normalize = (value: unknown): string =>
      String(value || '')
        .replace(/\s+/g, ' ')
        .trim();
    const blacklist = /^(home|video|watch|live|latest|news|menu)$/i;
    const pathBlacklist =
      /(\/audio\/|\/podcasts?\/|\/video\/|\/videos\/|\/interactive\/|\/cnn-underscored\/)/i;
    const knownArticlePath =
      /(\/news\/(articles|stories)\/|\/article\/|\/world\/[a-z0-9-]+-\d{4}-\d{2}-\d{2}\/)/i;
    const seen = new Set<string>();
    const headlines: Array<{ articleId: string; title: string; url: string }> = [];
    for (const match of matches) {
      if (headlines.length >= safeLimit) break;
      const title = normalize(match?.text);
      const href = normalize(match?.attributes?.href);
      if (!title || title.length < 12) continue;
      if (/[{};]/.test(title)) continue;
      if (/\b(function|const|let|var)\b|=>/i.test(title)) continue;
      const titleWords = title.toLowerCase().match(/[a-z0-9']+/g) || [];
      if (titleWords.length < 4) continue;
      if (blacklist.test(title)) continue;
      if (!href || !/^https?:/i.test(href)) continue;
      try {
        const parsed = new URL(href);
        const pathname = parsed.pathname.toLowerCase();
        if (pathBlacklist.test(pathname)) continue;
        const segments = parsed.pathname.split('/').filter(Boolean);
        let looksLikeArticlePath = knownArticlePath.test(pathname);
        if (!looksLikeArticlePath && segments.length <= 2 && !/\d{4}/.test(pathname)) continue;
        if (segments.length < 2) continue;
        const last = segments[segments.length - 1] || '';
        const slugWords = last.split('-').filter(Boolean);
        const slugLooksSpecific =
          slugWords.length >= 4 && slugWords.every((word: string) => word.length >= 2);
        looksLikeArticlePath =
          looksLikeArticlePath ||
          /\d{4}\/\d{2}\/\d{2}/.test(pathname) ||
          (segments.length >= 3 && slugLooksSpecific);
        if (!looksLikeArticlePath) continue;
      } catch {
        continue;
      }
      const key = title.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      headlines.push({ articleId: deriveArticleIdFromUrl(href, title), title, url: href });
    }
    return {
      fetchedAt: new Date().toISOString(),
      pageUrl: toNonEmptyString(queryDom?.url) || undefined,
      pageTitle: toNonEmptyString(queryDom?.title) || undefined,
      headlineCount: headlines.length,
      headlines,
      extractionMethod: 'query_dom_fallback',
    };
  }

  return {
    fetchedAt: new Date().toISOString(),
    headlineCount: 0,
    headlines: [],
  };
};

const extractArticleFromCurrentPage = async (
  runtime: RuntimeFns,
  target: Target,
  reasonPrefix: string,
  maxParagraphs: number
): Promise<Record<string, unknown>> => {
  const safeMaxParagraphs = Math.max(1, Math.min(20, Math.floor(maxParagraphs)));
  const script = `(() => {
    const MAX_PARAGRAPHS = ${safeMaxParagraphs};
    const normalize = value => String(value || '').replace(/\\s+/g, ' ').trim();
    const simpleHash = value => {
      let hash = 0;
      for (let i = 0; i < value.length; i += 1) {
        hash = (hash * 31 + value.charCodeAt(i)) | 0;
      }
      return Math.abs(hash).toString(36);
    };
    const slugify = value =>
      normalize(value)
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '') || 'article';
    const articleIdFromHref = (href, fallbackTitle) => {
      try {
        const parsed = new URL(href);
        const segments = parsed.pathname.split('/').map(part => part.trim()).filter(Boolean);
        const leaf = segments[segments.length - 1] || fallbackTitle || parsed.hostname;
        const idBase = slugify(leaf);
        const hash = simpleHash(
          String(parsed.hostname + parsed.pathname + parsed.search + parsed.hash).toLowerCase()
        );
        return idBase + '-' + hash;
      } catch {
        const fallback = fallbackTitle || href || 'article';
        return slugify(fallback) + '-' + simpleHash(String(href || fallback).toLowerCase());
      }
    };
    const getText = selectors => {
      for (const selector of selectors) {
        const el = document.querySelector(selector);
        const text = normalize(el?.textContent || '');
        if (text) return text;
      }
      return '';
    };

    const title =
      getText(['article h1', 'main h1', 'h1']) ||
      normalize(document.title || '');
    const byline = getText([
      '[rel="author"]',
      '[class*="byline"]',
      '[data-testid*="byline"]',
      'article header p',
      'article header span'
    ]);
    const publishedAt =
      normalize(
        document.querySelector('time[datetime]')?.getAttribute('datetime') ||
          document.querySelector('meta[property="article:published_time"]')?.getAttribute('content') ||
          ''
      ) || undefined;

    const candidates = Array.from(document.querySelectorAll('article p, main p, p'));
    const paragraphs = [];
    const seen = new Set();
    for (const node of candidates) {
      if (paragraphs.length >= MAX_PARAGRAPHS) break;
      const text = normalize(node?.textContent || '');
      if (!text || text.length < 30) continue;
      const key = text.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      paragraphs.push(text);
    }

    const cleanByline =
      byline &&
      !/\\bfunction\\b|\\bconst\\b|\\blet\\b|\\bvar\\b|=>|[{};]/i.test(byline) &&
      byline.length <= 200
        ? byline
        : undefined;

    const pageUrl = String(location.href || '');
    return {
      articleId: articleIdFromHref(pageUrl, title),
      title,
      url: pageUrl,
      byline: cleanByline,
      publishedAt,
      paragraphCount: paragraphs.length,
      summary: paragraphs[0] || '',
      content: paragraphs.join('\\n\\n')
    };
  })()`;

  try {
    const result = await browserCall(
      runtime,
      'execute_javascript',
      {
        ...toTargetArgs(target),
        code: script,
        timeout: 15_000,
      },
      `${reasonPrefix}: extract article`,
      25_000
    );
    const payload = parsePayload(result);
    if (payload && typeof payload === 'object') {
      return payload as Record<string, unknown>;
    }
  } catch {
    // Fallback for extension/native-messaging instability.
    const [titleDom, paragraphsDom] = await Promise.all([
      browserCall(
        runtime,
        'query_dom',
        {
          ...toTargetArgs(target),
          selector: 'article h1, main h1, h1',
          limit: 1,
          includeText: true,
        },
        `${reasonPrefix}: extract article title fallback`,
        20_000
      ).catch(() => ({})),
      browserCall(
        runtime,
        'query_dom',
        {
          ...toTargetArgs(target),
          selector: 'article p, main p, p',
          limit: Math.max(8, safeMaxParagraphs * 3),
          includeText: true,
        },
        `${reasonPrefix}: extract article paragraphs fallback`,
        20_000
      ).catch(() => ({})),
    ]);
    const titlePayload = parsePayload(titleDom);
    const paragraphsPayload = parsePayload(paragraphsDom);
    const titleQuery = titlePayload?.queryDom || titlePayload || {};
    const paragraphQuery = paragraphsPayload?.queryDom || paragraphsPayload || {};
    const titleMatches = Array.isArray(titleQuery?.matches) ? titleQuery.matches : [];
    const paragraphMatches = Array.isArray(paragraphQuery?.matches) ? paragraphQuery.matches : [];
    const normalize = (value: unknown): string =>
      String(value || '')
        .replace(/\s+/g, ' ')
        .trim();
    const title = normalize(titleMatches[0]?.text || titleQuery?.title || '');
    const paragraphs: string[] = [];
    const seen = new Set<string>();
    for (const match of paragraphMatches) {
      if (paragraphs.length >= safeMaxParagraphs) break;
      const text = normalize(match?.text);
      if (!text || text.length < 30) continue;
      const key = text.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      paragraphs.push(text);
    }
    return {
      title,
      url: toNonEmptyString(paragraphQuery?.url) || toNonEmptyString(titleQuery?.url) || undefined,
      articleId: deriveArticleIdFromUrl(
        toNonEmptyString(paragraphQuery?.url) || toNonEmptyString(titleQuery?.url) || undefined,
        title
      ),
      paragraphCount: paragraphs.length,
      summary: paragraphs[0] || '',
      content: paragraphs.join('\n\n'),
      extractionMethod: 'query_dom_fallback',
    };
  }

  return {};
};

const captureView = async (
  runtime: RuntimeFns,
  appId: string | undefined,
  reasonPrefix: string
): Promise<MinimalNewsActionResult['view'] | undefined> => {
  if (!appId) return undefined;
  const response = await runtime.runTool({
    toolName: 'p1_desktop',
    args: { action: 'view', appId },
    reason: `${reasonPrefix}: capture desktop view`,
    timeoutMs: 20_000,
    hiddenFromConversation: true,
  });
  const viewResult = runtime.unwrapToolResult(response) || {};
  const window = Array.isArray(viewResult.windows) ? viewResult.windows[0] : undefined;
  const vision = window?.vision || viewResult.vision;
  return {
    indexPath: toNonEmptyString(vision?.indexPath),
    indexUri: toNonEmptyString(vision?.indexUri),
    windowId: toNonEmptyString(window?.windowId) || toNonEmptyString(viewResult.windowId),
  };
};

const targetToOutput = (
  target: Target,
  fallbackAppId: string
): Pick<MinimalNewsActionResult, 'windowId' | 'tabId' | 'appId'> => ({
  ...(target.windowId ? { windowId: target.windowId } : {}),
  ...(target.tabId !== undefined ? { tabId: String(target.tabId) } : {}),
  appId: target.appId || fallbackAppId,
});

export const runMinimalNewsWebAction = async (
  context: MinimalNewsActionContext,
  runtime: RuntimeFns,
  config: MinimalNewsConfig
): Promise<MinimalNewsActionResult> => {
  const action = context.action;
  const isStoryAction = STORY_ACTIONS.has(action);
  const isArticleAction = ARTICLE_ACTIONS.has(action);
  if (action !== 'open' && !isStoryAction && !isArticleAction) {
    return {
      success: false,
      action,
      error: `Unsupported action "${action}" for ${context.toolId}.`,
    };
  }

  const waitMsRaw = toFiniteNumber(context.input.waitMs);
  const waitMs =
    waitMsRaw === undefined
      ? DEFAULT_WAIT_MS
      : Math.max(0, Math.min(MAX_WAIT_MS, Math.floor(waitMsRaw)));
  const returnView = context.input.returnView === true;
  const browserType = toNonEmptyString(context.input.browserType);
  const displayNumber = toFiniteNumber(context.input.displayNumber);

  let target: Target = {
    tabId: toTabId(context.input.tabId),
    windowId: toNonEmptyString(context.input.windowId),
  };
  const reasonPrefix = `${context.toolId}:${action}`;
  const targetUrl =
    isStoryAction || isArticleAction ? config.newsUrl || config.baseUrl : config.baseUrl;

  const nav = await ensureTab(runtime, target, targetUrl, reasonPrefix, {
    ...(browserType ? { browserType } : {}),
    ...(displayNumber !== undefined ? { displayNumber } : {}),
  });
  target = extractTarget(nav, target);

  if (waitMs > 0) {
    await runtime.sleep(waitMs);
  }

  const pageInfo = await readPageInfo(runtime, target, reasonPrefix).catch(
    (): { url?: string; title?: string } => ({})
  );
  const output: MinimalNewsActionResult = {
    success: true,
    action,
    url: pageInfo.url || nav.url || targetUrl,
    title: pageInfo.title || nav.title,
    ...targetToOutput(target, config.appId),
    ...(nav.capturePath ? { capturePath: nav.capturePath } : {}),
    ...(nav.screenshotPath ? { screenshotPath: nav.screenshotPath } : {}),
  };

  if (isStoryAction) {
    const data = await extractHeadlines(
      runtime,
      target,
      reasonPrefix,
      config.headlineLimit ?? DEFAULT_HEADLINE_LIMIT,
      config.headlineSelectors ?? [
        'main article h1 a[href]',
        'main article h2 a[href]',
        'main article h3 a[href]',
        'main h2 a[href]',
        'main h3 a[href]',
        'article a[href]',
      ]
    );
    output.data = data;
  }

  if (isArticleAction) {
    const limitRaw = toFiniteNumber(context.input.limit);
    const limit =
      limitRaw === undefined
        ? DEFAULT_ARTICLE_LIMIT
        : Math.max(1, Math.min(10, Math.floor(limitRaw)));
    const maxParagraphsRaw = toFiniteNumber(context.input.maxParagraphs);
    const maxParagraphs =
      maxParagraphsRaw === undefined
        ? DEFAULT_MAX_PARAGRAPHS
        : Math.max(1, Math.min(20, Math.floor(maxParagraphsRaw)));

    const directUrl =
      toNonEmptyString(context.input.articleUrl) || toNonEmptyString(context.input.url);
    const providedUrls = parseStringArray(context.input.articleUrls);
    const initialUrls = [directUrl, ...providedUrls]
      .filter((value): value is string => Boolean(value))
      .filter(value => /^https?:/i.test(value));

    let articleUrls: string[] = Array.from(new Set(initialUrls)).slice(0, limit);
    if (articleUrls.length === 0) {
      const storyData = await extractHeadlines(
        runtime,
        target,
        reasonPrefix,
        limit,
        config.headlineSelectors ?? [
          'main article h1 a[href]',
          'main article h2 a[href]',
          'main article h3 a[href]',
          'main h2 a[href]',
          'main h3 a[href]',
          'article a[href]',
        ]
      );
      const headlines = Array.isArray(storyData.headlines) ? storyData.headlines : [];
      articleUrls = headlines
        .map(entry =>
          typeof entry === 'object' && entry !== null
            ? toNonEmptyString((entry as Record<string, unknown>).url)
            : undefined
        )
        .filter((value): value is string => Boolean(value))
        .filter(value => /^https?:/i.test(value))
        .slice(0, limit);
    }

    const articles: Record<string, unknown>[] = [];
    for (const articleUrl of articleUrls) {
      const articleNav = await ensureTab(runtime, target, articleUrl, reasonPrefix, {
        ...(browserType ? { browserType } : {}),
        ...(displayNumber !== undefined ? { displayNumber } : {}),
      });
      target = extractTarget(articleNav, target);
      await runtime.sleep(900);

      const articleData = await extractArticleFromCurrentPage(
        runtime,
        target,
        reasonPrefix,
        maxParagraphs
      );
      if (Object.keys(articleData).length > 0) {
        articles.push(articleData);
      }
    }

    output.data = {
      fetchedAt: new Date().toISOString(),
      articleCount: articles.length,
      articles,
    };
    if (articles.length > 0) {
      const firstArticle = articles[0] as Record<string, unknown>;
      const articleUrl = toNonEmptyString(firstArticle.url);
      const articleTitle = toNonEmptyString(firstArticle.title);
      if (articleUrl) {
        output.url = articleUrl;
      }
      if (articleTitle) {
        output.title = articleTitle;
      }
    }
    Object.assign(output, targetToOutput(target, config.appId));
  }

  if (returnView) {
    const view = await captureView(runtime, output.appId, reasonPrefix);
    if (view) {
      output.view = view;
    }
  }

  return output;
};
