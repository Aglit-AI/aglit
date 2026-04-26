import { runTool, sleep, unwrapToolResult } from '../../../web-sdk';
import {
  autoCompleteGoogleSignIn,
  clickVisibleGoogleSignInControl,
  resolveGooglePassword,
  resolvePreferredGoogleEmail,
  waitForScriptableTargetPage,
} from '../../../shared/google-login-auto';
import type { GeneratedActionContext, GeneratedActionResult } from './types';

const APP_ID = 'gemini';
const BASE_URL = 'https://gemini.google.com/app';
const COMPOSER_SELECTORS = [
  'textarea',
  'div[contenteditable="true"]',
  'rich-textarea div[contenteditable="true"]',
];
const GEMINI_READY_CTA_PATTERNS = [
  'chat with gemini',
  'new chat',
  'start chatting',
  'try gemini',
] as const;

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

type GeminiPageState = {
  ready: boolean;
  signedIn: boolean;
  hasGoogleSignIn: boolean;
  hasReadyCta: boolean;
  hasRetryError: boolean;
  errorMessage: string;
  host: string;
};

type GeminiClickTarget = {
  x: number;
  y: number;
  kind: 'dismiss' | 'entry';
  href?: string;
};

const readGeminiPageState = async (
  target: Target,
  reasonPrefix: string
): Promise<GeminiPageState> => {
  const payload = await browserCall(
    'execute_javascript',
    {
      ...toTargetArgs(target),
      code: String.raw`(() => {
        const selectors = ${JSON.stringify(COMPOSER_SELECTORS)};
        const ctaPatterns = ${JSON.stringify([...GEMINI_READY_CTA_PATTERNS])};
        const visible = (el) => {
          try {
            const rect = el.getBoundingClientRect();
            const style = window.getComputedStyle(el);
            return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
          } catch {
            return true;
          }
        };
        const labelFor = (el) =>
          String(
            el?.getAttribute?.('aria-label') ||
              el?.getAttribute?.('title') ||
              el?.textContent ||
              ''
          )
            .replace(/\s+/g, ' ')
            .trim()
            .toLowerCase();
        const host = String(location.hostname || '').toLowerCase();
        const bodyText = String(document.body?.innerText || '').replace(/\s+/g, ' ').trim();
        const bodyTextLower = bodyText.toLowerCase();
        const ready = selectors.some(selector =>
          Array.from(document.querySelectorAll(selector)).some(
            node => node instanceof HTMLElement && visible(node)
          )
        );
        const visibleControls = Array.from(
          document.querySelectorAll('button, a, [role="button"], [aria-label], [title]')
        ).filter(node => node instanceof HTMLElement && visible(node));
        const labels = visibleControls.map(node => labelFor(node)).filter(Boolean);
        const hasGoogleSignIn = labels.some(
          label => label.includes('google') && /(continue|sign in|login|log in|use)/.test(label)
        );
        const hasReadyCta = labels.some(label =>
          ctaPatterns.some(pattern => label.includes(pattern))
        );
        const hasRetryError = /something went wrong|try again|refresh the page|unexpected error/.test(
          bodyTextLower
        );
        const signedIn = Boolean(
          ready ||
            hasReadyCta ||
            labels.some(label => label.includes('google account')) ||
            document.querySelector(
              'img[alt*="google account" i], img[alt*="profile" i], [aria-label*="google account" i], [aria-label*="profile" i], [data-account-email]'
            )
        );
        return {
          ready,
          signedIn,
          hasGoogleSignIn,
          hasReadyCta,
          hasRetryError,
          errorMessage: hasRetryError ? bodyText.slice(0, 240) : '',
          host,
        };
      })()`,
      timeout: 8_000,
    },
    `${reasonPrefix}: page state`,
    12_000
  ).catch(() => ({}) as Record<string, unknown>);

  const result =
    (payload.returnValue as Record<string, unknown>) ||
    (payload.result as Record<string, unknown>) ||
    payload;
  return {
    ready: result.ready === true,
    signedIn: result.signedIn === true,
    hasGoogleSignIn: result.hasGoogleSignIn === true,
    hasReadyCta: result.hasReadyCta === true,
    hasRetryError: result.hasRetryError === true,
    errorMessage: toNonEmptyString(result.errorMessage) || '',
    host: toNonEmptyString(result.host) || '',
  };
};

const composerVisible = async (target: Target, reasonPrefix: string): Promise<boolean> =>
  (await readGeminiPageState(target, reasonPrefix)).ready;

const extractHrefCandidate = (node: HTMLElement): string => {
  const directHref =
    node instanceof HTMLAnchorElement
      ? node.href
      : toNonEmptyString(node.getAttribute('href')) ||
        toNonEmptyString(node.getAttribute('data-href')) ||
        toNonEmptyString(node.getAttribute('data-url'));
  if (directHref) {
    return directHref;
  }
  const anchor = node.closest('a[href]');
  return anchor instanceof HTMLAnchorElement ? anchor.href : '';
};

const recoverGeminiEntry = async (target: Target, reasonPrefix: string): Promise<void> => {
  const clickPayload = await browserCall(
    'execute_javascript',
    {
      ...toTargetArgs(target),
      code: String.raw`(() => {
        const ctaPatterns = ${JSON.stringify([...GEMINI_READY_CTA_PATTERNS])};
        const visible = (el) => {
          try {
            const rect = el.getBoundingClientRect();
            const style = window.getComputedStyle(el);
            return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
          } catch {
            return true;
          }
        };
        const enabled = (el) => {
          const asAny = el;
          if (typeof asAny.disabled === 'boolean' && asAny.disabled) return false;
          return el.getAttribute('aria-disabled') !== 'true';
        };
        const controls = Array.from(
          document.querySelectorAll('button, a, [role="button"], [aria-label], [title]')
        );
        const findMatch = (patterns) =>
          controls.find(node => {
            if (!(node instanceof HTMLElement) || !visible(node) || !enabled(node)) return false;
            const label = String(
              node.getAttribute('aria-label') || node.getAttribute('title') || node.textContent || ''
            )
              .replace(/\s+/g, ' ')
              .trim()
              .toLowerCase();
            return Boolean(label && patterns.some(pattern => label.includes(pattern)));
          });
        const retry = findMatch(['got it', 'dismiss', 'close', 'ok']);
        if (retry instanceof HTMLElement) {
          retry.click();
          return { clicked: true, kind: 'dismiss' };
        }
        const cta = findMatch(ctaPatterns);
        if (cta instanceof HTMLElement) {
          cta.click();
          return { clicked: true, kind: 'entry' };
        }
        return { clicked: false, kind: '' };
      })()`,
      timeout: 8_000,
    },
    `${reasonPrefix}: recover entry`,
    12_000
  ).catch(() => ({}) as Record<string, unknown>);

  const result =
    (clickPayload.returnValue as Record<string, unknown>) ||
    (clickPayload.result as Record<string, unknown>) ||
    clickPayload;
  if (result.clicked === true) {
    await sleep(result.kind === 'dismiss' ? 500 : 1_200);
    const stateAfterDomClick = await readGeminiPageState(target, reasonPrefix).catch(() => ({
      ready: false,
      signedIn: false,
      hasGoogleSignIn: false,
      hasReadyCta: false,
      hasRetryError: false,
      errorMessage: '',
      host: '',
    }));
    if (
      stateAfterDomClick.ready ||
      (result.kind === 'dismiss' && !stateAfterDomClick.hasReadyCta) ||
      (result.kind === 'entry' && !stateAfterDomClick.hasReadyCta)
    ) {
      return;
    }
  }

  const clickTargetPayload = await browserCall(
    'execute_javascript',
    {
      ...toTargetArgs(target),
      code: String.raw`(() => {
        const ctaPatterns = ${JSON.stringify([...GEMINI_READY_CTA_PATTERNS])};
        const visible = (el) => {
          try {
            const rect = el.getBoundingClientRect();
            const style = window.getComputedStyle(el);
            return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
          } catch {
            return true;
          }
        };
        const enabled = (el) => {
          const asAny = el;
          if (typeof asAny.disabled === 'boolean' && asAny.disabled) return false;
          return el.getAttribute('aria-disabled') !== 'true';
        };
        const controls = Array.from(
          document.querySelectorAll('button, a, [role="button"], [aria-label], [title]')
        );
        const resolveTarget = (patterns, kind) => {
          for (const node of controls) {
            if (!(node instanceof HTMLElement) || !visible(node) || !enabled(node)) continue;
            const label = String(
              node.getAttribute('aria-label') || node.getAttribute('title') || node.textContent || ''
            )
              .replace(/\s+/g, ' ')
              .trim()
              .toLowerCase();
            if (!label || !patterns.some(pattern => label.includes(pattern))) continue;
            const rect = node.getBoundingClientRect();
            const area = Math.max(1, Math.round(rect.width * rect.height));
            return {
              x: Math.round(rect.left + rect.width / 2),
              y: Math.round(rect.top + rect.height / 2),
              kind,
              label,
              area,
              href:
                (node instanceof HTMLAnchorElement ? node.href : '') ||
                node.getAttribute('href') ||
                node.getAttribute('data-href') ||
                node.getAttribute('data-url') ||
                node.closest('a[href]')?.getAttribute('href') ||
                '',
            };
          }
          return null;
        };
        const dismissTarget = resolveTarget(['got it', 'dismiss', 'close', 'ok'], 'dismiss');
        if (dismissTarget) return dismissTarget;
        const entryTargets = controls
          .map(node => {
            if (!(node instanceof HTMLElement) || !visible(node) || !enabled(node)) return null;
            const label = String(
              node.getAttribute('aria-label') || node.getAttribute('title') || node.textContent || ''
            )
              .replace(/\s+/g, ' ')
              .trim()
              .toLowerCase();
            if (!label || !ctaPatterns.some(pattern => label.includes(pattern))) return null;
            const rect = node.getBoundingClientRect();
            return {
              x: Math.round(rect.left + rect.width / 2),
              y: Math.round(rect.top + rect.height / 2),
              kind: 'entry',
              label,
              area: Math.max(1, Math.round(rect.width * rect.height)),
              href:
                (node instanceof HTMLAnchorElement ? node.href : '') ||
                node.getAttribute('href') ||
                node.getAttribute('data-href') ||
                node.getAttribute('data-url') ||
                node.closest('a[href]')?.getAttribute('href') ||
                '',
            };
          })
          .filter(Boolean)
          .sort((a, b) => {
            const labelScore = target =>
              target.label.includes('chat with gemini') ? 3 : target.label.includes('new chat') ? 2 : 1;
            return labelScore(b) - labelScore(a) || b.area - a.area;
          });
        return entryTargets[0] || { x: 0, y: 0, kind: '' };
      })()`,
      timeout: 8_000,
    },
    `${reasonPrefix}: recover entry target`,
    12_000
  ).catch(() => ({}) as Record<string, unknown>);
  const clickTarget = ((clickTargetPayload.returnValue as Record<string, unknown>) ||
    (clickTargetPayload.result as Record<string, unknown>) ||
    clickTargetPayload) as Record<string, unknown>;
  const x = typeof clickTarget.x === 'number' ? Math.trunc(clickTarget.x) : 0;
  const y = typeof clickTarget.y === 'number' ? Math.trunc(clickTarget.y) : 0;
  const kind =
    clickTarget.kind === 'dismiss' ? 'dismiss' : clickTarget.kind === 'entry' ? 'entry' : '';
  const href = toNonEmptyString(clickTarget.href);
  if (kind === 'entry' && href) {
    await browserCall(
      'navigate',
      {
        ...toTargetArgs(target),
        url: href,
        background: true,
        active: false,
      },
      `${reasonPrefix}: recover entry href`,
      15_000
    ).catch(() => ({}) as Record<string, unknown>);
    await sleep(2_000);
    return;
  }
  if (x > 0 && y > 0 && kind) {
    await browserCall(
      'click',
      {
        ...toTargetArgs(target),
        x,
        y,
        active: kind === 'entry',
        background: kind === 'entry' ? false : true,
      },
      `${reasonPrefix}: recover entry click`,
      15_000
    ).catch(() => ({}) as Record<string, unknown>);
    await sleep(kind === 'dismiss' ? 600 : 2_000);
  }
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
  const preferredEmail = resolvePreferredGoogleEmail(context.input.googleEmail, 'GEMINI');
  const googlePassword = resolveGooglePassword(context.input.googlePassword, 'GEMINI');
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
  let state = await readGeminiPageState(target, reasonPrefix);
  if (state.hasRetryError) {
    await recoverGeminiEntry(target, reasonPrefix);
    state = await readGeminiPageState(target, reasonPrefix);
    if (state.hasRetryError) {
      await browserCall(
        'navigate',
        {
          ...toTargetArgs(target),
          url: BASE_URL,
          background: true,
          active: false,
        },
        `${reasonPrefix}: recover retry error navigate`,
        15_000
      ).catch(() => ({}) as Record<string, unknown>);
      await sleep(1_500);
      state = await readGeminiPageState(target, reasonPrefix);
    }
  }
  if (state.hasReadyCta) {
    await recoverGeminiEntry(target, reasonPrefix);
    state = await readGeminiPageState(target, reasonPrefix);
  }
  const ready = state.ready;

  if (ready) {
    return {
      response: `Gemini login is ready (account ${preferredEmail}).`,
      attachments: [],
      ...targetToResult(target),
    };
  }

  if (state.signedIn) {
    return {
      response: state.hasRetryError
        ? 'Gemini is signed in but showing a recoverable app error. Retry send_message.'
        : 'Gemini is signed in and ready to continue from the current tab.',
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
  state = await readGeminiPageState(target, reasonPrefix);
  if (state.hasRetryError || state.hasReadyCta) {
    await recoverGeminiEntry(target, reasonPrefix);
    await sleep(900);
    state = await readGeminiPageState(target, reasonPrefix);
  }
  if (state.ready) {
    const accountSuffix = autoLogin.selectedEmail ? ` (account ${autoLogin.selectedEmail})` : '';
    return {
      response: `Gemini login is ready${accountSuffix}.`,
      attachments: [],
      ...targetToResult(target),
    };
  }

  if (state.signedIn && !state.hasRetryError) {
    return {
      response:
        'Gemini sign-in completed, but the composer is still loading. Retry send_message in the same tab.',
      attachments: [],
      error: 'composer_not_ready',
      ...targetToResult(target),
    };
  }

  if (autoLogin.reason === 'google_password_required') {
    return {
      response:
        'Gemini Google sign-in reached the password step. Supply GEMINI_GOOGLE_PASSWORD (or AGLIT_E2E_GOOGLE_PASSWORD), or finish sign-in in the current tab and retry.',
      attachments: [],
      error: 'not_logged_in',
      needsUserAction: true,
      ...targetToResult(target),
    };
  }

  if (autoLogin.reason === 'google_additional_verification_required') {
    return {
      response:
        'Gemini Google sign-in needs additional verification. Complete it in the opened Google tab, then retry.',
      attachments: [],
      error: 'not_logged_in',
      needsUserAction: true,
      ...targetToResult(target),
    };
  }

  return {
    response:
      state.host.includes('accounts.google.com') || autoLogin.loginHostSeen
        ? `Gemini is waiting on Google sign-in for ${preferredEmail} in the current tab.`
        : `Open Gemini sign-in and continue with Google using ${preferredEmail}, then retry.`,
    attachments: [],
    error: 'not_logged_in',
    needsUserAction: true,
    ...targetToResult(target),
  };
};
