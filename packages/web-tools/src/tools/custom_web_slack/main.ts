#!/usr/bin/env -S npx ts-node
import type { SlackToolInput, SlackToolOutput } from './shared/action-tool-types';
import { resolveToolInput } from './shared/args';
import { runTool, sleep, unwrapToolResult, finalizeWebToolOutput } from './shared/runtime';

type SlackAction = SlackToolInput['action'];

type NavigationResult = {
  windowId: string;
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

const parseString = (value: unknown): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
};

const parseNumber = (value: unknown): number | undefined => {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  return value;
};

const parseBoolean = (value: unknown): boolean | undefined => {
  if (typeof value !== 'boolean') return undefined;
  return value;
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
    waitMs: waitMs && waitMs >= 0 ? Math.min(waitMs, 10000) : DEFAULT_WAIT_MS,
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
    appId: navResult.appId,
    url: navResult.url || url,
    title: navResult.title,
    capturePath: navResult.capturePath,
    screenshotPath: navResult.screenshotPath,
  };
};

const runBrowserScript = async (windowId: string, code: string, reason: string) => {
  const response = await runTool({
    toolName: 'p1_browser',
    args: { action: 'execute_javascript', windowId, code },
    reason,
  });
  const result = unwrapToolResult(response);
  return result?.result ?? result;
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

const run = async () => {
  const rawInput = resolveToolInput();
  const input = normalizeInput(rawInput);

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

  if (input.waitMs) {
    await sleep(input.waitMs);
  }

  if (input.action === 'search' && input.query && !input.workspaceId) {
    const searchScript = `(() => {
  const query = ${JSON.stringify(input.query)};
  const origin = window.location.origin || 'https://app.slack.com';
  const url = origin + '/search?query=' + encodeURIComponent(query);
  window.location.href = url;
  return { navigated: true, url };
})()`;
    await runBrowserScript(nav.windowId, searchScript, 'Search Slack');
  }

  const view = input.returnView ? await captureView(nav.appId, 'Capture Slack view') : undefined;

  const output: SlackToolOutput = {
    success: true,
    action: input.action,
    query: input.query,
    workspaceId: input.workspaceId,
    channelId: input.channelId,
    url: nav.url,
    title: nav.title,
    windowId: nav.windowId,
    appId: nav.appId,
    capturePath: nav.capturePath,
    screenshotPath: nav.screenshotPath,
    view,
  };

  console.log(JSON.stringify(finalizeWebToolOutput(output), null, 2));
  process.exit(0);
};

run().catch(error => {
  console.error('[custom_web_slack] Failed:', error);
  const output: SlackToolOutput = {
    success: false,
    action: 'open',
    error: error instanceof Error ? error.message : String(error),
  };
  console.log(JSON.stringify(finalizeWebToolOutput(output), null, 2));
  process.exitCode = 1;
});
