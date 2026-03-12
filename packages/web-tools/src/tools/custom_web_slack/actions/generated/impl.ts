import { runTool, sleep, unwrapToolResult } from '../../../../web-sdk';
import type { GeneratedActionContext, GeneratedActionResult } from './types';

const BASE_URL = 'https://app.slack.com/client';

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

const toTargetArgs = (target: { windowId?: string; tabId?: string | number }): Record<string, unknown> => ({
  ...(target.windowId ? { windowId: target.windowId } : {}),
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

const resolveUrl = (action: string, input: Record<string, unknown>): { url: string; extras: Record<string, unknown> } => {
  const workspaceId = toNonEmptyString(input.workspaceId);
  const channelId = toNonEmptyString(input.channelId);
  const query = toNonEmptyString(input.query);

  const workspaceBase = workspaceId ? `${BASE_URL}/${encodeURIComponent(workspaceId)}` : BASE_URL;

  if (action === 'open_channel') {
    if (workspaceId && channelId) {
      return {
        url: `${workspaceBase}/${encodeURIComponent(channelId)}`,
        extras: { workspaceId, channelId, ...(query ? { query } : {}) },
      };
    }
    return {
      url: workspaceBase,
      extras: {
        ...(workspaceId ? { workspaceId } : {}),
        ...(channelId ? { channelId } : {}),
        ...(query ? { query } : {}),
      },
    };
  }

  if (action === 'open_workspace') {
    return {
      url: workspaceBase,
      extras: {
        ...(workspaceId ? { workspaceId } : {}),
        ...(channelId ? { channelId } : {}),
        ...(query ? { query } : {}),
      },
    };
  }

  if (action === 'search' && query) {
    return {
      url: workspaceId
        ? `${workspaceBase}/search/search-${encodeURIComponent(query)}`
        : `${BASE_URL}/search/search-${encodeURIComponent(query)}`,
      extras: { query, ...(workspaceId ? { workspaceId } : {}), ...(channelId ? { channelId } : {}) },
    };
  }

  return {
    url: workspaceBase,
    extras: {
      ...(workspaceId ? { workspaceId } : {}),
      ...(channelId ? { channelId } : {}),
      ...(query ? { query } : {}),
    },
  };
};

export const runToolAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  const action = context.action;
  const waitMsRaw = toFiniteNumber(context.input.waitMs);
  const waitMs =
    waitMsRaw === undefined ? 1_000 : Math.max(0, Math.min(10_000, Math.floor(waitMsRaw)));

  const target = {
    windowId: toNonEmptyString(context.input.windowId),
    tabId: toTabId(context.input.tabId),
  };

  const { url: targetUrl, extras } = resolveUrl(action, context.input);

  const navResult = await browserCall(
    'navigate',
    {
      ...toTargetArgs(target),
      ...(toNonEmptyString(context.input.browserType)
        ? { browserType: toNonEmptyString(context.input.browserType) }
        : {}),
      ...(toFiniteNumber(context.input.displayNumber) !== undefined
        ? { displayNumber: toFiniteNumber(context.input.displayNumber) }
        : {}),
      ...(target.tabId === undefined ? { openInNewTab: true } : {}),
      openInBackground: true,
      background: true,
      active: false,
      url: targetUrl,
    },
    `${context.toolId}:${action}: navigate`
  );

  if (waitMs > 0) {
    await sleep(waitMs);
  }

  const resolvedTarget = {
    windowId: toNonEmptyString(navResult?.windowId) ?? target.windowId,
    tabId: toTabId(navResult?.tabId) ?? target.tabId,
    appId: toNonEmptyString(navResult?.appId) || 'slack',
  };

  const pageInfoResult = await browserCall(
    'execute_javascript',
    {
      ...toTargetArgs(resolvedTarget),
      code: `(() => ({ url: String(location.href || ''), title: String(document.title || '') }))()`,
      timeout: 10_000,
    },
    `${context.toolId}:${action}: read page info`,
    20_000
  ).catch(() => ({}));
  const pageInfo = parsePayload(pageInfoResult) || {};

  const output: GeneratedActionResult = {
    success: true,
    action,
    ...extras,
    url: toNonEmptyString(pageInfo?.url) ?? toNonEmptyString(navResult?.url) ?? targetUrl,
    title: toNonEmptyString(pageInfo?.title) ?? toNonEmptyString(navResult?.title),
    ...(resolvedTarget.windowId ? { windowId: resolvedTarget.windowId } : {}),
    ...(resolvedTarget.tabId !== undefined ? { tabId: String(resolvedTarget.tabId) } : {}),
    appId: resolvedTarget.appId,
    ...(toNonEmptyString(navResult?.capturePath) ? { capturePath: navResult.capturePath } : {}),
    ...(toNonEmptyString(navResult?.screenshotPath)
      ? { screenshotPath: navResult.screenshotPath }
      : {}),
  };

  return output;
};
