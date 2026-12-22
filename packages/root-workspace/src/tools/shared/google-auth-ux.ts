import { localAppRequestHeaders } from '../shared-runtime/runtime';
import { googleOauthBaseUrls } from './google-oauth-endpoint';
import {
  parseGoogleBrowserNavigateResponse,
  type GoogleBrowserNavigateRequest,
  type GoogleBrowserNavigateResponse,
} from './google-browser-navigation';
type RuntimeFns = {
  runTool: (request: {
    toolName: string;
    args: Record<string, unknown>;
    reason: string;
    timeoutMs?: number;
  }) => Promise<unknown>;
  unwrapToolResult: (response: unknown) => any;
};

type Target = {
  tabId?: string | number;
  appId?: string;
};

type AuthSignals = {
  pageUrl: string;
  pageTitle: string;
  loginHost: boolean;
  hasEmailInput: boolean;
  hasSignInControl: boolean;
  loginTextMatch: boolean;
  adminTextMatch: boolean;
  adminMatches: string[];
};

type OauthUrlLookup = {
  authUrl: string;
  sourceBaseUrl: string;
};

export type GoogleAuthUxResolution = {
  reason: 'google_oauth_required' | 'google_admin_policy_change_required';
  debugHint: string;
  data: Record<string, unknown>;
};

type GoogleAuthUxOptions = {
  runtime: RuntimeFns;
  target: Target;
  reasonPrefix: string;
  appName: string;
  continueUrl?: string;
  openOauthWhenLoginRequired?: boolean;
};

const OAUTH_BASE_CANDIDATES = googleOauthBaseUrls();

const ADMIN_HELP_LINKS = {
  adminApiControls: 'https://admin.google.com/ac/owl/domainwidedelegation',
  cloudApiLibrary: 'https://console.developers.google.com/apis/library',
};

const toNonEmptyString = (value: unknown): string => {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  return trimmed;
};

const toTabId = (value: unknown): string => {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(Math.trunc(value));
  }
  const text = toNonEmptyString(value);
  return text;
};

const parsePayload = (value: any): any =>
  value?.returnValue ?? value?.structuredResponse?.result ?? value?.result ?? value;

const browserCall = async (
  runtime: RuntimeFns,
  action: string,
  args: Record<string, unknown>,
  reason: string,
  timeoutMs = 30_000
): Promise<any> => {
  const response = await runtime.runTool({
    toolName: 'p1_browser_use',
    args: { action, ...args },
    reason,
    timeoutMs,
  });
  return runtime.unwrapToolResult(response) || {};
};

const withTimeout = async <T>(promise: Promise<T>, timeoutMs: number): Promise<T> => {
  let timer: NodeJS.Timeout | null = null;
  try {
    const timeoutPromise = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`timeout_${timeoutMs}ms`)), timeoutMs);
    });
    return await Promise.race([promise, timeoutPromise]);
  } finally {
    if (timer) clearTimeout(timer);
  }
};

const fetchGoogleOauthUrl = async (): Promise<OauthUrlLookup> => {
  for (const baseUrl of OAUTH_BASE_CANDIDATES) {
    try {
      const response = await withTimeout(fetch(`${baseUrl}/oauth/google/auth-url`, {
        headers: localAppRequestHeaders(baseUrl),
      }), 3_000);
      if (!response.ok) continue;
      const payload = (await response.json()) as Record<string, unknown>;
      const authUrl = toNonEmptyString(payload?.authUrl);
      if (authUrl) {
        return { authUrl, sourceBaseUrl: baseUrl };
      }
    } catch {
      // Try next candidate.
    }
  }
  return { authUrl: '', sourceBaseUrl: '' };
};

const accountChooserUrl = (continueUrl: string): string =>
  `https://accounts.google.com/AccountChooser?continue=${encodeURIComponent(continueUrl)}`;

const readAuthSignals = async (
  runtime: RuntimeFns,
  target: Target,
  reasonPrefix: string
): Promise<AuthSignals | null> => {
  const tabId = toTabId(target.tabId);
  if (!tabId) return null;

  const payload = await browserCall(
    runtime,
    'execute_javascript',
    {
      tabId,
      code: `(() => {
        const normalize = (value) => String(value || '').replace(/\\s+/g, ' ').trim().toLowerCase();
        const body = normalize(document.body?.innerText || '');
        const host = String(location.hostname || '').toLowerCase();
        const pageUrl = String(location.href || '');
        const pageTitle = String(document.title || '');
        const loginPatterns = [
          'sign in',
          'log in',
          'choose an account',
          'use your google account',
          'enter your email',
          'to continue to'
        ];
        const adminPatterns = [
          'access blocked',
          'app is blocked',
          'blocked by your admin',
          'administrator has not enabled',
          'service has been disabled',
          'contact your administrator',
          'admin policy',
          'not available for your organization',
          'workspace administrator',
          'error 403'
        ];
        const hasEmailInput = Boolean(
          document.querySelector('input[type="email"], input[name="identifier"], input#identifierId')
        );
        const hasSignInControl = Array.from(
          document.querySelectorAll('button, a, [role="button"]')
        ).some((node) => {
          const text = normalize(
            (node.innerText || '') ||
              node.getAttribute?.('aria-label') ||
              node.textContent ||
              ''
          );
          return text.includes('sign in') || text.includes('log in') || text.includes('choose account');
        });
        const loginTextMatch = loginPatterns.some((pattern) => body.includes(pattern));
        const adminMatches = adminPatterns.filter((pattern) => body.includes(pattern));
        return {
          pageUrl,
          pageTitle,
          loginHost: host.includes('accounts.google.com'),
          hasEmailInput,
          hasSignInControl,
          loginTextMatch,
          adminTextMatch: adminMatches.length > 0,
          adminMatches
        };
      })()`,
      timeout: 10_000,
    },
    `${reasonPrefix}: detect google auth state`,
    15_000
  ).catch(() => ({}));

  const parsed = parsePayload(payload);
  if (!parsed || typeof parsed !== 'object') return null;

  return {
    pageUrl: toNonEmptyString(parsed.pageUrl),
    pageTitle: toNonEmptyString(parsed.pageTitle),
    loginHost: parsed.loginHost === true,
    hasEmailInput: parsed.hasEmailInput === true,
    hasSignInControl: parsed.hasSignInControl === true,
    loginTextMatch: parsed.loginTextMatch === true,
    adminTextMatch: parsed.adminTextMatch === true,
    adminMatches: Array.isArray(parsed.adminMatches)
      ? parsed.adminMatches.map((value: unknown) => toNonEmptyString(value)).filter(Boolean)
      : [],
  };
};

const openOauthTab = async (
  runtime: RuntimeFns,
  oauthUrl: string,
  reasonPrefix: string
): Promise<{ opened: boolean; tabId: string; windowId: string; error: string }> => {
  if (!oauthUrl) {
    return { opened: false, tabId: '', windowId: '', error: 'missing_oauth_url' };
  }
  const request = {
    action: 'navigate',
    url: oauthUrl,
    openInBackground: false,
  } satisfies GoogleBrowserNavigateRequest;
  let parsed: GoogleBrowserNavigateResponse;
  try {
    const response = await browserCall(
      runtime,
      request.action,
      request,
      `${reasonPrefix}: open oauth`,
      35_000
    );
    parsed = parseGoogleBrowserNavigateResponse(response);
  } catch (error) {
    return { opened: false, tabId: '', windowId: '', error: String(error) };
  }
  if (!parsed.success) {
    return { opened: false, tabId: '', windowId: '', error: parsed.error ?? 'navigation_failed' };
  }
  return {
    opened: true,
    tabId: toTabId(parsed?.tabId || parsed?.targetTabId),
    windowId: toNonEmptyString(parsed?.windowId),
    error: '',
  };
};

export const maybeResolveGoogleAuthUx = async (
  options: GoogleAuthUxOptions
): Promise<GoogleAuthUxResolution | null> => {
  const {
    runtime,
    target,
    reasonPrefix,
    appName,
    continueUrl,
    openOauthWhenLoginRequired = true,
  } = options;
  const authSignals = await readAuthSignals(runtime, target, reasonPrefix);
  if (!authSignals) return null;

  const loginRequired =
    authSignals.loginHost ||
    authSignals.hasEmailInput ||
    authSignals.hasSignInControl ||
    authSignals.loginTextMatch;
  const adminActionRequired = authSignals.adminTextMatch;

  if (!loginRequired && !adminActionRequired) {
    return null;
  }

  if (adminActionRequired) {
    return {
      reason: 'google_admin_policy_change_required',
      debugHint:
        `${appName} appears blocked by Google Workspace admin policy. Ask admin to allow this app/service and enable required Google APIs/scopes. ` +
        'If still blocked, fallback to direct browser control with p1_browser_use in the opened tab.',
      data: {
        authUx: {
          appName,
          loginRequired,
          adminActionRequired: true,
          adminMatchedSignals: authSignals.adminMatches,
          pageUrl: authSignals.pageUrl,
          pageTitle: authSignals.pageTitle,
          adminHelpLinks: ADMIN_HELP_LINKS,
          fallbackToBrowserControl: true,
          llmFallbackHint:
            'Use p1_browser_use (navigate/query_dom/click/type_text/execute_javascript) directly in the current tab as fallback.',
        },
      },
    };
  }

  const oauthLookup = await fetchGoogleOauthUrl();
  const fallbackContinueUrl =
    toNonEmptyString(continueUrl) || authSignals.pageUrl || 'https://www.google.com/';
  const oauthUrl = oauthLookup.authUrl || accountChooserUrl(fallbackContinueUrl);
  const oauthOpen = openOauthWhenLoginRequired
    ? await openOauthTab(runtime, oauthUrl, reasonPrefix)
    : { opened: false, tabId: '', windowId: '', error: 'oauth_open_skipped' };

  return {
    reason: 'google_oauth_required',
    debugHint:
      `${appName} requires Google authentication. ` +
      `${oauthOpen.opened ? 'Opened OAuth page.' : 'Could not auto-open OAuth page.'} ` +
      'If auth still fails, fallback to direct browser control with p1_browser_use in the opened Google tab.',
    data: {
      authUx: {
        appName,
        loginRequired: true,
        adminActionRequired: false,
        oauthUrl,
        oauthUrlSource: oauthLookup.sourceBaseUrl || '',
        oauthOpened: oauthOpen.opened,
        oauthTabId: oauthOpen.tabId,
        oauthWindowId: oauthOpen.windowId,
        oauthOpenError: oauthOpen.error,
        continueUrl: fallbackContinueUrl,
        pageUrl: authSignals.pageUrl,
        pageTitle: authSignals.pageTitle,
        fallbackToBrowserControl: true,
        llmFallbackHint:
          'Use p1_browser_use (navigate/query_dom/click/type_text/execute_javascript) directly in the current tab as fallback.',
      },
    },
  };
};
