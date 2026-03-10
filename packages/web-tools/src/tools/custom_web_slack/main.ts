#!/usr/bin/env -S npx ts-node
import type { SlackToolInput, SlackToolOutput } from './shared/action-tool-types';
import { resolveToolInput } from './shared/args';
import { runTool, sleep, unwrapToolResult, finalizeWebToolOutput } from './shared/runtime';
import { resolveTargetUrl } from './actions/resolve-target-url';
import { runOpenAction } from './actions/open';
import { runOpenWorkspaceAction } from './actions/open-workspace';
import { runOpenChannelAction } from './actions/open-channel';
import { runSearchAction } from './actions/search';

type SlackAction = SlackToolInput['action'];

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

const BASE_URL = 'https://app.slack.com/client';
const DEFAULT_WAIT_MS = 1200;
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

type NormalizedInput = SlackToolInput & {
  action: SlackAction;
  waitMs: number;
  returnView: boolean;
};

const normalizeInput = (raw: Record<string, unknown>): NormalizedInput => {
  const action = (parseString(raw.action) || 'open') as SlackAction;
  const allowed: SlackAction[] = ['open', 'open_workspace', 'open_channel', 'search'];
  if (!allowed.includes(action)) {
    throw new Error(`Unsupported action "${action}".`);
  }

  const waitMs = parseNumber(raw.waitMs);

  return {
    action,
    query: parseString(raw.query),
    workspaceId: parseString(raw.workspaceId),
    channelId: parseString(raw.channelId),
    windowId: parseString(raw.windowId),
    browserType: parseString(raw.browserType) as SlackToolInput['browserType'],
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

const buildSearchUrl = (workspaceId: string | undefined, query: string): string => {
  if (workspaceId) {
    return `${BASE_URL}/${workspaceId}/search?query=${encodeURIComponent(query)}`;
  }
  return BASE_URL;
};

const buildChannelUrl = (workspaceId: string, channelId: string): string =>
  `${BASE_URL}/${workspaceId}/${channelId}`;

const runSearchRedirect = async (windowId: string, tabId: number | undefined, query: string) => {
  const searchScript = `(() => {
  const origin = window.location.origin || 'https://app.slack.com';
  const url = origin + '/search?query=' + encodeURIComponent(${JSON.stringify(query)});
  window.location.href = url;
  return { navigated: true, url };
})()`;
  return runBrowserScript(windowId, tabId, searchScript, 'Search Slack');
};

let lastAction: SlackAction = 'open';

const run = async () => {
  const startedAt = Date.now();
  const rawInput = resolveToolInput();
  const input = normalizeInput(rawInput);
  lastAction = input.action;
  const logs: string[] = [];
  const data: Record<string, string> = {};
  logs.push(`Action: ${input.action}`);
  if (input.workspaceId) logs.push(`workspaceId: ${input.workspaceId}`);
  if (input.channelId) logs.push(`channelId: ${input.channelId}`);
  if (input.query) logs.push(`query: ${input.query}`);

  const targetUrl = resolveTargetUrl(input, BASE_URL, buildSearchUrl, buildChannelUrl);

  const nav = await navigateTo(targetUrl, input, 'Open Slack');
  logs.push(
    `Navigated to ${nav.url || targetUrl} (windowId=${nav.windowId}, tabId=${String(nav.tabId)})`
  );
  data.actionUrl = nav.url || targetUrl;
  data.windowId = nav.windowId;
  if (nav.tabId !== undefined) data.tabId = String(nav.tabId);

  if (input.waitMs) {
    await sleep(input.waitMs);
    logs.push(`Waited ${input.waitMs}ms for page settle.`);
  }

  if (input.action === 'open') await runOpenAction();
  if (input.action === 'open_workspace') await runOpenWorkspaceAction();
  if (input.action === 'open_channel') await runOpenChannelAction();
  if (input.action === 'search') {
    const searchRedirect = await runSearchAction(
      nav.windowId,
      nav.tabId,
      input.query,
      input.workspaceId,
      runSearchRedirect
    );
    const searchRedirectRecord =
      searchRedirect && typeof searchRedirect === 'object'
        ? (searchRedirect as Record<string, unknown>)
        : {};
    data.searchRedirect = JSON.stringify(searchRedirectRecord);
    logs.push(
      searchRedirectRecord.navigated === true
        ? `Issued search redirect to ${String(searchRedirectRecord.url || '')}.`
        : 'Search redirect script did not confirm navigation.'
    );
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
        isWorkspaceSignin: href.includes('/workspace-signin') || bodyText.includes('find your workspace'),
        isSlackClient: href.includes('/client'),
        hasSignInPrompt:
          bodyText.includes('sign in') ||
          bodyText.includes('log in') ||
          bodyText.includes('find your workspace')
      };
    })()`,
    'Capture Slack page state'
  );
  data.pageState = JSON.stringify(pageState || {});
  if (pageState?.isWorkspaceSignin) {
    logs.push('Slack is showing workspace-signin. User may need to sign in/select workspace.');
  } else {
    logs.push(`Slack page state captured: ${String(pageState?.href || nav.url || '')}`);
  }

  const view = input.returnView ? await captureView(nav.appId, 'Capture Slack view') : undefined;

  data.logs = logs.join('\n');
  data.elapsedMs = String(Date.now() - startedAt);
  logs.push(`Completed action in ${String(data.elapsedMs)}ms.`);

  const output: SlackToolOutput & { tabId?: string } = {
    success: true,
    action: input.action,
    query: input.query,
    workspaceId: input.workspaceId,
    channelId: input.channelId,
    url: nav.url,
    title: nav.title,
    windowId: nav.windowId,
    tabId: nav.tabId !== undefined ? String(nav.tabId) : undefined,
    appId: nav.appId,
    capturePath: nav.capturePath,
    screenshotPath: nav.screenshotPath,
    view,
    data,
    debugHint:
      'Prefer workspaceId + channelId for deterministic navigation; treat rendered page text/HTML as a hint.',
  };

  console.log(JSON.stringify(finalizeWebToolOutput(output), null, 2));
  process.exit(0);
};

run().catch(error => {
  console.error('[custom_web_slack] Failed:', error);
  const output: SlackToolOutput = {
    success: false,
    action: lastAction,
    error: error instanceof Error ? error.message : String(error),
    data: {
      logs: error instanceof Error ? error.message : String(error),
    },
  };
  console.log(JSON.stringify(finalizeWebToolOutput(output), null, 2));
  process.exitCode = 1;
});
