import { runTool, sleep, unwrapToolResult } from '../../../web-sdk';
import type { GeneratedActionContext, GeneratedActionResult } from './types';

const WIKIPEDIA_BASE_URL = 'https://en.wikipedia.org/wiki/Main_Page';
const WIKIPEDIA_API_URL = 'https://en.wikipedia.org/w/api.php';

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

const toTargetArgs = (target: { tabId?: string | number }): Record<string, unknown> => ({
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

export const runToolAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  const action = context.action;
  const query = toNonEmptyString(context.input.query);
  const useBrowserView = context.input.returnView === true;

  if (action === 'search' && query) {
    const apiUrl = new URL(WIKIPEDIA_API_URL);
    apiUrl.searchParams.set('action', 'opensearch');
    apiUrl.searchParams.set('search', query);
    apiUrl.searchParams.set('limit', '1');
    apiUrl.searchParams.set('namespace', '0');
    apiUrl.searchParams.set('format', 'json');
    apiUrl.searchParams.set('origin', '*');

    const response = await fetch(apiUrl, {
      headers: {
        'user-agent': 'Aglit-AI-Wikipedia-Tool/1.0',
      },
    });

    if (!response.ok) {
      throw new Error(`Wikipedia API request failed with status ${response.status}`);
    }

    const payload = (await response.json()) as [string, string[]?, string[]?, string[]?];
    const title = Array.isArray(payload?.[1]) ? toNonEmptyString(payload[1][0]) : undefined;
    const url = Array.isArray(payload?.[3]) ? toNonEmptyString(payload[3][0]) : undefined;

    const output: GeneratedActionResult = {
      success: true,
      action,
      query,
      url: url ?? targetUrlForQuery(query),
      title: title ?? query,
      appId: 'wikipedia',
    };

    if (useBrowserView && output.url) {
      const navResult = await browserCall(
        'navigate',
        {
          openInNewTab: true,
          openInBackground: true,
          background: true,
          active: false,
          url: output.url,
        },
        `${context.toolId}:${action}: navigate`
      ).catch(() => ({}));

      if (toNonEmptyString(navResult?.capturePath)) output.capturePath = navResult.capturePath;
      if (toNonEmptyString(navResult?.screenshotPath))
        output.screenshotPath = navResult.screenshotPath;
      const resolvedTabId = toTabId(navResult?.tabId);
      if (resolvedTabId !== undefined) output.tabId = String(resolvedTabId);
    }

    return output;
  }

  const targetUrl = action === 'search' && query ? targetUrlForQuery(query) : WIKIPEDIA_BASE_URL;

  const waitMsRaw = toFiniteNumber(context.input.waitMs);
  const waitMs =
    waitMsRaw === undefined ? 1_000 : Math.max(0, Math.min(10_000, Math.floor(waitMsRaw)));

  const target = {
    tabId: toTabId(context.input.tabId),
  };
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
    tabId: toTabId(navResult?.tabId) ?? target.tabId,
    appId: toNonEmptyString(navResult?.appId) || 'wikipedia',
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
    ...(query ? { query } : {}),
    url: toNonEmptyString(pageInfo?.url) ?? toNonEmptyString(navResult?.url) ?? targetUrl,
    title: toNonEmptyString(pageInfo?.title) ?? toNonEmptyString(navResult?.title),
    ...(resolvedTarget.tabId !== undefined ? { tabId: String(resolvedTarget.tabId) } : {}),
    appId: resolvedTarget.appId,
    ...(toNonEmptyString(navResult?.capturePath) ? { capturePath: navResult.capturePath } : {}),
    ...(toNonEmptyString(navResult?.screenshotPath)
      ? { screenshotPath: navResult.screenshotPath }
      : {}),
  };

  if (useBrowserView) {
    const viewResponse = await runTool({
      toolName: 'p1_desktop',
      args: { action: 'view', appId: resolvedTarget.appId },
      reason: `${context.toolId}:${action}: capture desktop view`,
      timeoutMs: 20_000,
      hiddenFromConversation: true,
    }).catch(() => null);
    const view = viewResponse ? unwrapToolResult(viewResponse) : null;
    const firstWindow = Array.isArray(view?.windows) ? view.windows[0] : undefined;
    const vision = firstWindow?.vision || view?.vision;
    output.view = {
      indexPath: toNonEmptyString(vision?.indexPath),
      indexUri: toNonEmptyString(vision?.indexUri),
    };
  }

  return output;
};

function targetUrlForQuery(query: string): string {
  return `https://en.wikipedia.org/w/index.php?search=${encodeURIComponent(query)}`;
}
