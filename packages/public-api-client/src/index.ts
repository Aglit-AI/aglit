/**
 * AUTO-GENERATION NOTICE
 *
 * The public API route surface in this package is derived from
 * packages/types/schema/public-api.openapi.yaml via:
 *   node scripts/sync/sync-public-api-types.js
 *
 * Do not hand-edit route names, exported route contracts, or path mappings here.
 * Update the OpenAPI spec first, then regenerate the client/types.
 */

import { completePasskeyLogin } from './passkey-login';
export { completePasskeyLogin, openBrowserPasskeyPage, type OpenPasskeyPage } from './passkey-login';
export { AUTHENTICATION_SECURITY_ICON_SVG as PASSKEY_SECURITY_ICON_SVG } from '@aglit-ai/types';


export { GENERATED_PUBLIC_API_ROUTE_SPECS } from './generated-routes';
/**
 * AUTO-GENERATION NOTICE
 *
 * The public API route surface in this package is derived from
 * packages/types/schema/public-api.openapi.yaml via:
 *   node scripts/sync/sync-public-api-types.js
 *
 * Do not hand-edit route names, exported route contracts, or path mappings here.
 * Update the OpenAPI spec first, then regenerate the client/types.
 */

import type { components } from '@aglit-ai/types/generated/public-api-types';
/**
 * AUTO-GENERATION NOTICE
 *
 * The public API route surface in this package is derived from
 * packages/types/schema/public-api.openapi.yaml via:
 *   node scripts/sync/sync-public-api-types.js
 *
 * Do not hand-edit route names, exported route contracts, or path mappings here.
 * Update the OpenAPI spec first, then regenerate the client/types.
 */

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
import {
  GENERATED_PUBLIC_API_ROUTE_SPECS,
  type GeneratedPublicApiRoutes,
} from './generated-routes';
import {
  createPublicApiSecurityManager,
  type PublicApiSecurityBindings,
} from './browser-remote-session-manager';

type MaybePromise<T> = T | Promise<T>;
export type HeadersInput = HeadersInit | undefined;
type QueryValue = string | number | boolean | null | undefined;
type QueryRecord = Record<string, QueryValue | QueryValue[]>;
type HttpMethod = 'GET' | 'HEAD' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
type TargetKind = 'api' | 'root';
type ResponseKind = 'json' | 'arrayBuffer' | 'text' | 'void';

export const PUBLIC_API_REMOTE_AUTH_SESSION_COOKIE = 'aglit_public_chat_session';
export const PUBLIC_API_REMOTE_AUTH_SESSION_HEADER = 'x-aglit-public-chat-session';
export const PUBLIC_API_REMOTE_AUTH_SESSION_QUERY_PARAM = 'sessionId';
export const PUBLIC_API_REMOTE_AUTH_USER_EMAIL_HEADER = 'x-aglit-user-email';
export const DEFAULT_PUBLIC_API_ROOT_URL = 'https://console.aglit.ai';
export const DEFAULT_PUBLIC_API_BASE_URL = `${DEFAULT_PUBLIC_API_ROOT_URL}/api`;
export const DEFAULT_PUBLIC_API_REMOTE_ACCESS_API_URL = `${DEFAULT_PUBLIC_API_ROOT_URL}/remote-access/api`;
export const DEFAULT_PUBLIC_API_OAUTH_CALLBACK_URL = `${DEFAULT_PUBLIC_API_ROOT_URL}/oauth/callback`;
export const DEFAULT_PUBLIC_API_APPLE_OAUTH_CALLBACK_URL = `${DEFAULT_PUBLIC_API_ROOT_URL}/auth/apple/callback`;

export type RemoteDesktopDevice = components['schemas']['PublicApiRemoteDesktopDevice'];

export type PublicApiCompanyRole = {
  id?: string;
  scopeType?: 'company' | 'organization' | 'team';
  scopeId?: string;
  companyId?: string;
  organizationId?: string;
  teamId?: string;
  role?: 'company_admin' | 'organization_admin' | 'team_admin' | 'member';
  roleLabel?: string;
  updatedAt?: string;
};

export type PublicApiCompanyStructureTeam = {
  teamId: string;
  organizationId?: string;
  roles: string[];
  memberships: PublicApiCompanyRole[];
};

export type PublicApiCompanyStructureOrganization = {
  organizationId: string;
  roles: string[];
  memberships: PublicApiCompanyRole[];
  teams: PublicApiCompanyStructureTeam[];
};

export type PublicApiCompanyStructureCompany = {
  companyId: string;
  roles: string[];
  memberships: PublicApiCompanyRole[];
  organizations: PublicApiCompanyStructureOrganization[];
  teams: PublicApiCompanyStructureTeam[];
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

export type PublicApiDeviceListResponse =
  components['schemas']['PublicApiRemoteDesktopDeviceListResponse'];

export type PublicApiRemoteDeviceRegistrationInput = {
  deviceId: string;
  deviceName: string;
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

type PublicApiEmailRequestInput = { email: string };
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
  openPasskeyPage?: import('./passkey-login').OpenPasskeyPage;
  baseUrl: string;
  fetch?: typeof fetch;
  credentials?: RequestCredentials;
  headers?: HeadersInput;
  resolveHeaders?: PublicApiHeaderResolver;
  prepareRequest?: PublicApiRequestPreparer;
  security?: PublicApiSecurityBindings;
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

type RouteSpecOverrides = Partial<{
  [Path in PublicApiRoutePath]: Partial<
    Omit<RouteSpec<Path>, 'method' | 'target' | 'responseKind' | 'buildPath'>
  > & {
    buildPath?: (input: PublicApiRouteInput<Path>) => string;
  };
}>;

const routeSpecOverrides: RouteSpecOverrides = {
  '/auth/email/request-code': {
    buildJsonBody: input => ({
      email: (input as PublicApiEmailRequestInput).email,
    }),
  },
  '/auth/email/demo-eligibility': {
    buildJsonBody: input => ({
      email: (input as PublicApiEmailRequestInput).email,
    }),
  },
  '/auth/email/verify-code': {
    buildJsonBody: (input: PublicApiRouteInput<'/auth/email/verify-code'>) => ({
      email: input.email,
      code: input.code,
    }),
  },
  '/demo-requests': {
    buildJsonBody: input => input,
  },
  '/models/:proxyPath': {
    buildJsonBody: input => {
      const { proxyPath: _proxyPath, ...body } = input as { proxyPath: string } & Record<
        string,
        unknown
      >;
      return Object.keys(body).length > 0 ? body : undefined;
    },
  },
  '/users/create-with-oauth': {
    buildJsonBody: input => input as PublicApiCreateUserWithOAuthInput,
  },
  '/users/refresh-token': {
    buildJsonBody: input => input,
  },
  '/me/logout': {
    buildJsonBody: () => ({}),
  },
  '/me/delete-account': {
    buildJsonBody: input => input as PublicApiDeleteAccountInput,
  },
  '/users/me/devices': {
    buildQuery: input => 'view' in input && (input.view === 'roster' || input.view === 'enrollment')
      ? { view: input.view, ...(input.view === 'enrollment' && input.includePeerRoutes === true ? { includePeerRoutes: true } : {}) }
      : undefined,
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
            enabled: typedInput.enabled,
          }
        : undefined;
    },
  },
  '/me/push/diagnostic': {
    buildJsonBody: input => input as PublicApiPushDiagnosticInput,
  },
  '/me/push/devices': {
    buildJsonBody: input =>
      'pushToken' in (input as DeviceRegistrationRequest)
        ? (input as DeviceRegistrationRequest)
        : undefined,
  },
  '/me/push/send': {
    buildJsonBody: input => input as PublicApiPushSendInput,
  },
  '/users/me/logout': {
    buildJsonBody: () => ({}),
  },
  '/users/me/delete-account': {
    buildJsonBody: input => input as PublicApiDeleteAccountInput,
  },
  '/users/me/push/diagnostic': {
    buildJsonBody: input => input as PublicApiPushDiagnosticInput,
  },
  '/users/me/push/devices': {
    buildJsonBody: input =>
      'pushToken' in (input as DeviceRegistrationRequest)
        ? (input as DeviceRegistrationRequest)
        : undefined,
  },
  '/users/me/push/send': {
    buildJsonBody: input => input as PublicApiPushSendInput,
  },
  '/users/me/push/notifications': {
    buildQuery: input => {
      const query = input as PublicApiRouteInput<'/users/me/push/notifications'>;
      return { limit: query.limit, scope: query.scope, before: query.before };
    },
  },
  '/users/oauth/x/request-token': {
    buildQuery: (input: PublicApiRouteInput<'/users/oauth/x/request-token'>) => ({
      callbackUrl: input.callbackUrl,
    }),
  },
  '/users/oauth/meta/exchange': {
    buildJsonBody: input => input as PublicApiMetaExchangeInput,
  },
  '/users/telemetry': {
    buildJsonBody: input => input as PublicApiTelemetryRequest,
  },
  '/companies/members': {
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
    buildQuery: input => ({
      companyId: (input as PublicApiCompaniesJoinOptionsInput).companyId,
    }),
  },
  '/companies/join-requests': {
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
    buildQuery: input => ({
      companyId: (input as PublicApiCompaniesJoinOptionsInput).companyId,
    }),
  },
  '/companies/join-requests/:requestId/approve': {
    buildJsonBody: () => ({}),
  },
  '/companies/join-requests/:requestId/reject': {
    buildJsonBody: input => ({
      reason: (input as PublicApiJoinRequestRejectInput).reason,
    }),
  },
  '/team/sessions': {
    buildQuery: input => ({ teamId: input.teamId }),
  },
  '/team/account-pool': {
    buildQuery: input => 'expectedRevision' in input ? {} : { teamId: input.teamId },
  },
  '/team/ownership-transfer': {
    buildQuery: input => 'action' in input ? {} : { teamId: input.teamId },
  },
  '/subscriptions/checkout': {
    buildJsonBody: input => input as PublicApiSubscriptionCheckoutInput,
  },
  '/subscriptions/upgrade': {
    buildJsonBody: input => input as PublicApiSubscriptionMutationInput,
  },
  '/subscriptions/cancel': {
    buildJsonBody: input => input as PublicApiSubscriptionMutationInput,
  },
  '/subscriptions/windows/session': {
    buildQuery: input => ({ plan: input.plan }),
  },
};

const buildDefaultRoutePath = <Path extends PublicApiRoutePath>(
  path: Path,
  input: NoInfer<PublicApiRouteInput<Path>>
): string => {
  const template = GENERATED_PUBLIC_API_ROUTE_SPECS[path].pathTemplate;
  const paramEntries = [...template.matchAll(/:([^/]+)/g)].map(match => match[1]);
  if (paramEntries.length === 0) {
    return template;
  }
  const params = Object.fromEntries(
    paramEntries.map(key => [key, String((input as Record<string, unknown>)[key] ?? '')])
  );
  return buildPathWithParams(template, params);
};

const getRouteSpec = <Path extends PublicApiRoutePath>(path: Path): RouteSpec<Path> => {
  const generated = GENERATED_PUBLIC_API_ROUTE_SPECS[path];
  const override = routeSpecOverrides[path];
  const generatedJsonBody = generated.requestBodyKeys
    ? (input: PublicApiRouteInput<Path>) =>
        Object.fromEntries(
          generated.requestBodyKeys
            .filter(key => typeof (input as Record<string, unknown>)[key] !== 'undefined')
            .map(key => [key, (input as Record<string, unknown>)[key]])
        )
    : undefined;
  return {
    method: generated.method,
    target: generated.target,
    responseKind: generated.responseKind,
    buildPath:
      override?.buildPath ??
      ((input: PublicApiRouteInput<Path>) => buildDefaultRoutePath(path, input)),
    buildJsonBody: override?.buildJsonBody ?? generatedJsonBody,
    ...(override ?? {}),
  } as RouteSpec<Path>;
};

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

export const PUBLIC_API_RUNTIME_ROUTE_DEFINITIONS: PublicApiRuntimeRouteDefinition[] = (
  Object.entries(GENERATED_PUBLIC_API_ROUTE_SPECS) as Array<
    [PublicApiRoutePath, (typeof GENERATED_PUBLIC_API_ROUTE_SPECS)[PublicApiRoutePath]]
  >
).map(([path, spec]) => ({
  path,
  target: spec.target,
  methods: [...spec.methods],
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
  const generated = GENERATED_PUBLIC_API_ROUTE_SPECS[path];
  if (path === '/users/me/devices') return 'deviceId' in input ? 'POST' : 'GET';
  if (path === '/team/account-pool') return 'expectedRevision' in input ? 'POST' : 'GET';
  if (path === '/team/ownership-transfer') return 'action' in input ? 'POST' : 'GET';
  const pathKeys = new Set(
    [...generated.pathTemplate.matchAll(/:([^/]+)/g)].map(match => match[1])
  );
  const hasInputValues = Object.keys(input as Record<string, unknown>).some(key => !pathKeys.has(key));
  if (generated.method === 'GET' && hasInputValues) {
    const generatedMutationMethod = generated.methods.find(
      method => method === 'PUT' || method === 'POST' || method === 'PATCH'
    );
    if (generatedMutationMethod) {
      return generatedMutationMethod;
    }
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
  const security = config.security ? createPublicApiSecurityManager(config.security) : null;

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
    if (
      typeof jsonBody === 'undefined' &&
      method !== 'GET' &&
      method !== 'HEAD' &&
      Object.keys(input as Record<string, unknown>).length > 0
    ) {
      const pathKeys = new Set(
        [...GENERATED_PUBLIC_API_ROUTE_SPECS[path].pathTemplate.matchAll(/:([^/]+)/g)].map(
          match => match[1]
        )
      );
      const bodyEntries = Object.entries(input as Record<string, unknown>).filter(
        ([key]) => !pathKeys.has(key)
      );
      // Path-only POSTs (including invitation acceptance) must remain bodyless.
      if (bodyEntries.length > 0) jsonBody = Object.fromEntries(bodyEntries);
    }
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

    const response = await fetchImpl(url, {
      method,
      headers,
      body,
      signal: options?.signal,
      credentials: options?.credentials ?? config.credentials,
    });
    return completePasskeyLogin(response, url, config.openPasskeyPage, fetchImpl, options?.signal);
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
    security,
  };
};

export type PublicApiClient = ReturnType<typeof createPublicApiClient>;
export type {
  ApplyPublicApiSecurityBootstrapOptions,
  CommitPublicApiSecurityBootstrapOptions,
  PublicApiSecurityBindings,
  PublicApiSecurityBootstrapPayload,
  PublicApiSecurityBootstrapResult,
  PublicApiSecurityAuthenticateAndCommitOptions,
  PublicApiSecurityAuthenticationBody,
  PublicApiSecurityAuthenticationResult,
  PublicApiSecurityEncryptionKeyPair,
  PublicApiSecurityRuntimeContext,
  PublicApiSecuritySigningKeyPair,
  EncryptedPayloadEnvelope,
} from './browser-remote-session-manager';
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
  decryptRemoteSessionPayload,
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

export { authenticateRemoteDevicePairing, requiresRemoteDevicePairing, verifyRemoteBootstrapIdentity, pinKey, readVerifiedDeviceFingerprint } from './browser-device-identity';

export { isNativeRemoteSessionContext, getNativeRemoteDeviceId, getNativeRemoteBootstrapKeys, commitNativeRemoteBootstrap } from './browser-native-bootstrap';
