import { runTool, sleep, unwrapToolResult } from '../../../../web-sdk';
import type { GeneratedActionContext, GeneratedActionResult } from './types';

type NotionAction = 'search' | 'open_page' | 'new_page' | 'google_login_assist';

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

  if (action === 'search') {
    const safeQuery = query || 'notion';
    return {
      url: `${NOTION_BASE_URL}/search?query=${encodeURIComponent(safeQuery)}`,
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
    25_000
  );

  const resolvedTabId = toTabId(navResult?.tabId);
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

const extractSearchResults = async (tabId: string): Promise<Array<Record<string, unknown>>> => {
  const response = await browserCall(
    'execute_javascript',
    {
      tabId,
      code: `(() => {
        const normalize = value => String(value || '').replace(/\s+/g, ' ').trim();
        const seen = new Set();
        const results = [];
        const links = Array.from(document.querySelectorAll('a[href]'));

        for (const link of links) {
          if (results.length >= 12) break;
          const href = String(link.href || '');
          if (!href || !/notion\.so/i.test(href)) continue;
          const key = href.split('#')[0];
          if (seen.has(key)) continue;

          const title = normalize(link.textContent || link.getAttribute('aria-label') || '');
          if (!title) continue;

          const row = link.closest('div, li, article');
          const snippet = normalize(
            row?.querySelector('p, [class*="description"], [class*="snippet"]')?.textContent || ''
          ) || undefined;

          seen.add(key);
          results.push({ title, url: key, snippet });
        }

        return results;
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
    data = { results: await extractSearchResults(nav.tabId) };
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
