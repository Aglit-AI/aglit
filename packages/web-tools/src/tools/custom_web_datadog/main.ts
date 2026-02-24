#!/usr/bin/env -S npx ts-node
import type { DatadogToolInput, DatadogToolOutput } from './shared/action-tool-types';
import { resolveToolInput } from './shared/args';
import { runTool, sleep, unwrapToolResult, finalizeWebToolOutput } from './shared/runtime';

type DatadogAction = DatadogToolInput['action'];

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

const DEFAULT_BASE_URL = 'https://app.datadoghq.com';
const DEFAULT_WAIT_MS = 1500;
const MAX_WAIT_MS = 10_000;
const MAX_SCRIPT_TIMEOUT_MS = 30_000;

const parseString = (value: unknown): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
};

const parseStringOrNumber = (value: unknown): string | undefined => {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(Math.trunc(value));
  }
  return parseString(value);
};

const parseNumber = (value: unknown): number | undefined => {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return undefined;
    const parsed = Number(trimmed);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
};

const parseBoolean = (value: unknown): boolean | undefined => {
  if (typeof value !== 'boolean') return undefined;
  return value;
};

const isAllowedDatadogHost = (hostname: string): boolean => {
  const normalized = hostname.toLowerCase();
  return (
    normalized === 'datadoghq.com' ||
    normalized.endsWith('.datadoghq.com') ||
    normalized === 'ddog-gov.com' ||
    normalized.endsWith('.ddog-gov.com')
  );
};

const normalizeDatadogUrl = (rawUrl: string): string => {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('url must be a valid absolute URL.');
  }
  if (!isAllowedDatadogHost(parsed.hostname)) {
    throw new Error(`Unsupported Datadog host "${parsed.hostname}".`);
  }
  return parsed.toString();
};

const normalizeDatadogBaseUrl = (rawUrl: string): string => {
  const normalized = normalizeDatadogUrl(rawUrl);
  const parsed = new URL(normalized);
  return `${parsed.protocol}//${parsed.host}`;
};

type NormalizedInput = DatadogToolInput & {
  action: DatadogAction;
  waitMs: number;
  returnView: boolean;
  url?: string;
  title?: string;
  siteUrl?: string;
  metricQuery?: string;
  fromSecondsAgo: number;
  toSecondsAgo: number;
  apiKeyName?: string;
  applicationKeyName?: string;
  keyScopes: string[];
  monitorId?: string;
};

const normalizeTabId = (value: unknown): number | undefined => {
  const parsed = parseNumber(value);
  if (parsed === undefined) return undefined;
  return Math.trunc(parsed);
};

const normalizeScriptResult = (value: any): any => {
  if (typeof value !== 'string') return value;
  const trimmed = value.trim();
  if (!trimmed) return value;
  try {
    return JSON.parse(trimmed);
  } catch {
    return value;
  }
};

const parseStringArray = (value: unknown): string[] => {
  if (!Array.isArray(value)) return [];
  return value
    .map(entry => parseString(entry))
    .filter((entry): entry is string => Boolean(entry));
};

const extractDatadogBaseUrlFromText = (value: unknown): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const matches = value.match(/https?:\/\/[^\s"'<>]+/gi);
  if (!matches) return undefined;
  for (const candidate of matches) {
    try {
      const normalized = normalizeDatadogBaseUrl(candidate);
      return normalized;
    } catch {
      // Continue to next candidate.
    }
  }
  return undefined;
};

const normalizeInput = (raw: Record<string, unknown>): NormalizedInput => {
  const action = (parseString(raw.action) || 'open') as DatadogAction;
  const allowed: DatadogAction[] = [
    'open',
    'open_url',
    'view_dashboards',
    'view_error_metrics',
    'view_create_chat_metrics',
    'create_error_rate_dashboard',
    'create_error_rate_dashboard_api',
    'query_metrics_api',
    'list_api_keys',
    'list_application_keys',
    'create_monitor',
    'view_slos',
    'view_alarms',
    'open_api_keys',
    'open_application_keys',
    'create_api_key',
    'create_application_key',
    'view_alerts',
    'view_monitors',
    'view_logs',
    'view_apm',
    'view_infrastructure',
    'view_incidents',
    'search_logs',
  ];
  if (!allowed.includes(action)) {
    throw new Error(`Unsupported action "${action}".`);
  }

  const waitMs = parseNumber(raw.waitMs);
  const fromSecondsAgoRaw = parseNumber(raw.fromSecondsAgo);
  const toSecondsAgoRaw = parseNumber(raw.toSecondsAgo);
  const fromSecondsAgo =
    fromSecondsAgoRaw !== undefined && fromSecondsAgoRaw >= 60 ? Math.trunc(fromSecondsAgoRaw) : 3600;
  const toSecondsAgo =
    toSecondsAgoRaw !== undefined && toSecondsAgoRaw >= 0 ? Math.trunc(toSecondsAgoRaw) : 0;

  return {
    action,
    query: parseString(raw.query),
    url: parseString(raw.url),
    title: parseString(raw.title),
    siteUrl: parseString(raw.siteUrl),
    metricQuery: parseString(raw.metricQuery),
    fromSecondsAgo,
    toSecondsAgo: Math.min(toSecondsAgo, Math.max(0, fromSecondsAgo - 60)),
    apiKeyName: parseString(raw.apiKeyName),
    applicationKeyName: parseString(raw.applicationKeyName),
    keyScopes: parseStringArray(raw.keyScopes),
    monitorId: parseString(raw.monitorId),
    windowId: parseString(raw.windowId),
    browserType: parseString(raw.browserType) as DatadogToolInput['browserType'],
    displayNumber: parseNumber(raw.displayNumber),
    waitMs: waitMs !== undefined && waitMs >= 0 ? Math.min(waitMs, MAX_WAIT_MS) : DEFAULT_WAIT_MS,
    returnView: parseBoolean(raw.returnView) ?? false,
  };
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
    tabId: normalizeTabId(navResult.tabId ?? navResult.windowId),
    appId: navResult.appId,
    url: navResult.url || url,
    title: navResult.title,
    capturePath: navResult.capturePath,
    screenshotPath: navResult.screenshotPath,
  };
};

const runBrowserScript = async (
  windowId: string,
  tabId: number | undefined,
  code: string,
  reason: string,
  timeoutMs: number = 15_000
) => {
  const response = await runTool({
    toolName: 'p1_browser',
    args: {
      action: 'execute_javascript',
      windowId,
      ...(tabId !== undefined ? { tabId } : {}),
      code,
      timeout: Math.min(timeoutMs, MAX_SCRIPT_TIMEOUT_MS),
    },
    reason,
    timeoutMs: Math.max(30_000, timeoutMs + 5_000),
  });
  const result = unwrapToolResult(response) || {};
  return normalizeScriptResult(
    result?.returnValue ?? result?.structuredResponse?.result ?? result?.result ?? result
  );
};

const captureView = async (appId: string | undefined, reason: string): Promise<ViewSummary> => {
  if (!appId) return {};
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
  };
};

const detectDatadogBaseUrlFromWindow = async (windowId: string): Promise<string | undefined> => {
  const detected = await runBrowserScript(
    windowId,
    undefined,
    `(() => {
      const href = String(location.href || '');
      const origin = String(location.origin || '');
      return { href, origin, host: String(location.hostname || '') };
    })()`,
    'Detect Datadog region from current tab'
  );
  if (!detected?.origin || !detected?.host) return undefined;
  if (!isAllowedDatadogHost(String(detected.host))) return undefined;
  return String(detected.origin);
};

const detectDatadogBaseUrlFromOpenTabs = async (
  input: NormalizedInput,
  logs: string[]
): Promise<string | undefined> => {
  try {
    const response = await runTool({
      toolName: 'p1_browser',
      args: {
        action: 'list_tabs',
        ...(input.windowId ? { windowId: input.windowId } : {}),
      },
      reason: 'Discover Datadog site from open browser tabs',
      timeoutMs: 30_000,
    });
    const result = unwrapToolResult(response) || {};
    const tabs = Array.isArray((result as any).tabs) ? ((result as any).tabs as any[]) : [];
    for (const tab of tabs) {
      const candidate =
        parseString(tab?.url) ||
        parseString(tab?.currentUrl) ||
        extractDatadogBaseUrlFromText(parseString(tab?.title));
      if (!candidate) continue;
      try {
        const normalized = normalizeDatadogBaseUrl(candidate);
        logs.push(`Detected Datadog site from open tabs: ${normalized}`);
        return normalized;
      } catch {
        // Ignore non-Datadog URLs.
      }
    }
  } catch (error) {
    logs.push(`Open tab discovery unavailable: ${error instanceof Error ? error.message : String(error)}`);
  }
  return undefined;
};

const detectDatadogBaseUrlFromHistory = async (
  input: NormalizedInput,
  logs: string[]
): Promise<string | undefined> => {
  try {
    const response = await runTool({
      toolName: 'p1_browser',
      args: {
        action: 'list_history',
        limit: 40,
        activeOnly: true,
        ...(input.windowId ? { windowId: input.windowId } : {}),
      },
      reason: 'Discover Datadog site from browser history',
      timeoutMs: 30_000,
    });
    const result = unwrapToolResult(response) || {};
    const sessions = Array.isArray((result as any).sessions) ? ((result as any).sessions as any[]) : [];
    for (const session of sessions) {
      const candidate = parseString(session?.currentUrl) || parseString(session?.url);
      if (!candidate) continue;
      try {
        const normalized = normalizeDatadogBaseUrl(candidate);
        logs.push(`Detected Datadog site from browser history: ${normalized}`);
        return normalized;
      } catch {
        // Ignore non-Datadog URLs.
      }
    }
  } catch (error) {
    logs.push(
      `History discovery unavailable: ${error instanceof Error ? error.message : String(error)}`
    );
  }
  return undefined;
};

const runDatadogApiRequest = async (
  windowId: string,
  tabId: number | undefined,
  request: {
    method: string;
    path: string;
    body?: Record<string, unknown>;
    redactSecrets?: boolean;
  },
  reason: string
) => {
  return await runBrowserScript(
    windowId,
    tabId,
    `(() => (async () => {
      const headers = { 'content-type': 'application/json' };
      const csrf =
        document.querySelector('meta[name="csrf-token"]')?.getAttribute('content') ||
        document.querySelector('meta[name="dd-csrf-token"]')?.getAttribute('content') ||
        '';
      if (csrf) headers['x-csrf-token'] = csrf;
      const redact = (value) => {
        if (typeof value !== 'string') return null;
        if (!value) return null;
        if (value.length <= 8) return '***';
        return value.slice(0, 4) + '...' + value.slice(-4);
      };
      try {
        const response = await fetch(${JSON.stringify(request.path)}, {
          method: ${JSON.stringify(request.method)},
          credentials: 'include',
          headers,
          ${request.body ? `body: JSON.stringify(${JSON.stringify(request.body)}),` : ''}
        });
        const text = await response.text();
        let parsed = null;
        try { parsed = JSON.parse(text); } catch {}
        const maybeSecret =
          parsed?.api_key ||
          parsed?.application_key ||
          parsed?.key ||
          parsed?.data?.attributes?.key ||
          null;
        const safeBody = ${request.redactSecrets ? 'parsed ? { ...parsed } : null' : 'parsed'};
        if (${Boolean(request.redactSecrets)} && safeBody) {
          if (safeBody.api_key) safeBody.api_key = redact(safeBody.api_key);
          if (safeBody.application_key) safeBody.application_key = redact(safeBody.application_key);
          if (safeBody.key) safeBody.key = redact(safeBody.key);
          if (safeBody.data?.attributes?.key) {
            safeBody.data = { ...safeBody.data, attributes: { ...safeBody.data.attributes, key: redact(safeBody.data.attributes.key) } };
          }
        }
        return {
          ok: response.ok,
          status: response.status,
          body: safeBody,
          hasSecret: Boolean(maybeSecret),
          secretPreview: redact(maybeSecret),
          textSnippet: ${Boolean(request.redactSecrets)} ? undefined : String(text || '').slice(0, 1200),
        };
      } catch (error) {
        return { ok: false, status: 0, error: String(error) };
      }
    })())`,
    reason,
    30_000
  );
};

const redactDatadogSecret = (value: string | undefined): string | undefined => {
  if (!value || value.length <= 8) return value;
  return `${value.slice(0, 4)}...${value.slice(-4)}`;
};

const summarizeDatadogKeys = (raw: unknown): Array<Record<string, unknown>> => {
  const body = (typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {}) as Record<
    string,
    unknown
  >;
  const entries = Array.isArray(body.keys)
    ? (body.keys as unknown[])
    : Array.isArray(body.application_keys)
      ? (body.application_keys as unknown[])
      : Array.isArray(body.data)
        ? (body.data as unknown[])
        : [];

  return entries
    .map(entry => {
      const item = (typeof entry === 'object' && entry !== null ? (entry as Record<string, unknown>) : {}) as Record<
        string,
        unknown
      >;
      const attributes = (typeof item.attributes === 'object' && item.attributes !== null
        ? (item.attributes as Record<string, unknown>)
        : {}) as Record<string, unknown>;
      const key = parseString(item.key) || parseString(attributes.key);
      const name = parseString(item.name) || parseString(attributes.name);
      const created = parseString(item.created) || parseString(item.created_at) || parseString(attributes.created);
      const id = parseString(item.id) || parseString(attributes.id);
      const type = parseString(item.type) || parseString(attributes.type);
      return {
        id,
        name,
        keyPreview: key ? redactDatadogSecret(key) : undefined,
        created,
        type,
        scopes: attributes.scopes || item.scopes,
      };
    })
    .filter(item => item.id || item.name || item.keyPreview);
};

const PROVIDER_ERROR_RATE_QUERY =
  '100 * ((sum:aglit.public_api.request.provider_error{*}.as_count() + sum:aglit.public_api.request.server_error{*}.as_count() + sum:aglit.desktop_api.request.provider_error{*}.as_count() + sum:aglit.desktop_api.request.server_error{*}.as_count()) / clamp_min(sum:aglit.public_api.request.count{*}.as_count() + sum:aglit.desktop_api.request.count{*}.as_count(),1))';
const CREATE_CHAT_COUNT_QUERY =
  'sum:aglit.public_api.chat.create{*}.as_count() + sum:aglit.desktop_api.chat.create{*}.as_count()';
const CREATE_CHAT_ERROR_RATE_QUERY =
  '100 * ((sum:aglit.public_api.chat.create.error{*}.as_count() + sum:aglit.desktop_api.chat.create.error{*}.as_count()) / clamp_min(sum:aglit.public_api.chat.create{*}.as_count() + sum:aglit.desktop_api.chat.create{*}.as_count(),1))';

const buildLogsSearchUrl = (baseUrl: string, query: string): string => {
  const url = new URL(`${baseUrl}/logs`);
  url.searchParams.set('query', query);
  return url.toString();
};

const buildMetricsExplorerUrl = (baseUrl: string, query: string): string => {
  const url = new URL(`${baseUrl}/metric/explorer`);
  url.searchParams.set('query', query);
  return url.toString();
};

const buildActionUrls = (baseUrl: string): Record<string, string> => ({
  open: baseUrl,
  open_url: baseUrl,
  view_dashboards: `${baseUrl}/dashboard/lists`,
  view_error_metrics: buildMetricsExplorerUrl(baseUrl, PROVIDER_ERROR_RATE_QUERY),
  view_create_chat_metrics: buildMetricsExplorerUrl(baseUrl, CREATE_CHAT_COUNT_QUERY),
  create_error_rate_dashboard: `${baseUrl}/dashboard/lists`,
  create_error_rate_dashboard_api: `${baseUrl}/dashboard/lists`,
  query_metrics_api: `${baseUrl}/metric/explorer`,
  list_api_keys: `${baseUrl}/organization-settings/api-keys`,
  list_application_keys: `${baseUrl}/organization-settings/application-keys`,
  create_monitor: `${baseUrl}/monitors/manage`,
  open_api_keys: `${baseUrl}/organization-settings/api-keys`,
  open_application_keys: `${baseUrl}/organization-settings/application-keys`,
  create_api_key: `${baseUrl}/organization-settings/api-keys`,
  create_application_key: `${baseUrl}/organization-settings/application-keys`,
  view_alerts: `${baseUrl}/monitors/triggered`,
  view_alarms: `${baseUrl}/monitors/triggered`,
  view_monitors: `${baseUrl}/monitors/manage`,
  view_slos: `${baseUrl}/service-management/slo`,
  view_logs: `${baseUrl}/logs`,
  view_apm: `${baseUrl}/apm/traces`,
  view_infrastructure: `${baseUrl}/infrastructure`,
  view_incidents: `${baseUrl}/incidents`,
});

const ACTION_REASONS: Record<string, string> = {
  open: 'Open Datadog',
  open_url: 'Open Datadog URL',
  view_dashboards: 'View Datadog dashboards',
  view_error_metrics: 'Open Datadog provider error-rate metrics',
  view_create_chat_metrics: 'Open Datadog create-chat metrics',
  create_error_rate_dashboard: 'Create Datadog error-rate dashboard',
  create_error_rate_dashboard_api: 'Create Datadog error-rate dashboard via API',
  query_metrics_api: 'Query Datadog metrics API',
  list_api_keys: 'List Datadog API keys',
  list_application_keys: 'List Datadog application keys',
  create_monitor: 'Create Datadog monitor',
  view_alarms: 'View Datadog alarms',
  view_slos: 'View Datadog SLO and SLA',
  open_api_keys: 'Open Datadog API keys',
  open_application_keys: 'Open Datadog application keys',
  create_api_key: 'Create Datadog API key',
  create_application_key: 'Create Datadog application key',
  view_alerts: 'Check Datadog alerts',
  view_monitors: 'View Datadog monitors',
  view_logs: 'View Datadog logs',
  view_apm: 'View Datadog APM traces',
  view_infrastructure: 'View Datadog infrastructure',
  view_incidents: 'View Datadog incidents',
  search_logs: 'Search Datadog logs',
};

let lastAction: DatadogAction = 'open';

const run = async () => {
  const startedAt = Date.now();
  const rawInput = resolveToolInput();
  const input = normalizeInput(rawInput);
  lastAction = input.action;
  const logs: string[] = [];
  const data: Record<string, unknown> = {};
  let createdDashboardUrl: string | undefined;
  let createdMonitorUrl: string | undefined;
  logs.push(`Action: ${input.action}`);
  if (input.query) logs.push(`query: ${input.query}`);
  if (input.siteUrl) logs.push(`siteUrl: ${input.siteUrl}`);

  let baseUrl = DEFAULT_BASE_URL;
  if (input.siteUrl) {
    baseUrl = normalizeDatadogBaseUrl(input.siteUrl);
    logs.push(`Using explicit siteUrl base URL: ${baseUrl}`);
  } else {
    const fromTabs = await detectDatadogBaseUrlFromOpenTabs(input, logs);
    if (fromTabs) {
      baseUrl = fromTabs;
    } else {
      const fromHistory = await detectDatadogBaseUrlFromHistory(input, logs);
      if (fromHistory) {
        baseUrl = fromHistory;
      } else if (input.windowId) {
        const detectedBaseUrl = await detectDatadogBaseUrlFromWindow(input.windowId);
        if (detectedBaseUrl) {
          baseUrl = detectedBaseUrl;
          logs.push(`Detected Datadog base URL from active window: ${baseUrl}`);
        }
      }
    }
  }

  const actionUrls = buildActionUrls(baseUrl);
  let targetUrl = actionUrls[input.action] || baseUrl;
  if (input.action === 'view_monitors' && (input.monitorId || input.query)) {
    const monitorId = input.monitorId || input.query?.trim();
    if (!monitorId) {
      throw new Error('A valid monitorId is required for viewing monitors by ID.');
    }
    targetUrl = `${baseUrl}/monitors/${monitorId}`;
  } else if (input.action === 'search_logs') {
    if (!input.query) {
      throw new Error('query is required for search_logs action.');
    }
    targetUrl = buildLogsSearchUrl(baseUrl, input.query);
  } else if (input.action === 'open_url') {
    if (!input.url) {
      throw new Error('url is required for open_url action.');
    }
    targetUrl = normalizeDatadogUrl(input.url);
  }

  const reason = ACTION_REASONS[input.action] || 'Open Datadog';
  let nav = await navigateTo(targetUrl, input, reason);
  logs.push(
    `Navigated to ${nav.url || targetUrl} (windowId=${nav.windowId}, tabId=${String(nav.tabId)})`
  );
  data.actionUrl = nav.url || targetUrl;
  data.windowId = nav.windowId;
  data.tabId = nav.tabId !== undefined ? String(nav.tabId) : undefined;

  if (input.waitMs) {
    await sleep(input.waitMs);
    logs.push(`Waited ${input.waitMs}ms for page settle.`);
  }

  const pageState = await runBrowserScript(
    nav.windowId,
    nav.tabId,
    `(() => {
      const href = String(location.href || '');
      const title = String(document.title || '');
      const bodyText = String(document.body?.innerText || '').toLowerCase();
      return {
        href,
        title,
        isLoginPage: href.includes('/account/login') || title.toLowerCase().includes('log in'),
        isDatadogApp: (() => {
          try {
            const host = String(new URL(href).hostname || '');
            const isDatadogHost =
              host === 'datadoghq.com' ||
              host.endsWith('.datadoghq.com') ||
              host === 'ddog-gov.com' ||
              host.endsWith('.ddog-gov.com');
            return isDatadogHost && !href.includes('/account/login');
          } catch {
            return false;
          }
        })(),
        hasLoginPrompt:
          bodyText.includes('log in') ||
          bodyText.includes('sign in') ||
          bodyText.includes('enter your email')
      };
    })()`,
    'Capture Datadog page state'
  );
  data.pageState = pageState;
  if (pageState?.isLoginPage || pageState?.hasLoginPrompt) {
    logs.push('Datadog is showing login. User may need to authenticate before actions can run.');
  } else {
    logs.push(`Datadog page state captured: ${String(pageState?.href || nav.url || '')}`);
  }

  if (input.action === 'query_metrics_api') {
    const metricQuery = input.metricQuery || input.query || PROVIDER_ERROR_RATE_QUERY;
    const nowSec = Math.floor(Date.now() / 1000);
    const fromSec = nowSec - Math.max(input.fromSecondsAgo, input.toSecondsAgo + 60);
    const toSec = nowSec - input.toSecondsAgo;
    const queryPath = `/api/v1/query?from=${encodeURIComponent(String(fromSec))}&to=${encodeURIComponent(String(toSec))}&query=${encodeURIComponent(metricQuery)}`;
    const metricQueryResult = await runDatadogApiRequest(
      nav.windowId,
      nav.tabId,
      { method: 'GET', path: queryPath },
      'Query Datadog metrics via browser-authenticated API request'
    );
    data.metricsApi = metricQueryResult;
    const series = Array.isArray((metricQueryResult as any)?.body?.series)
      ? ((metricQueryResult as any).body.series as any[])
      : [];
    const totalPoints = series.reduce((sum, entry) => {
      const points = Array.isArray(entry?.pointlist) ? entry.pointlist.length : 0;
      return sum + points;
    }, 0);
    data.metricsApiSummary = {
      query: metricQuery,
      from: fromSec,
      to: toSec,
      seriesCount: series.length,
      totalPoints,
    };
    if (!(metricQueryResult as any)?.ok) {
      throw new Error(
        `Datadog metrics query failed with status ${String((metricQueryResult as any)?.status ?? 'unknown')}.`
      );
    }
    logs.push(`Queried metrics API successfully (${series.length} series, ${totalPoints} points).`);
  }

  if (input.action === 'list_api_keys' || input.action === 'list_application_keys') {
    const listPath = input.action === 'list_api_keys' ? '/api/v1/api_key' : '/api/v2/application_keys';
    const listResult = await runDatadogApiRequest(
      nav.windowId,
      nav.tabId,
      { method: 'GET', path: listPath, redactSecrets: true },
      input.action === 'list_api_keys'
        ? 'List Datadog API keys'
        : 'List Datadog application keys'
    );
    const listBody = (listResult as Record<string, unknown> | null)?.body;
    const summaries = summarizeDatadogKeys(listBody);
    data.keyList = {
      type: input.action,
      ok: (listResult as any)?.ok === true,
      status: (listResult as any)?.status,
      count: summaries.length,
      keys: summaries,
    };
    if ((listResult as any)?.ok) {
      logs.push(`Listed ${String(summaries.length)} ${input.action === 'list_api_keys' ? 'API' : 'application'} keys.`);
    } else {
      data.needsUserAction = true;
      data.reason = `${input.action === 'list_api_keys' ? 'API' : 'Application'} key list request failed; open key settings manually.`;
      logs.push(
        `Key list failed with status ${String((listResult as any)?.status ?? 'unknown')}; opened settings page for manual completion.`
      );
    }
  }

  if (input.action === 'create_monitor') {
    const monitorName = input.title || `Aglit Monitor ${Date.now()}`;
    const monitorQuery =
      input.query ||
      'avg(last_5m):sum:aglit.public_api.request.count{*}.as_count() > 0';
    const monitorCreate = await runDatadogApiRequest(
      nav.windowId,
      nav.tabId,
      {
        method: 'POST',
        path: '/api/v1/monitor',
        body: {
          type: 'query alert',
          name: monitorName,
          query: monitorQuery,
          message: 'Created by Aglit Datadog workflow.',
          options: {
            thresholds: { critical: 1, warning: 2 },
            notify_no_data: false,
            no_data_timeframe: null,
            include_tags: true,
            require_full_window: true,
          },
        },
      },
      'Create Datadog monitor via API request'
    );
    const monitorBody = (monitorCreate as Record<string, unknown> | null)?.body as
      | Record<string, unknown>
      | undefined;
    const monitorId =
      parseStringOrNumber(monitorBody?.id) || parseStringOrNumber((monitorBody?.options as Record<string, unknown> | undefined)?.id);
    data.monitorCreate = monitorCreate;
    if ((monitorCreate as any)?.ok && monitorId) {
      createdMonitorUrl = `${baseUrl}/monitors/${monitorId}`;
      const monitorNav = await navigateTo(createdMonitorUrl, { ...input, windowId: nav.windowId }, `Open created monitor ${monitorId}`);
      nav = monitorNav;
      data.actionUrl = nav.url || createdMonitorUrl;
      logs.push(`Monitor created via API and opened: ${data.actionUrl}`);
    } else if ((monitorCreate as any)?.ok) {
      logs.push('Monitor create API returned no monitor id; leaving monitor list open.');
      data.needsUserAction = true;
      data.reason = 'Monitor created, but direct monitor URL was unavailable.';
    } else {
      throw new Error(
        `Datadog monitor create failed with status ${String((monitorCreate as any)?.status ?? 'unknown')}.`
      );
    }
  }

  if (
    input.action === 'create_error_rate_dashboard_api' ||
    input.action === 'create_error_rate_dashboard'
  ) {
    const dashboardTitle = input.title || 'Aglit: Provider Error Rate vs Create Chat';
    const dashboardDescription =
      'Tracks provider error rate, create-chat volume, and create-chat error rate for Aglit APIs.';
    const dashboardWidgets = [
      { title: 'Provider Error Rate (%)', query: PROVIDER_ERROR_RATE_QUERY },
      { title: 'Create Chat Count', query: CREATE_CHAT_COUNT_QUERY },
      { title: 'Create Chat Error Rate (%)', query: CREATE_CHAT_ERROR_RATE_QUERY },
    ];
    data.dashboardDraft = {
      title: dashboardTitle,
      description: dashboardDescription,
      recommendedWidgets: dashboardWidgets,
    };

    const dashboardApiCreate = await runDatadogApiRequest(
      nav.windowId,
      nav.tabId,
      {
        method: 'POST',
        path: '/api/v1/dashboard',
        body: {
          title: dashboardTitle,
          description: dashboardDescription,
          layout_type: 'ordered',
          is_read_only: false,
          notify_list: [],
          template_variables: [],
          widgets: [
            {
              definition: {
                type: 'timeseries',
                title: 'Provider Error Rate (%)',
                show_legend: true,
                requests: [{ q: PROVIDER_ERROR_RATE_QUERY, display_type: 'line' }],
              },
            },
            {
              definition: {
                type: 'timeseries',
                title: 'Create Chat Count',
                show_legend: true,
                requests: [{ q: CREATE_CHAT_COUNT_QUERY, display_type: 'line' }],
              },
            },
            {
              definition: {
                type: 'timeseries',
                title: 'Create Chat Error Rate (%)',
                show_legend: true,
                requests: [{ q: CREATE_CHAT_ERROR_RATE_QUERY, display_type: 'line' }],
              },
            },
          ],
        },
      },
      'Create Datadog dashboard via browser-authenticated API request'
    );
    data.dashboardApiCreate = dashboardApiCreate;
    const dashboardApiBody = (dashboardApiCreate as Record<string, unknown> | null)?.body as
      | Record<string, unknown>
      | undefined;
    const dashboardUrlRaw =
      parseString(dashboardApiBody?.url) ||
      parseString((dashboardApiBody?.dashboard as Record<string, unknown> | undefined)?.url);
    const dashboardIdRaw =
      parseString(dashboardApiBody?.id) ||
      parseString((dashboardApiBody?.dashboard as Record<string, unknown> | undefined)?.id);
    if ((dashboardApiCreate as any)?.ok) {
      const dashboardPath = dashboardUrlRaw || (dashboardIdRaw ? `/dashboard/${dashboardIdRaw}` : undefined);
      createdDashboardUrl = dashboardPath
        ? dashboardPath.startsWith('http')
          ? dashboardPath
          : `${baseUrl}${dashboardPath.startsWith('/') ? '' : '/'}${dashboardPath}`
        : undefined;
      if (createdDashboardUrl) {
        data.actionUrl = createdDashboardUrl;
        logs.push(`Dashboard created via API: ${createdDashboardUrl}`);
        await navigateTo(createdDashboardUrl, { ...input, windowId: nav.windowId }, 'Open created dashboard');
      } else {
        logs.push('Dashboard API create succeeded but response did not include a dashboard URL.');
      }
    } else {
      logs.push(
        `Dashboard API create failed with status ${String((dashboardApiCreate as any)?.status ?? 'unknown')}.`
      );
    }

    if (input.action === 'create_error_rate_dashboard_api') {
      if (!createdDashboardUrl) {
        throw new Error(
          `Datadog dashboard API create failed (status ${String((dashboardApiCreate as any)?.status ?? 'unknown')}).`
        );
      }
    }
  }

  if (input.action === 'create_api_key' || input.action === 'create_application_key') {
    const isApiKey = input.action === 'create_api_key';
    const keyName =
      (isApiKey ? input.apiKeyName : input.applicationKeyName) ||
      `aglit-${isApiKey ? 'api' : 'app'}-key-${Date.now()}`;
    const keyRequest = isApiKey
      ? { method: 'POST', path: '/api/v1/api_key', body: { name: keyName }, redactSecrets: true }
      : {
          method: 'POST',
          path: '/api/v2/application_keys',
          body: {
            data: {
              type: 'application_keys',
              attributes: {
                name: keyName,
                scopes: input.keyScopes,
              },
            },
          },
          redactSecrets: true,
        };

    const keyCreateResult = await runDatadogApiRequest(
      nav.windowId,
      nav.tabId,
      keyRequest,
      isApiKey
        ? 'Create Datadog API key via browser-authenticated API request'
        : 'Create Datadog application key via browser-authenticated API request'
    );
    data.keyCreate = keyCreateResult;
    data.keyMetadata = {
      keyType: isApiKey ? 'api' : 'application',
      keyName,
      scopes: isApiKey ? undefined : input.keyScopes,
      keyPreview: (keyCreateResult as any)?.secretPreview || null,
    };

    if ((keyCreateResult as any)?.ok) {
      logs.push(`Created Datadog ${isApiKey ? 'API' : 'application'} key (value redacted).`);
    } else {
      logs.push(
        `Key creation API failed with status ${String((keyCreateResult as any)?.status ?? 'unknown')}; opened settings page for manual completion.`
      );
      data.needsUserAction = true;
      data.reason = `${isApiKey ? 'API' : 'Application'} key creation API call failed; finish in settings UI.`;
    }
  }

  if (input.action === 'create_error_rate_dashboard' && !createdDashboardUrl) {
    const dashboardTitle = input.title || 'Aglit: Provider Error Rate vs Create Chat';
    const dashboardDescription =
      'Tracks provider error rate, create-chat volume, and create-chat error rate for Aglit APIs.';
    const dashboardWidgets = [
      { title: 'Provider Error Rate (%)', query: PROVIDER_ERROR_RATE_QUERY },
      { title: 'Create Chat Count', query: CREATE_CHAT_COUNT_QUERY },
      { title: 'Create Chat Error Rate (%)', query: CREATE_CHAT_ERROR_RATE_QUERY },
    ];
    data.dashboardDraft = {
      title: dashboardTitle,
      description: dashboardDescription,
      recommendedWidgets: dashboardWidgets,
    };

    const dashboardApiCreate = await runBrowserScript(
      nav.windowId,
      nav.tabId,
      `(() => (async () => {
        const payload = {
          title: ${JSON.stringify(dashboardTitle)},
          description: ${JSON.stringify(dashboardDescription)},
          layout_type: 'ordered',
          is_read_only: false,
          notify_list: [],
          template_variables: [],
          widgets: [
            { definition: { type: 'timeseries', title: ${JSON.stringify('Provider Error Rate (%)')}, show_legend: true, requests: [{ q: ${JSON.stringify(PROVIDER_ERROR_RATE_QUERY)}, display_type: 'line' }] } },
            { definition: { type: 'timeseries', title: ${JSON.stringify('Create Chat Count')}, show_legend: true, requests: [{ q: ${JSON.stringify(CREATE_CHAT_COUNT_QUERY)}, display_type: 'line' }] } },
            { definition: { type: 'timeseries', title: ${JSON.stringify('Create Chat Error Rate (%)')}, show_legend: true, requests: [{ q: ${JSON.stringify(CREATE_CHAT_ERROR_RATE_QUERY)}, display_type: 'line' }] } },
          ],
        };
        try {
          const response = await fetch('/api/v1/dashboard', {
            method: 'POST',
            credentials: 'include',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(payload),
          });
          const text = await response.text();
          let parsed = null;
          try { parsed = JSON.parse(text); } catch {}
          const dashboardUrlRaw =
            typeof parsed?.url === 'string'
              ? parsed.url
              : typeof parsed?.dashboard?.url === 'string'
                ? parsed.dashboard.url
                : null;
          const dashboardIdRaw =
            typeof parsed?.id === 'string'
              ? parsed.id
              : typeof parsed?.dashboard?.id === 'string'
                ? parsed.dashboard.id
                : null;
          const dashboardUrl =
            typeof dashboardUrlRaw === 'string' && dashboardUrlRaw.length > 0
              ? dashboardUrlRaw
              : dashboardIdRaw
                ? '/dashboard/' + encodeURIComponent(String(dashboardIdRaw))
                : null;
          if (dashboardUrl) {
            try {
              const absoluteUrl = dashboardUrl.startsWith('http')
                ? dashboardUrl
                : String(location.origin || '') + (dashboardUrl.startsWith('/') ? '' : '/') + dashboardUrl;
              location.assign(absoluteUrl);
            } catch {}
          }
          return {
            ok: response.ok,
            status: response.status,
            dashboardUrl,
            dashboardId: dashboardIdRaw,
            responseSnippet: String(text || '').slice(0, 1200),
          };
        } catch (error) {
          return { ok: false, status: 0, error: String(error) };
        }
      })())`,
      'Create Datadog dashboard with widgets via API',
      30_000
    );
    data.dashboardApiCreate = dashboardApiCreate;
    await sleep(3500);
    const apiCreateState = await runBrowserScript(
      nav.windowId,
      nav.tabId,
      `(() => ({ href: String(location.href || ''), title: String(document.title || '') }))()`,
      'Read Datadog URL after API create attempt',
      12_000
    );
    data.dashboardApiCreateState = apiCreateState;
    const apiHref = parseString((apiCreateState as Record<string, unknown> | null)?.href);
    if (
      apiHref &&
      apiHref.includes('/dashboard/') &&
      !apiHref.includes('/dashboard/lists') &&
      !apiHref.includes('/dashboard/new')
    ) {
      createdDashboardUrl = apiHref;
      data.actionUrl = createdDashboardUrl;
      logs.push(`Dashboard created via Datadog API and opened: ${createdDashboardUrl}`);
    }

    if (!createdDashboardUrl) {
      const createEntryResult = await runBrowserScript(
      nav.windowId,
      nav.tabId,
      `(() => {
        const findCreateButton = () =>
          Array.from(
            document.querySelectorAll('button, [role="button"], a[role="button"], a')
          )
            .filter(node => {
              const text = String(node.textContent || '').trim().toLowerCase();
              if (!(text === 'new dashboard' || text.includes('new dashboard'))) return false;
              const rect = node.getBoundingClientRect();
              const style = window.getComputedStyle(node);
              return (
                rect.width > 8 &&
                rect.height > 8 &&
                style.visibility !== 'hidden' &&
                style.display !== 'none'
              );
            })
            .sort((a, b) => {
              const ar = a.getBoundingClientRect();
              const br = b.getBoundingClientRect();
              // Prefer controls in the main viewport area over nav/sidebar duplicates.
              const aScore = ar.width * ar.height - ar.left;
              const bScore = br.width * br.height - br.left;
              return bScore - aScore;
            })[0];

        const beforeHref = String(location.href || '');
        return new Promise(resolve => {
          const deadline = Date.now() + 15000;
          const attempt = () => {
            const button = findCreateButton();
            if (button && typeof button.click === 'function') {
              button.click();
              resolve({
                clicked: true,
                buttonText: String(button.textContent || '').trim(),
                beforeHref,
                afterHref: String(location.href || ''),
              });
              return;
            }
            if (Date.now() >= deadline) {
              const samples = Array.from(
                document.querySelectorAll('button, [role="button"], a[role="button"], a')
              )
                .map(node => String(node.textContent || '').trim())
                .filter(Boolean)
                .slice(0, 80);
              resolve({
                clicked: false,
                reason: 'new_dashboard_button_not_found',
                beforeHref,
                afterHref: String(location.href || ''),
                sampledControls: samples,
              });
              return;
            }
            setTimeout(attempt, 500);
          };
          attempt();
        });
      })()`,
      'Open Datadog new dashboard flow',
      30_000
    );
      await sleep(3000);
      const createEntryState = await runBrowserScript(
      nav.windowId,
      nav.tabId,
      `(() => ({ href: String(location.href || ''), title: String(document.title || '') }))()`,
      'Capture Datadog dashboard builder entry state',
      15_000
    );
      let createEntryStateFinal = createEntryState;
      if (
      String((createEntryState as Record<string, unknown> | null)?.href || '').includes(
        '/dashboard/lists'
      )
    ) {
        const createButtonCoords = await runBrowserScript(
        nav.windowId,
        nav.tabId,
        `(() => {
          const button = Array.from(
            document.querySelectorAll('button, [role="button"], a[role="button"], a')
          )
            .filter(node => {
              const text = String(node.textContent || '').trim().toLowerCase();
              if (!(text === 'new dashboard' || text.includes('new dashboard'))) return false;
              const rect = node.getBoundingClientRect();
              const style = window.getComputedStyle(node);
              return (
                rect.width > 8 &&
                rect.height > 8 &&
                style.visibility !== 'hidden' &&
                style.display !== 'none'
              );
            })
            .sort((a, b) => {
              const ar = a.getBoundingClientRect();
              const br = b.getBoundingClientRect();
              const aScore = ar.width * ar.height - ar.left;
              const bScore = br.width * br.height - br.left;
              return bScore - aScore;
            })[0];
          if (!button) return { found: false };
          const r = button.getBoundingClientRect();
          return {
            found: true,
            x: Math.round(r.left + r.width / 2),
            y: Math.round(r.top + r.height / 2),
            text: String(button.textContent || '').trim(),
          };
        })()`,
        'Locate New Dashboard button coordinates',
        15_000
      );
        if (createButtonCoords?.found && createButtonCoords?.x && createButtonCoords?.y) {
          await runTool({
          toolName: 'p1_browser',
          args: {
            action: 'click',
            windowId: nav.windowId,
            x: Number(createButtonCoords.x),
            y: Number(createButtonCoords.y),
            clickType: 'left',
          },
          reason: 'Click New Dashboard button by coordinates',
        });
          await sleep(3000);
          createEntryStateFinal = await runBrowserScript(
          nav.windowId,
          nav.tabId,
          `(() => ({ href: String(location.href || ''), title: String(document.title || '') }))()`,
          'Capture Datadog state after coordinate click',
          15_000
        );
        }
      }
      data.dashboardCreateEntry = {
        click: createEntryResult,
        state: createEntryStateFinal,
      };
      const createdHrefFromEntry = parseString(
        ((createEntryStateFinal as Record<string, unknown> | null)?.href as unknown) ?? ''
      );
      if (
        createdHrefFromEntry &&
        createdHrefFromEntry.includes('/dashboard/') &&
        !createdHrefFromEntry.includes('/dashboard/lists') &&
        !createdHrefFromEntry.includes('/dashboard/new')
      ) {
        createdDashboardUrl = createdHrefFromEntry;
        data.actionUrl = createdDashboardUrl;
        logs.push(`Entered dashboard URL: ${createdDashboardUrl}`);
      }

      const dashboardPrefill = await runBrowserScript(
        nav.windowId,
        nav.tabId,
        `(() => {
        const title = ${JSON.stringify('Aglit: Provider Error Rate vs Create Chat')};
        const selectedTitle = ${JSON.stringify(dashboardTitle)};
        const selectors = [
          'input[name="title"]',
          'input[id*="title"]',
          'input[placeholder*="Title"]',
          'input[aria-label*="Title"]',
          'textarea[name="title"]',
          'textarea[id*="title"]',
          'textarea[aria-label*="Title"]'
        ];
        const field = selectors
          .map(selector => document.querySelector(selector))
          .find(node => node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement);
        if (field) {
          field.focus();
          field.value = selectedTitle || title;
          field.dispatchEvent(new Event('input', { bubbles: true }));
          field.dispatchEvent(new Event('change', { bubbles: true }));
        }
        return {
          titleApplied: Boolean(field),
          title: selectedTitle || title,
          href: String(location.href || '')
        };
        })()`,
        'Prepare dashboard title',
        20_000
      );
      data.dashboardDraft = {
        title: dashboardTitle,
        description: dashboardDescription,
        recommendedWidgets: dashboardWidgets,
      };
      data.dashboardPrefill = dashboardPrefill;
      logs.push('Prepared dashboard draft with provider-error and create-chat metrics.');

      const dashboardSaveClick = await runBrowserScript(
        nav.windowId,
        nav.tabId,
        `(() => {
        const beforeHref = String(location.href || '');
        const candidates = Array.from(
          document.querySelectorAll('button, [role="button"], a[role="button"], input[type="submit"]')
        );
        const target = candidates.find(node => {
          const text =
            (node instanceof HTMLInputElement ? node.value : node.textContent || '').toLowerCase();
          const aria = String(node.getAttribute('aria-label') || '').toLowerCase();
          const dataAction = String(node.getAttribute('data-dd-action-name') || '').toLowerCase();
          const dataTestId = String(node.getAttribute('data-testid') || '').toLowerCase();
          const rect = node.getBoundingClientRect();
          const style = window.getComputedStyle(node);
          const isVisible =
            rect.width > 8 &&
            rect.height > 8 &&
            style.visibility !== 'hidden' &&
            style.display !== 'none';
          return (
            isVisible &&
            (text.includes('save') ||
              text.includes('publish') ||
              text.includes('create dashboard') ||
              text.includes('create') ||
              aria.includes('save') ||
              aria.includes('publish') ||
              dataAction.includes('save') ||
              dataAction.includes('publish') ||
              dataTestId.includes('save') ||
              dataTestId.includes('publish'))
          );
        });
        if (!target) return { clicked: false, reason: 'save_button_not_found', beforeHref };
        if (target && typeof target.click === 'function') target.click();
        return {
          clicked: true,
          label: (target instanceof HTMLInputElement ? target.value : target.textContent || ''),
          beforeHref
        };
        })()`,
        'Click Save/Publish Datadog dashboard',
        12_000
      );
      await sleep(4000);
      const dashboardSaveState = await runBrowserScript(
        nav.windowId,
        nav.tabId,
        `(() => ({ href: String(location.href || ''), title: String(document.title || '') }))()`,
        'Read Datadog dashboard URL after save click',
        12_000
      );
      const beforeHref = parseString(
        (dashboardSaveClick as Record<string, unknown> | null)?.beforeHref
      );
      const afterHref = parseString((dashboardSaveState as Record<string, unknown> | null)?.href);
      const movedToDashboard = Boolean(
        beforeHref &&
          afterHref &&
          afterHref !== beforeHref &&
          !afterHref.includes('/dashboard/lists') &&
          afterHref.includes('/dashboard/')
      );
      const dashboardSaveAttempt = {
        click: dashboardSaveClick,
        state: dashboardSaveState,
        moved: movedToDashboard,
        createdDashboardUrl: movedToDashboard ? afterHref : null,
      };
      data.dashboardSaveAttempt = dashboardSaveAttempt;
      if (dashboardSaveAttempt?.createdDashboardUrl) {
        createdDashboardUrl = String(dashboardSaveAttempt.createdDashboardUrl);
        data.actionUrl = createdDashboardUrl;
        logs.push(`Dashboard saved: ${createdDashboardUrl}`);
      } else {
        logs.push('Dashboard save not confirmed (likely auth/UI variant).');
        const saveReason = parseString(
          ((dashboardSaveAttempt.click as Record<string, unknown> | null)?.reason as unknown) ??
            ''
        );
        const stateHref = parseString(
          ((dashboardSaveAttempt.state as Record<string, unknown> | null)?.href as unknown) ?? ''
        );
        if (!createdDashboardUrl) {
          throw new Error(
            `Datadog dashboard was not created (save not confirmed${saveReason ? `: ${saveReason}` : ''}). Current URL: ${stateHref || nav.url || targetUrl}`
          );
        }
      }
    } else {
      logs.push('Skipped UI-only dashboard draft flow because API creation succeeded.');
    }
  }

  const view = input.returnView ? await captureView(nav.appId, 'Capture Datadog view') : undefined;
  data.logs = logs;
  data.elapsedMs = Date.now() - startedAt;
  logs.push(`Completed action in ${String(data.elapsedMs)}ms.`);

  const output: DatadogToolOutput & {
    tabId?: string;
    data?: Record<string, unknown>;
    debugHint?: string;
    needsUserAction?: boolean;
    reason?: string;
    ready?: boolean;
  } = {
    success: true,
    action: input.action,
    query: input.query,
    url: createdDashboardUrl || nav.url,
    title: nav.title,
    windowId: nav.windowId,
    tabId: nav.tabId !== undefined ? String(nav.tabId) : undefined,
    appId: nav.appId,
    capturePath: nav.capturePath,
    screenshotPath: nav.screenshotPath,
    view,
    data,
    debugHint:
      'For Datadog region routing, prefer explicit siteUrl, then open tabs, then browser history, then current window origin.',
    needsUserAction: data.needsUserAction === true,
    reason: parseString(data.reason),
    ready: data.needsUserAction === true ? false : true,
  };

  console.log(JSON.stringify(finalizeWebToolOutput(output), null, 2));
  process.exit(0);
};

run().catch(error => {
  console.error('[custom_web_datadog] Failed:', error);
  const output: DatadogToolOutput & { data?: Record<string, unknown> } = {
    success: false,
    action: lastAction,
    error: error instanceof Error ? error.message : String(error),
    data: {
      logs: [error instanceof Error ? error.message : String(error)],
    },
  };
  console.log(JSON.stringify(finalizeWebToolOutput(output), null, 2));
  process.exitCode = 1;
});
