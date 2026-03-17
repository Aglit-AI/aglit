import { runTool, sleep, unwrapToolResult } from '../../../../web-sdk';
import type { GeneratedActionContext, GeneratedActionResult } from './types';

const APP_ID = 'suno';
const BASE_URL = 'https://suno.com/create';
const GOOGLE_ACCOUNT_CHOOSER_BASE = 'https://accounts.google.com/AccountChooser';
const AUTO_LOGIN_TIMEOUT_MS = 90_000;
const POLL_INTERVAL_MS = 1_200;
const COMPOSER_SELECTORS = [
  'textarea[placeholder*="Describe" i]',
  'textarea[aria-label*="describe" i]',
  'textarea[name*="description" i]',
  'main textarea',
  'textarea',
  'input[type="text"]',
  '[role="textbox"]',
  'div[contenteditable="true"]',
];

type Target = { tabId?: string | number; windowId?: string };
type AuthProbe = {
  host: string;
  url: string;
  hasChooserOptions: boolean;
  chooserEmails: string[];
  hasEmailInput: boolean;
  hasPasswordInput: boolean;
  challengeDetected: boolean;
};

type AutoLoginOptions = {
  preferredEmail?: string;
  password?: string;
  timeoutMs: number;
};

type AutoLoginOutcome = {
  target: Target;
  ready: boolean;
  selectedEmail?: string;
  reason?: string;
  loginHostSeen: boolean;
};

const toNonEmptyString = (value: unknown): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
};

const toTabId = (value: unknown): string | number | undefined => {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.trunc(value);
  const text = toNonEmptyString(value);
  if (!text) return undefined;
  return /^\d+$/.test(text) ? Number(text) : text;
};

const toWindowId = (value: unknown): string | undefined => {
  if (typeof value === 'number' && Number.isFinite(value)) return String(Math.trunc(value));
  return toNonEmptyString(value);
};

const toPositiveTimeoutMs = (value: unknown, fallback: number): number => {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return Math.min(Math.trunc(value), 5 * 60_000);
  }
  if (typeof value === 'string') {
    const parsed = Number(value.trim());
    if (Number.isFinite(parsed) && parsed > 0) {
      return Math.min(Math.trunc(parsed), 5 * 60_000);
    }
  }
  return fallback;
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

const parseScriptPayload = (payload: Record<string, unknown>): Record<string, unknown> =>
  ((payload.returnValue as Record<string, unknown>) ||
    (payload.result as Record<string, unknown>) ||
    payload) as Record<string, unknown>;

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

  const result = parseScriptPayload(payload);
  return result.ok === true;
};

const clickInPageGoogleSignIn = async (target: Target, reasonPrefix: string): Promise<boolean> => {
  const payload = await browserCall(
    'execute_javascript',
    {
      ...toTargetArgs(target),
      code: String.raw`(() => {
        const normalize = (value) => String(value || '').replace(/\s+/g, ' ').trim().toLowerCase();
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
        const candidates = Array.from(document.querySelectorAll('button, a[role="button"], [role="button"], a'));
        for (const node of candidates) {
          if (!(node instanceof HTMLElement) || !visible(node) || !enabled(node)) continue;
          const label = normalize(
            String(node.getAttribute('aria-label') || '') +
              ' ' +
              String(node.textContent || '') +
              ' ' +
              String(node.getAttribute('title') || '')
          );
          if (!label.includes('google')) continue;
          if (!/(continue|sign in|login|log in|use)/.test(label)) continue;
          node.click();
          return { clicked: true };
        }
        return { clicked: false };
      })()`,
      timeout: 8_000,
    },
    `${reasonPrefix}: click in-page google sign-in`,
    15_000
  ).catch(() => ({}) as Record<string, unknown>);

  const result = parseScriptPayload(payload);
  return result.clicked === true;
};

const openGoogleAccountChooser = async (target: Target, reasonPrefix: string): Promise<Target> => {
  const chooserUrl = `${GOOGLE_ACCOUNT_CHOOSER_BASE}?continue=${encodeURIComponent(BASE_URL)}`;
  const payload = await browserCall(
    'navigate',
    {
      ...toTargetArgs(target),
      url: chooserUrl,
      openInBackground: true,
      background: true,
      active: false,
    },
    `${reasonPrefix}: open google chooser`,
    35_000
  );
  return extractTarget(payload, target);
};

const readAuthProbe = async (target: Target, reasonPrefix: string): Promise<AuthProbe | null> => {
  const payload = await browserCall(
    'execute_javascript',
    {
      ...toTargetArgs(target),
      code: String.raw`(() => {
        const normalize = (value) => String(value || '').replace(/\s+/g, ' ').trim().toLowerCase();
        const visible = (el) => {
          try {
            const rect = el.getBoundingClientRect();
            const style = window.getComputedStyle(el);
            return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
          } catch {
            return true;
          }
        };
        const host = String(location.hostname || '').toLowerCase();
        const url = String(location.href || '');
        const bodyText = normalize(document.body?.innerText || '');
        const emailRegex = /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/i;

        const chooserNodes = Array.from(
          document.querySelectorAll(
            '[data-identifier], [data-email], div[role="link"], a[role="link"], li[role="link"], div[role="button"], button'
          )
        ).filter((node) => node instanceof HTMLElement && visible(node));
        const chooserEmails = [];
        for (const node of chooserNodes) {
          const raw = normalize(
            String(node.getAttribute('data-identifier') || '') +
              ' ' +
              String(node.getAttribute('data-email') || '') +
              ' ' +
              String(node.getAttribute('aria-label') || '') +
              ' ' +
              String(node.textContent || '')
          );
          const match = raw.match(emailRegex);
          if (!match || !match[0]) continue;
          if (!chooserEmails.includes(match[0])) chooserEmails.push(match[0]);
        }

        const hasEmailInput = Boolean(
          document.querySelector('input[type="email"], input[name="identifier"], input#identifierId')
        );
        const hasPasswordInput = Boolean(
          document.querySelector('input[type="password"], input[name="Passwd"], input#password')
        );
        const challengePatterns = [
          'verify it',
          'verify it\'s you',
          '2-step verification',
          'two-step verification',
          'confirm your recovery email',
          'security challenge',
          'wrong password',
          'try another way'
        ];
        const challengeDetected = challengePatterns.some((pattern) => bodyText.includes(pattern));
        const hasChooserOptions = chooserEmails.length > 0 || chooserNodes.length > 0;

        return {
          host,
          url,
          hasChooserOptions,
          chooserEmails,
          hasEmailInput,
          hasPasswordInput,
          challengeDetected
        };
      })()`,
      timeout: 10_000,
    },
    `${reasonPrefix}: read auth probe`,
    15_000
  ).catch(() => ({}) as Record<string, unknown>);

  const parsed = parseScriptPayload(payload);
  if (!parsed || typeof parsed !== 'object') return null;

  const chooserEmails = Array.isArray(parsed.chooserEmails)
    ? parsed.chooserEmails
        .map(value => toNonEmptyString(value))
        .filter((value): value is string => Boolean(value))
    : [];

  return {
    host: toNonEmptyString(parsed.host) || '',
    url: toNonEmptyString(parsed.url) || '',
    hasChooserOptions: parsed.hasChooserOptions === true,
    chooserEmails,
    hasEmailInput: parsed.hasEmailInput === true,
    hasPasswordInput: parsed.hasPasswordInput === true,
    challengeDetected: parsed.challengeDetected === true,
  };
};

const clickGoogleAccount = async (
  target: Target,
  preferredEmail: string | undefined,
  reasonPrefix: string
): Promise<{ clicked: boolean; selectedEmail?: string }> => {
  const payload = await browserCall(
    'execute_javascript',
    {
      ...toTargetArgs(target),
      code: String.raw`(() => {
        const normalize = (value) => String(value || '').replace(/\s+/g, ' ').trim().toLowerCase();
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
        const preferred = normalize(${JSON.stringify(preferredEmail || '')});
        const emailRegex = /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/i;
        const candidates = Array.from(
          document.querySelectorAll(
            '[data-identifier], [data-email], div[role="link"], a[role="link"], li[role="link"], div[role="button"], button'
          )
        )
          .filter((node) => node instanceof HTMLElement && visible(node) && enabled(node))
          .map((node) => {
            const label = normalize(
              String(node.getAttribute('data-identifier') || '') +
                ' ' +
                String(node.getAttribute('data-email') || '') +
                ' ' +
                String(node.getAttribute('aria-label') || '') +
                ' ' +
                String(node.textContent || '')
            );
            const match = label.match(emailRegex);
            const email = match && match[0] ? match[0] : '';
            const score =
              (email ? 8 : 0) +
              (preferred && email === preferred ? 80 : 0) +
              (label.includes('use another account') ? -40 : 0);
            return { node, label, email, score };
          })
          .filter((entry) => entry.score > -20);

        if (!candidates.length) return { clicked: false };
        candidates.sort((a, b) => b.score - a.score);
        const chosen = candidates[0];
        if (!chosen) return { clicked: false };
        chosen.node.click();
        return {
          clicked: true,
          selectedEmail: chosen.email || '',
        };
      })()`,
      timeout: 10_000,
    },
    `${reasonPrefix}: click google account`,
    15_000
  ).catch(() => ({}) as Record<string, unknown>);

  const parsed = parseScriptPayload(payload);
  return {
    clicked: parsed.clicked === true,
    selectedEmail: toNonEmptyString(parsed.selectedEmail),
  };
};

const fillGoogleEmail = async (
  target: Target,
  email: string,
  reasonPrefix: string
): Promise<boolean> => {
  const probe = await browserCall(
    'execute_javascript',
    {
      ...toTargetArgs(target),
      code: String.raw`(() => {
        const input = document.querySelector('input#identifierId, input[name="identifier"], input[type="email"]');
        if (!(input instanceof HTMLElement)) return { ok: false };
        input.focus?.();
        return { ok: true, selector: 'input#identifierId, input[name="identifier"], input[type="email"]' };
      })()`,
      timeout: 10_000,
    },
    `${reasonPrefix}: focus google email`,
    15_000
  ).catch(() => ({}) as Record<string, unknown>);

  const parsedProbe = parseScriptPayload(probe);
  const selector = toNonEmptyString(parsedProbe.selector);
  if (parsedProbe.ok !== true || !selector) return false;

  try {
    await browserCall(
      'type_text',
      {
        ...toTargetArgs(target),
        selector,
        visibleOnly: true,
        clear: true,
        text: email,
        submit: false,
      },
      `${reasonPrefix}: type google email`,
      15_000
    );
  } catch {
    return false;
  }

  const click = await browserCall(
    'execute_javascript',
    {
      ...toTargetArgs(target),
      code: String.raw`(() => {
        const normalize = (v) => String(v || '').replace(/\s+/g, ' ').trim().toLowerCase();
        const buttons = Array.from(document.querySelectorAll('#identifierNext, #identifierNext button, button, div[role="button"]'));
        const next = buttons.find((node) => {
          if (!(node instanceof HTMLElement)) return false;
          const label = normalize(
            String(node.getAttribute('aria-label') || '') +
              ' ' +
              String(node.getAttribute('id') || '') +
              ' ' +
              String(node.textContent || '')
          );
          return label.includes('next') || label.includes('continue');
        });
        if (next instanceof HTMLElement) {
          next.click();
          return { ok: true };
        }
        return { ok: false };
      })()`,
      timeout: 10_000,
    },
    `${reasonPrefix}: submit google email`,
    15_000
  ).catch(() => ({}) as Record<string, unknown>);
  const parsedClick = parseScriptPayload(click);
  return parsedClick.ok === true;
};

const fillGooglePassword = async (
  target: Target,
  password: string,
  reasonPrefix: string
): Promise<boolean> => {
  const probe = await browserCall(
    'execute_javascript',
    {
      ...toTargetArgs(target),
      code: String.raw`(() => {
        const input = document.querySelector('input[type="password"], input[name="Passwd"], input#password');
        if (!(input instanceof HTMLElement)) return { ok: false };
        input.focus?.();
        return { ok: true, selector: 'input[type="password"], input[name="Passwd"], input#password' };
      })()`,
      timeout: 10_000,
    },
    `${reasonPrefix}: focus google password`,
    15_000
  ).catch(() => ({}) as Record<string, unknown>);

  const parsedProbe = parseScriptPayload(probe);
  const selector = toNonEmptyString(parsedProbe.selector);
  if (parsedProbe.ok !== true || !selector) return false;

  try {
    await browserCall(
      'type_text',
      {
        ...toTargetArgs(target),
        selector,
        visibleOnly: true,
        clear: true,
        text: password,
        submit: false,
      },
      `${reasonPrefix}: type google password`,
      15_000
    );
  } catch {
    return false;
  }

  const click = await browserCall(
    'execute_javascript',
    {
      ...toTargetArgs(target),
      code: String.raw`(() => {
        const normalize = (v) => String(v || '').replace(/\s+/g, ' ').trim().toLowerCase();
        const buttons = Array.from(document.querySelectorAll('#passwordNext, #passwordNext button, button, div[role="button"]'));
        const next = buttons.find((node) => {
          if (!(node instanceof HTMLElement)) return false;
          const label = normalize(
            String(node.getAttribute('aria-label') || '') +
              ' ' +
              String(node.getAttribute('id') || '') +
              ' ' +
              String(node.textContent || '')
          );
          return label.includes('next') || label.includes('continue');
        });
        if (next instanceof HTMLElement) {
          next.click();
          return { ok: true };
        }
        return { ok: false };
      })()`,
      timeout: 10_000,
    },
    `${reasonPrefix}: submit google password`,
    15_000
  ).catch(() => ({}) as Record<string, unknown>);
  const parsedClick = parseScriptPayload(click);
  return parsedClick.ok === true;
};

const autoCompleteGoogleSignIn = async (
  startTarget: Target,
  reasonPrefix: string,
  options: AutoLoginOptions
): Promise<AutoLoginOutcome> => {
  let target = startTarget;
  let openedChooser = false;
  let selectedEmail: string | undefined;
  let loginHostSeen = false;
  const startedAt = Date.now();

  while (Date.now() - startedAt < options.timeoutMs) {
    if (await composerVisible(target, reasonPrefix)) {
      return { target, ready: true, selectedEmail, loginHostSeen };
    }

    const probe = await readAuthProbe(target, reasonPrefix);
    if (!probe) {
      await sleep(POLL_INTERVAL_MS);
      continue;
    }

    const onGoogleHost = probe.host.includes('accounts.google.com');
    if (onGoogleHost) loginHostSeen = true;

    if (
      !onGoogleHost &&
      !probe.hasEmailInput &&
      !probe.hasPasswordInput &&
      !openedChooser &&
      Date.now() - startedAt > 2_000
    ) {
      target = await openGoogleAccountChooser(target, reasonPrefix);
      openedChooser = true;
      await sleep(POLL_INTERVAL_MS);
      continue;
    }

    if (probe.hasChooserOptions) {
      const picked = await clickGoogleAccount(target, options.preferredEmail, reasonPrefix);
      if (picked.clicked) {
        selectedEmail = picked.selectedEmail || selectedEmail;
        await sleep(POLL_INTERVAL_MS);
        continue;
      }
    }

    if (probe.hasEmailInput) {
      if (!options.preferredEmail) {
        return {
          target,
          ready: false,
          selectedEmail,
          reason: 'google_email_required',
          loginHostSeen,
        };
      }
      await fillGoogleEmail(target, options.preferredEmail, reasonPrefix);
      await sleep(POLL_INTERVAL_MS);
      continue;
    }

    if (probe.hasPasswordInput) {
      if (!options.password) {
        return {
          target,
          ready: false,
          selectedEmail,
          reason: 'google_password_required',
          loginHostSeen,
        };
      }
      await fillGooglePassword(target, options.password, reasonPrefix);
      await sleep(POLL_INTERVAL_MS);
      continue;
    }

    if (probe.challengeDetected) {
      return {
        target,
        ready: false,
        selectedEmail,
        reason: 'google_additional_verification_required',
        loginHostSeen: true,
      };
    }

    await sleep(POLL_INTERVAL_MS);
  }

  return { target, ready: false, selectedEmail, reason: 'google_login_timeout', loginHostSeen };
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
  const preferredEmail =
    toNonEmptyString(context.input.googleEmail) ||
    toNonEmptyString(process.env.SUNO_GOOGLE_EMAIL) ||
    toNonEmptyString(process.env.AGLIT_E2E_GOOGLE_EMAIL) ||
    toNonEmptyString(process.env.GOOGLE_EMAIL);
  const googlePassword =
    toNonEmptyString(context.input.googlePassword) ||
    toNonEmptyString(process.env.SUNO_GOOGLE_PASSWORD) ||
    toNonEmptyString(process.env.AGLIT_E2E_GOOGLE_PASSWORD) ||
    toNonEmptyString(process.env.GOOGLE_PASSWORD);
  const loginTimeoutMs = toPositiveTimeoutMs(context.input.loginTimeoutMs, AUTO_LOGIN_TIMEOUT_MS);
  let target: Target = {
    tabId: toTabId(context.input.tabId),
    windowId: toWindowId(context.input.windowId),
  };
  if (target.tabId === undefined) target.windowId = undefined;

  target = await ensureTab(target, BASE_URL, reasonPrefix);
  await sleep(700);
  const ready = await composerVisible(target, reasonPrefix);

  if (ready) {
    return {
      response: 'Suno login is ready.',
      attachments: [],
      ...targetToResult(target),
    };
  }

  await clickInPageGoogleSignIn(target, reasonPrefix);
  await sleep(900);

  const autoLogin = await autoCompleteGoogleSignIn(target, reasonPrefix, {
    preferredEmail,
    password: googlePassword,
    timeoutMs: loginTimeoutMs,
  });
  target = autoLogin.target;

  if (autoLogin.ready) {
    const accountSuffix = autoLogin.selectedEmail ? ` (account ${autoLogin.selectedEmail})` : '';
    return {
      response: `Suno login is ready${accountSuffix}.`,
      attachments: [],
      ...targetToResult(target),
    };
  }

  if (autoLogin.reason === 'google_email_required') {
    return {
      response:
        'Google sign-in requires an email. Set SUNO_GOOGLE_EMAIL (or AGLIT_E2E_GOOGLE_EMAIL) and retry.',
      attachments: [],
      error: 'not_logged_in',
      needsUserAction: true,
      ...targetToResult(target),
    };
  }

  if (autoLogin.reason === 'google_password_required') {
    return {
      response:
        'Google sign-in requires a password. Set SUNO_GOOGLE_PASSWORD (or AGLIT_E2E_GOOGLE_PASSWORD) and retry.',
      attachments: [],
      error: 'not_logged_in',
      needsUserAction: true,
      ...targetToResult(target),
    };
  }

  if (autoLogin.reason === 'google_additional_verification_required') {
    return {
      response:
        'Google sign-in needs additional verification (for example 2-step verification). Complete it in the opened tab, then retry.',
      attachments: [],
      error: 'not_logged_in',
      needsUserAction: true,
      ...targetToResult(target),
    };
  }

  if (autoLogin.reason === 'google_login_timeout') {
    return {
      response:
        'Suno Google sign-in did not finish before timeout. Re-run login_with_google, or complete sign-in in the current tab and retry.',
      attachments: [],
      error: 'not_logged_in',
      needsUserAction: true,
      ...targetToResult(target),
    };
  }

  if (autoLogin.loginHostSeen) {
    return {
      response: 'Google login is open. Complete sign-in in that tab, then retry.',
      attachments: [],
      error: 'not_logged_in',
      needsUserAction: true,
      ...targetToResult(target),
    };
  }

  return {
    response: 'Open Suno sign-in and click Continue with Google on-page, then retry.',
    attachments: [],
    error: 'not_logged_in',
    needsUserAction: true,
    ...targetToResult(target),
  };
};
