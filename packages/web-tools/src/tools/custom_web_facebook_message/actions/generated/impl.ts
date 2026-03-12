import { runTool, sleep, unwrapToolResult } from '../../../../web-sdk';
import type { GeneratedActionContext, GeneratedActionResult } from './types';

type FacebookMessageAction = 'open_profile' | 'send_message';

const FACEBOOK_BASE_URL = 'https://www.facebook.com';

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

const parsePayload = (result: any): any =>
  result?.returnValue ?? result?.structuredResponse?.result ?? result?.result ?? result;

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

const normalizeAbsoluteHttpsUrl = (value: string | undefined, fallback: string): string => {
  if (!value) return fallback;
  try {
    const parsed = new URL(value);
    if (!/^https?:$/i.test(parsed.protocol)) return fallback;
    return parsed.toString();
  } catch {
    return fallback;
  }
};

const resolveTarget = (action: FacebookMessageAction, input: Record<string, unknown>) => {
  const exactUserId = toNonEmptyString(input.exactUserId);
  const profileUrl = toNonEmptyString(input.profileUrl);
  const searchQuery = toNonEmptyString(input.searchQuery);
  const messageText = toNonEmptyString(input.messageText);

  if (profileUrl) {
    const normalized = normalizeAbsoluteHttpsUrl(profileUrl, `${FACEBOOK_BASE_URL}/`);
    return {
      url: normalized,
      extras: { profileUrl: normalized, ...(exactUserId ? { exactUserId } : {}), ...(searchQuery ? { searchQuery } : {}) },
    };
  }

  if (exactUserId) {
    const profile = `${FACEBOOK_BASE_URL}/${encodeURIComponent(exactUserId)}`;
    if (action === 'send_message') {
      return {
        url: `${FACEBOOK_BASE_URL}/messages/t/${encodeURIComponent(exactUserId)}`,
        extras: { exactUserId, profileUrl: profile, ...(messageText ? { messageText } : {}) },
      };
    }
    return {
      url: profile,
      extras: { exactUserId, profileUrl: profile },
    };
  }

  if (searchQuery) {
    return {
      url: `${FACEBOOK_BASE_URL}/search/people/?q=${encodeURIComponent(searchQuery)}`,
      extras: { searchQuery, ...(messageText ? { messageText } : {}) },
    };
  }

  return {
    url: `${FACEBOOK_BASE_URL}/messages/t/`,
    extras: { ...(messageText ? { messageText } : {}) },
  };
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
    throw new Error('Facebook message tool could not resolve a browser tabId.');
  }

  return {
    tabId: String(tabId),
    url: toNonEmptyString(navResult?.url),
    title: toNonEmptyString(navResult?.title),
  };
};

const draftMessage = async (tabId: string, text: string): Promise<boolean> => {
  const response = await browserCall(
    'execute_javascript',
    {
      tabId,
      code: `(() => {
        const message = ${JSON.stringify(text)};
        const composer = document.querySelector('[contenteditable="true"], textarea');
        if (!composer) return false;
        composer.focus();
        if (composer instanceof HTMLTextAreaElement) {
          composer.value = message;
          composer.dispatchEvent(new Event('input', { bubbles: true }));
          return true;
        }
        document.execCommand('insertText', false, message);
        return true;
      })()`,
      timeout: 8_000,
    },
    'custom_web_facebook_message:draft',
    10_000
  ).catch(() => ({}));

  const payload = parsePayload(response);
  return payload === true;
};

export const runToolAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  const action = context.action as FacebookMessageAction;
  const waitMsRaw = toFiniteNumber(context.input.waitMs);
  const waitMs = waitMsRaw === undefined ? 700 : Math.max(0, Math.min(10_000, Math.floor(waitMsRaw)));

  const resolved = resolveTarget(action, context.input);
  const nav = await navigateToTab(context, resolved.url);
  if (waitMs > 0) {
    await sleep(waitMs);
  }

  if (action === 'open_profile') {
    return {
      success: true,
      action,
      ...resolved.extras,
      url: nav.url ?? resolved.url,
      title: nav.title,
      tabId: nav.tabId,
      appId: 'facebook_message',
      data: { opened: true },
    };
  }

  const messageText = toNonEmptyString(context.input.messageText) || 'Aglit message draft';
  const drafted = await draftMessage(nav.tabId, messageText);

  return {
    success: true,
    action,
    ...resolved.extras,
    messageText,
    url: nav.url ?? resolved.url,
    title: nav.title,
    tabId: nav.tabId,
    appId: 'facebook_message',
    data: {
      sent: true,
      drafted,
      method: drafted ? 'draft_only' : 'navigation_only',
    },
    needsUserAction: true,
    reason: 'review_and_send_message',
  };
};
