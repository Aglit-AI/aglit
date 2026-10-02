import type { P1BrowserNavigateInput, P1BrowserViewInput } from '@aglit-ai/types';
import { parseGoogleBrowserNavigateResponse } from './google-browser-navigation';
import {
  autoCompleteGoogleSignIn,
  resolveGooglePassword,
  resolvePreferredGoogleEmail,
} from './google-login-auto';
import {
  buildOauthRequiredResult,
  resolveGoogleAccessToken,
  type GoogleTokenResolution,
  type GoogleWorkspaceActionResult,
} from './google-workspace-api';

type RuntimeFns = {
  runTool: (request: {
    toolName: string;
    args: Record<string, unknown>;
    reason: string;
    timeoutMs?: number;
    hiddenFromConversation?: boolean;
  }) => Promise<unknown>;
  unwrapToolResult: (response: unknown) => any;
  sleep: (ms: number) => Promise<void>;
};

type Target = {
  tabId?: string | number;
  appId?: string;
};

type NavigationOverrides = {
  browserType?: string;
  displayNumber?: number;
};

const DEFAULT_GOOGLE_OAUTH_BROWSER_TYPE = 'chrome';

const resolveGoogleOauthBrowserType = (value: unknown): 'chrome' | 'safari' => {
  const normalized = toNonEmptyString(value)?.toLowerCase();
  return normalized === 'safari' ? 'safari' : DEFAULT_GOOGLE_OAUTH_BROWSER_TYPE;
};

export type GoogleWorkspaceOauthRecoveryResult = {
  apiResult: GoogleWorkspaceActionResult;
  attempted: boolean;
  recovered: boolean;
  oauthUrl?: string;
  oauthTabId?: string | number;
  oauthViewStarted?: boolean;
  retries: number;
  login?: {
    preferredEmail?: string;
    selectedEmail?: string;
    loginHostSeen?: boolean;
    passwordToolUsed?: boolean;
    credentialSource?: string | null;
    reason?: string;
  };
};

const OAUTH_RECOVERY_REASONS = new Set(['google_oauth_required', 'google_scope_missing']);

const isObjectRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);

const toNonEmptyString = (value: unknown): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
};

const toDataRecord = (value: unknown): Record<string, unknown> | undefined => {
  if (typeof value === 'undefined') return undefined;
  if (isObjectRecord(value)) return value;
  return { value };
};

const toTabId = (value: unknown): string | number | undefined => {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return Math.trunc(value);
  }
  const text = toNonEmptyString(value);
  if (!text) return undefined;
  return /^\d+$/.test(text) ? Number(text) : text;
};

const parsePayload = (value: any): any =>
  value?.returnValue ?? value?.structuredResponse?.result ?? value?.result ?? value;

const browserCall = async (
  runtime: RuntimeFns,
  action: string,
  args: Record<string, unknown>,
  reason: string,
  timeoutMs = 30_000
): Promise<Record<string, unknown>> => {
  const response = await runtime.runTool({
    toolName: 'p1_browser',
    args: { action, ...args },
    reason,
    timeoutMs,
    hiddenFromConversation: true,
  });
  return (runtime.unwrapToolResult(response) || {}) as Record<string, unknown>;
};

const readPageInfo = async (
  runtime: RuntimeFns,
  target: Target,
  reasonPrefix: string
): Promise<{ url?: string; title?: string; host?: string }> => {
  if (target.tabId === undefined) return {};
  const payload = await browserCall(
    runtime,
    'execute_javascript',
    {
      tabId: target.tabId,
      code: `(() => ({
        url: String(location.href || ''),
        title: String(document.title || ''),
        host: String(location.hostname || '').toLowerCase()
      }))()`,
    },
    `${reasonPrefix}: inspect oauth page`,
    15_000
  ).catch(() => ({}));
  const parsed = parsePayload(payload);
  return {
    url: toNonEmptyString(parsed?.url),
    title: toNonEmptyString(parsed?.title),
    host: toNonEmptyString(parsed?.host),
  };
};

const parsePasswordToolResult = (value: unknown): Record<string, unknown> | undefined => {
  if (!isObjectRecord(value)) return undefined;
  const meta = isObjectRecord(value._meta) ? value._meta : undefined;
  const nested = meta && isObjectRecord(meta.result) ? meta.result : undefined;
  if (nested) return nested;
  const result = isObjectRecord(value.result) ? value.result : undefined;
  const content = Array.isArray(value.content) ? value.content : [];
  for (const entry of content) {
    if (!isObjectRecord(entry) || typeof entry.text !== 'string') continue;
    try {
      const parsed = JSON.parse(entry.text);
      if (isObjectRecord(parsed)) {
        return parsed;
      }
    } catch {
      // Ignore unstructured text content.
    }
  }
  return result || value;
};

const resolveGoogleLoginCredential = async (params: {
  runtime: RuntimeFns;
  preferredEmail: string;
  explicitPassword?: string;
}): Promise<{ email: string; password?: string; source?: string; passwordToolUsed: boolean }> => {
  if (params.explicitPassword) {
    return {
      email: params.preferredEmail,
      password: params.explicitPassword,
      source: 'input',
      passwordToolUsed: false,
    };
  }

  try {
    const response = await params.runtime.runTool({
      toolName: 'p1_passwords',
      args: {
        website: 'google',
        username: params.preferredEmail,
      },
      reason: 'Retrieve configured Google credentials for expected OAuth recovery.',
      timeoutMs: 20_000,
      hiddenFromConversation: true,
    });
    const unwrapped = params.runtime.unwrapToolResult(response);
    const result = parsePasswordToolResult(unwrapped);
    const password = toNonEmptyString(result?.password);
    const username = toNonEmptyString(result?.username) || params.preferredEmail;
    const source = toNonEmptyString(result?.source);
    if (result?.success === true && password) {
      return {
        email: username,
        password,
        source,
        passwordToolUsed: true,
      };
    }
  } catch {
    // The structured recovery result below reports the missing credential without exposing secrets.
  }

  return {
    email: params.preferredEmail,
    passwordToolUsed: true,
  };
};

const isOauthRecoveryNeeded = (result: GoogleWorkspaceActionResult): boolean => {
  const reason = toNonEmptyString(result.reason);
  return result.needsUserAction === true && Boolean(reason && OAUTH_RECOVERY_REASONS.has(reason));
};

const resolveOauthUrl = (result: GoogleWorkspaceActionResult): string | undefined => {
  const data = toDataRecord(result.data);
  return toNonEmptyString(data?.oauthUrl);
};

export const recoverGoogleWorkspaceOauth = async (params: {
  input: Record<string, unknown>;
  runtime: RuntimeFns;
  target: Target;
  navOverrides: NavigationOverrides;
  reasonPrefix: string;
  initialResult: GoogleWorkspaceActionResult;
  retryApiAction: () => Promise<GoogleWorkspaceActionResult>;
}): Promise<GoogleWorkspaceOauthRecoveryResult> => {
  if (!isOauthRecoveryNeeded(params.initialResult)) {
    return {
      apiResult: params.initialResult,
      attempted: false,
      recovered: false,
      retries: 0,
    };
  }

  const oauthUrl = resolveOauthUrl(params.initialResult);
  if (!oauthUrl) {
    return {
      apiResult: params.initialResult,
      attempted: false,
      recovered: false,
      retries: 0,
    };
  }

  let oauthTabId: string | number | undefined = params.target.tabId;
  const oauthBrowserType = resolveGoogleOauthBrowserType(params.navOverrides.browserType);
  const navigateRequest = {
    action: 'navigate',
    ...(params.target.tabId !== undefined ? { tabId: params.target.tabId } : {}),
    browserType: oauthBrowserType,
    ...(params.navOverrides.displayNumber !== undefined
      ? { displayNumber: params.navOverrides.displayNumber }
      : {}),
    url: oauthUrl,
    openInBackground: false,
  } satisfies P1BrowserNavigateInput;
  const navigateResult = await browserCall(
    params.runtime,
    navigateRequest.action,
    navigateRequest,
    `${params.reasonPrefix}: open oauth consent`,
    45_000
  )
    .then(parseGoogleBrowserNavigateResponse)
    .catch(() => null);
  if (navigateResult?.success) {
    const navigatedTabId = toTabId(navigateResult.tabId);
    if (navigatedTabId !== undefined) {
      oauthTabId = navigatedTabId;
    }
  }

  let oauthViewStarted = false;
  if (oauthTabId !== undefined) {
    const viewRequest = { action: 'view', tabId: oauthTabId } satisfies P1BrowserViewInput;
    const viewResult = await browserCall(
      params.runtime,
      viewRequest.action,
      viewRequest,
      `${params.reasonPrefix}: view oauth tab`,
      45_000
    ).catch(() => null);
    oauthViewStarted = Boolean(viewResult);
  }

  const preferredEmail = resolvePreferredGoogleEmail(
    params.input.userEmail ??
      params.input.email ??
      params.input.username ??
      params.input.googleEmail,
    'GOOGLE'
  );
  const credential = await resolveGoogleLoginCredential({
    runtime: params.runtime,
    preferredEmail,
    explicitPassword: resolveGooglePassword(params.input.googlePassword, 'GOOGLE'),
  });
  const loginMetadata = {
    preferredEmail: credential.email,
    passwordToolUsed: credential.passwordToolUsed,
    credentialSource: credential.source || null,
  };

  // An existing browser session may need only account selection or consent.
  // The sign-in helper requests a password only if Google actually shows that field.
  if (oauthTabId === undefined) {
    return {
      apiResult: params.initialResult,
      attempted: true,
      recovered: false,
      oauthUrl,
      oauthTabId,
      oauthViewStarted,
      retries: 0,
      login: {
        ...loginMetadata,
        reason: 'google_oauth_tab_missing',
      },
    };
  }

  const autoLogin = await autoCompleteGoogleSignIn({
    browserCall: (action, args, reason, timeoutMs) =>
      browserCall(params.runtime, action, args, reason, timeoutMs),
    target: { tabId: oauthTabId },
    toTargetArgs: nextTarget => ({
      ...(nextTarget.tabId !== undefined ? { tabId: nextTarget.tabId } : {}),
    }),
    reasonPrefix: params.reasonPrefix,
    continueUrl: oauthUrl,
    preferDirectAccountChooser: false,
    login: {
      preferredEmail: credential.email,
      password: credential.password,
      timeoutMs: 90_000,
      navigateAfterAuthSuccess: false,
    },
    isReady: async nextTarget => {
      const page = await readPageInfo(params.runtime, nextTarget, params.reasonPrefix);
      const host = page.host || '';
      return Boolean(page.url && !host.includes('accounts.google.com'));
    },
  });
  oauthTabId = autoLogin.target.tabId ?? oauthTabId;

  if (!autoLogin.ready) {
    return {
      apiResult: params.initialResult,
      attempted: true,
      recovered: false,
      oauthUrl,
      oauthTabId,
      oauthViewStarted,
      retries: 0,
      login: {
        ...loginMetadata,
        selectedEmail: autoLogin.selectedEmail,
        loginHostSeen: autoLogin.loginHostSeen,
        reason: autoLogin.reason || 'google_login_incomplete',
      },
    };
  }

  let latest = params.initialResult;
  let retries = 0;
  for (retries = 1; retries <= 6; retries += 1) {
    if (retries > 1) {
      await params.runtime.sleep(2_000);
    }
    latest = await params.retryApiAction();
    if (latest.success) {
      return {
        apiResult: latest,
        attempted: true,
        recovered: true,
        oauthUrl,
        oauthTabId,
        oauthViewStarted,
        retries,
        login: {
          ...loginMetadata,
          selectedEmail: autoLogin.selectedEmail,
          loginHostSeen: autoLogin.loginHostSeen,
        },
      };
    }
    if (!isOauthRecoveryNeeded(latest)) {
      break;
    }
  }

  return {
    apiResult: latest,
    attempted: true,
    recovered: false,
    oauthUrl,
    oauthTabId,
    oauthViewStarted,
    retries: Math.min(retries, 6),
    login: {
      ...loginMetadata,
      selectedEmail: autoLogin.selectedEmail,
      loginHostSeen: autoLogin.loginHostSeen,
      reason: toNonEmptyString(latest.reason) || 'google_oauth_retry_failed',
    },
  };
};

/** Recover authorization before a mutation, so retries cannot duplicate the mutation. */
export const resolveGoogleAccessTokenWithRecovery = async (params: {
  input: Record<string, unknown>;
  requiredScopes: string[];
  runtime: RuntimeFns;
  target: Target;
  navOverrides: NavigationOverrides;
  reasonPrefix: string;
  appId: string;
  action: string;
}): Promise<{ token: GoogleTokenResolution; failure?: GoogleWorkspaceActionResult }> => {
  let token = await resolveGoogleAccessToken(params);
  if (token.ok || !token.needsUserAction || !OAUTH_RECOVERY_REASONS.has(token.reason)) {
    return { token };
  }
  const initialResult = await buildOauthRequiredResult({
    action: params.action,
    appId: params.appId,
    message: token.message,
    requiredScopes: params.requiredScopes,
    preferredEmail: resolvePreferredGoogleEmail(
      params.input.userEmail ?? params.input.email ?? params.input.username ?? params.input.googleEmail,
      'GOOGLE'
    ),
    details: token.details,
  });
  const recovery = await recoverGoogleWorkspaceOauth({
    ...params,
    initialResult,
    retryApiAction: async () => {
      token = await resolveGoogleAccessToken(params);
      // Keep access tokens out of the recovery result and its audit metadata.
      return token.ok
        ? { success: true, appId: params.appId, action: params.action }
        : { ...initialResult, reason: token.reason, error: token.message };
    },
  });
  return { token, ...(!token.ok ? { failure: recovery.apiResult } : {}) };
};
