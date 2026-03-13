import { runTool, sleep, unwrapToolResult } from '../../../../web-sdk';
import type { GeneratedActionContext, GeneratedActionResult } from './types';

type ThreadsAction = 'open' | 'check_login' | 'meta_login_assist' | 'list_posts' | 'create_post';

const THREADS_BASE_URL = 'https://www.threads.net';
const THREADS_LOGIN_URL = 'https://www.threads.net/login';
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

  const configuredPort = toNonEmptyString(process.env.SERVER_PORT) || toNonEmptyString(process.env.PORT);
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
  toNonEmptyString(process.env.THREADS_GRAPH_ACCESS_TOKEN) ||
  toNonEmptyString(process.env.META_GRAPH_ACCESS_TOKEN);

const resolveGraphUserId = (input: Record<string, unknown>): string | undefined =>
  toNonEmptyString(input.graphThreadsUserId) || toNonEmptyString(process.env.THREADS_GRAPH_USER_ID);

const resolveGraphVersion = (input: Record<string, unknown>): string =>
  toNonEmptyString(input.graphVersion) || 'v22.0';

const resolvePreferGraph = (input: Record<string, unknown>): boolean => toBoolean(input.preferGraph) ?? true;

const resolveAllowBrowserFallback = (input: Record<string, unknown>): boolean =>
  toBoolean(input.allowBrowserFallback) ?? true;

type GraphAttemptResult = {
  handled: boolean;
  result?: GeneratedActionResult;
  unavailableReason?: string;
};

const attemptGraphAction = async (
  action: ThreadsAction,
  input: Record<string, unknown>,
  maxResults: number
): Promise<GraphAttemptResult> => {
  if (!['list_posts', 'create_post'].includes(action)) {
    return { handled: false };
  }

  const token = resolveGraphToken(input);
  const graphUserId = resolveGraphUserId(input);
  if (!token || !graphUserId) {
    return { handled: false, unavailableReason: 'graph_access_token_or_threads_user_id_missing' };
  }

  const version = resolveGraphVersion(input);

  try {
    if (action === 'list_posts') {
      const threads = await graphRequest(token, version, `${graphUserId}/threads`, {
        query: {
          fields: 'id,text,permalink,media_type,timestamp,username',
          limit: Math.max(1, Math.min(maxResults, 100)),
        },
      });

      return {
        handled: true,
        result: {
          success: true,
          action,
          appId: 'threads',
          data: {
            source: 'graph',
            threadsUserId: graphUserId,
            posts: Array.isArray(threads?.data) ? threads.data : [],
            count: Array.isArray(threads?.data) ? threads.data.length : 0,
          },
        },
      };
    }

    const messageText = toNonEmptyString(input.messageText);
    if (!messageText) {
      return { handled: false, unavailableReason: 'message_text_missing_for_create_post' };
    }

    const container = await graphRequest(token, version, `${graphUserId}/threads`, {
      method: 'POST',
      body: {
        text: messageText,
        media_type: 'TEXT',
      },
    });

    const creationId = toNonEmptyString(container?.id);
    if (!creationId) {
      return { handled: false, unavailableReason: 'graph_creation_id_missing_for_create_post' };
    }

    const publish = await graphRequest(token, version, `${graphUserId}/threads_publish`, {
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
        appId: 'threads',
        messageText,
        data: {
          source: 'graph',
          threadsUserId: graphUserId,
          creationId,
          threadId: toNonEmptyString(publish?.id),
          created: true,
        },
      },
    };
  } catch (error) {
    return {
      handled: false,
      unavailableReason: `graph_api_error:${sanitizeGraphError(error)}`,
    };
  }
};

type ThreadsAuthProbe = {
  currentUrl?: string;
  credentialInputsVisible: boolean;
  authPromptVisible: boolean;
  loginUrlDetected: boolean;
  blocked: boolean;
};

const probeThreadsAuthState = async (tabId: string): Promise<ThreadsAuthProbe> => {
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
        const authPromptVisible = /\\blog in\\b|\\blogin\\b|\\bsign in\\b|\\bsign up\\b|continue with instagram|continue as/i.test(bodyText);
        const loginUrlDetected = /threads\\.net\\/login|instagram\\.com\\/accounts\\/login/i.test(href);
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
    'custom_web_threads:probe_auth',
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

const isThreadsAuthenticated = (probe: ThreadsAuthProbe): boolean =>
  !probe.blocked &&
  !probe.loginUrlDetected &&
  !probe.credentialInputsVisible &&
  !probe.authPromptVisible;

const buildAuthRequiredResult = (
  action: string,
  tabId: string,
  probe: ThreadsAuthProbe
): GeneratedActionResult => ({
  success: false,
  action,
  tabId,
  appId: 'threads',
  url: resolveMetaOauthAuthorizeUrl(),
  error: `not_logged_in_or_blocked login_url=${THREADS_LOGIN_URL} oauth_start_url=${resolveMetaOauthAuthorizeUrl()} credential_inputs_visible=${probe.credentialInputsVisible} auth_prompt_visible=${probe.authPromptVisible}`,
  needsUserAction: true,
  reason: 'oauth_required',
  ready: false,
  data: {
    oauth_start_url: resolveMetaOauthAuthorizeUrl(),
    login_url: THREADS_LOGIN_URL,
    oauth_tool_hint: OAUTH_BROWSER_TOOL_HINT,
    credential_inputs_visible: probe.credentialInputsVisible,
    auth_prompt_visible: probe.authPromptVisible,
    blocked: probe.blocked,
    current_url: probe.currentUrl,
  },
});

const resolveTarget = (action: ThreadsAction, input: Record<string, unknown>): string => {
  const username = toNonEmptyString(input.username);

  if (action === 'meta_login_assist') return resolveMetaOauthAuthorizeUrl();
  if (action === 'list_posts' && username) {
    return `${THREADS_BASE_URL}/@${encodeURIComponent(username)}`;
  }
  return `${THREADS_BASE_URL}/`;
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
    throw new Error('Threads tool could not resolve a browser tabId.');
  }

  return {
    tabId: String(tabId),
    url: toNonEmptyString(navResult?.url),
    title: toNonEmptyString(navResult?.title),
  };
};

const extractPosts = async (tabId: string, maxResults: number): Promise<Array<Record<string, unknown>>> => {
  const response = await browserCall(
    'execute_javascript',
    {
      tabId,
      code: `(() => {
        const normalize = value => String(value || '').replace(/\\s+/g, ' ').trim();
        const limit = ${Math.max(1, Math.min(maxResults, 100))};
        const posts = [];
        const seen = new Set();
        const articles = Array.from(document.querySelectorAll('article'));

        for (const article of articles) {
          if (posts.length >= limit) break;
          const text = normalize(article.textContent || '');
          if (!text) continue;
          const link = article.querySelector('a[href*="/post/"]');
          const href = String(link?.href || '');
          const postUrl = href ? href.split('?')[0] : '';
          const key = postUrl || text.slice(0, 120);
          if (seen.has(key)) continue;
          seen.add(key);
          posts.push({ text: text.slice(0, 400), postUrl: postUrl || undefined });
        }

        return posts;
      })()`,
      timeout: 10_000,
    },
    'custom_web_threads:extract_posts',
    12_000
  ).catch(() => ({}));

  const payload = parsePayload(response);
  return Array.isArray(payload) ? payload : [];
};

const draftPost = async (tabId: string, text: string): Promise<boolean> => {
  const response = await browserCall(
    'execute_javascript',
    {
      tabId,
      code: `(() => {
        const message = ${JSON.stringify(text)};
        const composer = document.querySelector('textarea, [contenteditable="true"]');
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
    'custom_web_threads:draft_post',
    10_000
  ).catch(() => ({}));

  const payload = parsePayload(response);
  return payload === true;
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
      const loginNav = await navigateToTab(context, THREADS_LOGIN_URL);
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
  action: ThreadsAction,
  unavailableReason: string
): Promise<GeneratedActionResult> => {
  const oauthAssist = await openMetaOauthAssistTab(context);
  return {
    success: false,
    action,
    appId: 'threads',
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
      login_url: THREADS_LOGIN_URL,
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
  const action = context.action as ThreadsAction;
  const waitMsRaw = toFiniteNumber(context.input.waitMs);
  const waitMs = waitMsRaw === undefined ? 700 : Math.max(0, Math.min(10_000, Math.floor(waitMsRaw)));
  const maxResultsRaw = toFiniteNumber(context.input.maxResults);
  const maxResults = maxResultsRaw === undefined ? 20 : Math.max(1, Math.min(100, Math.floor(maxResultsRaw)));

  if (action === 'meta_login_assist') {
    const oauthAssist = await openMetaOauthAssistTab(context);
    return {
      success: true,
      action,
      url: oauthAssist.url ?? oauthAssist.oauthStartUrl,
      title: oauthAssist.title,
      tabId: oauthAssist.tabId,
      appId: 'threads',
      needsUserAction: true,
      reason: 'oauth_required',
      ready: false,
      data: {
        oauth_start_url: oauthAssist.oauthStartUrl,
        oauth_source: oauthAssist.oauthSource,
        login_url: THREADS_LOGIN_URL,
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

  const authProbe = await probeThreadsAuthState(nav.tabId);
  const authenticated = isThreadsAuthenticated(authProbe);

  if (action === 'check_login') {
    if (!authenticated) {
      return buildAuthRequiredResult(action, nav.tabId, authProbe);
    }
    return {
      success: true,
      action,
      url: nav.url ?? targetUrl,
      title: nav.title,
      tabId: nav.tabId,
      appId: 'threads',
      ready: true,
      data: {
        authenticated: true,
        current_url: authProbe.currentUrl || nav.url || targetUrl,
      },
    };
  }

  if (action !== 'open' && !authenticated) {
    return buildAuthRequiredResult(action, nav.tabId, authProbe);
  }

  if (action === 'open') {
    return {
      success: true,
      action,
      url: nav.url ?? targetUrl,
      title: nav.title,
      tabId: nav.tabId,
      appId: 'threads',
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
      appId: 'threads',
      data: {
        source: 'browser_fallback',
        posts,
        count: posts.length,
      },
    };
  }

  const messageText = toNonEmptyString(context.input.messageText) || 'Aglit Threads draft';
  const drafted = await draftPost(nav.tabId, messageText);
  return {
    success: true,
    action,
    messageText,
    url: nav.url ?? targetUrl,
    title: nav.title,
    tabId: nav.tabId,
    appId: 'threads',
    data: {
      source: 'browser_fallback',
      created: true,
      drafted,
      method: drafted ? 'draft_only' : 'navigation_only',
    },
    needsUserAction: true,
    reason: 'review_and_publish_post',
  };
};
