import type {
  ComputerMetricsSnapshot,
  CreateUserWithOAuthRequest,
  DeleteUserResponse,
  DeviceRegistrationRequest,
  DeviceRegistrationResponse,
  DeviceRegistrationResponse as PushDeviceRegistrationResponse,
  Plan,
  ProviderModelInfo,
  ProviderModelSettings,
  PushNotificationDeliveryResult,
  PushNotificationPayload,
  User,
} from '@aglit-ai/types';
import type { GeneratedPublicApiRoutes } from './generated-routes';

type MaybePromise<T> = T | Promise<T>;
export type HeadersInput = HeadersInit | undefined;
type QueryValue = string | number | boolean | null | undefined;
type QueryRecord = Record<string, QueryValue | QueryValue[]>;
type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
type TargetKind = 'api' | 'root';
type ResponseKind = 'json' | 'arrayBuffer' | 'text' | 'void';

export const PUBLIC_API_REMOTE_AUTH_SESSION_COOKIE = 'aglit_public_chat_session';
export const PUBLIC_API_REMOTE_AUTH_SESSION_HEADER = 'x-aglit-public-chat-session';
export const PUBLIC_API_REMOTE_AUTH_SESSION_QUERY_PARAM = 'sessionId';
export const PUBLIC_API_REMOTE_AUTH_USER_EMAIL_HEADER = 'x-aglit-user-email';

export type RemoteDesktopDevice = {
  deviceId: string;
  deviceName: string;
  enabled?: boolean;
  shared?: boolean;
  registeredAt?: string;
  lastUpdated?: string;
  lastSeen?: string;
};

export type PublicApiCompanyRole = {
  companyId?: string;
  organizationId?: string;
  teamId?: string;
  role?: 'admin' | 'owner' | 'member' | 'team_admin' | 'team_member' | null;
  companyName?: string;
  organizationName?: string;
  teamName?: string;
};

export type PublicApiPublishEligibility = {
  success: boolean;
  eligible: boolean;
  userEmail?: string | null;
  companyDomain?: string | null;
  companyId?: string | null;
  companyName?: string | null;
};

export type PublicApiReferenceSourceType = 'local_path' | 'zip_url' | 'package';

export type PublicApiScopedReference = {
  id: string;
  workspaceId?: string;
  slug?: string;
  displayName?: string;
  version?: string;
  sourceType?: PublicApiReferenceSourceType;
  source?: string;
  sourceReference?: string;
  artifactUrl?: string | null;
  scopeType?: 'company' | 'organization' | 'team';
  scopeId?: string;
  companyId?: string;
  companyName?: string;
  organizationId?: string;
  organizationName?: string;
  teamId?: string;
  teamName?: string;
  companyLogoUrl?: string;
  publishedAt?: string;
  updatedAt?: string;
  remoteAccessAllowedEmailPatterns?: string[];
};

export type PublicApiUserProfile = {
  id: string;
  email: string;
  firstName: string;
  lastName: string;
  profilePicture?: string;
  plan?: string;
  company?: {
    companyId: string;
    companyName?: string;
    organizationId?: string;
  };
};

export type PublicApiUserResponse = {
  user: PublicApiUserProfile;
};

export type PublicApiEmailCodeRequestResponse = {
  success: true;
  codeSent: true;
  expiresInSeconds: number;
};

export type PublicApiEmailDemoEligibilityResponse = {
  success: true;
  eligible: boolean;
  companyDomain: string | null;
  companyId?: string;
  companyName?: string;
};

export type PublicApiEmailVerifyCodeResponse = {
  user: User;
  sessionId: string;
  csrfToken: string;
  message: string;
  authMethod: 'email_code';
};

export type PublicApiSessionTransferResponse = {
  sessionId?: string;
  csrfToken?: string | null;
  accessToken?: string | null;
  refreshToken?: string | null;
  accessTokenExpiresAt?: string | null;
  [key: string]: unknown;
};

export type PublicApiXClientConfigResponse = {
  clientId: string;
  redirectUris: string[];
};

export type PublicApiMicrosoftClientConfigResponse = {
  clientId: string;
  tenantId: string;
  redirectUris: string[];
};

export type PublicApiXRequestTokenResponse = {
  oauthToken: string;
  oauthTokenSecret: string;
  authUrl: string;
};

export type PublicApiMetaExchangeResponse = {
  accessToken?: string;
  refreshToken?: string;
  expiresIn?: number;
  scopes?: string[];
  error?: string;
  message?: string;
  reason?: string;
  requiredEnv?: string[];
};

export type PublicApiRefreshTokenResponse = {
  accessToken: string;
  refreshToken?: string;
  expiresIn?: number;
  scopes?: string[];
  success: true;
  user?: User | null;
};

export type PublicApiDeleteAccountResponse = DeleteUserResponse;

export type PublicApiLogoutResponse = {
  success: boolean;
  message?: string;
};

export type PublicApiDeviceListResponse = {
  success: boolean;
  devices: RemoteDesktopDevice[];
  totalDevices: number;
};

export type PublicApiRemoteDeviceRegistrationInput = {
  deviceId: string;
  deviceName: string;
  tunnelUrl: string;
  enabled?: boolean;
  agentEmailBoxes?: unknown;
  appVersion?: string;
  platform?: 'mac' | 'win' | 'linux';
  specs?: Record<string, unknown>;
};

export type PublicApiDeviceMutationResponse = DeviceRegistrationResponse & {
  deviceName?: string;
  message?: string;
  totalDevices?: number;
};

export type PublicApiProviderSettingsResponse = {
  success: boolean;
  providerSettings?: ProviderModelSettings;
  error?: string;
  message?: string;
};

export type PublicApiProviderModelsResponse = {
  success: boolean;
  models?: Record<string, ProviderModelInfo[]>;
  error?: string;
  message?: string;
};

export type PublicApiComputerMetricsResponse = ComputerMetricsSnapshot & {
  success: boolean;
  error?: string;
  message?: string;
};

export type PublicApiPushDiagnosticResponse = {
  success?: boolean;
  message?: string;
};

export type PublicApiPushDeviceRegistrationResponse = PushDeviceRegistrationResponse;

export type PublicApiPushSendResponse = {
  success: boolean;
  sent: number;
  results: PushNotificationDeliveryResult[];
  error?: string;
};

export type PublicApiEffectiveReferencesResponse = {
  success: boolean;
  effectiveReferences?: PublicApiScopedReference[];
  deviceId?: string;
  error?: string;
};

export type PublicApiReferenceListResponse = {
  success: boolean;
  references?: PublicApiScopedReference[];
  effectiveReferences?: PublicApiScopedReference[];
  error?: string;
};

export type PublicApiReferenceMutationResponse = {
  success: boolean;
  reference?: PublicApiScopedReference;
  error?: string;
};

export type PublicApiReferenceHistoryResponse = {
  success: boolean;
  history?: Array<Record<string, unknown>>;
  error?: string;
};

export type PublicApiSubscriptionCheckoutResponse = {
  success: boolean;
  url?: string;
  seatWarning?: string;
  error?: string;
  errorCode?: string;
  message?: string;
  requiresReauth?: boolean;
};

export type PublicApiSubscriptionMutationResponse = {
  success: boolean;
  error?: string;
  message?: string;
  requiresReauth?: boolean;
  [key: string]: unknown;
};

export type PublicApiSubscriptionStatusResponse = {
  success: boolean;
  error?: string;
  message?: string;
  [key: string]: unknown;
};

export type PublicApiSubscriptionReceiptsResponse = {
  success?: boolean;
  error?: string;
  message?: string;
  receipts?: Array<Record<string, unknown>>;
  [key: string]: unknown;
};

export type PublicApiTelemetryRequest = {
  source: string;
  metrics?: Array<{
    metric: string;
    type: 'count' | 'gauge' | 'rate' | 'distribution';
    value: number;
    tags?: string[];
  }>;
  logs?: Array<{
    message: string;
    level?: 'info' | 'warn' | 'error';
    tags?: string[];
    attributes?: Record<string, unknown>;
  }>;
};

export type PublicApiTelemetryResponse = {
  success?: boolean;
  message?: string;
};

type PublicApiDemoRequestInput = { email: string };
type PublicApiCreateUserWithOAuthInput = CreateUserWithOAuthRequest;
export type PublicApiCreateUserWithOAuthResponse = {
  user: PublicApiUserResponse['user'];
  sessionId: string;
  message: string;
  accessToken?: string;
  refreshToken?: string;
  expiresIn?: number;
  accessTokenExpiresAt?: string;
  scopes?: string[];
  csrfToken?: string;
  seatWarning?: string;
};
type PublicApiDeleteAccountInput = { reason?: string };
type PublicApiPushDiagnosticInput = Record<string, unknown>;
type PublicApiPushSendInput = {
  payload?: PushNotificationPayload;
  perDevicePayloads?: Array<{ deviceId: string; payload: PushNotificationPayload }>;
};
type PublicApiMetaExchangeInput = {
  provider: 'facebook';
  authorizationCode: string;
  redirectUri: string;
};
type PublicApiCompaniesMembersInput = {
  companyId: string;
  limit?: number;
  cursor?: string | number;
};
type PublicApiCompaniesJoinOptionsInput = { companyId: string };
type PublicApiCompaniesJoinRequestsInput = {
  companyId: string;
  scopeType?: 'organization' | 'team';
  scopeId?: string;
  organizationId?: string;
};
type PublicApiJoinRequestRejectInput = { requestId: string; reason?: string };
type PublicApiSubscriptionCheckoutInput = {
  plan: Plan;
  redirectUri?: string;
  email?: string;
  googleAccessToken?: string;
  seatQuantity?: number;
  seatAction?: 'addSeats';
};
type PublicApiSubscriptionMutationInput = Record<string, unknown>;
export type PublicApiRoutes = GeneratedPublicApiRoutes;

export type PublicApiRoutePath = keyof PublicApiRoutes;
type SchemaPublicApiClientRoutePath = PublicApiRoutePath;
export type PublicApiRouteInput<Path extends PublicApiRoutePath> = PublicApiRoutes[Path]['input'];
export type PublicApiRouteOutput<Path extends PublicApiRoutePath> = PublicApiRoutes[Path]['output'];

type RouteSpec<Path extends PublicApiRoutePath> = {
  method: HttpMethod;
  target: TargetKind;
  responseKind: ResponseKind;
  buildPath: (input: PublicApiRouteInput<Path>) => string;
  buildQuery?: (input: PublicApiRouteInput<Path>) => QueryRecord | undefined;
  buildJsonBody?: (input: PublicApiRouteInput<Path>) => unknown;
  buildBody?: (input: PublicApiRouteInput<Path>) => BodyInit | undefined;
  buildHeaders?: (input: PublicApiRouteInput<Path>) => HeadersInput;
};

export type PublicApiHeaderResolver = <Path extends PublicApiRoutePath>(context: {
  path: Path;
  input: NoInfer<PublicApiRouteInput<Path>>;
  method: HttpMethod;
}) => MaybePromise<HeadersInput>;

export type PublicApiRequestPreparation = {
  headers?: HeadersInput;
  jsonBody?: unknown;
  body?: BodyInit;
};

export type PublicApiRequestPreparer = <Path extends PublicApiRoutePath>(context: {
  path: Path;
  input: NoInfer<PublicApiRouteInput<Path>>;
  method: HttpMethod;
  url: string;
  headers: Headers;
  jsonBody?: unknown;
  body?: BodyInit;
}) => MaybePromise<PublicApiRequestPreparation | void>;

export type PublicApiClientConfig = {
  baseUrl: string;
  fetch?: typeof fetch;
  credentials?: RequestCredentials;
  headers?: HeadersInput;
  resolveHeaders?: PublicApiHeaderResolver;
  prepareRequest?: PublicApiRequestPreparer;
};

export type PublicApiInvokeOptions = {
  signal?: AbortSignal;
  credentials?: RequestCredentials;
  headers?: HeadersInput;
  fetch?: typeof fetch;
  resolveHeaders?: PublicApiHeaderResolver;
  prepareRequest?: PublicApiRequestPreparer;
};

export type PublicApiRuntimeRouteDefinition = {
  path: PublicApiRoutePath;
  target: TargetKind;
  methods: HttpMethod[];
  description: string;
};

export class PublicApiClientError extends Error {
  readonly status: number;
  readonly path: PublicApiRoutePath;
  readonly url: string;
  readonly payload: unknown;

  constructor(options: {
    message: string;
    status: number;
    path: PublicApiRoutePath;
    url: string;
    payload: unknown;
  }) {
    super(options.message);
    this.name = 'PublicApiClientError';
    this.status = options.status;
    this.path = options.path;
    this.url = options.url;
    this.payload = options.payload;
  }
}

const trimTrailingSlashes = (value: string): string => value.replace(/\/+$/, '');

export const normalizePublicApiBaseUrl = (
  baseUrl: string
): { apiBaseUrl: string; rootBaseUrl: string } => {
  const trimmed = trimTrailingSlashes(baseUrl.trim());
  const apiMatch = trimmed.match(/^(.*?)(?:\/api(?:\/(?:users|companies|subscriptions))?)$/);
  if (apiMatch) {
    const rootBaseUrl = apiMatch[1];
    return {
      rootBaseUrl,
      apiBaseUrl: `${rootBaseUrl}/api`,
    };
  }

  const legacyMountMatch = trimmed.match(/^(.*?)(?:\/(?:users|companies|subscriptions))$/);
  if (legacyMountMatch) {
    const rootBaseUrl = legacyMountMatch[1];
    return {
      rootBaseUrl,
      apiBaseUrl: `${rootBaseUrl}/api`,
    };
  }

  return {
    rootBaseUrl: trimmed,
    apiBaseUrl: `${trimmed}/api`,
  };
};

const mergeHeaders = (...headerSets: HeadersInput[]): Headers => {
  const merged = new Headers();
  for (const headerSet of headerSets) {
    if (!headerSet) {
      continue;
    }
    const nextHeaders = new Headers(headerSet);
    nextHeaders.forEach((value, key) => {
      merged.set(key, value);
    });
  }
  return merged;
};

const buildQueryString = (query?: QueryRecord): string => {
  if (!query) {
    return '';
  }
  const params = new URLSearchParams();
  for (const [key, rawValue] of Object.entries(query)) {
    if (Array.isArray(rawValue)) {
      for (const entry of rawValue) {
        if (entry === null || typeof entry === 'undefined') {
          continue;
        }
        params.append(key, String(entry));
      }
      continue;
    }
    if (rawValue === null || typeof rawValue === 'undefined') {
      continue;
    }
    params.set(key, String(rawValue));
  }
  const serialized = params.toString();
  return serialized.length > 0 ? `?${serialized}` : '';
};

const buildPathWithParams = (template: string, params: Record<string, string>): string =>
  Object.entries(params).reduce(
    (nextPath, [key, value]) => nextPath.replace(`:${key}`, encodeURIComponent(value)),
    template
  );

const parseResponsePayload = async (response: Response): Promise<unknown> => {
  const contentType = response.headers.get('content-type') || '';
  if (contentType.includes('application/json')) {
    return await response.json().catch(() => null);
  }
  const text = await response.text().catch(() => '');
  if (!text) {
    return null;
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
};

const routeSpecs: { [Path in PublicApiRoutePath]: RouteSpec<Path> } = {
  '/auth/email/request-code': {
    method: 'POST',
    target: 'root',
    responseKind: 'json',
    buildPath: () => '/auth/email/request-code',
    buildJsonBody: input => ({
      email: (input as PublicApiDemoRequestInput).email,
    }),
  },
  '/auth/email/demo-eligibility': {
    method: 'POST',
    target: 'root',
    responseKind: 'json',
    buildPath: () => '/auth/email/demo-eligibility',
    buildJsonBody: input => ({
      email: (input as PublicApiDemoRequestInput).email,
    }),
  },
  '/auth/email/verify-code': {
    method: 'POST',
    target: 'root',
    responseKind: 'json',
    buildPath: () => '/auth/email/verify-code',
    buildJsonBody: (input: PublicApiRouteInput<'/auth/email/verify-code'>) => ({
      email: input.email,
      code: input.code,
    }),
  },
  '/demo-requests': {
    method: 'POST',
    target: 'api',
    responseKind: 'json',
    buildPath: () => '/demo-requests',
    buildJsonBody: input => ({ email: (input as PublicApiDemoRequestInput).email }),
  },
  '/models/:proxyPath': {
    method: 'GET',
    target: 'api',
    responseKind: 'json',
    buildPath: input =>
      buildPathWithParams('/models/:proxyPath', {
        proxyPath: (input as { proxyPath: string }).proxyPath,
      }),
    buildJsonBody: input => {
      const { proxyPath: _proxyPath, ...body } = input as { proxyPath: string } & Record<
        string,
        unknown
      >;
      return Object.keys(body).length > 0 ? body : undefined;
    },
  },
  '/users/create-with-oauth': {
    method: 'POST',
    target: 'api',
    responseKind: 'json',
    buildPath: () => '/users/create-with-oauth',
    buildJsonBody: input => input as PublicApiCreateUserWithOAuthInput,
  },
  '/users/refresh-token': {
    method: 'POST',
    target: 'api',
    responseKind: 'json',
    buildPath: () => '/users/refresh-token',
    buildJsonBody: input => input,
  },
  '/users/me': {
    method: 'GET',
    target: 'api',
    responseKind: 'json',
    buildPath: () => '/users/me',
  },
  '/users/me/session-transfer': {
    method: 'GET',
    target: 'api',
    responseKind: 'json',
    buildPath: () => '/users/me/session-transfer',
  },
  '/me/session-transfer': {
    method: 'GET',
    target: 'root',
    responseKind: 'json',
    buildPath: () => '/me/session-transfer',
  },
  '/me/logout': {
    method: 'POST',
    target: 'root',
    responseKind: 'json',
    buildPath: () => '/me/logout',
    buildJsonBody: () => ({}),
  },
  '/me/delete-account': {
    method: 'POST',
    target: 'root',
    responseKind: 'json',
    buildPath: () => '/me/delete-account',
    buildJsonBody: input => input as PublicApiDeleteAccountInput,
  },
  '/me/demo-eligibility': {
    method: 'GET',
    target: 'root',
    responseKind: 'json',
    buildPath: () => '/me/demo-eligibility',
  },
  '/me/devices': {
    method: 'GET',
    target: 'root',
    responseKind: 'json',
    buildPath: () => '/me/devices',
    buildJsonBody: input => {
      const typedInput = input as PublicApiRemoteDeviceRegistrationInput;
      return 'deviceId' in typedInput
        ? {
            deviceId: typedInput.deviceId,
            deviceName: typedInput.deviceName,
            agentEmailBoxes: typedInput.agentEmailBoxes,
            appVersion: typedInput.appVersion,
            platform: typedInput.platform,
            specs: typedInput.specs,
            tunnelUrl: typedInput.tunnelUrl,
            enabled: typedInput.enabled,
          }
        : undefined;
    },
  },
  '/me/push/diagnostic': {
    method: 'POST',
    target: 'root',
    responseKind: 'json',
    buildPath: () => '/me/push/diagnostic',
    buildJsonBody: input => input as PublicApiPushDiagnosticInput,
  },
  '/me/push/devices': {
    method: 'GET',
    target: 'root',
    responseKind: 'json',
    buildPath: () => '/me/push/devices',
    buildJsonBody: input =>
      'pushToken' in (input as DeviceRegistrationRequest)
        ? (input as DeviceRegistrationRequest)
        : undefined,
  },
  '/me/push/devices/:deviceId': {
    method: 'DELETE',
    target: 'root',
    responseKind: 'json',
    buildPath: input =>
      buildPathWithParams('/me/push/devices/:deviceId', { deviceId: input.deviceId }),
  },
  '/me/push/send': {
    method: 'POST',
    target: 'root',
    responseKind: 'json',
    buildPath: () => '/me/push/send',
    buildJsonBody: input => input as PublicApiPushSendInput,
  },
  '/me/desktop/releases/:platform': {
    method: 'GET',
    target: 'root',
    responseKind: 'json',
    buildPath: input =>
      buildPathWithParams('/me/desktop/releases/:platform', {
        platform: (input as { platform: string }).platform,
      }),
  },
  '/me/desktop/releases/:platform/assets/:assetName': {
    method: 'GET',
    target: 'root',
    responseKind: 'arrayBuffer',
    buildPath: input =>
      buildPathWithParams('/me/desktop/releases/:platform/assets/:assetName', {
        platform: (input as { platform: string }).platform,
        assetName: (input as { assetName: string }).assetName,
      }),
  },
  '/me/desktop/releases/:platform/latest-mac.yml': {
    method: 'GET',
    target: 'root',
    responseKind: 'arrayBuffer',
    buildPath: input =>
      buildPathWithParams('/me/desktop/releases/:platform/latest-mac.yml', {
        platform: (input as { platform: string }).platform,
      }),
  },
  '/me/desktop/releases/:platform/latest.yml': {
    method: 'GET',
    target: 'root',
    responseKind: 'arrayBuffer',
    buildPath: input =>
      buildPathWithParams('/me/desktop/releases/:platform/latest.yml', {
        platform: (input as { platform: string }).platform,
      }),
  },
  '/users/me/logout': {
    method: 'POST',
    target: 'api',
    responseKind: 'json',
    buildPath: () => '/users/me/logout',
    buildJsonBody: () => ({}),
  },
  '/users/me/delete-account': {
    method: 'POST',
    target: 'api',
    responseKind: 'json',
    buildPath: () => '/users/me/delete-account',
    buildJsonBody: input => input as PublicApiDeleteAccountInput,
  },
  '/users/me/demo-eligibility': {
    method: 'GET',
    target: 'api',
    responseKind: 'json',
    buildPath: () => '/users/me/demo-eligibility',
  },
  '/users/me/devices': {
    method: 'GET',
    target: 'api',
    responseKind: 'json',
    buildPath: () => '/users/me/devices',
    buildJsonBody: input => {
      const typedInput = input as PublicApiRemoteDeviceRegistrationInput;
      return 'deviceId' in typedInput
        ? {
            deviceId: typedInput.deviceId,
            deviceName: typedInput.deviceName,
            agentEmailBoxes: typedInput.agentEmailBoxes,
            appVersion: typedInput.appVersion,
            platform: typedInput.platform,
            specs: typedInput.specs,
            tunnelUrl: typedInput.tunnelUrl,
            enabled: typedInput.enabled,
          }
        : undefined;
    },
  },
  '/users/me/push/diagnostic': {
    method: 'POST',
    target: 'api',
    responseKind: 'json',
    buildPath: () => '/users/me/push/diagnostic',
    buildJsonBody: input => input as PublicApiPushDiagnosticInput,
  },
  '/users/me/push/devices': {
    method: 'GET',
    target: 'api',
    responseKind: 'json',
    buildPath: () => '/users/me/push/devices',
    buildJsonBody: input =>
      'pushToken' in (input as DeviceRegistrationRequest)
        ? (input as DeviceRegistrationRequest)
        : undefined,
  },
  '/users/me/push/devices/:deviceId': {
    method: 'DELETE',
    target: 'api',
    responseKind: 'json',
    buildPath: input =>
      buildPathWithParams('/users/me/push/devices/:deviceId', { deviceId: input.deviceId }),
  },
  '/users/me/push/send': {
    method: 'POST',
    target: 'api',
    responseKind: 'json',
    buildPath: () => '/users/me/push/send',
    buildJsonBody: input => input as PublicApiPushSendInput,
  },
  '/users/me/desktop/releases/:platform': {
    method: 'GET',
    target: 'api',
    responseKind: 'json',
    buildPath: input =>
      buildPathWithParams('/users/me/desktop/releases/:platform', {
        platform: (input as { platform: string }).platform,
      }),
  },
  '/users/me/desktop/releases/:platform/assets/:assetName': {
    method: 'GET',
    target: 'api',
    responseKind: 'arrayBuffer',
    buildPath: input =>
      buildPathWithParams('/users/me/desktop/releases/:platform/assets/:assetName', {
        platform: (input as { platform: string }).platform,
        assetName: (input as { assetName: string }).assetName,
      }),
  },
  '/users/me/desktop/releases/:platform/latest-mac.yml': {
    method: 'GET',
    target: 'api',
    responseKind: 'arrayBuffer',
    buildPath: input =>
      buildPathWithParams('/users/me/desktop/releases/:platform/latest-mac.yml', {
        platform: (input as { platform: string }).platform,
      }),
  },
  '/users/me/desktop/releases/:platform/latest.yml': {
    method: 'GET',
    target: 'api',
    responseKind: 'arrayBuffer',
    buildPath: input =>
      buildPathWithParams('/users/me/desktop/releases/:platform/latest.yml', {
        platform: (input as { platform: string }).platform,
      }),
  },
  '/users/oauth/x/client-config': {
    method: 'GET',
    target: 'api',
    responseKind: 'json',
    buildPath: () => '/users/oauth/x/client-config',
  },
  '/users/oauth/x/request-token': {
    method: 'GET',
    target: 'api',
    responseKind: 'json',
    buildPath: () => '/users/oauth/x/request-token',
    buildQuery: (input: PublicApiRouteInput<'/users/oauth/x/request-token'>) => ({
      callbackUrl: input.callbackUrl,
    }),
  },
  '/users/oauth/microsoft/client-config': {
    method: 'GET',
    target: 'api',
    responseKind: 'json',
    buildPath: () => '/users/oauth/microsoft/client-config',
  },
  '/users/oauth/meta/exchange': {
    method: 'POST',
    target: 'api',
    responseKind: 'json',
    buildPath: () => '/users/oauth/meta/exchange',
    buildJsonBody: input => input as PublicApiMetaExchangeInput,
  },
  '/users/telemetry': {
    method: 'POST',
    target: 'api',
    responseKind: 'json',
    buildPath: () => '/users/telemetry',
    buildJsonBody: input => input as PublicApiTelemetryRequest,
  },
  '/companies/me/roles': {
    method: 'GET',
    target: 'api',
    responseKind: 'json',
    buildPath: () => '/companies/me/roles',
  },
  '/companies/members': {
    method: 'GET',
    target: 'api',
    responseKind: 'json',
    buildPath: () => '/companies/members',
    buildQuery: input => {
      const typedInput = input as PublicApiCompaniesMembersInput;
      return {
        companyId: typedInput.companyId,
        limit: typedInput.limit,
        cursor: typedInput.cursor,
      };
    },
  },
  '/companies/join-options': {
    method: 'GET',
    target: 'api',
    responseKind: 'json',
    buildPath: () => '/companies/join-options',
    buildQuery: input => ({
      companyId: (input as PublicApiCompaniesJoinOptionsInput).companyId,
    }),
  },
  '/companies/join-requests': {
    method: 'GET',
    target: 'api',
    responseKind: 'json',
    buildPath: () => '/companies/join-requests',
    buildQuery: input => {
      const typedInput = input as PublicApiCompaniesJoinRequestsInput;
      return typedInput.scopeType
        ? undefined
        : {
            companyId: typedInput.companyId,
          };
    },
    buildJsonBody: input => {
      const typedInput = input as PublicApiCompaniesJoinRequestsInput;
      return typedInput.scopeType
        ? {
            companyId: typedInput.companyId,
            scopeType: typedInput.scopeType,
            scopeId: typedInput.scopeId,
            organizationId: typedInput.organizationId,
          }
        : undefined;
    },
  },
  '/companies/join-requests/pending': {
    method: 'GET',
    target: 'api',
    responseKind: 'json',
    buildPath: () => '/companies/join-requests/pending',
    buildQuery: input => ({
      companyId: (input as PublicApiCompaniesJoinOptionsInput).companyId,
    }),
  },
  '/companies/join-requests/:requestId/approve': {
    method: 'POST',
    target: 'api',
    responseKind: 'json',
    buildPath: input =>
      buildPathWithParams('/companies/join-requests/:requestId/approve', {
        requestId: input.requestId,
      }),
    buildJsonBody: () => ({}),
  },
  '/companies/join-requests/:requestId/reject': {
    method: 'POST',
    target: 'api',
    responseKind: 'json',
    buildPath: input =>
      buildPathWithParams('/companies/join-requests/:requestId/reject', {
        requestId: input.requestId,
      }),
    buildJsonBody: input => ({
      reason: (input as PublicApiJoinRequestRejectInput).reason,
    }),
  },
  '/subscriptions/checkout': {
    method: 'POST',
    target: 'api',
    responseKind: 'json',
    buildPath: () => '/subscriptions/checkout',
    buildJsonBody: input => input as PublicApiSubscriptionCheckoutInput,
  },
  '/subscriptions/upgrade': {
    method: 'POST',
    target: 'api',
    responseKind: 'json',
    buildPath: () => '/subscriptions/upgrade',
    buildJsonBody: input => input as PublicApiSubscriptionMutationInput,
  },
  '/subscriptions/cancel': {
    method: 'POST',
    target: 'api',
    responseKind: 'json',
    buildPath: () => '/subscriptions/cancel',
    buildJsonBody: input => input as PublicApiSubscriptionMutationInput,
  },
  '/subscriptions/status': {
    method: 'GET',
    target: 'api',
    responseKind: 'json',
    buildPath: () => '/subscriptions/status',
  },
  '/subscriptions/receipts': {
    method: 'GET',
    target: 'api',
    responseKind: 'json',
    buildPath: () => '/subscriptions/receipts',
  },
};

const getRouteSpec = <Path extends PublicApiRoutePath>(path: Path): RouteSpec<Path> =>
  routeSpecs[path] as RouteSpec<Path>;

type PublicApiClientRoutesMissingFromSchema = Exclude<
  keyof PublicApiRoutes,
  SchemaPublicApiClientRoutePath
>;
const PUBLIC_API_CLIENT_SCHEMA_CHECK: PublicApiClientRoutesMissingFromSchema extends never
  ? true
  : never = true;
void PUBLIC_API_CLIENT_SCHEMA_CHECK;

type SchemaPublicApiClientRoutesMissingFromClient = Exclude<
  SchemaPublicApiClientRoutePath,
  keyof PublicApiRoutes
>;
const PUBLIC_API_SCHEMA_CLIENT_CHECK: SchemaPublicApiClientRoutesMissingFromClient extends never
  ? true
  : never = true;
void PUBLIC_API_SCHEMA_CLIENT_CHECK;

const routeMethodVariants: Partial<Record<PublicApiRoutePath, HttpMethod[]>> = {
  '/me/devices': ['POST'],
  '/me/push/devices': ['POST'],
  '/users/me/devices': ['POST'],
  '/users/me/push/devices': ['POST'],
  '/companies/join-requests': ['POST'],
};

export const PUBLIC_API_RUNTIME_ROUTE_DEFINITIONS: PublicApiRuntimeRouteDefinition[] = (
  Object.entries(routeSpecs) as Array<[PublicApiRoutePath, RouteSpec<PublicApiRoutePath>]>
).map(([path, spec]) => ({
  path,
  target: spec.target,
  methods: Array.from(new Set([spec.method, ...(routeMethodVariants[path] ?? [])])),
  description: path,
}));

const resolveFetchImpl = (
  config: PublicApiClientConfig,
  options?: { fetch?: typeof fetch }
): typeof fetch => {
  const fetchImpl = options?.fetch || config.fetch || globalThis.fetch;
  if (!fetchImpl) {
    throw new Error('fetch is not available for public-api-client');
  }
  return fetchImpl;
};

const resolveRequestMethod = <Path extends PublicApiRoutePath>(
  path: Path,
  input: NoInfer<PublicApiRouteInput<Path>>
): HttpMethod => {
  if (
    (path === '/users/me/devices' || path === '/me/devices') &&
    'deviceId' in (input as PublicApiRemoteDeviceRegistrationInput)
  ) {
    return 'POST';
  }
  if (
    (path === '/users/me/push/devices' || path === '/me/push/devices') &&
    'pushToken' in (input as DeviceRegistrationRequest)
  ) {
    return 'POST';
  }
  if (
    path === '/companies/join-requests' &&
    !!(input as PublicApiCompaniesJoinRequestsInput).scopeType
  ) {
    return 'POST';
  }
  return getRouteSpec(path).method;
};

const resolveResponseKind = <Path extends PublicApiRoutePath>(
  path: Path,
  input: NoInfer<PublicApiRouteInput<Path>>
): ResponseKind => {
  void input;
  return getRouteSpec(path).responseKind;
};

export const createPublicApiClient = (config: PublicApiClientConfig) => {
  const bases = normalizePublicApiBaseUrl(config.baseUrl);

  const resolveUrl = <Path extends PublicApiRoutePath>(
    path: Path,
    input: NoInfer<PublicApiRouteInput<Path>>
  ): string => {
    const spec = getRouteSpec(path);
    const base = spec.target === 'api' ? bases.apiBaseUrl : bases.rootBaseUrl;
    const pathname = spec.buildPath(input);
    const query = buildQueryString(spec.buildQuery?.(input));
    return `${base}${pathname}${query}`;
  };

  const request = async <Path extends PublicApiRoutePath>(
    path: Path,
    input: NoInfer<PublicApiRouteInput<Path>>,
    options?: PublicApiInvokeOptions
  ): Promise<Response> => {
    const spec = getRouteSpec(path);
    const method = resolveRequestMethod(path, input);
    const url = resolveUrl(path, input);
    const fetchImpl = resolveFetchImpl(config, options);
    const resolvedHeaders = await Promise.all([
      Promise.resolve(config.resolveHeaders?.({ path, input, method })),
      Promise.resolve(options?.resolveHeaders?.({ path, input, method })),
    ]);
    const headers = mergeHeaders(
      config.headers,
      spec.buildHeaders?.(input),
      ...resolvedHeaders,
      options?.headers
    );

    let body: BodyInit | undefined;
    let jsonBody = spec.buildJsonBody?.(input);
    if (typeof jsonBody !== 'undefined') {
      body = JSON.stringify(jsonBody);
      if (!headers.has('Content-Type')) {
        headers.set('Content-Type', 'application/json');
      }
      if (!headers.has('Accept')) {
        headers.set('Accept', 'application/json');
      }
    } else {
      body = spec.buildBody?.(input);
    }

    const preparedRequests = await Promise.all([
      Promise.resolve(
        config.prepareRequest?.({
          path,
          input,
          method,
          url,
          headers: new Headers(headers),
          jsonBody,
          body,
        })
      ),
      Promise.resolve(
        options?.prepareRequest?.({
          path,
          input,
          method,
          url,
          headers: new Headers(headers),
          jsonBody,
          body,
        })
      ),
    ]);
    for (const prepared of preparedRequests) {
      if (!prepared) {
        continue;
      }
      const preparedHeaders = new Headers(prepared.headers);
      preparedHeaders.forEach((value, key) => {
        headers.set(key, value);
      });
      if (Object.prototype.hasOwnProperty.call(prepared, 'jsonBody')) {
        jsonBody = prepared.jsonBody;
        body = JSON.stringify(jsonBody);
        if (!headers.has('Content-Type')) {
          headers.set('Content-Type', 'application/json');
        }
        if (!headers.has('Accept')) {
          headers.set('Accept', 'application/json');
        }
      } else if (Object.prototype.hasOwnProperty.call(prepared, 'body')) {
        body = prepared.body;
      }
    }

    return await fetchImpl(url, {
      method,
      headers,
      body,
      signal: options?.signal,
      credentials: options?.credentials ?? config.credentials,
    });
  };

  const invoke = async <Path extends PublicApiRoutePath>(
    path: Path,
    input: NoInfer<PublicApiRouteInput<Path>>,
    options?: PublicApiInvokeOptions
  ): Promise<PublicApiRouteOutput<Path>> => {
    const url = resolveUrl(path, input);
    const response = await request(path, input, options);
    if (!response.ok) {
      const payload = await parseResponsePayload(response);
      let message = `Public API request failed (${response.status})`;
      if (payload && typeof payload === 'object') {
        const errorRecord = payload as { message?: unknown; error?: unknown };
        if (typeof errorRecord.message === 'string' && errorRecord.message.trim().length > 0) {
          message = errorRecord.message;
        } else if (typeof errorRecord.error === 'string' && errorRecord.error.trim().length > 0) {
          message = errorRecord.error;
        }
      } else if (typeof payload === 'string' && payload.trim().length > 0) {
        message = payload;
      }
      throw new PublicApiClientError({
        message,
        status: response.status,
        path,
        url,
        payload,
      });
    }

    switch (resolveResponseKind(path, input)) {
      case 'void':
        return undefined as PublicApiRouteOutput<Path>;
      case 'text':
        return (await response.text()) as PublicApiRouteOutput<Path>;
      case 'arrayBuffer':
        return (await response.arrayBuffer()) as PublicApiRouteOutput<Path>;
      case 'json':
      default:
        return (await response.json()) as PublicApiRouteOutput<Path>;
    }
  };

  return {
    invoke,
    request,
    resolveUrl,
  };
};

export type PublicApiClient = ReturnType<typeof createPublicApiClient>;
export {
  REMOTE_SESSION_AUTH_REQUIRED_EVENT,
  REMOTE_SESSION_SETUP_REASONS,
  appendQueryParamIfMissing,
  buildRemoteSessionHeaders,
  buildRemoteSessionSetupError,
  dispatchRemoteSessionAuthRequired,
  hasHeader,
  isRemoteSessionSetupRequiredError,
  isRemoteSessionSetupRequiredReason,
  withRemoteSessionDecryption,
  withRemoteSessionDecryptionSync,
  withRemoteSessionEncryption,
  withRemoteSessionEncryptionSync,
  type RemoteSessionAuthRequiredReason,
  type RemoteSessionErrorShape,
  type RemoteSessionHeaderBuildOptions,
} from './remote-session-client';
export {
  deriveRemoteSessionAesKeyFromEcdh,
  encryptRemoteSessionPayload,
  isRemoteSessionEncryptedPayload,
  prepareEncryptedRemoteSessionRequest,
  prepareSignedRemoteSessionRequest,
  type RemoteSessionCryptoProvider,
  type RemoteSessionEcdhMaterial,
  type RemoteSessionEncryptedPayloadEnvelope,
  type RemoteSessionSigningProvider,
  type RemoteSessionSigningMaterial,
} from './remote-session-crypto';
