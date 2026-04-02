import type {
  ComputerMetricsSnapshot,
  CreateUserWithOAuthRequest,
  CreateUserWithOAuthResponse,
  DeleteUserResponse,
  DeviceRegistrationRequest,
  DeviceRegistrationResponse,
  DeviceUnregistrationResponse,
  DeviceRegistrationResponse as PushDeviceRegistrationResponse,
  Plan,
  ProviderModelInfo,
  ProviderModelSettings,
  PushNotificationDeliveryResult,
  PushNotificationPayload,
  ToolExecutionRequest,
  ToolExecutionResponse,
  User,
  UserDevicesResponse,
} from '@aglit-ai/types';
import type { PublicApiClientRoutePath as SchemaPublicApiClientRoutePath } from '@aglit-ai/types/generated/public-api-types';

type MaybePromise<T> = T | Promise<T>;
type HeadersInput = HeadersInit | undefined;
type QueryValue = string | number | boolean | null | undefined;
type QueryRecord = Record<string, QueryValue | QueryValue[]>;
type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
type TargetKind = 'api' | 'root';
type ResponseKind = 'json' | 'arrayBuffer' | 'text' | 'void';

export type RemoteDesktopDevice = {
  deviceId: string;
  deviceName: string;
  enabled?: boolean;
  shared?: boolean;
  registeredAt?: string;
  lastUpdated?: string;
  lastSeen?: string;
};

export type PublicApiRemoteDeviceScopeType = 'company' | 'organization' | 'team';

export type PublicApiRemoteDeviceRegistrationRecord = {
  registrationType: 'personal' | 'scoped';
  deviceId: string;
  deviceName: string;
  enabled: boolean;
  shared: boolean;
  registeredAt?: string;
  lastUpdated?: string;
  lastSeen?: string;
  scopeType?: PublicApiRemoteDeviceScopeType;
  scopeId?: string;
  companyId?: string;
  organizationId?: string;
  teamId?: string;
  ownerUserId?: string;
  ownerEmail?: string;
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

export type PublicApiUserResponse = {
  user: User & {
    company?: {
      companyId: string;
      companyName?: string;
      organizationId?: string;
    };
  };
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
export type PublicApiSpoofTokenResponse = {
  success: boolean;
  spoofToken?: string;
  expiresAt?: string | null;
  active?: boolean;
  actor?: {
    userId?: string;
    email: string;
  };
  subject?: {
    userId?: string;
    email: string;
    firstName?: string;
    lastName?: string;
    picture?: string;
  };
  error?: string;
  message?: string;
};

export type PublicApiLogoutResponse = {
  success: boolean;
  message?: string;
};

export type PublicApiDeviceListResponse = {
  success: boolean;
  devices: RemoteDesktopDevice[];
  totalDevices: number;
  totalRegistrations?: number;
  registrations?: PublicApiRemoteDeviceRegistrationRecord[];
};

export type PublicApiRemoteDeviceRegistrationInput = {
  deviceId: string;
  deviceName: string;
  tunnelUrl: string;
  enabled?: boolean;
};

export type PublicApiScopedRemoteDeviceRegistrationInput = {
  deviceId: string;
  deviceName: string;
  tunnelUrl: string;
  enabled?: boolean;
  scopeType: PublicApiRemoteDeviceScopeType;
  scopeId: string;
  companyId?: string;
  organizationId?: string;
  teamId?: string;
};

export type PublicApiScopedRemoteDeviceDeleteInput = {
  deviceId: string;
  scopeType: PublicApiRemoteDeviceScopeType;
  scopeId: string;
  companyId?: string;
  organizationId?: string;
  teamId?: string;
};

export type PublicApiScopedRemoteDeviceListInput = {
  scopeType: PublicApiRemoteDeviceScopeType;
  scopeId: string;
  companyId?: string;
  organizationId?: string;
  teamId?: string;
};

export type PublicApiScopedRemoteDeviceListRecord = {
  deviceId: string;
  deviceName: string;
  enabled?: boolean;
  registeredAt?: string;
  lastUpdated?: string;
  lastSeen?: string;
  scopeType?: PublicApiRemoteDeviceScopeType;
  scopeId?: string;
  companyId?: string;
  organizationId?: string;
  teamId?: string;
  ownerUserId?: string;
  ownerEmail?: string;
  registeredByUserId?: string;
  registeredByEmail?: string;
  registeredByRole?: 'company_admin' | 'organization_admin' | 'team_admin' | 'aglit_employee';
};

export type PublicApiScopedRemoteDeviceListResponse = {
  success: boolean;
  scope?: {
    scopeType: PublicApiRemoteDeviceScopeType;
    scopeId: string;
    companyId: string;
    organizationId?: string;
    teamId?: string;
  };
  devices?: PublicApiScopedRemoteDeviceListRecord[];
  totalDevices?: number;
  error?: string;
  message?: string;
};

export type PublicApiScopedRemoteDeviceRegistrationListResponse = {
  success: boolean;
  scope?: {
    scopeType: PublicApiRemoteDeviceScopeType;
    scopeId: string;
    companyId: string;
    organizationId?: string;
    teamId?: string;
  };
  registrations?: PublicApiRemoteDeviceRegistrationRecord[];
  totalRegistrations?: number;
  error?: string;
  message?: string;
};

export type PublicApiDeviceMutationResponse = DeviceRegistrationResponse & {
  deviceName?: string;
  message?: string;
  totalDevices?: number;
};

export type PublicApiDeviceDeleteResponse = DeviceUnregistrationResponse & {
  deviceId?: string;
  message?: string;
  remainingDevices?: number;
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

export interface PublicApiRoutes {
  '/auth/email/request-code': {
    input: { email: string };
    output: PublicApiEmailCodeRequestResponse;
  };
  '/auth/email/demo-eligibility': {
    input: { email: string };
    output: PublicApiEmailDemoEligibilityResponse;
  };
  '/auth/email/verify-code': {
    input: { email: string; code: string };
    output: PublicApiEmailVerifyCodeResponse;
  };
  '/demo-requests': {
    input: { email: string };
    output: { success?: boolean; message?: string };
  };
  '/users/create-with-oauth': {
    input: CreateUserWithOAuthRequest;
    output: CreateUserWithOAuthResponse;
  };
  '/users/refresh-token': {
    input: {
      refreshToken: string;
      provider?: 'google' | 'apple' | 'facebook' | 'x' | 'microsoft';
      userEmail?: string;
    };
    output: PublicApiRefreshTokenResponse;
  };
  '/users/me': {
    input: {};
    output: PublicApiUserResponse;
  };
  '/users/me/logout': {
    input: {};
    output: PublicApiLogoutResponse;
  };
  '/users/me/delete-account': {
    input: { reason?: string };
    output: PublicApiDeleteAccountResponse;
  };
  '/spoof/current': {
    input: {} | { targetEmail: string };
    output: PublicApiSpoofTokenResponse;
  };
  '/users/me/demo-eligibility': {
    input: {};
    output: PublicApiPublishEligibility;
  };
  '/users/me/devices': {
    input: {} | PublicApiRemoteDeviceRegistrationInput;
    output: PublicApiDeviceListResponse | PublicApiDeviceMutationResponse;
  };
  '/users/me/devices/scoped': {
    input: PublicApiScopedRemoteDeviceRegistrationInput | PublicApiScopedRemoteDeviceDeleteInput;
    output: PublicApiDeviceMutationResponse | PublicApiDeviceDeleteResponse;
  };
  '/users/me/devices/scoped/scope': {
    input:
      | PublicApiScopedRemoteDeviceListInput
      | PublicApiScopedRemoteDeviceRegistrationInput
      | PublicApiScopedRemoteDeviceDeleteInput;
    output:
      | PublicApiScopedRemoteDeviceListResponse
      | PublicApiDeviceMutationResponse
      | PublicApiDeviceDeleteResponse;
  };
  '/users/me/devices/scoped/scope/registrations': {
    input: PublicApiScopedRemoteDeviceListInput;
    output: PublicApiScopedRemoteDeviceRegistrationListResponse;
  };
  '/users/me/devices/:deviceId': {
    input: { deviceId: string };
    output: PublicApiDeviceDeleteResponse;
  };
  '/users/me/agents': {
    input: { remoteDeviceId?: string };
    output: unknown;
  };
  '/users/me/agents/:agentId/tools/execute': {
    input: {
      agentId: string;
      request: ToolExecutionRequest;
      remoteDeviceId?: string;
    };
    output: ToolExecutionResponse;
  };
  '/users/me/chats': {
    input: { limit?: number; offset?: number; remoteDeviceId?: string };
    output: unknown;
  };
  '/users/me/chats/search': {
    input: { q: string; limit?: number; remoteDeviceId?: string };
    output: unknown;
  };
  '/users/me/provider-settings': {
    input: {} | { providerSettings: ProviderModelSettings };
    output: PublicApiProviderSettingsResponse;
  };
  '/users/me/provider-models': {
    input: {};
    output: PublicApiProviderModelsResponse;
  };
  '/users/me/computer-metrics': {
    input: {};
    output: PublicApiComputerMetricsResponse;
  };
  '/users/me/push/diagnostic': {
    input: Record<string, unknown>;
    output: PublicApiPushDiagnosticResponse;
  };
  '/users/me/push/devices': {
    input: {} | DeviceRegistrationRequest;
    output: UserDevicesResponse | PublicApiPushDeviceRegistrationResponse;
  };
  '/users/me/push/devices/:deviceId': {
    input: { deviceId: string };
    output: DeviceUnregistrationResponse;
  };
  '/users/me/push/send': {
    input: {
      payload?: PushNotificationPayload;
      perDevicePayloads?: Array<{ deviceId: string; payload: PushNotificationPayload }>;
    };
    output: PublicApiPushSendResponse;
  };
  '/users/me/workspaces': {
    input:
      | {
          companyId?: string;
          organizationId?: string;
          teamId?: string;
          workspaceId?: string;
        }
      | {
          scopeType: 'company' | 'organization' | 'team';
          scopeId: string;
          sourceType: PublicApiReferenceSourceType;
          source: string;
          displayName?: string;
          version?: string;
          slug?: string;
          companyId?: string;
          organizationId?: string;
          teamId?: string;
          companyName?: string;
          organizationName?: string;
          teamName?: string;
          companyLogoUrl?: string;
          remoteAccessAllowedEmailPatterns?: string[];
        };
    output: PublicApiEffectiveReferencesResponse | PublicApiReferenceMutationResponse;
  };
  '/users/me/workspaces/company-allowlist': {
    input: {};
    output: { success: boolean; companies?: Array<Record<string, unknown>> };
  };
  '/users/me/workspaces/:workspaceId': {
    input:
      | {
          workspaceId: string;
          scopeType?: 'company' | 'organization' | 'team';
          scopeId?: string;
          displayName?: string;
          version?: string;
          checksum?: string;
          idPrefix?: string;
          enabled?: boolean;
          lastIndexedAt?: string;
          lastError?: string;
          metadata?: Record<string, unknown>;
        }
      | {
          workspaceId: string;
          scopeType?: 'company' | 'organization' | 'team';
          scopeId?: string;
        };
    output: PublicApiReferenceMutationResponse;
  };
  '/users/me/workspaces/:workspaceId/artifact': {
    input:
      | {
          workspaceId: string;
          scopeType: 'company' | 'organization' | 'team';
          scopeId: string;
        }
      | {
          workspaceId: string;
          scopeType: 'company' | 'organization' | 'team';
          scopeId: string;
          artifact: Uint8Array | ArrayBuffer;
          metadata: Record<string, unknown>;
        };
    output: ArrayBuffer | PublicApiReferenceMutationResponse;
  };
  '/users/me/workspaces/:workspaceId/history': {
    input: { workspaceId: string };
    output: PublicApiReferenceHistoryResponse;
  };
  '/users/me/workspaces/:workspaceId/refresh': {
    input: {
      workspaceId: string;
      scopeType?: 'company' | 'organization' | 'team';
      scopeId?: string;
      version?: string;
      checksum?: string;
      lastIndexedAt?: string;
      lastError?: string;
      metadata?: Record<string, unknown>;
    };
    output: PublicApiReferenceMutationResponse;
  };
  '/users/oauth/x/client-config': {
    input: {};
    output: PublicApiXClientConfigResponse;
  };
  '/users/oauth/x/request-token': {
    input: { callbackUrl: string };
    output: PublicApiXRequestTokenResponse;
  };
  '/users/oauth/microsoft/client-config': {
    input: {};
    output: PublicApiMicrosoftClientConfigResponse;
  };
  '/users/oauth/meta/exchange': {
    input: {
      provider: 'facebook';
      authorizationCode: string;
      redirectUri: string;
    };
    output: PublicApiMetaExchangeResponse;
  };
  '/users/telemetry': {
    input: PublicApiTelemetryRequest;
    output: PublicApiTelemetryResponse;
  };
  '/companies/me/roles': {
    input: {};
    output: {
      success: boolean;
      roles?: PublicApiCompanyRole[];
    };
  };
  '/companies/members': {
    input: {
      companyId: string;
      limit?: number;
      cursor?: string | number;
    };
    output: unknown;
  };
  '/companies/join-options': {
    input: {
      companyId: string;
    };
    output: unknown;
  };
  '/companies/join-requests': {
    input:
      | {
          companyId: string;
        }
      | {
          companyId: string;
          scopeType: 'organization' | 'team';
          scopeId: string;
          organizationId?: string;
        };
    output: unknown;
  };
  '/companies/join-requests/pending': {
    input: {
      companyId: string;
    };
    output: unknown;
  };
  '/companies/join-requests/:requestId/approve': {
    input: {
      requestId: string;
    };
    output: unknown;
  };
  '/companies/join-requests/:requestId/reject': {
    input: {
      requestId: string;
      reason?: string;
    };
    output: unknown;
  };
  '/subscriptions/checkout': {
    input: {
      plan: Plan;
      redirectUri?: string;
      email?: string;
      googleAccessToken?: string;
      seatQuantity?: number;
      seatAction?: 'addSeats';
    };
    output: PublicApiSubscriptionCheckoutResponse;
  };
  '/subscriptions/upgrade': {
    input: Record<string, unknown>;
    output: PublicApiSubscriptionMutationResponse;
  };
  '/subscriptions/cancel': {
    input: Record<string, unknown>;
    output: PublicApiSubscriptionMutationResponse;
  };
  '/subscriptions/status': {
    input: {};
    output: PublicApiSubscriptionStatusResponse;
  };
  '/subscriptions/receipts': {
    input: {};
    output: PublicApiSubscriptionReceiptsResponse;
  };
  '/users/:userId/agents/:agentId': {
    input: {
      userId: string;
      agentId: string;
      archive?: Uint8Array | ArrayBuffer;
      contentType?: string;
    };
    output: unknown;
  };
  '/users/:userId/agents/:agentId/info': {
    input: {
      userId: string;
      agentId: string;
    };
    output: unknown;
  };
  '/users/:userId/agents/:agentId/picture': {
    input: {
      userId: string;
      agentId: string;
    };
    output: unknown;
  };
}

export type PublicApiRoutePath = keyof PublicApiRoutes;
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

export type PublicApiClientConfig = {
  baseUrl: string;
  fetch?: typeof fetch;
  credentials?: RequestCredentials;
  headers?: HeadersInput;
  resolveHeaders?: PublicApiHeaderResolver;
};

export type PublicApiInvokeOptions = {
  signal?: AbortSignal;
  credentials?: RequestCredentials;
  headers?: HeadersInput;
  fetch?: typeof fetch;
  resolveHeaders?: PublicApiHeaderResolver;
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

const toBinaryBody = (value: Uint8Array | ArrayBuffer): BodyInit => {
  return new Blob([new Uint8Array(value instanceof Uint8Array ? value : value.slice(0))]);
};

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
    buildJsonBody: input => ({ email: input.email }),
  },
  '/auth/email/demo-eligibility': {
    method: 'POST',
    target: 'root',
    responseKind: 'json',
    buildPath: () => '/auth/email/demo-eligibility',
    buildJsonBody: input => ({ email: input.email }),
  },
  '/auth/email/verify-code': {
    method: 'POST',
    target: 'root',
    responseKind: 'json',
    buildPath: () => '/auth/email/verify-code',
    buildJsonBody: input => ({ email: input.email, code: input.code }),
  },
  '/demo-requests': {
    method: 'POST',
    target: 'api',
    responseKind: 'json',
    buildPath: () => '/demo-requests',
    buildJsonBody: input => ({ email: input.email }),
  },
  '/users/create-with-oauth': {
    method: 'POST',
    target: 'api',
    responseKind: 'json',
    buildPath: () => '/users/create-with-oauth',
    buildJsonBody: input => input,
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
    buildJsonBody: input => input,
  },
  '/spoof/current': {
    method: 'GET',
    target: 'api',
    responseKind: 'json',
    buildPath: () => '/spoof/current',
    buildJsonBody: input =>
      'targetEmail' in input ? { targetEmail: input.targetEmail } : undefined,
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
    buildJsonBody: input =>
      'deviceId' in input
        ? {
            deviceId: input.deviceId,
            deviceName: input.deviceName,
            tunnelUrl: input.tunnelUrl,
            enabled: input.enabled,
          }
        : undefined,
  },
  '/users/me/devices/scoped': {
    method: 'POST',
    target: 'api',
    responseKind: 'json',
    buildPath: () => '/users/me/devices/scoped',
    buildQuery: input =>
      'tunnelUrl' in input
        ? undefined
        : {
            deviceId: input.deviceId,
            scopeType: input.scopeType,
            scopeId: input.scopeId,
            companyId: input.companyId,
            organizationId: input.organizationId,
            teamId: input.teamId,
          },
    buildJsonBody: input => ('tunnelUrl' in input ? input : undefined),
  },
  '/users/me/devices/scoped/scope': {
    method: 'GET',
    target: 'api',
    responseKind: 'json',
    buildPath: () => '/users/me/devices/scoped/scope',
    buildQuery: input =>
      'tunnelUrl' in input
        ? undefined
        : {
            deviceId: 'deviceId' in input ? input.deviceId : undefined,
            scopeType: input.scopeType,
            scopeId: input.scopeId,
            companyId: input.companyId,
            organizationId: input.organizationId,
            teamId: input.teamId,
          },
    buildJsonBody: input => ('tunnelUrl' in input ? input : undefined),
  },
  '/users/me/devices/scoped/scope/registrations': {
    method: 'GET',
    target: 'api',
    responseKind: 'json',
    buildPath: () => '/users/me/devices/scoped/scope/registrations',
    buildQuery: input => ({
      scopeType: input.scopeType,
      scopeId: input.scopeId,
      companyId: input.companyId,
      organizationId: input.organizationId,
      teamId: input.teamId,
    }),
  },
  '/users/me/devices/:deviceId': {
    method: 'DELETE',
    target: 'api',
    responseKind: 'json',
    buildPath: input =>
      buildPathWithParams('/users/me/devices/:deviceId', { deviceId: input.deviceId }),
  },
  '/users/me/agents': {
    method: 'GET',
    target: 'api',
    responseKind: 'json',
    buildPath: () => '/users/me/agents',
    buildQuery: input => ({ remoteDeviceId: input.remoteDeviceId }),
  },
  '/users/me/agents/:agentId/tools/execute': {
    method: 'POST',
    target: 'api',
    responseKind: 'json',
    buildPath: input =>
      buildPathWithParams('/users/me/agents/:agentId/tools/execute', { agentId: input.agentId }),
    buildQuery: input => ({ remoteDeviceId: input.remoteDeviceId }),
    buildJsonBody: input => input.request,
  },
  '/users/me/chats': {
    method: 'GET',
    target: 'api',
    responseKind: 'json',
    buildPath: () => '/users/me/chats',
    buildQuery: input => ({
      limit: input.limit,
      offset: input.offset,
      remoteDeviceId: input.remoteDeviceId,
    }),
  },
  '/users/me/chats/search': {
    method: 'GET',
    target: 'api',
    responseKind: 'json',
    buildPath: () => '/users/me/chats/search',
    buildQuery: input => ({
      q: input.q,
      limit: input.limit,
      remoteDeviceId: input.remoteDeviceId,
    }),
  },
  '/users/me/provider-settings': {
    method: 'GET',
    target: 'api',
    responseKind: 'json',
    buildPath: () => '/users/me/provider-settings',
    buildJsonBody: input =>
      'providerSettings' in input ? { providerSettings: input.providerSettings } : undefined,
  },
  '/users/me/provider-models': {
    method: 'GET',
    target: 'api',
    responseKind: 'json',
    buildPath: () => '/users/me/provider-models',
  },
  '/users/me/computer-metrics': {
    method: 'GET',
    target: 'api',
    responseKind: 'json',
    buildPath: () => '/users/me/computer-metrics',
  },
  '/users/me/push/diagnostic': {
    method: 'POST',
    target: 'api',
    responseKind: 'json',
    buildPath: () => '/users/me/push/diagnostic',
    buildJsonBody: input => input,
  },
  '/users/me/push/devices': {
    method: 'GET',
    target: 'api',
    responseKind: 'json',
    buildPath: () => '/users/me/push/devices',
    buildJsonBody: input => ('pushToken' in input ? input : undefined),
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
    buildJsonBody: input => input,
  },
  '/users/me/workspaces': {
    method: 'GET',
    target: 'api',
    responseKind: 'json',
    buildPath: () => '/users/me/workspaces',
    buildQuery: input => ({
      companyId: (input as Record<string, QueryValue>).companyId,
      organizationId: (input as Record<string, QueryValue>).organizationId,
      teamId: (input as Record<string, QueryValue>).teamId,
      workspaceId: (input as Record<string, QueryValue>).workspaceId,
    }),
    buildJsonBody: input => ('scopeType' in input ? input : undefined),
  },
  '/users/me/workspaces/company-allowlist': {
    method: 'GET',
    target: 'api',
    responseKind: 'json',
    buildPath: () => '/users/me/workspaces/company-allowlist',
  },
  '/users/me/workspaces/:workspaceId': {
    method: 'PUT',
    target: 'api',
    responseKind: 'json',
    buildPath: input =>
      buildPathWithParams('/users/me/workspaces/:workspaceId', {
        workspaceId: input.workspaceId,
      }),
    buildQuery: input => ({
      scopeType: (input as Record<string, QueryValue>).scopeType,
      scopeId: (input as Record<string, QueryValue>).scopeId,
    }),
    buildJsonBody: input =>
      'displayName' in input ||
      'version' in input ||
      'checksum' in input ||
      'idPrefix' in input ||
      'enabled' in input ||
      'lastIndexedAt' in input ||
      'lastError' in input ||
      'metadata' in input
        ? input
        : undefined,
  },
  '/users/me/workspaces/:workspaceId/artifact': {
    method: 'GET',
    target: 'api',
    responseKind: 'arrayBuffer',
    buildPath: input =>
      buildPathWithParams('/users/me/workspaces/:workspaceId/artifact', {
        workspaceId: input.workspaceId,
      }),
    buildQuery: input => ({
      scopeType: input.scopeType,
      scopeId: input.scopeId,
    }),
    buildBody: input => ('artifact' in input ? toBinaryBody(input.artifact) : undefined),
    buildHeaders: input =>
      'artifact' in input
        ? {
            'Content-Type': 'application/zip',
            'X-Aglit-Reference-Metadata': encodeURIComponent(JSON.stringify(input.metadata)),
          }
        : undefined,
  },
  '/users/me/workspaces/:workspaceId/history': {
    method: 'GET',
    target: 'api',
    responseKind: 'json',
    buildPath: input =>
      buildPathWithParams('/users/me/workspaces/:workspaceId/history', {
        workspaceId: input.workspaceId,
      }),
  },
  '/users/me/workspaces/:workspaceId/refresh': {
    method: 'POST',
    target: 'api',
    responseKind: 'json',
    buildPath: input =>
      buildPathWithParams('/users/me/workspaces/:workspaceId/refresh', {
        workspaceId: input.workspaceId,
      }),
    buildQuery: input => ({
      scopeType: input.scopeType,
      scopeId: input.scopeId,
    }),
    buildJsonBody: input => input,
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
    buildQuery: input => ({ callbackUrl: input.callbackUrl }),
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
    buildJsonBody: input => input,
  },
  '/users/telemetry': {
    method: 'POST',
    target: 'api',
    responseKind: 'json',
    buildPath: () => '/users/telemetry',
    buildJsonBody: input => input,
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
    buildQuery: input => ({
      companyId: input.companyId,
      limit: input.limit,
      cursor: input.cursor,
    }),
  },
  '/companies/join-options': {
    method: 'GET',
    target: 'api',
    responseKind: 'json',
    buildPath: () => '/companies/join-options',
    buildQuery: input => ({
      companyId: input.companyId,
    }),
  },
  '/companies/join-requests': {
    method: 'GET',
    target: 'api',
    responseKind: 'json',
    buildPath: () => '/companies/join-requests',
    buildQuery: input =>
      'scopeType' in input
        ? undefined
        : {
            companyId: input.companyId,
          },
    buildJsonBody: input =>
      'scopeType' in input
        ? {
            companyId: input.companyId,
            scopeType: input.scopeType,
            scopeId: input.scopeId,
            organizationId: input.organizationId,
          }
        : undefined,
  },
  '/companies/join-requests/pending': {
    method: 'GET',
    target: 'api',
    responseKind: 'json',
    buildPath: () => '/companies/join-requests/pending',
    buildQuery: input => ({
      companyId: input.companyId,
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
      reason: input.reason,
    }),
  },
  '/subscriptions/checkout': {
    method: 'POST',
    target: 'api',
    responseKind: 'json',
    buildPath: () => '/subscriptions/checkout',
    buildJsonBody: input => input,
  },
  '/subscriptions/upgrade': {
    method: 'POST',
    target: 'api',
    responseKind: 'json',
    buildPath: () => '/subscriptions/upgrade',
    buildJsonBody: input => input,
  },
  '/subscriptions/cancel': {
    method: 'POST',
    target: 'api',
    responseKind: 'json',
    buildPath: () => '/subscriptions/cancel',
    buildJsonBody: input => input,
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
  '/users/:userId/agents/:agentId': {
    method: 'GET',
    target: 'api',
    responseKind: 'json',
    buildPath: input =>
      buildPathWithParams('/users/:userId/agents/:agentId', {
        userId: input.userId,
        agentId: input.agentId,
      }),
    buildBody: input => {
      if (!input.archive) {
        return undefined;
      }
      return toBinaryBody(input.archive);
    },
    buildHeaders: input =>
      input.archive
        ? {
            'Content-Type': input.contentType || 'application/octet-stream',
          }
        : undefined,
  },
  '/users/:userId/agents/:agentId/info': {
    method: 'GET',
    target: 'api',
    responseKind: 'json',
    buildPath: input =>
      buildPathWithParams('/users/:userId/agents/:agentId/info', {
        userId: input.userId,
        agentId: input.agentId,
      }),
  },
  '/users/:userId/agents/:agentId/picture': {
    method: 'GET',
    target: 'api',
    responseKind: 'json',
    buildPath: input =>
      buildPathWithParams('/users/:userId/agents/:agentId/picture', {
        userId: input.userId,
        agentId: input.agentId,
      }),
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

const routeMethodVariants: Partial<Record<PublicApiRoutePath, HttpMethod[]>> = {
  '/users/me/devices': ['POST'],
  '/users/me/devices/scoped': ['DELETE'],
  '/users/me/devices/scoped/scope': ['POST', 'DELETE'],
  '/users/me/provider-settings': ['PUT'],
  '/spoof/current': ['POST', 'DELETE'],
  '/users/me/push/devices': ['POST'],
  '/users/me/workspaces': ['POST'],
  '/users/me/workspaces/:workspaceId': ['DELETE'],
  '/users/me/workspaces/:workspaceId/artifact': ['PUT'],
  '/companies/join-requests': ['POST'],
  '/users/:userId/agents/:agentId': ['PUT'],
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
  if (path === '/users/me/devices' && 'deviceId' in input) {
    return 'POST';
  }
  if (path === '/users/me/devices/scoped' && !('tunnelUrl' in input)) {
    return 'DELETE';
  }
  if (path === '/users/me/devices/scoped/scope' && 'tunnelUrl' in input) {
    return 'POST';
  }
  if (path === '/users/me/devices/scoped/scope' && 'deviceId' in input) {
    return 'DELETE';
  }
  if (path === '/users/me/provider-settings' && 'providerSettings' in input) {
    return 'PUT';
  }
  if (path === '/spoof/current' && 'targetEmail' in input) {
    return 'POST';
  }
  if (path === '/spoof/current' && !('targetEmail' in input)) {
    return 'DELETE';
  }
  if (path === '/users/me/push/devices' && 'pushToken' in input) {
    return 'POST';
  }
  if (path === '/users/me/workspaces' && 'scopeType' in input) {
    return 'POST';
  }
  if (
    path === '/users/me/workspaces/:workspaceId' &&
    !('displayName' in input) &&
    !('metadata' in input) &&
    !('enabled' in input) &&
    !('version' in input) &&
    !('checksum' in input) &&
    !('idPrefix' in input) &&
    !('lastIndexedAt' in input) &&
    !('lastError' in input)
  ) {
    return 'DELETE';
  }
  if (path === '/users/me/workspaces/:workspaceId/artifact' && 'artifact' in input) {
    return 'PUT';
  }
  if (path === '/companies/join-requests' && 'scopeType' in input) {
    return 'POST';
  }
  if (
    path === '/users/:userId/agents/:agentId' &&
    Boolean((input as PublicApiRouteInput<'/users/:userId/agents/:agentId'>).archive)
  ) {
    return 'PUT';
  }
  return getRouteSpec(path).method;
};

const resolveResponseKind = <Path extends PublicApiRoutePath>(
  path: Path,
  input: NoInfer<PublicApiRouteInput<Path>>
): ResponseKind => {
  if (path === '/users/me/workspaces/:workspaceId/artifact' && 'artifact' in input) {
    return 'json';
  }
  if (path === '/users/:userId/agents/:agentId') {
    return (input as PublicApiRouteInput<'/users/:userId/agents/:agentId'>).archive
      ? 'json'
      : 'arrayBuffer';
  }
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
    const jsonBody = spec.buildJsonBody?.(input);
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
