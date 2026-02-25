#!/usr/bin/env -S npx ts-node
import type { DoordashToolInput, DoordashToolOutput } from './shared/action-tool-types';
import { resolveToolInput } from './shared/args';
import { runTool, sleep, unwrapToolResult, finalizeWebToolOutput } from './shared/runtime';

type DoordashAction = DoordashToolInput['action'];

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

const BASE_URL = 'https://www.doordash.com';
const DEFAULT_WAIT_MS = 1500;
const PAGE_WAIT_MS = 1400;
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

type NormalizedInput = DoordashToolInput & {
  action: DoordashAction;
  returnView: boolean;
  page: number;
};

const normalizeInput = (raw: Record<string, unknown>): NormalizedInput => {
  const action = (parseString(raw.action) || 'open') as DoordashAction;
  const allowed: DoordashAction[] = ['open', 'find_food'];
  if (!allowed.includes(action)) {
    throw new Error(`Unsupported action "${action}".`);
  }

  const page = parseNumber(raw.page);

  return {
    action,
    query: parseString(raw.query),
    windowId: parseString(raw.windowId),
    browserType: parseString(raw.browserType) as DoordashToolInput['browserType'],
    displayNumber: parseNumber(raw.displayNumber),
    returnView: parseBoolean(raw.returnView) ?? false,
    page: page && page > 0 ? Math.floor(page) : 1,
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
  // Use JavaScript-only approach for pagination (less invasive than native clicks)
  const jsCode = `(() => {
  // Try multiple selectors for next page button
  const selectors = [
    '[aria-label="Next"]',
    '[aria-label="Next page"]',
    'a[rel="next"]',
    'button[aria-label*="next" i]',
    '[data-testid="pagination-next"]',
    '.pagination-next',
    'a:has(svg[aria-label*="next" i])'
  ];

  for (const selector of selectors) {
    const next = document.querySelector(selector);
    if (next && next instanceof HTMLElement) {
      next.click();
      return { success: true, selector };
    }
  }

  // Fallback: find any element with "next" in its accessible name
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

  const response = await runTool({
    toolName: 'p1_browser',
    args: { action: 'execute_javascript', windowId, code: jsCode },
    reason: `Navigate to DoorDash page ${page}`,
  });
  const result = unwrapToolResult(response);
  const jsResult = result?.result ?? result;
  return Boolean(jsResult?.success);
};

const buildSearchUrl = (query: string): string => {
  return `${BASE_URL}/search/store/${encodeURIComponent(query)}`;
};

const collectRestaurants = async (windowId: string) => {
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
    const key = entry.title.toLowerCase();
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
    });
  };

  const results = [];
  const seen = new Set();

  const ldScripts = Array.from(document.querySelectorAll('script[type=\"application/ld+json\"]'));
  for (const script of ldScripts) {
    try {
      const data = JSON.parse(script.textContent || '{}');
      const items = Array.isArray(data) ? data : [data];
      for (const entry of items) {
        if (!entry || typeof entry !== 'object') continue;
        if (entry['@type'] === 'ItemList' && Array.isArray(entry.itemListElement)) {
          for (const item of entry.itemListElement) {
            addFromItem(results, seen, item.item || item);
          }
        }
        if (entry['@type'] === 'Restaurant') {
          addFromItem(results, seen, entry);
        }
      }
    } catch {
      // ignore
    }
  }

  const nextDataEl = document.getElementById('__NEXT_DATA__');
  const nextDataRaw = nextDataEl?.textContent || null;
  const nextDataObj = window.__NEXT_DATA__ || null;
  const nextCandidates = [nextDataRaw, nextDataObj];
  for (const candidate of nextCandidates) {
    if (!candidate) continue;
    try {
      const nextData = typeof candidate === 'string' ? JSON.parse(candidate) : candidate;
      const stack = [nextData];
      let scanned = 0;
      while (stack.length && scanned < 4000) {
        const node = stack.pop();
        scanned += 1;
        if (!node || typeof node !== 'object') continue;
        if (Array.isArray(node)) {
          for (const item of node) stack.push(item);
          continue;
        }
        if (Array.isArray(node.storeResults)) {
          for (const item of node.storeResults) {
            addFromItem(results, seen, item.store || item);
          }
        }
        if (Array.isArray(node.stores)) {
          for (const item of node.stores) {
            addFromItem(results, seen, item.store || item);
          }
        }
        if (Array.isArray(node.results)) {
          for (const item of node.results) {
            addFromItem(results, seen, item.store || item);
          }
        }
        const embedded =
          node.store || node.storeInfo || node.merchant || node.business || node.restaurant || node;
        if (embedded && typeof embedded === 'object') {
          addFromItem(results, seen, embedded);
        }
        for (const value of Object.values(node)) {
          stack.push(value);
        }
      }
    } catch {
      // ignore
    }
  }

  const globals = [window.__APOLLO_STATE__, window.__PRELOADED_STATE__, window.__INITIAL_STATE__];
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

  const scriptTags = Array.from(document.querySelectorAll('script'));
  for (const tag of scriptTags) {
    const text = tag.textContent || '';
    if (!text) continue;
    const match =
      text.match(/__APOLLO_STATE__\\s*=\\s*(\\{.*\\});?/s) ||
      text.match(/__PRELOADED_STATE__\\s*=\\s*(\\{.*\\});?/s) ||
      text.match(/__INITIAL_STATE__\\s*=\\s*(\\{.*\\});?/s);
    if (!match) continue;
    try {
      let parsed;
      try {
        parsed = JSON.parse(match[1]);
      } catch {
        parsed = Function('return ' + match[1])();
      }
      const stack = [parsed];
      let scanned = 0;
      while (stack.length && scanned < 4000) {
        const node = stack.pop();
        scanned += 1;
        if (!node || typeof node !== 'object') continue;
        if (Array.isArray(node)) {
          for (const item of node) stack.push(item);
          continue;
        }
        if (node.store || node.storeInfo || node.merchant || node.business) {
          addFromItem(results, seen, node.store || node.storeInfo || node.merchant || node.business);
        } else {
          addFromItem(results, seen, node);
        }
        for (const value of Object.values(node)) {
          stack.push(value);
        }
      }
    } catch {
      // ignore
    }
  }

  const collectFromRoot = root => {
    const list = Array.from(
      root.querySelectorAll(
        '[data-testid*=\"store\"], [data-anchor-id*=\"Store\"], [data-anchor-id*=\"store\"], [data-store-id], [data-storeid], [data-store], [role=\"link\"], a[href^=\"/store/\"], a[href*=\"/store/\"]'
      )
    );
    return list.map(el => el.closest('a') || el).filter(Boolean);
  };
  const cards = collectFromRoot(document);
  const nodes = Array.from(document.querySelectorAll('*'));
  for (const node of nodes) {
    const shadow = node.shadowRoot;
    if (shadow) {
      cards.push(...collectFromRoot(shadow));
    }
  }
  const frames = Array.from(document.querySelectorAll('iframe'));
  for (const frame of frames) {
    try {
      const doc = frame.contentDocument;
      if (doc) {
        cards.push(...collectFromRoot(doc));
      }
    } catch {
      // ignore cross-origin frames
    }
  }
  for (const card of cards) {
    if (!(card instanceof HTMLElement)) continue;
    const altTitle = normalize(card.querySelector('img[alt]')?.getAttribute('alt'));
    const baseTitle =
      normalize(card.getAttribute('aria-label')) ||
      normalize(card.querySelector('[data-testid=\"store-name\"]')?.textContent) ||
      normalize(card.querySelector('[data-testid=\"store-title\"]')?.textContent) ||
      normalize(card.querySelector('[data-testid*=\"store-name\"]')?.textContent) ||
      normalize(card.querySelector('[data-testid*=\"store-title\"]')?.textContent) ||
      normalize(card.querySelector('[data-testid*=\"storeName\"]')?.textContent) ||
      normalize(card.querySelector('[data-testid*=\"storeTitle\"]')?.textContent) ||
      normalize(card.querySelector('[role=\"heading\"]')?.textContent) ||
      normalize(card.querySelector('h3, h2, h1')?.textContent) ||
      altTitle;
    const attrUrl =
      card.getAttribute('href') ||
      card.getAttribute('data-href') ||
      card.getAttribute('data-url') ||
      card.getAttribute('data-store-url') ||
      card.getAttribute('data-storeurl') ||
      null;
    const url =
      (card instanceof HTMLAnchorElement ? card.href : null) ||
      card.querySelector('a')?.href ||
      (attrUrl ? (attrUrl.startsWith('http') ? attrUrl : location.origin + attrUrl) : null);
    const ratingText =
      normalize(card.querySelector('[data-testid=\"store-rating\"]')?.textContent) ||
      normalize(card.querySelector('[data-testid*=\"rating\"]')?.textContent);
    const priceText =
      normalize(card.querySelector('[data-testid=\"store-price-range\"]')?.textContent) ||
      normalize(card.querySelector('[data-testid*=\"price\"]')?.textContent);
    const deliveryText =
      normalize(card.querySelector('[data-testid=\"store-delivery-time\"]')?.textContent) ||
      normalize(card.querySelector('[data-testid*=\"delivery\"]')?.textContent);
    const metaText = normalize(card.textContent);
    const fallbackTitle = metaText.split('•')[0]?.split('·')[0]?.split('|')[0]?.trim() || '';
    const title = baseTitle || fallbackTitle;
    if (!title) continue;
    const cleanedTitle =
      title.split('•')[0]?.split('·')[0]?.split('|')[0]?.trim() || title;
    const ratingMatch = metaText.match(/\\b([0-9]\\.?[0-9]?)\\s*\\(?[0-9]*\\)?\\s*\\b/);
    const rating =
      toNumber(ratingText) ||
      (ratingMatch ? parseFloat(ratingMatch[1]) : null);
    const priceMatch = metaText.match(/\\$+/);
    const price = normalize(priceText) || (priceMatch ? priceMatch[0] : null);
    const deliveryMatch = metaText.match(/(\\d+\\s*-\\s*\\d+\\s*min|\\d+\\s*min)/i);
    const deliveryTime = normalize(deliveryText) || (deliveryMatch ? deliveryMatch[0] : null);
    pushResult(results, seen, { title: cleanedTitle, url, rating, price, deliveryTime });
    if (results.length >= 24) break;
  }

  if (results.length === 0) {
    const html = document.documentElement?.innerHTML || '';
    const hrefMatches = html.match(/href=\"([^\"]*\\/store\\/[^\"]+)\"/g) || [];
    for (const raw of hrefMatches.slice(0, 50)) {
      const hrefMatch = raw.match(/href=\"([^\"]+)\"/);
      const href = hrefMatch ? hrefMatch[1] : null;
      if (!href) continue;
      const url = href.startsWith('http') ? href : location.origin + href;
      const labelMatch = html.match(
        new RegExp(
          'href=\"' +
            href.replace(/[-/\\\\^$*+?.()|[\\]{}]/g, '\\\\$&') +
            '\"[^>]*aria-label=\"([^\"]+)\"'
        )
      );
      const title = labelMatch ? normalize(labelMatch[1]) : null;
      if (title) {
        pushResult(results, seen, { title, url, rating: null, price: null, deliveryTime: null });
      }
      if (results.length >= 24) break;
    }
  }

  return { restaurants: results };
})()`;

  const attempts = 3;
  let lastData: { restaurants?: unknown[] } | null = null;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const response = await runTool({
      toolName: 'p1_browser',
      args: { action: 'execute_javascript', windowId, code: script },
      reason: 'Collect DoorDash restaurants',
    });
    const scrapeResult = unwrapToolResult(response);
    const data = (scrapeResult?.result ?? scrapeResult) || {};
    lastData = data;
    if (Array.isArray(data.restaurants) && data.restaurants.length > 0) {
      return data;
    }
    await sleep(800);
  }

  return lastData || { restaurants: [] };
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

  const nav = await navigateTo(targetUrl, input, 'Open DoorDash', input.action === 'open');

  await sleep(DEFAULT_WAIT_MS);

  // Note: data field is defined in OpenAPI spec but generated types may be out of date
  let data: { page: number; restaurants: unknown[] } | undefined;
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
    const scrapeResponse = await collectRestaurants(nav.windowId);
    const scrapeResult = unwrapToolResult(scrapeResponse);
    data = {
      page: input.page,
      restaurants: (scrapeResult?.result ?? scrapeResult)?.restaurants ?? [],
    };
  }

  const view = input.returnView ? await captureView(nav.appId, 'Capture DoorDash view') : undefined;

  // Use type assertion since OpenAPI spec includes 'data' but generated types may lag
  const output = {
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
  } as DoordashToolOutput;

  console.log(JSON.stringify(finalizeWebToolOutput(output), null, 2));
  process.exit(0);
};

run().catch(error => {
  console.error('[custom_web_doordash] Failed:', error);
  const output: DoordashToolOutput = {
    success: false,
    action: 'open',
    error: error instanceof Error ? error.message : String(error),
  };
  console.log(JSON.stringify(finalizeWebToolOutput(output), null, 2));
  process.exit(1);
});
