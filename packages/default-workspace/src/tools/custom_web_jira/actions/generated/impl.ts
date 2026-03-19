import { runTool, sleep, unwrapToolResult } from '../../../web-sdk';
import type { GeneratedActionContext, GeneratedActionResult } from './types';

type JiraAction = 'view_projects' | 'search_issues' | 'open_issue';

type JiraAuth = {
  siteBaseUrl: string;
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

const getEnv = (...keys: string[]): string | undefined => {
  for (const key of keys) {
    const value = toNonEmptyString(process.env[key]);
    if (value) return value;
  }
  return undefined;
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

const resolveJiraAuth = (input: Record<string, unknown>): JiraAuth | undefined => {
  const siteUrl =
    toNonEmptyString(input.siteUrl) ||
    toNonEmptyString(input.baseUrl) ||
    getEnv('JIRA_SITE_URL', 'ATLASSIAN_SITE_URL');
  const accessToken =
    toNonEmptyString(input.accessToken) || getEnv('JIRA_ACCESS_TOKEN', 'ATLASSIAN_ACCESS_TOKEN');
  const apiToken =
    toNonEmptyString(input.apiToken) ||
    toNonEmptyString(input.token) ||
    getEnv('JIRA_API_TOKEN', 'ATLASSIAN_API_TOKEN');
  const email =
    toNonEmptyString(input.email) ||
    toNonEmptyString(input.userEmail) ||
    getEnv('JIRA_EMAIL', 'ATLASSIAN_EMAIL');

  if (!siteUrl) return undefined;
  const siteBaseUrl = normalizeSiteBaseUrl(siteUrl);

  if (accessToken) {
    return {
      siteBaseUrl,
      authorizationHeader: `Bearer ${accessToken}`,
    };
  }

  if (email && apiToken) {
    return {
      siteBaseUrl,
      authorizationHeader: `Basic ${Buffer.from(`${email}:${apiToken}`).toString('base64')}`,
    };
  }

  return undefined;
};

const jiraFetch = async (
  auth: JiraAuth,
  path: string,
  params: Record<string, string | number | undefined>
): Promise<any> => {
  const url = new URL(`${auth.siteBaseUrl}${path.startsWith('/') ? path : `/${path}`}`);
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
    throw new AtlassianAuthError(`Jira API authorization failed (HTTP ${response.status})`);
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
      toNonEmptyString(body?.errorMessages?.[0]) ||
      toNonEmptyString(body?.message) ||
      `Jira API request failed (HTTP ${response.status}).`;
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
    throw new Error('Jira tool could not resolve a tabId from browser navigation.');
  }

  return {
    tabId: String(tabId),
    appId: toNonEmptyString(navResult?.appId) || 'jira',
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
  const browserFallbackHint = `OAuth missing/stuck. Continue in tabId=${tabId} with p1_browser actions (click/type/execute_javascript) until Jira login completes.`;
  const nextStepHint = `Keep using tabId=${tabId}, finish Atlassian sign-in at ${loginUrl}, then rerun custom_web_jira with the same tabId. If you are logged in in another browser/profile, repeat login in this automation tab because sessions are isolated.`;
  return {
    browserFallbackHint,
    nextStepHint,
    steps: [
      `Reuse tabId=${tabId} and complete Atlassian login/consent screens.`,
      'If redirected, continue in the same tab until the Jira workspace loads.',
      'If already logged in elsewhere, open/login in this automation tab as well (cookie jars are separate).',
      'Rerun the same custom_web_jira action with this tabId after sign-in.',
    ],
  };
};

const buildAuthRequiredResult = async (
  context: GeneratedActionContext,
  reasonText: string,
  siteBaseUrl?: string
): Promise<GeneratedActionResult> => {
  const loginUrl = siteBaseUrl ? `${siteBaseUrl}/login` : DEFAULT_LOGIN_URL;
  const nav = await navigateToView(context, loginUrl, 'login_assist');
  const oauthHints = buildOAuthRecoveryHints(nav.tabId, loginUrl);
  return {
    success: true,
    action: context.action,
    needsUserAction: true,
    ready: false,
    reason: 'oauth_required',
    error: 'jira_auth_required',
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
      requiredCredentials: ['siteUrl (or JIRA_SITE_URL)', 'accessToken OR (email + apiToken)'],
      supportedEnv: [
        'JIRA_SITE_URL',
        'JIRA_ACCESS_TOKEN',
        'JIRA_EMAIL',
        'JIRA_API_TOKEN',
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

const escapeJqlLiteral = (value: string): string => value.replace(/"/g, '\\"');

const resolveJql = (query: string | undefined): string => {
  const raw = toNonEmptyString(query);
  if (!raw) return 'ORDER BY updated DESC';

  if (
    /\b(order\s+by|project\s*=|assignee\s*=|status\s*=|created\s*[<>]=?|updated\s*[<>]=?|priority\s*=|issueType\s*=|text\s*~)\b/i.test(
      raw
    )
  ) {
    return raw;
  }

  return `text ~ \"${escapeJqlLiteral(raw)}\" ORDER BY updated DESC`;
};

const extractDocText = (value: any): string | undefined => {
  if (!value) return undefined;
  if (typeof value === 'string') {
    const trimmed = value.replace(/\s+/g, ' ').trim();
    return trimmed || undefined;
  }

  if (Array.isArray(value)) {
    const chunks = value
      .map(item => extractDocText(item))
      .filter((item): item is string => Boolean(item));
    const joined = chunks.join(' ').replace(/\s+/g, ' ').trim();
    return joined || undefined;
  }

  if (typeof value === 'object') {
    const fromText = extractDocText((value as any).text);
    const fromContent = extractDocText((value as any).content);
    const joined = [fromText, fromContent].filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
    return joined || undefined;
  }

  return undefined;
};

const mapIssueSummary = (issue: any) => ({
  key: toNonEmptyString(issue?.key),
  id: toNonEmptyString(issue?.id),
  summary: toNonEmptyString(issue?.fields?.summary),
  status: toNonEmptyString(issue?.fields?.status?.name),
  issueType: toNonEmptyString(issue?.fields?.issuetype?.name),
  priority: toNonEmptyString(issue?.fields?.priority?.name),
  assignee: toNonEmptyString(issue?.fields?.assignee?.displayName),
  projectKey: toNonEmptyString(issue?.fields?.project?.key),
  updatedAt: toNonEmptyString(issue?.fields?.updated),
});

const runViewProjectsAction = async (
  context: GeneratedActionContext,
  auth: JiraAuth,
  page: number,
  pageSize: number
): Promise<GeneratedActionResult> => {
  const startAt = Math.max(0, (page - 1) * pageSize);
  const query = toNonEmptyString(context.input.query);
  const body = await jiraFetch(auth, '/rest/api/3/project/search', {
    startAt,
    maxResults: pageSize,
    query,
  });

  const projects = (Array.isArray(body?.values) ? body.values : [])
    .map((project: any) => ({
      id: toNonEmptyString(project?.id),
      key: toNonEmptyString(project?.key),
      name: toNonEmptyString(project?.name),
      type: toNonEmptyString(project?.projectTypeKey),
      url: toNonEmptyString(project?.self)
        ? `${auth.siteBaseUrl}/jira/projects/${encodeURIComponent(String(project?.key || '').trim())}`
        : undefined,
    }))
    .filter((item: any) => Boolean(item.key && item.name));

  const viewUrl = query
    ? `${auth.siteBaseUrl}/jira/projects?query=${encodeURIComponent(query)}`
    : `${auth.siteBaseUrl}/jira/projects`;
  const nav = await navigateToView(context, viewUrl, 'view_projects');

  return {
    success: true,
    action: context.action,
    query,
    tabId: nav.tabId,
    appId: nav.appId,
    url: nav.url || viewUrl,
    title: nav.title || 'Jira projects',
    ...(nav.capturePath ? { capturePath: nav.capturePath } : {}),
    ...(nav.screenshotPath ? { screenshotPath: nav.screenshotPath } : {}),
    data: {
      count: projects.length,
      page,
      pageSize,
      startAt,
      projects,
      source: 'jira_rest_api',
    },
  };
};

const searchIssuesViaApi = async (
  auth: JiraAuth,
  jql: string,
  startAt: number,
  maxResults: number
): Promise<any> => {
  try {
    return await jiraFetch(auth, '/rest/api/3/search/jql', {
      jql,
      startAt,
      maxResults,
      fields: 'summary,status,assignee,project,issuetype,priority,updated',
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error || 'unknown_error');
    if (!/HTTP 404|route|endpoint|not found/i.test(message)) {
      throw error;
    }
    return await jiraFetch(auth, '/rest/api/3/search', {
      jql,
      startAt,
      maxResults,
      fields: 'summary,status,assignee,project,issuetype,priority,updated',
    });
  }
};

const runSearchIssuesAction = async (
  context: GeneratedActionContext,
  auth: JiraAuth,
  page: number,
  pageSize: number
): Promise<GeneratedActionResult> => {
  const query = toNonEmptyString(context.input.query);
  const jql = resolveJql(query);
  const startAt = Math.max(0, (page - 1) * pageSize);

  const body = await searchIssuesViaApi(auth, jql, startAt, pageSize);
  const issues = (Array.isArray(body?.issues) ? body.issues : [])
    .map((issue: any) => ({
      ...mapIssueSummary(issue),
      url: toNonEmptyString(issue?.key)
        ? `${auth.siteBaseUrl}/browse/${encodeURIComponent(issue.key)}`
        : undefined,
    }))
    .filter((item: any) => Boolean(item.key && item.summary));

  const viewUrl = `${auth.siteBaseUrl}/issues/?jql=${encodeURIComponent(jql)}`;
  const nav = await navigateToView(context, viewUrl, 'view_issue_search');

  return {
    success: true,
    action: context.action,
    query,
    tabId: nav.tabId,
    appId: nav.appId,
    url: nav.url || viewUrl,
    title: nav.title || 'Jira issue search',
    ...(nav.capturePath ? { capturePath: nav.capturePath } : {}),
    ...(nav.screenshotPath ? { screenshotPath: nav.screenshotPath } : {}),
    data: {
      jql,
      count: issues.length,
      page,
      pageSize,
      startAt,
      issues,
      source: 'jira_rest_api',
    },
  };
};

const resolveIssueKey = async (
  context: GeneratedActionContext,
  auth: JiraAuth
): Promise<string | undefined> => {
  const explicit = toNonEmptyString(context.input.issueKey);
  if (explicit) return explicit;

  const query = toNonEmptyString(context.input.query);
  if (!query) return undefined;

  const jql = resolveJql(query);
  const body = await searchIssuesViaApi(auth, jql, 0, 1);
  const first = Array.isArray(body?.issues) ? body.issues[0] : undefined;
  return toNonEmptyString(first?.key);
};

const runOpenIssueAction = async (
  context: GeneratedActionContext,
  auth: JiraAuth
): Promise<GeneratedActionResult> => {
  const issueKey = await resolveIssueKey(context, auth);
  if (!issueKey) {
    throw new Error(
      'No Jira issue found. Provide issueKey or a query that matches at least one issue.'
    );
  }

  const issue = await jiraFetch(auth, `/rest/api/3/issue/${encodeURIComponent(issueKey)}`, {
    fields: 'summary,status,assignee,reporter,project,issuetype,priority,updated,description',
  });

  const issueUrl = `${auth.siteBaseUrl}/browse/${encodeURIComponent(issueKey)}`;
  const nav = await navigateToView(context, issueUrl, 'view_issue');
  const descriptionText = extractDocText(issue?.fields?.description);

  return {
    success: true,
    action: context.action,
    issueKey,
    tabId: nav.tabId,
    appId: nav.appId,
    url: nav.url || issueUrl,
    title: nav.title || toNonEmptyString(issue?.fields?.summary) || issueKey,
    ...(nav.capturePath ? { capturePath: nav.capturePath } : {}),
    ...(nav.screenshotPath ? { screenshotPath: nav.screenshotPath } : {}),
    data: {
      issue: {
        ...mapIssueSummary(issue),
        descriptionText,
        reporter: toNonEmptyString(issue?.fields?.reporter?.displayName),
        url: issueUrl,
      },
      source: 'jira_rest_api',
    },
  };
};

export const runToolAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  const action = String(context.action || '').trim() as JiraAction;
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

  const auth = resolveJiraAuth(context.input);
  if (!auth) {
    return await buildAuthRequiredResult(
      context,
      'Missing Jira credentials for API access.',
      toNonEmptyString(context.input.siteUrl)
    );
  }

  try {
    let output: GeneratedActionResult;
    if (action === 'view_projects') {
      output = await runViewProjectsAction(context, auth, page, pageSize);
    } else if (action === 'search_issues') {
      output = await runSearchIssuesAction(context, auth, page, pageSize);
    } else if (action === 'open_issue') {
      output = await runOpenIssueAction(context, auth);
    } else {
      throw new Error(`Unsupported action "${action}" for ${context.toolId}.`);
    }

    if (waitMs > 0) {
      await sleep(waitMs);
    }
    await maybeAddView(output, context, String(output.appId || 'jira'));
    return output;
  } catch (error) {
    if (error instanceof AtlassianAuthError) {
      return await buildAuthRequiredResult(context, error.message, auth.siteBaseUrl);
    }
    throw error;
  }
};
