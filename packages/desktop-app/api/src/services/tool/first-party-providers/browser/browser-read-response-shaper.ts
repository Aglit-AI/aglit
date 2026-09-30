import type { CallToolResult } from '@aglit-ai/types';

type BrowserReadAction =
  | 'navigate'
  | 'list'
  | 'list_tabs'
  | 'list_windows'
  | 'list_history'
  | 'view'
  | 'query_dom'
  | 'get_state'
  | 'execute_javascript'
  | 'view_logs'
  | 'view_assets';

const READ_ACTIONS = new Set<BrowserReadAction>([
  'navigate',
  'list',
  'list_tabs',
  'list_windows',
  'list_history',
  'view',
  'query_dom',
  'get_state',
  'execute_javascript',
  'view_logs',
  'view_assets',
]);

const TARGET_KEYS = [
  'sessionId',
  'windowId',
  'tabId',
  'targetTabId',
  'browserWindowId',
  'streamId',
] as const;

const PRESENTATION_KEYS = [
  'displayName',
  'actionLabel',
  'appId',
  'appIcon',
  'appName',
  'windowName',
  'windowTitle',
  'tabName',
  'website',
  'url',
  'title',
  'toolReason',
] as const;

const PROOF_KEYS = ['imageAssetUri', 'frameError'] as const;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);

const asId = (value: unknown): string | undefined => {
  if (typeof value === 'string' && value.trim()) {
    return value.trim();
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value);
  }
  return undefined;
};

const formatRoutingSuffix = (target: Record<string, unknown>): string => {
  const tabId = asId(target.tabId) ?? asId(target.targetTabId);
  const windowId = asId(target.windowId);
  const parts: string[] = [];
  if (tabId) {
    parts.push(`tabId=${tabId}`);
  }
  if (windowId) {
    parts.push(`windowId=${windowId}`);
  }
  return parts.length > 0 ? ` (${parts.join(', ')})` : '';
};

const formatTabInventory = (tabs: unknown): string => {
  if (!Array.isArray(tabs) || tabs.length === 0) {
    return '';
  }
  const ids = tabs.map((tab, index) => {
    const record = isRecord(tab) ? tab : {};
    return asId(record.tabId) ?? asId(record.id) ?? String(index);
  });
  const lines = tabs.map((tab, index) => {
    const record = isRecord(tab) ? tab : {};
    const tabId = asId(record.tabId) ?? asId(record.id) ?? String(index);
    const windowId = asId(record.windowId);
    const title =
      typeof record.title === 'string' && record.title.trim() ? record.title.trim() : '';
    const url = typeof record.url === 'string' && record.url.trim() ? record.url.trim() : '';
    const active = record.isActive === true ? ' active' : '';
    const windowPart = windowId ? ` windowId=${windowId}` : '';
    const titlePart = title ? ` ${title}` : '';
    const urlPart = url ? ` ${url}` : '';
    return `- tabId=${tabId}${windowPart}${active}${titlePart}${urlPart}`;
  });
  return `\ntabIds: ${ids.join(', ')}\n${lines.join('\n')}`;
};

const formatWindowInventory = (windows: unknown): string => {
  if (!Array.isArray(windows) || windows.length === 0) {
    return '';
  }
  const ids = windows.map((window, index) => {
    const record = isRecord(window) ? window : {};
    return (
      asId(record.browserWindowId) ?? asId(record.windowId) ?? asId(record.id) ?? String(index)
    );
  });
  const lines = windows.map((window, index) => {
    const record = isRecord(window) ? window : {};
    const windowId =
      asId(record.browserWindowId) ?? asId(record.windowId) ?? asId(record.id) ?? String(index);
    const tabCount = typeof record.totalTabs === 'number' ? ` tabs=${record.totalTabs}` : '';
    const activeTabId = asId(record.activeTabId);
    const activeTabPart = activeTabId ? ` activeTabId=${activeTabId}` : '';
    const title =
      typeof record.activeTabTitle === 'string' && record.activeTabTitle.trim()
        ? ` ${record.activeTabTitle.trim()}`
        : '';
    const url =
      typeof record.activeTabUrl === 'string' && record.activeTabUrl.trim()
        ? ` ${record.activeTabUrl.trim()}`
        : '';
    return `- windowId=${windowId}${tabCount}${activeTabPart}${title}${url}`;
  });
  return `\nwindowIds: ${ids.join(', ')}\n${lines.join('\n')}`;
};

const copyDefined = (
  source: Record<string, unknown>,
  keys: readonly string[]
): Record<string, unknown> => {
  const output: Record<string, unknown> = {};
  for (const key of keys) {
    if (source[key] !== undefined) {
      output[key] = source[key];
    }
  }
  return output;
};

const resolveAction = (args: Record<string, unknown>, result: CallToolResult): string => {
  const requested = typeof args.action === 'string' ? args.action.trim().toLowerCase() : '';
  if (requested) {
    return requested;
  }
  const meta = isRecord(result._meta) ? result._meta : {};
  return typeof meta.action === 'string' ? meta.action.trim().toLowerCase() : '';
};

const readStructuredTextPayload = (result: CallToolResult): Record<string, unknown> => {
  if (!Array.isArray(result.content)) {
    return {};
  }
  for (const entry of result.content) {
    if (!entry || entry.type !== 'text' || typeof entry.text !== 'string') {
      continue;
    }
    const text = entry.text.trim();
    if (!text.startsWith('{')) {
      continue;
    }
    try {
      const parsed = JSON.parse(text) as unknown;
      if (isRecord(parsed)) {
        return parsed;
      }
    } catch {
      // The text is presentation prose rather than the tool's structured JSON contract.
    }
  }
  return {};
};

const resolveStructuredSource = (result: CallToolResult): Record<string, unknown> => {
  const contentPayload = readStructuredTextPayload(result);
  const structuredContent = isRecord(result.structuredContent) ? result.structuredContent : {};
  const structuredResult = isRecord(structuredContent.result) ? structuredContent.result : {};
  const meta = isRecord(result._meta) ? result._meta : {};
  const nestedMetaResult = isRecord(meta.result) ? meta.result : {};
  return {
    ...contentPayload,
    ...structuredResult,
    ...structuredContent,
    ...nestedMetaResult,
    ...meta,
  };
};

const resolveTarget = (
  meta: Record<string, unknown>,
  sessionIdentifier?: string | string[]
): Record<string, unknown> => {
  const target = copyDefined(meta, TARGET_KEYS);
  if (target.sessionId === undefined) {
    const sessionId = Array.isArray(sessionIdentifier)
      ? sessionIdentifier.find(Boolean)
      : sessionIdentifier;
    if (sessionId) {
      target.sessionId = sessionId;
    }
  }
  return target;
};

const selectActionResult = (
  action: BrowserReadAction,
  meta: Record<string, unknown>,
  args: Record<string, unknown>
): unknown => {
  switch (action) {
    case 'navigate':
      return {
        success: true,
        runtime: typeof args.runtime === 'string' ? args.runtime : 'chrome',
        ...copyDefined(meta, ['url', 'title', 'requestedUrl', 'redirected']),
      };
    case 'list':
      return {
        browsers: Array.isArray(meta.browsers) ? meta.browsers : [],
        totalBrowsers:
          typeof meta.totalBrowsers === 'number'
            ? meta.totalBrowsers
            : Array.isArray(meta.browsers)
              ? meta.browsers.length
              : 0,
      };
    case 'list_tabs':
      return copyDefined(meta, [
        'tabs',
        'totalTabs',
        'activeTabIndex',
        'includeAllWindows',
        'runtime',
        'windowPreviews',
      ]);
    case 'list_windows':
      return copyDefined(meta, [
        'windows',
        'totalWindows',
        'activeWindowIndex',
        'windowPreviews',
        'listingPreview',
      ]);
    case 'list_history':
      return copyDefined(meta, [
        'browserProfileId',
        'sessions',
        'totalResults',
        'returnedResults',
        'page',
        'limit',
        'offset',
        'activeOnly',
      ]);
    case 'view':
      return copyDefined(meta, [
        'url',
        'currentUrl',
        'title',
        'tabTitle',
        'imageAssetUri',
        'localScreenshotPath',
      ]);
    case 'query_dom':
      return meta.queryDom;
    case 'get_state':
      return meta.browserState;
    case 'execute_javascript':
      return meta.structuredResponse;
    case 'view_logs':
      return meta.consoleLogSnapshot;
    case 'view_assets':
      return meta.viewAssets;
  }
};

const summarize = (action: BrowserReadAction, value: unknown): string => {
  const result = isRecord(value) ? value : {};
  switch (action) {
    case 'navigate':
      return `${result.redirected === true ? 'Redirected to' : 'Navigated to'} ${typeof result.url === 'string' ? result.url : 'the requested page'}${result.redirected === true && typeof result.requestedUrl === 'string' ? ` from ${result.requestedUrl}` : ''}${formatRoutingSuffix(result)}.`;
    case 'list':
      return `Found ${typeof result.totalBrowsers === 'number' ? result.totalBrowsers : 0} browser session(s).`;
    case 'list_tabs':
      return `Found ${typeof result.totalTabs === 'number' ? result.totalTabs : 0} browser tab(s).${formatTabInventory(result.tabs)}`;
    case 'list_windows':
      return `Found ${typeof result.totalWindows === 'number' ? result.totalWindows : 0} browser window(s).${formatWindowInventory(result.windows)}`;
    case 'list_history':
      return `Returned ${typeof result.returnedResults === 'number' ? result.returnedResults : 0} browser history item(s).`;
    case 'view':
      return `Captured the browser view${formatRoutingSuffix(result)}.${
        typeof result.localScreenshotPath === 'string'
          ? ` Use localScreenshotPath with p1_file view; imageAssetUri is for proof links.`
          : ''
      }`;
    case 'query_dom':
      return `DOM query returned ${typeof result.returnedCount === 'number' ? result.returnedCount : 0} match(es)${formatRoutingSuffix(result)}.`;
    case 'get_state':
      return `Page state has ${Array.isArray(result.elements) ? result.elements.length : 0} controls${formatRoutingSuffix(result)}.`;
    case 'execute_javascript':
      return `JavaScript execution completed${formatRoutingSuffix(result)}.`;
    case 'view_logs':
      return `Returned ${Array.isArray(result.entries) ? result.entries.length : 0} browser log entr${Array.isArray(result.entries) && result.entries.length === 1 ? 'y' : 'ies'}${formatRoutingSuffix(result)}.`;
    case 'view_assets':
      return `Returned ${typeof result.returnedCount === 'number' ? result.returnedCount : 0} browser asset(s)${formatRoutingSuffix(result)}.`;
  }
};

const primaryProofContent = (result: CallToolResult, imageAssetUri?: unknown) => {
  if (!Array.isArray(result.content)) {
    return undefined;
  }
  const matchingResource = result.content.find(entry => {
    if (!entry || typeof entry !== 'object' || entry.type !== 'resource_link') {
      return false;
    }
    return typeof imageAssetUri !== 'string' || entry.uri === imageAssetUri;
  });
  return matchingResource ?? result.content.find(entry => entry?.type === 'resource_link');
};

/**
 * Produces the model-facing contract for high-volume browser read actions.
 * Capture, trace, and presentation inventories remain available to the
 * live-stream/audit pipeline before this final boundary. A view also exposes
 * its local screenshot path so the agent can open the image with p1_file.
 */
export function shapeBrowserReadResponse(
  result: CallToolResult,
  args: Record<string, unknown>,
  sessionIdentifier?: string | string[]
): CallToolResult {
  const action = resolveAction(args, result);
  if (!READ_ACTIONS.has(action as BrowserReadAction) || result.isError) {
    return result;
  }

  const readAction = action as BrowserReadAction;
  const existingStructuredContent = isRecord(result.structuredContent)
    ? result.structuredContent
    : {};
  const hasExistingActionResult = Object.prototype.hasOwnProperty.call(
    existingStructuredContent,
    'result'
  );
  const sourceMeta = resolveStructuredSource(result);
  // BaseBrowserTool shapes read responses before BrowserProvider applies its final
  // provider-level response policy. Preserve that already-shaped result on the
  // second pass instead of trying to rediscover action-specific private metadata
  // (queryDom, structuredResponse, consoleLogSnapshot) that the first pass
  // intentionally removed.
  const actionResult = hasExistingActionResult
    ? existingStructuredContent.result
    : selectActionResult(readAction, sourceMeta, args);
  const target = resolveTarget(sourceMeta, sessionIdentifier);
  const imageAssetUri = sourceMeta.imageAssetUri;
  const proof = primaryProofContent(result, imageAssetUri);

  const structuredContent: Record<string, unknown> = {
    action: readAction,
    success: true,
    ...(Object.keys(target).length > 0 ? { target } : {}),
    ...(actionResult !== undefined ? { result: actionResult } : {}),
    ...(typeof imageAssetUri === 'string' ? { imageAssetUri } : {}),
  };

  const compactMeta: Record<string, unknown> = {
    action: readAction,
    ...target,
    ...copyDefined(sourceMeta, PROOF_KEYS),
  };
  const sourcePresentation = isRecord(result.metadata) ? result.metadata : sourceMeta;
  const compactPresentation = copyDefined(sourcePresentation, PRESENTATION_KEYS);

  return {
    content: [
      {
        type: 'text',
        text: summarize(readAction, {
          ...(isRecord(actionResult) ? actionResult : {}),
          ...target,
        }),
      },
      ...(proof ? [proof] : []),
    ],
    isError: false,
    structuredContent,
    ...(Object.keys(compactPresentation).length > 0 ? { metadata: compactPresentation } : {}),
    _meta: compactMeta,
  };
}
