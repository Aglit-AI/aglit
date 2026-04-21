import { runTool, sleep, unwrapToolResult } from '../../../web-sdk';
import type { GeneratedActionContext, GeneratedActionResult } from './types';

const APP_ID = 'claude';
const DEFAULT_CONTINUE_URL = 'https://claude.ai/';

const toNonEmptyString = (value: unknown): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
};

const toTabId = (value: unknown): string | number | undefined => {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.trunc(value);
  const text = toNonEmptyString(value);
  if (!text) return undefined;
  return /^\d+$/.test(text) ? Number(text) : undefined;
};

const toWindowId = (value: unknown): string | undefined => {
  if (typeof value === 'number' && Number.isFinite(value)) return String(Math.trunc(value));
  return toNonEmptyString(value);
};

const normalizeContinueUrl = (value: unknown): string => {
  const text = toNonEmptyString(value) || DEFAULT_CONTINUE_URL;
  if (/^https?:\/\//i.test(text)) return text;
  return DEFAULT_CONTINUE_URL;
};

type Target = { tabId?: string | number; windowId?: string };

const toTargetArgs = (target: Target): Record<string, unknown> => {
  if (target.tabId !== undefined) return { tabId: target.tabId };
  if (target.windowId) return { windowId: target.windowId };
  return {};
};

const browserCall = async (
  action: string,
  args: Record<string, unknown>,
  reason: string,
  timeoutMs = 30_000
): Promise<Record<string, unknown>> => {
  const response = await runTool({
    toolName: 'p1_browser',
    args: { action, ...args },
    reason,
    timeoutMs,
    hiddenFromConversation: true,
  });
  return (unwrapToolResult(response) || {}) as Record<string, unknown>;
};

const extractTarget = (payload: Record<string, unknown>, fallback: Target): Target => {
  const tabId =
    toTabId(payload.targetTabId ?? payload.tabId ?? payload.tab ?? payload.targetTab) ??
    fallback.tabId;
  const windowId =
    toWindowId(
      payload.targetWindowId ?? payload.windowId ?? payload.window ?? payload.targetWindow
    ) ?? fallback.windowId;
  return { tabId, windowId };
};

const targetToResult = (
  target: Target
): Pick<GeneratedActionResult, 'tabId' | 'windowId' | 'appId'> => ({
  tabId: target.tabId !== undefined ? String(target.tabId) : '',
  windowId: target.windowId || '',
  appId: APP_ID,
});

export const runGoogleLoginAssistAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  const continueUrl = normalizeContinueUrl(context.input.continueUrl);
  const chooserUrl = `https://accounts.google.com/AccountChooser?continue=${encodeURIComponent(continueUrl)}`;

  let target: Target = {
    tabId: toTabId(context.input.tabId),
    windowId: toWindowId(context.input.windowId),
  };
  if (target.tabId === undefined) target.windowId = undefined;

  const nav = await browserCall(
    'navigate',
    {
      ...toTargetArgs(target),
      url: chooserUrl,
      openInBackground: true,
      background: true,
      active: false,
    },
    `${context.toolId}:${context.action}: navigate`
  );

  target = extractTarget(nav, target);
  await sleep(600);

  return {
    success: true,
    response: 'Opened Google account chooser for Claude. Continue login in this tab.',
    needsUserAction: true,
    reason: 'oauth_required',
    attachments: [],
    ...(toNonEmptyString(nav.url) ? { url: nav.url } : { url: chooserUrl }),
    ...(toNonEmptyString(nav.title) ? { title: nav.title } : {}),
    ...targetToResult(target),
  };
};
