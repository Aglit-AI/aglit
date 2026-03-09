#!/usr/bin/env -S npx ts-node
import { resolveToolInput } from './shared/args';
import { runTool, sleep, unwrapToolResult, finalizeWebToolOutput } from './shared/runtime';

type BrowserType = 'chrome' | 'safari' | 'firefox' | 'edge';
type DoordashAction = 'open' | 'find_food' | 'make_cart';
type LoginState = 'signed_in' | 'signed_out' | 'unknown';
type CartMode = 'cart_created' | 'checklist_only' | 'top_dishes_only';

type DoorDashRestaurant = {
  title: string;
  url?: string | null;
  rating?: number | null;
  price?: string | null;
  deliveryTime?: string | null;
  imageUrl?: string | null;
};

type DoorDashMenuItem = {
  name: string;
  price?: string | null;
};

type DoorDashCartItemResult = {
  requestedName: string;
  added: boolean;
  matchedName?: string | null;
  price?: string | null;
  reason?: string;
};

type DoorDashToolOutput = {
  success: boolean;
  action: DoordashAction;
  query?: string;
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
    restaurants?: DoorDashRestaurant[];
    restaurant?: {
      title?: string;
      url?: string;
      imageUrl?: string | null;
    };
    loginState?: LoginState;
    mode?: CartMode;
    menuItems?: DoorDashMenuItem[];
    topDishes?: string[];
    cartChecklist?: Array<{ name: string; selected: boolean; source: string }>;
    itemsAdded?: DoorDashCartItemResult[];
    itemsSkipped?: DoorDashCartItemResult[];
    note?: string;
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
  action: DoordashAction;
  query?: string;
  restaurantName?: string;
  restaurantUrl?: string;
  items: string[];
  maxItems: number;
  page: number;
  windowId?: string;
  browserType?: BrowserType;
  displayNumber?: number;
  returnView: boolean;
};

const BASE_URL = 'https://www.doordash.com';
const DEFAULT_WAIT_MS = 1500;
const PAGE_WAIT_MS = 1400;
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

const normalizeStringList = (value: unknown): string[] => {
  if (!Array.isArray(value)) return [];
  return value.map(entry => (typeof entry === 'string' ? entry.trim() : '')).filter(Boolean);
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
      reason: 'List browser tabs for DoorDash tab tracking',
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
  const action = (parseString(raw.action) || 'open') as DoordashAction;
  const allowed: DoordashAction[] = ['open', 'find_food', 'make_cart'];
  if (!allowed.includes(action)) {
    throw new Error(`Unsupported action "${action}".`);
  }

  const page = parseNumber(raw.page);
  const maxItems = parseNumber(raw.maxItems);

  return {
    action,
    query: parseString(raw.query),
    restaurantName: parseString(raw.restaurantName),
    restaurantUrl: parseString(raw.restaurantUrl),
    items: normalizeStringList(raw.items),
    maxItems: maxItems && maxItems > 0 ? Math.min(Math.floor(maxItems), 12) : 5,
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

const clickNextPage = async (windowId: string | undefined, page: number): Promise<boolean> => {
  const jsCode = `(() => {
  const selectors = [
    '[aria-label="Next"]',
    '[aria-label="Next page"]',
    'a[rel="next"]',
    'button[aria-label*="next" i]',
    '[data-testid="pagination-next"]',
    '.pagination-next'
  ];

  for (const selector of selectors) {
    const next = document.querySelector(selector);
    if (next && next instanceof HTMLElement) {
      next.click();
      return { success: true, selector };
    }
  }

  const allButtons = Array.from(document.querySelectorAll('button, a, [role="button"]'));
  for (const btn of allButtons) {
    const label = btn.getAttribute('aria-label')?.toLowerCase() || '';
    const text = btn.textContent?.toLowerCase() || '';
    if ((label.includes('next') || text === 'next') && !label.includes('previous')) {
      if (btn instanceof HTMLElement) {
        btn.click();
        return { success: true, method: 'text-match' };
      }
    }
  }

  return { success: false };
})()`;

  const result = await runBrowserScript(
    windowId || '',
    jsCode,
    `Navigate to DoorDash page ${page}`
  );
  return Boolean(result?.success);
};

const buildSearchUrl = (query: string): string => {
  return `${BASE_URL}/search/store/${encodeURIComponent(query)}`;
};

const normalizeRestaurantName = (value?: string | null): string =>
  (value || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\b(restaurant|grill|bar|kitchen|cafe|and|the)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

const restaurantTitlesLikelyMatch = (
  expectedTitle?: string | null,
  actualTitle?: string | null
): boolean => {
  const expected = normalizeRestaurantName(expectedTitle);
  const actual = normalizeRestaurantName(actualTitle);
  if (!expected || !actual) return true;
  if (expected === actual || expected.includes(actual) || actual.includes(expected)) {
    return true;
  }
  const expectedTokens = new Set(expected.split(' ').filter(token => token.length >= 3));
  const actualTokens = new Set(actual.split(' ').filter(token => token.length >= 3));
  if (expectedTokens.size === 0 || actualTokens.size === 0) return false;
  let shared = 0;
  for (const token of expectedTokens) {
    if (actualTokens.has(token)) shared += 1;
  }
  return shared >= Math.min(2, expectedTokens.size, actualTokens.size);
};

const collectRestaurants = async (windowId: string): Promise<DoorDashRestaurant[]> => {
  const script = `(() => {
  const normalize = value => (value || '').toString().trim().replace(/\\s+/g, ' ');
  const toNumber = value => {
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    const cleaned = normalize(value).replace(/[^0-9.]/g, '');
    const parsed = parseFloat(cleaned);
    return Number.isFinite(parsed) ? parsed : null;
  };
  const pushResult = (results, seen, entry) => {
    if (!entry || !entry.title) return;
    const key = (entry.url || entry.title).toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    results.push(entry);
  };
  const addFromItem = (results, seen, item) => {
    if (!item || typeof item !== 'object') return;
    const title = normalize(
      item.name ||
        item.title ||
        item.storeName ||
        item.displayName ||
        item.businessName ||
        item.merchantName ||
        item.shortName
    );
    if (!title) return;
    const slug = item.slug || item.storeSlug || item.store_slug;
    const id = item.id || item.storeId || item.store_id || item.merchantId || item.merchant_id;
    const url =
      item.url ||
      item.storeUrl ||
      (slug && id ? location.origin + '/store/' + slug + '/' + id : null) ||
      (slug ? location.origin + '/store/' + slug : null);
    const rating =
      toNumber(item.ratingValue) ||
      toNumber(item.aggregateRating && item.aggregateRating.ratingValue) ||
      toNumber(item.averageRating) ||
      toNumber(item.rating) ||
      toNumber(item.reviewRating);
    const price = normalize(
      item.priceRange || item.priceRangeString || item.price || item.priceLevel
    );
    const deliveryTime = normalize(
      item.deliveryTime ||
        item.deliveryTimeMinutes ||
        item.deliveryEta ||
        (item.asapMinutes ? item.asapMinutes + ' min' : '')
    );
    pushResult(results, seen, {
      title,
      url,
      rating,
      price: price || null,
      deliveryTime: deliveryTime || null,
      imageUrl: normalize(item.imageUrl || item.coverImgUrl || item.storeHeaderImageUrl) || null
    });
  };

  const results = [];
  const seen = new Set();
  const globals = [
    window.__NEXT_DATA__,
    window.__INITIAL_STATE__,
    window.__PRELOADED_STATE__,
    window.__APOLLO_STATE__
  ];

  for (const global of globals) {
    if (!global || typeof global !== 'object') continue;
    const stack = [global];
    let scanned = 0;
    while (stack.length && scanned < 4000) {
      const node = stack.pop();
      scanned += 1;
      if (!node || typeof node !== 'object') continue;
      if (Array.isArray(node)) {
        for (const item of node) stack.push(item);
        continue;
      }
      addFromItem(results, seen, node);
      if (Array.isArray(node.storeResults)) {
        for (const item of node.storeResults) addFromItem(results, seen, item.store || item);
      }
      if (Array.isArray(node.stores)) {
        for (const item of node.stores) addFromItem(results, seen, item.store || item);
      }
      if (Array.isArray(node.results)) {
        for (const item of node.results) addFromItem(results, seen, item.store || item);
      }
      for (const value of Object.values(node)) {
        stack.push(value);
      }
    }
  }

  const cards = Array.from(
    document.querySelectorAll(
      '[data-testid*="store"], [data-anchor-id*="Store"], [data-store-id], a[href*="/store/"]'
    )
  );

  for (const rawCard of cards) {
    const card = rawCard.closest('a') || rawCard;
    if (!(card instanceof HTMLElement)) continue;
    const text = normalize(card.textContent);
    const title =
      normalize(card.querySelector('[role="heading"]')?.textContent) ||
      normalize(card.querySelector('h1, h2, h3, h4')?.textContent) ||
      normalize(card.getAttribute('aria-label')) ||
      text.split('•')[0]?.trim();
    if (!title) continue;
    const url =
      (card instanceof HTMLAnchorElement ? card.href : null) ||
      card.querySelector('a')?.href ||
      null;
    const rating =
      toNumber(card.querySelector('[data-testid*="rating"]')?.textContent) ||
      (() => {
        const match = text.match(/\\b([0-9]\\.?[0-9]?)\\b/);
        return match ? parseFloat(match[1]) : null;
      })();
    const price = normalize(card.querySelector('[data-testid*="price"]')?.textContent) || null;
    const deliveryTime =
      normalize(card.querySelector('[data-testid*="delivery"]')?.textContent) ||
      (() => {
        const match = text.match(/(\\d+\\s*-\\s*\\d+\\s*min|\\d+\\s*min)/i);
        return match ? match[0] : null;
      })();
    const imageUrl = (card.querySelector('img') && card.querySelector('img').src) || null;
    pushResult(results, seen, { title, url, rating, price, deliveryTime, imageUrl });
    if (results.length >= 24) break;
  }

  return { restaurants: results };
})()`;

  const attempts = 3;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const data = await runBrowserScript(windowId, script, 'Collect DoorDash restaurants');
    if (Array.isArray(data?.restaurants) && data.restaurants.length > 0) {
      return data.restaurants;
    }
    await sleep(800);
  }
  return [];
};

const detectLoginState = async (windowId: string): Promise<LoginState> => {
  const script = `(() => {
  const normalize = value => (value || '').toString().trim().toLowerCase();
  const texts = Array.from(document.querySelectorAll('button, a, [role="button"]')).map(node =>
    normalize(node.getAttribute('aria-label') || node.textContent)
  );
  const hasSignedOutSignal = texts.some(text => text.includes('sign in') || text.includes('log in'));
  const hasSignedInSignal = texts.some(
    text =>
      text.includes('account') ||
      text.includes('profile') ||
      text.includes('orders') ||
      text.includes('addresses')
  );
  if (hasSignedInSignal) return { loginState: 'signed_in' };
  if (hasSignedOutSignal) return { loginState: 'signed_out' };
  return { loginState: 'unknown' };
})()`;
  const result = await runBrowserScript(windowId, script, 'Detect DoorDash login state');
  return (result?.loginState as LoginState | undefined) || 'unknown';
};

const collectRestaurantMenu = async (
  windowId: string
): Promise<{
  restaurant?: { title?: string; url?: string; imageUrl?: string | null };
  menuItems: DoorDashMenuItem[];
  topDishes: string[];
}> => {
  const script = `(() => {
  const normalize = value => (value || '').toString().trim().replace(/\\s+/g, ' ');
  const dedupe = values => {
    const seen = new Set();
    const out = [];
    for (const value of values) {
      const normalized = normalize(value);
      if (!normalized) continue;
      const key = normalized.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(normalized);
    }
    return out;
  };
  const title =
    normalize(document.querySelector('h1')?.textContent) ||
    normalize(document.title.replace(/\\s*\\|.*$/, ''));
  const imageUrl = (document.querySelector('img') && document.querySelector('img').src) || null;
  const menuItems = [];
  const pushItem = item => {
    if (!item || !item.name) return;
    if (menuItems.some(existing => existing.name.toLowerCase() === item.name.toLowerCase())) return;
    menuItems.push(item);
  };

  const nodes = Array.from(document.querySelectorAll('button, [role="button"], li, article, section, div'));
  for (const node of nodes) {
    const text = normalize(node.textContent);
    if (!text || text.length < 3 || text.length > 180) continue;
    const heading =
      normalize(node.querySelector('[role="heading"]')?.textContent) ||
      normalize(node.querySelector('h2, h3, h4')?.textContent) ||
      '';
    const priceMatch = text.match(/\\$\\s?\\d+(?:\\.\\d{2})?/);
    const nameCandidate = heading || text.split('$')[0]?.split('Add')[0]?.trim();
    if (!nameCandidate) continue;
    if (/sign in|checkout|delivery|pickup|schedule|cart/i.test(nameCandidate)) continue;
    if (nameCandidate.length > 80) continue;
    pushItem({
      name: nameCandidate,
      price: priceMatch ? priceMatch[0].replace(/\\s+/g, '') : null
    });
    if (menuItems.length >= 24) break;
  }

  const topDishes = dedupe(menuItems.map(item => item.name)).slice(0, 8);
  return {
    restaurant: { title, url: location.href, imageUrl },
    menuItems,
    topDishes
  };
})()`;

  const result = await runBrowserScript(windowId, script, 'Collect DoorDash menu');
  return {
    restaurant: result?.restaurant,
    menuItems: Array.isArray(result?.menuItems) ? result.menuItems : [],
    topDishes: Array.isArray(result?.topDishes) ? result.topDishes : [],
  };
};

const buildDesiredItems = (
  requestedItems: string[],
  topDishes: string[],
  menuItems: DoorDashMenuItem[],
  maxItems: number
): string[] =>
  buildChecklist(requestedItems, topDishes, menuItems, maxItems).map(entry => entry.name);

const addMenuItemToCart = async (
  windowId: string,
  requestedName: string
): Promise<DoorDashCartItemResult> => {
  const script = `(() => {
  const normalize = value => (value || '').toString().trim().replace(/\\s+/g, ' ');
  const normalizeForMatch = value => normalize(value).toLowerCase();
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const visible = el => {
    if (!(el instanceof Element)) return false;
    const style = window.getComputedStyle(el);
    const rect = el.getBoundingClientRect();
    return style.visibility !== 'hidden' && style.display !== 'none' && rect.width > 1 && rect.height > 1;
  };
  const clickElement = el => {
    if (!(el instanceof HTMLElement)) return false;
    el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
    el.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    el.click();
    return true;
  };
  const parsePrice = text => {
    const match = normalize(text).match(/\\$\\s?\\d+(?:\\.\\d{2})?/);
    return match ? match[0].replace(/\\s+/g, '') : null;
  };
  const getCartCount = () => {
    const sources = Array.from(document.querySelectorAll(
      '[data-testid*="cart"], [aria-label*="cart" i], a[href*="/cart"], button[aria-label*="cart" i]'
    ));
    for (const node of sources) {
      const text = normalize((node.getAttribute && node.getAttribute('aria-label')) || node.textContent);
      const match = text.match(/(\\d+)/);
      if (match) {
        const parsed = parseInt(match[1], 10);
        if (Number.isFinite(parsed)) return parsed;
      }
    }
    return null;
  };
  const getDialog = () =>
    Array.from(document.querySelectorAll('[role="dialog"], dialog, [aria-modal="true"], [data-testid*="modal"]'))
      .filter(visible)
      .reverse()[0] || null;
  const chooseRequiredOptions = async root => {
    const groups = Array.from(root.querySelectorAll('fieldset, [role="radiogroup"], [role="group"]'));
    for (const group of groups) {
      const groupText = normalize(group.textContent).toLowerCase();
      const isRequired = /required|choose 1|select 1|must choose|pick 1/.test(groupText);
      const checked = group.querySelector('input:checked, [aria-checked="true"], [data-selected="true"]');
      if (checked) continue;
      const candidates = Array.from(group.querySelectorAll('label, button, [role="radio"], [role="checkbox"], input'))
        .filter(visible)
        .filter(node => !(node instanceof HTMLInputElement && node.disabled))
        .filter(node => {
          const text = normalize(node.textContent || (node.getAttribute && node.getAttribute('aria-label')) || '');
          return text && !/remove|minus|decrease|close|cancel/i.test(text);
        });
      if (!isRequired && candidates.length === 0) continue;
      const target = candidates[0];
      if (target instanceof HTMLElement) {
        clickElement(target.closest('label, button, [role="radio"], [role="checkbox"]') || target);
        await wait(120);
      }
    }
  };
  const findSubmitButton = root => {
    const buttons = Array.from(root.querySelectorAll('button, [role="button"]')).filter(visible);
    return buttons.find(button => {
      const text = normalize(button.textContent || (button.getAttribute && button.getAttribute('aria-label')) || '');
      return /add to cart|add to order|update item|save item|add item/i.test(text);
    }) || null;
  };
  const itemName = ${JSON.stringify(requestedName)};
  const itemKey = normalizeForMatch(itemName);
  const itemTokens = itemKey.split(/\\s+/).filter(token => token.length >= 3);
  const candidates = Array.from(document.querySelectorAll('button, [role="button"], a, article, li, section, div'))
    .filter(visible)
    .map(node => {
      const text = normalize((node.getAttribute && node.getAttribute('aria-label')) || node.textContent);
      if (!text || text.length < 3 || text.length > 220) return null;
      const normalized = text.toLowerCase();
      let score = 0;
      if (normalized.includes(itemKey)) score += 10;
      for (const token of itemTokens) {
        if (normalized.includes(token)) score += 2;
      }
      if (/\\$\\s?\\d/.test(text)) score += 1;
      if (/add|customize|choose/i.test(text)) score += 1;
      if (/checkout|delivery|pickup|cart|group order|schedule/i.test(normalized)) score -= 6;
      if (score <= 0) return null;
      const clickable =
        node.closest('button, [role="button"], a') ||
        node.querySelector('button, [role="button"], a') ||
        node;
      return {
        node,
        clickable,
        text,
        score,
        price: parsePrice(text),
      };
    })
    .filter(Boolean)
    .sort((left, right) => {
      if (right.score !== left.score) return right.score - left.score;
      return left.text.length - right.text.length;
    });
  const best = candidates[0];
  if (!best || !(best.clickable instanceof HTMLElement)) {
    return { added: false, requestedName: itemName, reason: 'item_not_found' };
  }

  const beforeCount = getCartCount();
  clickElement(best.clickable);
  await wait(700);

  const dialog = getDialog();
  if (dialog) {
    await chooseRequiredOptions(dialog);
    await wait(150);
    const submit = findSubmitButton(dialog);
    if (submit instanceof HTMLElement) {
      clickElement(submit);
    }
  } else {
    const nearbyAddButton = Array.from(
      (best.node instanceof Element ? best.node : document).querySelectorAll('button, [role="button"]')
    )
      .filter(visible)
      .find(button => /add to cart|add to order|add item/i.test(normalize(button.textContent)));
    if (nearbyAddButton instanceof HTMLElement) {
      clickElement(nearbyAddButton);
    }
  }

  await wait(1200);
  const afterCount = getCartCount();
  const bodyText = normalize(document.body && document.body.textContent).toLowerCase();
  const added =
    (typeof beforeCount === 'number' && typeof afterCount === 'number' && afterCount > beforeCount) ||
    /added to cart|added to order|added your item|item added/i.test(bodyText) ||
    !getDialog();

  return {
    requestedName: itemName,
    added,
    matchedName: normalize(best.text.split('$')[0] || itemName) || itemName,
    price: best.price,
    reason: added ? undefined : 'add_action_not_confirmed',
  };
})()`;

  const result = await runBrowserScript(
    windowId,
    script,
    `Add "${requestedName}" to DoorDash cart`
  );
  return {
    requestedName,
    added: result?.added === true,
    matchedName: typeof result?.matchedName === 'string' ? result.matchedName : null,
    price: typeof result?.price === 'string' ? result.price : null,
    reason: typeof result?.reason === 'string' ? result.reason : undefined,
  };
};

const addItemsToCart = async (
  windowId: string,
  itemNames: string[]
): Promise<{ itemsAdded: DoorDashCartItemResult[]; itemsSkipped: DoorDashCartItemResult[] }> => {
  const itemsAdded: DoorDashCartItemResult[] = [];
  const itemsSkipped: DoorDashCartItemResult[] = [];

  for (const itemName of itemNames) {
    const result = await addMenuItemToCart(windowId, itemName);
    if (result.added) {
      itemsAdded.push(result);
    } else {
      itemsSkipped.push(result);
    }
    await sleep(700);
  }

  return { itemsAdded, itemsSkipped };
};

const scoreRestaurantMatch = (
  restaurant: DoorDashRestaurant,
  query?: string,
  restaurantName?: string
): number => {
  const title = restaurant.title.toLowerCase();
  let score = 0;
  if (restaurantName && title.includes(restaurantName.toLowerCase())) score += 5;
  if (query) {
    for (const token of query.toLowerCase().split(/\s+/).filter(Boolean)) {
      if (title.includes(token)) score += 1;
    }
  }
  if (typeof restaurant.rating === 'number') score += restaurant.rating / 10;
  return score;
};

const selectRestaurant = (
  restaurants: DoorDashRestaurant[],
  input: NormalizedInput
): DoorDashRestaurant | undefined => {
  return [...restaurants].sort(
    (left, right) =>
      scoreRestaurantMatch(right, input.query, input.restaurantName) -
      scoreRestaurantMatch(left, input.query, input.restaurantName)
  )[0];
};

const buildChecklist = (
  requestedItems: string[],
  topDishes: string[],
  menuItems: DoorDashMenuItem[],
  maxItems: number
) => {
  const deduped = new Set<string>();
  const out: Array<{ name: string; selected: boolean; source: string }> = [];

  for (const name of requestedItems) {
    const key = name.toLowerCase();
    if (deduped.has(key)) continue;
    deduped.add(key);
    out.push({ name, selected: false, source: 'suggested' });
    if (out.length >= maxItems) return out;
  }

  for (const name of topDishes) {
    const key = name.toLowerCase();
    if (deduped.has(key)) continue;
    deduped.add(key);
    out.push({ name, selected: false, source: 'top_dish' });
    if (out.length >= maxItems) return out;
  }

  for (const item of menuItems) {
    const key = item.name.toLowerCase();
    if (deduped.has(key)) continue;
    deduped.add(key);
    out.push({ name: item.name, selected: false, source: 'menu' });
    if (out.length >= maxItems) return out;
  }

  return out;
};

const run = async () => {
  const rawInput = resolveToolInput();
  const input = normalizeInput(rawInput);

  let targetUrl = BASE_URL;
  if (input.action === 'find_food') {
    if (!input.query) {
      throw new Error('query is required for find_food action.');
    }
    targetUrl = buildSearchUrl(input.query);
  }
  if (input.action === 'make_cart' && input.restaurantUrl) {
    targetUrl = input.restaurantUrl;
  }
  if (input.action === 'make_cart' && !input.restaurantUrl) {
    if (!input.query) {
      throw new Error('query or restaurantUrl is required for make_cart action.');
    }
    targetUrl = buildSearchUrl(input.query);
  }

  let nav = await navigateTo(targetUrl, input, 'Open DoorDash', input.action === 'open');
  await sleep(DEFAULT_WAIT_MS);

  let data: DoorDashToolOutput['data'] | undefined;

  if (input.action === 'find_food') {
    if (input.page > 1) {
      for (let currentPage = 2; currentPage <= input.page; currentPage += 1) {
        const advanced = await clickNextPage(nav.windowId, currentPage);
        if (!advanced) {
          throw new Error(`Unable to move to page ${currentPage}.`);
        }
        await sleep(PAGE_WAIT_MS);
      }
    }
    data = {
      page: input.page,
      restaurants: await collectRestaurants(nav.windowId),
    };
  }

  if (input.action === 'make_cart') {
    let selectedRestaurant = input.restaurantUrl
      ? {
          title: input.restaurantName || '',
          url: input.restaurantUrl,
        }
      : undefined;

    if (!selectedRestaurant) {
      const restaurants = await collectRestaurants(nav.windowId);
      const picked = selectRestaurant(restaurants, input);
      if (!picked?.url) {
        throw new Error('Unable to resolve a DoorDash restaurant for make_cart.');
      }
      selectedRestaurant = {
        title: picked.title,
        url: picked.url,
      };
      nav = await navigateTo(
        picked.url,
        { ...input, windowId: nav.windowId },
        'Open DoorDash restaurant'
      );
      await sleep(DEFAULT_WAIT_MS);
    }

    if (!selectedRestaurant) {
      throw new Error('Unable to resolve a DoorDash restaurant for make_cart.');
    }

    const loginState = await detectLoginState(nav.windowId);
    const menu = await collectRestaurantMenu(nav.windowId);
    const restaurantMismatch = !restaurantTitlesLikelyMatch(
      selectedRestaurant.title,
      menu.restaurant?.title
    );
    const desiredItems = buildDesiredItems(
      input.items,
      menu.topDishes,
      menu.menuItems,
      input.maxItems
    );
    const cartChecklist = buildChecklist(
      input.items,
      menu.topDishes,
      menu.menuItems,
      input.maxItems
    );
    let mode: CartMode = loginState === 'signed_in' ? 'checklist_only' : 'top_dishes_only';
    let note =
      loginState === 'signed_in'
        ? 'Attempted to add suggested items to the DoorDash cart without placing any order.'
        : 'Signed-in DoorDash session not detected. Returning top dishes/checklist only and not attempting any order flow.';
    let itemsAdded: DoorDashCartItemResult[] = [];
    let itemsSkipped: DoorDashCartItemResult[] = [];

    if (restaurantMismatch) {
      note =
        'DoorDash opened a restaurant page that does not plausibly match the intended place. Returning checklist context only and not attempting any add-to-cart flow.';
    } else if (loginState === 'signed_in' && desiredItems.length > 0) {
      const cartResults = await addItemsToCart(nav.windowId, desiredItems);
      itemsAdded = cartResults.itemsAdded;
      itemsSkipped = cartResults.itemsSkipped;
      mode = itemsAdded.length > 0 ? 'cart_created' : 'checklist_only';
      if (itemsAdded.length === 0) {
        note =
          'DoorDash sign-in was detected, but no items could be confidently added. Returning a checklist only and not placing any order.';
      }
    }

    data = {
      restaurant: {
        title: menu.restaurant?.title || selectedRestaurant.title,
        url: menu.restaurant?.url || selectedRestaurant.url,
        imageUrl: menu.restaurant?.imageUrl || null,
      },
      loginState,
      mode,
      menuItems: menu.menuItems,
      topDishes: menu.topDishes,
      cartChecklist,
      itemsAdded,
      itemsSkipped,
      note,
    };
  }

  const view = input.returnView ? await captureView(nav.appId, 'Capture DoorDash view') : undefined;

  const output: DoorDashToolOutput = {
    success: true,
    action: input.action,
    query: input.query,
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
  console.error('[custom_web_doordash] Failed:', error);
  const output: DoorDashToolOutput = {
    success: false,
    action: 'open',
    error: error instanceof Error ? error.message : String(error),
  };
  console.log(JSON.stringify(finalizeWebToolOutput(output), null, 2));
  process.exit(1);
});
