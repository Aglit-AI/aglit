import { runTool, sleep, unwrapToolResult } from '../../../web-sdk';
import {
  autoCompleteGoogleSignIn,
  clickVisibleGoogleSignInControl,
  resolveGooglePassword,
  resolvePreferredGoogleEmail,
  waitForScriptableTargetPage,
} from '../../../shared/google-login-auto';
import type { GeneratedActionContext, GeneratedActionResult } from './types';

const APP_ID = 'chatgpt';
const BASE_URL = 'https://chatgpt.com/';
const COMPOSER_SELECTORS = [
  '#prompt-textarea',
  'textarea#prompt-textarea',
  'div[contenteditable="true"][role="textbox"]',
  'form textarea',
  'main form [contenteditable="true"][role="textbox"]',
];
const LOGGED_OUT_HINT_PATTERNS = [
  /by messaging chatgpt, an ai chatbot, you agree to our terms/i,
  /\byou(?:'|’)ll need to be logged in to chatgpt\b/i,
  /\b(log in|sign up)\b/i,
];

type Target = { tabId?: string | number; windowId?: string };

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
  const text = toNonEmptyString(value);
  if (text && /^https?:\/\//i.test(text)) return text;
  return BASE_URL;
};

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
  const tabId = toTabId(payload.targetTabId ?? payload.tabId ?? payload.tab) ?? fallback.tabId;
  const windowId =
    toWindowId(payload.targetWindowId ?? payload.windowId ?? payload.window) ?? fallback.windowId;
  return { tabId, windowId };
};

const ensureTab = async (target: Target, url: string, reasonPrefix: string): Promise<Target> => {
  const opened = await browserCall(
    'navigate',
    {
      ...toTargetArgs(target),
      url,
      openInBackground: true,
      background: true,
      active: false,
    },
    `${reasonPrefix}: navigate`
  );
  return extractTarget(opened, target);
};

const hasVisibleComposerViaDomQuery = async (
  target: Target,
  reasonPrefix: string
): Promise<boolean> => {
  for (const selector of COMPOSER_SELECTORS) {
    const payload = await browserCall(
      'query_dom',
      {
        ...toTargetArgs(target),
        selector,
      },
      `${reasonPrefix}: query composer selector`,
      15_000
    ).catch(() => ({}) as Record<string, unknown>);
    const queryDomMeta =
      ((payload._meta as Record<string, unknown> | undefined)?.queryDom as
        | Record<string, unknown>
        | undefined) ??
      (payload.queryDom as Record<string, unknown> | undefined) ??
      {};
    const totalMatched =
      typeof queryDomMeta.totalMatched === 'number'
        ? queryDomMeta.totalMatched
        : Array.isArray(queryDomMeta.matches)
          ? queryDomMeta.matches.length
          : 0;
    if (totalMatched > 0) {
      return true;
    }
  }
  return false;
};

const isChatGptAppHost = (value: unknown): boolean => {
  const text = toNonEmptyString(value);
  if (!text) return false;
  try {
    const host = new URL(text).hostname.toLowerCase();
    return host.includes('chatgpt.com') || host.includes('chat.openai.com');
  } catch {
    return false;
  }
};

const readCurrentUrl = async (
  target: Target,
  reasonPrefix: string
): Promise<string | undefined> => {
  const payload = await browserCall(
    'execute_javascript',
    {
      ...toTargetArgs(target),
      code: 'window.location.href',
      timeout: 6_000,
    },
    `${reasonPrefix}: read current url`,
    12_000
  ).catch(() => ({}) as Record<string, unknown>);
  const result =
    (payload.returnValue as Record<string, unknown>) ||
    (payload.result as Record<string, unknown>) ||
    payload;
  return (
    toNonEmptyString(result.url) ||
    toNonEmptyString(result.currentUrl) ||
    toNonEmptyString(result.href) ||
    (typeof payload.returnValue === 'string' ? toNonEmptyString(payload.returnValue) : undefined) ||
    (typeof payload.result === 'string' ? toNonEmptyString(payload.result) : undefined)
  );
};

const isReadyForChatGptLoginFlow = async (
  target: Target,
  reasonPrefix: string
): Promise<boolean> => {
  const currentUrl = (await readCurrentUrl(target, reasonPrefix)) || '';
  return isChatGptAppHost(currentUrl);
};

const pageShowsLoggedOutWall = async (target: Target, reasonPrefix: string): Promise<boolean> => {
  const payload = await browserCall(
    'execute_javascript',
    {
      ...toTargetArgs(target),
      code: String.raw`(() => {
        const text = String(document.body?.innerText || document.body?.textContent || '').slice(0, 4000);
        return {
          loginWallVisible:
            /by messaging chatgpt, an ai chatbot, you agree to our terms/i.test(text) ||
            /\byou(?:'|’)ll need to be logged in to chatgpt\b/i.test(text)
        };
      })()`,
      timeout: 6_000,
    },
    `${reasonPrefix}: detect logged out wall`,
    12_000
  ).catch(() => ({}) as Record<string, unknown>);
  const result =
    (payload.returnValue as Record<string, unknown>) ||
    (payload.result as Record<string, unknown>) ||
    payload;
  return result.loginWallVisible === true;
};

const isLoggedIn = async (target: Target, reasonPrefix: string): Promise<boolean> => {
  const payload = await browserCall(
    'execute_javascript',
    {
      ...toTargetArgs(target),
      code: String.raw`(() => {
        const selectors = ${JSON.stringify(COMPOSER_SELECTORS)};
        const loggedOutHints = ${JSON.stringify(LOGGED_OUT_HINT_PATTERNS.map(pattern => pattern.source))};
        const isVisible = (el) => {
          try {
            const rect = el.getBoundingClientRect();
            const style = window.getComputedStyle(el);
            return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
          } catch {
            return true;
          }
        };
        const bodyText = String(document.body?.innerText || document.body?.textContent || '').slice(0, 4000);
        const loginWallVisible =
          loggedOutHints.some((source) => {
            try {
              return new RegExp(source, 'i').test(bodyText);
            } catch {
              return false;
            }
          }) ||
          Array.from(document.querySelectorAll('a, button')).some((node) => {
            if (!(node instanceof HTMLElement) || !isVisible(node)) return false;
            const label = String(
              node.getAttribute('aria-label') ||
                node.getAttribute('title') ||
                node.textContent ||
                ''
            ).trim();
            return /^(log in|sign up)$/i.test(label);
          });
        const accountMenuVisible = Array.from(
          document.querySelectorAll(
            '[aria-label*="account" i], [aria-label*="profile" i], [data-testid*="user-menu" i], [data-testid*="account" i]'
          )
        ).some((node) => node instanceof HTMLElement && isVisible(node));
        for (const selector of selectors) {
          const nodes = Array.from(document.querySelectorAll(selector));
          if (nodes.some((node) => node instanceof HTMLElement && isVisible(node))) {
            return {
              loggedIn: !loginWallVisible || accountMenuVisible,
              loginWallVisible,
              accountMenuVisible,
              bodyText,
            };
          }
        }
        return { loggedIn: false, loginWallVisible, accountMenuVisible, bodyText };
      })()`,
      timeout: 6_000,
    },
    `${reasonPrefix}: check login`,
    12_000
  ).catch(() => ({}) as Record<string, unknown>);

  const result =
    (payload.returnValue as Record<string, unknown>) ||
    (payload.result as Record<string, unknown>) ||
    payload;
  if (result.loggedIn === true && result.loginWallVisible !== true) {
    return true;
  }
  if (result.loginWallVisible === true) {
    return false;
  }
  if (!(await hasVisibleComposerViaDomQuery(target, reasonPrefix))) {
    return false;
  }
  return !(await pageShowsLoggedOutWall(target, reasonPrefix));
};

const targetToResult = (
  target: Target
): Pick<GeneratedActionResult, 'tabId' | 'windowId' | 'appId'> => ({
  tabId: target.tabId !== undefined ? String(target.tabId) : '',
  windowId: target.windowId || '',
  appId: APP_ID,
});

export const runLoginWithGoogleAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  const reasonPrefix = `${context.toolId}:${context.action}`;
  const preferredEmail = resolvePreferredGoogleEmail(context.input.googleEmail, 'CHATGPT');
  const googlePassword = resolveGooglePassword(context.input.googlePassword, 'CHATGPT');
  const continueUrl = normalizeContinueUrl(context.input.continueUrl);
  const loginTimeoutMs =
    typeof context.input.loginTimeoutMs === 'number' &&
    Number.isFinite(context.input.loginTimeoutMs)
      ? Math.max(15_000, Math.min(Math.floor(context.input.loginTimeoutMs), 180_000))
      : 90_000;
  let target: Target = {
    tabId: toTabId(context.input.tabId),
    windowId: toWindowId(context.input.windowId),
  };

  if (target.tabId === undefined) target.windowId = undefined;

  target = await ensureTab(target, BASE_URL, reasonPrefix);
  target = await waitForScriptableTargetPage(
    browserCall,
    target,
    toTargetArgs,
    reasonPrefix,
    20_000,
    BASE_URL
  );
  await sleep(700);

  const autoLogin = await autoCompleteGoogleSignIn({
    browserCall,
    target,
    toTargetArgs,
    reasonPrefix,
    continueUrl,
    isReady: isReadyForChatGptLoginFlow,
    clickGoogleSignIn: (currentTarget, currentReasonPrefix) =>
      clickVisibleGoogleSignInControl(
        browserCall,
        currentTarget,
        toTargetArgs,
        currentReasonPrefix
      ),
    preferDirectAccountChooser: false,
    login: {
      preferredEmail,
      password: googlePassword,
      timeoutMs: loginTimeoutMs,
    },
  });
  target = autoLogin.target;
  target = await ensureTab(target, continueUrl, `${reasonPrefix}: resume after google login`);
  target = await waitForScriptableTargetPage(
    browserCall,
    target,
    toTargetArgs,
    `${reasonPrefix}: resume after google login`,
    20_000,
    continueUrl
  );
  await sleep(900);

  if (await isReadyForChatGptLoginFlow(target, reasonPrefix)) {
    const accountSuffix = autoLogin.selectedEmail ? ` (account ${autoLogin.selectedEmail})` : '';
    return {
      response: `ChatGPT login is ready${accountSuffix}.`,
      attachments: [],
      ...targetToResult(target),
    };
  }

  if (autoLogin.reason === 'google_password_required') {
    return {
      response:
        'ChatGPT Google sign-in reached the password step. Supply CHATGPT_GOOGLE_PASSWORD (or AGLIT_E2E_GOOGLE_PASSWORD), or finish sign-in in the current tab and retry.',
      attachments: [],
      error: 'not_logged_in',
      needsUserAction: true,
      ...targetToResult(target),
    };
  }

  if (autoLogin.reason === 'google_additional_verification_required') {
    return {
      response:
        'ChatGPT Google sign-in needs additional verification. Complete it in the opened Google tab, then retry.',
      attachments: [],
      error: 'not_logged_in',
      needsUserAction: true,
      ...targetToResult(target),
    };
  }

  return {
    response:
      autoLogin.loginHostSeen || autoLogin.reason === 'google_login_timeout' || autoLogin.ready
        ? `ChatGPT Google login did not land on a fully authenticated app session for ${preferredEmail}. Continue any remaining sign-in/account-selection step in that tab, then retry.`
        : `Open ChatGPT sign-in and continue with Google using ${preferredEmail}, then retry.`,
    attachments: [],
    error: 'not_logged_in',
    needsUserAction: true,
    ...targetToResult(target),
  };
};
