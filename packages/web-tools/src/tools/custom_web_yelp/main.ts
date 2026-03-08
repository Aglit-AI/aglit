#!/usr/bin/env -S npx ts-node
import { resolveToolInput } from '../custom_web_doordash/shared/args';
import {
  runTool,
  sleep,
  unwrapToolResult,
  finalizeWebToolOutput,
} from '../custom_web_doordash/shared/runtime';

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
};

const BASE_URL = 'https://www.yelp.com';
const DEFAULT_WAIT_MS = 1500;
const NAVIGATION_TIMEOUT_MS = 8000;
const NAVIGATION_TOOL_TIMEOUT_MS = 15000;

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
  };
};

const navigateTo = async (
  url: string,
  input: NormalizedInput,
  reason: string,
  allowTimeout: boolean = false
): Promise<NavigationResult> => {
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
        ...(input.windowId ? { windowId: input.windowId } : {}),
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

  return {
    windowId,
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
    args: { action: 'execute_javascript', windowId, code },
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

  let targetUrl = BASE_URL;
  if (input.action === 'find_food') {
    if (!input.query) {
      throw new Error('query is required for find_food action.');
    }
    targetUrl = buildSearchUrl(input.query, input.location, input.page);
  }
  if (input.action === 'get_restaurant_details') {
    if (!input.restaurantUrl) {
      throw new Error('restaurantUrl is required for get_restaurant_details action.');
    }
    targetUrl = input.restaurantUrl;
  }

  const nav = await navigateTo(targetUrl, input, 'Open Yelp', input.action === 'open');
  await sleep(DEFAULT_WAIT_MS);

  let data: YelpToolOutput['data'] | undefined;
  if (input.action === 'find_food') {
    data = {
      page: input.page,
      restaurants: await collectSearchResults(nav.windowId),
    };
  }
  if (input.action === 'get_restaurant_details') {
    data = {
      restaurant: await collectRestaurantDetails(nav.windowId),
    };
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
