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

type GoogleCredentialField = 'email' | 'password';

type AutoLoginOptions = {
  preferredEmail?: string;
  password?: string;
  timeoutMs: number;
  navigateAfterAuthSuccess?: boolean;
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

const clickResolvedGoogleControl = async (
  browserCall: BrowserCall,
  target: Target,
  toTargetArgs: (target: Target) => Record<string, unknown>,
  control: Record<string, unknown>,
  reason: string
): Promise<boolean> => {
  if (typeof control.x !== 'number' || typeof control.y !== 'number') return false;
  const result = await browserCall(
    'click',
    { ...toTargetArgs(target), x: control.x, y: control.y },
    reason,
    15000
  ).catch(() => null);
  return result !== null && result.success !== false && result.isError !== true;
};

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
  return explicit || '';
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
        const hasUseAnotherAccountControl = chooserNodes.some((node) => {
          const label = normalize(
            String(node.getAttribute('aria-label') || '') +
              ' ' +
              String(node.textContent || '')
          );
          return label.includes('use another account');
        });
        // The consent page also displays the chosen email. It is not an account chooser.
        const hasChooserOptions = host === 'accounts.google.com' &&
          (/accountchooser/i.test(location.pathname) || hasUseAnotherAccountControl) &&
          (chooserEmails.length > 0 || hasUseAnotherAccountControl);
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
            const useAnotherAccount = label.includes('use another account');
            const score =
              (email ? 8 : 0) +
              (preferred && email === preferred ? 80 : 0) +
              (useAnotherAccount ? 1 : 0) +
              (!email && !useAnotherAccount ? -100 : 0);
            return { node, email, score, useAnotherAccount };
          })
          .filter((entry) => entry.email === preferred || entry.useAnotherAccount);
        if (!candidates.length) return { clicked: false };
        candidates.sort((a, b) => b.score - a.score);
        const chosen = candidates[0];
        if (!chosen) return { clicked: false };
        chosen.node.scrollIntoView({ block: 'center', inline: 'center' });
        const rect = chosen.node.getBoundingClientRect();
        return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2, selectedEmail: chosen.email || '' };
      })()`,
      timeout: 10000,
    },
    `${reasonPrefix}: click google account`,
    15000
  ).catch(() => ({}) as Record<string, unknown>);

  const parsed = parseScriptPayload(payload);
  return {
    clicked: await clickResolvedGoogleControl(
      browserCall,
      target,
      toTargetArgs,
      parsed,
      `${reasonPrefix}: select google account`
    ),
    selectedEmail: toNonEmptyString(parsed.selectedEmail),
  };
};

const verifyGoogleCredentialField = async (
  browserCall: BrowserCall,
  target: Target,
  toTargetArgs: (target: Target) => Record<string, unknown>,
  selector: string,
  expectedValue: string,
  field: GoogleCredentialField,
  reasonPrefix: string
): Promise<boolean> => {
  const payload = await browserCall(
    'execute_javascript',
    {
      ...toTargetArgs(target),
      code: String.raw`(() => {
        const selector = ${JSON.stringify(selector)};
        const expectedLength = ${JSON.stringify(expectedValue.length)};
        const expectedEmail = ${field === 'email' ? JSON.stringify(expectedValue) : "''"};
        const field = ${JSON.stringify(field)};
        const input = document.querySelector(selector);
        if (!(input instanceof HTMLInputElement || input instanceof HTMLTextAreaElement)) {
          return { ok: false, reason: 'input_missing' };
        }
        const value = String(input.value || '');
        if (field === 'password') {
          return { ok: value.length === expectedLength, valueLength: value.length };
        }
        return { ok: value.trim().toLowerCase() === expectedEmail.trim().toLowerCase(), valueLength: value.length };
      })()`,
      timeout: 10000,
    },
    `${reasonPrefix}: verify google ${field} field`,
    15000
  ).catch(() => ({}) as Record<string, unknown>);

  return parseScriptPayload(payload).ok === true;
};

const typeGoogleCredentialField = async (
  browserCall: BrowserCall,
  target: Target,
  toTargetArgs: (target: Target) => Record<string, unknown>,
  selector: string,
  text: string,
  field: GoogleCredentialField,
  reasonPrefix: string
): Promise<boolean> => {
  const attempts: Array<{ args: Record<string, unknown>; label: string }> = [
    {
      label: 'selector',
      args: {
        ...toTargetArgs(target),
        selector,
        visibleOnly: true,
        clear: true,
        text,
        submit: false,
      },
    },
    {
      label: 'focused element',
      args: {
        ...toTargetArgs(target),
        clear: true,
        text,
        submit: false,
      },
    },
  ];

  for (const attempt of attempts) {
    await browserCall(
      'execute_javascript',
      {
        ...toTargetArgs(target),
        code: String.raw`(() => {
          const input = document.querySelector(${JSON.stringify(selector)});
          if (!(input instanceof HTMLElement)) return { ok: false };
          try { input.scrollIntoView({ block: 'center', inline: 'center' }); } catch {}
          input.focus?.();
          input.click?.();
          input.focus?.();
          return { ok: document.activeElement === input || input.contains(document.activeElement) };
        })()`,
        timeout: 10000,
      },
      `${reasonPrefix}: focus google ${field} before ${attempt.label} type`,
      15000
    ).catch(() => ({}) as Record<string, unknown>);

    try {
      await browserCall(
        'type_text',
        attempt.args,
        `${reasonPrefix}: type google ${field} with ${attempt.label}`,
        15000
      );
    } catch {
      continue;
    }

    if (
      await verifyGoogleCredentialField(
        browserCall,
        target,
        toTargetArgs,
        selector,
        text,
        field,
        reasonPrefix
      )
    ) {
      return true;
    }
  }

  if (field === 'password') {
    return false;
  }

  const jsSet = await browserCall(
    'execute_javascript',
    {
      ...toTargetArgs(target),
      code: String.raw`(() => {
        const selector = ${JSON.stringify(selector)};
        const value = ${JSON.stringify(text)};
        const input = document.querySelector(selector);
        if (!(input instanceof HTMLInputElement || input instanceof HTMLTextAreaElement)) {
          return { ok: false, reason: 'input_missing' };
        }
        try { input.scrollIntoView({ block: 'center', inline: 'center' }); } catch {}
        input.focus?.();
        const proto = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
        const descriptor = Object.getOwnPropertyDescriptor(proto, 'value');
        if (descriptor?.set) {
          descriptor.set.call(input, value);
        } else {
          input.value = value;
        }
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.dispatchEvent(new Event('change', { bubbles: true }));
        input.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: value.slice(-1) || 'a' }));
        input.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, key: value.slice(-1) || 'a' }));
        return { ok: String(input.value || '') === value, valueLength: String(input.value || '').length };
      })()`,
      timeout: 10000,
    },
    `${reasonPrefix}: set google ${field} with javascript fallback`,
    15000
  ).catch(() => ({}) as Record<string, unknown>);

  if (parseScriptPayload(jsSet).ok !== true) {
    return false;
  }

  return verifyGoogleCredentialField(
    browserCall,
    target,
    toTargetArgs,
    selector,
    text,
    field,
    reasonPrefix
  );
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

  const typed = await typeGoogleCredentialField(
    browserCall,
    target,
    toTargetArgs,
    selector,
    email,
    'email',
    reasonPrefix
  );
  if (!typed) {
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

  const typed = await typeGoogleCredentialField(
    browserCall,
    target,
    toTargetArgs,
    selector,
    password,
    'password',
    reasonPrefix
  );
  if (!typed) {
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

const clickGoogleConsentControl = async (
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
        for (const node of Array.from(document.querySelectorAll('input[type="checkbox"]'))) {
          if (!(node instanceof HTMLInputElement) || !visible(node) || !enabled(node) || node.checked) continue;
          const rect = node.getBoundingClientRect();
          return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
        }
        const candidates = Array.from(document.querySelectorAll('button, a, [role="button"], [role="link"]'))
          .filter((node) => node instanceof HTMLElement && visible(node) && enabled(node))
          .map((node) => {
            const label = normalize(
              String(node.getAttribute('aria-label') || '') +
                ' ' +
                String(node.getAttribute('id') || '') +
                ' ' +
                String(node.getAttribute('title') || '') +
                ' ' +
                String(node.textContent || '')
            );
            if (!label) return { node, label, score: -100 };
            if (/(cancel|back|deny|remove|delete|sign out|use another account)/.test(label)) {
              return { node, label, score: -100 };
            }
            let score = -1;
            if (/\bcontinue\b/.test(label)) score = 60;
            if (/\ballow\b|\bgrant\b|\bauthorize\b/.test(label)) score = 58;
            if (/\bnext\b/.test(label)) score = 52;
            if (/\badvanced\b/.test(label)) score = 50;
            if (/go to .*aglit|continue to .*aglit|back to .*aglit|aglit ai/.test(label)) score = 55;
            if (/i understand|confirm|select all/.test(label)) score = Math.max(score, 45);
            return { node, label, score };
          })
          .filter((entry) => entry.score >= 0)
          .sort((a, b) => b.score - a.score);
        const chosen = candidates[0];
        if (chosen) {
          try { chosen.node.scrollIntoView({ block: 'center', inline: 'center' }); } catch {}
          const rect = chosen.node.getBoundingClientRect();
          return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2, label: chosen.label };
        }
        return { clicked: false };
      })()`,
      timeout: 10000,
    },
    `${reasonPrefix}: click google consent control`,
    15000
  ).catch(() => ({}) as Record<string, unknown>);

  const parsed = parseScriptPayload(payload);
  return clickResolvedGoogleControl(
    browserCall,
    target,
    toTargetArgs,
    parsed,
    `${reasonPrefix}: confirm google sign-in`
  );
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
    if (onGoogleHost) {
      loginHostSeen = true;
      openedChooser = true;
    }

    if (probe.authSuccessDetected) {
      if (login.navigateAfterAuthSuccess === false) {
        return { target, ready: true, selectedEmail, loginHostSeen };
      }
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

    if (probe.hasChooserOptions) {
      if (!login.preferredEmail) {
        return {
          target,
          ready: false,
          selectedEmail,
          reason: 'google_email_required',
          loginHostSeen,
        };
      }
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

    if (onGoogleHost) {
      const advanced = await clickGoogleConsentControl(
        browserCall,
        target,
        toTargetArgs,
        reasonPrefix
      );
      if (advanced) {
        await new Promise(resolve => setTimeout(resolve, POLL_INTERVAL_MS));
        continue;
      }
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
