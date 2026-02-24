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

const normalizeInput = (raw: Record<string, unknown>): NormalizedInput => {
  const action = (parseString(raw.action) || 'open') as DatadogAction;
  const allowed: DatadogAction[] = [
    'open',
    'open_url',
    'view_dashboards',
    'view_error_metrics',
    'view_create_chat_metrics',
    'create_error_rate_dashboard',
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

  return {
    action,
    query: parseString(raw.query),
    url: parseString(raw.url),
    title: parseString(raw.title),
    siteUrl: parseString(raw.siteUrl),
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
  create_error_rate_dashboard: `${baseUrl}/dashboard/new`,
  view_alerts: `${baseUrl}/monitors/triggered`,
  view_monitors: `${baseUrl}/monitors/manage`,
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
  logs.push(`Action: ${input.action}`);
  if (input.query) logs.push(`query: ${input.query}`);
  if (input.siteUrl) logs.push(`siteUrl: ${input.siteUrl}`);

  let baseUrl = DEFAULT_BASE_URL;
  if (input.siteUrl) {
    baseUrl = normalizeDatadogBaseUrl(input.siteUrl);
  } else if (input.windowId) {
    const detectedBaseUrl = await detectDatadogBaseUrlFromWindow(input.windowId);
    if (detectedBaseUrl) {
      baseUrl = detectedBaseUrl;
      logs.push(`Detected Datadog base URL from window: ${baseUrl}`);
    }
  }

  const actionUrls = buildActionUrls(baseUrl);
  let targetUrl = actionUrls[input.action] || baseUrl;
  if (input.action === 'search_logs') {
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
  const nav = await navigateTo(targetUrl, input, reason);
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

  if (input.action === 'create_error_rate_dashboard') {
    const dashboardTitle = input.title || 'Aglit: Provider Error Rate vs Create Chat';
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
          'textarea[name="title"]',
          'textarea[id*="title"]'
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
      description:
        'Tracks provider error rate, create-chat volume, and create-chat error rate for Aglit APIs.',
      recommendedWidgets: [
        { title: 'Provider Error Rate (%)', query: PROVIDER_ERROR_RATE_QUERY },
        { title: 'Create Chat Count', query: CREATE_CHAT_COUNT_QUERY },
        { title: 'Create Chat Error Rate (%)', query: CREATE_CHAT_ERROR_RATE_QUERY },
      ],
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
          return (
            text.includes('save') ||
            text.includes('publish') ||
            text.includes('create dashboard') ||
            text.includes('create')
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
    const beforeHref = parseString((dashboardSaveClick as Record<string, unknown> | null)?.beforeHref);
    const afterHref = parseString((dashboardSaveState as Record<string, unknown> | null)?.href);
    const movedToDashboard = Boolean(
      beforeHref && afterHref && afterHref !== beforeHref && !afterHref.includes('/dashboard/new')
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
        ((dashboardSaveAttempt.click as Record<string, unknown> | null)?.reason as unknown) ?? ''
      );
      const stateHref = parseString(
        ((dashboardSaveAttempt.state as Record<string, unknown> | null)?.href as unknown) ?? ''
      );
      throw new Error(
        `Datadog dashboard was not created (save not confirmed${saveReason ? `: ${saveReason}` : ''}). Current URL: ${stateHref || nav.url || targetUrl}`
      );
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
      'Prefer explicit Datadog actions (dashboards/alerts/monitors/logs) and treat page HTML/text as a hint.',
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
