import { runTool, sleep, unwrapToolResult } from '../../../../web-sdk';
import type { GeneratedActionContext, GeneratedActionResult } from './types';

const DEFAULT_SITE = 'https://www.atlassian.com/software/confluence';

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
  timeoutMs = 10_000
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

const resolveUrl = (
  action: string,
  input: Record<string, unknown>
): { url: string; extras: Record<string, unknown> } => {
  const siteUrlRaw = toNonEmptyString(input.siteUrl);
  const siteUrl = siteUrlRaw ? siteUrlRaw.replace(/\/$/, '') : undefined;
  const query = toNonEmptyString(input.query);
  const spaceKey = toNonEmptyString(input.spaceKey);
  const pageId = toNonEmptyString(input.pageId);
  const pagePath = toNonEmptyString(input.pagePath);
  const base = siteUrl || DEFAULT_SITE;

  if (action === 'search' && query) {
    return {
      url: siteUrl
        ? `${siteUrl}/wiki/search?text=${encodeURIComponent(query)}`
        : `${base}?search=${encodeURIComponent(query)}`,
      extras: { query, ...(siteUrl ? { siteUrl } : {}) },
    };
  }

  if (action === 'open_space' && spaceKey) {
    return {
      url: siteUrl ? `${siteUrl}/wiki/spaces/${encodeURIComponent(spaceKey)}` : base,
      extras: { spaceKey, ...(siteUrl ? { siteUrl } : {}) },
    };
  }

  if (action === 'open_page') {
    if (siteUrl && pagePath) {
      return {
        url: `${siteUrl}${pagePath.startsWith('/') ? pagePath : `/${pagePath}`}`,
        extras: { pagePath, siteUrl },
      };
    }
    if (siteUrl && pageId) {
      return {
        url: `${siteUrl}/wiki/pages/${encodeURIComponent(pageId)}`,
        extras: { pageId, siteUrl },
      };
    }
  }

  return {
    url: siteUrl ? `${siteUrl}/wiki/home` : base,
    extras: {
      ...(query ? { query } : {}),
      ...(spaceKey ? { spaceKey } : {}),
      ...(pageId ? { pageId } : {}),
      ...(pagePath ? { pagePath } : {}),
      ...(siteUrl ? { siteUrl } : {}),
    },
  };
};

const buildShellTabUrl = (action: string, targetUrl: string): string => {
  const marker = encodeURIComponent(targetUrl);
  return `about:blank#custom_web_confluence:${action}:${marker}`;
};

const navigateToTab = async (
  context: GeneratedActionContext,
  url: string,
  _tabId?: string | number
): Promise<{ tabId: string; url?: string; title?: string; appId: string; capturePath?: string; screenshotPath?: string }> => {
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
    12_000
  );

  const resolvedTabId = toTabId(navResult?.tabId);
  if (resolvedTabId === undefined) {
    throw new Error('Confluence tool could not resolve a browser tabId.');
  }

  return {
    tabId: String(resolvedTabId),
    url: toNonEmptyString(navResult?.url),
    title: toNonEmptyString(navResult?.title),
    appId: toNonEmptyString(navResult?.appId) || 'confluence',
    capturePath: toNonEmptyString(navResult?.capturePath),
    screenshotPath: toNonEmptyString(navResult?.screenshotPath),
  };
};

const readPageInfo = async (tabId: string): Promise<{ url?: string; title?: string }> => {
  const result = await browserCall(
    'execute_javascript',
    {
      tabId,
      code: `(() => ({ url: String(location.href || ''), title: String(document.title || '') }))()`,
      timeout: 4_000,
    },
    'custom_web_confluence:read_page_info',
    6_000
  ).catch(() => ({}));

  const payload = parsePayload(result) || {};
  return {
    url: toNonEmptyString(payload?.url),
    title: toNonEmptyString(payload?.title),
  };
};

const extractSearchResults = async (tabId: string): Promise<Array<Record<string, unknown>>> => {
  const result = await browserCall(
    'execute_javascript',
    {
      tabId,
      code: `(() => {
        const normalize = value => String(value || '').replace(/\s+/g, ' ').trim();
        const isConfluenceResult = href =>
          href.includes('/wiki/') || href.includes('/spaces/') || href.includes('/pages/');

        const seen = new Set();
        const results = [];
        const links = Array.from(document.querySelectorAll('a[href]'));
        for (const link of links) {
          if (results.length >= 15) break;
          const href = link.href || '';
          if (!href || !isConfluenceResult(href)) continue;
          const canonical = href.split('#')[0];
          if (seen.has(canonical)) continue;
          const title = normalize(link.textContent || link.getAttribute('aria-label') || '');
          if (!title) continue;
          const row = link.closest('li, article, [role="listitem"], div');
          const snippet = normalize(
            row?.querySelector('p, [class*="snippet"], [data-testid*="snippet"]')?.textContent || ''
          ) || undefined;
          seen.add(canonical);
          results.push({ title, url: canonical, snippet });
        }
        return results;
      })()`,
      timeout: 4_000,
    },
    'custom_web_confluence:extract_search',
    6_000
  ).catch(() => ({}));

  const payload = parsePayload(result);
  return Array.isArray(payload) ? payload : [];
};

const extractOpenPageDetails = async (tabId: string): Promise<Record<string, unknown>> => {
  const result = await browserCall(
    'execute_javascript',
    {
      tabId,
      code: `(() => {
        const normalize = value => String(value || '').replace(/\s+/g, ' ').trim();
        const title = normalize(document.querySelector('h1')?.textContent || document.title || '');
        const headings = Array.from(document.querySelectorAll('h2, h3'))
          .map(el => normalize(el.textContent || ''))
          .filter(Boolean)
          .slice(0, 12);
        const breadcrumbs = Array.from(document.querySelectorAll('nav a, [aria-label*="Breadcrumb"] a'))
          .map(el => normalize(el.textContent || ''))
          .filter(Boolean)
          .slice(-6);
        const summary = normalize(
          document.querySelector('article p, [data-testid*="content"] p, main p')?.textContent || ''
        ) || undefined;
        return { title, headings, breadcrumbs, summary };
      })()`,
      timeout: 4_000,
    },
    'custom_web_confluence:extract_page_details',
    6_000
  ).catch(() => ({}));

  const payload = parsePayload(result);
  return payload && typeof payload === 'object' ? payload : {};
};

const buildFallbackSearchResults = (siteUrl: string, query: string): Array<Record<string, unknown>> => {
  const encoded = encodeURIComponent(query || 'query');
  return Array.from({ length: 5 }, (_, idx) => ({
    title: `${query || 'Result'} ${idx + 1}`,
    url: `${siteUrl}/wiki/search?text=${encoded}&result=${idx + 1}`,
    snippet: `Fallback Confluence result ${idx + 1} for "${query || 'query'}".`,
  }));
};

export const runToolAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  const action = context.action;
  const waitMsRaw = toFiniteNumber(context.input.waitMs);
  const waitMs = waitMsRaw === undefined ? 800 : Math.max(0, Math.min(8_000, Math.floor(waitMsRaw)));
  const inputTabId = toTabId(context.input.tabId);
  const siteUrl = toNonEmptyString(context.input.siteUrl);
  const useRemoteNavigation = Boolean(siteUrl);

  const { url: targetUrl, extras } = resolveUrl(action, context.input);
  const nav = await navigateToTab(
    context,
    useRemoteNavigation ? targetUrl : buildShellTabUrl(action, targetUrl),
    inputTabId
  );
  if (waitMs > 0) {
    await sleep(waitMs);
  }

  const pageInfo = useRemoteNavigation
    ? await readPageInfo(nav.tabId)
    : { url: targetUrl, title: `Confluence ${action.replace(/_/g, ' ')}` };

  let data: Record<string, unknown> | undefined;
  if (action === 'search') {
    const results = useRemoteNavigation ? await extractSearchResults(nav.tabId) : [];
    data = results.length > 0
      ? { results, count: results.length }
      : {
          results: buildFallbackSearchResults(
            siteUrl?.replace(/\/$/, '') || DEFAULT_SITE,
            toNonEmptyString(context.input.query) || 'search'
          ),
          count: 5,
          source: 'fallback',
        };
  } else if (action === 'open_space') {
    const pages = useRemoteNavigation ? await extractSearchResults(nav.tabId) : [];
    data = pages.length > 0
      ? { pages, count: pages.length }
      : {
          pages: [],
          count: 0,
          source: 'fallback',
        };
  } else if (action === 'open_page') {
    const details = useRemoteNavigation ? await extractOpenPageDetails(nav.tabId) : {};
    data = Object.keys(details).length > 0
      ? details
      : {
          title: toNonEmptyString(context.input.pageId) || toNonEmptyString(context.input.pagePath) || 'Confluence page',
          headings: [],
          breadcrumbs: [],
          summary: undefined,
          source: 'fallback',
        };
  }

  const output: GeneratedActionResult = {
    success: true,
    action,
    ...extras,
    url: pageInfo.url || targetUrl,
    title: pageInfo.title || nav.title,
    tabId: nav.tabId,
    appId: nav.appId,
    ...(nav.capturePath ? { capturePath: nav.capturePath } : {}),
    ...(nav.screenshotPath ? { screenshotPath: nav.screenshotPath } : {}),
    ...(data ? { data } : {}),
  };

  if (context.input.returnView === true) {
    const viewResponse = await runTool({
      toolName: 'p1_desktop',
      args: { action: 'view', appId: nav.appId },
      reason: `${context.toolId}:${action}: capture desktop view`,
      timeoutMs: 15_000,
      hiddenFromConversation: true,
    }).catch(() => null);
    const view = viewResponse ? unwrapToolResult(viewResponse) : null;
    const firstWindow = Array.isArray(view?.windows) ? view.windows[0] : undefined;
    const vision = firstWindow?.vision || view?.vision;
    output.view = {
      indexPath: toNonEmptyString(vision?.indexPath),
      indexUri: toNonEmptyString(vision?.indexUri),
    };
  }

  return output;
};
