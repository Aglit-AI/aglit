#!/usr/bin/env -S npx ts-node
import type { GoogleAutomationTrace, GoogleToolInput, GoogleToolOutput } from './shared/action-tool-types';
import { resolveToolInput } from './shared/args';
import { runTool, sleep, unwrapToolResult } from '../../../shared/runtime';

type GoogleAction = GoogleToolInput['action'];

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
  elements?: VisionElement[];
};

type VisionElement = {
  b?: [number, number, number, number];
  t?: string;
  l?: string;
  k?: string;
};

const DEFAULT_LIMIT = 6;
const DEFAULT_WAIT_MS = 1200;
const MAX_DURATION_MS = 15000;
const BASE_URL = 'https://www.google.com';

const parseString = (value: unknown): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
};

const parseNumber = (value: unknown): number | undefined => {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  return value;
};

type NormalizedInput = GoogleToolInput & {
  action: GoogleAction;
  language: string;
  region: string;
  safe: 'active' | 'off';
  limit: number;
  page: number;
  waitMs: number;
  returnView: boolean;
  useDesktop: boolean;
};

const normalizeInput = (raw: Record<string, unknown>): NormalizedInput => {
  const action = (parseString(raw.action) || 'open') as GoogleAction;
  const allowed: GoogleAction[] = [
    'open',
    'search',
    'search_images',
    'search_shop',
    'search_news',
    'search_videos',
  ];
  if (!allowed.includes(action)) {
    throw new Error(`Unsupported action "${action}".`);
  }

  const limit = parseNumber(raw.limit);
  const page = parseNumber(raw.page);
  const waitMs = parseNumber(raw.waitMs);

  return {
    action,
    query: parseString(raw.query),
    windowId: parseString(raw.windowId),
    browserType: parseString(raw.browserType),
    displayNumber: parseNumber(raw.displayNumber),
    language: parseString(raw.language) || 'en',
    region: parseString(raw.region) || 'us',
    safe: parseString(raw.safe) === 'off' ? 'off' : 'active',
    limit: limit && limit > 0 ? Math.min(limit, 25) : DEFAULT_LIMIT,
    page: page && page > 0 ? Math.min(page, 10) : 1,
    waitMs: waitMs && waitMs >= 0 ? Math.min(waitMs, 10000) : DEFAULT_WAIT_MS,
    returnView: typeof raw.returnView === 'boolean' ? raw.returnView : false,
    useDesktop: typeof raw.useDesktop === 'boolean' ? raw.useDesktop : false,
  };
};

const buildHomeUrl = (input: NormalizedInput): string => {
  const url = new URL(BASE_URL);
  url.searchParams.set('hl', input.language);
  url.searchParams.set('gl', input.region);
  url.searchParams.set('gws_rd', 'ssl');
  return url.toString();
};

const buildSearchUrl = (
  input: NormalizedInput,
  query: string,
  tab?: 'isch' | 'shop' | 'nws' | 'vid'
): string => {
  const url = new URL(`${BASE_URL}/search`);
  url.searchParams.set('q', query);
  url.searchParams.set('hl', input.language);
  url.searchParams.set('gl', input.region);
  url.searchParams.set('safe', input.safe);
  if (tab) {
    url.searchParams.set('tbm', tab);
  }
  if (input.page > 1) {
    url.searchParams.set('start', String((input.page - 1) * 10));
  }
  return url.toString();
};

const navigateTo = async (
  url: string,
  input: NormalizedInput,
  reason: string
): Promise<NavigationResult> => {
  const navResponse = await runTool({
    toolName: 'p1_browser',
    args: {
      action: 'navigate',
      url,
      ...(input.windowId ? { windowId: input.windowId } : {}),
      ...(input.browserType ? { browserType: input.browserType } : {}),
      ...(input.displayNumber !== undefined ? { displayNumber: input.displayNumber } : {}),
    },
    reason,
  });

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
  });
  const result = unwrapToolResult(response);
  return result?.result ?? result;
};

const captureView = async (appId: string | undefined, reason: string): Promise<ViewSummary> => {
  if (!appId) {
    return {};
  }
  const response = await runTool({
    toolName: 'p1_desktop',
    args: { action: 'view', appId },
    reason,
  });
  const viewResult = unwrapToolResult(response) || {};
  const window = Array.isArray(viewResult.windows) ? viewResult.windows[0] : undefined;
  const vision = window?.vision || viewResult.vision || null;
  return {
    indexPath: vision?.indexPath,
    indexUri: vision?.indexUri,
    windowId: window?.windowId || viewResult.windowId,
    elements: Array.isArray(vision?.e) ? vision.e : [],
  };
};

const normalizeVisionText = (value?: string): string => {
  if (!value) return '';
  return value.toLowerCase().replace(/\s+/g, ' ').trim();
};

const findVisionElement = (elements: VisionElement[], keywords: string[]): VisionElement | null => {
  if (!elements.length) return null;
  const normalizedKeywords = keywords.map(keyword => keyword.toLowerCase());

  let best: { element: VisionElement; score: number } | null = null;
  for (const element of elements) {
    const label = normalizeVisionText(element.l);
    const text = normalizeVisionText(element.t);
    const combined = `${label} ${text}`.trim();
    if (!combined) continue;
    if (!normalizedKeywords.some(keyword => combined.includes(keyword))) continue;

    const bounds = element.b;
    const area = bounds ? bounds[2] * bounds[3] : 0;
    const kindBoost = element.k && element.k.toLowerCase().includes('input') ? 5000 : 0;
    const score = area + kindBoost;

    if (!best || score > best.score) {
      best = { element, score };
    }
  }

  return best ? best.element : null;
};

const clickElement = async (
  appId: string,
  element: VisionElement,
  reason: string
): Promise<void> => {
  if (!element.b) {
    throw new Error('Vision element missing bounds.');
  }
  const [x, y, width, height] = element.b;
  const clickX = Math.round(x + width / 2);
  const clickY = Math.round(y + height / 2);
  await runTool({
    toolName: 'p1_desktop',
    args: { action: 'click', appId, x: clickX, y: clickY },
    reason,
  });
};

const typeText = async (appId: string, text: string, reason: string) => {
  await runTool({
    toolName: 'p1_desktop',
    args: { action: 'type', appId, text, submit_command: true },
    reason,
  });
};

const tryDismissConsent = async (
  windowId: string,
  appId?: string
): Promise<{ clicked: boolean; method?: string }> => {
  const script = `(() => {
  const normalize = value => (value || '').toString().toLowerCase().trim();
  const labels = ['accept all', 'i agree', 'agree', 'accept'];
  const matches = text => labels.some(label => normalize(text).includes(label));
  const candidates = Array.from(document.querySelectorAll('button, [role="button"], input[type="button"], input[type="submit"]'));
  for (const el of candidates) {
    const text = el.innerText || el.getAttribute('aria-label') || el.getAttribute('value') || '';
    if (matches(text)) {
      el.click();
      return { clicked: true, text };
    }
  }
  return { clicked: false };
})()`;

  const jsResult = await runBrowserScript(windowId, script, 'Dismiss consent');
  if (jsResult?.clicked) {
    await sleep(800);
    return { clicked: true, method: 'js' };
  }

  if (appId) {
    const view = await captureView(appId, 'Find consent prompt');
    const element = findVisionElement(view.elements || [], ['accept', 'agree']);
    if (element) {
      await clickElement(appId, element, 'Accept consent');
      await sleep(800);
      return { clicked: true, method: 'vision' };
    }
  }

  return { clicked: false };
};

const focusSearchInputViaJs = async (windowId: string): Promise<boolean> => {
  const script = `(() => {
  const input = document.querySelector('textarea[name="q"], input[name="q"]');
  if (!input) return { success: false };
  input.focus();
  if (typeof input.select === 'function') input.select();
  return { success: true };
})()`;
  const result = await runBrowserScript(windowId, script, 'Focus search input');
  return Boolean(result?.success);
};

const submitSearchViaJs = async (windowId: string, query: string): Promise<boolean> => {
  const script = `(() => {
  const input = document.querySelector('textarea[name="q"], input[name="q"]');
  if (!input) return { success: false };
  input.focus();
  input.value = ${JSON.stringify(query)};
  input.dispatchEvent(new Event('input', { bubbles: true }));
  const form = input.form;
  if (form) {
    form.submit();
    return { success: true, method: 'form' };
  }
  input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true }));
  return { success: true, method: 'enter' };
})()`;
  const result = await runBrowserScript(windowId, script, 'Submit search via JS');
  return Boolean(result?.success);
};

const performInteractiveSearch = async (
  nav: NavigationResult,
  input: NormalizedInput,
  query: string
): Promise<{ trace: GoogleAutomationTrace; view?: ViewSummary }> => {
  const trace: GoogleAutomationTrace = {
    method: 'js-submit',
    usedVision: false,
    usedJsFocus: false,
    usedJsSubmit: false,
  };

  let view: ViewSummary | undefined;
  if (nav.appId) {
    await runTool({
      toolName: 'p1_desktop',
      args: { action: 'focus', appId: nav.appId },
      reason: 'Focus browser for search',
    });
    view = await captureView(nav.appId, 'Locate Google search input');
    const element = findVisionElement(view.elements || [], ['search', 'google search']);
    if (element) {
      await clickElement(nav.appId, element, 'Click search input');
      await typeText(nav.appId, query, 'Type search query');
      trace.method = 'vision';
      trace.usedVision = true;
      return { trace, view };
    }
  }

  const focused = await focusSearchInputViaJs(nav.windowId);
  if (focused && nav.appId) {
    await typeText(nav.appId, query, 'Type search query');
    trace.method = 'js-focus';
    trace.usedJsFocus = true;
    return { trace, view };
  }

  const submitted = await submitSearchViaJs(nav.windowId, query);
  trace.usedJsSubmit = submitted;
  trace.method = 'js-submit';
  return { trace, view };
};

const buildWebSearchScript = (limit: number) => `(() => {
  const normalize = value => (value || '').toString().replace(/\\s+/g, ' ').trim();
  const results = [];

  const containers = Array.from(document.querySelectorAll('#search .g'));
  const getSnippet = container => {
    const selectors = ['.VwiC3b', '.aCOpRe', '.IsZvec', 'div[data-sncf]'];
    for (const selector of selectors) {
      const el = container.querySelector(selector);
      if (el && normalize(el.textContent)) {
        return normalize(el.textContent);
      }
    }
    return '';
  };

  for (const container of containers) {
    const link = container.querySelector('a h3')?.closest('a');
    if (!link) continue;
    const title = normalize(link.querySelector('h3')?.textContent);
    const url = link.href;
    if (!title || !url) continue;
    const snippet = getSnippet(container);
    results.push({ title, url, snippet });
    if (results.length >= ${limit}) break;
  }

  if (results.length === 0) {
    const headings = Array.from(document.querySelectorAll('a h3'));
    for (const heading of headings) {
      const link = heading.closest('a');
      const title = normalize(heading.textContent);
      const url = link ? link.href : '';
      if (!title || !url) continue;
      results.push({ title, url, snippet: '' });
      if (results.length >= ${limit}) break;
    }
  }

  return { results, count: results.length };
})()`;

const buildImageSearchScript = (limit: number) => `(() => {
  const normalize = value => (value || '').toString().replace(/\\s+/g, ' ').trim();
  const results = [];
  const images = Array.from(document.querySelectorAll('a img'));
  for (const img of images) {
    const alt = normalize(img.getAttribute('alt') || img.getAttribute('aria-label') || '');
    const imageUrl = img.getAttribute('data-iurl') || img.getAttribute('data-src') || img.currentSrc || img.src || '';
    const thumbnailUrl = img.currentSrc || img.src || '';
    const pageUrl = img.closest('a')?.href || '';
    if (!imageUrl) continue;
    results.push({ alt, imageUrl, thumbnailUrl, pageUrl });
    if (results.length >= ${limit}) break;
  }
  return { images: results, count: results.length };
})()`;

const buildShoppingSearchScript = (limit: number) => `(() => {
  const normalize = value => (value || '').toString().replace(/\\s+/g, ' ').trim();
  const results = [];
  const selectors = ['.sh-dgr__grid-result', '.sh-pr__product-results-card', '.sh-dgr__content'];
  const cards = selectors.flatMap(selector => Array.from(document.querySelectorAll(selector)));

  const pickText = (root, sel) => {
    const el = root.querySelector(sel);
    return el ? normalize(el.textContent) : '';
  };

  for (const card of cards) {
    const title =
      pickText(card, 'h3') ||
      pickText(card, 'h4') ||
      pickText(card, '.tAxDx') ||
      pickText(card, '.A2sOrd');
    const price = pickText(card, '.a8Pemb') || pickText(card, '.T14wmb');
    const merchant = pickText(card, '.aULzUe') || pickText(card, '.aULzUe span');
    const url = card.querySelector('a')?.href || '';
    if (!title && !url) continue;
    results.push({ title, price, merchant, url });
    if (results.length >= ${limit}) break;
  }

  if (results.length === 0) {
    const links = Array.from(document.querySelectorAll('a[href]')).filter(link =>
      link.href.includes('shopping')
    );
    for (const link of links) {
      const title = normalize(link.textContent);
      if (!title) continue;
      results.push({ title, price: '', merchant: '', url: link.href });
      if (results.length >= ${limit}) break;
    }
  }

  return { products: results, count: results.length };
})()`;

const scrapeResults = async (
  action: GoogleAction,
  windowId: string,
  limit: number
): Promise<{ results?: any[]; images?: any[]; products?: any[] }> => {
  if (action === 'search_images') {
    const data = await runBrowserScript(windowId, buildImageSearchScript(limit), 'Scrape images');
    return { images: Array.isArray(data?.images) ? data.images : [] };
  }
  if (action === 'search_shop') {
    const data = await runBrowserScript(windowId, buildShoppingSearchScript(limit), 'Scrape products');
    return { products: Array.isArray(data?.products) ? data.products : [] };
  }
  const data = await runBrowserScript(windowId, buildWebSearchScript(limit), 'Scrape results');
  return { results: Array.isArray(data?.results) ? data.results : [] };
};

const outputJson = (payload: GoogleToolOutput) => {
  console.log(JSON.stringify(payload, null, 2));
};

const main = async () => {
  const input = normalizeInput(resolveToolInput());
  const action = input.action as GoogleAction;
  const startedAt = Date.now();
  const isBudgetExceeded = () => Date.now() - startedAt > MAX_DURATION_MS;

  if (action !== 'open' && !input.query) {
    throw new Error(`"query" is required for action "${action}".`);
  }

  if (action === 'open') {
    const url = buildHomeUrl(input);
    const nav = await navigateTo(url, input, 'Open Google');
    if (!isBudgetExceeded()) {
      await tryDismissConsent(nav.windowId, input.useDesktop ? nav.appId : undefined);
    }
    const view =
      input.returnView && !isBudgetExceeded() ? await captureView(nav.appId, 'Capture Google view') : {};

    const output: GoogleToolOutput = {
      success: true,
      action,
      url: nav.url,
      title: nav.title,
      windowId: nav.windowId,
      appId: nav.appId,
      capturePath: nav.capturePath,
      screenshotPath: nav.screenshotPath,
      view: {
        indexPath: view.indexPath,
        indexUri: view.indexUri,
        windowId: view.windowId,
      },
    };
    outputJson(output);
    return;
  }

  if (action === 'search') {
    if (!input.useDesktop) {
      const url = buildSearchUrl(input, input.query as string);
      const nav = await navigateTo(url, input, 'Open Google search results');
      if (isBudgetExceeded()) {
        const output: GoogleToolOutput = {
          success: true,
          action,
          query: input.query,
          url: nav.url,
          title: nav.title,
          windowId: nav.windowId,
          appId: nav.appId,
          capturePath: nav.capturePath,
          screenshotPath: nav.screenshotPath,
          results: [],
          automation: {
            method: 'direct',
            usedVision: false,
            usedJsFocus: false,
            usedJsSubmit: false,
            notes: 'Time budget exceeded before scraping results.',
          },
        };
        outputJson(output);
        return;
      }
      if (!isBudgetExceeded()) {
        await tryDismissConsent(nav.windowId, undefined);
      }
      if (!isBudgetExceeded()) {
        await sleep(input.waitMs);
      }
      const resultsPayload = !isBudgetExceeded()
        ? await scrapeResults(action, nav.windowId, input.limit)
        : { results: [] };
      const currentUrl = !isBudgetExceeded()
        ? await runBrowserScript(nav.windowId, 'location.href', 'Read search URL')
        : undefined;
      const currentTitle = !isBudgetExceeded()
        ? await runBrowserScript(nav.windowId, 'document.title', 'Read page title')
        : undefined;
      const summaryView =
        input.returnView && !isBudgetExceeded()
          ? await captureView(nav.appId, 'Capture Google results view')
          : undefined;

      const output: GoogleToolOutput = {
        success: true,
        action,
        query: input.query,
        url: typeof currentUrl === 'string' ? currentUrl : nav.url,
        title: typeof currentTitle === 'string' ? currentTitle : nav.title,
        windowId: nav.windowId,
        appId: nav.appId,
        capturePath: nav.capturePath,
        screenshotPath: nav.screenshotPath,
        results: resultsPayload.results || [],
        automation: {
          method: 'direct',
          usedVision: false,
          usedJsFocus: false,
          usedJsSubmit: false,
          notes: 'Direct navigation to search results.',
        },
        view: summaryView
          ? {
              indexPath: summaryView.indexPath,
              indexUri: summaryView.indexUri,
              windowId: summaryView.windowId,
            }
          : undefined,
      };
      outputJson(output);
      return;
    }

    const url = buildHomeUrl(input);
    const nav = await navigateTo(url, input, 'Open Google');
    if (isBudgetExceeded()) {
      const output: GoogleToolOutput = {
        success: true,
        action,
        query: input.query,
        url: nav.url,
        title: nav.title,
        windowId: nav.windowId,
        appId: nav.appId,
        capturePath: nav.capturePath,
        screenshotPath: nav.screenshotPath,
        results: [],
        automation: {
          method: 'direct',
          usedVision: false,
          usedJsFocus: false,
          usedJsSubmit: false,
          notes: 'Time budget exceeded before interactive search.',
        },
      };
      outputJson(output);
      return;
    }
    await tryDismissConsent(nav.windowId, nav.appId);

    const { trace, view } = await performInteractiveSearch(nav, input, input.query as string);

    if (!isBudgetExceeded()) {
      await sleep(input.waitMs);
    }
    const resultsPayload = !isBudgetExceeded()
      ? await scrapeResults(action, nav.windowId, input.limit)
      : { results: [] };
    const currentUrl = !isBudgetExceeded()
      ? await runBrowserScript(nav.windowId, 'location.href', 'Read search URL')
      : undefined;
    const currentTitle = !isBudgetExceeded()
      ? await runBrowserScript(nav.windowId, 'document.title', 'Read page title')
      : undefined;
    const summaryView =
      input.returnView || trace.usedVision
        ? view || (await captureView(nav.appId, 'Capture Google results view'))
        : undefined;

    const output: GoogleToolOutput = {
      success: true,
      action,
      query: input.query,
      url: typeof currentUrl === 'string' ? currentUrl : nav.url,
      title: typeof currentTitle === 'string' ? currentTitle : nav.title,
      windowId: nav.windowId,
      appId: nav.appId,
      capturePath: nav.capturePath,
      screenshotPath: nav.screenshotPath,
      results: resultsPayload.results || [],
      automation: trace,
      view: summaryView
        ? {
            indexPath: summaryView.indexPath,
            indexUri: summaryView.indexUri,
            windowId: summaryView.windowId,
          }
        : undefined,
    };
    outputJson(output);
    return;
  }

  const tabMap: Record<Exclude<GoogleAction, 'open' | 'search'>, 'isch' | 'shop' | 'nws' | 'vid'> =
    {
      search_images: 'isch',
      search_shop: 'shop',
      search_news: 'nws',
      search_videos: 'vid',
    };

  const url = buildSearchUrl(input, input.query as string, tabMap[action]);
  const nav = await navigateTo(url, input, `Open Google ${action.replace('search_', '')} search`);
  const overBudget = isBudgetExceeded();
  if (!overBudget) {
    await tryDismissConsent(nav.windowId, nav.appId);
    await sleep(input.waitMs);
  }

  const scraped = overBudget ? {} : await scrapeResults(action, nav.windowId, input.limit);
  const view =
    !overBudget && input.returnView ? await captureView(nav.appId, 'Capture Google view') : undefined;

  const output: GoogleToolOutput = {
    success: true,
    action,
    query: input.query,
    url: nav.url,
    title: nav.title,
    windowId: nav.windowId,
    appId: nav.appId,
    capturePath: nav.capturePath,
    screenshotPath: nav.screenshotPath,
    ...scraped,
    view: view
      ? {
          indexPath: view.indexPath,
          indexUri: view.indexUri,
          windowId: view.windowId,
        }
      : undefined,
  };
  outputJson(output);
};

main().catch(error => {
  const output: GoogleToolOutput = {
    success: false,
    action: (resolveToolInput().action as string) || 'unknown',
    error: error instanceof Error ? error.message : String(error),
  };
  outputJson(output);
  process.exitCode = 1;
});
