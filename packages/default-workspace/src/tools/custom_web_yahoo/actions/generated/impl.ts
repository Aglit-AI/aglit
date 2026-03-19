import { runTool, sleep, unwrapToolResult } from '../../../web-sdk';
import type { GeneratedActionContext, GeneratedActionResult } from './types';

type YahooAction = 'search' | 'latest_news' | 'search_news' | 'fetch_stock_price';

const YAHOO_BASE_URL = 'https://www.yahoo.com';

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
  timeoutMs = 40_000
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

const resolveUrl = (action: YahooAction, query?: string): string => {
  if (action === 'latest_news') {
    return `${YAHOO_BASE_URL}/news`;
  }
  if (action === 'search_news') {
    return `${YAHOO_BASE_URL}/news/search?p=${encodeURIComponent(query || 'news')}`;
  }
  if (action === 'fetch_stock_price') {
    const symbol = (query || 'AAPL').trim().toUpperCase();
    return `https://finance.yahoo.com/quote/${encodeURIComponent(symbol)}`;
  }
  return `${YAHOO_BASE_URL}/search?p=${encodeURIComponent(query || 'yahoo')}`;
};

const navigateToTab = async (
  context: GeneratedActionContext,
  url: string
): Promise<{ tabId: string; url?: string; title?: string }> => {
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
    `${context.toolId}:${context.action}:navigate`,
    45_000
  );

  const tabId = toTabId(navResult?.tabId);
  if (tabId === undefined) {
    throw new Error('Yahoo tool could not resolve a browser tabId.');
  }

  return {
    tabId: String(tabId),
    url: toNonEmptyString(navResult?.url),
    title: toNonEmptyString(navResult?.title),
  };
};

const extractNews = async (tabId: string): Promise<Array<Record<string, unknown>>> => {
  const response = await browserCall(
    'execute_javascript',
    {
      tabId,
      code: `(() => {
        const normalize = value => String(value || '').replace(/\s+/g, ' ').trim();
        const items = [];
        const seen = new Set();
        const links = Array.from(document.querySelectorAll('a[href]'));

        for (const link of links) {
          if (items.length >= 15) break;
          const href = String(link.href || '');
          if (!href || seen.has(href)) continue;
          if (!/news|article|story|yahoo/i.test(href)) continue;
          const title = normalize(link.textContent || link.getAttribute('aria-label') || '');
          if (!title || title.length < 4) continue;
          seen.add(href);
          items.push({ title, url: href.split('#')[0] });
        }

        return items;
      })()`,
      timeout: 8_000,
    },
    'custom_web_yahoo:extract_news',
    10_000
  ).catch(() => ({}));

  const payload = parsePayload(response);
  return Array.isArray(payload) ? payload : [];
};

const extractStockQuote = async (tabId: string): Promise<Record<string, unknown>> => {
  const response = await browserCall(
    'execute_javascript',
    {
      tabId,
      code: `(() => {
        const clean = value => String(value || '').replace(/\\s+/g, ' ').trim();
        const textBySelector = selector => {
          const node = document.querySelector(selector);
          return node ? clean(node.textContent || '') : '';
        };
        const fallbackPrice = () => {
          const candidates = Array.from(document.querySelectorAll('fin-streamer[data-field=\"regularMarketPrice\"], [data-field=\"regularMarketPrice\"], [data-testid*=\"qsp-price\" i], [data-symbol][data-field*=\"price\" i]'));
          for (const candidate of candidates) {
            const value = clean(candidate.textContent || '');
            if (value) return value;
          }
          return '';
        };
        const symbol =
          clean(textBySelector('[data-testid=\"quote-header\"] h1')) ||
          clean(textBySelector('h1')) ||
          clean(location.pathname.split('/').filter(Boolean).pop() || '');
        const price = clean(textBySelector('fin-streamer[data-field=\"regularMarketPrice\"]')) || fallbackPrice();
        const change = clean(textBySelector('fin-streamer[data-field=\"regularMarketChange\"]'));
        const changePercent = clean(textBySelector('fin-streamer[data-field=\"regularMarketChangePercent\"]'));
        const marketState =
          clean(textBySelector('div[data-testid=\"quote-market-notice\"] span')) ||
          clean(textBySelector('[data-testid*=\"market-time\" i]'));
        const currency = clean(textBySelector('fin-streamer[data-field=\"currency\"]'));
        return {
          symbol,
          price,
          change,
          changePercent,
          marketState,
          currency,
          source: location.href,
          capturedAt: new Date().toISOString(),
        };
      })()`,
      timeout: 10_000,
    },
    'custom_web_yahoo:extract_stock_quote',
    12_000
  ).catch(() => ({}));

  const payload = parsePayload(response);
  if (payload && typeof payload === 'object' && !Array.isArray(payload)) {
    return payload as Record<string, unknown>;
  }
  return {};
};

export const runToolAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  const action = context.action as YahooAction;
  const query = toNonEmptyString(context.input.query);
  const waitMsRaw = toFiniteNumber(context.input.waitMs);
  const waitMs =
    waitMsRaw === undefined ? 700 : Math.max(0, Math.min(10_000, Math.floor(waitMsRaw)));

  const targetUrl = resolveUrl(action, query);
  const nav = await navigateToTab(context, targetUrl);
  if (waitMs > 0) {
    await sleep(waitMs);
  }

  const output: GeneratedActionResult = {
    success: true,
    action,
    ...(query ? { query } : {}),
    url: nav.url ?? targetUrl,
    title: nav.title,
    tabId: nav.tabId,
    appId: 'yahoo',
  };

  if (action === 'latest_news' || action === 'search_news') {
    output.data = {
      articles: await extractNews(nav.tabId),
    };
  }

  if (action === 'fetch_stock_price') {
    output.data = {
      ...(await extractStockQuote(nav.tabId)),
      requestedSymbol: query ? query.trim().toUpperCase() : undefined,
    };
  }

  return output;
};
