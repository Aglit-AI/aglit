import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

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

type GoogleSession = {
  user?: {
    provider?: string;
    email?: string;
  };
  tokens?: {
    accessToken?: string;
    refreshToken?: string;
    scopes?: string[];
  };
  session?: {
    isActive?: boolean;
    lastActivity?: string;
    createdAt?: string;
  };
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

const DEFAULT_MANAGEMENT_API_BASE = 'https://app.aglit.ai/api/users';

const OAUTH_BASE_CANDIDATES = [
  process.env.AGLIT_OAUTH_BASE_URL,
  'http://localhost:49217',
  'http://localhost:49117',
].filter(Boolean) as string[];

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

const resolveManagementApiBase = (): string => {
  const explicit =
    toNonEmptyString(process.env.AGLIT_MANAGEMENT_API_BASE_URL) ||
    toNonEmptyString(process.env.AGLIT_MANAGEMENT_API_BASE);
  return explicit || DEFAULT_MANAGEMENT_API_BASE;
};

const resolveUserDataPaths = (): string[] => {
  const explicitUserDataPath = toNonEmptyString(process.env.AGLIT_USER_DATA_PATH);
  if (explicitUserDataPath) {
    return [path.join(explicitUserDataPath, 'oauth.json')];
  }

  if (process.platform === 'darwin') {
    return [
      path.join(os.homedir(), 'Library', 'Application Support', 'Aglit AI (Dev)', 'oauth.json'),
      path.join(os.homedir(), 'Library', 'Application Support', 'Aglit AI', 'oauth.json'),
    ];
  }

  if (process.platform === 'win32') {
    const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
    return [
      path.join(appData, 'Aglit AI (Dev)', 'oauth.json'),
      path.join(appData, 'Aglit AI', 'oauth.json'),
    ];
  }

  return [
    path.join(os.homedir(), '.config', 'Aglit AI (Dev)', 'oauth.json'),
    path.join(os.homedir(), '.config', 'Aglit AI', 'oauth.json'),
  ];
};

const listGoogleSessions = (): GoogleSession[] => {
  const files = resolveUserDataPaths();

  for (const filePath of files) {
    if (!fs.existsSync(filePath)) continue;

    try {
      const parsed = parseJsonMaybe(fs.readFileSync(filePath, 'utf8'));
      if (!isObjectRecord(parsed)) continue;

      const userSessions =
        (isObjectRecord(parsed.userSessions) ? parsed.userSessions : undefined) ||
        (isObjectRecord(parsed.sessions) && isObjectRecord(parsed.sessions.userSessions)
          ? parsed.sessions.userSessions
          : undefined);

      if (!isObjectRecord(userSessions)) continue;

      const sessions = Object.values(userSessions).filter(isObjectRecord) as GoogleSession[];

      const googleSessions = sessions.filter(session => {
        const provider = toNonEmptyString(session?.user?.provider).toLowerCase();
        if (provider !== 'google') return false;
        if (session?.session?.isActive === false) return false;
        return true;
      });

      if (googleSessions.length > 0) {
        googleSessions.sort((a, b) => {
          const aTime = new Date(
            toNonEmptyString(a?.session?.lastActivity) ||
              toNonEmptyString(a?.session?.createdAt) ||
              0
          ).getTime();
          const bTime = new Date(
            toNonEmptyString(b?.session?.lastActivity) ||
              toNonEmptyString(b?.session?.createdAt) ||
              0
          ).getTime();
          return bTime - aTime;
        });
        return googleSessions;
      }
    } catch {
      // Ignore invalid oauth.json payloads and continue fallback chain.
    }
  }

  return [];
};

const fetchGoogleOauthUrl = async (
  requestedScopes: string[] = []
): Promise<{ authUrl: string; sourceBaseUrl: string }> => {
  const normalizedScopes = dedupe(requestedScopes.map(scope => toNonEmptyString(scope)));
  for (const baseUrl of OAUTH_BASE_CANDIDATES) {
    try {
      const requestUrl = new URL('/oauth/google/auth-url', baseUrl);
      if (normalizedScopes.length > 0) {
        requestUrl.searchParams.set('scopes', normalizedScopes.join(','));
      }
      const response = await fetch(requestUrl.toString());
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

const refreshGoogleAccessToken = async (
  refreshToken: string,
  userEmail: string
): Promise<{ ok: true; accessToken: string } | { ok: false; error: string }> => {
  try {
    const response = await fetch(`${resolveManagementApiBase()}/refresh-token`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        refreshToken,
        provider: 'google',
        userEmail,
      }),
    });

    const raw = await response.text();
    const payload = (parseJsonMaybe(raw) || {}) as Record<string, unknown>;
    const accessToken =
      toNonEmptyString(payload.accessToken) ||
      toNonEmptyString((payload as Record<string, unknown>).access_token);

    if (!response.ok || !accessToken) {
      return {
        ok: false,
        error: sanitizeMessage(
          `refresh_token_failed status=${response.status} payload=${JSON.stringify(payload).slice(0, 500)}`
        ),
      };
    }

    return { ok: true, accessToken };
  } catch (error) {
    return {
      ok: false,
      error: sanitizeMessage(error instanceof Error ? error.message : String(error)),
    };
  }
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

  const sessions = listGoogleSessions();
  if (sessions.length === 0) {
    return {
      ok: false,
      reason: 'google_oauth_required',
      message: 'No active Google OAuth session found in local oauth storage.',
      needsUserAction: true,
    };
  }

  const session = sessions[0];
  const refreshToken = toNonEmptyString(session.tokens?.refreshToken);
  const storedAccessToken = toNonEmptyString(session.tokens?.accessToken);
  const userEmail =
    toNonEmptyString(session.user?.email) || toNonEmptyString(options.input.userEmail);

  let accessToken = '';
  let tokenSource = '';

  if (refreshToken) {
    const refreshed = await refreshGoogleAccessToken(refreshToken, userEmail);
    if (refreshed.ok) {
      accessToken = refreshed.accessToken;
      tokenSource = 'refresh_token';
    }
  }

  if (!accessToken && storedAccessToken) {
    accessToken = storedAccessToken;
    tokenSource = 'oauth_storage_access_token';
  }

  if (!accessToken) {
    return {
      ok: false,
      reason: 'google_oauth_required',
      message: 'No usable Google access token found in OAuth session.',
      needsUserAction: true,
      details: {
        hasRefreshToken: Boolean(refreshToken),
        hasStoredAccessToken: Boolean(storedAccessToken),
      },
    };
  }

  const verified = await verifyGoogleToken(accessToken);
  if (!verified.ok) {
    return {
      ok: false,
      reason: 'google_oauth_required',
      message: `Stored Google token is invalid: ${verified.error}`,
      needsUserAction: true,
      details: {
        tokenSource,
      },
    };
  }

  if (!hasAllScopes(verified.scopes, options.requiredScopes)) {
    return {
      ok: false,
      reason: 'google_scope_missing',
      message: `Google token is missing required scopes: ${options.requiredScopes.join(', ')}`,
      needsUserAction: true,
      details: {
        requiredScopes: options.requiredScopes,
        tokenScopes: verified.scopes,
        tokenSource,
      },
    };
  }

  return {
    ok: true,
    accessToken,
    source: tokenSource,
    scopes: verified.scopes,
    accountEmail: userEmail,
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

const buildOauthRequiredResult = async (params: {
  action: string;
  appId: string;
  message: string;
  requiredScopes?: string[];
  details?: Record<string, unknown>;
}): Promise<GoogleWorkspaceActionResult> => {
  const oauthLookup = await fetchGoogleOauthUrl(params.requiredScopes ?? []);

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

const buildScopeMissingResult = async (params: {
  action: string;
  appId: string;
  message: string;
  requiredScopes: string[];
  tokenScopes: string[];
}): Promise<GoogleWorkspaceActionResult> => {
  const oauthLookup = await fetchGoogleOauthUrl(params.requiredScopes);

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

  const requiredScopes = Array.isArray(methodSpec.scopes)
    ? dedupe(methodSpec.scopes.map(scope => toNonEmptyString(scope)))
    : [];

  const token = await resolveGoogleAccessToken({
    input: context.input,
    requiredScopes,
  });

  if (!token.ok) {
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
      });
    }
    return await buildOauthRequiredResult({
      action: context.action,
      appId,
      message: token.message,
      requiredScopes,
      details: token.details,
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
