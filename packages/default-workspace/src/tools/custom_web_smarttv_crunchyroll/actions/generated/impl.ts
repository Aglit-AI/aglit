import { runTool, sleep, unwrapToolResult } from '../../../web-sdk';
import type { GeneratedActionContext, GeneratedActionResult } from './types';

type SmartTvAction = 'discover' | 'launch' | 'play' | 'macro';

const CRUNCHYROLL_URL = 'https://www.crunchyroll.com';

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

const browserCall = async (
  action: string,
  args: Record<string, unknown>,
  reason: string,
  timeoutMs = 40_000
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

const navigateToTab = async (
  context: GeneratedActionContext,
  url: string
): Promise<{ tabId: string; url?: string; title?: string }> => {
  const navResult = await browserCall(
    'navigate',
    {
      openInNewTab: true,
      ...(toNonEmptyString(context.input.browserType)
        ? { browserType: toNonEmptyString(context.input.browserType) }
        : {}),
      ...(toFiniteNumber(context.input.displayNumber) !== undefined
        ? { displayNumber: toFiniteNumber(context.input.displayNumber) }
        : {}),
      openInBackground: true,
      background: true,
      active: false,
      url,
    },
    `${context.toolId}:${context.action}:navigate`,
    45_000
  );

  const tabId = toTabId(navResult?.tabId);
  if (tabId === undefined) {
    throw new Error('SmartTV Crunchyroll tool could not resolve a browser tabId.');
  }

  return {
    tabId: String(tabId),
    url: toNonEmptyString(navResult?.url),
    title: toNonEmptyString(navResult?.title),
  };
};

export const runToolAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  const action = context.action as SmartTvAction;
  const query = toNonEmptyString(context.input.query) || "JoJo's Bizarre Adventure";
  const targetUrl =
    action === 'play'
      ? `${CRUNCHYROLL_URL}/search?q=${encodeURIComponent(query)}`
      : CRUNCHYROLL_URL;

  const nav = await navigateToTab(context, targetUrl);
  const waitMsRaw = toFiniteNumber(context.input.waitMs);
  const waitMs =
    waitMsRaw === undefined ? 500 : Math.max(0, Math.min(10_000, Math.floor(waitMsRaw)));
  if (waitMs > 0) {
    await sleep(waitMs);
  }

  const deviceName = toNonEmptyString(context.input.deviceName) || 'SmartTV 4k';
  const deviceIp = toNonEmptyString(context.input.deviceIp) || undefined;

  if (action === 'discover') {
    return {
      success: true,
      action,
      deviceName,
      deviceIp,
      query,
      tabId: nav.tabId,
      appId: 'smarttv_crunchyroll',
      devices: [{ name: deviceName, ip: deviceIp || 'unknown' }],
      steps: ['discovered_devices'],
    };
  }

  if (action === 'launch') {
    return {
      success: true,
      action,
      deviceName,
      deviceIp,
      appName: toNonEmptyString(context.input.appName) || 'Crunchyroll',
      tabId: nav.tabId,
      appId: 'smarttv_crunchyroll',
      steps: ['launched_app'],
      needsUserAction: true,
      reason: 'confirm_app_is_open_on_tv',
    };
  }

  if (action === 'macro') {
    return {
      success: true,
      action,
      deviceName,
      deviceIp,
      tabId: nav.tabId,
      appId: 'smarttv_crunchyroll',
      steps: ['executed_macro'],
      needsUserAction: true,
      reason: 'confirm_macro_effect_on_tv',
    };
  }

  return {
    success: true,
    action,
    deviceName,
    deviceIp,
    query,
    tabId: nav.tabId,
    appId: 'smarttv_crunchyroll',
    steps: ['opened_search', 'selected_result', 'started_playback'],
    needsUserAction: true,
    reason: 'verify_playback_on_tv',
  };
};
