import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runTool, sleep, unwrapToolResult } from '../../../web-sdk';
import type { GeneratedActionContext, GeneratedActionResult } from './types';

type DatadogAction =
  | 'open_url'
  | 'view_dashboards'
  | 'view_error_metrics'
  | 'view_create_chat_metrics'
  | 'create_error_rate_dashboard'
  | 'create_error_rate_dashboard_api'
  | 'query_metrics_api'
  | 'list_api_keys'
  | 'list_application_keys'
  | 'create_monitor'
  | 'view_slos'
  | 'view_alarms'
  | 'open_api_keys'
  | 'open_application_keys'
  | 'create_api_key'
  | 'create_application_key'
  | 'view_alerts'
  | 'view_monitors'
  | 'view_logs'
  | 'view_apm'
  | 'view_infrastructure'
  | 'view_incidents'
  | 'search_logs';

type BrowserTarget = {
  tabId?: string | number;
};

type NavigationResult = {
  tabId?: string | number;
  appId?: string;
  url?: string;
  title?: string;
  capturePath?: string;
  screenshotPath?: string;
};

type NormalizedInput = {
  action: DatadogAction;
  query?: string;
  url?: string;
  siteUrl?: string;
  title?: string;
  metricQuery?: string;
  fromSecondsAgo: number;
  toSecondsAgo: number;
  apiKeyName?: string;
  applicationKeyName?: string;
  keyScopes: string[];
  monitorId?: string;
  tabId?: string | number;
  browserType?: string;
  displayNumber?: number;
  waitMs: number;
  returnView: boolean;
};

const DEFAULT_BASE_URL = 'https://app.datadoghq.com';
const DEFAULT_WAIT_MS = 1_500;
const MAX_WAIT_MS = 10_000;
const DATADOG_API_TIMEOUT_MS = 10_000;
const DEFAULT_QUERY_WINDOW_SECONDS = 3_600;

const PROVIDER_ERROR_RATE_QUERY =
  '100 * ((sum:aglit.public_api.request.provider_error{*}.as_count() + sum:aglit.public_api.request.server_error{*}.as_count() + sum:aglit.desktop_api.request.provider_error{*}.as_count() + sum:aglit.desktop_api.request.server_error{*}.as_count()) / clamp_min(sum:aglit.public_api.request.count{*}.as_count() + sum:aglit.desktop_api.request.count{*}.as_count(),1))';
const CREATE_CHAT_COUNT_QUERY =
  'sum:aglit.public_api.chat.create{*}.as_count() + sum:aglit.desktop_api.chat.create{*}.as_count()';
const CREATE_CHAT_ERROR_RATE_QUERY =
  '100 * ((sum:aglit.public_api.chat.create.error{*}.as_count() + sum:aglit.desktop_api.chat.create.error{*}.as_count()) / clamp_min(sum:aglit.public_api.chat.create{*}.as_count() + sum:aglit.desktop_api.chat.create{*}.as_count(),1))';

const ACTIONS: DatadogAction[] = [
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

const VIEW_AFTER_ACTIONS: ReadonlySet<DatadogAction> = new Set<DatadogAction>([
  'create_error_rate_dashboard',
  'create_error_rate_dashboard_api',
  'create_monitor',
  'view_dashboards',
  'view_slos',
  'view_alarms',
  'view_monitors',
  'view_alerts',
  'view_logs',
  'view_apm',
  'view_infrastructure',
  'view_incidents',
  'open_api_keys',
  'open_application_keys',
  'search_logs',
  'create_api_key',
  'create_application_key',
]);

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

const toBoolean = (value: unknown): boolean | undefined => {
  if (typeof value === 'boolean') return value;
  return undefined;
};

const toStringOrNumberString = (value: unknown): string | undefined => {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(Math.trunc(value));
  }
  return toNonEmptyString(value);
};

const toTabId = (value: unknown): string | number | undefined => {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return Math.trunc(value);
  }
  const text = toNonEmptyString(value);
  if (!text) return undefined;
  return /^\d+$/.test(text) ? Number(text) : text;
};

const toStringArray = (value: unknown): string[] => {
  if (!Array.isArray(value)) return [];
  return value
    .map(entry => toNonEmptyString(entry))
    .filter((entry): entry is string => Boolean(entry));
};

const toTargetArgs = (target: BrowserTarget): Record<string, unknown> => ({
  ...(target.tabId !== undefined ? { tabId: target.tabId } : {}),
});

const parsePayload = (result: any): any =>
  result?.returnValue ?? result?.structuredResponse?.result ?? result?.result ?? result;

const browserCall = async (
  action: string,
  args: Record<string, unknown>,
  reason: string,
  timeoutMs = 30_000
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

const parseBaseFromCandidate = (candidate: string): string | undefined => {
  try {
    return normalizeDatadogBaseUrl(candidate);
  } catch {
    return undefined;
  }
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

const buildActionUrls = (
  baseUrl: string
): Record<Exclude<DatadogAction, 'search_logs' | 'open_url'>, string> => ({
  view_dashboards: `${baseUrl}/dashboard/lists`,
  view_error_metrics: buildMetricsExplorerUrl(baseUrl, PROVIDER_ERROR_RATE_QUERY),
  view_create_chat_metrics: buildMetricsExplorerUrl(baseUrl, CREATE_CHAT_COUNT_QUERY),
  create_error_rate_dashboard: `${baseUrl}/dashboard/lists`,
  create_error_rate_dashboard_api: `${baseUrl}/dashboard/lists`,
  query_metrics_api: `${baseUrl}/metric/explorer`,
  list_api_keys: `${baseUrl}/organization-settings/api-keys`,
  list_application_keys: `${baseUrl}/organization-settings/application-keys`,
  create_monitor: `${baseUrl}/monitors/manage`,
  view_slos: `${baseUrl}/service-management/slo`,
  view_alarms: `${baseUrl}/monitors/triggered`,
  open_api_keys: `${baseUrl}/organization-settings/api-keys`,
  open_application_keys: `${baseUrl}/organization-settings/application-keys`,
  create_api_key: `${baseUrl}/organization-settings/api-keys`,
  create_application_key: `${baseUrl}/organization-settings/application-keys`,
  view_alerts: `${baseUrl}/monitors/triggered`,
  view_monitors: `${baseUrl}/monitors/manage`,
  view_logs: `${baseUrl}/logs`,
  view_apm: `${baseUrl}/apm/traces`,
  view_infrastructure: `${baseUrl}/infrastructure`,
  view_incidents: `${baseUrl}/incidents`,
});

const normalizeInput = (context: GeneratedActionContext): NormalizedInput => {
  const actionRaw = toNonEmptyString(context.action) || toNonEmptyString(context.input.action);
  if (!actionRaw || !ACTIONS.includes(actionRaw as DatadogAction)) {
    throw new Error(`Unsupported action "${actionRaw || 'unknown'}" for ${context.toolId}.`);
  }

  const waitMsRaw = toFiniteNumber(context.input.waitMs);
  const waitMs =
    waitMsRaw === undefined
      ? DEFAULT_WAIT_MS
      : Math.max(0, Math.min(MAX_WAIT_MS, Math.floor(waitMsRaw)));

  const fromSecondsAgoRaw = toFiniteNumber(context.input.fromSecondsAgo);
  const toSecondsAgoRaw = toFiniteNumber(context.input.toSecondsAgo);
  const fromSecondsAgo =
    fromSecondsAgoRaw !== undefined && fromSecondsAgoRaw >= 60
      ? Math.trunc(fromSecondsAgoRaw)
      : 3_600;
  const toSecondsAgo =
    toSecondsAgoRaw !== undefined && toSecondsAgoRaw >= 0
      ? Math.min(Math.trunc(toSecondsAgoRaw), Math.max(0, fromSecondsAgo - 60))
      : 0;

  return {
    action: actionRaw as DatadogAction,
    query: toNonEmptyString(context.input.query),
    url: toNonEmptyString(context.input.url),
    siteUrl: toNonEmptyString(context.input.siteUrl),
    title: toNonEmptyString(context.input.title),
    metricQuery: toNonEmptyString(context.input.metricQuery),
    fromSecondsAgo,
    toSecondsAgo,
    apiKeyName: toNonEmptyString(context.input.apiKeyName),
    applicationKeyName: toNonEmptyString(context.input.applicationKeyName),
    keyScopes: toStringArray(context.input.keyScopes),
    monitorId: toNonEmptyString(context.input.monitorId),
    tabId: toTabId(context.input.tabId),
    browserType: toNonEmptyString(context.input.browserType),
    displayNumber: toFiniteNumber(context.input.displayNumber),
    waitMs,
    returnView: toBoolean(context.input.returnView) ?? false,
  };
};

const navigate = async (
  context: GeneratedActionContext,
  input: NormalizedInput,
  _target: BrowserTarget,
  url: string,
  reason: string
): Promise<NavigationResult> => {
  const navResult = await browserCall(
    'navigate',
    {
      ...(input.browserType ? { browserType: input.browserType } : {}),
      ...(input.displayNumber !== undefined ? { displayNumber: input.displayNumber } : {}),
      openInNewTab: true,
      openInBackground: true,
      background: true,
      active: false,
      url,
    },
    `${context.toolId}:${input.action}: ${reason}`,
    30_000
  );

  return {
    tabId: toTabId(navResult?.tabId),
    appId: toNonEmptyString(navResult?.appId) || 'datadog',
    url: toNonEmptyString(navResult?.url) ?? url,
    title: toNonEmptyString(navResult?.title),
    capturePath: toNonEmptyString(navResult?.capturePath),
    screenshotPath: toNonEmptyString(navResult?.screenshotPath),
  };
};

const readPageState = async (
  context: GeneratedActionContext,
  input: NormalizedInput,
  target: BrowserTarget
): Promise<Record<string, unknown>> => {
  const response = await browserCall(
    'execute_javascript',
    {
      ...toTargetArgs(target),
      code: `(() => {
        const href = String(location.href || '');
        const title = String(document.title || '');
        const bodyText = String(document.body?.innerText || '').toLowerCase();
        const host = (() => {
          try { return String(new URL(href).hostname || ''); } catch { return ''; }
        })();
        const isDatadogHost = host === 'datadoghq.com' || host.endsWith('.datadoghq.com') || host === 'ddog-gov.com' || host.endsWith('.ddog-gov.com');
        return {
          href,
          title,
          isLoginPage: href.includes('/account/login') || title.toLowerCase().includes('log in'),
          isDatadogApp: isDatadogHost && !href.includes('/account/login'),
          hasLoginPrompt: bodyText.includes('log in') || bodyText.includes('sign in') || bodyText.includes('enter your email'),
        };
      })()`,
      timeout: 12_000,
    },
    `${context.toolId}:${input.action}: inspect page state`,
    12_000
  ).catch(() => ({}));

  return parsePayload(response) || {};
};

const needsDatadogApiAuth = (pageState: Record<string, unknown> | undefined): boolean => {
  if (!pageState) return true;
  if (pageState.isLoginPage === true) return true;
  if (pageState.hasLoginPrompt === true) return true;
  if (pageState.isDatadogApp === false) return true;
  return false;
};

const setNeedsUserAction = (data: Record<string, unknown>, reason: string, logs: string[]) => {
  data.needsUserAction = true;
  const existingReason = toNonEmptyString(data.reason);
  if (!existingReason) {
    data.reason = reason;
  } else {
    const reasons = existingReason.split(';').map(item => item.trim());
    if (!reasons.includes(reason)) {
      data.reason = `${existingReason}; ${reason}`;
    }
  }
  logs.push(reason);
};

const buildDatadogAuthHints = (
  action: DatadogAction,
  tabId: string | number,
  loginOrTargetUrl: string
): {
  browserFallbackHint: string;
  nextStepHint: string;
  oauthRecovery: {
    loginOrTargetUrl: string;
    tabId: string;
    steps: string[];
  };
} => {
  const normalizedTabId = String(tabId);
  const browserFallbackHint = `OAuth missing/stuck. Continue Datadog sign-in in tabId=${normalizedTabId} using p1_browser actions (click/type/execute_javascript).`;
  const nextStepHint = `Finish Datadog login in tabId=${normalizedTabId} at ${loginOrTargetUrl}, then rerun action "${action}" with this tabId. If you are logged in in another browser/profile, repeat login in this automation tab because sessions are isolated.`;
  return {
    browserFallbackHint,
    nextStepHint,
    oauthRecovery: {
      loginOrTargetUrl,
      tabId: normalizedTabId,
      steps: [
        `Reuse tabId=${normalizedTabId} and complete Datadog login/consent.`,
        'Stay in the same tab through redirects until Datadog app loads.',
        'If already logged in elsewhere, open/login in this automation tab as well (cookie jars are separate).',
        `Rerun custom_web_datadog action "${action}" with tabId=${normalizedTabId}.`,
      ],
    },
  };
};

const runDatadogApiRequest = async (
  context: GeneratedActionContext,
  input: NormalizedInput,
  target: BrowserTarget,
  request: {
    method: string;
    path: string;
    body?: Record<string, unknown>;
    redactSecrets?: boolean;
    timeoutMs?: number;
  },
  reason: string
): Promise<Record<string, unknown>> => {
  const requestTimeoutMs = Math.max(
    4_000,
    Math.min(20_000, Math.floor(request.timeoutMs ?? DATADOG_API_TIMEOUT_MS))
  );

  const response = await browserCall(
    'execute_javascript',
    {
      ...toTargetArgs(target),
      code: `(() => (async () => {
        const redactSecrets = ${JSON.stringify(Boolean(request.redactSecrets))};
        const timeoutMs = ${JSON.stringify(requestTimeoutMs)};
        const method = ${JSON.stringify(request.method)};
        const requestPath = ${JSON.stringify(request.path)};
        const requestBody = ${request.body ? JSON.stringify(request.body) : 'undefined'};

        const redact = (value) => {
          if (typeof value !== 'string') return null;
          if (!value) return null;
          if (value.length <= 8) return '***';
          return value.slice(0, 4) + '...' + value.slice(-4);
        };

        const headers = { 'content-type': 'application/json' };
        const csrf =
          document.querySelector('meta[name="csrf-token"]')?.getAttribute('content') ||
          document.querySelector('meta[name="dd-csrf-token"]')?.getAttribute('content') ||
          '';
        if (csrf) headers['x-csrf-token'] = csrf;

        const controller = new AbortController();
        const timeoutHandle = setTimeout(() => {
          try { controller.abort(new Error('Datadog API request timed out')); }
          catch { controller.abort(); }
        }, timeoutMs);

        try {
          const fetchResponse = await fetch(requestPath, {
            method,
            credentials: 'include',
            headers,
            signal: controller.signal,
            ...(requestBody ? { body: JSON.stringify(requestBody) } : {}),
          });

          const text = await fetchResponse.text();
          let parsed = null;
          try { parsed = JSON.parse(text); } catch {}

          const maybeSecret =
            parsed?.api_key ||
            parsed?.application_key ||
            parsed?.key ||
            parsed?.data?.attributes?.key ||
            null;

          let safeBody = parsed;
          if (redactSecrets && safeBody && typeof safeBody === 'object') {
            safeBody = JSON.parse(JSON.stringify(safeBody));
            if (safeBody.api_key) safeBody.api_key = redact(safeBody.api_key);
            if (safeBody.application_key) safeBody.application_key = redact(safeBody.application_key);
            if (safeBody.key) safeBody.key = redact(safeBody.key);
            if (safeBody.data?.attributes?.key) {
              safeBody.data = {
                ...safeBody.data,
                attributes: { ...safeBody.data.attributes, key: redact(safeBody.data.attributes.key) }
              };
            }
          }

          return {
            ok: fetchResponse.ok,
            status: fetchResponse.status,
            body: safeBody,
            secretPreview: redact(maybeSecret),
            textSnippet: redactSecrets ? undefined : String(text || '').slice(0, 1200),
          };
        } catch (error) {
          const isAbort =
            typeof error === 'object' &&
            error !== null &&
            String((error).name || '').toLowerCase() === 'aborterror';
          return {
            ok: false,
            status: 0,
            error: isAbort ? 'Datadog API request timed out' : String(error),
          };
        } finally {
          clearTimeout(timeoutHandle);
        }
      })())`,
      timeout: requestTimeoutMs,
    },
    `${context.toolId}:${input.action}: ${reason}`,
    requestTimeoutMs + 8_000
  );

  return (parsePayload(response) || {}) as Record<string, unknown>;
};

const redactSecret = (value: string | undefined): string | undefined => {
  if (!value || value.length <= 8) return value;
  return `${value.slice(0, 4)}...${value.slice(-4)}`;
};

const sanitizeDatadogApiResponse = (body: unknown): unknown => {
  if (!body || typeof body !== 'object') return body;
  let safeBody: Record<string, unknown>;
  try {
    safeBody = JSON.parse(JSON.stringify(body));
  } catch {
    return body;
  }

  const redactPath = (obj: Record<string, unknown>, key: string) => {
    const value = obj[key];
    if (typeof value === 'string') {
      obj[key] = redactSecret(value) || value;
    }
  };

  redactPath(safeBody, 'api_key');
  redactPath(safeBody, 'application_key');
  redactPath(safeBody, 'key');

  const data = safeBody.data;
  if (data && typeof data === 'object') {
    const dataObj = data as Record<string, unknown>;
    redactPath(dataObj, 'api_key');
    redactPath(dataObj, 'application_key');
    redactPath(dataObj, 'key');

    const attributes = dataObj.attributes;
    if (attributes && typeof attributes === 'object') {
      const attrs = attributes as Record<string, unknown>;
      redactPath(attrs, 'api_key');
      redactPath(attrs, 'application_key');
      redactPath(attrs, 'key');
      dataObj.attributes = attrs;
    }
    safeBody.data = dataObj;
  }

  return safeBody;
};

const extractCreatedKeyValue = (
  body: Record<string, unknown> | null | undefined
): string | undefined => {
  if (!body) return undefined;
  const direct =
    toNonEmptyString(body.api_key) ||
    toNonEmptyString(body.application_key) ||
    toNonEmptyString(body.key);
  if (direct) return direct;

  const data = body.data;
  if (!data || typeof data !== 'object') return undefined;
  const dataObj = data as Record<string, unknown>;
  const fromData =
    toNonEmptyString(dataObj.api_key) ||
    toNonEmptyString(dataObj.application_key) ||
    toNonEmptyString(dataObj.key);
  if (fromData) return fromData;

  const attributes = dataObj.attributes;
  if (!attributes || typeof attributes !== 'object') return undefined;
  const attr = attributes as Record<string, unknown>;
  return (
    toNonEmptyString(attr.api_key) ||
    toNonEmptyString(attr.application_key) ||
    toNonEmptyString(attr.key)
  );
};

const summarizeDatadogKeys = (raw: unknown): Array<Record<string, unknown>> => {
  const body = (raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}) as Record<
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
      const item =
        entry && typeof entry === 'object'
          ? (entry as Record<string, unknown>)
          : ({} as Record<string, unknown>);
      const attributes =
        item.attributes && typeof item.attributes === 'object'
          ? (item.attributes as Record<string, unknown>)
          : ({} as Record<string, unknown>);

      const key = toNonEmptyString(item.key) || toNonEmptyString(attributes.key);
      const name = toNonEmptyString(item.name) || toNonEmptyString(attributes.name);
      const created =
        toNonEmptyString(item.created) ||
        toNonEmptyString(item.created_at) ||
        toNonEmptyString(attributes.created);
      const id = toNonEmptyString(item.id) || toNonEmptyString(attributes.id);
      const type = toNonEmptyString(item.type) || toNonEmptyString(attributes.type);

      return {
        id,
        name,
        keyPreview: key ? redactSecret(key) : undefined,
        created,
        type,
        scopes: attributes.scopes || item.scopes,
      };
    })
    .filter(entry => entry.id || entry.name || entry.keyPreview);
};

const summarizeDatadogSeries = (
  body: unknown,
  query: string,
  from: number,
  to: number
): Record<string, unknown> => {
  const obj = body && typeof body === 'object' ? (body as Record<string, unknown>) : null;
  const series = Array.isArray(obj?.series) ? (obj?.series as unknown[]) : [];

  const summary = series.reduce<{ seriesCount: number; totalPoints: number }>(
    (acc, item) => {
      if (!item || typeof item !== 'object') return acc;
      const points = Array.isArray((item as Record<string, unknown>).pointlist)
        ? ((item as Record<string, unknown>).pointlist as unknown[])
        : [];
      const count = points.filter(point => Array.isArray(point)).length;
      return {
        seriesCount: acc.seriesCount + 1,
        totalPoints: acc.totalPoints + count,
      };
    },
    { seriesCount: 0, totalPoints: 0 }
  );

  return {
    status: toNonEmptyString(obj?.status) || 'unknown',
    query,
    from,
    to,
    seriesCount: summary.seriesCount,
    totalPoints: summary.totalPoints,
    hasAnyPoints: summary.totalPoints > 0,
  };
};

const detectDatadogBaseUrlFromOpenTabs = async (
  context: GeneratedActionContext,
  input: NormalizedInput,
  logs: string[]
): Promise<string | undefined> => {
  const response = await browserCall(
    'list_tabs',
    {
      background: true,
      active: false,
    },
    `${context.toolId}:${input.action}: discover Datadog base URL from tabs`,
    6_000
  ).catch(() => ({}));

  const payload = parsePayload(response) || {};
  const tabs = Array.isArray(payload?.tabs) ? payload.tabs : [];

  for (const tab of tabs) {
    const candidate =
      toNonEmptyString(tab?.url) ||
      toNonEmptyString(tab?.currentUrl) ||
      toNonEmptyString(tab?.title)?.match(/https?:\/\/[^\s"'<>]+/i)?.[0];
    if (!candidate) continue;
    const base = parseBaseFromCandidate(candidate);
    if (base) {
      logs.push(`Detected Datadog base URL from open tabs: ${base}`);
      return base;
    }
  }

  return undefined;
};

const detectDatadogBaseUrlFromHistory = async (
  context: GeneratedActionContext,
  input: NormalizedInput,
  logs: string[]
): Promise<string | undefined> => {
  const response = await browserCall(
    'list_history',
    {
      limit: 40,
      activeOnly: true,
      background: true,
      active: false,
    },
    `${context.toolId}:${input.action}: discover Datadog base URL from history`,
    6_000
  ).catch(() => ({}));

  const payload = parsePayload(response) || {};
  const sessions = Array.isArray(payload?.sessions) ? payload.sessions : [];

  for (const session of sessions) {
    const candidate = toNonEmptyString(session?.currentUrl) || toNonEmptyString(session?.url);
    if (!candidate) continue;
    const base = parseBaseFromCandidate(candidate);
    if (base) {
      logs.push(`Detected Datadog base URL from history: ${base}`);
      return base;
    }
  }

  return undefined;
};

const detectDatadogBaseUrlFromCurrentTab = async (
  context: GeneratedActionContext,
  input: NormalizedInput,
  target: BrowserTarget,
  logs: string[]
): Promise<string | undefined> => {
  if (target.tabId === undefined) return undefined;

  const response = await browserCall(
    'execute_javascript',
    {
      ...toTargetArgs({
        tabId: target.tabId,
      }),
      code: `(() => ({ origin: String(location.origin || ''), host: String(location.hostname || '') }))()`,
      timeout: 8_000,
    },
    `${context.toolId}:${input.action}: detect Datadog base URL from current tab`,
    6_000
  ).catch(() => ({}));

  const payload = parsePayload(response) || {};
  const origin = toNonEmptyString(payload?.origin);
  const host = toNonEmptyString(payload?.host);
  if (!origin || !host || !isAllowedDatadogHost(host)) return undefined;
  const base = parseBaseFromCandidate(origin);
  if (base) {
    logs.push(`Detected Datadog base URL from current tab: ${base}`);
  }
  return base;
};

const resolveDatadogTargetUrl = (
  action: DatadogAction,
  input: NormalizedInput,
  baseUrl: string,
  actionUrls: Record<Exclude<DatadogAction, 'search_logs' | 'open_url'>, string>
): string => {
  if (action === 'open_url') {
    if (!input.url) {
      throw new Error('url is required for action "open_url".');
    }
    return normalizeDatadogUrl(input.url);
  }

  if (action === 'search_logs') {
    if (!input.query) {
      throw new Error('query is required for action "search_logs".');
    }
    return buildLogsSearchUrl(baseUrl, input.query);
  }

  if (action === 'view_monitors' && input.monitorId) {
    return `${baseUrl}/monitors/${encodeURIComponent(input.monitorId)}`;
  }

  return actionUrls[action] || baseUrl;
};

const captureView = async (
  appId: string | undefined
): Promise<Record<string, unknown> | undefined> => {
  if (!appId) return undefined;
  const response = await runTool({
    toolName: 'p1_desktop',
    args: { action: 'view', appId },
    reason: `Capture ${appId} desktop view`,
    timeoutMs: 20_000,
    hiddenFromConversation: true,
  }).catch(() => null);

  if (!response) return undefined;
  const view = unwrapToolResult(response) || {};
  const firstWindow = Array.isArray(view?.windows) ? view.windows[0] : undefined;
  const vision = firstWindow?.vision || view?.vision;
  return {
    indexPath: toNonEmptyString(vision?.indexPath),
    indexUri: toNonEmptyString(vision?.indexUri),
  };
};

const readFileText = (filePath: string): string | undefined => {
  try {
    return fs.readFileSync(filePath, 'utf8');
  } catch {
    return undefined;
  }
};

const resolveDatadogShellHome = (): string => {
  const envHome = toNonEmptyString(process.env.DATADOG_KEY_EXPORT_HOME);
  return envHome ? path.resolve(envHome) : os.homedir();
};

const datadogEnvFiles = (): string[] => {
  const home = resolveDatadogShellHome();
  const files = [path.join(home, '.zshrc'), path.join(home, '.bashrc'), path.join(home, '.env')];
  if (process.platform === 'win32') {
    const userProfile = toNonEmptyString(process.env.USERPROFILE) || home;
    const docs = path.join(userProfile, 'Documents');
    files.push(
      path.join(docs, 'WindowsPowerShell', 'Microsoft.PowerShell_profile.ps1'),
      path.join(docs, 'PowerShell', 'Microsoft.PowerShell_profile.ps1')
    );
  }
  return [...new Set(files)];
};

const extractEnvAssignment = (line: string, variable: string): string | undefined => {
  const pattern = new RegExp(
    `^\\s*(?:export\\s+|\\$env:)${variable}\\s*=\\s*(.*?)\\s*(?:#.*)?$`,
    'i'
  );
  const match = line.match(pattern);
  if (!match?.[1]) return undefined;
  const raw = match[1].trim();
  if (!raw) return '';
  if (raw === `''` || raw === '""') return '';
  if ((raw.startsWith("'") && raw.endsWith("'")) || (raw.startsWith('"') && raw.endsWith('"'))) {
    return raw.slice(1, -1);
  }
  return raw;
};

const hasExistingEnvironmentValue = (content: string, variable: string): boolean => {
  const lines = content.split('\n');
  const regex = new RegExp(`^\\s*(?:export\\s+|\\$env:)${variable}\\s*=`, 'i');
  return lines.some(line => regex.test(line) && Boolean(extractEnvAssignment(line, variable)));
};

const resolveDatadogKeysFromEnv = (variable: string): boolean => {
  if (toNonEmptyString(process.env[variable])) return true;
  const envFile = path.join(resolveDatadogShellHome(), '.env');
  const envText = readFileText(envFile);
  if (!envText) return false;
  return hasExistingEnvironmentValue(envText, variable);
};

const escapeShellSingleQuotedValue = (value: string): string => {
  return `'${value.replace(/'/g, `'"'"'`)}'`;
};

const escapePowerShellSingleQuotedValue = (value: string): string => {
  return `'${value.replace(/'/g, `''`)}'`;
};

const writeDatadogShellAssignments = (
  variable: string,
  value: string
): Array<Record<string, unknown>> => {
  const outputs: Array<Record<string, unknown>> = [];

  for (const shellFile of datadogEnvFiles()) {
    try {
      const existing = readFileText(shellFile) ?? '';
      const lines = existing.split('\n');
      const hasValue = hasExistingEnvironmentValue(existing, variable);
      const lineIdx = lines.findIndex(line =>
        new RegExp(`^\\s*(?:export\\s+|\\$env:)${variable}\\s*=`).test(line)
      );
      const assignment = shellFile.endsWith('.ps1')
        ? `$Env:${variable} = ${escapePowerShellSingleQuotedValue(value)}`
        : `export ${variable}=${escapeShellSingleQuotedValue(value)}`;

      if (hasValue) {
        outputs.push({
          shellFile,
          updated: false,
          reason: 'already_set',
          message: 'Variable already set; no update performed.',
        });
        continue;
      }

      if (lineIdx >= 0) {
        lines[lineIdx] = assignment;
      } else {
        lines.push('', '# Added by Aglit Datadog Tool', assignment);
      }

      fs.mkdirSync(path.dirname(shellFile), { recursive: true });
      fs.writeFileSync(shellFile, `${lines.join('\n')}\n`, { encoding: 'utf8' });
      outputs.push({ shellFile, updated: true, reason: 'updated' });
    } catch (error) {
      outputs.push({
        shellFile,
        updated: false,
        reason: 'failed',
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }

  return outputs;
};

const persistDatadogKeyToShellProfiles = (
  keyName: 'api' | 'application',
  value: string
): Record<string, unknown> => {
  const envVar = keyName === 'api' ? 'DATADOG_API_KEY' : 'DATADOG_APP_KEY';
  const keyValue = toNonEmptyString(value);

  if (!keyValue) {
    return {
      envVar,
      skipped: true,
      reason: 'Datadog key creation response did not include a key value.',
    };
  }

  if (resolveDatadogKeysFromEnv(envVar)) {
    return {
      envVar,
      skipped: true,
      reason: `Datadog ${keyName} key already set in environment; no shell updates performed.`,
      envFileUpdated: false,
    };
  }

  const shellWrites = writeDatadogShellAssignments(envVar, keyValue);
  return {
    envVar,
    skipped: false,
    shellWrites,
    envFileUpdated: shellWrites.some(entry => entry.updated === true),
  };
};

const runMetricsSummaryQuery = async (
  context: GeneratedActionContext,
  input: NormalizedInput,
  target: BrowserTarget,
  query: string,
  fromSecondsAgo: number,
  toSecondsAgo: number
): Promise<Record<string, unknown>> => {
  const nowSec = Math.floor(Date.now() / 1000);
  const fromSec = nowSec - Math.max(fromSecondsAgo, toSecondsAgo + 60);
  const toSec = nowSec - Math.max(0, toSecondsAgo);
  const queryPath = `/api/v1/query?from=${encodeURIComponent(String(fromSec))}&to=${encodeURIComponent(String(toSec))}&query=${encodeURIComponent(query)}`;

  const result = await runDatadogApiRequest(
    context,
    input,
    target,
    { method: 'GET', path: queryPath },
    'query metrics for summary'
  );

  return {
    ...summarizeDatadogSeries(result.body, query, fromSec, toSec),
    ok: result.ok === true,
    status: result.status,
  };
};

export const runToolAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  const startedAt = Date.now();
  const input = normalizeInput(context);
  const logs: string[] = [];
  const data: Record<string, unknown> = {};

  let baseUrl = DEFAULT_BASE_URL;
  const target: BrowserTarget = {
    tabId: input.tabId,
  };
  const shouldUseBrowser = target.tabId !== undefined || context.input.useBrowser === true;

  if (input.siteUrl) {
    baseUrl = normalizeDatadogBaseUrl(input.siteUrl);
    logs.push(`Using explicit siteUrl base URL: ${baseUrl}`);
  } else if (shouldUseBrowser) {
    const fromTabs = await detectDatadogBaseUrlFromOpenTabs(context, input, logs);
    if (fromTabs) {
      baseUrl = fromTabs;
    } else {
      const fromHistory = await detectDatadogBaseUrlFromHistory(context, input, logs);
      if (fromHistory) {
        baseUrl = fromHistory;
      } else {
        const fromCurrent = await detectDatadogBaseUrlFromCurrentTab(context, input, target, logs);
        if (fromCurrent) baseUrl = fromCurrent;
      }
    }
  }

  const actionUrls = buildActionUrls(baseUrl);
  const targetUrl = resolveDatadogTargetUrl(input.action, input, baseUrl, actionUrls);

  if (!shouldUseBrowser) {
    const fallbackNav = await navigate(context, input, target, targetUrl, 'navigate');
    if (fallbackNav.tabId === undefined) {
      throw new Error('Datadog tool could not resolve a browser tabId.');
    }
    data.actionUrl = fallbackNav.url || targetUrl;
    data.tabId = String(fallbackNav.tabId);
    data.logs = 'No input tabId provided; opened a Datadog tab and returned action URL context.';
    data.elapsedMs = Date.now() - startedAt;

    if (input.action === 'search_logs') {
      data.logsUrl = targetUrl;
      data.logQuery = input.query;
    }
    if (input.action === 'list_api_keys' || input.action === 'list_application_keys') {
      data.keyList = {
        type: input.action,
        ok: false,
        status: 'auth_required',
        count: 0,
        keys: [],
      };
    }
    if (input.action === 'query_metrics_api') {
      const metricQuery = input.metricQuery || input.query || PROVIDER_ERROR_RATE_QUERY;
      data.metricsApiSummary = {
        status: 'auth_required',
        query: metricQuery,
        seriesCount: 0,
        totalPoints: 0,
        hasAnyPoints: false,
        ok: false,
      };
    }
    if (
      input.action === 'create_error_rate_dashboard' ||
      input.action === 'create_error_rate_dashboard_api'
    ) {
      data.dashboardDraft = {
        title: input.title || 'Aglit: Provider Error Rate vs Create Chat',
        description:
          'Tracks provider error rate, create-chat volume, and create-chat error rate for Aglit APIs.',
      };
      data.dashboardDataValidation = {
        providerErrorRateQuery: {
          status: 'auth_required',
          query: PROVIDER_ERROR_RATE_QUERY,
          seriesCount: 0,
          totalPoints: 0,
          hasAnyPoints: false,
          ok: false,
        },
      };
    }
    if (input.action === 'create_api_key' || input.action === 'create_application_key') {
      const isApiKey = input.action === 'create_api_key';
      data.keyMetadata = {
        keyType: isApiKey ? 'api' : 'application',
        keyName:
          (isApiKey ? input.apiKeyName : input.applicationKeyName) ||
          `aglit-${isApiKey ? 'api' : 'app'}-key`,
        scopes: isApiKey ? undefined : input.keyScopes,
      };
      data.keyCreate = {
        ok: false,
        status: 'auth_required',
      };
    }
    if (input.action === 'create_monitor') {
      data.monitorCreate = {
        ok: false,
        status: 'auth_required',
      };
    }

    const needsUserAction = input.action !== 'open_url';
    const reason = needsUserAction
      ? `Datadog action "${input.action}" requires an authenticated Datadog tab. Sign in on this tab and rerun with tabId.`
      : undefined;
    const authHints = needsUserAction
      ? buildDatadogAuthHints(input.action, fallbackNav.tabId, fallbackNav.url || targetUrl)
      : undefined;

    return {
      success: true,
      action: input.action,
      ...(input.query ? { query: input.query } : {}),
      url: fallbackNav.url || targetUrl,
      title: fallbackNav.title || `Datadog ${input.action.replace(/_/g, ' ')}`,
      tabId: String(fallbackNav.tabId),
      appId: fallbackNav.appId || 'datadog',
      ...(fallbackNav.capturePath ? { capturePath: fallbackNav.capturePath } : {}),
      ...(fallbackNav.screenshotPath ? { screenshotPath: fallbackNav.screenshotPath } : {}),
      data,
      debugHint:
        'Provide tabId from an authenticated Datadog tab to enable live API-backed actions.',
      needsUserAction,
      reason,
      browserFallbackHint: authHints?.browserFallbackHint,
      nextStepHint: authHints?.nextStepHint,
      ...(authHints ? { oauthRecovery: authHints.oauthRecovery } : {}),
      ready: !needsUserAction,
    };
  }

  let nav = await navigate(context, input, target, targetUrl, 'navigate');
  if (nav.tabId === undefined) {
    throw new Error('Datadog navigation failed: tabId was not returned.');
  }
  const navTabId = nav.tabId as string | number;

  if (input.waitMs > 0) {
    await sleep(input.waitMs);
  }

  data.actionUrl = nav.url || targetUrl;
  data.tabId = String(navTabId);

  const pageState = (await readPageState(context, input, {
    tabId: navTabId,
  })) as Record<string, unknown>;
  data.pageState = pageState;

  const actionNeedsAuth = input.action !== 'open_url';
  if (actionNeedsAuth && needsDatadogApiAuth(pageState)) {
    setNeedsUserAction(
      data,
      `Datadog session is not authenticated for action "${input.action}". Sign in and rerun.`,
      logs
    );
  }

  if (input.action === 'search_logs') {
    data.logsUrl = nav.url || targetUrl;
    data.logQuery = input.query;
  }

  if (input.action === 'query_metrics_api') {
    if (needsDatadogApiAuth(pageState)) {
      setNeedsUserAction(
        data,
        'Datadog metrics query requires an authenticated Datadog session.',
        logs
      );
    } else {
      const metricQuery = input.metricQuery || input.query || PROVIDER_ERROR_RATE_QUERY;
      const nowSec = Math.floor(Date.now() / 1000);
      const fromSec = nowSec - Math.max(input.fromSecondsAgo, input.toSecondsAgo + 60);
      const toSec = nowSec - input.toSecondsAgo;
      const queryPath = `/api/v1/query?from=${encodeURIComponent(String(fromSec))}&to=${encodeURIComponent(String(toSec))}&query=${encodeURIComponent(metricQuery)}`;

      const metricResult = await runDatadogApiRequest(
        context,
        input,
        { tabId: navTabId },
        { method: 'GET', path: queryPath },
        'query metrics api'
      );

      data.metricsApi = metricResult;
      const summary = summarizeDatadogSeries(metricResult.body, metricQuery, fromSec, toSec);
      data.metricsApiSummary = summary;

      if (metricResult.ok !== true) {
        setNeedsUserAction(
          data,
          `Datadog metrics API request failed with status ${String(metricResult.status ?? 'unknown')}.`,
          logs
        );
      }
    }
  }

  if (input.action === 'list_api_keys' || input.action === 'list_application_keys') {
    if (needsDatadogApiAuth(pageState)) {
      setNeedsUserAction(
        data,
        `Datadog ${input.action === 'list_api_keys' ? 'API' : 'application'} key list requires an authenticated Datadog session.`,
        logs
      );
      data.keyList = {
        type: input.action,
        ok: false,
        status: 'auth_required',
        count: 0,
        keys: [],
      };
    } else {
      const path =
        input.action === 'list_api_keys' ? '/api/v1/api_key' : '/api/v2/application_keys';
      const listResult = await runDatadogApiRequest(
        context,
        input,
        { tabId: navTabId },
        { method: 'GET', path, redactSecrets: true },
        input.action
      );

      const summaries = summarizeDatadogKeys(listResult.body);
      data.keyList = {
        type: input.action,
        ok: listResult.ok === true,
        status: listResult.status,
        count: summaries.length,
        keys: summaries,
      };

      if (listResult.ok !== true) {
        setNeedsUserAction(
          data,
          `${input.action === 'list_api_keys' ? 'API' : 'Application'} key list request failed; open key settings manually.`,
          logs
        );
      }
    }
  }

  if (input.action === 'create_monitor') {
    if (needsDatadogApiAuth(pageState)) {
      setNeedsUserAction(
        data,
        'Datadog monitor creation requires an authenticated Datadog session.',
        logs
      );
    } else {
      const monitorName = input.title || `Aglit Monitor ${Date.now()}`;
      const monitorQuery =
        input.query || 'avg(last_5m):sum:aglit.public_api.request.count{*}.as_count() > 0';

      const monitorCreate = await runDatadogApiRequest(
        context,
        input,
        { tabId: navTabId },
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
        'create monitor'
      );

      data.monitorCreate = monitorCreate;

      const monitorBody =
        monitorCreate.body && typeof monitorCreate.body === 'object'
          ? (monitorCreate.body as Record<string, unknown>)
          : undefined;
      const monitorId =
        toStringOrNumberString(monitorBody?.id) ||
        toStringOrNumberString((monitorBody?.options as Record<string, unknown> | undefined)?.id);

      if (monitorCreate.ok === true && monitorId) {
        const monitorUrl = `${baseUrl}/monitors/${monitorId}`;
        const reopened = await navigate(
          context,
          input,
          { tabId: navTabId },
          monitorUrl,
          'open created monitor'
        );
        nav = {
          ...reopened,
          appId: reopened.appId || nav.appId,
        };
        data.actionUrl = nav.url || monitorUrl;
      } else if (monitorCreate.ok !== true) {
        setNeedsUserAction(
          data,
          `Datadog monitor create failed with status ${String(monitorCreate.status ?? 'unknown')}.`,
          logs
        );
      } else {
        setNeedsUserAction(data, 'Monitor created, but direct monitor URL was unavailable.', logs);
      }
    }
  }

  if (
    input.action === 'create_error_rate_dashboard' ||
    input.action === 'create_error_rate_dashboard_api'
  ) {
    const dashboardTitle = input.title || 'Aglit: Provider Error Rate vs Create Chat';
    const dashboardDescription =
      'Tracks provider error rate, create-chat volume, and create-chat error rate for Aglit APIs.';

    data.dashboardDraft = {
      title: dashboardTitle,
      description: dashboardDescription,
      recommendedWidgets: [
        { title: 'Provider Error Rate (%)', query: PROVIDER_ERROR_RATE_QUERY },
        { title: 'Create Chat Count', query: CREATE_CHAT_COUNT_QUERY },
        { title: 'Create Chat Error Rate (%)', query: CREATE_CHAT_ERROR_RATE_QUERY },
      ],
    };

    if (needsDatadogApiAuth(pageState)) {
      setNeedsUserAction(
        data,
        `Datadog ${input.action === 'create_error_rate_dashboard_api' ? 'dashboard API create' : 'dashboard creation'} requires an authenticated Datadog session.`,
        logs
      );
      if (input.action === 'create_error_rate_dashboard_api') {
        data.dashboardApiCreate = {
          ok: false,
          status: 'auth_required',
          body: null,
        };
      }
    } else {
      const dashboardCreate = await runDatadogApiRequest(
        context,
        input,
        { tabId: navTabId },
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
        'create dashboard'
      );

      data.dashboardApiCreate = dashboardCreate;

      const body =
        dashboardCreate.body && typeof dashboardCreate.body === 'object'
          ? (dashboardCreate.body as Record<string, unknown>)
          : undefined;

      const dashboardUrlRaw =
        toNonEmptyString(body?.url) ||
        toNonEmptyString((body?.dashboard as Record<string, unknown> | undefined)?.url);
      const dashboardIdRaw =
        toNonEmptyString(body?.id) ||
        toNonEmptyString((body?.dashboard as Record<string, unknown> | undefined)?.id);

      const dashboardPath =
        dashboardUrlRaw || (dashboardIdRaw ? `/dashboard/${dashboardIdRaw}` : undefined);
      const createdDashboardUrl = dashboardPath
        ? dashboardPath.startsWith('http')
          ? dashboardPath
          : `${baseUrl}${dashboardPath.startsWith('/') ? '' : '/'}${dashboardPath}`
        : undefined;

      if (dashboardCreate.ok === true) {
        data.dashboardCreate = {
          ok: true,
          status: dashboardCreate.status,
          dashboardTitle,
          dashboardId: dashboardIdRaw,
          dashboardUrl: createdDashboardUrl || null,
        };

        if (createdDashboardUrl) {
          const reopened = await navigate(
            context,
            input,
            { tabId: navTabId },
            createdDashboardUrl,
            'open created dashboard'
          );
          nav = {
            ...reopened,
            appId: reopened.appId || nav.appId,
          };
          data.actionUrl = nav.url || createdDashboardUrl;
        }

        const dashboardValidation = await runMetricsSummaryQuery(
          context,
          input,
          { tabId: navTabId },
          PROVIDER_ERROR_RATE_QUERY,
          DEFAULT_QUERY_WINDOW_SECONDS,
          0
        );

        data.dashboardDataValidation = {
          providerErrorRateQuery: dashboardValidation,
        };

        if (dashboardValidation.ok !== true) {
          setNeedsUserAction(
            data,
            'Datadog dashboard data validation failed; query API returned an error while verifying data.',
            logs
          );
        } else if (Number(dashboardValidation.totalPoints || 0) <= 0) {
          setNeedsUserAction(
            data,
            'Datadog dashboard created, but provider-error query returned no data points in the last hour.',
            logs
          );
        }
      } else {
        setNeedsUserAction(
          data,
          `Datadog dashboard API create failed with status ${String(dashboardCreate.status ?? 'unknown')}.`,
          logs
        );
      }
    }
  }

  if (input.action === 'create_api_key' || input.action === 'create_application_key') {
    const isApiKey = input.action === 'create_api_key';
    const keyName =
      (isApiKey ? input.apiKeyName : input.applicationKeyName) ||
      `aglit-${isApiKey ? 'api' : 'app'}-key-${Date.now()}`;

    if (needsDatadogApiAuth(pageState)) {
      setNeedsUserAction(
        data,
        `Datadog ${isApiKey ? 'API' : 'application'} key creation requires an authenticated Datadog session.`,
        logs
      );
      data.keyMetadata = {
        keyType: isApiKey ? 'api' : 'application',
        keyName,
        scopes: isApiKey ? undefined : input.keyScopes,
      };
      data.keyCreate = {
        ok: false,
        status: 'auth_required',
      };
    } else {
      const keyRequest = isApiKey
        ? {
            method: 'POST',
            path: '/api/v1/api_key',
            body: { name: keyName },
            redactSecrets: false,
          }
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
            redactSecrets: false,
          };

      const keyCreate = await runDatadogApiRequest(
        context,
        input,
        { tabId: navTabId },
        keyRequest,
        isApiKey ? 'create api key' : 'create application key'
      );

      const keyBody =
        keyCreate.body && typeof keyCreate.body === 'object'
          ? (keyCreate.body as Record<string, unknown>)
          : undefined;
      const keyValue = extractCreatedKeyValue(keyBody);
      const keyPersistence = keyCreate.ok
        ? persistDatadogKeyToShellProfiles(isApiKey ? 'api' : 'application', keyValue || '')
        : {
            envVar: isApiKey ? 'DATADOG_API_KEY' : 'DATADOG_APP_KEY',
            skipped: true,
            reason: `Datadog ${isApiKey ? 'API' : 'application'} key creation failed; persistence not attempted.`,
          };

      data.keyCreate = {
        ...keyCreate,
        body: sanitizeDatadogApiResponse(keyCreate.body),
        textSnippet: undefined,
      };
      data.keyMetadata = {
        keyType: isApiKey ? 'api' : 'application',
        keyName,
        scopes: isApiKey ? undefined : input.keyScopes,
        keyPreview: toNonEmptyString(keyCreate.secretPreview) || null,
        keyPersistence,
      };

      if (keyCreate.ok !== true) {
        setNeedsUserAction(
          data,
          `${isApiKey ? 'API' : 'Application'} key creation API call failed; finish in settings UI.`,
          logs
        );
      }
    }
  }

  const shouldCaptureView = input.returnView || VIEW_AFTER_ACTIONS.has(input.action);
  const view = shouldCaptureView ? await captureView(nav.appId) : undefined;

  data.elapsedMs = Date.now() - startedAt;
  data.logs = logs.join('\n');

  return {
    success: true,
    action: input.action,
    ...(input.query ? { query: input.query } : {}),
    url: nav.url || targetUrl,
    ...(nav.title ? { title: nav.title } : {}),
    tabId: String(navTabId),
    appId: nav.appId || 'datadog',
    ...(nav.capturePath ? { capturePath: nav.capturePath } : {}),
    ...(nav.screenshotPath ? { screenshotPath: nav.screenshotPath } : {}),
    ...(view ? { view } : {}),
    data,
    debugHint:
      'For Datadog region routing, prefer explicit siteUrl, then open tabs, then browser history, then current tab origin.',
    needsUserAction: data.needsUserAction === true,
    reason: toNonEmptyString(data.reason),
    ...(data.needsUserAction === true
      ? buildDatadogAuthHints(input.action, navTabId, nav.url || targetUrl)
      : {}),
    ready: data.needsUserAction === true ? false : true,
  };
};
