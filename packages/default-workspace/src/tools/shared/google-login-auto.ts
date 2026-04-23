type Target = {
  tabId?: string | number;
  windowId?: string;
};

type BrowserTabLike = {
  tabId?: unknown;
  id?: unknown;
  url?: unknown;
  windowId?: unknown;
  window?: unknown;
  isActive?: unknown;
  active?: unknown;
};

type BrowserCall = (
  action: string,
  args: Record<string, unknown>,
  reason: string,
  timeoutMs?: number
) => Promise<Record<string, unknown>>;

type ReadyCheck = (target: Target, reasonPrefix: string) => Promise<boolean>;

type ClickGoogleSignIn = (target: Target, reasonPrefix: string) => Promise<boolean>;

type AuthProbe = {
  host: string;
  url: string;
  hasChooserOptions: boolean;
  chooserEmails: string[];
  hasEmailInput: boolean;
  hasPasswordInput: boolean;
  challengeDetected: boolean;
  authSuccessDetected: boolean;
};

type AutoLoginOptions = {
  preferredEmail?: string;
  password?: string;
  timeoutMs: number;
};

export type AutoGoogleLoginReason =
  | 'google_email_required'
  | 'google_password_required'
  | 'google_additional_verification_required'
  | 'google_login_timeout';

export type AutoGoogleLoginOutcome = {
  target: Target;
  ready: boolean;
  selectedEmail?: string;
  reason?: AutoGoogleLoginReason;
  loginHostSeen: boolean;
};

export const DEFAULT_DEMO_GOOGLE_EMAIL = 'allen@aglit.ai';

const GOOGLE_ACCOUNT_CHOOSER_BASE = 'https://accounts.google.com/AccountChooser';
const POLL_INTERVAL_MS = 1000;
const SCRIPTABLE_PAGE_PROTOCOL_RE = /^https?:\/\//i;

const toNonEmptyString = (value: unknown): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
};

const toTabId = (value: unknown): string | number | undefined => {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return Math.trunc(value);
  }
  const text = toNonEmptyString(value);
  if (!text) return undefined;
  return /^\d+$/.test(text) ? Number(text) : text;
};

const parseScriptPayload = (payload: Record<string, unknown>): Record<string, unknown> =>
  ((payload.returnValue as Record<string, unknown>) ||
    (payload.result as Record<string, unknown>) ||
    payload) as Record<string, unknown>;

const normalizeUrl = (value: unknown): string | undefined => {
  const text = toNonEmptyString(value);
  return text ? text.trim() : undefined;
};

const urlHost = (value: unknown): string | undefined => {
  const normalized = normalizeUrl(value);
  if (!normalized) return undefined;
  try {
    return new URL(normalized).hostname.toLowerCase();
  } catch {
    return undefined;
  }
};

const isScriptablePageUrl = (value: unknown): boolean => {
  const url = normalizeUrl(value);
  return Boolean(url && SCRIPTABLE_PAGE_PROTOCOL_RE.test(url));
};

const tabWindowId = (value: BrowserTabLike): string | undefined =>
  toNonEmptyString(value.windowId) ?? toNonEmptyString(value.window);

const tabIdentifier = (value: BrowserTabLike): string | number | undefined =>
  toTabId(value.tabId ?? value.id);

const tabIsActive = (value: BrowserTabLike): boolean =>
  value.isActive === true || value.active === true;

const hostMatches = (tab: BrowserTabLike, preferredHost?: string): boolean => {
  if (!preferredHost) return false;
  const host = urlHost(tab.url);
  if (!host) return false;
  return host === preferredHost || host.endsWith(`.${preferredHost}`);
};

export const pickScriptableTab = (
  tabs: BrowserTabLike[],
  currentTarget: Target,
  preferredUrl?: string
): Target => {
  const preferredHost = urlHost(preferredUrl);
  const currentWindowId = currentTarget.windowId;
  const exactTab =
    currentTarget.tabId !== undefined
      ? tabs.find(entry => {
          const entryTabId = tabIdentifier(entry);
          return entryTabId !== undefined && String(entryTabId) === String(currentTarget.tabId);
        })
      : undefined;

  const matchingHostTabs = tabs.filter(
    entry => isScriptablePageUrl(entry.url) && hostMatches(entry, preferredHost)
  );
  const matchingWindowTabs = tabs.filter(
    entry =>
      isScriptablePageUrl(entry.url) && currentWindowId && tabWindowId(entry) === currentWindowId
  );
  const activeScriptableTab = tabs.find(
    entry => isScriptablePageUrl(entry.url) && tabIsActive(entry)
  );
  const fallbackScriptableTab = tabs.find(entry => isScriptablePageUrl(entry.url));

  const chosenTab =
    exactTab ??
    matchingHostTabs.find(tabIsActive) ??
    matchingHostTabs[0] ??
    matchingWindowTabs.find(tabIsActive) ??
    matchingWindowTabs[0] ??
    (currentTarget.tabId === undefined ? activeScriptableTab : undefined) ??
    (currentTarget.tabId === undefined ? fallbackScriptableTab : undefined);

  if (!chosenTab) {
    return currentTarget;
  }

  const chosenTabId = tabIdentifier(chosenTab);
  return {
    tabId: chosenTabId ?? currentTarget.tabId,
    windowId: tabWindowId(chosenTab) ?? currentTarget.windowId,
  };
};

export const resolvePreferredGoogleEmail = (
  inputValue: unknown,
  toolSpecificEnvPrefix: string
): string => {
  const explicit =
    toNonEmptyString(inputValue) ||
    toNonEmptyString(process.env[`${toolSpecificEnvPrefix}_GOOGLE_EMAIL`]) ||
    toNonEmptyString(process.env.AGLIT_E2E_GOOGLE_EMAIL) ||
    toNonEmptyString(process.env.GOOGLE_EMAIL);
  return explicit || DEFAULT_DEMO_GOOGLE_EMAIL;
};

export const resolveGooglePassword = (
  inputValue: unknown,
  toolSpecificEnvPrefix: string
): string | undefined =>
  toNonEmptyString(inputValue) ||
  toNonEmptyString(process.env[`${toolSpecificEnvPrefix}_GOOGLE_PASSWORD`]) ||
  toNonEmptyString(process.env.AGLIT_E2E_GOOGLE_PASSWORD) ||
  toNonEmptyString(process.env.GOOGLE_PASSWORD);

export const clickVisibleGoogleSignInControl = async (
  browserCall: BrowserCall,
  target: Target,
  toTargetArgs: (target: Target) => Record<string, unknown>,
  reasonPrefix: string
): Promise<boolean> => {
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
      timeout: 8000,
    },
    `${reasonPrefix}: click in-page google sign-in`,
    15000
  ).catch(() => ({}) as Record<string, unknown>);

  return parseScriptPayload(payload).clicked === true;
};

export const waitForScriptableTargetPage = async (
  browserCall: BrowserCall,
  target: Target,
  toTargetArgs: (target: Target) => Record<string, unknown>,
  reasonPrefix: string,
  timeoutMs = 20_000,
  preferredUrl?: string
): Promise<Target> => {
  const startedAt = Date.now();
  let currentTarget = target;

  while (Date.now() - startedAt < timeoutMs) {
    const payload = await browserCall(
      'list_tabs',
      {
        ...toTargetArgs(currentTarget),
        includeAllWindows: true,
      },
      `${reasonPrefix}: wait for scriptable tab`,
      Math.min(timeoutMs, 20_000)
    ).catch(() => ({}) as Record<string, unknown>);

    const parsed = parseScriptPayload(payload);
    const tabs = Array.isArray(parsed.tabs) ? (parsed.tabs as BrowserTabLike[]) : [];
    currentTarget = pickScriptableTab(tabs, currentTarget, preferredUrl);
    const chosenTab =
      currentTarget.tabId !== undefined
        ? tabs.find(entry => {
            const entryTabId = tabIdentifier(entry);
            return entryTabId !== undefined && String(entryTabId) === String(currentTarget.tabId);
          })
        : undefined;

    if (isScriptablePageUrl(chosenTab?.url)) {
      return currentTarget;
    }

    await new Promise(resolve => setTimeout(resolve, POLL_INTERVAL_MS));
  }

  return currentTarget;
};

const openGoogleAccountChooser = async (
  browserCall: BrowserCall,
  target: Target,
  toTargetArgs: (target: Target) => Record<string, unknown>,
  continueUrl: string,
  reasonPrefix: string
): Promise<Target> => {
  const chooserUrl = `${GOOGLE_ACCOUNT_CHOOSER_BASE}?continue=${encodeURIComponent(continueUrl)}`;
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
    35000
  );

  const parsed = parseScriptPayload(payload);
  return {
    tabId: toTabId(parsed.targetTabId ?? parsed.tabId ?? parsed.tab) ?? target.tabId,
    windowId:
      toNonEmptyString(parsed.targetWindowId) ||
      toNonEmptyString(parsed.windowId) ||
      toNonEmptyString(parsed.window) ||
      target.windowId,
  };
};

const navigateTarget = async (
  browserCall: BrowserCall,
  target: Target,
  toTargetArgs: (target: Target) => Record<string, unknown>,
  url: string,
  reasonPrefix: string
): Promise<Target> => {
  const payload = await browserCall(
    'navigate',
    {
      ...toTargetArgs(target),
      url,
      openInBackground: true,
      background: true,
      active: false,
    },
    `${reasonPrefix}: navigate target`,
    35_000
  );

  const parsed = parseScriptPayload(payload);
  return {
    tabId: toTabId(parsed.targetTabId ?? parsed.tabId ?? parsed.tab) ?? target.tabId,
    windowId:
      toNonEmptyString(parsed.targetWindowId) ||
      toNonEmptyString(parsed.windowId) ||
      toNonEmptyString(parsed.window) ||
      target.windowId,
  };
};

const readAuthProbe = async (
  browserCall: BrowserCall,
  target: Target,
  toTargetArgs: (target: Target) => Record<string, unknown>,
  reasonPrefix: string
): Promise<AuthProbe | null> => {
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
          "verify it's you",
          '2-step verification',
          'two-step verification',
          'confirm your recovery email',
          'security challenge',
          'wrong password',
          'try another way'
        ];
        const challengeDetected = challengePatterns.some((pattern) => bodyText.includes(pattern));
        const title = normalize(document.title || '');
        const authSuccessDetected =
          title.includes('authentication successful') ||
          bodyText.includes('authentication successful') ||
          bodyText.includes('complete authentication in the desktop app') ||
          bodyText.includes('close this window and return to the app') ||
          Boolean(window.localStorage?.getItem?.('oauth_success'));
        const hasChooserOptions = chooserEmails.length > 0 || chooserNodes.length > 0;
        return {
          host,
          url,
          hasChooserOptions,
          chooserEmails,
          hasEmailInput,
          hasPasswordInput,
          challengeDetected,
          authSuccessDetected
        };
      })()`,
      timeout: 10000,
    },
    `${reasonPrefix}: read auth probe`,
    15000
  ).catch(() => ({}) as Record<string, unknown>);

  const parsed = parseScriptPayload(payload);
  if (!parsed || typeof parsed !== 'object') return null;

  return {
    host: toNonEmptyString(parsed.host) || '',
    url: toNonEmptyString(parsed.url) || '',
    hasChooserOptions: parsed.hasChooserOptions === true,
    chooserEmails: Array.isArray(parsed.chooserEmails)
      ? parsed.chooserEmails
          .map(value => toNonEmptyString(value))
          .filter((value): value is string => Boolean(value))
      : [],
    hasEmailInput: parsed.hasEmailInput === true,
    hasPasswordInput: parsed.hasPasswordInput === true,
    challengeDetected: parsed.challengeDetected === true,
    authSuccessDetected: parsed.authSuccessDetected === true,
  };
};

const clickGoogleAccount = async (
  browserCall: BrowserCall,
  target: Target,
  toTargetArgs: (target: Target) => Record<string, unknown>,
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
              (email === ${JSON.stringify(DEFAULT_DEMO_GOOGLE_EMAIL)} ? 20 : 0) +
              (label.includes('use another account') ? -40 : 0);
            return { node, email, score };
          })
          .filter((entry) => entry.score > -20);
        if (!candidates.length) return { clicked: false };
        candidates.sort((a, b) => b.score - a.score);
        const chosen = candidates[0];
        if (!chosen) return { clicked: false };
        chosen.node.click();
        return { clicked: true, selectedEmail: chosen.email || '' };
      })()`,
      timeout: 10000,
    },
    `${reasonPrefix}: click google account`,
    15000
  ).catch(() => ({}) as Record<string, unknown>);

  const parsed = parseScriptPayload(payload);
  return {
    clicked: parsed.clicked === true,
    selectedEmail: toNonEmptyString(parsed.selectedEmail),
  };
};

const fillGoogleEmail = async (
  browserCall: BrowserCall,
  target: Target,
  toTargetArgs: (target: Target) => Record<string, unknown>,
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
      timeout: 10000,
    },
    `${reasonPrefix}: focus google email`,
    15000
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
      15000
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
      timeout: 10000,
    },
    `${reasonPrefix}: submit google email`,
    15000
  ).catch(() => ({}) as Record<string, unknown>);

  return parseScriptPayload(click).ok === true;
};

const fillGooglePassword = async (
  browserCall: BrowserCall,
  target: Target,
  toTargetArgs: (target: Target) => Record<string, unknown>,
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
      timeout: 10000,
    },
    `${reasonPrefix}: focus google password`,
    15000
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
      15000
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
      timeout: 10000,
    },
    `${reasonPrefix}: submit google password`,
    15000
  ).catch(() => ({}) as Record<string, unknown>);

  return parseScriptPayload(click).ok === true;
};

export const autoCompleteGoogleSignIn = async (options: {
  browserCall: BrowserCall;
  target: Target;
  toTargetArgs: (target: Target) => Record<string, unknown>;
  reasonPrefix: string;
  continueUrl: string;
  isReady: ReadyCheck;
  clickGoogleSignIn?: ClickGoogleSignIn;
  preferDirectAccountChooser?: boolean;
  login: AutoLoginOptions;
}): Promise<AutoGoogleLoginOutcome> => {
  const {
    browserCall,
    toTargetArgs,
    reasonPrefix,
    continueUrl,
    isReady,
    clickGoogleSignIn,
    preferDirectAccountChooser = false,
    login,
  } = options;
  let target = options.target;
  let openedChooser = false;
  let selectedEmail: string | undefined;
  let loginHostSeen = false;
  const startedAt = Date.now();

  if (preferDirectAccountChooser) {
    target = await openGoogleAccountChooser(
      browserCall,
      target,
      toTargetArgs,
      continueUrl,
      reasonPrefix
    );
    target = await waitForScriptableTargetPage(
      browserCall,
      target,
      toTargetArgs,
      reasonPrefix,
      20_000,
      continueUrl
    );
    openedChooser = true;
    await new Promise(resolve => setTimeout(resolve, POLL_INTERVAL_MS));
  } else if (clickGoogleSignIn) {
    await clickGoogleSignIn(target, reasonPrefix).catch(() => false);
  }

  while (Date.now() - startedAt < login.timeoutMs) {
    if (await isReady(target, reasonPrefix)) {
      return { target, ready: true, selectedEmail, loginHostSeen };
    }

    const probe = await readAuthProbe(browserCall, target, toTargetArgs, reasonPrefix);
    if (!probe) {
      await new Promise(resolve => setTimeout(resolve, POLL_INTERVAL_MS));
      continue;
    }

    const onGoogleHost = probe.host.includes('accounts.google.com');
    if (onGoogleHost) loginHostSeen = true;

    if (probe.authSuccessDetected) {
      target = await navigateTarget(browserCall, target, toTargetArgs, continueUrl, reasonPrefix);
      target = await waitForScriptableTargetPage(
        browserCall,
        target,
        toTargetArgs,
        reasonPrefix,
        20_000,
        continueUrl
      );
      await new Promise(resolve => setTimeout(resolve, POLL_INTERVAL_MS));
      continue;
    }

    if (
      !onGoogleHost &&
      !probe.hasEmailInput &&
      !probe.hasPasswordInput &&
      !openedChooser &&
      Date.now() - startedAt > 2000
    ) {
      target = await openGoogleAccountChooser(
        browserCall,
        target,
        toTargetArgs,
        continueUrl,
        reasonPrefix
      );
      target = await waitForScriptableTargetPage(
        browserCall,
        target,
        toTargetArgs,
        reasonPrefix,
        20_000,
        continueUrl
      );
      openedChooser = true;
      await new Promise(resolve => setTimeout(resolve, POLL_INTERVAL_MS));
      continue;
    }

    if (probe.hasChooserOptions) {
      const picked = await clickGoogleAccount(
        browserCall,
        target,
        toTargetArgs,
        login.preferredEmail,
        reasonPrefix
      );
      if (picked.clicked) {
        selectedEmail = picked.selectedEmail || selectedEmail;
        await new Promise(resolve => setTimeout(resolve, POLL_INTERVAL_MS));
        continue;
      }
    }

    if (probe.hasEmailInput) {
      if (!login.preferredEmail) {
        return {
          target,
          ready: false,
          selectedEmail,
          reason: 'google_email_required',
          loginHostSeen,
        };
      }
      await fillGoogleEmail(browserCall, target, toTargetArgs, login.preferredEmail, reasonPrefix);
      await new Promise(resolve => setTimeout(resolve, POLL_INTERVAL_MS));
      continue;
    }

    if (probe.hasPasswordInput) {
      if (!login.password) {
        return {
          target,
          ready: false,
          selectedEmail,
          reason: 'google_password_required',
          loginHostSeen,
        };
      }
      await fillGooglePassword(browserCall, target, toTargetArgs, login.password, reasonPrefix);
      await new Promise(resolve => setTimeout(resolve, POLL_INTERVAL_MS));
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

    await new Promise(resolve => setTimeout(resolve, POLL_INTERVAL_MS));
  }

  return {
    target,
    ready: false,
    selectedEmail,
    reason: 'google_login_timeout',
    loginHostSeen,
  };
};
