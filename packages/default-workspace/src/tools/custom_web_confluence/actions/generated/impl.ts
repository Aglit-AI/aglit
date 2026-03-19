import { runTool, sleep, unwrapToolResult } from '../../../web-sdk';
import type { GeneratedActionContext, GeneratedActionResult } from './types';

type ConfluenceAction = 'search' | 'open_space' | 'open_page';

type ConfluenceAuth = {
  siteBaseUrl: string;
  wikiBaseUrl: string;
  authorizationHeader: string;
};

type NavigationResult = {
  tabId: string;
  appId: string;
  url?: string;
  title?: string;
  capturePath?: string;
  screenshotPath?: string;
};

class AtlassianAuthError extends Error {
  readonly reason: string;

  constructor(message: string, reason = 'oauth_required') {
    super(message);
    this.name = 'AtlassianAuthError';
    this.reason = reason;
  }
}

const DEFAULT_LOGIN_URL = 'https://id.atlassian.com/login';
const DEFAULT_WAIT_MS = 600;
const MAX_WAIT_MS = 10_000;
const DEFAULT_PAGE_SIZE = 10;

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
  timeoutMs = 25_000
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

const normalizeSiteBaseUrl = (rawUrl: string): string => {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.includes('://') ? rawUrl : `https://${rawUrl}`);
  } catch {
    throw new Error('siteUrl must be a valid URL, e.g. https://yourcompany.atlassian.net');
  }
  return parsed.origin;
};

const stripMarkup = (value: string | undefined): string | undefined => {
  const input = toNonEmptyString(value);
  if (!input) return undefined;
  const withoutTags = input
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&#39;/gi, "'")
    .replace(/&quot;/gi, '"')
    .replace(/\s+/g, ' ')
    .trim();
  return withoutTags || undefined;
};

const toConfluenceWebUrl = (auth: ConfluenceAuth, value: unknown): string | undefined => {
  const pathOrUrl = toNonEmptyString(value);
  if (!pathOrUrl) return undefined;
  if (pathOrUrl.startsWith('http://') || pathOrUrl.startsWith('https://')) {
    return pathOrUrl;
  }
  if (pathOrUrl.startsWith('/wiki/')) {
    return `${auth.siteBaseUrl}${pathOrUrl}`;
  }
  if (pathOrUrl.startsWith('/')) {
    return `${auth.wikiBaseUrl}${pathOrUrl}`;
  }
  return `${auth.wikiBaseUrl}/${pathOrUrl}`;
};

const getEnv = (...keys: string[]): string | undefined => {
  for (const key of keys) {
    const value = toNonEmptyString(process.env[key]);
    if (value) return value;
  }
  return undefined;
};

const resolveConfluenceAuth = (input: Record<string, unknown>): ConfluenceAuth | undefined => {
  const siteUrl =
    toNonEmptyString(input.siteUrl) ||
    toNonEmptyString(input.baseUrl) ||
    getEnv('CONFLUENCE_SITE_URL', 'ATLASSIAN_SITE_URL');
  const accessToken =
    toNonEmptyString(input.accessToken) ||
    getEnv('CONFLUENCE_ACCESS_TOKEN', 'ATLASSIAN_ACCESS_TOKEN');
  const apiToken =
    toNonEmptyString(input.apiToken) ||
    toNonEmptyString(input.token) ||
    getEnv('CONFLUENCE_API_TOKEN', 'ATLASSIAN_API_TOKEN');
  const email =
    toNonEmptyString(input.email) ||
    toNonEmptyString(input.userEmail) ||
    getEnv('CONFLUENCE_EMAIL', 'ATLASSIAN_EMAIL');

  if (!siteUrl) return undefined;
  const siteBaseUrl = normalizeSiteBaseUrl(siteUrl);
  const wikiBaseUrl = `${siteBaseUrl}/wiki`;

  if (accessToken) {
    return {
      siteBaseUrl,
      wikiBaseUrl,
      authorizationHeader: `Bearer ${accessToken}`,
    };
  }

  if (email && apiToken) {
    return {
      siteBaseUrl,
      wikiBaseUrl,
      authorizationHeader: `Basic ${Buffer.from(`${email}:${apiToken}`).toString('base64')}`,
    };
  }

  return undefined;
};

const confluenceFetch = async (
  auth: ConfluenceAuth,
  path: string,
  params: Record<string, string | number | undefined>
): Promise<any> => {
  const url = new URL(`${auth.wikiBaseUrl}${path.startsWith('/') ? path : `/${path}`}`);
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === '') continue;
    url.searchParams.set(key, String(value));
  }

  const response = await fetch(url.toString(), {
    headers: {
      accept: 'application/json',
      authorization: auth.authorizationHeader,
      'content-type': 'application/json',
      'user-agent': 'aglit-web-tools/1.0',
    },
  });

  if (response.status === 401 || response.status === 403) {
    throw new AtlassianAuthError(`Confluence API authorization failed (HTTP ${response.status})`);
  }

  const bodyText = await response.text();
  let body: any = undefined;
  if (bodyText.trim()) {
    try {
      body = JSON.parse(bodyText);
    } catch {
      body = undefined;
    }
  }

  if (!response.ok) {
    const details =
      toNonEmptyString(body?.message) ||
      toNonEmptyString(body?.errorMessage) ||
      `Confluence API request failed (HTTP ${response.status}).`;
    throw new Error(details);
  }

  return body || {};
};

const navigateToView = async (
  context: GeneratedActionContext,
  url: string,
  reason: string
): Promise<NavigationResult> => {
  const navResult = await browserCall(
    'navigate',
    {
      openInNewTab: true,
      openInBackground: true,
      background: true,
      active: false,
      ...(toNonEmptyString(context.input.browserType)
        ? { browserType: toNonEmptyString(context.input.browserType) }
        : {}),
      ...(toFiniteNumber(context.input.displayNumber) !== undefined
        ? { displayNumber: toFiniteNumber(context.input.displayNumber) }
        : {}),
      url,
    },
    `${context.toolId}:${context.action}:${reason}`,
    30_000
  );

  const tabId = toTabId(navResult?.tabId);
  if (tabId === undefined) {
    throw new Error('Confluence tool could not resolve a tabId from browser navigation.');
  }

  return {
    tabId: String(tabId),
    appId: toNonEmptyString(navResult?.appId) || 'confluence',
    url: toNonEmptyString(navResult?.url),
    title: toNonEmptyString(navResult?.title),
    capturePath: toNonEmptyString(navResult?.capturePath),
    screenshotPath: toNonEmptyString(navResult?.screenshotPath),
  };
};

const maybeAddView = async (
  output: GeneratedActionResult,
  context: GeneratedActionContext,
  appId: string
): Promise<void> => {
  if (context.input.returnView !== true) return;
  const viewResponse = await runTool({
    toolName: 'p1_desktop',
    args: { action: 'view', appId },
    reason: `${context.toolId}:${context.action}:capture_view`,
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
};

const buildOAuthRecoveryHints = (
  tabId: string,
  loginUrl: string
): {
  browserFallbackHint: string;
  nextStepHint: string;
  steps: string[];
} => {
  const browserFallbackHint = `OAuth missing/stuck. Continue in tabId=${tabId} with p1_browser actions (click/type/execute_javascript) until Confluence login completes.`;
  const nextStepHint = `Keep using tabId=${tabId}, finish Atlassian sign-in at ${loginUrl}, then rerun custom_web_confluence with the same tabId. If you are logged in in another browser/profile, repeat login in this automation tab because sessions are isolated.`;
  return {
    browserFallbackHint,
    nextStepHint,
    steps: [
      `Reuse tabId=${tabId} and complete Atlassian login/consent screens.`,
      'If the flow redirects, stay in the same tab and wait for the workspace page to load.',
      'If already logged in elsewhere, open/login in this automation tab as well (cookie jars are separate).',
      'Rerun the same custom_web_confluence action with this tabId after sign-in.',
    ],
  };
};

const buildAuthRequiredResult = async (
  context: GeneratedActionContext,
  reasonText: string,
  siteBaseUrl?: string
): Promise<GeneratedActionResult> => {
  const loginUrl = siteBaseUrl ? `${siteBaseUrl}/wiki/login` : DEFAULT_LOGIN_URL;
  const nav = await navigateToView(context, loginUrl, 'login_assist');
  const oauthHints = buildOAuthRecoveryHints(nav.tabId, loginUrl);
  return {
    success: true,
    action: context.action,
    needsUserAction: true,
    ready: false,
    reason: 'oauth_required',
    error: 'confluence_auth_required',
    tabId: nav.tabId,
    appId: nav.appId,
    url: nav.url || loginUrl,
    title: nav.title,
    ...(nav.capturePath ? { capturePath: nav.capturePath } : {}),
    ...(nav.screenshotPath ? { screenshotPath: nav.screenshotPath } : {}),
    browserFallbackHint: oauthHints.browserFallbackHint,
    nextStepHint: oauthHints.nextStepHint,
    data: {
      reason: reasonText,
      requiredCredentials: [
        'siteUrl (or CONFLUENCE_SITE_URL)',
        'accessToken OR (email + apiToken)',
      ],
      supportedEnv: [
        'CONFLUENCE_SITE_URL',
        'CONFLUENCE_ACCESS_TOKEN',
        'CONFLUENCE_EMAIL',
        'CONFLUENCE_API_TOKEN',
        'ATLASSIAN_SITE_URL',
        'ATLASSIAN_ACCESS_TOKEN',
        'ATLASSIAN_EMAIL',
        'ATLASSIAN_API_TOKEN',
      ],
      oauthRecovery: {
        loginUrl,
        tabId: nav.tabId,
        steps: oauthHints.steps,
      },
    },
  };
};

const runSearchAction = async (
  context: GeneratedActionContext,
  auth: ConfluenceAuth,
  page: number,
  pageSize: number
): Promise<GeneratedActionResult> => {
  const query = toNonEmptyString(context.input.query) || 'engineering roadmap';
  const start = Math.max(0, (page - 1) * pageSize);
  const escapedQuery = query.replace(/"/g, '\\"');

  const body = await confluenceFetch(auth, '/rest/api/search', {
    cql: `siteSearch ~ \"${escapedQuery}\"`,
    start,
    limit: pageSize,
    expand: 'content.space,content.body.storage',
  });

  const rawResults = Array.isArray(body?.results) ? body.results : [];
  const results = rawResults
    .map((entry: any) => {
      const content = entry?.content || {};
      const contentText = stripMarkup(content?.body?.storage?.value);
      const excerptText = stripMarkup(entry?.excerpt);
      const pageUrl =
        toConfluenceWebUrl(auth, content?._links?.webui) ||
        toConfluenceWebUrl(auth, entry?.url) ||
        toConfluenceWebUrl(auth, content?._links?.tinyui);
      return {
        id: toNonEmptyString(content?.id),
        title: toNonEmptyString(content?.title),
        type: toNonEmptyString(content?.type),
        spaceKey: toNonEmptyString(content?.space?.key),
        spaceName: toNonEmptyString(content?.space?.name),
        url: pageUrl,
        text: excerptText || contentText,
        updatedAt: toNonEmptyString(content?.version?.when),
      };
    })
    .filter((item: any) => Boolean(item.title && item.url));

  const viewUrl = `${auth.wikiBaseUrl}/search?text=${encodeURIComponent(query)}`;
  const nav = await navigateToView(context, viewUrl, 'view_search_results');

  return {
    success: true,
    action: context.action,
    query,
    tabId: nav.tabId,
    appId: nav.appId,
    url: nav.url || viewUrl,
    title: nav.title || `Confluence search: ${query}`,
    ...(nav.capturePath ? { capturePath: nav.capturePath } : {}),
    ...(nav.screenshotPath ? { screenshotPath: nav.screenshotPath } : {}),
    data: {
      count: results.length,
      page,
      pageSize,
      start,
      results,
      source: 'confluence_rest_api',
    },
  };
};

const runOpenSpaceAction = async (
  context: GeneratedActionContext,
  auth: ConfluenceAuth,
  page: number,
  pageSize: number
): Promise<GeneratedActionResult> => {
  const requestedSpaceKey = toNonEmptyString(context.input.spaceKey);
  const query = toNonEmptyString(context.input.query);

  let spaceRecord: any = undefined;
  if (requestedSpaceKey) {
    const spaceBody = await confluenceFetch(
      auth,
      `/rest/api/space/${encodeURIComponent(requestedSpaceKey)}`,
      {
        expand: 'homepage,description.plain',
      }
    );
    spaceRecord = spaceBody;
  } else {
    const searchBody = await confluenceFetch(auth, '/rest/api/space', {
      limit: 50,
      type: 'global',
      expand: 'homepage',
    });
    const candidates = Array.isArray(searchBody?.results) ? searchBody.results : [];
    const normalizedQuery = String(query || '').toLowerCase();
    spaceRecord = candidates.find((space: any) => {
      const key = String(space?.key || '').toLowerCase();
      const name = String(space?.name || '').toLowerCase();
      if (!normalizedQuery) return Boolean(key || name);
      return key.includes(normalizedQuery) || name.includes(normalizedQuery);
    });
  }

  if (!spaceRecord) {
    throw new Error(
      'No matching Confluence space found. Provide spaceKey or a query that matches a space name.'
    );
  }

  const spaceKey = toNonEmptyString(spaceRecord?.key);
  if (!spaceKey) {
    throw new Error('Confluence API did not return a space key.');
  }

  const start = Math.max(0, (page - 1) * pageSize);
  const pagesBody = await confluenceFetch(auth, '/rest/api/content', {
    type: 'page',
    spaceKey,
    start,
    limit: pageSize,
    expand: 'space,version',
  });
  const pages = (Array.isArray(pagesBody?.results) ? pagesBody.results : [])
    .map((pageItem: any) => ({
      id: toNonEmptyString(pageItem?.id),
      title: toNonEmptyString(pageItem?.title),
      url: toConfluenceWebUrl(auth, pageItem?._links?.webui),
      updatedAt: toNonEmptyString(pageItem?.version?.when),
    }))
    .filter((item: any) => Boolean(item.id && item.title && item.url));

  const homepageUrl =
    toConfluenceWebUrl(auth, spaceRecord?.homepage?._links?.webui) ||
    `${auth.wikiBaseUrl}/spaces/${encodeURIComponent(spaceKey)}`;
  const nav = await navigateToView(context, homepageUrl, 'view_space');

  return {
    success: true,
    action: context.action,
    spaceKey,
    query,
    tabId: nav.tabId,
    appId: nav.appId,
    url: nav.url || homepageUrl,
    title: nav.title || toNonEmptyString(spaceRecord?.name) || `Confluence space ${spaceKey}`,
    ...(nav.capturePath ? { capturePath: nav.capturePath } : {}),
    ...(nav.screenshotPath ? { screenshotPath: nav.screenshotPath } : {}),
    data: {
      space: {
        id: toNonEmptyString(spaceRecord?.id),
        key: spaceKey,
        name: toNonEmptyString(spaceRecord?.name),
        description: stripMarkup(spaceRecord?.description?.plain?.value),
        homepageUrl,
      },
      pages,
      page,
      pageSize,
      start,
      source: 'confluence_rest_api',
    },
  };
};

const parsePageIdFromPath = (value: string | undefined): string | undefined => {
  const path = toNonEmptyString(value);
  if (!path) return undefined;
  const match = path.match(/\/pages\/(\d+)/i);
  return match?.[1];
};

const resolvePageId = async (
  context: GeneratedActionContext,
  auth: ConfluenceAuth
): Promise<string | undefined> => {
  const explicitPageId =
    toNonEmptyString(context.input.pageId) ||
    parsePageIdFromPath(toNonEmptyString(context.input.pagePath));
  if (explicitPageId) return explicitPageId;

  const query = toNonEmptyString(context.input.query);
  if (!query) return undefined;

  const escapedQuery = query.replace(/"/g, '\\"');
  const searchBody = await confluenceFetch(auth, '/rest/api/search', {
    cql: `title ~ \"${escapedQuery}\"`,
    limit: 1,
    expand: 'content.space',
  });

  const first = Array.isArray(searchBody?.results) ? searchBody.results[0] : undefined;
  return toNonEmptyString(first?.content?.id);
};

const runOpenPageAction = async (
  context: GeneratedActionContext,
  auth: ConfluenceAuth
): Promise<GeneratedActionResult> => {
  const pageId = await resolvePageId(context, auth);
  if (!pageId) {
    throw new Error(
      'No Confluence page found. Provide pageId/pagePath or a query that matches a page title.'
    );
  }

  const pageBody = await confluenceFetch(auth, `/rest/api/content/${encodeURIComponent(pageId)}`, {
    expand: 'body.storage,space,version',
  });

  const pageUrl =
    toConfluenceWebUrl(auth, pageBody?._links?.webui) ||
    `${auth.wikiBaseUrl}/pages/${encodeURIComponent(pageId)}`;
  const pageText = stripMarkup(pageBody?.body?.storage?.value);

  const nav = await navigateToView(context, pageUrl, 'view_page');

  return {
    success: true,
    action: context.action,
    pageId,
    query: toNonEmptyString(context.input.query),
    pagePath: toNonEmptyString(context.input.pagePath),
    tabId: nav.tabId,
    appId: nav.appId,
    url: nav.url || pageUrl,
    title: nav.title || toNonEmptyString(pageBody?.title),
    ...(nav.capturePath ? { capturePath: nav.capturePath } : {}),
    ...(nav.screenshotPath ? { screenshotPath: nav.screenshotPath } : {}),
    data: {
      page: {
        id: pageId,
        title: toNonEmptyString(pageBody?.title),
        spaceKey: toNonEmptyString(pageBody?.space?.key),
        spaceName: toNonEmptyString(pageBody?.space?.name),
        url: pageUrl,
        updatedAt: toNonEmptyString(pageBody?.version?.when),
        text: pageText,
      },
      source: 'confluence_rest_api',
    },
  };
};

export const runToolAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  const action = String(context.action || '').trim() as ConfluenceAction;
  const waitMsRaw = toFiniteNumber(context.input.waitMs);
  const waitMs =
    waitMsRaw === undefined
      ? DEFAULT_WAIT_MS
      : Math.max(0, Math.min(MAX_WAIT_MS, Math.floor(waitMsRaw)));
  const pageRaw = toFiniteNumber(context.input.page);
  const page = pageRaw === undefined ? 1 : Math.max(1, Math.floor(pageRaw));
  const pageSizeRaw = toFiniteNumber(context.input.pageSize);
  const pageSize =
    pageSizeRaw === undefined
      ? DEFAULT_PAGE_SIZE
      : Math.max(1, Math.min(50, Math.floor(pageSizeRaw)));

  const auth = resolveConfluenceAuth(context.input);
  if (!auth) {
    return await buildAuthRequiredResult(
      context,
      'Missing Confluence credentials for API access.',
      toNonEmptyString(context.input.siteUrl)
    );
  }

  try {
    let output: GeneratedActionResult;
    if (action === 'search') {
      output = await runSearchAction(context, auth, page, pageSize);
    } else if (action === 'open_space') {
      output = await runOpenSpaceAction(context, auth, page, pageSize);
    } else if (action === 'open_page') {
      output = await runOpenPageAction(context, auth);
    } else {
      throw new Error(`Unsupported action "${action}" for ${context.toolId}.`);
    }

    if (waitMs > 0) {
      await sleep(waitMs);
    }
    await maybeAddView(output, context, String(output.appId || 'confluence'));
    return output;
  } catch (error) {
    if (error instanceof AtlassianAuthError) {
      return await buildAuthRequiredResult(context, error.message, auth.siteBaseUrl);
    }
    throw error;
  }
};
