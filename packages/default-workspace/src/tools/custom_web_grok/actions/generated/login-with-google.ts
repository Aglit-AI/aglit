import { runTool, sleep, unwrapToolResult } from '../../../web-sdk';
import {
  autoCompleteGoogleSignIn,
  clickVisibleGoogleSignInControl,
  resolveGooglePassword,
  resolvePreferredGoogleEmail,
  waitForScriptableTargetPage,
} from '../../../shared/google-login-auto';
import type { GeneratedActionContext, GeneratedActionResult } from './types';

const APP_ID = 'grok';
const BASE_URL = 'https://grok.com/';
const COMPOSER_SELECTORS = [
  'textarea',
  'form textarea',
  'div[contenteditable="true"]',
  'div[contenteditable="true"][role="textbox"]',
  'form div[contenteditable="true"][role="textbox"]',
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

const composerVisible = async (target: Target, reasonPrefix: string): Promise<boolean> => {
  const payload = await browserCall(
    'execute_javascript',
    {
      ...toTargetArgs(target),
      code: String.raw`(() => {
        const selectors = ${JSON.stringify(COMPOSER_SELECTORS)};
        const visible = (el) => {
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
          if (nodes.some((node) => node instanceof HTMLElement && visible(node))) return { ok: true };
        }
        return { ok: false };
      })()`,
      timeout: 6_000,
    },
    `${reasonPrefix}: composer visible`,
    12_000
  ).catch(() => ({}) as Record<string, unknown>);

  const result =
    (payload.returnValue as Record<string, unknown>) ||
    (payload.result as Record<string, unknown>) ||
    payload;
  return result.ok === true;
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
  const preferredEmail = resolvePreferredGoogleEmail(context.input.googleEmail, 'GROK');
  const googlePassword = resolveGooglePassword(context.input.googlePassword, 'GROK');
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
  const ready = await composerVisible(target, reasonPrefix);

  if (ready) {
    return {
      response: `Grok login is ready (account ${preferredEmail}).`,
      attachments: [],
      ...targetToResult(target),
    };
  }

  const autoLogin = await autoCompleteGoogleSignIn({
    browserCall,
    target,
    toTargetArgs,
    reasonPrefix,
    continueUrl,
    isReady: composerVisible,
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

  if (await composerVisible(target, reasonPrefix)) {
    const accountSuffix = autoLogin.selectedEmail ? ` (account ${autoLogin.selectedEmail})` : '';
    return {
      response: `Grok login is ready${accountSuffix}.`,
      attachments: [],
      ...targetToResult(target),
    };
  }

  if (autoLogin.ready) {
    const accountSuffix = autoLogin.selectedEmail ? ` (account ${autoLogin.selectedEmail})` : '';
    return {
      response: `Grok login is ready${accountSuffix}.`,
      attachments: [],
      ...targetToResult(target),
    };
  }

  if (autoLogin.reason === 'google_password_required') {
    return {
      response:
        'Grok Google sign-in reached the password step. Supply GROK_GOOGLE_PASSWORD (or AGLIT_E2E_GOOGLE_PASSWORD), or finish sign-in in the current tab and retry.',
      attachments: [],
      error: 'not_logged_in',
      needsUserAction: true,
      ...targetToResult(target),
    };
  }

  if (autoLogin.reason === 'google_additional_verification_required') {
    return {
      response:
        'Grok Google sign-in needs additional verification. Complete it in the opened Google tab, then retry.',
      attachments: [],
      error: 'not_logged_in',
      needsUserAction: true,
      ...targetToResult(target),
    };
  }

  return {
    response:
      autoLogin.loginHostSeen || autoLogin.reason === 'google_login_timeout'
        ? `Grok Google login is in progress for ${preferredEmail}. Complete any remaining sign-in step in that tab, then retry.`
        : `Open Grok sign-in and continue with Google using ${preferredEmail}, then retry.`,
    attachments: [],
    error: 'not_logged_in',
    needsUserAction: true,
    ...targetToResult(target),
  };
};
