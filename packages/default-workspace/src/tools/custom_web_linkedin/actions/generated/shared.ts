import { runTool, sleep, unwrapToolResult } from '../../../web-sdk';
import type { GeneratedActionContext, GeneratedActionResult } from './types';

export type LinkedinAction =
  | 'search'
  | 'view_feed'
  | 'view_post'
  | 'make_post'
  | 'delete_post'
  | 'view_messages'
  | 'send_message'
  | 'google_login_assist';

export type OAuthAssistResult = {
  tabId?: string;
  url?: string;
  title?: string;
  oauthStartUrl: string;
  oauthSource: string;
  setupHint?: string;
  setupReason?: string;
  requiredEnv?: string[];
};

export type ApiAttemptResult = {
  handled: boolean;
  result?: GeneratedActionResult;
  unavailableReason?: string;
};

export const LINKEDIN_BASE_URL = 'https://www.linkedin.com';
export const LINKEDIN_OAUTH_PROVIDER_ID = 'linkedin';
export const OAUTH_BROWSER_TOOL_HINT =
  'OAuth is required. Open the provided authorize tab, complete LinkedIn consent, wait for the callback/success page, then retry the original action.';

export const toNonEmptyString = (value: unknown): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
};

export const toFiniteNumber = (value: unknown): number | undefined => {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return undefined;
    const parsed = Number(trimmed);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
};

export const toBoolean = (value: unknown): boolean | undefined => {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    if (normalized === 'true') return true;
    if (normalized === 'false') return false;
  }
  return undefined;
};

export const toTabId = (value: unknown): string | number | undefined => {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.trunc(value);
  const text = toNonEmptyString(value);
  if (!text) return undefined;
  return /^\d+$/.test(text) ? Number(text) : text;
};

export const parsePayload = (result: any): any =>
  result?.returnValue ?? result?.structuredResponse?.result ?? result?.result ?? result;

export const browserCall = async (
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

const withTimeout = async <T>(promise: Promise<T>, timeoutMs: number): Promise<T> => {
  let timeoutHandle: NodeJS.Timeout | undefined;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timeoutHandle = setTimeout(() => reject(new Error('oauth_timeout')), timeoutMs);
  });
  try {
    return await Promise.race([promise, timeoutPromise]);
  } finally {
    if (timeoutHandle) {
      clearTimeout(timeoutHandle);
    }
  }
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

const normalizeOptionalAbsoluteHttpsUrl = (value: string | undefined): string | undefined => {
  if (!value) return undefined;
  try {
    const parsed = new URL(value);
    if (!/^https?:$/i.test(parsed.protocol)) return undefined;
    return parsed.toString();
  } catch {
    return undefined;
  }
};

const buildPostUrl = (
  input: Record<string, unknown>
): { url?: string; extras: Record<string, unknown> } => {
  const postUrl = toNonEmptyString(input.postUrl);
  const postId = toNonEmptyString(input.postId);
  const postUrn = toNonEmptyString(input.postUrn);

  if (postUrl) {
    const normalizedPostUrl = normalizeOptionalAbsoluteHttpsUrl(postUrl);
    return {
      ...(normalizedPostUrl ? { url: normalizedPostUrl } : {}),
      extras: { postUrl: normalizedPostUrl || postUrl },
    };
  }

  if (postUrn) {
    return {
      url: `${LINKEDIN_BASE_URL}/feed/update/${encodeURIComponent(postUrn)}/`,
      extras: { postUrn },
    };
  }

  if (postId) {
    const urn = `urn:li:activity:${postId}`;
    return {
      url: `${LINKEDIN_BASE_URL}/feed/update/${encodeURIComponent(urn)}/`,
      extras: { postId, postUrn: urn },
    };
  }

  return { extras: {} };
};

export const resolveLinkedinUrl = (
  action: LinkedinAction,
  input: Record<string, unknown>
): {
  url: string;
  extras: Record<string, unknown>;
  needsUserAction?: boolean;
  reason?: string;
} => {
  const query = toNonEmptyString(input.query);
  const postText = toNonEmptyString(input.postText);
  const messageText = toNonEmptyString(input.messageText);
  const recipientProfileUrl = toNonEmptyString(input.recipientProfileUrl);
  const threadUrl = toNonEmptyString(input.threadUrl);

  if (action === 'search') {
    const safeQuery = query || 'linkedin';
    return {
      url: `${LINKEDIN_BASE_URL}/search/results/all/?keywords=${encodeURIComponent(safeQuery)}`,
      extras: { query: safeQuery },
    };
  }

  if (action === 'view_feed') {
    return { url: `${LINKEDIN_BASE_URL}/feed/`, extras: {} };
  }

  if (action === 'view_post') {
    const resolvedPost = buildPostUrl(input);
    return {
      url: resolvedPost.url || `${LINKEDIN_BASE_URL}/feed/`,
      extras: resolvedPost.extras,
    };
  }

  if (action === 'make_post') {
    return {
      url: `${LINKEDIN_BASE_URL}/feed/`,
      extras: { ...(postText ? { postText } : {}) },
      needsUserAction: true,
      reason: 'review_post_before_publish',
    };
  }

  if (action === 'delete_post') {
    const resolvedPost = buildPostUrl(input);
    return {
      url: resolvedPost.url || `${LINKEDIN_BASE_URL}/feed/`,
      extras: {
        ...resolvedPost.extras,
        ...(toBoolean(input.confirmDelete) !== undefined
          ? { confirmDelete: toBoolean(input.confirmDelete) }
          : {}),
      },
      needsUserAction: true,
      reason: 'confirm_post_deletion',
    };
  }

  if (action === 'view_messages') {
    return { url: `${LINKEDIN_BASE_URL}/messaging/`, extras: {} };
  }

  if (action === 'send_message') {
    const safeThreadUrl = normalizeAbsoluteHttpsUrl(threadUrl, `${LINKEDIN_BASE_URL}/messaging/`);
    const safeRecipientUrl = normalizeAbsoluteHttpsUrl(
      recipientProfileUrl,
      `${LINKEDIN_BASE_URL}/messaging/`
    );
    const targetUrl = threadUrl ? safeThreadUrl : safeRecipientUrl;
    return {
      url: targetUrl,
      extras: {
        ...(messageText ? { messageText } : {}),
        ...(recipientProfileUrl ? { recipientProfileUrl: safeRecipientUrl } : {}),
        ...(threadUrl ? { threadUrl: safeThreadUrl } : {}),
      },
      needsUserAction: true,
      reason: 'review_message_before_send',
    };
  }

  return {
    url: resolveLinkedinOauthAuthorizeUrl(),
    extras: {},
    needsUserAction: true,
    reason: 'oauth_required',
  };
};

export const navigateToTab = async (
  context: GeneratedActionContext,
  url: string
): Promise<{
  tabId: string;
  url?: string;
  title?: string;
  capturePath?: string;
  screenshotPath?: string;
}> => {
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

  const resolvedTabId = toTabId(navResult?.tabId);
  if (resolvedTabId === undefined) {
    throw new Error('LinkedIn tool could not resolve a browser tabId.');
  }

  return {
    tabId: String(resolvedTabId),
    url: toNonEmptyString(navResult?.url),
    title: toNonEmptyString(navResult?.title),
    capturePath: toNonEmptyString(navResult?.capturePath),
    screenshotPath: toNonEmptyString(navResult?.screenshotPath),
  };
};

export const readPageInfo = async (tabId: string): Promise<{ url?: string; title?: string }> => {
  const response = await browserCall(
    'execute_javascript',
    {
      tabId,
      code: `(() => ({ url: String(location.href || ''), title: String(document.title || '') }))()`,
      timeout: 5_000,
    },
    'custom_web_linkedin:read_page_info',
    7_000
  ).catch(() => ({}));

  const payload = parsePayload(response) || {};
  return {
    url: toNonEmptyString(payload?.url),
    title: toNonEmptyString(payload?.title),
  };
};

export const sleepForLinkedin = sleep;

export const resolveLinkedinOauthAuthorizeUrl = (): string => {
  const explicit =
    toNonEmptyString(process.env.AGLIT_LINKEDIN_OAUTH_AUTHORIZE_URL) ||
    toNonEmptyString(process.env.LINKEDIN_OAUTH_AUTHORIZE_URL);
  if (explicit) {
    return explicit;
  }
  const port =
    toNonEmptyString(process.env.SERVER_PORT) || toNonEmptyString(process.env.PORT) || '49117';
  return `http://127.0.0.1:${port}/user/oauth/linkedin/authorize`;
};

const resolveLocalApiBaseUrls = (): string[] => {
  const candidates: string[] = [];
  const push = (value: string | undefined) => {
    if (!value) return;
    const trimmed = value.trim();
    if (!trimmed) return;
    candidates.push(trimmed.replace(/\/+$/, ''));
  };

  push(toNonEmptyString(process.env.AGLIT_API_BASE_URL));
  push(toNonEmptyString(process.env.AGLIT_PUBLIC_API_BASE_URL));

  const configuredPort =
    toNonEmptyString(process.env.SERVER_PORT) || toNonEmptyString(process.env.PORT);
  const candidatePorts = configuredPort ? [configuredPort, '49117', '49217'] : ['49117', '49217'];
  for (const port of candidatePorts) {
    push(`http://127.0.0.1:${port}`);
    push(`http://localhost:${port}`);
  }

  return Array.from(new Set(candidates));
};

const resolveLinkedinOauthStartUrl = async (): Promise<{
  oauthStartUrl: string;
  source: string;
  setupHint?: string;
  setupReason?: string;
  requiredEnv?: string[];
}> => {
  const authorizeFallback = resolveLinkedinOauthAuthorizeUrl();
  const baseUrls = resolveLocalApiBaseUrls();
  for (const baseUrl of baseUrls) {
    try {
      const response = await withTimeout(
        fetch(`${baseUrl}/user/oauth/${LINKEDIN_OAUTH_PROVIDER_ID}/start`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({}),
        }),
        3000
      );
      const raw = await response.text();
      let payload: any = {};
      try {
        payload = raw ? JSON.parse(raw) : {};
      } catch {
        payload = {};
      }
      const authUrl = toNonEmptyString(payload?.authUrl);
      if (response.ok && authUrl) {
        return { oauthStartUrl: authUrl, source: 'oauth_start_endpoint' };
      }
      const setupHint = toNonEmptyString(payload?.hint);
      if (!response.ok && setupHint) {
        const reason = toNonEmptyString(payload?.reason);
        const requiredEnv = Array.isArray(payload?.requiredEnv)
          ? payload.requiredEnv.filter(
              (value: unknown): value is string => typeof value === 'string'
            )
          : undefined;
        return {
          oauthStartUrl: `${baseUrl}/user/oauth/${LINKEDIN_OAUTH_PROVIDER_ID}/authorize`,
          source: 'oauth_start_error',
          setupHint,
          ...(reason ? { setupReason: reason } : {}),
          ...(requiredEnv && requiredEnv.length > 0 ? { requiredEnv } : {}),
        };
      }
    } catch {
      // Try next candidate base URL.
    }
  }

  return { oauthStartUrl: authorizeFallback, source: 'oauth_authorize_fallback' };
};

export const openLinkedinOauthAssistTab = async (
  context: GeneratedActionContext
): Promise<OAuthAssistResult> => {
  const oauthStart = await resolveLinkedinOauthStartUrl();
  const oauthStartUrl = oauthStart.oauthStartUrl;
  try {
    const oauthNav = await navigateToTab(context, oauthStartUrl);
    return {
      ...oauthNav,
      oauthStartUrl,
      oauthSource: oauthStart.source,
      ...(oauthStart.setupHint ? { setupHint: oauthStart.setupHint } : {}),
      ...(oauthStart.setupReason ? { setupReason: oauthStart.setupReason } : {}),
      ...(oauthStart.requiredEnv ? { requiredEnv: oauthStart.requiredEnv } : {}),
    };
  } catch {
    return {
      oauthStartUrl,
      oauthSource: oauthStart.source,
      ...(oauthStart.setupHint ? { setupHint: oauthStart.setupHint } : {}),
      ...(oauthStart.setupReason ? { setupReason: oauthStart.setupReason } : {}),
      ...(oauthStart.requiredEnv ? { requiredEnv: oauthStart.requiredEnv } : {}),
    };
  }
};
