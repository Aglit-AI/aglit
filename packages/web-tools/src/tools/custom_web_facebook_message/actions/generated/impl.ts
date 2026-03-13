import { runTool, sleep, unwrapToolResult } from '../../../../web-sdk';
import type { GeneratedActionContext, GeneratedActionResult } from './types';

type FacebookMessageAction = 'check_login' | 'meta_login_assist' | 'open_profile' | 'send_message';

const FACEBOOK_BASE_URL = 'https://www.facebook.com';
const FACEBOOK_LOGIN_URL = 'https://www.facebook.com/login/';
const META_OAUTH_PROVIDER_ID = 'facebook';
const OAUTH_BROWSER_TOOL_HINT =
  'OAuth is required. Use p1_browser on this tab to complete login/consent: inspect page, fill credentials if prompted, click Continue/Allow, wait for callback/success, then retry the original action.';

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

const resolveFacebookOauthAuthorizeUrl = (): string => {
  const explicit =
    toNonEmptyString(process.env.AGLIT_FACEBOOK_OAUTH_AUTHORIZE_URL) ||
    toNonEmptyString(process.env.FACEBOOK_OAUTH_AUTHORIZE_URL) ||
    toNonEmptyString(process.env.AGLIT_META_OAUTH_AUTHORIZE_URL);
  if (explicit) {
    return explicit;
  }
  const port =
    toNonEmptyString(process.env.SERVER_PORT) || toNonEmptyString(process.env.PORT) || '49117';
  return `http://127.0.0.1:${port}/user/oauth/facebook/authorize`;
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

  const configuredPort = toNonEmptyString(process.env.SERVER_PORT) || toNonEmptyString(process.env.PORT);
  const candidatePorts = configuredPort ? [configuredPort, '49117', '49217'] : ['49117', '49217'];
  for (const port of candidatePorts) {
    push(`http://127.0.0.1:${port}`);
    push(`http://localhost:${port}`);
  }

  return Array.from(new Set(candidates));
};

const resolveFacebookOauthStartUrl = async (): Promise<{
  oauthStartUrl: string;
  source: string;
  setupHint?: string;
  setupReason?: string;
  requiredEnv?: string[];
}> => {
  const authorizeFallback = resolveFacebookOauthAuthorizeUrl();
  const baseUrls = resolveLocalApiBaseUrls();
  for (const baseUrl of baseUrls) {
    try {
      const response = await withTimeout(
        fetch(`${baseUrl}/user/oauth/${META_OAUTH_PROVIDER_ID}/start`, {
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
          ? payload.requiredEnv.filter((value: unknown): value is string => typeof value === 'string')
          : undefined;
        const authorizeUrl = `${baseUrl}/user/oauth/${META_OAUTH_PROVIDER_ID}/authorize`;
        return {
          oauthStartUrl: authorizeUrl,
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

const toBoolean = (value: unknown): boolean | undefined => {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    if (normalized === 'true') return true;
    if (normalized === 'false') return false;
  }
  return undefined;
};

const resolvePreferGraph = (input: Record<string, unknown>): boolean =>
  toBoolean(input.preferGraph) ?? true;

const resolveAllowBrowserFallback = (input: Record<string, unknown>): boolean =>
  toBoolean(input.allowBrowserFallback) ?? true;

const resolveGraphVersion = (input: Record<string, unknown>): string =>
  toNonEmptyString(input.graphVersion) || 'v22.0';

const resolveGraphToken = (input: Record<string, unknown>): string | undefined =>
  toNonEmptyString(input.graphAccessToken) ||
  toNonEmptyString(process.env.FACEBOOK_GRAPH_ACCESS_TOKEN) ||
  toNonEmptyString(process.env.META_GRAPH_ACCESS_TOKEN);

const resolveGraphPageId = (input: Record<string, unknown>): string | undefined =>
  toNonEmptyString(input.graphPageId) || toNonEmptyString(process.env.FACEBOOK_GRAPH_PAGE_ID);

const sanitizeGraphError = (error: unknown): string => {
  const message = error instanceof Error ? error.message : String(error || 'unknown_error');
  return message.replace(/access_token=[^&\s]+/gi, 'access_token=[redacted]');
};

const graphRequest = async (
  token: string,
  version: string,
  path: string,
  body: Record<string, unknown>
): Promise<any> => {
  const query = new URLSearchParams();
  query.set('access_token', token);
  const url = `https://graph.facebook.com/${version}/${path.replace(/^\//, '')}?${query.toString()}`;
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const raw = await response.text();
  let payload: any = {};
  try {
    payload = raw ? JSON.parse(raw) : {};
  } catch {
    payload = { raw };
  }
  if (!response.ok || payload?.error) {
    const graphMessage =
      toNonEmptyString(payload?.error?.message) ||
      toNonEmptyString(payload?.message) ||
      `Graph request failed (${response.status})`;
    throw new Error(graphMessage);
  }
  return payload;
};

const graphGet = async (
  token: string,
  version: string,
  path: string,
  query: Record<string, string | number | boolean | undefined>
): Promise<any> => {
  const params = new URLSearchParams();
  params.set('access_token', token);
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined) continue;
    params.set(key, String(value));
  }
  const url = `https://graph.facebook.com/${version}/${path.replace(/^\//, '')}?${params.toString()}`;
  const response = await fetch(url, { method: 'GET' });
  const raw = await response.text();
  let payload: any = {};
  try {
    payload = raw ? JSON.parse(raw) : {};
  } catch {
    payload = { raw };
  }
  if (!response.ok || payload?.error) {
    const graphMessage =
      toNonEmptyString(payload?.error?.message) ||
      toNonEmptyString(payload?.message) ||
      `Graph request failed (${response.status})`;
    throw new Error(graphMessage);
  }
  return payload;
};

const normalizeLookup = (value: string): string =>
  value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

const resolveRecipientIdFromPageConversations = async (
  token: string,
  version: string,
  pageId: string,
  lookupRaw: string
): Promise<string | undefined> => {
  const lookup = normalizeLookup(lookupRaw);
  const lookupCompact = lookup.replace(/\s+/g, '');
  if (!lookup) return undefined;

  const conversations = await graphGet(token, version, `${pageId}/conversations`, {
    fields: 'participants.limit(10){id,name},updated_time',
    limit: 100,
  });

  const items = Array.isArray(conversations?.data) ? conversations.data : [];
  for (const conversation of items) {
    const participants = Array.isArray(conversation?.participants?.data)
      ? conversation.participants.data
      : [];
    for (const participant of participants) {
      const participantId = toNonEmptyString(participant?.id);
      if (!participantId || participantId === pageId) continue;
      const participantName = toNonEmptyString(participant?.name) || '';
      const normalizedName = normalizeLookup(participantName);
      const normalizedCompact = normalizedName.replace(/\s+/g, '');
      if (!normalizedName) continue;
      if (
        normalizedName === lookup ||
        normalizedName.includes(lookup) ||
        lookup.includes(normalizedName) ||
        normalizedCompact === lookupCompact
      ) {
        return participantId;
      }
    }
  }

  return undefined;
};

type FacebookAuthProbe = {
  currentUrl?: string;
  credentialInputsVisible: boolean;
  authPromptVisible: boolean;
  loginUrlDetected: boolean;
  blocked: boolean;
};

const probeFacebookAuthState = async (tabId: string): Promise<FacebookAuthProbe> => {
  const response = await browserCall(
    'execute_javascript',
    {
      tabId,
      code: `(() => {
        const href = String(location.href || '');
        const bodyText = String(document.body?.innerText || '').toLowerCase();
        const credentialInputsVisible = Boolean(
          document.querySelector(
            'input[type="password"], input[name="pass"], input[name="email"], input[type="email"], input[autocomplete="username"]'
          )
        );
        const authPromptVisible =
          /\\blog in\\b|\\blogin\\b|\\bsign in\\b|create new account|forgot password|join facebook|continue as/i.test(
            bodyText
          );
        const loginUrlDetected = /facebook\\.com\\/(login|checkpoint|recover)/i.test(href);
        const blocked =
          /temporarily blocked|account restricted|security check|checkpoint|confirm your identity/i.test(
            bodyText
          ) || /facebook\\.com\\/checkpoint/i.test(href);
        return {
          currentUrl: href,
          credentialInputsVisible,
          authPromptVisible,
          loginUrlDetected,
          blocked,
        };
      })()`,
      timeout: 10_000,
    },
    'custom_web_facebook_message:probe_auth',
    12_000
  ).catch(() => ({}));

  const payload = parsePayload(response);
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return {
      credentialInputsVisible: false,
      authPromptVisible: false,
      loginUrlDetected: false,
      blocked: false,
    };
  }
  const record = payload as Record<string, unknown>;
  return {
    currentUrl: toNonEmptyString(record.currentUrl),
    credentialInputsVisible: record.credentialInputsVisible === true,
    authPromptVisible: record.authPromptVisible === true,
    loginUrlDetected: record.loginUrlDetected === true,
    blocked: record.blocked === true,
  };
};

const isFacebookAuthenticated = (probe: FacebookAuthProbe): boolean =>
  !probe.blocked &&
  !probe.loginUrlDetected &&
  !probe.credentialInputsVisible &&
  !probe.authPromptVisible;

const buildAuthRequiredResult = (
  action: string,
  tabId: string,
  probe: FacebookAuthProbe
): GeneratedActionResult => ({
  success: false,
  action,
  tabId,
  appId: 'facebook_message',
  url: resolveFacebookOauthAuthorizeUrl(),
  error: `not_logged_in_or_blocked login_url=${FACEBOOK_LOGIN_URL} oauth_start_url=${resolveFacebookOauthAuthorizeUrl()} credential_inputs_visible=${probe.credentialInputsVisible} auth_prompt_visible=${probe.authPromptVisible}`,
  needsUserAction: true,
  reason: 'oauth_required',
  ready: false,
  data: {
    oauth_start_url: resolveFacebookOauthAuthorizeUrl(),
    login_url: FACEBOOK_LOGIN_URL,
    oauth_tool_hint: OAUTH_BROWSER_TOOL_HINT,
    credential_inputs_visible: probe.credentialInputsVisible,
    auth_prompt_visible: probe.authPromptVisible,
    blocked: probe.blocked,
    current_url: probe.currentUrl,
  },
});

const resolveTarget = (action: FacebookMessageAction, input: Record<string, unknown>) => {
  const exactUserId = toNonEmptyString(input.exactUserId);
  const profileUrl = toNonEmptyString(input.profileUrl);
  const searchQuery = toNonEmptyString(input.searchQuery);
  const messageText = toNonEmptyString(input.messageText);

  if (action === 'check_login') {
    return { url: `${FACEBOOK_BASE_URL}/`, extras: {} };
  }
  if (action === 'meta_login_assist') {
    return { url: resolveFacebookOauthAuthorizeUrl(), extras: {} };
  }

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

const openFacebookOauthAssistTab = async (
  context: GeneratedActionContext
): Promise<{
  tabId?: string;
  url?: string;
  title?: string;
  oauthStartUrl: string;
  oauthSource: string;
  setupHint?: string;
  setupReason?: string;
  requiredEnv?: string[];
}> => {
  const oauthStart = await resolveFacebookOauthStartUrl();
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
    try {
      const loginNav = await navigateToTab(context, FACEBOOK_LOGIN_URL);
      return {
        ...loginNav,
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
  }
};

const buildGraphOauthRequiredResult = async (
  context: GeneratedActionContext,
  action: FacebookMessageAction,
  unavailableReason: string
): Promise<GeneratedActionResult> => {
  const oauthAssist = await openFacebookOauthAssistTab(context);
  return {
    success: false,
    action,
    appId: 'facebook_message',
    ...(oauthAssist.url ? { url: oauthAssist.url } : {}),
    ...(oauthAssist.title ? { title: oauthAssist.title } : {}),
    ...(oauthAssist.tabId ? { tabId: oauthAssist.tabId } : {}),
    error: `graph_unavailable:${unavailableReason}`,
    needsUserAction: true,
    reason: 'oauth_required',
    ready: false,
    data: {
      graph_unavailable_reason: unavailableReason,
      oauth_start_url: oauthAssist.oauthStartUrl,
      oauth_source: oauthAssist.oauthSource,
      login_url: FACEBOOK_LOGIN_URL,
      oauth_tool_hint: OAUTH_BROWSER_TOOL_HINT,
      ...(oauthAssist.setupHint ? { oauth_setup_hint: oauthAssist.setupHint } : {}),
      ...(oauthAssist.setupReason ? { oauth_setup_reason: oauthAssist.setupReason } : {}),
      ...(oauthAssist.requiredEnv ? { oauth_required_env: oauthAssist.requiredEnv } : {}),
    },
  };
};

export const runToolAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  const action = context.action as FacebookMessageAction;
  const waitMsRaw = toFiniteNumber(context.input.waitMs);
  const waitMs = waitMsRaw === undefined ? 700 : Math.max(0, Math.min(10_000, Math.floor(waitMsRaw)));

  if (action === 'meta_login_assist') {
    const oauthAssist = await openFacebookOauthAssistTab(context);
    return {
      success: true,
      action,
      url: oauthAssist.url ?? oauthAssist.oauthStartUrl,
      title: oauthAssist.title,
      tabId: oauthAssist.tabId,
      appId: 'facebook_message',
      needsUserAction: true,
      reason: 'oauth_required',
      ready: false,
      data: {
        oauth_start_url: oauthAssist.oauthStartUrl,
        oauth_source: oauthAssist.oauthSource,
        login_url: FACEBOOK_LOGIN_URL,
        oauth_tool_hint: OAUTH_BROWSER_TOOL_HINT,
        ...(oauthAssist.setupHint ? { oauth_setup_hint: oauthAssist.setupHint } : {}),
        ...(oauthAssist.setupReason ? { oauth_setup_reason: oauthAssist.setupReason } : {}),
        ...(oauthAssist.requiredEnv ? { oauth_required_env: oauthAssist.requiredEnv } : {}),
      },
    };
  }

  if (action === 'send_message' && resolvePreferGraph(context.input)) {
    const token = resolveGraphToken(context.input);
    let recipientId =
      toNonEmptyString(context.input.recipientId) || toNonEmptyString(context.input.graphRecipientId);
    const messageText = toNonEmptyString(context.input.messageText) || 'Hello from Aglit';
    let graphUnavailableReason = '';

    if (!recipientId && token) {
      const lookup =
        toNonEmptyString(context.input.searchQuery) ||
        toNonEmptyString(context.input.exactUserId) ||
        toNonEmptyString(context.input.recipientName);
      const pageId = resolveGraphPageId(context.input);
      if (lookup && pageId) {
        try {
          recipientId = await resolveRecipientIdFromPageConversations(
            token,
            resolveGraphVersion(context.input),
            pageId,
            lookup
          );
          if (!recipientId) {
            graphUnavailableReason = 'graph_recipient_not_found_in_page_conversations';
          }
        } catch (error) {
          graphUnavailableReason = `graph_conversation_lookup_failed:${sanitizeGraphError(error)}`;
        }
      } else if (!pageId && lookup) {
        graphUnavailableReason = 'graph_page_id_missing_for_recipient_resolution';
      }
    }

    if (token && recipientId) {
      try {
        const sent = await graphRequest(token, resolveGraphVersion(context.input), 'me/messages', {
          recipient: { id: recipientId },
          messaging_type: 'RESPONSE',
          message: { text: messageText },
        });
        return {
          success: true,
          action,
          messageText,
          appId: 'facebook_message',
          data: {
            source: 'graph',
            recipientId,
            sent: true,
            messageId: toNonEmptyString(sent?.message_id),
            recipientGraphId: toNonEmptyString(sent?.recipient_id),
          },
        };
      } catch (error) {
        graphUnavailableReason = `graph_send_failed:${sanitizeGraphError(error)}`;
        if (!resolveAllowBrowserFallback(context.input)) {
          return await buildGraphOauthRequiredResult(context, action, graphUnavailableReason);
        }
      }
    } else if (!resolveAllowBrowserFallback(context.input)) {
      return await buildGraphOauthRequiredResult(
        context,
        action,
        graphUnavailableReason || 'graph_access_token_or_recipient_id_missing'
      );
    }
  }

  const resolved = resolveTarget(action, context.input);
  const nav = await navigateToTab(context, resolved.url);
  if (waitMs > 0) {
    await sleep(waitMs);
  }

  const authProbe = await probeFacebookAuthState(nav.tabId);
  const authenticated = isFacebookAuthenticated(authProbe);
  if (action === 'check_login') {
    if (!authenticated) {
      return buildAuthRequiredResult(action, nav.tabId, authProbe);
    }
    return {
      success: true,
      action,
      url: nav.url ?? resolved.url,
      title: nav.title,
      tabId: nav.tabId,
      appId: 'facebook_message',
      ready: true,
      data: {
        authenticated: true,
        current_url: authProbe.currentUrl || nav.url || resolved.url,
      },
    };
  }

  if (!authenticated) {
    return buildAuthRequiredResult(action, nav.tabId, authProbe);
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
      source: 'browser_fallback',
      sent: true,
      drafted,
      method: drafted ? 'draft_only' : 'navigation_only',
    },
    needsUserAction: true,
    reason: 'review_and_send_message',
  };
};
