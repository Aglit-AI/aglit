import { callLocalSdkHttp } from '@aglit-ai/sdk';
import { googleOauthBaseUrls } from './google-oauth-endpoint';
export type GoogleWorkspaceMethodSpec = {
  action: string;
  httpMethod: string;
  pathTemplate: string;
  flatPath?: string;
  description?: string;
  scopes?: string[];
  requestSchemaName?: string;
  responseSchemaName?: string;
  parameters?: {
    path?: {
      properties?: Record<string, unknown>;
      required?: string[];
    };
    query?: {
      properties?: Record<string, unknown>;
      required?: string[];
    };
  };
};

export type GoogleWorkspaceMethodCatalog = {
  toolId: string;
  appId: string;
  serviceName: string;
  serviceVersion: string;
  discoveryUrl: string;
  rootUrl: string;
  servicePath: string;
  generatedAt: string;
  methods: Record<string, GoogleWorkspaceMethodSpec>;
};

export type GoogleWorkspaceActionContext = {
  toolId: string;
  action: string;
  input: Record<string, unknown>;
};

export type GoogleWorkspaceActionResult = {
  success: boolean;
  action: string;
  appId: string;
  status?: number;
  data?: Record<string, unknown> | unknown[] | string | number | boolean | null;
  error?: string;
  reason?: string;
  needsUserAction?: boolean;
};

export type GoogleTokenResolution =
  | {
      ok: true;
      accessToken: string;
      source: string;
      scopes: string[];
      accountEmail: string;
    }
  | {
      ok: false;
      reason: string;
      message: string;
      needsUserAction: boolean;
      details?: Record<string, unknown>;
    };

const DRIVE_SCOPE_CANDIDATES = [
  'https://www.googleapis.com/auth/drive',
  'https://www.googleapis.com/auth/drive.file',
];

const canCreateGoogleDocViaDrive = (scopes: string[]): boolean =>
  DRIVE_SCOPE_CANDIDATES.some(scope => hasAllScopes(scopes, [scope]));

const createGoogleDocViaDrive = async (params: {
  context: GoogleWorkspaceActionContext;
  appId: string;
  accessToken: string;
  tokenScopes: string[];
  tokenSource: string;
  accountEmail: string;
}): Promise<GoogleWorkspaceActionResult> => {
  const body = isObjectRecord(params.context.input.body)
    ? params.context.input.body
    : isObjectRecord(params.context.input.request)
      ? params.context.input.request
      : {};
  const title =
    toNonEmptyString(body.title) ||
    toNonEmptyString((body as Record<string, unknown>).name) ||
    'Untitled document';

  let response: Response;
  try {
    response = await fetch(
      'https://www.googleapis.com/drive/v3/files?fields=id,name,mimeType,webViewLink',
      {
        method: 'POST',
        signal: AbortSignal.timeout(30_000),
        headers: {
          Authorization: `Bearer ${params.accessToken}`,
          Accept: 'application/json',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          name: title,
          mimeType: 'application/vnd.google-apps.document',
        }),
      }
    );
  } catch (error) {
    return {
      success: false,
      action: params.context.action,
      appId: params.appId,
      status: 0,
      error: sanitizeMessage(error instanceof Error ? error.message : String(error)),
      reason: 'google_api_network_error',
      data: {
        url: 'https://www.googleapis.com/drive/v3/files',
        method: 'POST',
      },
    };
  }

  const parsed = await readJsonResponse(response);
  const payload = parsed.parsed ?? parsed.raw;

  if (!response.ok) {
    const payloadRecord = isObjectRecord(parsed.parsed)
      ? (parsed.parsed as Record<string, unknown>)
      : ({} as Record<string, unknown>);
    const errorRecord = isObjectRecord(payloadRecord.error)
      ? (payloadRecord.error as Record<string, unknown>)
      : undefined;
    return {
      success: false,
      action: params.context.action,
      appId: params.appId,
      status: response.status,
      error: sanitizeMessage(
        toNonEmptyString(errorRecord?.message) ||
          toNonEmptyString(payloadRecord?.error_description) ||
          toNonEmptyString(payloadRecord?.message) ||
          `Google Drive create failed (${response.status})`
      ),
      reason: 'google_api_request_failed',
      data: {
        response: payload,
        url: 'https://www.googleapis.com/drive/v3/files',
        method: 'POST',
      },
    };
  }

  const responseRecord = isObjectRecord(parsed.parsed)
    ? (parsed.parsed as Record<string, unknown>)
    : {};
  const documentId = toNonEmptyString(responseRecord.id);
  const webViewLink =
    toNonEmptyString(responseRecord.webViewLink) ||
    (documentId ? `https://docs.google.com/document/d/${encodeURIComponent(documentId)}/edit` : '');

  return {
    success: true,
    action: params.context.action,
    appId: params.appId,
    status: response.status,
    data: {
      response: {
        ...responseRecord,
        documentId,
        title: toNonEmptyString(responseRecord.name) || title,
        webViewLink,
      },
      meta: {
        url: 'https://www.googleapis.com/drive/v3/files',
        method: 'POST',
        requiredScopes: ['https://www.googleapis.com/auth/drive.file'],
        tokenScopes: params.tokenScopes,
        tokenSource: params.tokenSource,
        accountEmail: params.accountEmail,
        fallbackMode: 'drive_create_google_doc',
      },
    },
  };
};

const OAUTH_BASE_CANDIDATES = googleOauthBaseUrls();

const ADMIN_POLICY_REGEX =
  /access blocked|app is blocked|blocked by your admin|administrator has not enabled|admin policy|workspace administrator|not available for your organization|authorization_requestdenied|forbidden/i;

const SCOPE_ERROR_REGEX =
  /insufficientpermissions|insufficient permission|missing_scope|request had insufficient authentication scopes/i;

const sanitizeMessage = (value: unknown): string =>
  String(value || '')
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [redacted]')
    .replace(/access_token=[^&\s]+/gi, 'access_token=[redacted]')
    .trim();

const toNonEmptyString = (value: unknown): string => {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : '';
};

const isObjectRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);

const parseJsonMaybe = (value: string): unknown => {
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
};

const dedupe = (values: string[]): string[] => Array.from(new Set(values.filter(Boolean)));

const normalizeScopes = (value: unknown): string[] => {
  if (Array.isArray(value)) {
    return dedupe(value.map(entry => toNonEmptyString(entry)));
  }
  const text = toNonEmptyString(value);
  if (!text) return [];
  return dedupe(
    text
      .split(/[\s,]+/)
      .map(entry => entry.trim())
      .filter(Boolean)
  );
};

const fetchGoogleOauthUrl = async (
  requestedScopes: string[] = [],
  preferredEmail = ''
): Promise<{ authUrl: string; sourceBaseUrl: string }> => {
  const normalizedScopes = dedupe(requestedScopes.map(scope => toNonEmptyString(scope)));
  for (const baseUrl of OAUTH_BASE_CANDIDATES) {
    try {
      const requestUrl = new URL('/oauth/google/auth-url', baseUrl);
      if (normalizedScopes.length > 0) {
        requestUrl.searchParams.set('scopes', normalizedScopes.join(','));
      }
      if (preferredEmail) requestUrl.searchParams.set('email', preferredEmail);
      const response = await fetch(requestUrl.toString(), { signal: AbortSignal.timeout(5_000) });
      if (!response.ok) continue;
      const payload = (await response.json().catch(() => ({}))) as Record<string, unknown>;
      const authUrl = toNonEmptyString(payload.authUrl);
      if (authUrl) {
        return { authUrl, sourceBaseUrl: baseUrl };
      }
    } catch {
      // Try next candidate.
    }
  }
  return { authUrl: '', sourceBaseUrl: '' };
};

const verifyGoogleToken = async (
  accessToken: string
): Promise<{ ok: true; scopes: string[] } | { ok: false; status: number; error: string }> => {
  try {
    const response = await fetch(
      `https://www.googleapis.com/oauth2/v1/tokeninfo?access_token=${encodeURIComponent(accessToken)}`,
      {
        signal: AbortSignal.timeout(10_000),
      }
    );

    const raw = await response.text();
    const payload = (parseJsonMaybe(raw) || {}) as Record<string, unknown>;

    if (!response.ok) {
      return {
        ok: false,
        status: response.status,
        error: sanitizeMessage(
          toNonEmptyString(payload.error_description) ||
            toNonEmptyString(payload.error) ||
            `tokeninfo_http_${response.status}`
        ),
      };
    }

    return {
      ok: true,
      scopes: normalizeScopes(payload.scope),
    };
  } catch (error) {
    return {
      ok: false,
      status: 0,
      error: sanitizeMessage(error instanceof Error ? error.message : String(error)),
    };
  }
};

const hasAllScopes = (actualScopes: string[], requiredScopes: string[]): boolean => {
  if (requiredScopes.length === 0) return true;
  const actual = dedupe(actualScopes.map(scope => toNonEmptyString(scope)));
  const hasScope = (requiredScope: string): boolean => {
    if (actual.includes(requiredScope)) return true;

    // Full drive/docs/sheets/slides scopes satisfy their narrower variants.
    if (
      requiredScope.startsWith('https://www.googleapis.com/auth/drive') &&
      actual.includes('https://www.googleapis.com/auth/drive')
    ) {
      return true;
    }
    if (
      requiredScope.startsWith('https://www.googleapis.com/auth/documents') &&
      actual.includes('https://www.googleapis.com/auth/documents')
    ) {
      return true;
    }
    if (
      requiredScope.startsWith('https://www.googleapis.com/auth/spreadsheets') &&
      actual.includes('https://www.googleapis.com/auth/spreadsheets')
    ) {
      return true;
    }
    if (
      requiredScope.startsWith('https://www.googleapis.com/auth/presentations') &&
      actual.includes('https://www.googleapis.com/auth/presentations')
    ) {
      return true;
    }
    return false;
  };

  return requiredScopes.every(scope => hasScope(scope));
};

// Google Discovery lists OAuth scopes as alternatives for a method, not a set
// that must all be granted together. Prefer the native service scope so a
// normal Sheets/Docs/Slides connection can use every action in that service.
const selectRequiredScopes = (toolId: string, scopes: string[]): string[] => {
  if (scopes.length === 0) return [];
  const serviceScope = {
    custom_web_google_sheets: 'https://www.googleapis.com/auth/spreadsheets',
    custom_web_google_docs: 'https://www.googleapis.com/auth/documents',
    custom_web_google_slides: 'https://www.googleapis.com/auth/presentations',
  }[toolId];
  return [serviceScope && scopes.includes(serviceScope) ? serviceScope : scopes[0]];
};

export const resolveGoogleAccessToken = async (options: {
  input: Record<string, unknown>;
  requiredScopes: string[];
}): Promise<GoogleTokenResolution> => {
  const explicitToken =
    toNonEmptyString(options.input.accessToken) ||
    toNonEmptyString(options.input.googleAccessToken);

  if (explicitToken) {
    const verified = await verifyGoogleToken(explicitToken);
    if (!verified.ok) {
      return {
        ok: false,
        reason: 'google_oauth_required',
        message: `Provided Google access token is invalid: ${verified.error}`,
        needsUserAction: true,
      };
    }
    if (!hasAllScopes(verified.scopes, options.requiredScopes)) {
      return {
        ok: false,
        reason: 'google_scope_missing',
        message: `Provided access token is missing required scopes: ${options.requiredScopes.join(', ')}`,
        needsUserAction: true,
        details: {
          requiredScopes: options.requiredScopes,
          tokenScopes: verified.scopes,
        },
      };
    }
    return {
      ok: true,
      accessToken: explicitToken,
      source: 'explicit_input_access_token',
      scopes: verified.scopes,
      accountEmail: toNonEmptyString(options.input.userEmail),
    };
  }

  const preferredEmail = toNonEmptyString(options.input.userEmail);
  let lastError = 'Google OAuth service is unavailable.';
  {
    try {
      const requestUrl = new URL('/oauth/google/workspace-token', 'http://localhost');
      requestUrl.searchParams.set('scopes', options.requiredScopes.join(','));
      if (preferredEmail) requestUrl.searchParams.set('email', preferredEmail);
      // SDK transport resolves the owning runtime and authenticates locally; never send
      // its credential to an arbitrary configured OAuth origin.
      const payload: unknown = await callLocalSdkHttp({
        method: 'GET',
        path: `${requestUrl.pathname}${requestUrl.search}`,
        signal: AbortSignal.timeout(8_000),
      });
      if (!isObjectRecord(payload)) {
        lastError = 'Google OAuth service returned an invalid response.';
        throw new Error(lastError);
      }
      if (payload.ok === true) {
        const accessToken = toNonEmptyString(payload.accessToken);
        const accountEmail = toNonEmptyString(payload.accountEmail);
        const scopes = normalizeScopes(payload.scopes);
        if (!accessToken || !accountEmail || !hasAllScopes(scopes, options.requiredScopes)) {
          lastError = 'Google OAuth service returned an incomplete token response.';
          throw new Error(lastError);
        }
        return {
          ok: true,
          accessToken,
          source: 'desktop_oauth_service',
          scopes,
          accountEmail,
        };
      }
      const reason = toNonEmptyString(payload.reason) || 'google_oauth_required';
      return {
        ok: false,
        reason,
        message: toNonEmptyString(payload.message) || 'Google authorization is required.',
        needsUserAction: reason !== 'google_account_selection_required',
        details: {
          tokenScopes: normalizeScopes(payload.tokenScopes),
          ...(Array.isArray(payload.accounts)
            ? {
                accounts: payload.accounts.filter(
                  (value): value is string => typeof value === 'string'
                ),
              }
            : {}),
        },
      };
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }
  }
  return {
    ok: false,
    reason: 'google_oauth_required',
    message: `Google OAuth service is unavailable: ${lastError}`,
    needsUserAction: true,
  };
};

const toPathToken = (value: unknown): string => {
  if (value === null || typeof value === 'undefined') return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return JSON.stringify(value);
};

const interpolatePathTemplate = (
  pathTemplate: string,
  pathParams: Record<string, unknown>,
  requiredParams: string[]
): { ok: true; path: string } | { ok: false; error: string } => {
  for (const requiredKey of requiredParams) {
    if (typeof pathParams[requiredKey] === 'undefined' || pathParams[requiredKey] === null) {
      return {
        ok: false,
        error: `Missing required path parameter: ${requiredKey}`,
      };
    }
  }

  const interpolated = pathTemplate.replace(
    /\{(\+)?([^}]+)\}/g,
    (_match, preserveReserved, keyName) => {
      const rawValue = toPathToken(pathParams[keyName]);
      if (!rawValue) return '';
      if (preserveReserved === '+') {
        return rawValue
          .split('/')
          .map(segment => encodeURIComponent(segment))
          .join('/');
      }
      return encodeURIComponent(rawValue);
    }
  );

  return { ok: true, path: interpolated };
};

const appendQueryParams = (
  url: URL,
  query: Record<string, unknown>,
  requiredParams: string[]
): { ok: true } | { ok: false; error: string } => {
  for (const requiredKey of requiredParams) {
    const value = query[requiredKey];
    const missing =
      typeof value === 'undefined' ||
      value === null ||
      (typeof value === 'string' && value.trim() === '');
    if (missing) {
      return {
        ok: false,
        error: `Missing required query parameter: ${requiredKey}`,
      };
    }
  }

  for (const [key, value] of Object.entries(query)) {
    if (typeof value === 'undefined' || value === null) continue;

    if (Array.isArray(value)) {
      for (const entry of value) {
        if (typeof entry === 'undefined' || entry === null) continue;
        url.searchParams.append(key, typeof entry === 'string' ? entry : JSON.stringify(entry));
      }
      continue;
    }

    if (typeof value === 'boolean' || typeof value === 'number' || typeof value === 'string') {
      url.searchParams.append(key, String(value));
      continue;
    }

    url.searchParams.append(key, JSON.stringify(value));
  }

  return { ok: true };
};

const extractInputQueryParams = (
  input: Record<string, unknown>,
  querySpec?: {
    properties?: Record<string, unknown>;
  }
): Record<string, unknown> => {
  const explicitQuery = isObjectRecord(input.query)
    ? { ...(input.query as Record<string, unknown>) }
    : {};

  const allowedTopLevelKeys = Object.keys(querySpec?.properties || {});
  if (allowedTopLevelKeys.length === 0) {
    return explicitQuery;
  }

  for (const key of allowedTopLevelKeys) {
    if (typeof explicitQuery[key] !== 'undefined') continue;
    if (typeof input[key] === 'undefined') continue;
    explicitQuery[key] = input[key];
  }

  return explicitQuery;
};

const readJsonResponse = async (response: Response): Promise<{ parsed: unknown; raw: string }> => {
  const raw = await response.text();
  const parsed = parseJsonMaybe(raw);
  return { parsed, raw };
};

export const buildOauthRequiredResult = async (params: {
  action: string;
  appId: string;
  message: string;
  requiredScopes?: string[];
  preferredEmail?: string;
  details?: Record<string, unknown>;
}): Promise<GoogleWorkspaceActionResult> => {
  const oauthLookup = await fetchGoogleOauthUrl(params.requiredScopes ?? [], params.preferredEmail);
  if (!oauthLookup.authUrl) {
    return {
      success: false,
      action: params.action,
      appId: params.appId,
      status: 503,
      reason: 'google_oauth_service_unavailable',
      needsUserAction: false,
      error: params.message,
      data: {
        recovery:
          'The local authorization service did not return an authorization URL. Repair the service route and retry; opening a generic Google sign-in page cannot grant this connector access.',
        ...(params.details || {}),
      },
    };
  }

  return {
    success: false,
    action: params.action,
    appId: params.appId,
    status: 401,
    needsUserAction: true,
    reason: 'google_oauth_required',
    error: params.message,
    data: {
      oauthUrl: oauthLookup.authUrl,
      oauthUrlSource: oauthLookup.sourceBaseUrl,
      ...(params.details || {}),
    },
  };
};

export const buildScopeMissingResult = async (params: {
  action: string;
  appId: string;
  message: string;
  requiredScopes: string[];
  tokenScopes: string[];
  preferredEmail?: string;
}): Promise<GoogleWorkspaceActionResult> => {
  // A scope upgrade must retain this account's existing grant. Otherwise adding
  // Sheets access replaces Drive access and the next upload asks for OAuth again.
  const requestedScopes = dedupe([...params.tokenScopes, ...params.requiredScopes]);
  const oauthLookup = await fetchGoogleOauthUrl(requestedScopes, params.preferredEmail);
  if (!oauthLookup.authUrl) {
    return {
      success: false,
      action: params.action,
      appId: params.appId,
      status: 503,
      needsUserAction: false,
      reason: 'google_oauth_service_unavailable',
      error: 'Google authorization service could not provide a scoped recovery URL.',
      data: { requiredScopes: params.requiredScopes, tokenScopes: params.tokenScopes },
    };
  }

  return {
    success: false,
    action: params.action,
    appId: params.appId,
    status: 403,
    needsUserAction: true,
    reason: 'google_scope_missing',
    error: params.message,
    data: {
      requiredScopes: params.requiredScopes,
      tokenScopes: params.tokenScopes,
      oauthUrl: oauthLookup.authUrl,
      oauthUrlSource: oauthLookup.sourceBaseUrl,
    },
  };
};

export const buildGoogleTokenFailureResult = async (params: {
  action: string;
  appId: string;
  token: Extract<GoogleTokenResolution, { ok: false }>;
  requiredScopes: string[];
  preferredEmail?: string;
}): Promise<GoogleWorkspaceActionResult> => {
  const { token, ...context } = params;
  if (token.reason === 'google_account_selection_required') {
    return {
      success: false,
      action: params.action,
      appId: params.appId,
      reason: token.reason,
      error: token.message,
      needsUserAction: false,
      data: token.details,
    };
  }
  return token.reason === 'google_scope_missing'
    ? buildScopeMissingResult({
        ...context,
        message: token.message,
        tokenScopes: normalizeScopes(token.details?.tokenScopes),
      })
    : buildOauthRequiredResult({ ...context, message: token.message, details: token.details });
};

const buildAdminPolicyRequiredResult = async (params: {
  action: string;
  appId: string;
  status: number;
  error: string;
  requiredScopes: string[];
  responsePayload: unknown;
}): Promise<GoogleWorkspaceActionResult> => {
  const oauthLookup = await fetchGoogleOauthUrl(params.requiredScopes);
  return {
    success: false,
    action: params.action,
    appId: params.appId,
    status: params.status,
    needsUserAction: true,
    reason: 'google_admin_policy_change_required',
    error: params.error,
    data: {
      requiredScopes: params.requiredScopes,
      oauthUrl: oauthLookup.authUrl,
      oauthUrlSource: oauthLookup.sourceBaseUrl,
      response: params.responsePayload,
      adminHelpLinks: {
        adminApiControls: 'https://admin.google.com/ac/owl/domainwidedelegation',
        cloudApiLibrary: 'https://console.developers.google.com/apis/library',
      },
    },
  };
};

const classifyError = (status: number, message: string): 'oauth' | 'scope' | 'admin' | 'other' => {
  const normalized = String(message || '').toLowerCase();
  if (status === 401) return 'oauth';
  if (status === 403 && SCOPE_ERROR_REGEX.test(normalized)) return 'scope';
  if (status === 403 && ADMIN_POLICY_REGEX.test(normalized)) return 'admin';
  return 'other';
};

export const executeGoogleWorkspaceApiAction = async (params: {
  context: GoogleWorkspaceActionContext;
  appId: string;
  methodCatalog: GoogleWorkspaceMethodCatalog;
}): Promise<GoogleWorkspaceActionResult> => {
  const { context, appId, methodCatalog } = params;
  const methodSpec = methodCatalog.methods[context.action];
  if (!methodSpec) {
    return {
      success: false,
      action: context.action,
      appId,
      status: 400,
      error: `Unsupported action "${context.action}" for ${context.toolId}.`,
      reason: 'unsupported_action',
    };
  }

  let requiredScopes = selectRequiredScopes(
    context.toolId,
    Array.isArray(methodSpec.scopes)
      ? dedupe(methodSpec.scopes.map(scope => toNonEmptyString(scope)))
      : []
  );

  let token = await resolveGoogleAccessToken({
    input: context.input,
    requiredScopes,
  });

  // Discovery method scopes are alternatives. Files created by this app can be
  // read/updated with drive.file; do not ask for full Sheets access unnecessarily.
  if (
    !token.ok &&
    token.reason !== 'google_account_selection_required' &&
    methodSpec.scopes?.includes('https://www.googleapis.com/auth/drive.file') &&
    !requiredScopes.includes('https://www.googleapis.com/auth/drive.file')
  ) {
    const fileToken = await resolveGoogleAccessToken({
      input: context.input,
      requiredScopes: ['https://www.googleapis.com/auth/drive.file'],
    });
    if (fileToken.ok) {
      token = fileToken;
      requiredScopes = ['https://www.googleapis.com/auth/drive.file'];
    }
  }

  if (!token.ok) {
    if (token.reason === 'google_account_selection_required') {
      return {
        success: false,
        action: context.action,
        appId,
        reason: token.reason,
        error: token.message,
        data: token.details,
      };
    }
    if (
      context.toolId === 'custom_web_google_docs' &&
      context.action === 'docs.documents.create' &&
      token.reason === 'google_scope_missing' &&
      canCreateGoogleDocViaDrive(normalizeScopes(token.details?.tokenScopes))
    ) {
      const driveFallbackToken = await resolveGoogleAccessToken({
        input: context.input,
        requiredScopes: ['https://www.googleapis.com/auth/drive.file'],
      });
      if (driveFallbackToken.ok) {
        return await createGoogleDocViaDrive({
          context,
          appId,
          accessToken: driveFallbackToken.accessToken,
          tokenScopes: driveFallbackToken.scopes,
          tokenSource: driveFallbackToken.source,
          accountEmail: driveFallbackToken.accountEmail,
        });
      }
    }
    if (token.reason === 'google_scope_missing') {
      return await buildScopeMissingResult({
        action: context.action,
        appId,
        message: token.message,
        requiredScopes,
        tokenScopes: normalizeScopes(token.details?.tokenScopes),
        preferredEmail: toNonEmptyString(context.input.userEmail),
      });
    }
    return await buildOauthRequiredResult({
      action: context.action,
      appId,
      message: token.message,
      requiredScopes,
      details: token.details,
      preferredEmail: toNonEmptyString(context.input.userEmail),
    });
  }

  const inputPathParams = isObjectRecord(context.input.pathParams)
    ? context.input.pathParams
    : ({} as Record<string, unknown>);
  const inputQueryParams = extractInputQueryParams(context.input, methodSpec.parameters?.query);

  const pathInterpolation = interpolatePathTemplate(
    toNonEmptyString(methodSpec.pathTemplate),
    inputPathParams,
    Array.isArray(methodSpec.parameters?.path?.required)
      ? methodSpec.parameters.path.required.map(value => String(value))
      : []
  );

  if (!pathInterpolation.ok) {
    return {
      success: false,
      action: context.action,
      appId,
      status: 400,
      error: pathInterpolation.error,
      reason: 'missing_required_path_params',
    };
  }

  const rootUrl = toNonEmptyString(methodCatalog.rootUrl) || 'https://www.googleapis.com/';
  const servicePath = toNonEmptyString(methodCatalog.servicePath);
  const baseUrl = new URL(servicePath || '', rootUrl);
  const finalUrl = new URL(pathInterpolation.path.replace(/^\/+/, ''), baseUrl);

  const queryResult = appendQueryParams(
    finalUrl,
    inputQueryParams,
    Array.isArray(methodSpec.parameters?.query?.required)
      ? methodSpec.parameters.query.required.map(value => String(value))
      : []
  );

  if (!queryResult.ok) {
    return {
      success: false,
      action: context.action,
      appId,
      status: 400,
      error: queryResult.error,
      reason: 'missing_required_query_params',
    };
  }

  const bodyValue =
    typeof context.input.body !== 'undefined'
      ? context.input.body
      : typeof context.input.request !== 'undefined'
        ? context.input.request
        : undefined;

  const init: RequestInit = {
    method: toNonEmptyString(methodSpec.httpMethod) || 'GET',
    signal: AbortSignal.timeout(30_000),
    headers: {
      Authorization: `Bearer ${token.accessToken}`,
      Accept: 'application/json',
    },
  };

  if (typeof bodyValue !== 'undefined' && init.method !== 'GET' && init.method !== 'DELETE') {
    (init.headers as Record<string, string>)['Content-Type'] = 'application/json';
    init.body = JSON.stringify(bodyValue);
  }

  let response: Response;
  try {
    response = await fetch(finalUrl.toString(), init);
  } catch (error) {
    return {
      success: false,
      action: context.action,
      appId,
      status: 0,
      error: sanitizeMessage(error instanceof Error ? error.message : String(error)),
      reason: 'google_api_network_error',
      data: {
        url: finalUrl.toString(),
        method: init.method,
      },
    };
  }

  const parsed = await readJsonResponse(response);
  const payload = parsed.parsed ?? parsed.raw;

  if (!response.ok) {
    const payloadRecord = isObjectRecord(parsed.parsed)
      ? (parsed.parsed as Record<string, unknown>)
      : ({} as Record<string, unknown>);
    const errorRecord = isObjectRecord(payloadRecord.error)
      ? (payloadRecord.error as Record<string, unknown>)
      : undefined;
    const errorMessage = sanitizeMessage(
      toNonEmptyString(errorRecord?.message) ||
        toNonEmptyString(payloadRecord?.error_description) ||
        toNonEmptyString(payloadRecord?.message) ||
        `Google API request failed (${response.status})`
    );

    const classification = classifyError(response.status, errorMessage);

    if (classification === 'oauth') {
      return await buildOauthRequiredResult({
        action: context.action,
        appId,
        message: errorMessage,
        preferredEmail: toNonEmptyString(context.input.userEmail),
        details: {
          status: response.status,
          requiredScopes,
        },
      });
    }

    if (classification === 'scope') {
      return await buildScopeMissingResult({
        action: context.action,
        appId,
        message: errorMessage,
        requiredScopes,
        tokenScopes: token.scopes,
        preferredEmail: toNonEmptyString(context.input.userEmail),
      });
    }

    if (classification === 'admin') {
      return await buildAdminPolicyRequiredResult({
        action: context.action,
        appId,
        status: response.status,
        error: errorMessage,
        requiredScopes,
        responsePayload: payload,
      });
    }

    return {
      success: false,
      action: context.action,
      appId,
      status: response.status,
      error: errorMessage,
      reason: 'google_api_request_failed',
      data: {
        response: payload,
        url: finalUrl.toString(),
        method: init.method,
      },
    };
  }

  return {
    success: true,
    action: context.action,
    appId,
    status: response.status,
    data: isObjectRecord(parsed.parsed)
      ? {
          response: parsed.parsed,
          meta: {
            url: finalUrl.toString(),
            method: init.method,
            requiredScopes,
            tokenScopes: token.scopes,
            tokenSource: token.source,
            accountEmail: token.accountEmail,
          },
        }
      : {
          response: payload,
          meta: {
            url: finalUrl.toString(),
            method: init.method,
            requiredScopes,
            tokenScopes: token.scopes,
            tokenSource: token.source,
            accountEmail: token.accountEmail,
          },
        },
  };
};
