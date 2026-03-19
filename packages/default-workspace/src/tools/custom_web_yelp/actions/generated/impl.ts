import { runTool, unwrapToolResult } from '../../../web-sdk';
import { inferFindFoodQuery } from '../../query-inference';
import type { GeneratedActionContext, GeneratedActionResult } from './types';

const REVIEWS_PAGE_SIZE = 10;
const FETCH_TIMEOUT_MS = 10_000;
const YELP_BASE_URL = 'https://www.yelp.com';
const GEO_BASE_URL = 'https://geocoding-api.open-meteo.com/v1/search';
const YELP_SUGGEST_URL = 'https://www.yelp.com/search_suggest/v2/prefetch';
const LOCATION_COORDINATE_FALLBACKS: Array<{
  pattern: RegExp;
  latitude: number;
  longitude: number;
}> = [
  { pattern: /san\s+francisco|sf\b/i, latitude: 37.77493, longitude: -122.41942 },
  { pattern: /new\s+york|nyc/i, latitude: 40.71278, longitude: -74.00597 },
  { pattern: /los\s+angeles|la\b/i, latitude: 34.05223, longitude: -118.24368 },
  { pattern: /chicago/i, latitude: 41.87811, longitude: -87.6298 },
  { pattern: /seattle/i, latitude: 47.60621, longitude: -122.33207 },
];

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

const toTabId = (value: unknown): string | number | undefined => {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.trunc(value);
  const text = toNonEmptyString(value);
  if (!text) return undefined;
  return /^\d+$/.test(text) ? Number(text) : text;
};

const parsePayload = (result: any): any =>
  result?.returnValue ?? result?.structuredResponse?.result ?? result?.result ?? result;

const browserCall = async (
  action: string,
  args: Record<string, unknown>,
  reason: string,
  timeoutMs = 20_000
): Promise<any> => {
  const response = await runTool({
    toolName: 'p1_browser',
    args: { action, ...args },
    reason,
    timeoutMs,
    hiddenFromConversation: true,
  });
  return unwrapToolResult(response) || {};
};

const navigateToTab = async (
  context: GeneratedActionContext,
  url: string,
  _tabId?: string | number
): Promise<{
  tabId: string;
  url?: string;
  title?: string;
  capturePath?: string;
  screenshotPath?: string;
}> => {
  const navResult = await browserCall(
    'navigate',
    {
      openInNewTab: true,
      ...(toNonEmptyString(context.input.browserType)
        ? { browserType: toNonEmptyString(context.input.browserType) }
        : {}),
      ...(toFiniteNumber(context.input.displayNumber) !== undefined
        ? { displayNumber: toFiniteNumber(context.input.displayNumber) }
        : {}),
      openInBackground: true,
      background: true,
      active: false,
      url,
    },
    `${context.toolId}:${context.action}: navigate`,
    25_000
  );

  const resolvedTabId = toTabId(navResult?.tabId);
  if (resolvedTabId === undefined) {
    throw new Error('Yelp tool could not resolve a browser tabId.');
  }

  return {
    tabId: String(resolvedTabId),
    url: toNonEmptyString(navResult?.url),
    title: toNonEmptyString(navResult?.title),
    capturePath: toNonEmptyString(navResult?.capturePath),
    screenshotPath: toNonEmptyString(navResult?.screenshotPath),
  };
};

const safeJson = async (response: Response): Promise<any> => {
  const text = await response.text();
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`Invalid JSON response (${response.status})`);
  }
};

const fetchWithTimeout = async (
  url: string,
  init: RequestInit,
  timeoutMs = FETCH_TIMEOUT_MS
): Promise<Response> => {
  const controller = new AbortController();
  const timeoutHandle = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } catch (error) {
    if ((error as { name?: string } | undefined)?.name === 'AbortError') {
      throw new Error(`Request timed out after ${timeoutMs}ms`);
    }
    throw error;
  } finally {
    clearTimeout(timeoutHandle);
  }
};

const slugToName = (url: string): string => {
  const slug = url.split('/biz/')[1]?.split('?')[0] || '';
  return slug.split('-').filter(Boolean).slice(0, -1).join(' ').trim();
};

const normalizeBizUrl = (value: string): string => {
  const full = value.startsWith('http') ? value : `${YELP_BASE_URL}${value}`;
  return full.split('?')[0];
};

const geocodeLocation = async (
  location: string
): Promise<{ latitude: number; longitude: number }> => {
  const fallback = LOCATION_COORDINATE_FALLBACKS.find(entry => entry.pattern.test(location));
  const url = `${GEO_BASE_URL}?name=${encodeURIComponent(location)}&count=1&language=en&format=json`;
  try {
    const response = await fetchWithTimeout(url, {
      headers: { accept: 'application/json', 'user-agent': 'aglit-web-tools/1.0' },
    });
    if (response.ok) {
      const body = await safeJson(response);
      const first = Array.isArray(body?.results) ? body.results[0] : undefined;
      const latitude = typeof first?.latitude === 'number' ? first.latitude : undefined;
      const longitude = typeof first?.longitude === 'number' ? first.longitude : undefined;
      if (Number.isFinite(latitude) && Number.isFinite(longitude)) {
        return { latitude, longitude };
      }
    }
  } catch {
    // Fall through to deterministic fallback.
  }
  if (fallback) return { latitude: fallback.latitude, longitude: fallback.longitude };
  throw new Error(`Could not geocode location "${location}"`);
};

const fetchYelpSuggestions = async (
  prefix: string,
  coords: { latitude: number; longitude: number }
): Promise<any[]> => {
  const url = `${YELP_SUGGEST_URL}?prefix=${encodeURIComponent(prefix)}&latitude=${coords.latitude}&longitude=${coords.longitude}&locale=en_US`;
  const response = await fetchWithTimeout(url, {
    headers: { accept: 'application/json', 'user-agent': 'aglit-web-tools/1.0' },
  });
  if (!response.ok) throw new Error(`Yelp suggest API failed (HTTP ${response.status})`);
  const body = await safeJson(response);
  const groups = Array.isArray(body?.response) ? body.response : [];
  return groups.flatMap((group: any) =>
    Array.isArray(group?.suggestions) ? group.suggestions : []
  );
};

const extractBusinessSuggestions = (suggestions: any[]): Array<Record<string, unknown>> => {
  const seen = new Set<string>();
  const restaurants: Array<Record<string, unknown>> = [];

  for (const suggestion of suggestions) {
    if (restaurants.length >= 10) break;
    if (String(suggestion?.type || '').toLowerCase() !== 'business') continue;
    const title = toNonEmptyString(suggestion?.title);
    const redirect = toNonEmptyString(suggestion?.redirect_url);
    if (!title || !redirect) continue;

    const url = normalizeBizUrl(redirect);
    if (seen.has(url)) continue;
    seen.add(url);

    restaurants.push({
      title,
      url,
      address: toNonEmptyString(suggestion?.subtitle),
      categories: toNonEmptyString(suggestion?.query) ? [String(suggestion.query)] : undefined,
    });
  }

  return restaurants;
};

const extractRestaurantsFromSearchTab = async (
  tabId: string
): Promise<Array<Record<string, unknown>>> => {
  const response = await browserCall(
    'execute_javascript',
    {
      tabId,
      code: `(() => {
        const normalize = value => String(value || '').replace(/\\s+/g, ' ').trim();
        const seen = new Set();
        const restaurants = [];
        const links = Array.from(document.querySelectorAll('a[href*="/biz/"]'));

        for (const link of links) {
          if (restaurants.length >= 10) break;
          const href = String(link.href || '');
          if (!href.includes('/biz/')) continue;
          const url = href.split('?')[0];
          if (!url || seen.has(url)) continue;
          seen.add(url);

          const title = normalize(link.textContent || '');
          const row = link.closest('li, article, [role="article"], [class*="container"], [class*="result"]') || link.parentElement;
          const address =
            normalize(row?.querySelector('address, [data-testid*="address"], [class*="secondary"]')?.textContent || '') ||
            undefined;

          restaurants.push({
            title: title || normalize(url.split('/biz/')[1]?.replace(/-/g, ' ') || ''),
            url,
            address,
          });
        }

        return { restaurants };
      })()`,
      timeout: 12_000,
    },
    'custom_web_yelp:find_food:extract_search_results',
    14_000
  ).catch(() => ({}));

  const payload = parsePayload(response) || {};
  const restaurants = Array.isArray(payload?.restaurants) ? payload.restaurants : [];
  return restaurants.filter((item: any) => typeof item?.url === 'string' && item.url.length > 0);
};

const buildFindFoodUrl = (query: string, location: string, page: number): string => {
  const start = Math.max(0, (page - 1) * REVIEWS_PAGE_SIZE);
  const params = new URLSearchParams();
  params.set('find_desc', query);
  params.set('find_loc', location);
  if (start > 0) params.set('start', String(start));
  return `${YELP_BASE_URL}/search?${params.toString()}`;
};

const buildRestaurantDetailUrl = (restaurantUrl: string, page: number): string => {
  const start = Math.max(0, (Math.max(1, page) - 1) * REVIEWS_PAGE_SIZE);
  try {
    const parsed = new URL(restaurantUrl);
    parsed.searchParams.set('start', String(start));
    return parsed.toString();
  } catch {
    return restaurantUrl;
  }
};

const resolveQueryAndLocation = (
  input: Record<string, unknown>
): { query: string; location: string } => {
  const query =
    inferFindFoodQuery({
      query: toNonEmptyString(input.query),
      toolReason: toNonEmptyString(input.toolReason),
      parentToolReason: toNonEmptyString(input.parentToolReason),
    }) || 'restaurants';
  const location = toNonEmptyString(input.location) || 'San Francisco, CA';
  return { query, location };
};

const extractRestaurantDetailsFromTab = async (tabId: string): Promise<Record<string, unknown>> => {
  const response = await browserCall(
    'execute_javascript',
    {
      tabId,
      code: `(() => {
        const normalize = value => String(value || '').replace(/\s+/g, ' ').trim();
        const title = normalize(document.querySelector('h1')?.textContent || document.title || '');
        const description =
          normalize(document.querySelector('meta[name="description"]')?.getAttribute('content') || '') || undefined;

        const reviewCards = Array.from(document.querySelectorAll('article, [data-review-id], [class*="review"]'));
        const reviews = [];
        for (const card of reviewCards) {
          if (reviews.length >= 10) break;
          const text = normalize(
            card.querySelector('[data-testid*="review"], [lang]')?.textContent ||
            card.querySelector('p')?.textContent ||
            ''
          );
          if (!text || text.length < 20) continue;
          const author = normalize(
            card.querySelector('a[href*="/user_details"], [data-testid*="user-name"]')?.textContent || ''
          ) || undefined;
          const date = normalize(
            card.querySelector('time, [class*="date"], [data-testid*="date"]')?.textContent || ''
          ) || undefined;
          reviews.push({ author, text, date });
        }

        const blockedText = normalize(document.body?.innerText || '').toLowerCase();
        const blockedReason =
          blockedText.includes('please enable js and disable any ad blocker') ||
          blockedText.includes('captcha') ||
          blockedText.includes('are you a human')
            ? 'Yelp blocked automated page extraction on this tab.'
            : undefined;

        return {
          title,
          description,
          reviews,
          blockedReason,
          url: String(location.href || ''),
        };
      })()`,
      timeout: 10_000,
    },
    'custom_web_yelp:get_restaurant_details:extract_page',
    12_000
  ).catch(() => ({}));

  const payload = parsePayload(response) || {};
  return payload && typeof payload === 'object' ? payload : {};
};

export const runToolAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  const action = context.action;
  const pageRaw = toFiniteNumber(context.input.page);
  const page = pageRaw === undefined ? 1 : Math.max(1, Math.floor(pageRaw));
  const start = (page - 1) * REVIEWS_PAGE_SIZE;
  const inputTabId = toTabId(context.input.tabId);
  const { query, location } = resolveQueryAndLocation(context.input);

  if (action === 'find_food') {
    const searchUrl = buildFindFoodUrl(query, location, page);
    const tab = await navigateToTab(context, searchUrl, inputTabId);
    let restaurants: Array<Record<string, unknown>> = [];
    let source = 'yelp_search_suggest_api';

    try {
      const coords = await geocodeLocation(location);
      const suggestions = await fetchYelpSuggestions(query, coords);
      restaurants = extractBusinessSuggestions(suggestions);
    } catch {
      restaurants = [];
    }

    if (restaurants.length === 0) {
      restaurants = await extractRestaurantsFromSearchTab(tab.tabId);
      source = 'yelp_search_page';
    }
    if (restaurants.length === 0) {
      throw new Error(`No live Yelp business results found for "${query}" near "${location}".`);
    }

    return {
      success: true,
      action,
      query,
      location,
      url: tab.url || searchUrl,
      title: tab.title || `Yelp search: ${query} in ${location}`,
      tabId: tab.tabId,
      appId: 'yelp',
      ...(tab.capturePath ? { capturePath: tab.capturePath } : {}),
      ...(tab.screenshotPath ? { screenshotPath: tab.screenshotPath } : {}),
      data: {
        page,
        pageSize: REVIEWS_PAGE_SIZE,
        start,
        restaurants,
        source,
      },
    };
  }

  if (action === 'get_restaurant_details') {
    const explicitUrl = toNonEmptyString(context.input.restaurantUrl);
    const normalizedExplicit = explicitUrl ? normalizeBizUrl(explicitUrl) : undefined;
    const lookupPrefix = normalizedExplicit ? slugToName(normalizedExplicit) || query : query;
    let selected: Record<string, unknown> | undefined;
    let source = normalizedExplicit ? 'explicit_restaurant_url' : 'yelp_search_suggest_api';

    if (normalizedExplicit) {
      selected = {
        title:
          slugToName(normalizedExplicit)
            .split(' ')
            .map(part => part.charAt(0).toUpperCase() + part.slice(1))
            .join(' ')
            .trim() || 'Yelp Business',
        url: normalizedExplicit,
        address: undefined,
        categories: query ? [query] : undefined,
      };
    } else {
      try {
        const coords = await geocodeLocation(location);
        const suggestions = await fetchYelpSuggestions(lookupPrefix, coords);
        const restaurants = extractBusinessSuggestions(suggestions);
        selected = restaurants[0];
      } catch {
        selected = undefined;
      }

      if (!selected) {
        const searchTab = await navigateToTab(
          context,
          buildFindFoodUrl(lookupPrefix, location, 1),
          inputTabId
        );
        const searchRestaurants = await extractRestaurantsFromSearchTab(searchTab.tabId);
        selected = searchRestaurants[0];
        source = 'yelp_search_page';
      }
    }

    if (!selected) {
      throw new Error(
        `No live Yelp business details found for "${lookupPrefix}" near "${location}".`
      );
    }

    const detailUrl = buildRestaurantDetailUrl(String(selected.url), page);
    const tab = await navigateToTab(context, detailUrl, inputTabId);
    const extracted = await extractRestaurantDetailsFromTab(tab.tabId);
    const reviews = Array.isArray(extracted?.reviews) ? extracted.reviews : [];

    return {
      success: true,
      action,
      query,
      location,
      url: toNonEmptyString(extracted?.url) || tab.url || detailUrl,
      title: toNonEmptyString(extracted?.title) || String(selected.title),
      tabId: tab.tabId,
      appId: 'yelp',
      ...(tab.capturePath ? { capturePath: tab.capturePath } : {}),
      ...(tab.screenshotPath ? { screenshotPath: tab.screenshotPath } : {}),
      needsUserAction: toNonEmptyString(extracted?.blockedReason) ? true : undefined,
      reason: toNonEmptyString(extracted?.blockedReason),
      data: {
        page,
        pageSize: REVIEWS_PAGE_SIZE,
        start,
        restaurant: {
          title: toNonEmptyString(extracted?.title) || String(selected.title),
          url: toNonEmptyString(extracted?.url) || detailUrl,
          address: toNonEmptyString(selected.address),
          categories: Array.isArray(selected.categories) ? selected.categories : undefined,
          description: toNonEmptyString(extracted?.description),
        },
        reviews,
        pagination: {
          page,
          pageSize: REVIEWS_PAGE_SIZE,
          hasMore: reviews.length >= REVIEWS_PAGE_SIZE,
        },
        reviewSourceUnavailableReason: toNonEmptyString(extracted?.blockedReason),
        source,
      },
    };
  }

  throw new Error(`Unsupported action "${action}" for ${context.toolId}.`);
};
