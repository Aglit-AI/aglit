import { runTool, sleep, unwrapToolResult } from '../../../web-sdk';
import type { GeneratedActionContext, GeneratedActionResult } from './types';

type FacebookAction =
  | 'open'
  | 'check_login'
  | 'meta_login_assist'
  | 'view_timeline'
  | 'list_friends'
  | 'list_posts'
  | 'create_post'
  | 'search_people'
  | 'open_profile'
  | 'view_messages'
  | 'send_message';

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

  const configuredPort =
    toNonEmptyString(process.env.SERVER_PORT) || toNonEmptyString(process.env.PORT);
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
    'custom_web_facebook:probe_auth',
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

const buildAuthRequiredResult = async (
  context: GeneratedActionContext,
  action: string,
  tabId: string,
  probe: FacebookAuthProbe
): Promise<GeneratedActionResult> => {
  const oauthAssist = await openFacebookOauthAssistTab(context);
  const oauthStartUrl = oauthAssist.oauthStartUrl || resolveFacebookOauthAuthorizeUrl();
  return {
    success: false,
    action,
    tabId: oauthAssist.tabId ?? tabId,
    appId: 'facebook',
    url: oauthAssist.url ?? oauthStartUrl,
    ...(oauthAssist.title ? { title: oauthAssist.title } : {}),
    error: `not_logged_in_or_blocked login_url=${FACEBOOK_LOGIN_URL} oauth_start_url=${oauthStartUrl} credential_inputs_visible=${probe.credentialInputsVisible} auth_prompt_visible=${probe.authPromptVisible}`,
    needsUserAction: true,
    reason: 'oauth_required',
    ready: false,
    data: {
      oauth_start_url: oauthStartUrl,
      oauth_source: oauthAssist.oauthSource,
      login_url: FACEBOOK_LOGIN_URL,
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
  let response: Response;
  if (method === 'POST' && init.body) {
    response = await fetch(url, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(init.body),
    });
  } else {
    response = await fetch(url, { method });
  }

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

type GraphAttemptResult = {
  handled: boolean;
  result?: GeneratedActionResult;
  unavailableReason?: string;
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

  const conversations = await graphRequest(token, version, `${pageId}/conversations`, {
    query: {
      fields: 'participants.limit(10){id,name},updated_time',
      limit: 100,
    },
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

const attemptGraphAction = async (
  action: FacebookAction,
  input: Record<string, unknown>,
  maxResults: number
): Promise<GraphAttemptResult> => {
  if (!['list_posts', 'create_post', 'send_message'].includes(action)) {
    return { handled: false };
  }

  const token = resolveGraphToken(input);
  if (!token) {
    return { handled: false, unavailableReason: 'graph_access_token_missing' };
  }

  const version = resolveGraphVersion(input);

  try {
    if (action === 'list_posts') {
      const pageId = resolveGraphPageId(input);
      if (!pageId) {
        return { handled: false, unavailableReason: 'graph_page_id_missing_for_list_posts' };
      }

      const posts = await graphRequest(token, version, `${pageId}/posts`, {
        query: {
          fields: 'id,message,created_time,permalink_url',
          limit: Math.max(1, Math.min(maxResults, 50)),
        },
      });

      return {
        handled: true,
        result: {
          success: true,
          action,
          appId: 'facebook',
          data: {
            source: 'graph',
            pageId,
            posts: Array.isArray(posts?.data) ? posts.data : [],
            count: Array.isArray(posts?.data) ? posts.data.length : 0,
          },
        },
      };
    }

    if (action === 'create_post') {
      const pageId = resolveGraphPageId(input);
      if (!pageId) {
        return { handled: false, unavailableReason: 'graph_page_id_missing_for_create_post' };
      }
      const messageText = toNonEmptyString(input.messageText);
      if (!messageText) {
        return { handled: false, unavailableReason: 'message_text_missing_for_create_post' };
      }

      const published = await graphRequest(token, version, `${pageId}/feed`, {
        method: 'POST',
        body: {
          message: messageText,
        },
      });

      return {
        handled: true,
        result: {
          success: true,
          action,
          appId: 'facebook',
          messageText,
          data: {
            source: 'graph',
            pageId,
            postId: toNonEmptyString(published?.id),
            created: true,
          },
        },
      };
    }

    if (action === 'send_message') {
      let recipientId =
        toNonEmptyString(input.recipientId) || toNonEmptyString(input.graphRecipientId);
      if (!recipientId) {
        const lookup =
          toNonEmptyString(input.searchQuery) ||
          toNonEmptyString(input.recipientName) ||
          toNonEmptyString(input.exactUserId);
        const pageId = resolveGraphPageId(input);
        if (!lookup) {
          return { handled: false, unavailableReason: 'graph_recipient_lookup_text_missing' };
        }
        if (!pageId) {
          return {
            handled: false,
            unavailableReason: 'graph_page_id_missing_for_recipient_resolution',
          };
        }
        recipientId = await resolveRecipientIdFromPageConversations(token, version, pageId, lookup);
        if (!recipientId) {
          return {
            handled: false,
            unavailableReason: 'graph_recipient_not_found_in_page_conversations',
          };
        }
      }
      const messageText = toNonEmptyString(input.messageText) || 'Hello from Aglit';

      const sent = await graphRequest(token, version, 'me/messages', {
        method: 'POST',
        body: {
          recipient: { id: recipientId },
          messaging_type: 'RESPONSE',
          message: { text: messageText },
        },
      });

      return {
        handled: true,
        result: {
          success: true,
          action,
          appId: 'facebook',
          messageText,
          data: {
            source: 'graph',
            recipientId,
            sent: true,
            messageId: toNonEmptyString(sent?.message_id),
            recipientGraphId: toNonEmptyString(sent?.recipient_id),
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

const resolveTarget = (action: FacebookAction, input: Record<string, unknown>) => {
  const query = toNonEmptyString(input.query);
  const recipientName = toNonEmptyString(input.recipientName);
  const recipientProfileUrl = toNonEmptyString(input.recipientProfileUrl);
  const threadUrl = toNonEmptyString(input.threadUrl);
  const messageText = toNonEmptyString(input.messageText);
  const maxResultsRaw = toFiniteNumber(input.maxResults);
  const maxResults =
    maxResultsRaw === undefined ? 20 : Math.max(1, Math.min(100, Math.floor(maxResultsRaw)));

  if (action === 'open') {
    return { url: `${FACEBOOK_BASE_URL}/`, extras: { maxResults } };
  }
  if (action === 'check_login') {
    return { url: `${FACEBOOK_BASE_URL}/`, extras: { maxResults } };
  }
  if (action === 'meta_login_assist') {
    return { url: resolveFacebookOauthAuthorizeUrl(), extras: { maxResults } };
  }
  if (action === 'view_timeline') {
    return { url: `${FACEBOOK_BASE_URL}/`, extras: { maxResults } };
  }
  if (action === 'list_friends') {
    return { url: `${FACEBOOK_BASE_URL}/friends`, extras: { maxResults } };
  }
  if (action === 'list_posts') {
    return { url: `${FACEBOOK_BASE_URL}/`, extras: { maxResults } };
  }
  if (action === 'create_post') {
    return { url: `${FACEBOOK_BASE_URL}/`, extras: { maxResults } };
  }
  if (action === 'search_people') {
    const safeQuery = query || recipientName || 'people';
    return {
      url: `${FACEBOOK_BASE_URL}/search/people/?q=${encodeURIComponent(safeQuery)}`,
      extras: { query: safeQuery, maxResults },
    };
  }
  if (action === 'open_profile') {
    if (recipientProfileUrl) {
      return {
        url: normalizeAbsoluteHttpsUrl(recipientProfileUrl, `${FACEBOOK_BASE_URL}/`),
        extras: { recipientProfileUrl },
      };
    }
    if (recipientName) {
      return {
        url: `${FACEBOOK_BASE_URL}/search/people/?q=${encodeURIComponent(recipientName)}`,
        extras: { recipientName, maxResults },
      };
    }
    return { url: `${FACEBOOK_BASE_URL}/`, extras: { maxResults } };
  }
  if (action === 'view_messages') {
    return { url: `${FACEBOOK_BASE_URL}/messages/t/`, extras: { maxResults } };
  }

  const targetUrl = threadUrl
    ? normalizeAbsoluteHttpsUrl(threadUrl, `${FACEBOOK_BASE_URL}/messages/t/`)
    : recipientProfileUrl
      ? normalizeAbsoluteHttpsUrl(recipientProfileUrl, `${FACEBOOK_BASE_URL}/messages/t/`)
      : recipientName
        ? `${FACEBOOK_BASE_URL}/search/people/?q=${encodeURIComponent(recipientName)}`
        : `${FACEBOOK_BASE_URL}/messages/t/`;
  return {
    url: targetUrl,
    extras: {
      ...(recipientName ? { recipientName } : {}),
      ...(recipientProfileUrl ? { recipientProfileUrl } : {}),
      ...(threadUrl ? { threadUrl } : {}),
      ...(messageText ? { messageText } : {}),
      maxResults,
    },
  };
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
    throw new Error('Facebook tool could not resolve a browser tabId.');
  }

  return {
    tabId: String(tabId),
    url: toNonEmptyString(navResult?.url),
    title: toNonEmptyString(navResult?.title),
  };
};

const extractPeople = async (
  tabId: string,
  maxResults: number
): Promise<Array<Record<string, unknown>>> => {
  const response = await browserCall(
    'execute_javascript',
    {
      tabId,
      code: `(() => {
        const normalize = value => String(value || '').replace(/\s+/g, ' ').trim();
        const people = [];
        const seen = new Set();
        const links = Array.from(document.querySelectorAll('a[href]'));

        for (const link of links) {
          if (people.length >= ${Math.max(1, Math.min(maxResults, 100))}) break;
          const href = String(link.href || '');
          if (!/facebook\.com/i.test(href)) continue;
          if (!/profile\.php|\/[^/?#]+$/i.test(new URL(href).pathname)) continue;

          const profileUrl = href.split('?')[0];
          if (seen.has(profileUrl)) continue;
          seen.add(profileUrl);

          const name = normalize(link.textContent || link.getAttribute('aria-label') || '');
          if (!name) continue;

          const userMatch = profileUrl.match(/facebook\.com\/(?:profile\.php\?id=)?([^/?#]+)/i);
          const userId = userMatch?.[1] ? normalize(userMatch[1]) : undefined;

          people.push({ name, profileUrl, userId });
        }

        return people;
      })()`,
      timeout: 10_000,
    },
    'custom_web_facebook:extract_people',
    12_000
  ).catch(() => ({}));

  const payload = parsePayload(response);
  return Array.isArray(payload) ? payload : [];
};

const extractThreads = async (
  tabId: string,
  maxResults: number
): Promise<Array<Record<string, unknown>>> => {
  const response = await browserCall(
    'execute_javascript',
    {
      tabId,
      code: `(() => {
        const normalize = value => String(value || '').replace(/\s+/g, ' ').trim();
        const threads = [];
        const seen = new Set();
        const links = Array.from(document.querySelectorAll('a[href*="/messages/t/"]'));

        for (const link of links) {
          if (threads.length >= ${Math.max(1, Math.min(maxResults, 100))}) break;
          const href = String(link.href || '');
          if (!href || seen.has(href)) continue;
          seen.add(href);
          const title = normalize(link.textContent || link.getAttribute('aria-label') || '');
          if (!title) continue;
          threads.push({ title, threadUrl: href.split('#')[0] });
        }

        return threads;
      })()`,
      timeout: 10_000,
    },
    'custom_web_facebook:extract_threads',
    12_000
  ).catch(() => ({}));

  const payload = parsePayload(response);
  return Array.isArray(payload) ? payload : [];
};

const extractTimelinePosts = async (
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
        const articles = Array.from(document.querySelectorAll('[role="article"]'));

        for (const article of articles) {
          if (posts.length >= limit) break;
          const text = normalize(article.textContent || '');
          if (!text) continue;

          const link = article.querySelector('a[href*="/posts/"], a[href*="/permalink/"], a[href*="story_fbid"]');
          const href = String(link?.href || '');
          const postUrl = href ? href.split('?')[0] : '';
          const key = postUrl || text.slice(0, 120);
          if (seen.has(key)) continue;
          seen.add(key);

          posts.push({
            snippet: text.slice(0, 320),
            postUrl: postUrl || undefined,
          });
        }

        return posts;
      })()`,
      timeout: 10_000,
    },
    'custom_web_facebook:extract_timeline_posts',
    12_000
  ).catch(() => ({}));

  const payload = parsePayload(response);
  return Array.isArray(payload) ? payload : [];
};

const draftMessage = async (tabId: string, text: string): Promise<boolean> => {
  try {
    await browserCall(
      'type_text',
      {
        tabId,
        selector: '[contenteditable="true"], textarea',
        visibleOnly: true,
        clear: true,
        text,
        submit: false,
      },
      'custom_web_facebook:draft_message',
      12_000
    );
    return true;
  } catch {
    return false;
  }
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
      const loginNav = await navigateToTab(context, FACEBOOK_LOGIN_URL, {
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
  action: FacebookAction,
  unavailableReason: string
): Promise<GeneratedActionResult> => {
  const oauthAssist = await openFacebookOauthAssistTab(context);
  return {
    success: false,
    action,
    appId: 'facebook',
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
  const action = context.action as FacebookAction;
  const waitMsRaw = toFiniteNumber(context.input.waitMs);
  const waitMs =
    waitMsRaw === undefined ? 700 : Math.max(0, Math.min(10_000, Math.floor(waitMsRaw)));
  const maxResultsRaw = toFiniteNumber(context.input.maxResults);
  const maxResults =
    maxResultsRaw === undefined ? 20 : Math.max(1, Math.min(100, Math.floor(maxResultsRaw)));

  if (action === 'meta_login_assist') {
    const oauthAssist = await openFacebookOauthAssistTab(context);
    return {
      success: true,
      action,
      url: oauthAssist.url ?? oauthAssist.oauthStartUrl,
      title: oauthAssist.title,
      tabId: oauthAssist.tabId,
      appId: 'facebook',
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

  const preferGraph = resolvePreferGraph(context.input);
  const allowBrowserFallback = resolveAllowBrowserFallback(context.input);
  if (preferGraph) {
    const graphAttempt = await attemptGraphAction(action, context.input, maxResults);
    if (graphAttempt.handled && graphAttempt.result) {
      return graphAttempt.result;
    }
    if (graphAttempt.unavailableReason && !allowBrowserFallback) {
      return await buildGraphOauthRequiredResult(context, action, graphAttempt.unavailableReason);
    }
  }

  const resolved = resolveTarget(action, context.input);
  const resolvedMaxResults =
    typeof resolved.extras.maxResults === 'number' ? resolved.extras.maxResults : maxResults;

  const nav = await navigateToTab(context, resolved.url);
  if (waitMs > 0) {
    await sleep(waitMs);
  }

  const authProbe = await probeFacebookAuthState(nav.tabId);
  const authenticated = isFacebookAuthenticated(authProbe);
  if (action === 'check_login') {
    if (!authenticated) {
      return await buildAuthRequiredResult(context, action, nav.tabId, authProbe);
    }
    return {
      success: true,
      action,
      url: nav.url ?? resolved.url,
      title: nav.title,
      tabId: nav.tabId,
      appId: 'facebook',
      ready: true,
      data: {
        authenticated: true,
        current_url: authProbe.currentUrl || nav.url || resolved.url,
      },
    };
  }

  if (action !== 'open' && !authenticated) {
    return await buildAuthRequiredResult(context, action, nav.tabId, authProbe);
  }

  const output: GeneratedActionResult = {
    success: true,
    action,
    ...resolved.extras,
    url: nav.url ?? resolved.url,
    title: nav.title,
    tabId: nav.tabId,
    appId: 'facebook',
  };

  if (action === 'list_friends' || action === 'search_people' || action === 'open_profile') {
    const people = await extractPeople(nav.tabId, resolvedMaxResults);
    output.data = {
      people,
      count: people.length,
      ...(action === 'open_profile' ? { opened: true } : {}),
    };
  }

  if (action === 'view_messages') {
    const threads = await extractThreads(nav.tabId, resolvedMaxResults);
    output.data = {
      threads,
      count: threads.length,
    };
  }

  if (action === 'list_posts') {
    const posts = await extractTimelinePosts(nav.tabId, resolvedMaxResults);
    output.data = {
      source: 'browser_fallback',
      posts,
      count: posts.length,
    };
  }

  if (action === 'create_post') {
    const messageText = toNonEmptyString(context.input.messageText) || 'Aglit post draft';
    const drafted = await draftMessage(nav.tabId, messageText);
    output.messageText = messageText;
    output.data = {
      source: 'browser_fallback',
      created: true,
      drafted,
      method: drafted ? 'draft_only' : 'navigation_only',
    };
    output.needsUserAction = true;
    output.reason = 'review_and_publish_post';
  }

  if (action === 'send_message') {
    const messageText = toNonEmptyString(context.input.messageText) || 'Aglit message draft';
    const drafted = await draftMessage(nav.tabId, messageText);
    output.data = {
      source: 'browser_fallback',
      sent: true,
      drafted,
      method: drafted ? 'draft_only' : 'navigation_only',
    };
    output.needsUserAction = true;
    output.reason = 'review_and_send_message';
  }

  if (action === 'view_timeline') {
    output.data = { timeline: 'opened' };
  }
  if (action === 'open') {
    output.data = {
      opened: true,
      authenticated,
    };
  }

  return output;
};
