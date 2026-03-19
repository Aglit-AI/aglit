import { runTool, sleep, unwrapToolResult } from '../../../web-sdk';
import type { GeneratedActionContext, GeneratedActionResult } from './types';

type TiktokAction = 'open' | 'check_login' | 'google_login_assist' | 'list_posts' | 'create_post';

const TIKTOK_BASE_URL = 'https://www.tiktok.com';
const TIKTOK_LOGIN_URL = 'https://www.tiktok.com/login';
const OAUTH_BROWSER_TOOL_HINT =
  'Sign-in is required. Use p1_browser on this tab to complete login/consent, then retry the original action.';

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

type TiktokAuthProbe = {
  currentUrl?: string;
  credentialInputsVisible: boolean;
  authPromptVisible: boolean;
  loginUrlDetected: boolean;
  blocked: boolean;
};

const probeTiktokAuthState = async (tabId: string): Promise<TiktokAuthProbe> => {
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
        const authPromptVisible = /\\blog in\\b|\\blogin\\b|\\bsign up\\b|use phone\\s*\\/\\s*email|continue with google/i.test(bodyText);
        const loginUrlDetected = /tiktok\\.com\\/(login|signup|logout)/i.test(href);
        const blocked = /verify|challenge|required|suspended|appeal|confirm your identity/i.test(bodyText);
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
    'custom_web_tiktok:probe_auth',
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

const isAuthenticated = (probe: TiktokAuthProbe): boolean =>
  !probe.blocked &&
  !probe.loginUrlDetected &&
  !probe.credentialInputsVisible &&
  !probe.authPromptVisible;

const resolveTarget = (action: TiktokAction, input: Record<string, unknown>): string => {
  const username = toNonEmptyString(input.username);

  if (action === 'google_login_assist') {
    return TIKTOK_LOGIN_URL;
  }
  if (action === 'list_posts' && username) {
    return `${TIKTOK_BASE_URL}/@${encodeURIComponent(username)}`;
  }
  if (action === 'create_post') {
    return `${TIKTOK_BASE_URL}/upload`;
  }
  return `${TIKTOK_BASE_URL}/`;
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
    throw new Error('TikTok tool could not resolve a browser tabId.');
  }

  return {
    tabId: String(tabId),
    url: toNonEmptyString(navResult?.url),
    title: toNonEmptyString(navResult?.title),
  };
};

const buildAuthRequiredResult = (
  action: string,
  tabId: string,
  probe: TiktokAuthProbe
): GeneratedActionResult => ({
  success: false,
  action,
  tabId,
  appId: 'tiktok',
  url: TIKTOK_LOGIN_URL,
  error: `not_logged_in_or_blocked login_url=${TIKTOK_LOGIN_URL} credential_inputs_visible=${probe.credentialInputsVisible} auth_prompt_visible=${probe.authPromptVisible}`,
  needsUserAction: true,
  reason: 'sign_in_required',
  ready: false,
  data: {
    login_url: TIKTOK_LOGIN_URL,
    oauth_tool_hint: OAUTH_BROWSER_TOOL_HINT,
    credential_inputs_visible: probe.credentialInputsVisible,
    auth_prompt_visible: probe.authPromptVisible,
    blocked: probe.blocked,
    current_url: probe.currentUrl,
  },
});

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
        const links = Array.from(document.querySelectorAll('a[href*="/video/"]'));

        for (const link of links) {
          if (posts.length >= limit) break;
          const href = String(link.href || '').split('?')[0];
          if (!href || seen.has(href)) continue;
          seen.add(href);

          const card = link.closest('article, div') || link.parentElement;
          const caption = normalize(
            card?.querySelector('[data-e2e="video-desc"], [data-e2e="browse-video-desc"], [aria-label], span')?.textContent ||
              card?.textContent ||
              ''
          );

          posts.push({
            postUrl: href,
            caption: caption ? caption.slice(0, 280) : undefined,
          });
        }

        return posts;
      })()`,
      timeout: 10_000,
    },
    'custom_web_tiktok:extract_posts',
    12_000
  ).catch(() => ({}));

  const payload = parsePayload(response);
  return Array.isArray(payload) ? payload : [];
};

const maybeUploadMedia = async (tabId: string, mediaFilePath: string): Promise<boolean> => {
  const selectors = ['input[type="file"]', 'input[accept*="video"]', 'input[accept*="image"]'];

  for (const selector of selectors) {
    try {
      await browserCall(
        'select_file',
        {
          tabId,
          selector,
          filePath: mediaFilePath,
        },
        'custom_web_tiktok:upload_media',
        20_000
      );
      return true;
    } catch {
      // Try next selector.
    }
  }

  return false;
};

const maybeDraftCaption = async (tabId: string, messageText: string): Promise<boolean> => {
  const selectors = [
    'div[contenteditable="true"]',
    'textarea',
    '[data-e2e="video-caption"]',
    '[data-e2e="comment-input"]',
  ];

  for (const selector of selectors) {
    try {
      await browserCall(
        'type_text',
        {
          tabId,
          selector,
          visibleOnly: true,
          clear: true,
          text: messageText,
          submit: false,
        },
        'custom_web_tiktok:draft_caption',
        14_000
      );
      return true;
    } catch {
      // Try next selector.
    }
  }

  return false;
};

export const runToolAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  const action = context.action as TiktokAction;
  const waitMsRaw = toFiniteNumber(context.input.waitMs);
  const waitMs =
    waitMsRaw === undefined ? 700 : Math.max(0, Math.min(10_000, Math.floor(waitMsRaw)));
  const maxResultsRaw = toFiniteNumber(context.input.maxResults);
  const maxResults =
    maxResultsRaw === undefined ? 20 : Math.max(1, Math.min(100, Math.floor(maxResultsRaw)));

  const targetUrl = resolveTarget(action, context.input);
  const nav = await navigateToTab(context, targetUrl);
  if (waitMs > 0) {
    await sleep(waitMs);
  }

  if (action === 'google_login_assist') {
    return {
      success: true,
      action,
      url: nav.url ?? targetUrl,
      title: nav.title,
      tabId: nav.tabId,
      appId: 'tiktok',
      needsUserAction: true,
      reason: 'sign_in_required',
      ready: false,
      data: {
        login_url: TIKTOK_LOGIN_URL,
        continue_url: toNonEmptyString(context.input.continueUrl) || `${TIKTOK_BASE_URL}/`,
        oauth_tool_hint: OAUTH_BROWSER_TOOL_HINT,
      },
    };
  }

  const authProbe = await probeTiktokAuthState(nav.tabId);
  const authenticated = isAuthenticated(authProbe);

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
      appId: 'tiktok',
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
      appId: 'tiktok',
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
      appId: 'tiktok',
      data: {
        source: 'browser',
        posts,
        count: posts.length,
      },
    };
  }

  const messageText = toNonEmptyString(context.input.messageText) || 'Aglit TikTok draft';
  const mediaFilePath = toNonEmptyString(context.input.mediaFilePath);
  const uploadedMedia = mediaFilePath ? await maybeUploadMedia(nav.tabId, mediaFilePath) : false;
  const draftedCaption = await maybeDraftCaption(nav.tabId, messageText);

  return {
    success: true,
    action,
    messageText,
    url: nav.url ?? targetUrl,
    title: nav.title,
    tabId: nav.tabId,
    appId: 'tiktok',
    needsUserAction: true,
    reason: 'review_and_publish_post',
    data: {
      source: 'browser',
      created: true,
      uploadedMedia,
      draftedCaption,
      mediaFilePath,
    },
  };
};
