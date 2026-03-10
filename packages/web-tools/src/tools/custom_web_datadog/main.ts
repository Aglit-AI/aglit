#!/usr/bin/env -S npx ts-node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { DatadogToolInput, DatadogToolOutput } from './shared/action-tool-types';
import { resolveToolInput } from './shared/args';
import { runTool, sleep, unwrapToolResult, finalizeWebToolOutput } from './shared/runtime';
import { resolveTargetUrl } from './actions/resolve-target-url';
import { runOpenAction } from './actions/open';
import { runOpenUrlAction } from './actions/open-url';
import { runViewDashboardsAction } from './actions/view-dashboards';
import { runViewErrorMetricsAction } from './actions/view-error-metrics';
import { runViewCreateChatMetricsAction } from './actions/view-create-chat-metrics';
import { runCreateErrorRateDashboardAction } from './actions/create-error-rate-dashboard';
import { runCreateErrorRateDashboardApiAction } from './actions/create-error-rate-dashboard-api';
import { runQueryMetricsApiAction } from './actions/query-metrics-api';
import { runListApiKeysAction } from './actions/list-api-keys';
import { runListApplicationKeysAction } from './actions/list-application-keys';
import { runCreateMonitorAction } from './actions/create-monitor';
import { runViewSlosAction } from './actions/view-slos';
import { runViewAlarmsAction } from './actions/view-alarms';
import { runOpenApiKeysAction } from './actions/open-api-keys';
import { runOpenApplicationKeysAction } from './actions/open-application-keys';
import { runCreateApiKeyAction } from './actions/create-api-key';
import { runCreateApplicationKeyAction } from './actions/create-application-key';
import { runViewAlertsAction } from './actions/view-alerts';
import { runViewMonitorsAction } from './actions/view-monitors';
import { runViewLogsAction } from './actions/view-logs';
import { runViewApmAction } from './actions/view-apm';
import { runViewInfrastructureAction } from './actions/view-infrastructure';
import { runViewIncidentsAction } from './actions/view-incidents';
import { runSearchLogsAction } from './actions/search-logs';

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
const DATADOG_API_TIMEOUT_MS = 15_000;
const DEFAULT_QUERY_WINDOW_SECONDS = 3600;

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

const stringifyRecord = (value: Record<string, unknown>): Record<string, string> =>
  Object.fromEntries(
    Object.entries(value).map(([key, entry]) => [
      key,
      typeof entry === 'string' ? entry : JSON.stringify(entry),
    ])
  );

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
  return value.map(entry => parseString(entry)).filter((entry): entry is string => Boolean(entry));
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
    fromSecondsAgoRaw !== undefined && fromSecondsAgoRaw >= 60
      ? Math.trunc(fromSecondsAgoRaw)
      : 3600;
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
      openInBackground: true,
      background: true,
      active: false,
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

const needsDatadogApiAuth = (pageState: Record<string, unknown> | undefined): boolean => {
  if (!pageState) return true;
  if (pageState.isLoginPage) return true;
  if (pageState.hasLoginPrompt) return true;
  if (pageState.isDatadogApp === false) return true;
  return false;
};

const setNeedsUserAction = (
  data: Record<string, unknown>,
  reason: string,
  logs: string[],
  defaultAction?: string
) => {
  if (data.needsUserAction !== true) {
    data.needsUserAction = true;
  }
  const existingReason = parseString(data.reason);
  if (!existingReason) {
    data.reason = reason;
  } else {
    const existingReasons = existingReason.split(';').map(entry => entry.trim());
    if (!existingReasons.includes(reason)) {
      data.reason = `${existingReason}; ${reason}`;
    }
  }
  logs.push(defaultAction ? `${defaultAction}: ${reason}` : reason);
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
    logs.push(
      `Open tab discovery unavailable: ${error instanceof Error ? error.message : String(error)}`
    );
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
    const sessions = Array.isArray((result as any).sessions)
      ? ((result as any).sessions as any[])
      : [];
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
    timeoutMs?: number;
  },
  reason: string
) => {
  const timeoutMs = request.timeoutMs ?? DATADOG_API_TIMEOUT_MS;
  return await runBrowserScript(
    windowId,
    tabId,
    `(() => (async () => {
      const timeoutMs = ${JSON.stringify(timeoutMs)};
      const shouldAbort = (error) => {
        if (!error || typeof error !== 'object') return false;
        const text = String(error.name || '').toLowerCase();
        return text === 'aborterror' || text === 'timeouterror';
      };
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
      const controller = new AbortController();
      const timeoutHandle = setTimeout(() => {
        try {
          controller.abort(new Error('Datadog API request timed out'));
        } catch {
          controller.abort();
        }
      }, timeoutMs);
      try {
        const response = await fetch(${JSON.stringify(request.path)}, {
          method: ${JSON.stringify(request.method)},
          credentials: 'include',
          headers,
          signal: controller.signal,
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
        clearTimeout(timeoutHandle);
        if (shouldAbort(error)) {
          return { ok: false, status: 0, error: 'Datadog API request timed out' };
        }
        return { ok: false, status: 0, error: String(error) };
      } finally {
        clearTimeout(timeoutHandle);
      }
    })())`,
    reason,
    30_000
  );
};

const readFileText = (filePath: string): string | undefined => {
  try {
    return fs.readFileSync(filePath, 'utf8');
  } catch {
    return undefined;
  }
};

const resolveDatadogShellHome = (): string => {
  const envHome = parseString(process.env.DATADOG_KEY_EXPORT_HOME);
  if (envHome) return path.resolve(envHome);
  return os.homedir();
};

const envFilesForDatadogKeys = (): string[] => {
  const home = resolveDatadogShellHome();
  const files = [path.join(home, '.zshrc'), path.join(home, '.bashrc'), path.join(home, '.env')];
  if (process.platform === 'win32') {
    const docRoot = path.join(parseString(process.env.USERPROFILE) || home, 'Documents');
    files.push(
      path.join(docRoot, 'WindowsPowerShell', 'Microsoft.PowerShell_profile.ps1'),
      path.join(docRoot, 'PowerShell', 'Microsoft.PowerShell_profile.ps1')
    );
  }
  return [...new Set(files)];
};

const escapeShellSingleQuotedValue = (value: string): string => {
  return `'${value.replace(/'/g, `'\"'\"'`)}'`;
};

const escapePowerShellSingleQuotedValue = (value: string): string => {
  return `'${value.replace(/'/g, `''`)}'`;
};

const extractEnvAssignment = (line: string, variable: string): string | undefined => {
  const pattern = new RegExp(
    `^\\s*(?:export\\s+|\\$env:)${variable}\\s*=\\s*(.*?)\\s*(?:#.*)?$`,
    'i'
  );
  const match = line.match(pattern);
  if (!match?.[1]) return undefined;
  const rawValue = match[1].trim();
  if (!rawValue) return '';
  if (rawValue === `''` || rawValue === '""') return '';
  if (
    (rawValue.startsWith("'") && rawValue.endsWith("'")) ||
    (rawValue.startsWith('"') && rawValue.endsWith('"'))
  ) {
    return rawValue.slice(1, -1);
  }
  return rawValue;
};

const hasExistingEnvironmentValue = (content: string, variable: string): boolean => {
  const lines = content.split('\n');
  const envFileRegex = new RegExp(`^\\s*(?:export\\s+|\\$env:)${variable}\\s*=`, 'i');
  return lines.some(
    line => envFileRegex.test(line) && Boolean(extractEnvAssignment(line, variable))
  );
};

const resolveDatadogKeysFromEnv = (variable: string): boolean => {
  if (parseString(process.env[variable])?.trim()) return true;
  const envFile = path.join(resolveDatadogShellHome(), '.env');
  const envText = readFileText(envFile);
  if (!envText) return false;
  return hasExistingEnvironmentValue(envText, variable);
};

const writeDatadogShellAssignments = (
  variable: string,
  value: string
): Array<Record<string, unknown>> => {
  const outputs: Array<Record<string, unknown>> = [];
  const isPowerShellProfile = (shellFile: string): boolean => shellFile.endsWith('.ps1');
  for (const shellFile of envFilesForDatadogKeys()) {
    try {
      const existing = readFileText(shellFile) ?? '';
      const lines = existing.split('\n');
      const hasValue = hasExistingEnvironmentValue(existing, variable);
      const lineIdx = lines.findIndex(line =>
        new RegExp(`^\\s*(?:export\\s+|\\$env:)${variable}\\s*=`).test(line)
      );
      const assignment = isPowerShellProfile(shellFile)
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
  keyName: string,
  value: string
): Record<string, unknown> => {
  const envVar = keyName === 'api' ? 'DATADOG_API_KEY' : 'DATADOG_APP_KEY';
  const resolvedValue = parseString(value);
  if (!resolvedValue) {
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

  const shellWrites = writeDatadogShellAssignments(envVar, resolvedValue);
  return {
    envVar,
    skipped: false,
    shellWrites,
    envFileUpdated: shellWrites.some(entry => entry.updated === true),
  };
};

const extractCreatedDatadogKeyValue = (
  body: Record<string, unknown> | null | undefined
): string | undefined => {
  if (!body) return undefined;
  const directApiKey = parseString((body as { api_key?: unknown }).api_key);
  if (directApiKey) return directApiKey;
  const directKey = parseString((body as { key?: unknown }).key);
  if (directKey) return directKey;
  const directAppKey = parseString((body as { application_key?: unknown }).application_key);
  if (directAppKey) return directAppKey;

  const data = body.data;
  if (typeof data === 'object' && data !== null) {
    const dataObj = data as Record<string, unknown>;
    const dataApiKey = parseString(dataObj.api_key);
    if (dataApiKey) return dataApiKey;
    const dataKey = parseString(dataObj.key);
    if (dataKey) return dataKey;
    const dataAppKey = parseString(dataObj.application_key);
    if (dataAppKey) return dataAppKey;

    const attributes = dataObj.attributes;
    if (typeof attributes === 'object' && attributes !== null) {
      const attrObj = attributes as Record<string, unknown>;
      const attrApiKey = parseString(attrObj.api_key);
      if (attrApiKey) return attrApiKey;
      const attrKey = parseString(attrObj.key);
      if (attrKey) return attrKey;
      const attrAppKey = parseString(attrObj.application_key);
      if (attrAppKey) return attrAppKey;
    }
  }
  return undefined;
};

const redactDatadogSecret = (value: string | undefined): string | undefined => {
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

  if (safeBody.api_key && typeof safeBody.api_key === 'string') {
    safeBody.api_key = redactDatadogSecret(safeBody.api_key);
  }
  if (safeBody.application_key && typeof safeBody.application_key === 'string') {
    safeBody.application_key = redactDatadogSecret(safeBody.application_key);
  }
  if (safeBody.key && typeof safeBody.key === 'string') {
    safeBody.key = redactDatadogSecret(safeBody.key);
  }

  if (safeBody.data && typeof safeBody.data === 'object' && safeBody.data !== null) {
    const safeData = safeBody.data as Record<string, unknown>;
    if (safeData.api_key && typeof safeData.api_key === 'string') {
      safeData.api_key = redactDatadogSecret(safeData.api_key);
    }
    if (safeData.application_key && typeof safeData.application_key === 'string') {
      safeData.application_key = redactDatadogSecret(safeData.application_key);
    }
    if (safeData.key && typeof safeData.key === 'string') {
      safeData.key = redactDatadogSecret(safeData.key);
    }
    if (
      safeData.attributes &&
      typeof safeData.attributes === 'object' &&
      safeData.attributes !== null
    ) {
      const safeDataAttributes = safeData.attributes as Record<string, unknown>;
      if (safeDataAttributes.api_key && typeof safeDataAttributes.api_key === 'string') {
        safeDataAttributes.api_key = redactDatadogSecret(safeDataAttributes.api_key);
      }
      if (
        safeDataAttributes.application_key &&
        typeof safeDataAttributes.application_key === 'string'
      ) {
        safeDataAttributes.application_key = redactDatadogSecret(
          safeDataAttributes.application_key
        );
      }
      if (safeDataAttributes.key && typeof safeDataAttributes.key === 'string') {
        safeDataAttributes.key = redactDatadogSecret(safeDataAttributes.key);
      }
      safeData.attributes = safeDataAttributes;
    }
    safeBody.data = safeData;
  }

  return safeBody;
};

const summarizeDatadogSeries = (
  body: unknown,
  query: string,
  from: number,
  to: number
): Record<string, unknown> => {
  const safeBody = (
    typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : null
  ) as Record<string, unknown> | null;
  const status = parseString(safeBody?.status) || 'unknown';
  const series = Array.isArray(safeBody?.series) ? (safeBody?.series as unknown[]) : [];
  const summary = series.reduce<{ seriesCount: number; totalPoints: number }>(
    (acc, entry) => {
      if (!entry || typeof entry !== 'object') return acc;
      const pointList = Array.isArray((entry as Record<string, unknown>).pointlist)
        ? ((entry as Record<string, unknown>).pointlist as unknown[])
        : [];
      const count = pointList.filter(point => Array.isArray(point)).length;
      return {
        seriesCount: acc.seriesCount + 1,
        totalPoints: acc.totalPoints + count,
      };
    },
    { seriesCount: 0, totalPoints: 0 }
  );

  return {
    status,
    query,
    from,
    to,
    seriesCount: summary.seriesCount,
    totalPoints: summary.totalPoints,
    hasAnyPoints: summary.totalPoints > 0,
  };
};

const queryDatadogMetricsSummary = async (
  nav: NavigationResult,
  query: string,
  fromSecondsAgo: number,
  toSecondsAgo: number
): Promise<Record<string, unknown>> => {
  const nowSec = Math.floor(Date.now() / 1000);
  const fromSec = nowSec - Math.max(fromSecondsAgo, toSecondsAgo + 60);
  const toSec = nowSec - Math.max(0, toSecondsAgo);
  const queryPath = `/api/v1/query?from=${encodeURIComponent(String(fromSec))}&to=${encodeURIComponent(String(toSec))}&query=${encodeURIComponent(query)}`;
  const queryResult = await runDatadogApiRequest(
    nav.windowId,
    nav.tabId,
    { method: 'GET', path: queryPath },
    `Query Datadog provider-error metrics for dashboard validation`
  );
  const body = (queryResult as { body?: unknown } | null)?.body;
  return {
    ...summarizeDatadogSeries(body, query, fromSec, toSec),
    ok: Boolean((queryResult as { ok?: unknown } | null)?.ok),
    status: parseString((queryResult as { status?: unknown } | null)?.status) || 'unknown',
    secretPreview: (queryResult as { secretPreview?: unknown } | null)?.secretPreview,
  };
};

const summarizeDatadogKeys = (raw: unknown): Array<Record<string, unknown>> => {
  const body = (
    typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {}
  ) as Record<string, unknown>;
  const entries = Array.isArray(body.keys)
    ? (body.keys as unknown[])
    : Array.isArray(body.application_keys)
      ? (body.application_keys as unknown[])
      : Array.isArray(body.data)
        ? (body.data as unknown[])
        : [];

  return entries
    .map(entry => {
      const item = (
        typeof entry === 'object' && entry !== null ? (entry as Record<string, unknown>) : {}
      ) as Record<string, unknown>;
      const attributes = (
        typeof item.attributes === 'object' && item.attributes !== null
          ? (item.attributes as Record<string, unknown>)
          : {}
      ) as Record<string, unknown>;
      const key = parseString(item.key) || parseString(attributes.key);
      const name = parseString(item.name) || parseString(attributes.name);
      const created =
        parseString(item.created) ||
        parseString(item.created_at) ||
        parseString(attributes.created);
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
  const targetUrl = resolveTargetUrl({
    action: input.action,
    inputUrl: input.url,
    monitorId: input.monitorId,
    query: input.query,
    baseUrl,
    actionUrls,
    buildLogsSearchUrl,
    normalizeDatadogUrl,
  });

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
    undefined,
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
  if (input.action === 'search_logs' && typeof input.query === 'string') {
    data.logsUrl = String(nav.url || targetUrl);
    data.logQuery = input.query;
  }
  if (pageState?.isLoginPage || pageState?.hasLoginPrompt) {
    logs.push('Datadog is showing login. User may need to authenticate before actions can run.');
  } else {
    logs.push(`Datadog page state captured: ${String(pageState?.href || nav.url || '')}`);
  }

  const actionNeedsAuthenticatedSession = input.action !== 'open' && input.action !== 'open_url';
  if (actionNeedsAuthenticatedSession && needsDatadogApiAuth(pageState)) {
    setNeedsUserAction(
      data,
      `Datadog session is not authenticated for action "${input.action}". Sign in and rerun.`,
      logs,
      input.action
    );
  }

  if (input.action === 'open') await runOpenAction();
  if (input.action === 'open_url') await runOpenUrlAction();
  if (input.action === 'view_dashboards') await runViewDashboardsAction();
  if (input.action === 'view_error_metrics') await runViewErrorMetricsAction();
  if (input.action === 'view_create_chat_metrics') await runViewCreateChatMetricsAction();
  if (input.action === 'create_error_rate_dashboard') await runCreateErrorRateDashboardAction();
  if (input.action === 'create_error_rate_dashboard_api')
    await runCreateErrorRateDashboardApiAction();
  if (input.action === 'query_metrics_api') await runQueryMetricsApiAction();
  if (input.action === 'list_api_keys') await runListApiKeysAction();
  if (input.action === 'list_application_keys') await runListApplicationKeysAction();
  if (input.action === 'create_monitor') await runCreateMonitorAction();
  if (input.action === 'view_slos') await runViewSlosAction();
  if (input.action === 'view_alarms') await runViewAlarmsAction();
  if (input.action === 'open_api_keys') await runOpenApiKeysAction();
  if (input.action === 'open_application_keys') await runOpenApplicationKeysAction();
  if (input.action === 'create_api_key') await runCreateApiKeyAction();
  if (input.action === 'create_application_key') await runCreateApplicationKeyAction();
  if (input.action === 'view_alerts') await runViewAlertsAction();
  if (input.action === 'view_monitors') await runViewMonitorsAction();
  if (input.action === 'view_logs') await runViewLogsAction();
  if (input.action === 'view_apm') await runViewApmAction();
  if (input.action === 'view_infrastructure') await runViewInfrastructureAction();
  if (input.action === 'view_incidents') await runViewIncidentsAction();
  if (input.action === 'search_logs') await runSearchLogsAction();

  if (input.action === 'query_metrics_api') {
    const metricQuery = input.metricQuery || input.query || PROVIDER_ERROR_RATE_QUERY;
    const nowSec = Math.floor(Date.now() / 1000);
    const fromSec = nowSec - Math.max(input.fromSecondsAgo, input.toSecondsAgo + 60);
    const toSec = nowSec - input.toSecondsAgo;
    const queryPath = `/api/v1/query?from=${encodeURIComponent(String(fromSec))}&to=${encodeURIComponent(String(toSec))}&query=${encodeURIComponent(metricQuery)}`;
    if (needsDatadogApiAuth(pageState)) {
      setNeedsUserAction(
        data,
        'Datadog API requests require an authenticated Datadog session.',
        logs,
        'query_metrics_api'
      );
    } else {
      const metricQueryResult = await runDatadogApiRequest(
        nav.windowId,
        undefined,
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
        setNeedsUserAction(
          data,
          `Datadog metrics API request failed with status ${String((metricQueryResult as any)?.status ?? 'unknown')}.`,
          logs,
          'query_metrics_api'
        );
      } else {
        logs.push(
          `Queried metrics API successfully (${series.length} series, ${totalPoints} points).`
        );
      }
    }
  }

  if (input.action === 'list_api_keys' || input.action === 'list_application_keys') {
    const listPath =
      input.action === 'list_api_keys' ? '/api/v1/api_key' : '/api/v2/application_keys';
    if (needsDatadogApiAuth(pageState)) {
      setNeedsUserAction(
        data,
        `Datadog ${input.action === 'list_api_keys' ? 'API' : 'application'} key list requires an authenticated Datadog session.`,
        logs,
        input.action
      );
      data.keyList = {
        type: input.action,
        ok: false,
        status: 'auth_required',
        count: 0,
        keys: [],
      };
    } else {
      const listResult = await runDatadogApiRequest(
        nav.windowId,
        undefined,
        { method: 'GET', path: listPath, redactSecrets: true },
        input.action === 'list_api_keys' ? 'List Datadog API keys' : 'List Datadog application keys'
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
        logs.push(
          `Listed ${String(summaries.length)} ${input.action === 'list_api_keys' ? 'API' : 'application'} keys.`
        );
      } else {
        logs.push(
          `Key list failed with status ${String((listResult as any)?.status ?? 'unknown')}; opened settings page for manual completion.`
        );
        setNeedsUserAction(
          data,
          `${input.action === 'list_api_keys' ? 'API' : 'Application'} key list request failed; open key settings manually.`,
          logs,
          input.action
        );
      }
    }
  }

  if (input.action === 'create_monitor') {
    const monitorName = input.title || `Aglit Monitor ${Date.now()}`;
    const monitorQuery =
      input.query || 'avg(last_5m):sum:aglit.public_api.request.count{*}.as_count() > 0';
    if (needsDatadogApiAuth(pageState)) {
      setNeedsUserAction(
        data,
        'Datadog monitor creation requires an authenticated Datadog session.',
        logs,
        'create_monitor'
      );
    } else {
      const monitorCreate = await runDatadogApiRequest(
        nav.windowId,
        undefined,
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
        parseStringOrNumber(monitorBody?.id) ||
        parseStringOrNumber((monitorBody?.options as Record<string, unknown> | undefined)?.id);
      data.monitorCreate = monitorCreate;
      if ((monitorCreate as any)?.ok && monitorId) {
        createdMonitorUrl = `${baseUrl}/monitors/${monitorId}`;
        const monitorNav = await navigateTo(
          createdMonitorUrl,
          { ...input, windowId: nav.windowId },
          `Open created monitor ${monitorId}`
        );
        nav = monitorNav;
        data.actionUrl = nav.url || createdMonitorUrl;
        logs.push(`Monitor created via API and opened: ${data.actionUrl}`);
      } else if ((monitorCreate as any)?.ok) {
        logs.push('Monitor create API returned no monitor id; leaving monitor list open.');
        setNeedsUserAction(
          data,
          'Monitor created, but direct monitor URL was unavailable.',
          logs,
          'create_monitor'
        );
      } else {
        setNeedsUserAction(
          data,
          `Datadog monitor create failed with status ${String((monitorCreate as any)?.status ?? 'unknown')}.`,
          logs,
          'create_monitor'
        );
      }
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

    if (needsDatadogApiAuth(pageState)) {
      setNeedsUserAction(
        data,
        `Datadog ${input.action === 'create_error_rate_dashboard_api' ? 'dashboard API create' : 'dashboard creation'} requires an authenticated Datadog session.`,
        logs,
        input.action
      );
      if (input.action === 'create_error_rate_dashboard_api') {
        data.dashboardApiCreate = {
          ok: false,
          status: 'auth_required',
          body: null,
        };
      }
      // If auth is required, do not attempt the API/UI create path.
    } else {
      const dashboardApiCreate = await runDatadogApiRequest(
        nav.windowId,
        undefined,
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
        const dashboardPath =
          dashboardUrlRaw || (dashboardIdRaw ? `/dashboard/${dashboardIdRaw}` : undefined);
        createdDashboardUrl = dashboardPath
          ? dashboardPath.startsWith('http')
            ? dashboardPath
            : `${baseUrl}${dashboardPath.startsWith('/') ? '' : '/'}${dashboardPath}`
          : undefined;
        if (createdDashboardUrl) {
          data.actionUrl = createdDashboardUrl;
          data.dashboardCreate = {
            ok: true,
            status: (dashboardApiCreate as any).status,
            dashboardTitle,
            dashboardId: dashboardIdRaw,
            dashboardUrl: createdDashboardUrl,
          };
          logs.push(`Dashboard created via API: ${createdDashboardUrl}`);
          await navigateTo(
            createdDashboardUrl,
            { ...input, windowId: nav.windowId },
            'Open created dashboard'
          );
        } else {
          logs.push('Dashboard API create succeeded but response did not include a dashboard URL.');
          data.dashboardCreate = {
            ok: true,
            status: (dashboardApiCreate as any).status,
            dashboardTitle,
            dashboardId: dashboardIdRaw,
            dashboardUrl: null,
          };
        }

        const dashboardQueryValidation = await queryDatadogMetricsSummary(
          nav,
          PROVIDER_ERROR_RATE_QUERY,
          DEFAULT_QUERY_WINDOW_SECONDS,
          0
        );
        data.dashboardDataValidation = {
          providerErrorRateQuery: dashboardQueryValidation,
        };
        if (!(dashboardQueryValidation as { ok?: unknown })?.ok) {
          setNeedsUserAction(
            data,
            'Datadog dashboard data validation failed; query API returned an error while verifying data.',
            logs,
            'create_error_rate_dashboard_api'
          );
        } else if (
          (dashboardQueryValidation as { totalPoints?: unknown })?.totalPoints === undefined ||
          Number((dashboardQueryValidation as { totalPoints?: number }).totalPoints) <= 0
        ) {
          setNeedsUserAction(
            data,
            'Datadog dashboard created, but provider-error query returned no data points in the last hour.',
            logs,
            'create_error_rate_dashboard_api'
          );
        } else {
          logs.push(
            `Dashboard validation found ${String((dashboardQueryValidation as { totalPoints?: number }).totalPoints)} provider-error points in ${DEFAULT_QUERY_WINDOW_SECONDS}s window.`
          );
        }
      } else {
        logs.push(
          `Dashboard API create failed with status ${String((dashboardApiCreate as any)?.status ?? 'unknown')}.`
        );
        setNeedsUserAction(
          data,
          `Datadog dashboard API create failed with status ${String((dashboardApiCreate as any)?.status ?? 'unknown')}.`,
          logs,
          'create_error_rate_dashboard_api'
        );
      }

      if (input.action === 'create_error_rate_dashboard_api' && !createdDashboardUrl) {
        setNeedsUserAction(
          data,
          `Datadog dashboard API create failed (status ${String((dashboardApiCreate as any)?.status ?? 'unknown')}).`,
          logs,
          'create_error_rate_dashboard_api'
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
        logs,
        `create_${isApiKey ? 'api' : 'application'}_key`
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
        ? { method: 'POST', path: '/api/v1/api_key', body: { name: keyName }, redactSecrets: false }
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

      const keyCreateResult = await runDatadogApiRequest(
        nav.windowId,
        undefined,
        keyRequest,
        isApiKey
          ? 'Create Datadog API key via browser-authenticated API request'
          : 'Create Datadog application key via browser-authenticated API request'
      );
      const sanitizedKeyCreateBody = sanitizeDatadogApiResponse((keyCreateResult as any)?.body);
      data.keyCreate = {
        ...(keyCreateResult as Record<string, unknown>),
        body: sanitizedKeyCreateBody,
        textSnippet: undefined,
      };
      const keyValue = extractCreatedDatadogKeyValue((keyCreateResult as any)?.body);
      const keyPersistence = (keyCreateResult as any)?.ok
        ? persistDatadogKeyToShellProfiles(isApiKey ? 'api' : 'application', keyValue || '')
        : {
            envVar: isApiKey ? 'DATADOG_API_KEY' : 'DATADOG_APP_KEY',
            skipped: true,
            reason: `Datadog ${isApiKey ? 'API' : 'application'} key creation failed; persistence not attempted.`,
          };

      data.keyMetadata = {
        keyType: isApiKey ? 'api' : 'application',
        keyName,
        scopes: isApiKey ? undefined : input.keyScopes,
        keyPreview: (keyCreateResult as any)?.secretPreview || null,
        keyPersistence,
      };

      if ((keyCreateResult as any)?.ok) {
        const persisted = keyPersistence as {
          skipped?: boolean;
          reason?: string;
        };
        if (persisted.skipped) {
          logs.push(
            `Created Datadog ${isApiKey ? 'API' : 'application'} key (redacted); ${persisted.reason || 'key persistence skipped.'}`
          );
        } else {
          logs.push(
            `Created Datadog ${isApiKey ? 'API' : 'application'} key (value redacted) and persisted to shell profiles.`
          );
        }
      } else {
        logs.push(
          `Key creation API failed with status ${String((keyCreateResult as any)?.status ?? 'unknown')}; opened settings page for manual completion.`
        );
        setNeedsUserAction(
          data,
          `${isApiKey ? 'API' : 'Application'} key creation API call failed; finish in settings UI.`,
          logs,
          `create_${isApiKey ? 'api' : 'application'}_key`
        );
      }
    }
  }

  const shouldCaptureView = input.returnView || VIEW_AFTER_ACTIONS.has(input.action);
  const view = shouldCaptureView ? await captureView(nav.appId, 'Capture Datadog view') : undefined;
  data.elapsedMs = Date.now() - startedAt;
  logs.push(`Completed action in ${String(data.elapsedMs)}ms.`);
  data.logs = logs.join('\n');

  const output: DatadogToolOutput = {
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
    data: stringifyRecord(data),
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
  const output: DatadogToolOutput = {
    success: false,
    action: lastAction,
    error: error instanceof Error ? error.message : String(error),
    data: stringifyRecord({
      logs: error instanceof Error ? error.message : String(error),
    }),
  };
  console.log(JSON.stringify(finalizeWebToolOutput(output), null, 2));
  process.exitCode = 1;
});
