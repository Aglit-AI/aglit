import { runTool, sleep, unwrapToolResult } from '../../../web-sdk';
import type { GeneratedActionContext, GeneratedActionResult } from './types';

type FacebookFriendsAction =
  | 'open'
  | 'check_login'
  | 'meta_login_assist'
  | 'list_friends'
  | 'search_friends';

const FACEBOOK_BASE_URL = 'https://www.facebook.com';
const FACEBOOK_LOGIN_URL = 'https://www.facebook.com/login/';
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
    'custom_web_facebook_friends:probe_auth',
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
  appId: 'facebook_friends',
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
    throw new Error('Facebook friends tool could not resolve a browser tabId.');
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
          const profileUrl = href.split('?')[0];
          if (seen.has(profileUrl)) continue;
          const name = normalize(link.textContent || link.getAttribute('aria-label') || '');
          if (!name) continue;
          seen.add(profileUrl);
          const userMatch = profileUrl.match(/facebook\.com\/(?:profile\.php\?id=)?([^/?#]+)/i);
          people.push({ name, profileUrl, userId: userMatch?.[1] || undefined });
        }
        return people;
      })()`,
      timeout: 10_000,
    },
    'custom_web_facebook_friends:extract_people',
    12_000
  ).catch(() => ({}));

  const payload = parsePayload(response);
  return Array.isArray(payload) ? payload : [];
};

export const runToolAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  const action = context.action as FacebookFriendsAction;
  const query = toNonEmptyString(context.input.query);
  const maxRaw = toFiniteNumber(context.input.maxResults);
  const maxResults = maxRaw === undefined ? 30 : Math.max(1, Math.min(100, Math.floor(maxRaw)));
  const waitMsRaw = toFiniteNumber(context.input.waitMs);
  const waitMs =
    waitMsRaw === undefined ? 700 : Math.max(0, Math.min(10_000, Math.floor(waitMsRaw)));

  const targetUrl = (() => {
    if (action === 'meta_login_assist') return resolveFacebookOauthAuthorizeUrl();
    if (action === 'search_friends') {
      return `${FACEBOOK_BASE_URL}/search/people/?q=${encodeURIComponent(query || 'friend')}`;
    }
    if (action === 'open' || action === 'check_login') return `${FACEBOOK_BASE_URL}/`;
    return `${FACEBOOK_BASE_URL}/friends`;
  })();

  const nav = await navigateToTab(context, targetUrl);
  if (waitMs > 0) {
    await sleep(waitMs);
  }

  if (action === 'meta_login_assist') {
    return {
      success: true,
      action,
      url: nav.url ?? FACEBOOK_LOGIN_URL,
      title: nav.title,
      tabId: nav.tabId,
      appId: 'facebook_friends',
      needsUserAction: true,
      reason: 'oauth_required',
      ready: false,
      data: {
        oauth_start_url: resolveFacebookOauthAuthorizeUrl(),
        login_url: FACEBOOK_LOGIN_URL,
        oauth_tool_hint: OAUTH_BROWSER_TOOL_HINT,
      },
    };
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
      url: nav.url ?? targetUrl,
      title: nav.title,
      tabId: nav.tabId,
      appId: 'facebook_friends',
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
      appId: 'facebook_friends',
      data: {
        opened: true,
        authenticated,
      },
    };
  }

  const people = await extractPeople(nav.tabId, maxResults);
  return {
    success: true,
    action,
    ...(query ? { query } : {}),
    url: nav.url ?? targetUrl,
    title: nav.title,
    tabId: nav.tabId,
    appId: 'facebook_friends',
    data: {
      people,
      count: people.length,
    },
  };
};
