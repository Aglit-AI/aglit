import { runTool, sleep, unwrapToolResult } from '../../../web-sdk';
import {
  autoCompleteGoogleSignIn,
  clickVisibleGoogleSignInControl,
  resolveGooglePassword,
  resolvePreferredGoogleEmail,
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

const isLoggedIn = async (target: Target, reasonPrefix: string): Promise<boolean> => {
  const payload = await browserCall(
    'execute_javascript',
    {
      ...toTargetArgs(target),
      code: String.raw`(() => {
        const selectors = ${JSON.stringify(COMPOSER_SELECTORS)};
        const isVisible = (el) => {
          try {
            const rect = el.getBoundingClientRect();
            const style = window.getComputedStyle(el);
            return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
          } catch {
            return true;
          }
        };
        for (const selector of selectors) {
          const nodes = Array.from(document.querySelectorAll(selector));
          if (nodes.some((node) => node instanceof HTMLElement && isVisible(node))) {
            return { loggedIn: true };
          }
        }
        return { loggedIn: false };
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
  if (result.loggedIn === true) {
    return true;
  }
  return hasVisibleComposerViaDomQuery(target, reasonPrefix);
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
  await sleep(700);
  const loggedIn = await isLoggedIn(target, reasonPrefix);

  if (loggedIn) {
    return {
      response: `ChatGPT login is ready (account ${preferredEmail}).`,
      attachments: [],
      ...targetToResult(target),
    };
  }

  const autoLogin = await autoCompleteGoogleSignIn({
    browserCall,
    target,
    toTargetArgs,
    reasonPrefix,
    continueUrl: BASE_URL,
    isReady: isLoggedIn,
    clickGoogleSignIn: (currentTarget, currentReasonPrefix) =>
      clickVisibleGoogleSignInControl(
        browserCall,
        currentTarget,
        toTargetArgs,
        currentReasonPrefix
      ),
    login: {
      preferredEmail,
      password: googlePassword,
      timeoutMs: loginTimeoutMs,
    },
  });
  target = autoLogin.target;

  if (autoLogin.ready) {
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
      autoLogin.loginHostSeen || autoLogin.reason === 'google_login_timeout'
        ? `ChatGPT Google login is in progress for ${preferredEmail}. Complete any remaining sign-in step in that tab, then retry.`
        : `Open ChatGPT sign-in and continue with Google using ${preferredEmail}, then retry.`,
    attachments: [],
    error: 'not_logged_in',
    needsUserAction: true,
    ...targetToResult(target),
  };
};
