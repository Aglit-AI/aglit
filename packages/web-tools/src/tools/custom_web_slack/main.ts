#!/usr/bin/env -S npx ts-node
import type { SlackToolInput, SlackToolOutput } from './shared/action-tool-types';
import { resolveToolInput } from './shared/args';
import { runTool, sleep, unwrapToolResult, finalizeWebToolOutput } from './shared/runtime';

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

let lastAction: SlackAction = 'open';

const run = async () => {
  const startedAt = Date.now();
  const rawInput = resolveToolInput();
  const input = normalizeInput(rawInput);
  lastAction = input.action;
  const logs: string[] = [];
  const data: Record<string, unknown> = {};
  logs.push(`Action: ${input.action}`);
  if (input.workspaceId) logs.push(`workspaceId: ${input.workspaceId}`);
  if (input.channelId) logs.push(`channelId: ${input.channelId}`);
  if (input.query) logs.push(`query: ${input.query}`);

  let targetUrl = BASE_URL;
  if (input.action === 'open_workspace') {
    if (!input.workspaceId) {
      throw new Error('workspaceId is required for open_workspace action.');
    }
    targetUrl = `${BASE_URL}/${input.workspaceId}`;
  } else if (input.action === 'open_channel') {
    if (!input.workspaceId || !input.channelId) {
      throw new Error('workspaceId and channelId are required for open_channel action.');
    }
    targetUrl = buildChannelUrl(input.workspaceId, input.channelId);
  } else if (input.action === 'search') {
    if (!input.query) {
      throw new Error('query is required for search action.');
    }
    targetUrl = buildSearchUrl(input.workspaceId, input.query);
  }

  const nav = await navigateTo(targetUrl, input, 'Open Slack');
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

  if (input.action === 'search' && input.query && !input.workspaceId) {
    const searchScript = `(() => {
  const query = ${JSON.stringify(input.query)};
  const origin = window.location.origin || 'https://app.slack.com';
  const url = origin + '/search?query=' + encodeURIComponent(query);
  window.location.href = url;
  return { navigated: true, url };
})()`;
    const searchRedirect = await runBrowserScript(
      nav.windowId,
      nav.tabId,
      searchScript,
      'Search Slack'
    );
    data.searchRedirect = searchRedirect;
    logs.push(
      searchRedirect?.navigated
        ? `Issued search redirect to ${String(searchRedirect?.url || '')}.`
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
  data.pageState = pageState;
  if (pageState?.isWorkspaceSignin) {
    logs.push('Slack is showing workspace-signin. User may need to sign in/select workspace.');
  } else {
    logs.push(`Slack page state captured: ${String(pageState?.href || nav.url || '')}`);
  }

  const view = input.returnView ? await captureView(nav.appId, 'Capture Slack view') : undefined;

  data.logs = logs;
  data.elapsedMs = Date.now() - startedAt;
  logs.push(`Completed action in ${String(data.elapsedMs)}ms.`);

  const output: SlackToolOutput & {
    tabId?: string;
    data?: Record<string, unknown>;
    debugHint?: string;
  } = {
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
  const output: SlackToolOutput & { data?: Record<string, unknown> } = {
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
