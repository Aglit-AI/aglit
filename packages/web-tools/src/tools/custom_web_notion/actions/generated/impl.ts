import { runTool, sleep, unwrapToolResult } from '../../../../web-sdk';
import type { GeneratedActionContext, GeneratedActionResult } from './types';

type NotionAction = 'open' | 'search' | 'open_page' | 'new_page' | 'google_login_assist';

const NOTION_BASE_URL = 'https://www.notion.so';
const GOOGLE_ACCOUNT_CHOOSER = 'https://accounts.google.com/AccountChooser';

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

const normalizeAbsoluteHttpsUrl = (value: string | undefined, fallback: string): string => {
  if (!value) return fallback;
  try {
    const parsed = new URL(value);
    if (!/^https?:$/i.test(parsed.protocol)) return fallback;
    return parsed.toString();
  } catch {
    return fallback;
  }
};

const resolveNotionUrl = (action: NotionAction, input: Record<string, unknown>) => {
  const query = toNonEmptyString(input.query);
  const pageId = toNonEmptyString(input.pageId);
  const pagePath = toNonEmptyString(input.pagePath);
  const continueUrl = normalizeAbsoluteHttpsUrl(
    toNonEmptyString(input.continueUrl),
    `${NOTION_BASE_URL}/`
  );

  if (action === 'open') {
    return { url: `${NOTION_BASE_URL}/`, extras: {} };
  }

  if (action === 'search') {
    const safeQuery = query || 'notion';
    return {
      url: `${NOTION_BASE_URL}/`,
      extras: { query: safeQuery },
    };
  }

  if (action === 'open_page') {
    if (pagePath) {
      if (/^https?:\/\//i.test(pagePath)) {
        return {
          url: normalizeAbsoluteHttpsUrl(pagePath, `${NOTION_BASE_URL}/`),
          extras: { pagePath },
        };
      }
      const normalizedPath = pagePath.startsWith('/') ? pagePath : `/${pagePath}`;
      return {
        url: `${NOTION_BASE_URL}${normalizedPath}`,
        extras: { pagePath },
      };
    }

    if (pageId) {
      return {
        url: `${NOTION_BASE_URL}/${encodeURIComponent(pageId)}`,
        extras: { pageId },
      };
    }

    return { url: `${NOTION_BASE_URL}/`, extras: {} };
  }

  if (action === 'new_page') {
    return {
      url: `${NOTION_BASE_URL}/new`,
      extras: {},
      needsUserAction: true,
      reason: 'complete_new_page_content',
    };
  }

  const chooserUrl = `${GOOGLE_ACCOUNT_CHOOSER}?continue=${encodeURIComponent(continueUrl)}`;
  return {
    url: chooserUrl,
    extras: { continueUrl },
    needsUserAction: true,
    reason: 'complete_google_login',
  };
};

const navigateToTab = async (
  context: GeneratedActionContext,
  url: string
): Promise<{
  tabId: string;
  url?: string;
  title?: string;
  capturePath?: string;
  screenshotPath?: string;
}> => {
  const requestedTabId = toTabId(context.input.tabId);
  const navResult = await browserCall(
    'navigate',
    {
      ...(requestedTabId !== undefined ? { tabId: requestedTabId } : { openInNewTab: true }),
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

  const resolvedTabId = toTabId(navResult?.tabId) ?? requestedTabId;
  if (resolvedTabId === undefined) {
    throw new Error('Notion tool could not resolve a browser tabId.');
  }

  return {
    tabId: String(resolvedTabId),
    url: toNonEmptyString(navResult?.url),
    title: toNonEmptyString(navResult?.title),
    capturePath: toNonEmptyString(navResult?.capturePath),
    screenshotPath: toNonEmptyString(navResult?.screenshotPath),
  };
};

const runSearchInputFallback = async (
  tabId: string,
  query: string
): Promise<Record<string, unknown>> => {
  const response = await browserCall(
    'execute_javascript',
    {
      tabId,
      code: `(() => {
        const normalize = value => String(value || '').replace(/\\s+/g, ' ').trim();
        const query = ${JSON.stringify(query)};
        const candidates = [
          'input[type="search"]',
          'input[placeholder*="Search" i]',
          'input[aria-label*="Search" i]',
          'input[data-testid*="search" i]',
          '[role="search"] input',
          '[contenteditable="true"][aria-label*="Search" i]',
        ];
        const findTarget = () => {
          for (const selector of candidates) {
            const node = document.querySelector(selector);
            if (node instanceof HTMLElement) {
              return { node, selector };
            }
          }
          return null;
        };

        let found = findTarget();
        if (!found) {
          const triggerCandidates = Array.from(
            document.querySelectorAll(
              '[aria-label*="Search" i], [data-testid*="search" i], button[title*="Search" i], [role="button"], button, a, div'
            )
          )
            .filter(node => {
              if (!(node instanceof HTMLElement)) return false;
              const text = normalize(node.textContent || '');
              const aria = normalize(node.getAttribute('aria-label') || '');
              const title = normalize(node.getAttribute('title') || '');
              return /search/i.test([text, aria, title].join(' '));
            })
            .slice(0, 12);

          for (const trigger of triggerCandidates) {
            try {
              trigger.click();
            } catch {}
            found = findTarget();
            if (found) break;
          }
        }
        const target = found?.node || null;
        const selectorUsed = found?.selector || '';
        if (!target) {
          return { applied: false, reason: 'search_input_not_found' };
        }

        try {
          target.focus();
        } catch {}

        if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) {
          target.value = query;
          target.dispatchEvent(new Event('input', { bubbles: true }));
          target.dispatchEvent(new Event('change', { bubbles: true }));
        } else {
          target.textContent = query;
          target.dispatchEvent(new Event('input', { bubbles: true }));
        }

        const keyInit = {
          key: 'Enter',
          code: 'Enter',
          keyCode: 13,
          which: 13,
          bubbles: true,
          cancelable: true,
        };
        target.dispatchEvent(new KeyboardEvent('keydown', keyInit));
        target.dispatchEvent(new KeyboardEvent('keypress', keyInit));
        target.dispatchEvent(new KeyboardEvent('keyup', keyInit));

        return {
          applied: true,
          selectorUsed,
          currentUrl: String(location.href || ''),
          title: normalize(document.title || ''),
        };
      })()`,
      timeout: 10_000,
    },
    'custom_web_notion:search_input_fallback',
    12_000
  ).catch(() => ({}));

  const payload = parsePayload(response);
  return payload && typeof payload === 'object' ? payload : {};
};

const readPageInfo = async (tabId: string): Promise<{ url?: string; title?: string }> => {
  const response = await browserCall(
    'execute_javascript',
    {
      tabId,
      code: `(() => ({ url: String(location.href || ''), title: String(document.title || '') }))()`,
      timeout: 5_000,
    },
    'custom_web_notion:read_page_info',
    7_000
  ).catch(() => ({}));

  const payload = parsePayload(response) || {};
  return {
    url: toNonEmptyString(payload?.url),
    title: toNonEmptyString(payload?.title),
  };
};

const extractSearchResults = async (
  tabId: string,
  query?: string
): Promise<Array<Record<string, unknown>>> => {
  const response = await browserCall(
    'execute_javascript',
    {
      tabId,
      code: `(() => {
        const normalize = value => String(value || '').replace(/\s+/g, ' ').trim();
        const normalizeLower = value => normalize(value).toLowerCase();
        const queryText = normalizeLower(${JSON.stringify(query || '')});
        const queryTokens = queryText
          .split(/[^a-z0-9]+/i)
          .map(token => token.trim())
          .filter(token => token.length >= 3)
          .slice(0, 8);
        const currentUrl = String(location.href || '').split('#')[0];
        const seen = new Set();
        const strictResults = [];
        const looseResults = [];
        const isQueryRelevant = (title, snippet) => {
          if (!queryText) return true;
          const haystack = normalizeLower([title, snippet].filter(Boolean).join(' '));
          if (!haystack) return false;
          if (haystack.includes(queryText)) return true;
          if (queryTokens.length === 0) return false;
          return queryTokens.some(token => haystack.includes(token));
        };
        const isLikelyNotionPageUrl = (href) => {
          try {
            const parsed = new URL(href);
            const host = String(parsed.hostname || '').toLowerCase();
            if (!/(^|\\.)notion\\.so$/.test(host)) return false;
            const pathname = String(parsed.pathname || '');
            if (
              /^\\/help(\\/|$)/i.test(pathname) ||
              /^\\/legal(\\/|$)/i.test(pathname) ||
              /^\\/product(\\/|$)/i.test(pathname) ||
              /^\\/templates?(\\/|$)/i.test(pathname) ||
              /\\/terms?(\\/|$)/i.test(pathname) ||
              /\\/privacy(\\/|$)/i.test(pathname)
            ) {
              return false;
            }
            return /[a-f0-9]{32}/i.test(pathname);
          } catch {
            return false;
          }
        };
        const links = Array.from(document.querySelectorAll('a[href]'));

        for (const link of links) {
          if (strictResults.length >= 12) break;
          const href = String(link.href || '');
          if (!href || !/notion\.so/i.test(href)) continue;
          const key = href.split('#')[0];
          if (key === currentUrl) continue;
          if (seen.has(key)) continue;

          const title = normalize(link.textContent || link.getAttribute('aria-label') || '');
          if (!title) continue;
          if (/^skip to content$/i.test(title)) continue;
          if (title.length < 3) continue;

          const row = link.closest('div, li, article');
          const snippet = normalize(
            row?.querySelector('p, [class*="description"], [class*="snippet"]')?.textContent || ''
          ) || undefined;
          if (!isQueryRelevant(title, snippet)) continue;

          seen.add(key);
          const entry = { title, url: key, snippet };
          if (isLikelyNotionPageUrl(key)) {
            strictResults.push(entry);
          } else {
            looseResults.push(entry);
          }
        }

        return strictResults.length > 0 ? strictResults : looseResults.slice(0, 12);
      })()`,
      timeout: 8_000,
    },
    'custom_web_notion:extract_search_results',
    10_000
  ).catch(() => ({}));

  const payload = parsePayload(response);
  return Array.isArray(payload) ? payload : [];
};

const extractPageDetails = async (tabId: string): Promise<Record<string, unknown>> => {
  const response = await browserCall(
    'execute_javascript',
    {
      tabId,
      code: `(() => {
        const normalize = value => String(value || '').replace(/\s+/g, ' ').trim();
        const heading = normalize(document.querySelector('h1')?.textContent || '');
        const summary = normalize(document.querySelector('article p, main p, [contenteditable] p')?.textContent || '') || undefined;
        const breadcrumbs = Array.from(document.querySelectorAll('nav a'))
          .map(node => normalize(node.textContent || ''))
          .filter(Boolean)
          .slice(-6);
        return { heading, summary, breadcrumbs };
      })()`,
      timeout: 8_000,
    },
    'custom_web_notion:extract_page_details',
    10_000
  ).catch(() => ({}));

  const payload = parsePayload(response);
  return payload && typeof payload === 'object' ? payload : {};
};

export const runToolAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  const action = context.action as NotionAction;
  const waitMsRaw = toFiniteNumber(context.input.waitMs);
  const waitMs = waitMsRaw === undefined ? 700 : Math.max(0, Math.min(10_000, Math.floor(waitMsRaw)));

  const resolved = resolveNotionUrl(action, context.input);
  const nav = await navigateToTab(context, resolved.url);

  if (waitMs > 0) {
    await sleep(waitMs);
  }

  const pageInfo = await readPageInfo(nav.tabId);

  let data: Record<string, unknown> | undefined;
  if (action === 'search') {
    let fallback: Record<string, unknown> | undefined;
    if (typeof resolved.extras.query === 'string') {
      fallback = await runSearchInputFallback(nav.tabId, resolved.extras.query);
      await sleep(900);
    }
    let results = await extractSearchResults(nav.tabId, resolved.extras.query as string | undefined);
    const finalUrl = toNonEmptyString(pageInfo.url) ?? toNonEmptyString(nav.url) ?? '';
    const isMarketingLanding =
      /^https?:\/\/www\.notion\.com\/product\//i.test(finalUrl) ||
      /meet your ai team/i.test(toNonEmptyString(pageInfo.title) || '');
    const needsUserAction = isMarketingLanding && results.length === 0;
    data = {
      results,
      ...(fallback ? { searchInputFallback: fallback } : {}),
      ...(isMarketingLanding ? { searchContext: 'marketing_landing' } : {}),
    };
    return {
      success: true,
      action,
      ...resolved.extras,
      url: finalUrl || resolved.url,
      title: pageInfo.title ?? nav.title,
      tabId: nav.tabId,
      appId: 'notion',
      ...(nav.capturePath ? { capturePath: nav.capturePath } : {}),
      ...(nav.screenshotPath ? { screenshotPath: nav.screenshotPath } : {}),
      data,
      ...(needsUserAction ? { needsUserAction: true, reason: 'complete_notion_login' } : {}),
    };
  } else if (action === 'open_page') {
    data = { page: await extractPageDetails(nav.tabId) };
  } else if (action === 'new_page') {
    data = { editorOpened: true };
  } else if (action === 'google_login_assist') {
    data = { continueUrl: resolved.extras.continueUrl };
  }

  return {
    success: true,
    action,
    ...resolved.extras,
    url: pageInfo.url ?? nav.url ?? resolved.url,
    title: pageInfo.title ?? nav.title,
    tabId: nav.tabId,
    appId: 'notion',
    ...(nav.capturePath ? { capturePath: nav.capturePath } : {}),
    ...(nav.screenshotPath ? { screenshotPath: nav.screenshotPath } : {}),
    ...(data ? { data } : {}),
    ...(resolved.needsUserAction ? { needsUserAction: true } : {}),
    ...(resolved.reason ? { reason: resolved.reason } : {}),
  };
};
