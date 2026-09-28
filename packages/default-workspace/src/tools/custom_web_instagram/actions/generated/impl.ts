import { runTool, sleep, unwrapToolResult } from '../../../web-sdk';
import type { GeneratedActionContext, GeneratedActionResult } from './types';

type InstagramAction =
  | 'open'
  | 'check_login'
  | 'meta_login_assist'
  | 'list_posts'
  | 'create_post'
  | 'send_message';

const INSTAGRAM_BASE_URL = 'https://www.instagram.com';
const INSTAGRAM_LOGIN_URL = 'https://www.instagram.com/accounts/login/';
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

const toBoolean = (value: unknown): boolean | undefined => {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    if (normalized === 'true') return true;
    if (normalized === 'false') return false;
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

const resolveMetaOauthAuthorizeUrl = (): string => {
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

  const configuredPort =
    toNonEmptyString(process.env.SERVER_PORT) || toNonEmptyString(process.env.PORT);
  const candidatePorts = configuredPort ? [configuredPort, '49117', '49217'] : ['49117', '49217'];
  for (const port of candidatePorts) {
    push(`http://127.0.0.1:${port}`);
    push(`http://localhost:${port}`);
  }

  return Array.from(new Set(candidates));
};

const resolveMetaOauthStartUrl = async (): Promise<{
  oauthStartUrl: string;
  source: string;
  setupHint?: string;
  setupReason?: string;
  requiredEnv?: string[];
}> => {
  const authorizeFallback = resolveMetaOauthAuthorizeUrl();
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
          ? payload.requiredEnv.filter(
              (value: unknown): value is string => typeof value === 'string'
            )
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

type GraphRequestInit = {
  method?: 'GET' | 'POST';
  query?: Record<string, string | number | boolean | undefined>;
  body?: Record<string, unknown>;
};

const sanitizeGraphError = (error: unknown): string => {
  const message = error instanceof Error ? error.message : String(error || 'unknown_error');
  return message.replace(/access_token=[^&\s]+/gi, 'access_token=[redacted]');
};

const graphRequest = async (
  token: string,
  version: string,
  path: string,
  init: GraphRequestInit = {}
): Promise<any> => {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(init.query || {})) {
    if (value === undefined) continue;
    query.set(key, String(value));
  }
  if (!query.has('access_token')) {
    query.set('access_token', token);
  }

  const url = `https://graph.facebook.com/${version}/${path.replace(/^\//, '')}?${query.toString()}`;
  const method = init.method || 'GET';
  const response = await fetch(url, {
    method,
    headers: init.body ? { 'Content-Type': 'application/json' } : undefined,
    body: init.body ? JSON.stringify(init.body) : undefined,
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

const resolveGraphToken = (input: Record<string, unknown>): string | undefined =>
  toNonEmptyString(input.graphAccessToken) ||
  toNonEmptyString(process.env.INSTAGRAM_GRAPH_ACCESS_TOKEN) ||
  toNonEmptyString(process.env.META_GRAPH_ACCESS_TOKEN);

const resolveGraphUserId = (input: Record<string, unknown>): string | undefined =>
  toNonEmptyString(input.graphInstagramUserId) ||
  toNonEmptyString(process.env.INSTAGRAM_GRAPH_USER_ID);

const resolveGraphVersion = (input: Record<string, unknown>): string =>
  toNonEmptyString(input.graphVersion) || 'v22.0';

const resolvePreferGraph = (input: Record<string, unknown>): boolean =>
  toBoolean(input.preferGraph) ?? true;

const resolveAllowBrowserFallback = (input: Record<string, unknown>): boolean =>
  toBoolean(input.allowBrowserFallback) ?? true;

type GraphAttemptResult = {
  handled: boolean;
  result?: GeneratedActionResult;
  unavailableReason?: string;
};

const attemptGraphAction = async (
  action: InstagramAction,
  input: Record<string, unknown>,
  maxResults: number
): Promise<GraphAttemptResult> => {
  if (!['list_posts', 'create_post', 'send_message'].includes(action)) {
    return { handled: false };
  }

  const token = resolveGraphToken(input);
  const graphUserId = resolveGraphUserId(input);
  if (!token || !graphUserId) {
    return { handled: false, unavailableReason: 'graph_access_token_or_instagram_user_id_missing' };
  }

  const version = resolveGraphVersion(input);

  try {
    if (action === 'list_posts') {
      const media = await graphRequest(token, version, `${graphUserId}/media`, {
        query: {
          fields: 'id,caption,media_type,media_url,permalink,timestamp,thumbnail_url',
          limit: Math.max(1, Math.min(maxResults, 100)),
        },
      });

      return {
        handled: true,
        result: {
          success: true,
          action,
          appId: 'instagram',
          data: {
            source: 'graph',
            instagramUserId: graphUserId,
            posts: Array.isArray(media?.data) ? media.data : [],
            count: Array.isArray(media?.data) ? media.data.length : 0,
          },
        },
      };
    }

    if (action === 'create_post') {
      const mediaUrl = toNonEmptyString(input.mediaUrl);
      const messageText = toNonEmptyString(input.messageText);
      if (!mediaUrl) {
        return { handled: false, unavailableReason: 'graph_media_url_missing_for_create_post' };
      }

      const container = await graphRequest(token, version, `${graphUserId}/media`, {
        method: 'POST',
        body: {
          image_url: mediaUrl,
          ...(messageText ? { caption: messageText } : {}),
        },
      });

      const creationId = toNonEmptyString(container?.id);
      if (!creationId) {
        return { handled: false, unavailableReason: 'graph_creation_id_missing_for_create_post' };
      }

      const publish = await graphRequest(token, version, `${graphUserId}/media_publish`, {
        method: 'POST',
        body: {
          creation_id: creationId,
        },
      });

      return {
        handled: true,
        result: {
          success: true,
          action,
          appId: 'instagram',
          messageText,
          data: {
            source: 'graph',
            instagramUserId: graphUserId,
            creationId,
            mediaId: toNonEmptyString(publish?.id),
            created: true,
          },
        },
      };
    }

    if (action === 'send_message') {
      const recipientId =
        toNonEmptyString(input.recipientId) || toNonEmptyString(input.graphRecipientId);
      if (!recipientId) {
        return { handled: false, unavailableReason: 'graph_recipient_id_missing_for_send_message' };
      }
      const messageText = toNonEmptyString(input.messageText) || 'Hello from Aglit';

      const sent = await graphRequest(token, version, `${graphUserId}/messages`, {
        method: 'POST',
        body: {
          recipient: { id: recipientId },
          message: { text: messageText },
        },
      });

      return {
        handled: true,
        result: {
          success: true,
          action,
          appId: 'instagram',
          messageText,
          data: {
            source: 'graph',
            instagramUserId: graphUserId,
            recipientId,
            sent: true,
            messageId: toNonEmptyString(sent?.message_id),
          },
        },
      };
    }
  } catch (error) {
    return {
      handled: false,
      unavailableReason: `graph_api_error:${sanitizeGraphError(error)}`,
    };
  }

  return { handled: false };
};

type InstagramAuthProbe = {
  currentUrl?: string;
  credentialInputsVisible: boolean;
  authPromptVisible: boolean;
  loginUrlDetected: boolean;
  blocked: boolean;
};

const probeInstagramAuthState = async (tabId: string): Promise<InstagramAuthProbe> => {
  const response = await browserCall(
    'execute_javascript',
    {
      tabId,
      code: `(() => {
        const href = String(location.href || '');
        const bodyText = String(document.body?.innerText || '').toLowerCase();
        const credentialInputsVisible = Boolean(
          document.querySelector('input[type="password"], input[name="username"], input[name="email"], input[autocomplete="username"]')
        );
        const authPromptVisible = /\\blog in\\b|\\blogin\\b|\\bsign in\\b|\\bsign up\\b|forgot password|continue as/i.test(bodyText);
        const loginUrlDetected = /instagram\\.com\\/accounts\\/login/i.test(href);
        const blocked = /suspended|disabled|challenge required|security code|confirm your identity/i.test(bodyText);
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
    'custom_web_instagram:probe_auth',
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

const isInstagramAuthenticated = (probe: InstagramAuthProbe): boolean =>
  !probe.blocked &&
  !probe.loginUrlDetected &&
  !probe.credentialInputsVisible &&
  !probe.authPromptVisible;

const buildAuthRequiredResult = async (
  context: GeneratedActionContext,
  action: string,
  tabId: string,
  probe: InstagramAuthProbe
): Promise<GeneratedActionResult> => {
  const oauthAssist = await openMetaOauthAssistTab(context);
  const oauthStartUrl = oauthAssist.oauthStartUrl || resolveMetaOauthAuthorizeUrl();
  return {
    success: false,
    action,
    tabId: oauthAssist.tabId ?? tabId,
    appId: 'instagram',
    url: oauthAssist.url ?? oauthStartUrl,
    ...(oauthAssist.title ? { title: oauthAssist.title } : {}),
    error: `not_logged_in_or_blocked login_url=${INSTAGRAM_LOGIN_URL} oauth_start_url=${oauthStartUrl} credential_inputs_visible=${probe.credentialInputsVisible} auth_prompt_visible=${probe.authPromptVisible}`,
    needsUserAction: true,
    reason: 'oauth_required',
    ready: false,
    data: {
      oauth_start_url: oauthStartUrl,
      oauth_source: oauthAssist.oauthSource,
      login_url: INSTAGRAM_LOGIN_URL,
      oauth_tool_hint: OAUTH_BROWSER_TOOL_HINT,
      credential_inputs_visible: probe.credentialInputsVisible,
      auth_prompt_visible: probe.authPromptVisible,
      blocked: probe.blocked,
      current_url: probe.currentUrl,
      ...(oauthAssist.setupHint ? { oauth_setup_hint: oauthAssist.setupHint } : {}),
      ...(oauthAssist.setupReason ? { oauth_setup_reason: oauthAssist.setupReason } : {}),
      ...(oauthAssist.requiredEnv ? { oauth_required_env: oauthAssist.requiredEnv } : {}),
    },
  };
};

const resolveTarget = (action: InstagramAction, input: Record<string, unknown>) => {
  const username = toNonEmptyString(input.username);
  const threadUrl = toNonEmptyString(input.threadUrl);

  if (action === 'meta_login_assist') return resolveMetaOauthAuthorizeUrl();
  if (action === 'send_message') {
    if (threadUrl) return threadUrl;
    return `${INSTAGRAM_BASE_URL}/direct/inbox/`;
  }
  if (action === 'list_posts') {
    return username
      ? `${INSTAGRAM_BASE_URL}/${encodeURIComponent(username)}/`
      : `${INSTAGRAM_BASE_URL}/`;
  }
  if (action === 'create_post') {
    return `${INSTAGRAM_BASE_URL}/create/select/`;
  }
  return `${INSTAGRAM_BASE_URL}/`;
};

const navigateToTab = async (
  context: GeneratedActionContext,
  url: string,
  options: { foreground?: boolean; browserType?: string } = {}
): Promise<{ tabId: string; url?: string; title?: string }> => {
  const browserType =
    toNonEmptyString(options.browserType) || toNonEmptyString(context.input.browserType);
  const foreground = options.foreground === true;
  const navResult = await browserCall(
    'navigate',
    {
      openInNewTab: true,
      ...(browserType ? { browserType } : {}),
      ...(toFiniteNumber(context.input.displayNumber) !== undefined
        ? { displayNumber: toFiniteNumber(context.input.displayNumber) }
        : {}),
      openInBackground: !foreground,
      background: !foreground,
      active: foreground,
      url,
    },
    `${context.toolId}:${context.action}:navigate`,
    45_000
  );

  const tabId = toTabId(navResult?.tabId);
  if (tabId === undefined) {
    throw new Error('Instagram tool could not resolve a browser tabId.');
  }

  return {
    tabId: String(tabId),
    url: toNonEmptyString(navResult?.url),
    title: toNonEmptyString(navResult?.title),
  };
};

const extractPosts = async (
  tabId: string,
  maxResults: number
): Promise<Array<Record<string, unknown>>> => {
  const response = await browserCall(
    'execute_javascript',
    {
      tabId,
      code: `(() => {
        const normalize = value => String(value || '').replace(/\\s+/g, ' ').trim();
        const limit = ${Math.max(1, Math.min(maxResults, 100))};
        const posts = [];
        const seen = new Set();
        const links = Array.from(document.querySelectorAll('a[href*="/p/"], a[href*="/reel/"]'));
        for (const link of links) {
          if (posts.length >= limit) break;
          const href = String(link.href || '');
          if (!href || seen.has(href)) continue;
          seen.add(href);
          const caption = normalize(link.textContent || link.getAttribute('aria-label') || '');
          posts.push({ postUrl: href.split('?')[0], caption: caption || undefined });
        }
        return posts;
      })()`,
      timeout: 10_000,
    },
    'custom_web_instagram:extract_posts',
    12_000
  ).catch(() => ({}));

  const payload = parsePayload(response);
  return Array.isArray(payload) ? payload : [];
};

const draftText = async (tabId: string, text: string): Promise<boolean> => {
  try {
    await browserCall(
      'type_text',
      {
        tabId,
        selector: 'textarea, [contenteditable="true"]',
        visibleOnly: true,
        clear: true,
        text,
        submit: false,
      },
      'custom_web_instagram:draft_text',
      12_000
    );
    return true;
  } catch {
    return false;
  }
};

const openMetaOauthAssistTab = async (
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
  const oauthStart = await resolveMetaOauthStartUrl();
  const oauthStartUrl = oauthStart.oauthStartUrl;
  try {
    const oauthNav = await navigateToTab(context, oauthStartUrl, {
      foreground: true,
      browserType: 'chrome',
    });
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
      const loginNav = await navigateToTab(context, INSTAGRAM_LOGIN_URL, {
        foreground: true,
        browserType: 'chrome',
      });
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
  action: InstagramAction,
  unavailableReason: string
): Promise<GeneratedActionResult> => {
  const oauthAssist = await openMetaOauthAssistTab(context);
  return {
    success: false,
    action,
    appId: 'instagram',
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
      login_url: INSTAGRAM_LOGIN_URL,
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
  const action = context.action as InstagramAction;
  const waitMsRaw = toFiniteNumber(context.input.waitMs);
  const waitMs =
    waitMsRaw === undefined ? 700 : Math.max(0, Math.min(10_000, Math.floor(waitMsRaw)));
  const maxResultsRaw = toFiniteNumber(context.input.maxResults);
  const maxResults =
    maxResultsRaw === undefined ? 20 : Math.max(1, Math.min(100, Math.floor(maxResultsRaw)));

  if (action === 'meta_login_assist') {
    const oauthAssist = await openMetaOauthAssistTab(context);
    return {
      success: true,
      action,
      url: oauthAssist.url ?? oauthAssist.oauthStartUrl,
      title: oauthAssist.title,
      tabId: oauthAssist.tabId,
      appId: 'instagram',
      needsUserAction: true,
      reason: 'oauth_required',
      ready: false,
      data: {
        oauth_start_url: oauthAssist.oauthStartUrl,
        oauth_source: oauthAssist.oauthSource,
        login_url: INSTAGRAM_LOGIN_URL,
        oauth_tool_hint: OAUTH_BROWSER_TOOL_HINT,
        ...(oauthAssist.setupHint ? { oauth_setup_hint: oauthAssist.setupHint } : {}),
        ...(oauthAssist.setupReason ? { oauth_setup_reason: oauthAssist.setupReason } : {}),
        ...(oauthAssist.requiredEnv ? { oauth_required_env: oauthAssist.requiredEnv } : {}),
      },
    };
  }

  if (resolvePreferGraph(context.input)) {
    const graphAttempt = await attemptGraphAction(action, context.input, maxResults);
    if (graphAttempt.handled && graphAttempt.result) {
      return graphAttempt.result;
    }
    if (graphAttempt.unavailableReason && !resolveAllowBrowserFallback(context.input)) {
      return await buildGraphOauthRequiredResult(context, action, graphAttempt.unavailableReason);
    }
  }

  const targetUrl = resolveTarget(action, context.input);
  const nav = await navigateToTab(context, targetUrl);
  if (waitMs > 0) {
    await sleep(waitMs);
  }

  const authProbe = await probeInstagramAuthState(nav.tabId);
  const authenticated = isInstagramAuthenticated(authProbe);

  if (action === 'check_login') {
    if (!authenticated) {
      return await buildAuthRequiredResult(context, action, nav.tabId, authProbe);
    }
    return {
      success: true,
      action,
      url: nav.url ?? targetUrl,
      title: nav.title,
      tabId: nav.tabId,
      appId: 'instagram',
      ready: true,
      data: {
        authenticated: true,
        current_url: authProbe.currentUrl || nav.url || targetUrl,
      },
    };
  }

  if (action !== 'open' && !authenticated) {
    return await buildAuthRequiredResult(context, action, nav.tabId, authProbe);
  }

  if (action === 'open') {
    return {
      success: true,
      action,
      url: nav.url ?? targetUrl,
      title: nav.title,
      tabId: nav.tabId,
      appId: 'instagram',
      data: {
        opened: true,
        authenticated,
      },
    };
  }

  if (action === 'list_posts') {
    const posts = await extractPosts(nav.tabId, maxResults);
    return {
      success: true,
      action,
      url: nav.url ?? targetUrl,
      title: nav.title,
      tabId: nav.tabId,
      appId: 'instagram',
      data: {
        source: 'browser_fallback',
        posts,
        count: posts.length,
      },
    };
  }

  if (action === 'create_post') {
    const messageText = toNonEmptyString(context.input.messageText) || 'Aglit Instagram post draft';
    const drafted = await draftText(nav.tabId, messageText);
    return {
      success: true,
      action,
      messageText,
      url: nav.url ?? targetUrl,
      title: nav.title,
      tabId: nav.tabId,
      appId: 'instagram',
      data: {
        source: 'browser_fallback',
        created: true,
        drafted,
        method: drafted ? 'draft_only' : 'navigation_only',
      },
      needsUserAction: true,
      reason: 'review_and_publish_post',
    };
  }

  const messageText = toNonEmptyString(context.input.messageText) || 'Hello from Aglit';
  const drafted = await draftText(nav.tabId, messageText);
  return {
    success: true,
    action,
    messageText,
    url: nav.url ?? targetUrl,
    title: nav.title,
    tabId: nav.tabId,
    appId: 'instagram',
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
