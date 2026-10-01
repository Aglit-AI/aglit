import type { CallToolResult } from '@aglit-ai/types';

const SLIM_BROWSER_ACTIONS = new Set([
  'click',
  'press_key',
  'select_option',
  'type_text',
  'scroll',
  'open_tab',
  'switch_tab',
  'close_tab',
  'start_recording_actions',
  'stop_recording_actions',
  'download_file',
  'check_download_progress',
]);

const COMMON_META_KEYS = [
  'sessionId',
  'windowId',
  'tabId',
  'targetTabId',
  'executionId',
  'toolExecutionId',
  'appId',
  'error',
  'frameError',
] as const;

const ACTION_META_KEYS: Record<string, readonly string[]> = {
  click: ['clickType', 'x', 'y', 'selector', 'matchIndex'],
  press_key: ['key'],
  select_option: ['selector', 'value', 'selectedLabel'],
  type_text: ['textLength', 'selector', 'matchIndex', 'pressEnter', 'clearBehavior', 'typed'],
  scroll: ['deltaX', 'deltaY'],
  open_tab: ['active', 'background', 'url', 'title', 'tabIndex', 'pageIndex'],
  switch_tab: ['url', 'title', 'tabIndex', 'website'],
  close_tab: ['closedTabIndex', 'closedTabId', 'remainingPages'],
  start_recording_actions: [
    'actionRecordingId',
    'recordingName',
    'startedAt',
    'recordingActive',
    'maxEvents',
    'trackedTabIds',
    'recordedActionCount',
  ],
  stop_recording_actions: [
    'actionRecordingId',
    'recordingName',
    'startedAt',
    'endedAt',
    'durationMs',
    'recordingActive',
    'totalActions',
    'recordingPath',
  ],
  download_file: ['downloadStreamId', 'status', 'expectedFileName', 'fileName', 'filePath', 'url'],
  check_download_progress: [
    'downloadStreamId',
    'status',
    'fileName',
    'filePath',
    'bytesDownloaded',
    'bytesExpected',
    'bytesPerSecond',
  ],
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const asNonEmptyString = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;

const isScopedProofUri = (value: unknown): value is string =>
  typeof value === 'string' &&
  (value.startsWith('/session-assets/') || value.startsWith('aglit-ai://session/'));

const findScopedProofUri = (
  result: CallToolResult,
  meta: Record<string, unknown>
): string | undefined => {
  const directCandidates = [meta.imageAssetUri, meta.latestFramePath, meta.screenshotPath];
  for (const candidate of directCandidates) {
    if (isScopedProofUri(candidate)) {
      return candidate;
    }
  }

  for (const item of Array.isArray(result.content) ? result.content : []) {
    if (!isRecord(item) || item.type !== 'resource_link') {
      continue;
    }
    if (isScopedProofUri(item.uri)) {
      return item.uri;
    }
    if (isRecord(item._meta) && isScopedProofUri(item._meta.imageAssetUri)) {
      return item._meta.imageAssetUri;
    }
  }
  return undefined;
};

const copyDefined = (
  target: Record<string, unknown>,
  source: Record<string, unknown>,
  keys: readonly string[]
): void => {
  for (const key of keys) {
    if (source[key] !== undefined && source[key] !== null) {
      target[key] = source[key];
    }
  }
};

const formatActionRoutingSuffix = (source: Record<string, unknown>): string => {
  const tabId = source.tabId ?? source.targetTabId;
  const windowId = source.windowId;
  const parts: string[] = [];
  if (tabId !== undefined && tabId !== null && String(tabId).trim() !== '') {
    parts.push(`tabId=${String(tabId)}`);
  }
  if (windowId !== undefined && windowId !== null && String(windowId).trim() !== '') {
    parts.push(`windowId=${String(windowId)}`);
  }
  return parts.length > 0 ? ` (${parts.join(', ')})` : '';
};

const buildActionSummary = (
  action: string,
  source: Record<string, unknown>,
  result: CallToolResult
): string | undefined => {
  if (result.isError) {
    return (Array.isArray(result.content) ? result.content : []).find(
      item => isRecord(item) && item.type === 'text' && asNonEmptyString(item.text)
    )?.text as string | undefined;
  }

  const tabId = source.tabId ?? source.targetTabId;
  const title = asNonEmptyString(source.title);
  const url = asNonEmptyString(source.url);
  const tabSuffix = tabId === undefined ? '' : ` ${String(tabId)}`;
  const detailSuffix = title || url ? `: ${title ?? url}` : '';

  if (action === 'open_tab') {
    const verb = source.action === 'reuse' ? 'Reused' : 'Opened';
    return `${verb} browser tab${tabSuffix}${detailSuffix}.`;
  }
  if (action === 'switch_tab') {
    return `Switched to browser tab${tabSuffix}${detailSuffix}.`;
  }
  if (action === 'close_tab') {
    const closedTarget = source.closedTabId ?? source.closedTabIndex;
    const remaining = source.remainingPages;
    return `Closed browser tab${closedTarget === undefined ? '' : ` ${String(closedTarget)}`}${
      remaining === undefined ? '.' : `; ${String(remaining)} tab(s) remain.`
    }`;
  }
  if (action === 'start_recording_actions') {
    return `Started browser action recording${
      source.actionRecordingId ? ` ${String(source.actionRecordingId)}` : ''
    }.`;
  }
  if (action === 'stop_recording_actions') {
    return `Stopped browser action recording${
      source.totalActions === undefined ? '' : ` with ${String(source.totalActions)} action(s)`
    }${source.recordingPath ? `; saved to ${String(source.recordingPath)}` : ''}.`;
  }

  const base = (Array.isArray(result.content) ? result.content : []).find(
    item =>
      isRecord(item) &&
      item.type === 'text' &&
      asNonEmptyString(item.text) &&
      !String(item.text).startsWith('Proof imageAssetUri:')
  )?.text as string | undefined;
  if (!base) {
    return undefined;
  }
  const suffix = formatActionRoutingSuffix(source);
  if (!suffix) {
    return base;
  }
  if (tabId !== undefined && tabId !== null && base.includes(String(tabId))) {
    return base;
  }
  return `${base}${suffix}`;
};

/**
 * Shapes high-frequency browser interactions into stable, action-specific contracts.
 * The tool outcome and target remain available while capture internals, tab inventories,
 * nested provider results, and duplicate frame aliases stay out of the agent payload.
 */
export const shapeBrowserActionResponse = (
  requestedAction: unknown,
  result: CallToolResult,
  args: Record<string, unknown> = {}
): CallToolResult => {
  const action = asNonEmptyString(requestedAction)?.toLowerCase();
  if (!action || !SLIM_BROWSER_ACTIONS.has(action)) {
    return result;
  }

  const originalMeta = isRecord(result._meta) ? result._meta : {};
  const structured = isRecord(result.structuredContent) ? result.structuredContent : {};
  const structuredTarget = isRecord(structured.target) ? structured.target : {};
  const nestedResult = isRecord(originalMeta.result) ? originalMeta.result : {};
  const source = { ...args, ...structured, ...structuredTarget, ...nestedResult, ...originalMeta };
  const missingOpenedTarget =
    action === 'open_tab' && source.tabId === undefined && source.targetTabId === undefined;
  const failed =
    result.isError === true ||
    structured.success === false ||
    nestedResult.success === false ||
    originalMeta.success === false ||
    missingOpenedTarget;
  if (missingOpenedTarget && !source.error) {
    source.error =
      'Browser open outcome lacks an exact tab ID; do not retry or select another tab.';
  }
  const outcome: CallToolResult =
    failed && !result.isError
      ? {
          ...result,
          isError: true,
          content: [
            {
              type: 'text',
              text:
                asNonEmptyString(source.error) ??
                'Browser runtime reported that the action failed.',
            },
          ],
        }
      : result;
  // Some clients render only structuredContent. Keep the actionable failure there
  // even when the underlying tool supplied it only as native text content.
  const errorText = failed
    ? (asNonEmptyString(source.error) ??
      asNonEmptyString(buildActionSummary(action, source, outcome)) ??
      'Browser runtime reported that the action failed.')
    : undefined;
  const proofUri = findScopedProofUri(result, originalMeta);
  const meta: Record<string, unknown> = {
    action,
    success: !failed,
  };
  copyDefined(meta, source, COMMON_META_KEYS);
  copyDefined(meta, source, ACTION_META_KEYS[action] ?? []);
  copyDefined(meta, source, ['elementId', 'stateError']);

  if (action === 'open_tab') {
    meta.tabIndex ??= source.pageIndex;
  }
  if (action === 'close_tab') {
    meta.closedTabId ??= args.tabId;
    meta.remainingPages ??= isRecord(source.result) ? source.result.remainingPages : undefined;
  }
  if (action === 'download_file') {
    meta.downloadStreamId ??= source.streamId;
  }
  if (errorText) meta.error = errorText;
  if (proofUri) {
    meta.imageAssetUri = proofUri;
  }

  const summary = buildActionSummary(action, source, outcome);
  const content: any[] = summary ? [{ type: 'text', text: summary }] : [];
  if (proofUri) {
    content.push({
      type: 'resource_link',
      name: 'Browser proof',
      uri: proofUri,
      description: 'Browser state after the action',
    });
  }

  const target: Record<string, unknown> = {};
  copyDefined(
    target,
    meta,
    COMMON_META_KEYS.filter(key => key !== 'frameError')
  );
  const structuredContent: Record<string, unknown> = {
    action,
    success: !failed,
    ...(errorText ? { error: errorText } : {}),
    ...(Object.keys(target).length > 0 ? { target } : {}),
    ...(proofUri ? { imageAssetUri: proofUri } : {}),
    ...(meta.frameError !== undefined ? { frameError: meta.frameError } : {}),
    ...(source.browserStateAfter !== undefined ? { state: source.browserStateAfter } : {}),
    ...(meta.stateError !== undefined ? { stateError: meta.stateError } : {}),
  };

  return {
    content,
    isError: failed,
    structuredContent,
    _meta: meta,
  };
};
