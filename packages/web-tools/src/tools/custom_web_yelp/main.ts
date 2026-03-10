#!/usr/bin/env -S npx ts-node
import { resolveToolInput } from '../custom_web_doordash/shared/args';
import {
  runTool,
  sleep,
  unwrapToolResult,
  finalizeWebToolOutput,
} from '../custom_web_doordash/shared/runtime';
import { inferFindFoodQuery } from './query-inference';
import { resolveTargetUrl } from './actions/resolve-target-url';
import { runOpenAction } from './actions/open';
import { runFindFoodAction } from './actions/find-food';
import { runGetRestaurantDetailsAction } from './actions/get-restaurant-details';

type BrowserType = 'chrome' | 'safari' | 'firefox' | 'edge';
type YelpAction = 'open' | 'find_food' | 'get_restaurant_details';

type YelpRestaurant = {
  title: string;
  url?: string | null;
  rating?: number | null;
  reviewCount?: number | null;
  price?: string | null;
  categories?: string[];
  address?: string | null;
  neighborhood?: string | null;
  reviewSnippet?: string | null;
  imageUrl?: string | null;
};

type YelpRestaurantDetails = YelpRestaurant & {
  topDishes?: string[];
  reviewSnippets?: string[];
};

type YelpToolOutput = {
  success: boolean;
  action: YelpAction;
  query?: string;
  location?: string;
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
  data?: {
    page?: number;
    restaurants?: YelpRestaurant[];
    restaurant?: YelpRestaurantDetails;
  };
  error?: string;
};

type NavigationResult = {
  windowId: string;
  tabId?: number;
  appId?: string;
  url?: string;
  title?: string;
  capturePath?: string;
  screenshotPath?: string;
};

type ViewSummary = {
  indexPath?: string;
  indexUri?: string;
  windowId?: string;
};

type NormalizedInput = {
  action: YelpAction;
  query?: string;
  location?: string;
  restaurantUrl?: string;
  page: number;
  windowId?: string;
  browserType?: BrowserType;
  displayNumber?: number;
  returnView: boolean;
  toolReason?: string;
  parentToolReason?: string;
};

const BASE_URL = 'https://www.yelp.com';
const DEFAULT_WAIT_MS = 1500;
const NAVIGATION_TIMEOUT_MS = 8000;
const NAVIGATION_TOOL_TIMEOUT_MS = 15000;
const trackedTabIdsByWindowId = new Map<string, number>();

type BrowserTabSummary = {
  url?: string;
  title?: string;
  active?: boolean;
  tabId?: number;
  index?: number;
};

const parseString = (value: unknown): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
};

const parseNumber = (value: unknown): number | undefined => {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  return value;
};

const parseBoolean = (value: unknown): boolean | undefined => {
  if (typeof value !== 'boolean') return undefined;
  return value;
};

const isTimeoutError = (error: unknown): boolean => {
  const message = error instanceof Error ? error.message : String(error);
  const normalized = message.toLowerCase();
  return normalized.includes('timed out') || normalized.includes('timeout');
};

const rememberTrackedTabId = (windowId: string, tabId?: number): number | undefined => {
  if (typeof tabId === 'number' && Number.isFinite(tabId)) {
    trackedTabIdsByWindowId.set(windowId, tabId);
    return tabId;
  }
  return trackedTabIdsByWindowId.get(windowId);
};

const buildBrowserTargetArgs = (windowId: string): { windowId: string; tabId?: number } => {
  const tabId = trackedTabIdsByWindowId.get(windowId);
  return typeof tabId === 'number' ? { windowId, tabId } : { windowId };
};

const normalizeUrlForTabMatch = (value?: string): string => {
  if (!value) return '';
  try {
    const parsed = new URL(value);
    parsed.hash = '';
    return parsed.toString().replace(/\/+$/, '');
  } catch {
    return '';
  }
};

const getUrlPathname = (value?: string): string => {
  if (!value) return '';
  try {
    return new URL(value).pathname.toLowerCase().replace(/\/+$/, '');
  } catch {
    return '';
  }
};

const getUrlHost = (value?: string): string => {
  if (!value) return '';
  try {
    return new URL(value).hostname.toLowerCase();
  } catch {
    return '';
  }
};

const matchesContinueUrlHost = (value: string | undefined, continueUrl: string): boolean => {
  const currentHost = getUrlHost(value);
  const targetHost = getUrlHost(continueUrl);
  if (!currentHost || !targetHost) return false;
  return (
    currentHost === targetHost ||
    currentHost.endsWith(`.${targetHost}`) ||
    targetHost.endsWith(`.${currentHost}`)
  );
};

const selectTrackedTab = (
  tabs: BrowserTabSummary[],
  preferredUrl?: string,
  options?: { preferNewestMatch?: boolean }
): BrowserTabSummary | undefined => {
  if (tabs.length === 0) {
    return undefined;
  }

  const preferredNormalizedUrl = normalizeUrlForTabMatch(preferredUrl);
  const preferredPathname = getUrlPathname(preferredUrl);

  const sortNewestFirst = (items: BrowserTabSummary[]) =>
    [...items].sort(
      (a, b) => (b.index ?? -1) - (a.index ?? -1) || (b.tabId ?? -1) - (a.tabId ?? -1)
    );

  const exactMatches = tabs.filter(
    tab => normalizeUrlForTabMatch(tab.url) === preferredNormalizedUrl
  );
  const pathnameMatches = tabs.filter(
    tab => !!preferredPathname && getUrlPathname(tab.url) === preferredPathname
  );
  const hostMatches = tabs.filter(tab => matchesContinueUrlHost(tab.url, preferredUrl || ''));

  if (options?.preferNewestMatch) {
    const newestExact = sortNewestFirst(exactMatches)[0];
    if (newestExact) return newestExact;
    const newestPath = sortNewestFirst(pathnameMatches)[0];
    if (newestPath) return newestPath;
    const newestHost = sortNewestFirst(hostMatches)[0];
    if (newestHost) return newestHost;
  }

  const activeExact = tabs.find(
    tab => tab.active && normalizeUrlForTabMatch(tab.url) === preferredNormalizedUrl
  );
  if (activeExact) return activeExact;

  const exactMatch = exactMatches[0];
  if (exactMatch) return exactMatch;

  const activePath = tabs.find(
    tab => !!preferredPathname && tab.active && getUrlPathname(tab.url) === preferredPathname
  );
  if (activePath) return activePath;

  const pathnameMatch = pathnameMatches[0];
  if (pathnameMatch) return pathnameMatch;

  const activeHost = tabs.find(
    tab => tab.active && matchesContinueUrlHost(tab.url, preferredUrl || '')
  );
  if (activeHost) return activeHost;

  const hostMatch = hostMatches[0];
  if (hostMatch) return hostMatch;

  return tabs.find(tab => tab.active) || tabs[tabs.length - 1];
};

const listBrowserTabs = async (windowId: string): Promise<BrowserTabSummary[]> => {
  try {
    const response = await runTool({
      toolName: 'p1_browser',
      args: { action: 'list_tabs', windowId },
      reason: 'List browser tabs for Yelp tab tracking',
      timeoutMs: NAVIGATION_TOOL_TIMEOUT_MS,
    });
    const result = unwrapToolResult(response) || {};
    const tabs = Array.isArray((result as any)?.tabs) ? (result as any).tabs : [];
    return tabs
      .filter((tab: any) => tab && typeof tab === 'object')
      .map((tab: any) => ({
        url: parseString(tab.url),
        title: parseString(tab.title),
        active: tab.active === true || tab.isActive === true,
        tabId: typeof tab.tabId === 'number' ? tab.tabId : undefined,
        index: typeof tab.index === 'number' ? tab.index : undefined,
      }));
  } catch {
    return [];
  }
};

const normalizeInput = (raw: Record<string, unknown>): NormalizedInput => {
  const action = (parseString(raw.action) || 'open') as YelpAction;
  const allowed: YelpAction[] = ['open', 'find_food', 'get_restaurant_details'];
  if (!allowed.includes(action)) {
    throw new Error(`Unsupported action "${action}".`);
  }

  const page = parseNumber(raw.page);

  return {
    action,
    query: parseString(raw.query),
    location: parseString(raw.location),
    restaurantUrl: parseString(raw.restaurantUrl),
    page: page && page > 0 ? Math.floor(page) : 1,
    windowId: parseString(raw.windowId),
    browserType: parseString(raw.browserType) as BrowserType | undefined,
    displayNumber: parseNumber(raw.displayNumber),
    returnView: parseBoolean(raw.returnView) ?? false,
    toolReason: parseString(raw.x_aglit_ai_tool_reason) ?? parseString(raw.reason),
    parentToolReason: parseString(process.env.AGLIT_PARENT_TOOL_REASON),
  };
};

const navigateTo = async (
  url: string,
  input: NormalizedInput,
  reason: string,
  allowTimeout: boolean = false
): Promise<NavigationResult> => {
  const explicitBrowserTargetProvided = Boolean(input.windowId);
  const trackedTarget =
    input.windowId && trackedTabIdsByWindowId.has(input.windowId)
      ? buildBrowserTargetArgs(input.windowId)
      : input.windowId
        ? { windowId: input.windowId }
        : {};
  let navResponse: unknown;
  try {
    navResponse = await runTool({
      toolName: 'p1_browser',
      args: {
        action: 'navigate',
        url,
        timeout_ms: NAVIGATION_TIMEOUT_MS,
        openInBackground: true,
        background: true,
        active: false,
        ...trackedTarget,
        ...(input.browserType ? { browserType: input.browserType } : {}),
        ...(input.displayNumber !== undefined ? { displayNumber: input.displayNumber } : {}),
      },
      reason,
      timeoutMs: NAVIGATION_TOOL_TIMEOUT_MS,
    });
  } catch (error) {
    if (allowTimeout && isTimeoutError(error)) {
      return {
        windowId: input.windowId || 'pending',
        url,
      };
    }
    throw error;
  }

  const navResult = unwrapToolResult(navResponse) || {};
  const windowId = navResult.windowId || input.windowId;
  if (!windowId) {
    throw new Error('Browser windowId missing after navigation.');
  }

  const tabs = await listBrowserTabs(windowId);
  const trackedTab = selectTrackedTab(tabs, parseString(navResult.url) || url, {
    preferNewestMatch: !explicitBrowserTargetProvided,
  });
  const tabId = rememberTrackedTabId(windowId, trackedTab?.tabId);

  return {
    windowId,
    ...(typeof tabId === 'number' ? { tabId } : {}),
    appId: navResult.appId,
    url: navResult.url || url,
    title: navResult.title,
    capturePath: navResult.capturePath,
    screenshotPath: navResult.screenshotPath,
  };
};

const runBrowserScript = async (windowId: string, code: string, reason: string) => {
  const response = await runTool({
    toolName: 'p1_browser',
    args: { action: 'execute_javascript', ...buildBrowserTargetArgs(windowId), code },
    reason,
    timeoutMs: NAVIGATION_TOOL_TIMEOUT_MS,
  });
  const result = unwrapToolResult(response);
  return result?.returnValue ?? result?.structuredResponse?.result ?? result?.result ?? result;
};

const captureView = async (appId: string | undefined, reason: string): Promise<ViewSummary> => {
  if (!appId) return {};
  const response = await runTool({
    toolName: 'p1_desktop',
    args: { action: 'view', appId },
    reason,
    timeoutMs: NAVIGATION_TOOL_TIMEOUT_MS,
  });
  const viewResult = unwrapToolResult(response) || {};
  const window = Array.isArray(viewResult.windows) ? viewResult.windows[0] : undefined;
  const vision = window?.vision || viewResult.vision || null;
  return {
    indexPath: vision?.indexPath,
    indexUri: vision?.indexUri,
    windowId: window?.windowId || viewResult.windowId,
  };
};

const buildSearchUrl = (query: string, location?: string, page: number = 1): string => {
  const url = new URL('/search', BASE_URL);
  url.searchParams.set('find_desc', query);
  if (location) url.searchParams.set('find_loc', location);
  if (page > 1) url.searchParams.set('start', String((page - 1) * 10));
  return url.toString();
};

const collectSearchResults = async (windowId: string): Promise<YelpRestaurant[]> => {
  const script = `(() => {
  const normalize = value => (value || '').toString().trim().replace(/\\s+/g, ' ');
  const cleanTitle = value => normalize(value).replace(/^\\d+\\.\\s*/, '');
  const toNumber = value => {
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    const cleaned = normalize(value).replace(/[^0-9.]/g, '');
    const parsed = parseFloat(cleaned);
    return Number.isFinite(parsed) ? parsed : null;
  };
  const normalizeBizUrl = value => {
    const text = normalize(value);
    if (!text) return null;
    try {
      const parsed = new URL(text, location.origin);
      if (!parsed.pathname.includes('/biz/')) return null;
      return location.origin + parsed.pathname.replace(/\\/+$/, '');
    } catch {
      return null;
    }
  };
  const visible = el => {
    if (!(el instanceof Element)) return false;
    const style = window.getComputedStyle(el);
    const rect = el.getBoundingClientRect();
    return style.visibility !== 'hidden' && style.display !== 'none' && rect.width > 1 && rect.height > 1;
  };
  const results = [];
  const seen = new Set();
  const pushResult = entry => {
    if (!entry || !entry.title) return;
    const key = (entry.url || entry.title).toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    results.push(entry);
  };

  const anchors = Array.from(document.querySelectorAll('a[href*="/biz/"]'));
  for (const anchor of anchors) {
    if (!(anchor instanceof HTMLAnchorElement)) continue;
    const href = anchor.getAttribute('href') || '';
    if (!href.includes('/biz/')) continue;
    if (href.includes('/adredir')) continue;
    if (href.includes('show_platform_modal=')) continue;
    const container =
      anchor.closest('[data-testid]') ||
      anchor.closest('[role="article"]') ||
      anchor.closest('li') ||
      anchor.parentElement;
    if (!container || !visible(container)) continue;
    const text = normalize(container.textContent);
    const title = cleanTitle(
      normalize(
        (container.querySelector('h1, h2, h3, h4, [role="heading"]') || container.querySelector('img[alt]'))
          ?.textContent
      ) ||
        normalize(anchor.textContent) ||
        normalize(anchor.getAttribute('aria-label'))
    );
    if (!title || title.length < 2) continue;
    if (/^(order|directions|website|book now)$/i.test(title)) continue;
    const url = normalizeBizUrl(anchor.href);
    if (!url) continue;
    const rating =
      toNumber(
        container &&
          (container.querySelector('[aria-label*="star"], [aria-label*="Stars"], [data-testid*="rating"]')
            ?.getAttribute('aria-label') ||
            container.querySelector('[data-testid*="rating"]')?.textContent)
      ) ||
      (() => {
        const match = text.match(/([0-9]\\.?[0-9]?)\\s*(star|Stars)/i);
        return match ? parseFloat(match[1]) : null;
      })();
    const reviewCount = (() => {
      const match = text.match(/([0-9,]+)\\s+reviews?/i);
      if (!match) return null;
      const parsed = parseInt(match[1].replace(/,/g, ''), 10);
      return Number.isFinite(parsed) ? parsed : null;
    })();
    const priceMatch = text.match(/\\$+/);
    const snippet = Array.from(container.querySelectorAll('p, span'))
      .map(node => normalize(node.textContent))
      .find(value => value && value.length > 25 && !/reviews?|book now|directions|website/i.test(value));
    const categories = Array.from(container.querySelectorAll('span, a'))
      .map(node => normalize(node.textContent))
      .filter(value => value && value.length >= 3 && value.length <= 30)
      .filter(value => /^[A-Za-z&\\s]+$/.test(value))
      .filter(value => !/reviews?|open now|closed|directions|website|delivery|takeout/i.test(value))
      .slice(0, 3);
    const address =
      Array.from(container.querySelectorAll('address, p, span, div'))
        .map(node => normalize(node.textContent))
        .find(value => /\\d{1,5}\\s+.+/.test(value) && !/reviews?/i.test(value)) || null;
    pushResult({
      title,
      url,
      rating,
      reviewCount,
      price: priceMatch ? priceMatch[0] : null,
      categories,
      address,
      neighborhood: null,
      reviewSnippet: snippet || null,
      imageUrl: (container && container.querySelector('img') && container.querySelector('img').src) || null
    });
    if (results.length >= 20) break;
  }

  return { restaurants: results };
})()`;

  const data = await runBrowserScript(windowId, script, 'Collect Yelp restaurants');
  return Array.isArray(data?.restaurants) ? data.restaurants : [];
};

const collectRestaurantDetails = async (
  windowId: string
): Promise<YelpRestaurantDetails | undefined> => {
  const script = `(() => {
  const normalize = value => (value || '').toString().trim().replace(/\\s+/g, ' ');
  const cleanTitle = value => normalize(value).replace(/^\\d+\\.\\s*/, '');
  const dedupeStrings = values => {
    const seen = new Set();
    const out = [];
    for (const raw of values || []) {
      const value = normalize(raw);
      if (!value) continue;
      const key = value.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(value);
    }
    return out;
  };
  const bodyText = normalize(document.body && document.body.textContent);
  const title =
    cleanTitle(normalize(document.querySelector('h1') && document.querySelector('h1').textContent)) ||
    cleanTitle(normalize(document.title.replace(/\\s*-\\s*Yelp.*$/i, '')));
  const rating = (() => {
    const aria = document.querySelector('[aria-label*="star"], [aria-label*="Stars"]');
    const text = aria && aria.getAttribute('aria-label');
    const match = normalize(text).match(/([0-9]\\.?[0-9]?)/);
    return match ? parseFloat(match[1]) : null;
  })();
  const reviewCount = (() => {
    const match = bodyText.match(/([0-9,]+)\\s+reviews?/i);
    if (!match) return null;
    const parsed = parseInt(match[1].replace(/,/g, ''), 10);
    return Number.isFinite(parsed) ? parsed : null;
  })();
  const price = (() => {
    const match = bodyText.match(/\\$+/);
    return match ? match[0] : null;
  })();
  const categories = dedupeStrings(
    Array.from(document.querySelectorAll('a[href*="/search?"], button, span'))
      .map(node => normalize(node.textContent))
      .filter(value => value.length >= 3 && value.length <= 30)
      .filter(value => /^[A-Za-z&\\s]+$/.test(value))
      .filter(value => !/reviews?|write a review|save|share|phone number/i.test(value))
  ).slice(0, 5);
  const address =
    dedupeStrings(
      Array.from(document.querySelectorAll('address, p, span, div'))
        .map(node => normalize(node.textContent))
        .filter(value => /\\d{1,5}\\s+.+/.test(value))
    )[0] || null;
  const topDishes = dedupeStrings(
    Array.from(document.querySelectorAll('h2, h3, h4, [role="heading"], li, p, span'))
      .map(node => normalize(node.textContent))
      .filter(value => value.length >= 3 && value.length <= 80)
      .filter(value => !/write a review|collections|people also searched|hours updated|menu|see all photos/i.test(value))
      .filter(value => /dish|ramen|pizza|burger|taco|sushi|salad|sandwich|pasta|bowl|dumpling|noodle|roll|birria|curry|pho|shawarma/i.test(value))
  ).slice(0, 8);
  const reviewSnippets = dedupeStrings(
    Array.from(document.querySelectorAll('p, span'))
      .map(node => normalize(node.textContent))
      .filter(value => value.length >= 50 && value.length <= 240)
      .filter(value => !/cookie|privacy|terms/i.test(value))
  ).slice(0, 3);

  return {
    restaurant: {
      title,
      url: location.href,
      rating,
      reviewCount,
      price,
      categories,
      address,
      topDishes,
      reviewSnippets,
      imageUrl: (document.querySelector('img') && document.querySelector('img').src) || null
    }
  };
})()`;

  const data = await runBrowserScript(windowId, script, 'Collect Yelp restaurant details');
  return data?.restaurant;
};

const run = async () => {
  const rawInput = resolveToolInput();
  const input = normalizeInput(rawInput);
  const resolvedQuery = inferFindFoodQuery({
    query: input.query,
    toolReason: input.toolReason,
    parentToolReason: input.parentToolReason,
  });
  if (input.action === 'find_food') {
    input.query = resolvedQuery;
  }
  const targetUrl = resolveTargetUrl(input, BASE_URL, buildSearchUrl);

  const nav = await navigateTo(targetUrl, input, 'Open Yelp', input.action === 'open');
  await sleep(DEFAULT_WAIT_MS);

  let data: YelpToolOutput['data'] | undefined;
  if (input.action === 'find_food') {
    data = (await runFindFoodAction(nav.windowId, input.page, collectSearchResults)) as any;
  }
  if (input.action === 'get_restaurant_details') {
    data = (await runGetRestaurantDetailsAction(nav.windowId, collectRestaurantDetails)) as any;
  }
  if (input.action === 'open') {
    data = (await runOpenAction()) as any;
  }

  const view = input.returnView ? await captureView(nav.appId, 'Capture Yelp view') : undefined;

  const output: YelpToolOutput = {
    success: true,
    action: input.action,
    query: input.query,
    location: input.location,
    url: nav.url,
    title: nav.title,
    windowId: nav.windowId,
    ...(typeof nav.tabId === 'number' ? { tabId: String(nav.tabId) } : {}),
    appId: nav.appId,
    capturePath: nav.capturePath,
    screenshotPath: nav.screenshotPath,
    view,
    data,
  };

  console.log(JSON.stringify(finalizeWebToolOutput(output), null, 2));
  process.exit(0);
};

run().catch(error => {
  console.error('[custom_web_yelp] Failed:', error);
  const output: YelpToolOutput = {
    success: false,
    action: 'open',
    error: error instanceof Error ? error.message : String(error),
  };
  console.log(JSON.stringify(finalizeWebToolOutput(output), null, 2));
  process.exit(1);
});
