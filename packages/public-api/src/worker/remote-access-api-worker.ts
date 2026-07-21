import type { AnalyticsEngineDataset, KVNamespace } from '@cloudflare/workers-types';
import type { Context, MiddlewareHandler } from 'hono';
import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import {
  PUBLIC_API_REMOTE_AUTH_SESSION_HEADER,
  PUBLIC_API_REMOTE_AUTH_USER_EMAIL_HEADER,
} from '@aglit-ai/public-api-client';
import {
  REMOTE_ACCESS_CORS_ALLOWED_HEADERS_VALUE,
  REMOTE_ACCESS_ERRORS,
  REMOTE_BROWSER_ROUTE_DEFS,
  RuntimeApiEndpoint,
  createRuntimeApiClient,
  getLocalPublicApiOrigin,
  getLocalAppPublicOrigin,
  isBrowserHostedAppHostname,
  matchRemoteBrowserRoute,
} from '@aglit-ai/types';
import { UserInformationService } from '../core/services/user-information-service';
import { AuthorizationService } from '../services/authorization-service';
import {
  AGLIT_INTERNAL_ADMIN_EMAILS,
  hasAglitInternalAdminAccess,
} from '../services/company-scope-access-service';
import { infoLog, initializeInfoLogging } from '../core/info-logging';
import {
  EmailLoginError,
  normalizeEmailAddress,
  requestEmailLoginChallengeCode,
  verifyEmailLoginChallengeCode,
} from './email-login-shared';
import {
  BUILTIN_COMPANY_ALLOWLIST,
  type BuiltinCompanyAllowlistEntry,
} from './builtin-company-allowlist';
import generatedEnterpriseWorkspaces from './generated-enterprise-workspaces.json';
import managedDeviceRegistryRaw from './managed-device-registry.json';
import {
  normalizeManagedDeviceRegistry as normalizeManagedDeviceRegistryEntries,
  type ManagedDeviceRegistryEntry,
} from './managed-device-registry-types';
import { buildManagedDeviceAgentEmailBoxes } from './managed-device-email-boxes';
import type { AgentEmailBox } from './remote-access-device-types';
import { createModelProxyAuthToken } from './model-proxy-auth-token';
import { createHash, createPrivateKey, createPublicKey } from 'node:crypto';
import {
  CloudflareRealtimeApiError,
  CloudflareRealtimeConfigurationError,
  buildCloudflareRealtimeParticipantId,
  callCloudflareRealtime,
  getCloudflareRealtimeHealth,
  listCloudflareRealtimeSessionsForScope,
  listCloudflareRealtimeSessionsForSourceScope,
  loadCloudflareRealtimeSession,
  deleteCloudflareRealtimeSession,
  mergeCloudflareRealtimeDataChannels,
  storeCloudflareRealtimeSession,
  type CloudflareRealtimeParticipantRole,
  type CloudflareRealtimeSessionRecord,
} from './cloudflare-realtime-sfu';
import { verifyThirdPartyDeviceRequest } from './third-party-api/device-signature-auth';

type HonoRequestContext = Context;

const WORKSPACE_COLOR_THEMES_ENABLED = false;
const AGLIT_REMOTE_ACCESS_ALLOWED_EMAIL_PATTERNS = [...AGLIT_INTERNAL_ADMIN_EMAILS];

/**
 * Single device registration for multi-device support.
 */
type DeviceRegistration = {
  deviceId: string;
  deviceName: string;
  agentEmailBoxes?: AgentEmailBox[];
  platform?: 'mac' | 'win' | 'linux';
  runtimeTarget?: 'vm' | 'host';
  managedByRegistry?: boolean;
  specs?: {
    modelName?: string;
    model?: string;
    hardwareModel?: string;
    productName?: string;
    marketingName?: string;
    architecture?: string;
    osVersion?: string;
    cpuModel?: string;
    cpuCores?: number;
    memoryGb?: number;
    storageGb?: number;
    battery?: {
      available?: boolean;
      status?: 'unknown' | 'not_supported';
      percentage?: number;
      charging?: boolean;
      powerSource?: string;
    };
  };
  enabled: boolean;
  registeredAt: string;
  lastUpdated: string;
  lastSeen?: string;
  managedWorkspaces?: ScopedRemoteDeviceRecord['managedWorkspaces'];
};

type PublicRemoteBootstrapDevice = {
  deviceId: string;
  deviceName: string;
  isHealthy: boolean;
  agentEmailBoxes?: AgentEmailBox[];
  platform?: 'mac' | 'win' | 'linux';
  specs?: DeviceRegistration['specs'];
  lastSeen?: string;
  lastDesktopFrameUrl: string;
  lastDesktopFrameUpdatedAt?: string;
  managedWorkspaces?: ScopedRemoteDeviceRecord['managedWorkspaces'];
};

type DevicePlatform = DeviceRegistration['platform'];
type DeviceSpecs = NonNullable<DeviceRegistration['specs']>;

const REMOTE_DEVICE_HEALTHY_MAX_AGE_MS = 10 * 60 * 1000;
const MANAGED_REMOTE_DEVICE_HEALTHY_MAX_AGE_MS = 2 * 60 * 60 * 1000;
const REMOTE_API_PREFIX = '/remote-access/api';
const REMOTE_USER_API_PREFIX = '/remote-access/user/api';
const REMOTE_PUBLIC_API_PREFIX = '/remote-access/public/api';
const REMOTE_ACCESS_PAGE_PREFIX = '/remote-access';
const REMOTE_ACCESS_AUTH_PATH = `${REMOTE_API_PREFIX}/auth`;
const REMOTE_ACCESS_LEGACY_CHAT_AUTH_PATH = `${REMOTE_API_PREFIX}/chats/auth`;
const REMOTE_ACCESS_PAGE_ENTRIES = Object.values(REMOTE_BROWSER_ROUTE_DEFS).map(
  route => route.expressPath
);
const MANAGED_DEVICE_REGISTRY_ENTRIES =
  normalizeManagedDeviceRegistryEntries(managedDeviceRegistryRaw);
const MANAGED_DEVICE_REGISTRY_BY_ID = new Map(
  MANAGED_DEVICE_REGISTRY_ENTRIES.filter(
    entry => typeof entry.deviceId === 'string' && entry.deviceId.trim().length > 0
  ).map(entry => [entry.deviceId!.trim(), entry])
);

const isHostRuntimeTarget = (value: unknown): boolean => {
  return (
    Boolean(value) &&
    typeof value === 'object' &&
    (value as { runtimeTarget?: unknown }).runtimeTarget === 'host'
  );
};

const resolveDeviceDisplayName = (
  deviceId: string | null | undefined,
  ...candidates: Array<string | null | undefined>
): string => {
  for (const candidate of candidates) {
    const trimmed = typeof candidate === 'string' ? candidate.trim() : '';
    if (trimmed) {
      return trimmed;
    }
  }
  const normalizedDeviceId = typeof deviceId === 'string' ? deviceId.trim() : '';
  return normalizedDeviceId || 'unknown-device';
};

/**
 * User tunnel registration from KV.
 */
type TunnelRegistration = {
  userId: string;
  // Multi-device support
  devices?: DeviceRegistration[];
};

type PublicRemoteBootstrapPayload = {
  availableDevices: Array<{
    deviceId: string;
    deviceName: string;
    isHealthy: boolean;
    platform?: 'mac' | 'win' | 'linux';
    specs?: {
      modelName?: string;
      model?: string;
      hardwareModel?: string;
      productName?: string;
      marketingName?: string;
      architecture?: string;
      osVersion?: string;
      cpuModel?: string;
      cpuCores?: number;
      memoryGb?: number;
      storageGb?: number;
      battery?: DeviceSpecs['battery'];
    };
    lastSeen?: string;
    managedWorkspaces?: ScopedRemoteDeviceRecord['managedWorkspaces'];
  }>;
  selectedDeviceId: string | null;
  selectedDeviceName: string | null;
  authModeHint: 'email';
  requiresApiKey: boolean;
  requiresEmail: boolean;
  requiresTwoFactor?: boolean;
};

const isLoginSafeMetadataString = (
  value: unknown,
  hiddenIds: Array<string | null | undefined>
): value is string => {
  if (typeof value !== 'string') {
    return false;
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return false;
  }
  if (/[?&](?:workspaceId|deviceId)=/i.test(trimmed)) {
    return false;
  }
  return !hiddenIds.some(id => {
    const normalizedId = typeof id === 'string' ? id.trim() : '';
    return normalizedId.length > 0 && trimmed === normalizedId;
  });
};

const buildPublicLoginHintPayload = (
  accessPayload: Record<string, unknown> | null | undefined,
  hiddenIds: Array<string | null | undefined> = []
): Record<string, unknown> | null => {
  if (!isRecord(accessPayload)) {
    return null;
  }
  const hint: Record<string, unknown> = {};
  const rawCompanyLogoUrl = accessPayload.companyLogoUrl;
  if (isLoginSafeMetadataString(rawCompanyLogoUrl, hiddenIds)) {
    hint.companyLogoUrl = rawCompanyLogoUrl.trim();
  }
  const websiteBranding = isRecord(accessPayload.websiteBranding)
    ? accessPayload.websiteBranding
    : null;
  const brandColors = isRecord(websiteBranding?.brandColors) ? websiteBranding.brandColors : null;
  if (WORKSPACE_COLOR_THEMES_ENABLED && brandColors) {
    hint.websiteBranding = { brandColors };
  }
  const allowedEmailPatterns = normalizeRemoteAccessAllowedEmailPatterns(
    accessPayload.remoteAccessAllowedEmailPatterns
  );
  if (allowedEmailPatterns.length > 0) {
    hint.remoteAccessAllowedEmailPatterns = allowedEmailPatterns;
  }
  return Object.keys(hint).length > 0 ? hint : null;
};

const buildRemoteAccessAllowedEmailPatternsForCompanyDomain = (
  companyDomain: string | null | undefined
): string[] => {
  const normalizedDomain = normalizeCompanyDomain(companyDomain);
  if (!normalizedDomain) {
    return [];
  }
  if (normalizedDomain === 'aglit.ai') {
    return AGLIT_REMOTE_ACCESS_ALLOWED_EMAIL_PATTERNS;
  }
  return [`*@${normalizedDomain}`];
};

const buildVanityPublicLoginHintPayload = (
  vanitySubdomain: string | null | undefined
): Record<string, unknown> | null => {
  const token = normalizeCompanyLookupToken(vanitySubdomain);
  if (!token) {
    return null;
  }

  const generatedWorkspace = (
    (generatedEnterpriseWorkspaces.workspaces as Array<Record<string, unknown>> | undefined) ?? []
  ).find(entry => {
    const vanitySubdomains = Array.isArray(entry.vanitySubdomains) ? entry.vanitySubdomains : [];
    return vanitySubdomains.some(
      value => typeof value === 'string' && normalizeCompanyLookupToken(value) === token
    );
  });
  const generatedHint = buildPublicLoginHintPayload(generatedWorkspace);
  if (generatedHint) {
    const generatedCompanyDomain = normalizeCompanyDomain(
      typeof generatedWorkspace?.companyId === 'string' ? generatedWorkspace.companyId : null
    );
    if (generatedCompanyDomain && !Array.isArray(generatedHint.remoteAccessAllowedEmailPatterns)) {
      return {
        ...generatedHint,
        remoteAccessAllowedEmailPatterns:
          buildRemoteAccessAllowedEmailPatternsForCompanyDomain(generatedCompanyDomain),
      };
    }
    return generatedHint;
  }

  const company = resolveBuiltinCompanyBySubdomain(token);
  const companyDomain = normalizeCompanyDomain(company?.companyId) ?? `${token}.com`;
  const companyLogoUrl = normalizeCompanyAssetLogoUrl(company?.companyLogoUrl);
  const hint: Record<string, unknown> = {
    remoteAccessAllowedEmailPatterns:
      buildRemoteAccessAllowedEmailPatternsForCompanyDomain(companyDomain),
  };
  if (companyLogoUrl) {
    hint.companyLogoUrl = companyLogoUrl;
  }
  return hint;
};

const stripLoginDeviceMetadata = (payload: Record<string, unknown>): Record<string, unknown> => {
  const sanitized: Record<string, unknown> = { ...payload };
  delete sanitized.availableDevices;
  delete sanitized.selectedDeviceId;
  delete sanitized.selectedDeviceName;
  delete sanitized.deviceId;
  delete sanitized.deviceName;
  delete sanitized._challengeDeviceId;
  const rawError = typeof sanitized.error === 'string' ? sanitized.error.trim().toLowerCase() : '';
  if (rawError === 'tunnel_unreachable' || rawError === 'device_not_found') {
    delete sanitized.error;
    delete sanitized.message;
    delete sanitized.hint;
    delete sanitized.title;
    delete sanitized.code;
  }
  const rawAccess = isRecord(sanitized.aglitAccess) ? sanitized.aglitAccess : null;
  if (rawAccess) {
    const hiddenIds = [
      rawAccess.workspaceId,
      rawAccess.deviceId,
      sanitized.workspaceId,
      sanitized.deviceId,
    ].filter((value): value is string => typeof value === 'string');
    const loginHint = buildPublicLoginHintPayload(rawAccess, hiddenIds);
    if (loginHint) {
      sanitized.aglitAccess = loginHint;
    } else {
      delete sanitized.aglitAccess;
    }
  }
  return sanitized;
};

/**
 * Parse a composite agent ID in the format "agentId@deviceId".
 * Returns { agentId, deviceId } or { agentId: input, deviceId: undefined } if no @ found.
 */
const parseCompositeAgentId = (
  compositeId: string
): { agentId: string; deviceId: string | undefined } => {
  const atIndex = compositeId.lastIndexOf('@');
  if (atIndex === -1 || atIndex === compositeId.length - 1) {
    return { agentId: compositeId, deviceId: undefined };
  }
  return {
    agentId: compositeId.slice(0, atIndex),
    deviceId: compositeId.slice(atIndex + 1),
  };
};

const getEnabledDevices = (record: TunnelRegistration): DeviceRegistration[] => {
  if (record.devices && record.devices.length > 0) {
    return record.devices.filter(d => d.enabled);
  }
  return [];
};

/**
 * Select the primary device for routing, preferring healthy devices first.
 */
const selectPrimaryDevice = (devices: DeviceRegistration[]): DeviceRegistration | null => {
  if (!devices.length) {
    return null;
  }
  return orderDevicesByHealthAndRecency(devices)[0] ?? null;
};

const orderDevicesForFallback = (devices: DeviceRegistration[]): DeviceRegistration[] => {
  return orderDevicesByHealthAndRecency(devices);
};

const TRANSIENT_TUNNEL_STATUS_CODES = new Set([502, 503, 504, 524, 530]);
const AUTH_PROXY_RETRY_DELAYS_MS = [500, 1000, 1500, 2000];
const AUTH_PROXY_FETCH_TIMEOUT_MS = 10_000;
const REMOTE_PROXY_IDEMPOTENT_RETRY_DELAYS_MS = [750, 1500, 3000, 5000];
const REMOTE_ACCESS_REQUEST_HEADER = 'x-aglit-remote-access-request';

const delay = async (ms: number): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms));
};

const fetchAuthProxyRequest = async (request: Request): Promise<Response> => {
  const abortController = new AbortController();
  const timeoutId = setTimeout(() => abortController.abort(), AUTH_PROXY_FETCH_TIMEOUT_MS);
  try {
    return await fetch(request, { signal: abortController.signal });
  } finally {
    clearTimeout(timeoutId);
  }
};

const asRecord = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

/**
 * Find a specific device by ID from a TunnelRegistration.
 */
const findDeviceById = (
  record: TunnelRegistration,
  deviceId: string
): DeviceRegistration | undefined => {
  const candidateDeviceIds = getRemoteDeviceIdAliases(deviceId);
  if (candidateDeviceIds.length === 0) {
    return undefined;
  }
  if (record.devices) {
    for (const candidateDeviceId of candidateDeviceIds) {
      const exactMatches = record.devices.filter(
        d => remoteDeviceIdsMatch(d.deviceId, candidateDeviceId) && d.enabled !== false
      );
      const selectedExactMatch = selectPrimaryDevice(exactMatches);
      if (selectedExactMatch) {
        return selectedExactMatch;
      }
    }
    return undefined;
  }
  return undefined;
};

type AuthenticatedUser = {
  id?: string;
  /** Internal user id proven by a validated session or a registry lookup. */
  registeredUserId?: string;
  email: string;
  source: 'oauth-token' | 'session' | 'remote-session' | 'public-email-session';
  sessionId?: string;
  sessionCsrfToken?: string;
  accessToken?: string;
  actorEmail?: string;
};

interface RemoteChatEnv {
  USER_REGISTRY: KVNamespace;
  EMAIL_TO_USER_ID: KVNamespace;
  USER_TUNNELS: KVNamespace;
  USER_SESSIONS: KVNamespace;
  SCOPED_REMOTE_DEVICES?: KVNamespace;
  AGLIT_REMOTE_WORKER_IDENTITY_PRIVATE_KEY?: string;
  AGLIT_CLOUDFLARE_TURN_KEY_ID?: string;
  AGLIT_CLOUDFLARE_TURN_KEY_API_TOKEN?: string;
  AGLIT_CLOUDFLARE_TURN_TTL_SECONDS?: string;
  CLOUDFLARE_REALTIME_APP_ID?: string;
  CLOUDFLARE_REALTIME_API_TOKEN?: string;
  DOMAIN_NAME?: string;
  ENVIRONMENT: string;
  DEBUG?: string;
  REMOTE_CHAT_ANALYTICS?: AnalyticsEngineDataset;
  GOOGLE_CLIENT_ID: string;
  GOOGLE_CLIENT_SECRET: string;
  GOOGLE_GMAIL_SEND_FROM_EMAIL?: string;
  GOOGLE_GMAIL_SEND_SERVICE_ACCOUNT_JSON?: string;
  GOOGLE_GMAIL_SEND_SERVICE_ACCOUNT_CLIENT_EMAIL?: string;
  GOOGLE_GMAIL_SEND_SERVICE_ACCOUNT_PRIVATE_KEY?: string;
  GOOGLE_GMAIL_SEND_DELEGATED_USER_EMAIL?: string;
  AGLIT_EMAIL_LOGIN_SIGNING_KEY?: string;
  ASSETS?: Fetcher;
  __STATIC_CONTENT?: KVNamespace;
  __STATIC_CONTENT_MANIFEST?: string;
  /** Comma-separated list of allowed origins for dev (e.g., http://localhost:6173,http://localhost:8787) */
  DEV_ALLOWED_ORIGINS?: string;
  /** URL of the Vite dev server to proxy to in development (e.g., http://localhost:5174) */
  DEV_VITE_SERVER_URL?: string;
  /** URL of the local remote access server in development (e.g., http://127.0.0.1:49218) */
  DEV_REMOTE_ACCESS_ORIGIN?: string;
  /** Local subdomain host proxy port in development (e.g., 8788) */
  DEV_SUBDOMAIN_PROXY_PORT?: string;
  /** Host for API endpoints in dev mode (e.g., localhost:8787) */
  REMOTE_DEMO_DOMAIN_ROOT?: string;
  /** Local desktop API port in development (e.g., 49217) */
  SERVER_PORT?: string;
  /** Local remote access server port in development (e.g., 49218) */
  REMOTE_ACCESS_SERVER_PORT?: string;
}

type Variables = {
  authService: AuthorizationService;
  userService: UserInformationService;
};
export type RemoteAccessApiVariables = Variables;

type CompanyMembershipScopeRecord = {
  userId: string;
  userEmail?: string;
  scopeType: 'company' | 'organization' | 'team';
  scopeId: string;
  companyId: string;
  organizationId?: string;
  teamId?: string;
  role?: string;
};

type ScopedRemoteDeviceRecord = {
  deviceId: string;
  deviceName?: string;
  platform?: DevicePlatform;
  specs?: DeviceSpecs;
  enabled?: boolean;
  registeredAt?: string;
  lastUpdated?: string;
  lastSeen?: string;
  managedByRegistry?: boolean;
  runtimeTarget?: 'vm' | 'host';
  ownerUserId?: string;
  ownerEmail?: string;
  scopeType?: 'company' | 'organization' | 'team';
  scopeId?: string;
  companyId?: string;
  organizationId?: string;
  teamId?: string;
  remoteAccessAllowedEmailPatterns?: string[];
  managedWorkspaces?: Array<{
    slug?: string;
    notes?: string;
    workspaceId?: string;
    taskIdPrefix?: string;
    companyId?: string;
    companyName?: string;
    companyLogoUrl?: string;
    primaryAssistantAgentId?: string;
    primaryAssistantName?: string;
    primaryAssistantShortDescription?: string;
    primaryAssistantExamplePhrases?: string[];
    runtimeConfig?: Record<string, unknown>;
    remoteAccessAllowedEmailPatterns?: string[];
  }>;
};

type ScopedRemoteDeviceByDeviceIndexRecord = {
  version?: number;
  deviceId?: string;
  scopedDevices?: ScopedRemoteDeviceRecord[];
  globalDevice?: ScopedRemoteDeviceRecord | null;
  updatedAt?: string;
};

type ScopedRemoteDeviceScopeIndexRecord = {
  version?: number;
  scopeType?: 'company' | 'organization' | 'team';
  scopeId?: string;
  devices?: ScopedRemoteDeviceRecord[];
  updatedAt?: string;
};

type GlobalRemoteDeviceIndexRecord = {
  version?: number;
  devices?: ScopedRemoteDeviceRecord[];
  updatedAt?: string;
};

type CompanyMembershipUserIndexRecord = {
  version?: number;
  userId?: string;
  memberships?: CompanyMembershipScopeRecord[];
  updatedAt?: string;
};

type PublishedWorkspaceReferenceRecord = {
  id: string;
  scopeType?: 'company' | 'organization' | 'team';
  scopeId?: string;
};

const getRemoteDeviceTimestamp = (
  device:
    | {
        lastSeen?: string;
        lastUpdated?: string;
        registeredAt?: string;
      }
    | null
    | undefined
): number => {
  if (!device) {
    return 0;
  }
  return Math.max(
    Date.parse(device.lastSeen ?? '') || 0,
    Date.parse(device.lastUpdated ?? '') || 0,
    Date.parse(device.registeredAt ?? '') || 0
  );
};

const normalizeDevicePlatform = (value: string | null | undefined): DevicePlatform => {
  const normalized = typeof value === 'string' ? value.trim() : '';
  return normalized === 'mac' || normalized === 'win' || normalized === 'linux'
    ? normalized
    : undefined;
};

const isRemoteDeviceHealthy = (
  device:
    | {
        lastSeen?: string;
        lastUpdated?: string;
        registeredAt?: string;
        managedByRegistry?: boolean;
      }
    | null
    | undefined,
  now = Date.now()
): boolean => {
  const timestamp = getRemoteDeviceTimestamp(device);
  const maxAgeMs =
    device?.managedByRegistry === true
      ? MANAGED_REMOTE_DEVICE_HEALTHY_MAX_AGE_MS
      : REMOTE_DEVICE_HEALTHY_MAX_AGE_MS;
  return timestamp > 0 && now - timestamp <= maxAgeMs;
};

const GLOBAL_REMOTE_DEVICE_KEY_PREFIX = 'workspace-device:global:device:';
const SCOPED_REMOTE_DEVICE_BY_DEVICE_INDEX_PREFIX = 'workspace-device:index:device:';
const SCOPED_REMOTE_DEVICE_SCOPE_INDEX_PREFIX = 'workspace-device:index:scope:';
const GLOBAL_REMOTE_DEVICE_LIST_INDEX_KEY = 'workspace-device:index:global:devices';
const AGLIT_REFERENCE_BY_ID_PREFIX = 'aglit-reference-by-id:';
const COMPANY_MEMBERSHIP_USER_INDEX_PREFIX = 'company-membership-index:user:';

const getPublicRemoteDeviceId = (deviceId: string | null | undefined): string | null => {
  const normalizedDeviceId = typeof deviceId === 'string' ? deviceId.trim() : '';
  return normalizedDeviceId || null;
};

const getRemoteDeviceIdAliases = (deviceId: string | null | undefined): string[] => {
  const normalizedDeviceId = typeof deviceId === 'string' ? deviceId.trim() : '';
  if (!normalizedDeviceId) {
    return [];
  }
  return [normalizedDeviceId];
};

const DEVICE_API_LABEL_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

const buildDeterministicDeviceApiOrigin = (
  deviceId: string | null | undefined,
  env: Pick<
    RemoteChatEnv,
    'DOMAIN_NAME' | 'ENVIRONMENT' | 'REMOTE_DEMO_DOMAIN_ROOT' | 'DEV_SUBDOMAIN_PROXY_PORT'
  >
): string | null => {
  const publicDeviceId = getPublicRemoteDeviceId(deviceId)?.trim().toLowerCase() || '';
  if (!publicDeviceId || !DEVICE_API_LABEL_PATTERN.test(publicDeviceId)) {
    return null;
  }
  if (env.ENVIRONMENT !== 'production') {
    const devRoot = env.REMOTE_DEMO_DOMAIN_ROOT?.trim().toLowerCase() || 'localhost';
    const devPort = env.DEV_SUBDOMAIN_PROXY_PORT?.trim() || '8788';
    return `http://${publicDeviceId}-api.${devRoot}:${devPort}`;
  }
  const domain = env.DOMAIN_NAME?.trim().toLowerCase() || 'aglit.ai';
  return `https://${publicDeviceId}-api.${domain}`;
};

const resolveDeviceTunnelUrl = (
  deviceId: string | null | undefined,
  env: Pick<
    RemoteChatEnv,
    'DOMAIN_NAME' | 'ENVIRONMENT' | 'REMOTE_DEMO_DOMAIN_ROOT' | 'DEV_SUBDOMAIN_PROXY_PORT'
  >
): string => buildDeterministicDeviceApiOrigin(deviceId, env) ?? '';

const resolveDeviceTunnelOrigin = (
  device: Pick<DeviceRegistration, 'deviceId'> | null | undefined,
  env: RemoteChatEnv
): { origin: string | null; reason?: string } => {
  const origin = buildDeterministicDeviceApiOrigin(device?.deviceId, env);
  if (!origin) {
    return { origin: null, reason: 'invalid_device_api_origin' };
  }
  return { origin };
};

const remoteDeviceIdsMatch = (
  candidateDeviceId: string | null | undefined,
  requestedDeviceId: string | null | undefined
): boolean => {
  const normalizedCandidate = typeof candidateDeviceId === 'string' ? candidateDeviceId.trim() : '';
  const normalizedRequested = typeof requestedDeviceId === 'string' ? requestedDeviceId.trim() : '';
  if (!normalizedCandidate || !normalizedRequested) {
    return false;
  }
  if (normalizedCandidate === normalizedRequested) {
    return true;
  }
  return (
    getPublicRemoteDeviceId(normalizedCandidate) === getPublicRemoteDeviceId(normalizedRequested)
  );
};

const resolveManagedRegistryDeviceMetadata = (
  deviceId: string | null | undefined,
  managedByRegistry: boolean | null | undefined
):
  | (Pick<DeviceRegistration, 'deviceName'> &
      Partial<
        Pick<
          DeviceRegistration,
          'agentEmailBoxes' | 'platform' | 'runtimeTarget' | 'specs' | 'managedWorkspaces'
        >
      >)
  | null => {
  const normalizedDeviceId = typeof deviceId === 'string' ? deviceId.trim() : '';
  if (!normalizedDeviceId) {
    return null;
  }
  const entry = MANAGED_DEVICE_REGISTRY_BY_ID.get(normalizedDeviceId);
  if (!entry && managedByRegistry !== true) {
    return null;
  }
  const deviceName =
    typeof entry?.deviceName === 'string' && entry.deviceName.trim().length > 0
      ? entry.deviceName.trim()
      : null;
  if (!deviceName) {
    return null;
  }
  const agentEmailBoxes = entry ? buildManagedDeviceAgentEmailBoxes(entry) : undefined;
  return {
    deviceName,
    ...(agentEmailBoxes ? { agentEmailBoxes } : {}),
    ...(entry?.platform ? { platform: entry.platform } : {}),
    ...(entry?.runtimeTarget === 'host' ? { runtimeTarget: 'host' } : {}),
    ...(entry?.specs ? { specs: entry.specs } : {}),
    ...(entry?.workspaces?.length
      ? {
          managedWorkspaces: entry.workspaces.map(workspace => ({
            slug: workspace.slug,
            ...(typeof workspace.taskIdPrefix === 'string' &&
            workspace.taskIdPrefix.trim().length > 0
              ? { taskIdPrefix: workspace.taskIdPrefix.trim() }
              : {}),
            ...(typeof workspace.workspaceId === 'string' && workspace.workspaceId.trim().length > 0
              ? { workspaceId: workspace.workspaceId.trim() }
              : {}),
            ...(typeof workspace.companyId === 'string' && workspace.companyId.trim().length > 0
              ? { companyId: workspace.companyId.trim() }
              : {}),
            ...(typeof workspace.companyName === 'string' && workspace.companyName.trim().length > 0
              ? { companyName: workspace.companyName.trim() }
              : {}),
            ...(typeof workspace.companyLogoUrl === 'string' &&
            workspace.companyLogoUrl.trim().length > 0
              ? { companyLogoUrl: workspace.companyLogoUrl.trim() }
              : {}),
            ...(typeof workspace.primaryAssistantAgentId === 'string' &&
            workspace.primaryAssistantAgentId.trim().length > 0
              ? { primaryAssistantAgentId: workspace.primaryAssistantAgentId.trim() }
              : {}),
            ...(typeof workspace.primaryAssistantName === 'string' &&
            workspace.primaryAssistantName.trim().length > 0
              ? { primaryAssistantName: workspace.primaryAssistantName.trim() }
              : {}),
            ...(typeof workspace.primaryAssistantShortDescription === 'string' &&
            workspace.primaryAssistantShortDescription.trim().length > 0
              ? {
                  primaryAssistantShortDescription:
                    workspace.primaryAssistantShortDescription.trim(),
                }
              : {}),
            ...(Array.isArray(workspace.primaryAssistantExamplePhrases)
              ? { primaryAssistantExamplePhrases: workspace.primaryAssistantExamplePhrases }
              : {}),
            ...(asRecord(workspace.runtimeConfig)
              ? { runtimeConfig: workspace.runtimeConfig }
              : {}),
            remoteAccessAllowedEmailPatterns: normalizeRemoteAccessAllowedEmailPatterns(
              workspace.remoteAccessAllowedEmailPatterns
            ),
          })),
        }
      : {}),
  };
};

const applyManagedRegistryMetadataToDeviceRegistration = (
  device: DeviceRegistration,
  managedByRegistry: boolean | null | undefined = true
): DeviceRegistration => {
  const registryMetadata = resolveManagedRegistryDeviceMetadata(device.deviceId, managedByRegistry);
  if (!registryMetadata) {
    return device;
  }
  return {
    ...device,
    deviceName: registryMetadata.deviceName,
    ...(registryMetadata.agentEmailBoxes
      ? { agentEmailBoxes: registryMetadata.agentEmailBoxes }
      : {}),
    ...(registryMetadata.platform ? { platform: registryMetadata.platform } : {}),
    ...(registryMetadata.runtimeTarget ? { runtimeTarget: registryMetadata.runtimeTarget } : {}),
    ...(registryMetadata.specs ? { specs: registryMetadata.specs } : {}),
    ...(registryMetadata.managedWorkspaces
      ? { managedWorkspaces: registryMetadata.managedWorkspaces }
      : {}),
  };
};

const loadManagedRegistryDeviceForViewer = (
  requestedDeviceId: string | null | undefined,
  viewerEmail: string | null | undefined
): ScopedRemoteDeviceRecord | null => {
  const normalizedDeviceId = typeof requestedDeviceId === 'string' ? requestedDeviceId.trim() : '';
  if (!normalizedDeviceId) {
    return null;
  }
  const entry = MANAGED_DEVICE_REGISTRY_BY_ID.get(normalizedDeviceId);
  if (!entry || entry.remoteAccess?.enabled === false) {
    return null;
  }
  if (entry.runtimeTarget === 'host') {
    return null;
  }

  const normalizedViewerEmail =
    typeof viewerEmail === 'string' ? viewerEmail.trim().toLowerCase() : '';
  const ownerEmail = entry.remoteAccess?.ownerEmail?.trim().toLowerCase() || '';
  const registeredByEmail = entry.remoteAccess?.registeredByEmail?.trim().toLowerCase() || '';
  const allowedPatterns = normalizeRemoteAccessAllowedEmailPatterns(
    entry.remoteAccessAllowedEmailPatterns
  );
  const canView =
    normalizedViewerEmail &&
    (normalizedViewerEmail === ownerEmail ||
      normalizedViewerEmail === registeredByEmail ||
      isAllowedEmailForPatterns(normalizedViewerEmail, allowedPatterns));
  if (!canView) {
    return null;
  }

  const managedWorkspaces =
    entry.workspaces?.map(workspace => ({
      slug: workspace.slug,
      ...(typeof workspace.notes === 'string' && workspace.notes.trim().length > 0
        ? { notes: workspace.notes.trim() }
        : {}),
      ...(typeof workspace.taskIdPrefix === 'string' && workspace.taskIdPrefix.trim().length > 0
        ? { taskIdPrefix: workspace.taskIdPrefix.trim() }
        : {}),
      ...(typeof workspace.workspaceId === 'string' && workspace.workspaceId.trim().length > 0
        ? { workspaceId: workspace.workspaceId.trim() }
        : {}),
      ...(typeof workspace.companyId === 'string' && workspace.companyId.trim().length > 0
        ? { companyId: workspace.companyId.trim() }
        : {}),
      ...(typeof workspace.companyName === 'string' && workspace.companyName.trim().length > 0
        ? { companyName: workspace.companyName.trim() }
        : {}),
      ...(asRecord(workspace.runtimeConfig) ? { runtimeConfig: workspace.runtimeConfig } : {}),
      remoteAccessAllowedEmailPatterns: normalizeRemoteAccessAllowedEmailPatterns(
        workspace.remoteAccessAllowedEmailPatterns
      ),
    })) ?? [];
  const agentEmailBoxes = buildManagedDeviceAgentEmailBoxes(entry);

  return {
    deviceId: normalizedDeviceId,
    deviceName: entry.deviceName.trim(),
    ...(agentEmailBoxes ? { agentEmailBoxes } : {}),
    ...(entry.platform ? { platform: entry.platform } : {}),
    enabled: true,
    managedByRegistry: true,
    scopeType: entry.remoteAccess?.scopeType,
    scopeId: entry.remoteAccess?.scopeId,
    companyId: entry.remoteAccess?.companyId,
    organizationId: entry.remoteAccess?.organizationId,
    teamId: entry.remoteAccess?.teamId,
    ownerUserId: entry.remoteAccess?.ownerUserId,
    ownerEmail: entry.remoteAccess?.ownerEmail,
    remoteAccessAllowedEmailPatterns: allowedPatterns,
    ...(managedWorkspaces.length > 0 ? { managedWorkspaces } : {}),
  };
};

type BundledManagedRemoteDeviceIndexes = {
  byDeviceId: Map<string, ScopedRemoteDeviceRecord[]>;
  byScope: Map<string, ScopedRemoteDeviceRecord[]>;
  globalByDeviceId: Map<string, ScopedRemoteDeviceRecord>;
  globalDevices: ScopedRemoteDeviceRecord[];
};

let bundledManagedRemoteDeviceIndexes: BundledManagedRemoteDeviceIndexes | null = null;

const isManagedRemoteAccessScopeType = (
  value: unknown
): value is NonNullable<ScopedRemoteDeviceRecord['scopeType']> =>
  value === 'company' || value === 'organization' || value === 'team';

const normalizeManagedRegistryWorkspaceRecord = (
  workspace: NonNullable<ManagedDeviceRegistryEntry['workspaces']>[number]
): NonNullable<ScopedRemoteDeviceRecord['managedWorkspaces']>[number] | null => {
  const slug = typeof workspace.slug === 'string' ? workspace.slug.trim() : '';
  if (!slug) {
    return null;
  }
  return {
    slug,
    ...(typeof workspace.notes === 'string' && workspace.notes.trim().length > 0
      ? { notes: workspace.notes.trim() }
      : {}),
    ...(typeof workspace.taskIdPrefix === 'string' && workspace.taskIdPrefix.trim().length > 0
      ? { taskIdPrefix: workspace.taskIdPrefix.trim() }
      : {}),
    ...(typeof workspace.workspaceId === 'string' && workspace.workspaceId.trim().length > 0
      ? { workspaceId: workspace.workspaceId.trim() }
      : {}),
    ...(typeof workspace.companyId === 'string' && workspace.companyId.trim().length > 0
      ? { companyId: workspace.companyId.trim().toLowerCase() }
      : {}),
    ...(typeof workspace.companyName === 'string' && workspace.companyName.trim().length > 0
      ? { companyName: workspace.companyName.trim() }
      : {}),
    ...(typeof workspace.companyLogoUrl === 'string' && workspace.companyLogoUrl.trim().length > 0
      ? { companyLogoUrl: workspace.companyLogoUrl.trim() }
      : {}),
    ...(typeof workspace.primaryAssistantAgentId === 'string' &&
    workspace.primaryAssistantAgentId.trim().length > 0
      ? { primaryAssistantAgentId: workspace.primaryAssistantAgentId.trim() }
      : {}),
    ...(typeof workspace.primaryAssistantName === 'string' &&
    workspace.primaryAssistantName.trim().length > 0
      ? { primaryAssistantName: workspace.primaryAssistantName.trim() }
      : {}),
    ...(typeof workspace.primaryAssistantShortDescription === 'string' &&
    workspace.primaryAssistantShortDescription.trim().length > 0
      ? { primaryAssistantShortDescription: workspace.primaryAssistantShortDescription.trim() }
      : {}),
    ...(asRecord(workspace.runtimeConfig) ? { runtimeConfig: workspace.runtimeConfig } : {}),
    remoteAccessAllowedEmailPatterns: normalizeRemoteAccessAllowedEmailPatterns(
      workspace.remoteAccessAllowedEmailPatterns
    ),
  };
};

const normalizeManagedRegistryWorkspaces = (
  entry: ManagedDeviceRegistryEntry
): NonNullable<ScopedRemoteDeviceRecord['managedWorkspaces']> =>
  (entry.workspaces ?? [])
    .map(normalizeManagedRegistryWorkspaceRecord)
    .filter(
      (
        workspace
      ): workspace is NonNullable<ScopedRemoteDeviceRecord['managedWorkspaces']>[number] =>
        Boolean(workspace)
    );

const buildBundledManagedRemoteDeviceRecord = (
  entry: ManagedDeviceRegistryEntry,
  scopeOverride?: Pick<ScopedRemoteDeviceRecord, 'scopeType' | 'scopeId' | 'companyId'>
): ScopedRemoteDeviceRecord | null => {
  const deviceId = typeof entry.deviceId === 'string' ? entry.deviceId.trim() : '';
  const deviceName = typeof entry.deviceName === 'string' ? entry.deviceName.trim() : '';
  if (!deviceId || !deviceName || entry.remoteAccess?.enabled === false) {
    return null;
  }

  const now = new Date().toISOString();
  const remoteAccess = entry.remoteAccess;
  const scopeType = scopeOverride?.scopeType ?? remoteAccess?.scopeType;
  const rawScopeId = scopeOverride?.scopeId ?? remoteAccess?.scopeId;
  const scopeId = typeof rawScopeId === 'string' ? rawScopeId.trim() : '';
  const rawCompanyId = scopeOverride?.companyId ?? remoteAccess?.companyId ?? scopeId;
  const companyId = normalizeCompanyDomain(rawCompanyId) ?? undefined;
  const managedWorkspaces = normalizeManagedRegistryWorkspaces(entry);
  const allowedPatterns = normalizeRemoteAccessAllowedEmailPatterns(
    entry.remoteAccessAllowedEmailPatterns
  );

  return {
    deviceId,
    deviceName,
    ...(entry.platform ? { platform: entry.platform } : {}),
    ...(entry.runtimeTarget === 'host' ? { runtimeTarget: 'host' } : {}),
    ...(entry.specs ? { specs: entry.specs } : {}),
    enabled: true,
    registeredAt: now,
    lastUpdated: now,
    lastSeen: now,
    managedByRegistry: true,
    ...(isManagedRemoteAccessScopeType(scopeType) && scopeId ? { scopeType, scopeId } : {}),
    ...(companyId ? { companyId } : {}),
    ...(typeof remoteAccess?.organizationId === 'string' && remoteAccess.organizationId.trim()
      ? { organizationId: remoteAccess.organizationId.trim() }
      : {}),
    ...(typeof remoteAccess?.teamId === 'string' && remoteAccess.teamId.trim()
      ? { teamId: remoteAccess.teamId.trim() }
      : {}),
    ...(typeof remoteAccess?.ownerUserId === 'string' && remoteAccess.ownerUserId.trim()
      ? { ownerUserId: remoteAccess.ownerUserId.trim() }
      : {}),
    ...(typeof remoteAccess?.ownerEmail === 'string' && remoteAccess.ownerEmail.trim()
      ? { ownerEmail: remoteAccess.ownerEmail.trim().toLowerCase() }
      : {}),
    ...(allowedPatterns.length > 0 ? { remoteAccessAllowedEmailPatterns: allowedPatterns } : {}),
    ...(managedWorkspaces.length > 0 ? { managedWorkspaces } : {}),
  };
};

const managedRemoteDeviceScopeKey = (
  scopeType: ScopedRemoteDeviceRecord['scopeType'],
  scopeId: string | null | undefined
): string | null => {
  if (!isManagedRemoteAccessScopeType(scopeType)) {
    return null;
  }
  const normalizedScopeId = typeof scopeId === 'string' ? scopeId.trim() : '';
  return normalizedScopeId ? `${scopeType}:${normalizedScopeId}` : null;
};

const addBundledManagedScopedDevice = (
  indexes: BundledManagedRemoteDeviceIndexes,
  device: ScopedRemoteDeviceRecord | null
): void => {
  if (!device || device.enabled === false) {
    return;
  }
  const deviceId = device.deviceId.trim();
  const scopeKey = managedRemoteDeviceScopeKey(device.scopeType, device.scopeId);
  if (!deviceId || !scopeKey) {
    return;
  }
  indexes.byDeviceId.set(deviceId, [...(indexes.byDeviceId.get(deviceId) ?? []), device]);
  indexes.byScope.set(scopeKey, [...(indexes.byScope.get(scopeKey) ?? []), device]);
};

const getBundledManagedRemoteDeviceIndexes = (): BundledManagedRemoteDeviceIndexes => {
  if (bundledManagedRemoteDeviceIndexes) {
    return bundledManagedRemoteDeviceIndexes;
  }

  const indexes: BundledManagedRemoteDeviceIndexes = {
    byDeviceId: new Map(),
    byScope: new Map(),
    globalByDeviceId: new Map(),
    globalDevices: [],
  };

  for (const entry of MANAGED_DEVICE_REGISTRY_ENTRIES) {
    const globalRecord = buildBundledManagedRemoteDeviceRecord(entry);
    if (!globalRecord) {
      continue;
    }
    indexes.globalByDeviceId.set(globalRecord.deviceId, globalRecord);
    indexes.globalDevices.push(globalRecord);
    addBundledManagedScopedDevice(indexes, globalRecord);

    for (const workspace of normalizeManagedRegistryWorkspaces(entry)) {
      const companyId = normalizeCompanyDomain(workspace.companyId);
      if (!companyId || companyId === globalRecord.scopeId) {
        continue;
      }
      addBundledManagedScopedDevice(
        indexes,
        buildBundledManagedRemoteDeviceRecord(entry, {
          scopeType: 'company',
          scopeId: companyId,
          companyId,
        })
      );
    }
  }

  bundledManagedRemoteDeviceIndexes = indexes;
  return indexes;
};

const mergeScopedRemoteDeviceRecordLists = (
  ...lists: Array<ScopedRemoteDeviceRecord[] | null | undefined>
): ScopedRemoteDeviceRecord[] | null => {
  const merged: ScopedRemoteDeviceRecord[] = [];
  for (const list of lists) {
    if (Array.isArray(list)) {
      merged.push(...list.filter(isScopedRemoteDeviceRecord));
    }
  }
  return merged.length > 0 ? merged : null;
};

const findBundledManagedScopedDevice = (
  candidateDeviceIds: readonly string[],
  scopeKeys: readonly string[]
): ScopedRemoteDeviceRecord | null => {
  const indexes = getBundledManagedRemoteDeviceIndexes();
  for (const deviceId of candidateDeviceIds) {
    const devices = indexes.byDeviceId.get(deviceId) ?? [];
    for (const scopeKey of scopeKeys) {
      const match = devices.find(
        device => managedRemoteDeviceScopeKey(device.scopeType, device.scopeId) === scopeKey
      );
      if (match && match.enabled !== false) {
        return match;
      }
    }
  }
  return null;
};

const normalizeRequestedRemoteDeviceId = (deviceId: string | null | undefined): string | null =>
  getRemoteDeviceIdAliases(deviceId)[0] ?? null;

const globalRemoteDeviceKey = (deviceId: string): string =>
  `${GLOBAL_REMOTE_DEVICE_KEY_PREFIX}${encodeURIComponent(deviceId.trim())}`;

const scopedRemoteDeviceByDeviceIndexKey = (deviceId: string): string =>
  `${SCOPED_REMOTE_DEVICE_BY_DEVICE_INDEX_PREFIX}${encodeURIComponent(deviceId.trim())}`;

const scopedRemoteDeviceScopeIndexKey = (
  scopeType: 'company' | 'organization' | 'team',
  scopeId: string
): string =>
  `${SCOPED_REMOTE_DEVICE_SCOPE_INDEX_PREFIX}${scopeType}:${encodeURIComponent(scopeId.trim())}:devices`;

const companyMembershipUserIndexKey = (userId: string): string =>
  `${COMPANY_MEMBERSHIP_USER_INDEX_PREFIX}${encodeURIComponent(userId.trim())}`;

const buildAglitReferenceByIdKey = (workspaceId: string): string =>
  `${AGLIT_REFERENCE_BY_ID_PREFIX}${workspaceId.trim()}`;

const AGLIT_COMPANY_DIRECTORY_PREFIX = 'aglit-company:';
type GeneratedEnterpriseWorkspaceBootstrap = {
  workspaceKey: string;
  workspaceId: string;
  vanitySubdomains: string[];
  slug: string;
  displayName: string;
  companyId: string;
  companyName: string;
  companyLogoUrl?: string;
  taskIdPrefix?: string;
  primaryAssistantAgentId?: string;
  primaryAssistantName?: string;
  primaryAssistantShortDescription?: string;
  primaryAssistantExamplePhrases?: string[];
  remoteAccessAllowedEmailPatterns?: string[];
  websiteBranding?: Record<string, unknown>;
  runtimeConfig?: Record<string, unknown>;
  bootstrapResources?: Record<string, unknown>;
  isDemoComputer?: boolean;
};

const GENERATED_ENTERPRISE_WORKSPACES =
  (generatedEnterpriseWorkspaces.workspaces as
    | GeneratedEnterpriseWorkspaceBootstrap[]
    | undefined) ?? [];

const normalizeCompanyDomain = (value: string | null | undefined): string | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const normalized = value.trim().toLowerCase();
  return normalized.length > 0 ? normalized : null;
};

const normalizeCompanyLookupToken = (value: string | null | undefined): string | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const normalized = value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '');
  return normalized.length > 0 ? normalized : null;
};

function resolveWorkspaceRemoteAccessAllowedEmailPatterns(
  workspace: Pick<
    GeneratedEnterpriseWorkspaceBootstrap,
    'companyId' | 'remoteAccessAllowedEmailPatterns'
  >
): string[] {
  const explicit = normalizeRemoteAccessAllowedEmailPatterns(
    workspace.remoteAccessAllowedEmailPatterns
  );
  if (explicit.length > 0) {
    return explicit;
  }
  const companyDomain = normalizeCompanyDomain(workspace.companyId);
  return buildRemoteAccessAllowedEmailPatternsForCompanyDomain(companyDomain);
}

const BUILTIN_COMPANY_BY_SUBDOMAIN_TOKEN = (() => {
  const lookup = new Map<string, BuiltinCompanyAllowlistEntry>();
  for (const entry of BUILTIN_COMPANY_ALLOWLIST.values()) {
    const companyDomain = normalizeCompanyDomain(entry.companyId);
    const domainLabel = companyDomain?.split('.')[0] ?? null;
    const companyNameToken = normalizeCompanyLookupToken(entry.companyName);
    const explicitTokens = [domainLabel, companyNameToken];
    for (const token of explicitTokens) {
      if (!token || lookup.has(token)) {
        continue;
      }
      lookup.set(token, entry);
    }
  }
  return lookup;
})();

const toTrimmedString = (value: unknown): string | null =>
  typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;

const firstMeaningfulLabel = (...values: Array<string | null | undefined>): string | null => {
  for (const value of values) {
    if (typeof value !== 'string') {
      continue;
    }
    const trimmed = value.trim();
    if (trimmed.length > 0) {
      return trimmed;
    }
  }
  return null;
};

const normalizeCompanyAssetLogoUrl = (companyLogoUrl: unknown): string | null => {
  const raw = toTrimmedString(companyLogoUrl);
  if (!raw) {
    return null;
  }
  if (raw.startsWith('/remote-access/assets/company-assets/')) {
    return raw;
  }
  try {
    const url = new URL(raw);
    if (
      url.pathname.startsWith('/remote-access/assets/company-assets/') &&
      (url.hostname === 'app.aglit.ai' || url.hostname.endsWith('.aglit.ai'))
    ) {
      return `${url.pathname}${url.search}${url.hash}`;
    }
  } catch {
    return raw;
  }
  return raw;
};

const resolveBuiltinPublicWorkspaceBootstrap = (params: {
  workspaceId?: string | null;
  vanitySubdomain?: string | null;
  requestOrigin?: string | null;
}): {
  accessPatch: Record<string, unknown> | null;
  isDemoComputer: boolean;
} => {
  const workspaceId = toTrimmedString(params.workspaceId);
  const vanityToken = normalizeCompanyLookupToken(params.vanitySubdomain);
  const match =
    GENERATED_ENTERPRISE_WORKSPACES.find(entry => {
      if (workspaceId && entry.workspaceId === workspaceId) {
        return true;
      }
      return vanityToken ? entry.vanitySubdomains.includes(vanityToken) : false;
    }) ?? null;

  if (!match) {
    return { accessPatch: null, isDemoComputer: false };
  }

  const companyLogoUrl = normalizeCompanyAssetLogoUrl(match.companyLogoUrl);
  const remoteAccessAllowedEmailPatterns = resolveWorkspaceRemoteAccessAllowedEmailPatterns(match);

  return {
    accessPatch: {
      workspaceId: match.workspaceId,
      slug: match.slug,
      displayName: match.displayName,
      ...(match.taskIdPrefix ? { taskIdPrefix: match.taskIdPrefix } : {}),
      companyId: match.companyId,
      companyName: match.companyName,
      ...(companyLogoUrl ? { companyLogoUrl } : {}),
      ...(match.primaryAssistantAgentId
        ? { primaryAssistantAgentId: match.primaryAssistantAgentId }
        : {}),
      ...(match.primaryAssistantName ? { primaryAssistantName: match.primaryAssistantName } : {}),
      ...(match.primaryAssistantShortDescription
        ? { primaryAssistantShortDescription: match.primaryAssistantShortDescription }
        : {}),
      ...(match.primaryAssistantExamplePhrases
        ? { primaryAssistantExamplePhrases: match.primaryAssistantExamplePhrases }
        : {}),
      ...(remoteAccessAllowedEmailPatterns.length > 0 ? { remoteAccessAllowedEmailPatterns } : {}),
      ...(match.websiteBranding ? { websiteBranding: match.websiteBranding } : {}),
      ...(match.runtimeConfig ? { runtimeConfig: match.runtimeConfig } : {}),
      ...(match.bootstrapResources ? { bootstrapResources: match.bootstrapResources } : {}),
    },
    isDemoComputer: match.isDemoComputer === true,
  };
};

const resolveBuiltinWorkspaceAssistantBootstrap = (params: {
  workspaceId?: string | null;
  vanitySubdomain?: string | null;
}): Record<string, unknown> | null => {
  const match = resolveBuiltinPublicWorkspaceBootstrap(params).accessPatch;
  if (!match) {
    return null;
  }
  return {
    ...(toTrimmedString(match.primaryAssistantAgentId)
      ? { primaryAssistantAgentId: toTrimmedString(match.primaryAssistantAgentId) }
      : {}),
    ...(toTrimmedString(match.primaryAssistantName)
      ? { primaryAssistantName: toTrimmedString(match.primaryAssistantName) }
      : {}),
    ...(toTrimmedString(match.primaryAssistantShortDescription)
      ? {
          primaryAssistantShortDescription: toTrimmedString(match.primaryAssistantShortDescription),
        }
      : {}),
    ...(Array.isArray(match.primaryAssistantExamplePhrases)
      ? { primaryAssistantExamplePhrases: match.primaryAssistantExamplePhrases }
      : {}),
  };
};

const buildGeneratedEnterpriseWorkspaceReference = (
  workspace: GeneratedEnterpriseWorkspaceBootstrap
): Record<string, unknown> => {
  const companyLogoUrl = normalizeCompanyAssetLogoUrl(workspace.companyLogoUrl);
  const remoteAccessAllowedEmailPatterns =
    resolveWorkspaceRemoteAccessAllowedEmailPatterns(workspace);
  return {
    id: workspace.workspaceId,
    workspaceId: workspace.workspaceId,
    slug: workspace.slug,
    displayName: workspace.displayName,
    ...(workspace.taskIdPrefix ? { taskIdPrefix: workspace.taskIdPrefix } : {}),
    scopeType: 'company',
    scopeId: workspace.companyId,
    companyId: workspace.companyId,
    companyName: workspace.companyName,
    origin: 'server',
    ...(companyLogoUrl ? { companyLogoUrl } : {}),
    ...(workspace.primaryAssistantAgentId
      ? { primaryAssistantAgentId: workspace.primaryAssistantAgentId }
      : {}),
    ...(workspace.primaryAssistantName
      ? { primaryAssistantName: workspace.primaryAssistantName }
      : {}),
    ...(workspace.primaryAssistantShortDescription
      ? { primaryAssistantShortDescription: workspace.primaryAssistantShortDescription }
      : {}),
    ...(workspace.primaryAssistantExamplePhrases
      ? { primaryAssistantExamplePhrases: workspace.primaryAssistantExamplePhrases }
      : {}),
    ...(remoteAccessAllowedEmailPatterns.length > 0 ? { remoteAccessAllowedEmailPatterns } : {}),
    ...(workspace.websiteBranding ? { websiteBranding: workspace.websiteBranding } : {}),
  };
};

const mergeGeneratedEnterpriseWorkspaceReferences = (
  payload: unknown,
  viewerEmail: string | null | undefined
): unknown => {
  if (!payload || typeof payload !== 'object' || !('references' in payload)) {
    return payload;
  }
  const record = payload as Record<string, unknown>;
  if (!Array.isArray(record.references)) {
    return payload;
  }
  const canSeeAllGeneratedWorkspaces = hasAglitInternalAdminAccess(viewerEmail);
  const references = [...record.references];
  const existingIds = new Set(
    references
      .map(reference =>
        reference && typeof reference === 'object'
          ? toTrimmedString(
              (reference as Record<string, unknown>).workspaceId ??
                (reference as Record<string, unknown>).id
            )
          : null
      )
      .filter((id): id is string => Boolean(id))
  );

  for (const workspace of GENERATED_ENTERPRISE_WORKSPACES) {
    if (existingIds.has(workspace.workspaceId)) {
      continue;
    }
    if (
      !canSeeAllGeneratedWorkspaces &&
      !isAllowedEmailForPatterns(viewerEmail, workspace.remoteAccessAllowedEmailPatterns ?? [])
    ) {
      continue;
    }
    references.push(buildGeneratedEnterpriseWorkspaceReference(workspace));
    existingIds.add(workspace.workspaceId);
  }

  return {
    ...record,
    references,
  };
};

const resolveBuiltinCompanyBySubdomain = (
  subdomain: string | null | undefined
): BuiltinCompanyAllowlistEntry | null => {
  const token = normalizeCompanyLookupToken(subdomain);
  if (!token) {
    return null;
  }
  return BUILTIN_COMPANY_BY_SUBDOMAIN_TOKEN.get(token) ?? null;
};

const getEmailDomain = (email: string | null | undefined): string | null => {
  if (typeof email !== 'string') {
    return null;
  }
  const normalized = email.trim().toLowerCase();
  const atIndex = normalized.lastIndexOf('@');
  if (atIndex <= 0 || atIndex >= normalized.length - 1) {
    return null;
  }
  return normalized.slice(atIndex + 1);
};

const getCompanyDirectoryKey = (companyDomain: string): string =>
  `${AGLIT_COMPANY_DIRECTORY_PREFIX}${companyDomain}`;

const isCompanyDomainAllowed = async (
  env: RemoteChatEnv,
  companyDomain: string
): Promise<boolean> => {
  const normalizedDomain = normalizeCompanyDomain(companyDomain);
  if (!normalizedDomain) {
    return false;
  }
  if (BUILTIN_COMPANY_ALLOWLIST.has(normalizedDomain)) {
    return true;
  }
  const existing = await env.USER_REGISTRY.get(getCompanyDirectoryKey(normalizedDomain), 'text');
  return typeof existing === 'string' && existing.trim().length > 0;
};

const scopedRemoteDeviceScopePrefix = (
  scopeType: 'company' | 'organization' | 'team',
  scopeId: string
): string => `workspace-device:scope:${scopeType}:${scopeId}:`;

const isScopedRemoteDeviceRecord = (value: unknown): value is ScopedRemoteDeviceRecord => {
  return (
    Boolean(value) &&
    typeof value === 'object' &&
    typeof (value as { deviceId?: unknown }).deviceId === 'string' &&
    (value as { deviceId: string }).deviceId.trim().length > 0
  );
};

const parseScopedRemoteDeviceRecordList = (value: unknown): ScopedRemoteDeviceRecord[] | null => {
  if (!value || typeof value !== 'object') {
    return null;
  }
  const devices = (value as { devices?: unknown }).devices;
  if (!Array.isArray(devices)) {
    return null;
  }
  return devices.filter(isScopedRemoteDeviceRecord);
};

const isCompanyMembershipScopeRecord = (value: unknown): value is CompanyMembershipScopeRecord => {
  return (
    Boolean(value) &&
    typeof value === 'object' &&
    typeof (value as { scopeType?: unknown }).scopeType === 'string' &&
    typeof (value as { scopeId?: unknown }).scopeId === 'string' &&
    typeof (value as { companyId?: unknown }).companyId === 'string'
  );
};

const loadIndexedScopedDevicesByDeviceId = async (
  env: RemoteChatEnv,
  deviceId: string
): Promise<ScopedRemoteDeviceRecord[] | null> => {
  const bundledDevices =
    getBundledManagedRemoteDeviceIndexes().byDeviceId.get(deviceId.trim()) ?? null;
  if (!env.SCOPED_REMOTE_DEVICES) {
    return mergeScopedRemoteDeviceRecordLists(bundledDevices);
  }
  const raw = await env.SCOPED_REMOTE_DEVICES.get(scopedRemoteDeviceByDeviceIndexKey(deviceId), {
    type: 'text',
    cacheTtlBypass: true,
  } as any);
  if (!raw) {
    return mergeScopedRemoteDeviceRecordLists(bundledDevices);
  }
  try {
    const parsed = JSON.parse(raw) as ScopedRemoteDeviceByDeviceIndexRecord;
    const kvDevices = Array.isArray(parsed.scopedDevices)
      ? parsed.scopedDevices.filter(isScopedRemoteDeviceRecord)
      : [];
    return mergeScopedRemoteDeviceRecordLists(bundledDevices, kvDevices);
  } catch {
    return mergeScopedRemoteDeviceRecordLists(bundledDevices);
  }
};

const loadIndexedScopeDevices = async (
  env: RemoteChatEnv,
  scopeType: 'company' | 'organization' | 'team',
  scopeId: string
): Promise<ScopedRemoteDeviceRecord[] | null> => {
  const bundledDevices =
    getBundledManagedRemoteDeviceIndexes().byScope.get(`${scopeType}:${scopeId.trim()}`) ?? null;
  if (!env.SCOPED_REMOTE_DEVICES) {
    return mergeScopedRemoteDeviceRecordLists(bundledDevices);
  }
  const raw = await env.SCOPED_REMOTE_DEVICES.get(
    scopedRemoteDeviceScopeIndexKey(scopeType, scopeId),
    {
      type: 'text',
      cacheTtlBypass: true,
    } as any
  );
  if (!raw) {
    return mergeScopedRemoteDeviceRecordLists(bundledDevices);
  }
  try {
    const parsed = JSON.parse(raw) as ScopedRemoteDeviceScopeIndexRecord;
    return mergeScopedRemoteDeviceRecordLists(
      bundledDevices,
      parseScopedRemoteDeviceRecordList(parsed)
    );
  } catch {
    return mergeScopedRemoteDeviceRecordLists(bundledDevices);
  }
};

const loadIndexedGlobalDevices = async (
  env: RemoteChatEnv
): Promise<ScopedRemoteDeviceRecord[] | null> => {
  const bundledDevices = getBundledManagedRemoteDeviceIndexes().globalDevices;
  if (!env.SCOPED_REMOTE_DEVICES) {
    return mergeScopedRemoteDeviceRecordLists(bundledDevices);
  }
  const raw = await env.SCOPED_REMOTE_DEVICES.get(GLOBAL_REMOTE_DEVICE_LIST_INDEX_KEY, {
    type: 'text',
    cacheTtlBypass: true,
  } as any);
  if (!raw) {
    return mergeScopedRemoteDeviceRecordLists(bundledDevices);
  }
  try {
    const parsed = JSON.parse(raw) as GlobalRemoteDeviceIndexRecord;
    return mergeScopedRemoteDeviceRecordLists(
      bundledDevices,
      parseScopedRemoteDeviceRecordList(parsed)
    );
  } catch {
    return mergeScopedRemoteDeviceRecordLists(bundledDevices);
  }
};

const selectPreferredScopedRemoteDevice = (
  devices: readonly ScopedRemoteDeviceRecord[]
): ScopedRemoteDeviceRecord | null => {
  let selected: ScopedRemoteDeviceRecord | null = null;
  let selectedTimestamp = 0;
  let selectedHealthy = false;
  const now = Date.now();
  for (const device of devices) {
    if (!isScopedRemoteDeviceRecord(device) || device.enabled === false) {
      continue;
    }
    const timestamp = getRemoteDeviceTimestamp(device);
    const healthy = isRemoteDeviceHealthy(device, now);
    if (
      !selected ||
      (healthy && !selectedHealthy) ||
      (healthy === selectedHealthy && timestamp >= selectedTimestamp)
    ) {
      selected = device;
      selectedTimestamp = timestamp;
      selectedHealthy = healthy;
    }
  }
  return selected;
};

const scopedRemoteDeviceToDeviceRegistration = (
  device: ScopedRemoteDeviceRecord
): DeviceRegistration | null => {
  if (!isScopedRemoteDeviceRecord(device) || device.enabled === false) {
    return null;
  }
  const registryMetadata = resolveManagedRegistryDeviceMetadata(
    device.deviceId,
    device.managedByRegistry
  );
  if (device.runtimeTarget === 'host' || registryMetadata?.runtimeTarget === 'host') {
    return null;
  }
  return {
    deviceId: device.deviceId,
    deviceName: resolveDeviceDisplayName(
      device.deviceId,
      registryMetadata?.deviceName,
      device.deviceName
    ),
    enabled: true,
    registeredAt: device.registeredAt || '',
    lastUpdated: device.lastUpdated || '',
    ...(device.lastSeen ? { lastSeen: device.lastSeen } : {}),
    ...(device.managedByRegistry === true ? { managedByRegistry: true } : {}),
    ...((device.platform ?? registryMetadata?.platform)
      ? { platform: device.platform ?? registryMetadata?.platform }
      : {}),
    ...((device.runtimeTarget ?? registryMetadata?.runtimeTarget)
      ? { runtimeTarget: device.runtimeTarget ?? registryMetadata?.runtimeTarget }
      : {}),
    ...((device.specs ?? registryMetadata?.specs)
      ? { specs: device.specs ?? registryMetadata?.specs }
      : {}),
    ...((registryMetadata?.managedWorkspaces ?? device.managedWorkspaces)?.length
      ? { managedWorkspaces: registryMetadata?.managedWorkspaces ?? device.managedWorkspaces }
      : {}),
  };
};

const buildDeterministicDeviceRegistration = (
  env: RemoteChatEnv,
  deviceId: string | null | undefined,
  overrides: Partial<DeviceRegistration> = {}
): DeviceRegistration | null => {
  const normalizedDeviceId = typeof deviceId === 'string' ? deviceId.trim() : '';
  if (!normalizedDeviceId || !buildDeterministicDeviceApiOrigin(normalizedDeviceId, env)) {
    return null;
  }
  return {
    deviceId: normalizedDeviceId,
    deviceName: resolveDeviceDisplayName(normalizedDeviceId, overrides.deviceName),
    enabled: overrides.enabled ?? true,
    registeredAt: overrides.registeredAt ?? '',
    lastUpdated: overrides.lastUpdated ?? '',
    ...(overrides.lastSeen ? { lastSeen: overrides.lastSeen } : {}),
    ...(overrides.managedByRegistry === true ? { managedByRegistry: true } : {}),
    ...(overrides.platform ? { platform: overrides.platform } : {}),
    ...(overrides.specs ? { specs: overrides.specs } : {}),
    ...(overrides.managedWorkspaces?.length
      ? { managedWorkspaces: overrides.managedWorkspaces }
      : {}),
  };
};

const resolveDeterministicDeviceOverrides = (
  deviceId: string | null | undefined,
  fallback?: string
): Partial<DeviceRegistration> => {
  const registryMetadata = resolveManagedRegistryDeviceMetadata(deviceId, true);
  return {
    deviceName: resolveDeviceDisplayName(deviceId, registryMetadata?.deviceName, fallback),
    ...(registryMetadata?.platform ? { platform: registryMetadata.platform } : {}),
    ...(registryMetadata?.specs ? { specs: registryMetadata.specs } : {}),
    ...(registryMetadata?.managedWorkspaces?.length
      ? { managedWorkspaces: registryMetadata.managedWorkspaces }
      : {}),
  };
};

const listCompanyMembershipsForUser = async (
  env: RemoteChatEnv,
  userId: string
): Promise<CompanyMembershipScopeRecord[]> => {
  const normalizedUserId = typeof userId === 'string' ? userId.trim() : '';
  if (!normalizedUserId) {
    return [];
  }

  const indexedRaw = await env.USER_REGISTRY.get(companyMembershipUserIndexKey(normalizedUserId), {
    type: 'text',
    cacheTtlBypass: true,
  } as any);
  if (indexedRaw) {
    try {
      const parsed = JSON.parse(indexedRaw) as CompanyMembershipUserIndexRecord;
      if (Array.isArray(parsed.memberships)) {
        return parsed.memberships.filter(isCompanyMembershipScopeRecord);
      }
    } catch {
      return [];
    }
  }
  return [];
};

const buildScopedRemoteDeviceScopePrefixes = (
  memberships: CompanyMembershipScopeRecord[]
): string[] => {
  const prefixes = new Set<string>();

  for (const membership of memberships) {
    const normalizedCompanyId = normalizeCompanyDomain(membership.companyId);
    if (normalizedCompanyId) {
      prefixes.add(scopedRemoteDeviceScopePrefix('company', normalizedCompanyId));
    }

    if (membership.scopeType === 'company' && membership.scopeId?.trim()) {
      prefixes.add(scopedRemoteDeviceScopePrefix('company', membership.scopeId.trim()));
    }

    const organizationId =
      typeof membership.organizationId === 'string' ? membership.organizationId.trim() : '';
    if (organizationId) {
      prefixes.add(scopedRemoteDeviceScopePrefix('organization', organizationId));
    }

    if (membership.scopeType === 'organization' && membership.scopeId?.trim()) {
      prefixes.add(scopedRemoteDeviceScopePrefix('organization', membership.scopeId.trim()));
    }

    const teamId = typeof membership.teamId === 'string' ? membership.teamId.trim() : '';
    if (teamId) {
      prefixes.add(scopedRemoteDeviceScopePrefix('team', teamId));
    }

    if (membership.scopeType === 'team' && membership.scopeId?.trim()) {
      prefixes.add(scopedRemoteDeviceScopePrefix('team', membership.scopeId.trim()));
    }
  }

  return Array.from(prefixes.values());
};

const loadScopedSharedDeviceForUser = async (
  env: RemoteChatEnv,
  userId: string,
  deviceId: string
): Promise<ScopedRemoteDeviceRecord | null> => {
  const candidateDeviceIds = getRemoteDeviceIdAliases(deviceId);
  if (candidateDeviceIds.length === 0) {
    return null;
  }

  const memberships = await listCompanyMembershipsForUser(env, userId);
  const prefixes = buildScopedRemoteDeviceScopePrefixes(memberships);
  const scopeKeys = prefixes
    .map(prefix =>
      prefix.startsWith('workspace-device:scope:')
        ? prefix.slice('workspace-device:scope:'.length).replace(/:$/, '')
        : ''
    )
    .filter(Boolean);
  const bundledMatch = findBundledManagedScopedDevice(candidateDeviceIds, scopeKeys);
  if (bundledMatch) {
    return bundledMatch;
  }
  if (!env.SCOPED_REMOTE_DEVICES) {
    return null;
  }
  for (const normalizedDeviceId of candidateDeviceIds) {
    for (const prefix of prefixes) {
      const raw = await env.SCOPED_REMOTE_DEVICES.get(`${prefix}device:${normalizedDeviceId}`, {
        type: 'text',
        cacheTtlBypass: true,
      } as any);
      if (!raw) {
        continue;
      }
      try {
        const parsed = JSON.parse(raw) as ScopedRemoteDeviceRecord;
        if (parsed && parsed.enabled !== false) {
          return parsed;
        }
      } catch {
        // Ignore malformed records and continue searching other accessible scopes.
      }
    }
  }

  return null;
};

const loadCompanyScopedSharedDeviceForEmailDomain = async (
  env: RemoteChatEnv,
  email: string | null | undefined,
  deviceId: string
): Promise<ScopedRemoteDeviceRecord | null> => {
  const candidateDeviceIds = getRemoteDeviceIdAliases(deviceId);
  const companyId = normalizeCompanyDomain(getEmailDomain(email));
  if (candidateDeviceIds.length === 0 || !companyId) {
    return null;
  }
  if (!(await isCompanyDomainAllowed(env, companyId))) {
    return null;
  }
  const bundledMatch = findBundledManagedScopedDevice(candidateDeviceIds, [`company:${companyId}`]);
  if (bundledMatch) {
    return bundledMatch;
  }
  if (!env.SCOPED_REMOTE_DEVICES) {
    return null;
  }
  for (const normalizedDeviceId of candidateDeviceIds) {
    const raw = await env.SCOPED_REMOTE_DEVICES.get(
      `${scopedRemoteDeviceScopePrefix('company', companyId)}device:${normalizedDeviceId}`,
      {
        type: 'text',
        cacheTtlBypass: true,
      } as any
    );
    if (!raw) {
      continue;
    }
    try {
      const parsed = JSON.parse(raw) as ScopedRemoteDeviceRecord;
      if (parsed && parsed.enabled !== false) {
        return parsed;
      }
    } catch {
      // Ignore malformed records and continue searching aliases.
    }
  }
  return null;
};

const loadScopedSharedDeviceByDeviceId = async (
  env: RemoteChatEnv,
  deviceId: string
): Promise<ScopedRemoteDeviceRecord | null> => {
  const candidateDeviceIds = getRemoteDeviceIdAliases(deviceId);
  if (candidateDeviceIds.length === 0) {
    return null;
  }

  for (const normalizedDeviceId of candidateDeviceIds) {
    const indexedDevices = await loadIndexedScopedDevicesByDeviceId(env, normalizedDeviceId);
    if (indexedDevices) {
      const preferred = selectPreferredScopedRemoteDevice(indexedDevices);
      if (preferred) {
        return preferred;
      }
    }
  }
  if (!env.SCOPED_REMOTE_DEVICES) {
    return null;
  }

  const listed = await env.SCOPED_REMOTE_DEVICES.list({
    prefix: 'workspace-device:scope:',
    limit: 1000,
  });
  for (const key of listed.keys) {
    const keyName = typeof key.name === 'string' ? key.name : '';
    if (!keyName.includes(':device:')) {
      continue;
    }
    const raw = await env.SCOPED_REMOTE_DEVICES.get(keyName, {
      type: 'text',
      cacheTtlBypass: true,
    } as any);
    if (!raw) {
      continue;
    }
    try {
      const parsed = JSON.parse(raw) as ScopedRemoteDeviceRecord;
      if (
        parsed &&
        parsed.enabled !== false &&
        getRemoteDeviceIdAliases(parsed.deviceId).some(alias => candidateDeviceIds.includes(alias))
      ) {
        return parsed;
      }
    } catch {
      // Ignore malformed records and continue searching scoped device entries.
    }
  }
  return null;
};

const loadPublishedWorkspaceReferenceById = async (
  env: RemoteChatEnv,
  workspaceId: string | null | undefined
): Promise<PublishedWorkspaceReferenceRecord | null> => {
  const normalizedWorkspaceId = workspaceId?.trim();
  if (!normalizedWorkspaceId) {
    return null;
  }

  const builtinWorkspaceMatch = GENERATED_ENTERPRISE_WORKSPACES.find(
    entry => entry.workspaceId === normalizedWorkspaceId
  );
  if (builtinWorkspaceMatch?.companyId) {
    return {
      id: normalizedWorkspaceId,
      scopeType: 'company',
      scopeId: builtinWorkspaceMatch.companyId,
    };
  }

  const referenceKey = await env.USER_REGISTRY.get(
    buildAglitReferenceByIdKey(normalizedWorkspaceId),
    {
      type: 'text',
      cacheTtlBypass: true,
    } as any
  );
  if (!referenceKey) {
    return null;
  }

  const raw = await env.USER_REGISTRY.get(referenceKey, {
    type: 'text',
    cacheTtlBypass: true,
  } as any);
  if (!raw) {
    return null;
  }

  try {
    const parsed = JSON.parse(raw) as PublishedWorkspaceReferenceRecord;
    if (!parsed || typeof parsed !== 'object') {
      return null;
    }
    const scopeType =
      parsed.scopeType === 'company' ||
      parsed.scopeType === 'organization' ||
      parsed.scopeType === 'team'
        ? parsed.scopeType
        : undefined;
    const scopeId = typeof parsed.scopeId === 'string' ? parsed.scopeId.trim() : '';
    if (!scopeType || !scopeId) {
      return null;
    }
    return {
      id: typeof parsed.id === 'string' ? parsed.id.trim() : normalizedWorkspaceId,
      scopeType,
      scopeId,
    };
  } catch {
    return null;
  }
};

const loadPreferredScopedWorkspaceDevice = async (
  env: RemoteChatEnv,
  workspaceId: string | null | undefined
): Promise<ScopedRemoteDeviceRecord | null> => {
  const reference = await loadPublishedWorkspaceReferenceById(env, workspaceId);
  if (!reference?.scopeType || !reference.scopeId) {
    return null;
  }

  const indexedDevices = await loadIndexedScopeDevices(env, reference.scopeType, reference.scopeId);
  if (indexedDevices) {
    return selectPreferredScopedRemoteDevice(indexedDevices);
  }
  return null;
};

const loadGlobalDeviceRegistrationByDeviceId = async (
  env: RemoteChatEnv,
  deviceId: string
): Promise<ScopedRemoteDeviceRecord | null> => {
  const candidateDeviceIds = getRemoteDeviceIdAliases(deviceId);
  if (candidateDeviceIds.length === 0) {
    return null;
  }

  for (const normalizedDeviceId of candidateDeviceIds) {
    const bundledDevice =
      getBundledManagedRemoteDeviceIndexes().globalByDeviceId.get(normalizedDeviceId);
    if (bundledDevice && bundledDevice.enabled !== false) {
      return bundledDevice;
    }
    if (!env.SCOPED_REMOTE_DEVICES) {
      continue;
    }
    const raw = await env.SCOPED_REMOTE_DEVICES.get(globalRemoteDeviceKey(normalizedDeviceId), {
      type: 'text',
      cacheTtlBypass: true,
    } as any);
    if (!raw) {
      continue;
    }

    try {
      const parsed = JSON.parse(raw) as ScopedRemoteDeviceRecord;
      if (parsed && parsed.enabled !== false) {
        return parsed;
      }
    } catch {
      // Ignore malformed records and continue searching aliases.
    }
  }
  return null;
};

const loadPreferredGlobalSharedDevice = async (
  env: RemoteChatEnv
): Promise<ScopedRemoteDeviceRecord | null> => {
  const indexedDevices = await loadIndexedGlobalDevices(env);
  if (indexedDevices) {
    return selectPreferredScopedRemoteDevice(indexedDevices);
  }
  return null;
};

const resolvePreferredAnonymousWorkspaceDeviceId = async (
  env: RemoteChatEnv,
  workspaceId: string | null,
  requestedDeviceId: string | null
): Promise<string | null> => {
  const normalizedRequestedDeviceId = getRemoteDeviceIdAliases(requestedDeviceId)[0] || '';
  // Explicit device selection must be sticky for workspace URLs.
  // Do not auto-hop to another "healthier" device when a concrete deviceId
  // is requested, or users will get redirected to stale ids.
  if (normalizedRequestedDeviceId) {
    return normalizedRequestedDeviceId;
  }

  const publishedDevices = await listAvailablePublishedWorkspaceDevices(env, workspaceId);
  const orderedPublishedDevices = orderDevicesByHealthAndRecency(publishedDevices);
  const now = Date.now();
  const healthyPublishedDevice = orderedPublishedDevices.find(device =>
    isRemoteDeviceHealthy(device, now)
  );

  if (healthyPublishedDevice?.deviceId) {
    return healthyPublishedDevice.deviceId;
  }

  if (orderedPublishedDevices[0]?.deviceId) {
    return orderedPublishedDevices[0].deviceId;
  }

  const preferredScopedDeviceId =
    (await loadPreferredScopedWorkspaceDevice(env, workspaceId))?.deviceId?.trim() || '';
  if (preferredScopedDeviceId) {
    return preferredScopedDeviceId;
  }

  const preferredGlobalDeviceId =
    (await loadPreferredGlobalSharedDevice(env))?.deviceId?.trim() || '';
  return preferredGlobalDeviceId || null;
};

const orderDevicesByHealthAndRecency = <T extends DeviceRegistration>(
  devices: readonly T[]
): T[] => {
  const now = Date.now();
  return devices
    .filter(device => !isHostRuntimeTarget(device))
    .sort((left, right) => {
      const leftHealthy = isRemoteDeviceHealthy(left, now);
      const rightHealthy = isRemoteDeviceHealthy(right, now);
      if (leftHealthy !== rightHealthy) {
        return leftHealthy ? -1 : 1;
      }
      return getRemoteDeviceTimestamp(right) - getRemoteDeviceTimestamp(left);
    });
};

const mergeDeviceRegistrationMetadata = <T extends DeviceRegistration>(previous: T, next: T): T => {
  const previousManagedWorkspaces = Array.isArray(previous.managedWorkspaces)
    ? previous.managedWorkspaces
    : [];
  const nextManagedWorkspaces = Array.isArray(next.managedWorkspaces) ? next.managedWorkspaces : [];
  return {
    ...previous,
    ...next,
    ...(!next.platform && previous.platform ? { platform: previous.platform } : {}),
    ...(!next.specs && previous.specs ? { specs: previous.specs } : {}),
    ...(nextManagedWorkspaces.length === 0 && previousManagedWorkspaces.length > 0
      ? { managedWorkspaces: previousManagedWorkspaces }
      : {}),
  };
};

const mergeUniqueDevicesById = <T extends DeviceRegistration>(devices: readonly T[]): T[] => {
  const byDeviceId = new Map<string, T>();
  for (const device of devices) {
    if (isHostRuntimeTarget(device)) {
      continue;
    }
    const deviceId = typeof device.deviceId === 'string' ? device.deviceId.trim() : '';
    if (!deviceId) {
      continue;
    }
    const existing = byDeviceId.get(deviceId);
    if (!existing) {
      byDeviceId.set(deviceId, device);
      continue;
    }
    const existingHealthy = isRemoteDeviceHealthy(existing);
    const candidateHealthy = isRemoteDeviceHealthy(device);
    if (candidateHealthy !== existingHealthy) {
      if (candidateHealthy) {
        byDeviceId.set(deviceId, mergeDeviceRegistrationMetadata(existing, device));
      }
      continue;
    }
    if (getRemoteDeviceTimestamp(device) >= getRemoteDeviceTimestamp(existing)) {
      byDeviceId.set(deviceId, mergeDeviceRegistrationMetadata(existing, device));
    }
  }
  return orderDevicesByHealthAndRecency(Array.from(byDeviceId.values()));
};

const listAvailablePublishedWorkspaceDevices = async (
  env: RemoteChatEnv,
  workspaceId: string | null | undefined
): Promise<DeviceRegistration[]> => {
  const devices: DeviceRegistration[] = [];
  const reference = await loadPublishedWorkspaceReferenceById(env, workspaceId);
  if (reference?.scopeType && reference.scopeId) {
    const indexedDevices = await loadIndexedScopeDevices(
      env,
      reference.scopeType,
      reference.scopeId
    );
    if (indexedDevices) {
      devices.push(
        ...indexedDevices
          .map(device => scopedRemoteDeviceToDeviceRegistration(device))
          .filter((device): device is DeviceRegistration => Boolean(device))
      );
    }
  }

  // Always merge global shared devices as a fallback pool for published workspaces.
  // This keeps stable demo hardware available even when a workspace also has scoped
  // devices such as VMs, while deduping by deviceId below prevents duplicate rows.
  const indexedGlobals = await loadIndexedGlobalDevices(env);
  if (indexedGlobals) {
    devices.push(
      ...indexedGlobals
        .map(device => scopedRemoteDeviceToDeviceRegistration(device))
        .filter((device): device is DeviceRegistration => Boolean(device))
    );
  }

  return mergeUniqueDevicesById(devices);
};

const TRANSIENT_TUNNEL_STATUSES = new Set([502, 503, 504, 520, 521, 522, 523, 524, 525, 526]);
const REMOTE_CHAT_PROXY_EVENT_STREAM_CONNECT_TIMEOUT_MS = 4_000;
const isTransientTunnelStatus = (status: number): boolean => TRANSIENT_TUNNEL_STATUSES.has(status);

const isRetryableRemoteProxyFetchError = (error: unknown): boolean => {
  if (!(error instanceof Error)) {
    return false;
  }
  const errorName = error.name.toLowerCase();
  const errorMessage = error.message.toLowerCase();
  if (errorName === 'aborterror') {
    return true;
  }
  if (errorName !== 'typeerror') {
    return false;
  }
  return (
    errorMessage.includes('fetch failed') ||
    errorMessage.includes('network') ||
    errorMessage.includes('aborted') ||
    errorMessage.includes('terminated')
  );
};

class TunnelRefreshRequiredError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TunnelRefreshRequiredError';
  }
}

const isFetchNetworkError = (error: unknown): boolean => {
  if (error instanceof TypeError) {
    return true;
  }
  if (error instanceof Error) {
    const message = error.message.toLowerCase();
    return (
      message.includes('fetch') ||
      message.includes('network') ||
      message.includes('dns') ||
      message.includes('timed out') ||
      message.includes('refused')
    );
  }
  return false;
};
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;
const EMAIL_EXACT_PATTERN_RE = /^[^\s@]+@[a-z0-9.-]+\.[a-z]{2,}$/i;
const EMAIL_DOMAIN_WILDCARD_PATTERN_RE = /^\*@[a-z0-9.-]+\.[a-z]{2,}$/i;
const trimOptionalString = (value: unknown): string | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
};
const hasRuntimeAuthBootstrapMaterial = (payload: Record<string, unknown>): boolean =>
  Boolean(
    (trimOptionalString(payload.sessionToken) &&
      (trimOptionalString(payload.remoteSessionId) ?? trimOptionalString(payload.sessionId)) &&
      trimOptionalString(payload.authenticatedEmail) &&
      trimOptionalString(payload.serverEncryptionPublicKey)) ||
    payload.requiresTwoFactor === true
  );
const maskEmailForLog = (value: unknown): string | null => {
  const normalized = trimOptionalString(value)?.toLowerCase();
  if (!normalized) {
    return null;
  }
  const atIndex = normalized.indexOf('@');
  if (atIndex <= 0) {
    return `${normalized.slice(0, 2)}***`;
  }
  const local = normalized.slice(0, atIndex);
  const domain = normalized.slice(atIndex + 1);
  return `${local.slice(0, 2)}***@${domain}`;
};
const emailDomainForLog = (value: unknown): string | null => {
  const normalized = trimOptionalString(value)?.toLowerCase();
  if (!normalized) {
    return null;
  }
  const atIndex = normalized.indexOf('@');
  return atIndex >= 0 ? normalized.slice(atIndex + 1) || null : null;
};
const normalizeRemoteAccessAllowedEmailPatterns = (value: unknown): string[] => {
  const unique = new Set<string>();
  if (Array.isArray(value)) {
    for (const entry of value) {
      if (typeof entry !== 'string') {
        continue;
      }
      const normalized = entry.trim().toLowerCase();
      if (!normalized) {
        continue;
      }
      if (
        !EMAIL_EXACT_PATTERN_RE.test(normalized) &&
        !EMAIL_DOMAIN_WILDCARD_PATTERN_RE.test(normalized)
      ) {
        continue;
      }
      unique.add(normalized);
    }
  }

  return Array.from(unique);
};

const isAllowedEmailForPatterns = (
  email: string | null | undefined,
  patterns: string[]
): boolean => {
  const normalizedEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
  if (!normalizedEmail) {
    return false;
  }
  if (hasAglitInternalAdminAccess(normalizedEmail)) {
    return true;
  }
  if (patterns.length === 0) {
    return false;
  }
  for (const pattern of patterns) {
    const normalizedPattern = pattern.trim().toLowerCase();
    if (!normalizedPattern) {
      continue;
    }
    if (normalizedPattern.startsWith('*@')) {
      const domain = normalizedPattern.slice(2);
      if (domain && normalizedEmail.endsWith(`@${domain}`)) {
        return true;
      }
      continue;
    }
    if (normalizedEmail === normalizedPattern) {
      return true;
    }
  }
  return false;
};

export const buildWorkspaceBootstrapAuthFallback = (params: {
  hasRemoteSession: boolean;
  hasSignedInUser: boolean;
  allowSignedInUserBypass: boolean;
  signedInEmail?: string | null;
  remoteAccessAllowedEmailPatterns?: unknown;
  companyId?: string | null;
}): {
  authenticated: boolean;
  requiresApiKey: boolean;
  requiresEmail: boolean;
  authMode: 'email' | 'user';
  allowedEmailPatterns: string[];
  authenticatedEmail: string | null;
} => {
  const signedInEmail = params.allowSignedInUserBypass
    ? (trimOptionalString(params.signedInEmail) ?? null)
    : null;
  const allowedEmailPatterns = normalizeRemoteAccessAllowedEmailPatterns(
    params.remoteAccessAllowedEmailPatterns
  );
  const emailAuthenticated = isAllowedEmailForPatterns(signedInEmail, allowedEmailPatterns);
  const authenticated =
    params.hasRemoteSession ||
    (params.allowSignedInUserBypass && params.hasSignedInUser) ||
    emailAuthenticated;

  return {
    authenticated,
    requiresApiKey: false,
    requiresEmail: !authenticated,
    authMode: signedInEmail ? 'user' : 'email',
    allowedEmailPatterns,
    authenticatedEmail: emailAuthenticated ? signedInEmail : null,
  };
};

const buildDirectWorkspaceIconUrl = (workspaceId: string, deviceId: string): string => {
  const normalizedWorkspaceId = workspaceId.trim();
  const normalizedDeviceId = deviceId.trim();
  const search = new URLSearchParams({
    workspaceId: normalizedWorkspaceId,
    deviceId: normalizedDeviceId,
  });
  return `/remote-access/api/workspaces/${encodeURIComponent(
    normalizedWorkspaceId
  )}/icon?${search.toString()}`;
};

const buildRequestScopedWorkspaceAccessPayload = (params: {
  workspaceId: string;
  deviceId?: string | null;
  vanitySubdomain?: string | null;
  absoluteBrandingOrigin?: string | null;
  requestOrigin?: string | null;
}): Record<string, unknown> | null => {
  const workspaceId = trimOptionalString(params.workspaceId);
  if (!workspaceId) {
    return null;
  }

  const normalizedDeviceId = trimOptionalString(params.deviceId);
  const builtinWorkspace = resolveBuiltinPublicWorkspaceBootstrap({
    workspaceId,
    vanitySubdomain: params.vanitySubdomain,
    requestOrigin: params.requestOrigin,
  }).accessPatch;
  const builtinWorkspaceAssistant = resolveBuiltinWorkspaceAssistantBootstrap({
    workspaceId,
    vanitySubdomain: params.vanitySubdomain,
  });
  const builtinCompany =
    params.vanitySubdomain && params.vanitySubdomain !== 'app'
      ? resolveBuiltinCompanyBySubdomain(params.vanitySubdomain)
      : null;
  const slug =
    trimOptionalString((builtinWorkspace as Record<string, unknown> | null)?.slug) ||
    trimOptionalString(params.vanitySubdomain) ||
    (builtinCompany?.companyId ? builtinCompany.companyId.replace(/\./g, '-') : workspaceId);
  const displayName = trimOptionalString(builtinCompany?.companyName) || slug;
  const companyId = normalizeCompanyDomain(builtinCompany?.companyId);
  const builtinDisplayName =
    trimOptionalString((builtinWorkspace as Record<string, unknown> | null)?.displayName) || null;
  const builtinCompanyId = normalizeCompanyDomain(
    trimOptionalString((builtinWorkspace as Record<string, unknown> | null)?.companyId)
  );
  const builtinCompanyName = trimOptionalString(
    (builtinWorkspace as Record<string, unknown> | null)?.companyName
  );
  const builtinCompanyLogoUrl = trimOptionalString(
    (builtinWorkspace as Record<string, unknown> | null)?.companyLogoUrl
  );
  return {
    workspaceId,
    slug,
    ...(builtinDisplayName || displayName
      ? { displayName: builtinDisplayName || displayName }
      : {}),
    ...(builtinCompanyId || companyId
      ? {
          companyId: builtinCompanyId || companyId,
          companyName: builtinCompanyName || builtinCompany?.companyName,
        }
      : {}),
    ...(builtinCompanyLogoUrl
      ? { companyLogoUrl: builtinCompanyLogoUrl }
      : builtinCompany?.companyLogoUrl
        ? { companyLogoUrl: builtinCompany.companyLogoUrl }
        : normalizedDeviceId
          ? {
              companyLogoUrl: buildWorkspaceBrandingLogoUrl(workspaceId, {
                deviceId: normalizedDeviceId,
                absoluteOrigin: params.absoluteBrandingOrigin,
              }),
            }
          : {}),
    ...(builtinWorkspace ?? {}),
    ...(builtinWorkspaceAssistant ?? {}),
  };
};

const WORKSPACE_BRANDING_LOGO_PATH = '/api/workspace-branding/logo';
const WORKSPACE_BRANDING_CACHE_CONTROL =
  'public, max-age=86400, s-maxage=86400, stale-while-revalidate=604800';
const stripBootstrapResources = (
  payload: Record<string, unknown> | null | undefined
): Record<string, unknown> | null => {
  if (!payload) {
    return null;
  }
  const { bootstrapResources: _bootstrapResources, ...rest } = payload;
  return rest;
};

const buildWorkspaceBrandingLogoUrl = (
  workspaceId: string,
  params: {
    deviceId?: string | null;
    absoluteOrigin?: string | null;
  } = {}
): string => {
  const search = new URLSearchParams({
    workspaceId: workspaceId.trim(),
  });
  const normalizedDeviceId = trimOptionalString(params.deviceId);
  if (normalizedDeviceId) {
    search.set('deviceId', normalizedDeviceId);
  }
  const relativePath = `${WORKSPACE_BRANDING_LOGO_PATH}?${search.toString()}`;
  const absoluteOrigin = trimOptionalString(params.absoluteOrigin);
  return absoluteOrigin ? `${absoluteOrigin.replace(/\/$/, '')}${relativePath}` : relativePath;
};

const resolveManagedWorkspaceAccessPatch = (
  scopedDeviceRecord: ScopedRemoteDeviceRecord | null | undefined,
  workspaceId: string | null | undefined
): Record<string, unknown> | null => {
  const normalizedWorkspaceId = trimOptionalString(workspaceId);
  if (!scopedDeviceRecord || !normalizedWorkspaceId) {
    return null;
  }
  const managedWorkspaces = Array.isArray(scopedDeviceRecord.managedWorkspaces)
    ? scopedDeviceRecord.managedWorkspaces
    : [];
  const match =
    managedWorkspaces.find(
      entry => trimOptionalString(entry?.workspaceId) === normalizedWorkspaceId
    ) ?? null;
  if (!match) {
    return null;
  }

  const remoteAccessAllowedEmailPatterns = Array.from(
    new Set([
      ...normalizeRemoteAccessAllowedEmailPatterns(match.remoteAccessAllowedEmailPatterns),
      ...normalizeRemoteAccessAllowedEmailPatterns(
        scopedDeviceRecord.remoteAccessAllowedEmailPatterns
      ),
    ])
  );
  const runtimeConfig =
    asRecord(match.runtimeConfig) ??
    (managedWorkspaces.some(workspace => trimOptionalString(workspace.slug) === 'aglit-workspace')
      ? asRecord(
          GENERATED_ENTERPRISE_WORKSPACES.find(workspace => workspace.slug === 'aglit-workspace')
            ?.runtimeConfig
        )
      : null);

  return {
    ...(trimOptionalString(match.slug) ? { slug: trimOptionalString(match.slug) } : {}),
    ...(trimOptionalString(match.workspaceId)
      ? { workspaceId: trimOptionalString(match.workspaceId) }
      : {}),
    ...(trimOptionalString(match.companyId)
      ? { companyId: trimOptionalString(match.companyId) }
      : {}),
    ...(trimOptionalString(match.companyName)
      ? { companyName: trimOptionalString(match.companyName) }
      : {}),
    ...(trimOptionalString(match.taskIdPrefix)
      ? { taskIdPrefix: trimOptionalString(match.taskIdPrefix) }
      : {}),
    ...(normalizeCompanyAssetLogoUrl(match.companyLogoUrl)
      ? { companyLogoUrl: normalizeCompanyAssetLogoUrl(match.companyLogoUrl) }
      : {}),
    ...(trimOptionalString(match.primaryAssistantAgentId)
      ? { primaryAssistantAgentId: trimOptionalString(match.primaryAssistantAgentId) }
      : {}),
    ...(trimOptionalString(match.primaryAssistantName)
      ? { primaryAssistantName: trimOptionalString(match.primaryAssistantName) }
      : {}),
    ...(trimOptionalString(match.primaryAssistantShortDescription)
      ? {
          primaryAssistantShortDescription: trimOptionalString(
            match.primaryAssistantShortDescription
          ),
        }
      : {}),
    ...(Array.isArray(match.primaryAssistantExamplePhrases)
      ? { primaryAssistantExamplePhrases: match.primaryAssistantExamplePhrases }
      : {}),
    ...(runtimeConfig ? { runtimeConfig } : {}),
    ...(remoteAccessAllowedEmailPatterns.length > 0
      ? { remoteAccessAllowedEmailPatterns }
      : Array.isArray(scopedDeviceRecord.remoteAccessAllowedEmailPatterns)
        ? { remoteAccessAllowedEmailPatterns: [] }
        : {}),
  };
};

export const materializeWorkspaceAccessPayloadForPublicRequest = (
  payload: Record<string, unknown> | null,
  workspaceId: string | null,
  deviceId?: string | null,
  params: {
    absoluteBrandingOrigin?: string | null;
    vanitySubdomain?: string | null;
  } = {}
): Record<string, unknown> | null => {
  if (!payload || !workspaceId) {
    return payload;
  }

  const rawCompanyLogoUrl = normalizeCompanyAssetLogoUrl(payload.companyLogoUrl);
  const builtinCompany =
    params.vanitySubdomain && params.vanitySubdomain !== 'app'
      ? resolveBuiltinCompanyBySubdomain(params.vanitySubdomain)
      : null;
  const normalizedBrandingUrl = buildWorkspaceBrandingLogoUrl(workspaceId, {
    deviceId,
    absoluteOrigin: params.absoluteBrandingOrigin,
  });
  const nextPayload = { ...payload };

  if (rawCompanyLogoUrl) {
    nextPayload.companyLogoUrl = rawCompanyLogoUrl;
  } else if (builtinCompany?.companyLogoUrl) {
    nextPayload.companyLogoUrl = normalizeCompanyAssetLogoUrl(builtinCompany.companyLogoUrl);
  } else {
    nextPayload.companyLogoUrl = normalizedBrandingUrl;
  }
  delete nextPayload.documentIconUrl;

  return nextPayload;
};

const REMOTE_SESSION_COOKIE_NAMES = new Set(['aglit_remote_session', 'aglit_remote_session_token']);
const SAFE_COOKIE_NAMES = new Set([...REMOTE_SESSION_COOKIE_NAMES]);
const REMOTE_WORKER_IDENTITY_PRIVATE_KEY_ENV = 'AGLIT_REMOTE_WORKER_IDENTITY_PRIVATE_KEY';
const REMOTE_WORKER_IDENTITY_ALGORITHM = 'RSA-SHA256';
const REMOTE_WORKER_IDENTITY_VERSION = 'v1';
let remoteWorkerIdentityPrivateKeyPromise: Promise<CryptoKey> | null = null;
let remoteWorkerIdentityPublicKeyFingerprintPromise: Promise<string | null> | null = null;
const CHALLENGE_DEVICE_PREFIX = 'challenge-device:';
const CHALLENGE_DEVICE_TTL_SECONDS = 10 * 60;
const REMOTE_SESSION_DEVICE_PREFIX = 'remote-session-device:';
const REMOTE_SESSION_DEVICE_TTL_SECONDS = 7 * 24 * 60 * 60;
const DEVICE_SESSION_TOKEN_PREFIX = 'device-session-token:';
const DEVICE_SESSION_TOKEN_TTL_SECONDS = 7 * 24 * 60 * 60;

const toHex = (bytes: ArrayBuffer): string =>
  Array.from(new Uint8Array(bytes))
    .map(byte => byte.toString(16).padStart(2, '0'))
    .join('');

const hashRemoteSessionToken = async (token: string): Promise<string | null> => {
  const trimmed = token.trim();
  if (!trimmed) {
    return null;
  }
  try {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(trimmed));
    return toHex(digest);
  } catch (error) {
    console.warn('[RemoteChatProxy] Failed to hash remote session token', error);
    return null;
  }
};

const buildRemoteSessionDeviceKey = (userId: string, tokenHash: string): string =>
  `${REMOTE_SESSION_DEVICE_PREFIX}${userId}:${tokenHash}`;

const buildDeviceSessionTokenKey = (userId: string, deviceId: string): string =>
  `${DEVICE_SESSION_TOKEN_PREFIX}${userId}:${deviceId}`;

const buildChallengeDeviceKey = (userId: string, challengeId: string): string =>
  `${CHALLENGE_DEVICE_PREFIX}${userId}:${challengeId}`;

const storeChallengeDeviceMapping = async (
  env: RemoteChatEnv,
  userId: string,
  challengeId: string,
  deviceId: string
): Promise<void> => {
  if (!env.USER_SESSIONS) {
    return;
  }
  try {
    await env.USER_SESSIONS.put(
      buildChallengeDeviceKey(userId, challengeId),
      JSON.stringify({
        deviceId,
        storedAt: new Date().toISOString(),
      }),
      { expirationTtl: CHALLENGE_DEVICE_TTL_SECONDS }
    );
  } catch (error) {
    console.warn('[RemoteChatProxy] Failed to persist challenge->device mapping', error);
  }
};

const loadChallengeDeviceMapping = async (
  env: RemoteChatEnv,
  userId: string,
  challengeId: string
): Promise<string | null> => {
  if (!env.USER_SESSIONS) {
    return null;
  }
  try {
    const stored = await env.USER_SESSIONS.get(
      buildChallengeDeviceKey(userId, challengeId),
      'json'
    );
    if (stored && typeof (stored as any).deviceId === 'string') {
      return String((stored as any).deviceId);
    }
  } catch (error) {
    console.warn('[RemoteChatProxy] Failed to load challenge->device mapping', error);
  }
  return null;
};

const base64urlEncode = (input: Uint8Array): string => {
  let binary = '';
  for (let index = 0; index < input.length; index += 1) {
    binary += String.fromCharCode(input[index]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '');
};

const decodeBase64DerOrPem = (input: string, pemLabel: string): Uint8Array => {
  const trimmed = input.trim();
  const normalized = trimmed.includes(`BEGIN ${pemLabel}`)
    ? trimmed
        .replace(new RegExp(`-----BEGIN ${pemLabel}-----`, 'g'), '')
        .replace(new RegExp(`-----END ${pemLabel}-----`, 'g'), '')
        .replace(/\s/g, '')
    : trimmed.replace(/\s/g, '');

  const binaryString = atob(normalized);
  const bytes = new Uint8Array(binaryString.length);
  for (let index = 0; index < binaryString.length; index += 1) {
    bytes[index] = binaryString.charCodeAt(index);
  }
  return bytes;
};

const importRemoteWorkerIdentityPrivateKey = async (env: RemoteChatEnv): Promise<CryptoKey> => {
  if (!remoteWorkerIdentityPrivateKeyPromise) {
    const privateKeyMaterial = env[REMOTE_WORKER_IDENTITY_PRIVATE_KEY_ENV]?.trim();
    if (!privateKeyMaterial) {
      throw new Error(`${REMOTE_WORKER_IDENTITY_PRIVATE_KEY_ENV} is not configured`);
    }
    const keyBytes = decodeBase64DerOrPem(privateKeyMaterial, 'PRIVATE KEY');
    const keyBuffer = new ArrayBuffer(keyBytes.byteLength);
    new Uint8Array(keyBuffer).set(keyBytes);
    remoteWorkerIdentityPrivateKeyPromise = crypto.subtle.importKey(
      'pkcs8',
      keyBuffer,
      { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
      false,
      ['sign']
    );
  }
  return remoteWorkerIdentityPrivateKeyPromise;
};

const serializeTunnelRequestBody = (body: unknown): string => {
  const canonicalizeJsonText = (value: string): string => {
    try {
      return JSON.stringify(JSON.parse(value));
    } catch {
      return value;
    }
  };
  if (body == null) {
    return '';
  }
  if (typeof body === 'string') {
    return canonicalizeJsonText(body);
  }
  if (body instanceof Uint8Array) {
    return canonicalizeJsonText(new TextDecoder().decode(body));
  }
  if (body instanceof ArrayBuffer) {
    return canonicalizeJsonText(new TextDecoder().decode(new Uint8Array(body)));
  }
  return JSON.stringify(body);
};

const sha256Base64url = async (value: string): Promise<string> => {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return base64urlEncode(new Uint8Array(digest));
};

const computeRemoteWorkerIdentityPublicKeyFingerprint = async (
  env: RemoteChatEnv
): Promise<string | null> => {
  if (!remoteWorkerIdentityPublicKeyFingerprintPromise) {
    remoteWorkerIdentityPublicKeyFingerprintPromise = (async () => {
      const privateKeyMaterial = env[REMOTE_WORKER_IDENTITY_PRIVATE_KEY_ENV]?.trim();
      if (!privateKeyMaterial) {
        return null;
      }
      try {
        const privateKey = createPrivateKey({
          key: Buffer.from(privateKeyMaterial, 'base64'),
          format: 'der',
          type: 'pkcs8',
        });
        const publicKeyDer = createPublicKey(privateKey).export({
          format: 'der',
          type: 'spki',
        }) as Buffer;
        return createHash('sha256').update(publicKeyDer).digest('base64url');
      } catch (error) {
        console.warn('[RemoteChatProxy] Failed to compute worker identity public key fingerprint', {
          error: error instanceof Error ? error.message : String(error),
        });
        return null;
      }
    })();
  }
  return await remoteWorkerIdentityPublicKeyFingerprintPromise;
};

const buildRemoteWorkerIdentityPayload = (input: {
  method: string;
  path: string;
  email: string;
  userId: string;
  authMode: string;
  timestamp: string;
  nonce: string;
  bodyHash: string;
}): string =>
  [
    `version=${REMOTE_WORKER_IDENTITY_VERSION}`,
    `method=${input.method.toUpperCase()}`,
    `path=${input.path}`,
    `email=${input.email}`,
    `userId=${input.userId}`,
    `authMode=${input.authMode}`,
    `timestamp=${input.timestamp}`,
    `nonce=${input.nonce}`,
    `bodyHash=${input.bodyHash}`,
  ].join('\n');

const buildRemoteWorkerEmailIdentityPayload = (input: {
  email: string;
  timestamp: string;
  nonce: string;
}): string =>
  [
    `version=${REMOTE_WORKER_IDENTITY_VERSION}`,
    `email=${input.email}`,
    `timestamp=${input.timestamp}`,
    `nonce=${input.nonce}`,
  ].join('\n');

const shouldAttachRemoteWorkerIdentity = (targetUrl: string): boolean => {
  try {
    const parsed = new URL(targetUrl);
    const normalizedPathname = normalizeScopedPrefix(parsed.pathname || '/');
    return (
      normalizedPathname === REMOTE_API_PREFIX ||
      normalizedPathname.startsWith(`${REMOTE_API_PREFIX}/`) ||
      normalizedPathname === '/chats' ||
      normalizedPathname.startsWith('/chats/') ||
      matchRemoteBrowserRoute(normalizedPathname) !== null
    );
  } catch {
    return false;
  }
};

const storeRemoteSessionDeviceMapping = async (
  env: RemoteChatEnv,
  userId: string,
  sessionToken: string,
  deviceId: string
): Promise<void> => {
  if (!env.USER_SESSIONS) {
    return;
  }
  const tokenHash = await hashRemoteSessionToken(sessionToken);
  if (!tokenHash) {
    return;
  }
  try {
    await env.USER_SESSIONS.put(
      buildRemoteSessionDeviceKey(userId, tokenHash),
      JSON.stringify({
        deviceId,
        storedAt: new Date().toISOString(),
      }),
      { expirationTtl: REMOTE_SESSION_DEVICE_TTL_SECONDS }
    );
  } catch (error) {
    console.warn('[RemoteChatProxy] Failed to persist remote-session->device mapping', error);
  }
};

const storeDeviceSessionTokenMapping = async (
  env: RemoteChatEnv,
  userId: string,
  deviceId: string,
  sessionToken: string
): Promise<void> => {
  if (!env.USER_SESSIONS) {
    return;
  }
  const normalizedDeviceId = deviceId.trim();
  const normalizedToken = sessionToken.trim();
  if (!normalizedDeviceId || !normalizedToken) {
    return;
  }
  try {
    await env.USER_SESSIONS.put(
      buildDeviceSessionTokenKey(userId, normalizedDeviceId),
      JSON.stringify({
        sessionToken: normalizedToken,
        storedAt: new Date().toISOString(),
      }),
      { expirationTtl: DEVICE_SESSION_TOKEN_TTL_SECONDS }
    );
  } catch (error) {
    console.warn('[RemoteChatProxy] Failed to persist device->session mapping', error);
  }
};

const loadRemoteSessionDeviceMapping = async (
  env: RemoteChatEnv,
  userId: string,
  sessionToken: string
): Promise<string | null> => {
  if (!env.USER_SESSIONS) {
    return null;
  }
  const tokenHash = await hashRemoteSessionToken(sessionToken);
  if (!tokenHash) {
    return null;
  }
  try {
    const stored = await env.USER_SESSIONS.get(
      buildRemoteSessionDeviceKey(userId, tokenHash),
      'json'
    );
    if (stored && typeof (stored as any).deviceId === 'string') {
      return String((stored as any).deviceId);
    }
  } catch (error) {
    console.warn('[RemoteChatProxy] Failed to load remote-session->device mapping', error);
  }
  return null;
};

const extractChallengeIdFromAuthPayload = (payload: unknown): string | null => {
  if (!isRecord(payload)) {
    return null;
  }
  if (typeof payload.challengeId === 'string' && payload.challengeId.trim().length > 0) {
    return payload.challengeId.trim();
  }
  if (
    isRecord(payload.challenge) &&
    typeof payload.challenge.challengeId === 'string' &&
    payload.challenge.challengeId.trim().length > 0
  ) {
    return payload.challenge.challengeId.trim();
  }
  return null;
};

const buildLatestDesktopFrameUrl = (deviceId: string, workspaceId?: string | null): string => {
  const params = new URLSearchParams({
    agentId: 'root-agent',
    deviceId,
  });
  const normalizedWorkspaceId = workspaceId?.trim();
  if (normalizedWorkspaceId) {
    params.set('workspaceId', normalizedWorkspaceId);
  }
  return `/remote-access/api/session-assets/sessions/device-latest-frame/desktop/latest.png?${params.toString()}`;
};

const extractFirstManagedWorkspaceId = (
  managedWorkspaces: ScopedRemoteDeviceRecord['managedWorkspaces'] | undefined
): string | null => {
  if (!Array.isArray(managedWorkspaces)) {
    return null;
  }
  for (const workspace of managedWorkspaces) {
    const workspaceId = workspace?.workspaceId;
    if (typeof workspaceId === 'string' && workspaceId.trim().length > 0) {
      return workspaceId.trim();
    }
  }
  return null;
};

const attachDeviceInfoToAuthPayload = (
  payload: Record<string, unknown>,
  device?: DeviceRegistration | null
): Record<string, unknown> => {
  if (!device?.deviceId) {
    return payload;
  }

  if (payload.deviceId === undefined) {
    payload.deviceId = device.deviceId;
  }
  if (payload.selectedDeviceId === undefined) {
    payload.selectedDeviceId = device.deviceId;
  }
  if (payload._challengeDeviceId === undefined) {
    payload._challengeDeviceId = device.deviceId;
  }
  const publicDeviceName = typeof device.deviceName === 'string' ? device.deviceName.trim() : '';
  if (publicDeviceName && payload.deviceName === undefined) {
    payload.deviceName = publicDeviceName;
  }
  if (publicDeviceName && payload.selectedDeviceName === undefined) {
    payload.selectedDeviceName = publicDeviceName;
  }

  const challenge = payload.challenge;
  if (isRecord(challenge)) {
    if (challenge.deviceId === undefined) {
      challenge.deviceId = device.deviceId;
    }
    if (challenge._challengeDeviceId === undefined) {
      challenge._challengeDeviceId = device.deviceId;
    }
    if (publicDeviceName && challenge.deviceLabel === undefined) {
      challenge.deviceLabel = publicDeviceName;
    }
  }

  return payload;
};

const attachAvailableDevicesToAuthPayload = (
  payload: Record<string, unknown>,
  devices: readonly DeviceRegistration[] | null | undefined,
  options?: { reachableDeviceId?: string | null }
): Record<string, unknown> => {
  const now = Date.now();
  const reachableDeviceId =
    typeof options?.reachableDeviceId === 'string' ? options.reachableDeviceId.trim() : '';
  const normalizedDevices = Array.isArray(devices)
    ? devices
        .map((device): PublicRemoteBootstrapDevice | null => {
          const deviceId = typeof device.deviceId === 'string' ? device.deviceId.trim() : '';
          const deviceName = typeof device.deviceName === 'string' ? device.deviceName.trim() : '';
          if (!deviceId || !deviceName) {
            return null;
          }
          const isReachableSelectedDevice =
            reachableDeviceId.length > 0 && remoteDeviceIdsMatch(deviceId, reachableDeviceId);
          const isSelectedManagedRegistryDevice =
            isReachableSelectedDevice &&
            (device as { managedByRegistry?: unknown }).managedByRegistry === true;
          const lastSeen =
            typeof device.lastSeen === 'string' && device.lastSeen.trim().length > 0
              ? device.lastSeen.trim()
              : typeof device.lastUpdated === 'string' && device.lastUpdated.trim().length > 0
                ? device.lastUpdated.trim()
                : typeof device.registeredAt === 'string' && device.registeredAt.trim().length > 0
                  ? device.registeredAt.trim()
                  : undefined;
          return {
            deviceId,
            deviceName,
            isHealthy:
              isReachableSelectedDevice ||
              isSelectedManagedRegistryDevice ||
              isRemoteDeviceHealthy(device, now),
            ...(Array.isArray(device.agentEmailBoxes) && device.agentEmailBoxes.length > 0
              ? { agentEmailBoxes: device.agentEmailBoxes }
              : {}),
            ...(device.platform ? { platform: device.platform } : {}),
            ...(device.specs ? { specs: device.specs } : {}),
            ...(lastSeen ? { lastSeen } : {}),
            lastDesktopFrameUrl: buildLatestDesktopFrameUrl(
              deviceId,
              extractFirstManagedWorkspaceId(device.managedWorkspaces)
            ),
            ...(lastSeen ? { lastDesktopFrameUpdatedAt: lastSeen } : {}),
            ...(Array.isArray(device.managedWorkspaces) && device.managedWorkspaces.length > 0
              ? { managedWorkspaces: device.managedWorkspaces }
              : {}),
          };
        })
        .filter((device): device is PublicRemoteBootstrapDevice => device !== null)
        .sort((left, right) => {
          if (left.isHealthy !== right.isHealthy) {
            return left.isHealthy ? -1 : 1;
          }
          const leftTimestamp = Date.parse(left.lastSeen ?? '') || 0;
          const rightTimestamp = Date.parse(right.lastSeen ?? '') || 0;
          return rightTimestamp - leftTimestamp;
        })
    : [];

  if (normalizedDevices.length > 0 && payload.availableDevices === undefined) {
    payload.availableDevices = normalizedDevices;
  }

  return payload;
};

const buildPublicRemoteBootstrapPayload = (options: {
  requestedDeviceId?: string | null;
  selectedDevice?: DeviceRegistration | null;
  devices?: readonly DeviceRegistration[] | null;
  authModeHint: 'email';
}): PublicRemoteBootstrapPayload => {
  const payload = attachAvailableDevicesToAuthPayload(
    attachDeviceInfoToAuthPayload({}, options.selectedDevice ?? null),
    options.devices ?? null,
    {
      reachableDeviceId: options.selectedDevice?.deviceId ?? options.requestedDeviceId ?? null,
    }
  );
  const rawAvailableDevices = Array.isArray(payload.availableDevices)
    ? (payload.availableDevices as PublicRemoteBootstrapDevice[])
    : [];
  const availableDevices = Array.from(
    rawAvailableDevices
      .reduce((acc, device) => {
        const normalizedDeviceId = getPublicRemoteDeviceId(device.deviceId) ?? device.deviceId;
        const candidate = {
          ...device,
          deviceId: normalizedDeviceId,
        };
        const existing = acc.get(normalizedDeviceId);
        if (!existing) {
          acc.set(normalizedDeviceId, candidate);
          return acc;
        }
        const existingHealthy = existing.isHealthy === true;
        const candidateHealthy = candidate.isHealthy === true;
        if (candidateHealthy !== existingHealthy) {
          if (candidateHealthy) {
            acc.set(normalizedDeviceId, {
              ...existing,
              ...candidate,
              ...(!candidate.platform && existing.platform ? { platform: existing.platform } : {}),
              ...(!candidate.specs && existing.specs ? { specs: existing.specs } : {}),
              ...(Array.isArray(candidate.managedWorkspaces) &&
              candidate.managedWorkspaces.length > 0
                ? {}
                : Array.isArray(existing.managedWorkspaces) && existing.managedWorkspaces.length > 0
                  ? { managedWorkspaces: existing.managedWorkspaces }
                  : {}),
            });
          }
          return acc;
        }
        const existingTimestamp = Date.parse(existing.lastSeen ?? '') || 0;
        const candidateTimestamp = Date.parse(candidate.lastSeen ?? '') || 0;
        if (candidateTimestamp >= existingTimestamp) {
          acc.set(normalizedDeviceId, {
            ...existing,
            ...candidate,
            ...(!candidate.platform && existing.platform ? { platform: existing.platform } : {}),
            ...(!candidate.specs && existing.specs ? { specs: existing.specs } : {}),
            ...(Array.isArray(candidate.managedWorkspaces) && candidate.managedWorkspaces.length > 0
              ? {}
              : Array.isArray(existing.managedWorkspaces) && existing.managedWorkspaces.length > 0
                ? { managedWorkspaces: existing.managedWorkspaces }
                : {}),
          });
        }
        return acc;
      }, new Map<string, (typeof rawAvailableDevices)[number] & { deviceId: string }>())
      .values()
  ).sort((left, right) => {
    const leftHealthy = left.isHealthy === true;
    const rightHealthy = right.isHealthy === true;
    if (leftHealthy !== rightHealthy) {
      return leftHealthy ? -1 : 1;
    }
    return (Date.parse(right.lastSeen ?? '') || 0) - (Date.parse(left.lastSeen ?? '') || 0);
  });
  const normalizedRequestedDeviceId =
    typeof options.requestedDeviceId === 'string'
      ? (getPublicRemoteDeviceId(options.requestedDeviceId.trim()) ?? '')
      : '';
  const selectedDeviceId =
    (typeof payload.deviceId === 'string' && payload.deviceId.trim().length > 0
      ? (getPublicRemoteDeviceId(payload.deviceId.trim()) ?? payload.deviceId.trim())
      : null) || (normalizedRequestedDeviceId.length > 0 ? normalizedRequestedDeviceId : null);
  const selectedDeviceName =
    typeof payload.deviceName === 'string' && payload.deviceName.trim().length > 0
      ? payload.deviceName.trim()
      : (availableDevices.find(device => remoteDeviceIdsMatch(device.deviceId, selectedDeviceId))
          ?.deviceName ?? null);

  return {
    availableDevices,
    selectedDeviceId,
    selectedDeviceName,
    authModeHint: options.authModeHint,
    requiresApiKey: false,
    requiresEmail: true,
  };
};

const mergeWorkspaceAccessPayload = (
  currentPayload: unknown,
  fallbackPayload: Record<string, unknown> | null,
  options?: { preferFallbackKeys?: string[] }
): Record<string, unknown> | null => {
  const current = isRecord(currentPayload) ? currentPayload : null;
  if (!current && !fallbackPayload) {
    return null;
  }
  if (!current) {
    return fallbackPayload ? { ...fallbackPayload } : null;
  }
  if (!fallbackPayload) {
    return { ...current };
  }

  const merged: Record<string, unknown> = { ...fallbackPayload, ...current };
  for (const [key, value] of Object.entries(current)) {
    const normalized =
      typeof value === 'string'
        ? value.trim()
        : Array.isArray(value)
          ? value.filter(Boolean)
          : value;
    const hasMeaningfulValue =
      typeof normalized === 'string'
        ? normalized.length > 0
        : Array.isArray(normalized)
          ? normalized.length > 0
          : normalized !== null && typeof normalized !== 'undefined';
    if (!hasMeaningfulValue && key in fallbackPayload) {
      merged[key] = fallbackPayload[key];
    }
  }
  const fallbackCompanyLogoUrl = normalizeCompanyAssetLogoUrl(fallbackPayload.companyLogoUrl);
  if (fallbackCompanyLogoUrl) {
    merged.companyLogoUrl = fallbackCompanyLogoUrl;
  }
  for (const key of options?.preferFallbackKeys ?? []) {
    const value = fallbackPayload[key];
    const normalized =
      typeof value === 'string'
        ? value.trim()
        : Array.isArray(value)
          ? value.filter(Boolean)
          : value;
    const hasMeaningfulValue =
      typeof normalized === 'string'
        ? normalized.length > 0
        : Array.isArray(normalized)
          ? normalized.length > 0
          : normalized !== null && typeof normalized !== 'undefined';
    if (hasMeaningfulValue) {
      merged[key] = value;
    }
  }
  delete merged.documentIconUrl;
  return merged;
};

const filterSafeCookies = (cookieHeader: string | null | undefined): string | null => {
  if (!cookieHeader) {
    return null;
  }
  const pairs = cookieHeader
    .split(';')
    .map(part => part.trim())
    .filter(Boolean);
  const filtered = pairs.filter(part => {
    const [name] = part.split('=');
    return name ? SAFE_COOKIE_NAMES.has(name.trim()) : false;
  });
  if (filtered.length === 0) {
    return null;
  }
  return filtered.join('; ');
};

const removeCookiesByName = (
  cookieHeader: string | null | undefined,
  namesToRemove: Set<string>
): string | null => {
  if (!cookieHeader) {
    return null;
  }
  const pairs = cookieHeader
    .split(';')
    .map(part => part.trim())
    .filter(Boolean);
  const filtered = pairs.filter(part => {
    const [name] = part.split('=');
    return name ? !namesToRemove.has(name.trim()) : true;
  });
  if (filtered.length === 0) {
    return null;
  }
  return filtered.join('; ');
};

const SAFE_HTTP_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Allowed WebSocket paths for remote access.
 * WebSocket upgrades to paths not in this list will be rejected.
 */
const ALLOWED_WEBSOCKET_PATHS = new Set(['/voice/ws', '/remote-access/api/voice/ws']);

/**
 * Check if a WebSocket path is allowed.
 * Handles paths with query strings by extracting just the pathname.
 */
const isAllowedWebSocketPath = (pathname: string): boolean => {
  // Normalize: remove trailing slashes and query strings
  const normalizedPath = pathname.split('?')[0].replace(/\/+$/, '');
  return ALLOWED_WEBSOCKET_PATHS.has(normalizedPath);
};

const generateNonce = (): string => {
  const array = new Uint8Array(16);
  crypto.getRandomValues(array);
  let binary = '';
  array.forEach(byte => {
    binary += String.fromCharCode(byte);
  });
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};

/**
 * Parse DEV_ALLOWED_ORIGINS env var into an array of origin strings.
 * Returns empty array if not set (production mode).
 */
const parseAllowedOrigins = (env: RemoteChatEnv): string[] => {
  if (!env.DEV_ALLOWED_ORIGINS) {
    return [];
  }
  return env.DEV_ALLOWED_ORIGINS.split(',')
    .map(o => o.trim())
    .filter(Boolean);
};

/**
 * Check if any of the allowed origins are localhost/development origins.
 */
const hasDevOrigins = (allowedOrigins: string[]): boolean =>
  allowedOrigins.some(o => o.includes('localhost') || o.includes('127.0.0.1'));

const isLocalDevHostname = (hostname: string): boolean => {
  const normalizedHostname = hostname.trim().toLowerCase();
  return (
    normalizedHostname === 'localhost' ||
    normalizedHostname.endsWith('.localhost') ||
    normalizedHostname === '127.0.0.1' ||
    normalizedHostname === '::1' ||
    normalizedHostname === '[::1]'
  );
};

/**
 * Get the app base URL for error action buttons.
 * In dev mode, redirect to the web-app dev server (port 6173).
 * In production, use the production app URL.
 */
const getAppBaseUrl = (env: RemoteChatEnv): string => {
  const isDev = hasDevOrigins(parseAllowedOrigins(env));
  if (isDev) {
    // Extract port 6173 from DEV_ALLOWED_ORIGINS if present, otherwise default to 6173
    const allowedOrigins = parseAllowedOrigins(env);
    const webAppOrigin =
      allowedOrigins.find(o => o.includes('.localhost:8788')) ??
      allowedOrigins.find(o => o.includes(':6173'));
    return webAppOrigin || getLocalAppPublicOrigin();
  }
  return 'https://app.aglit.ai';
};

const buildSecurityHeaders = (
  nonce: string,
  allowedOrigins: string[] = []
): Record<string, string> => {
  const isDev = hasDevOrigins(allowedOrigins);

  // Build extra CSP sources from allowed dev origins
  const devOrigins = allowedOrigins.filter(
    o => o.startsWith('http://localhost') || o.startsWith('http://127.0.0.1')
  );

  // For connect-src: add both http and ws versions
  const extraConnectSrc =
    devOrigins.length > 0
      ? ' ' + devOrigins.flatMap(o => [o, o.replace('http://', 'ws://')]).join(' ')
      : '';

  // For script-src: add dev origins so Vite HMR scripts can load cross-origin
  const extraScriptSrc = devOrigins.length > 0 ? ' ' + devOrigins.join(' ') : '';

  // For img-src: just the http origins
  const extraImgSrc = devOrigins.length > 0 ? ' ' + devOrigins.join(' ') : '';

  // For frame-ancestors: include dev origins or deny in production
  const frameAncestors = isDev ? `'self' ${allowedOrigins.join(' ')}` : "'none'";

  return {
    'Strict-Transport-Security': 'max-age=31536000; includeSubDomains; preload',
    'Content-Security-Policy': [
      "default-src 'self'",
      `script-src 'self' blob: 'nonce-${nonce}' https://accounts.google.com https://apis.google.com https://static.cloudflareinsights.com https://www.googletagmanager.com${extraScriptSrc}`,
      `connect-src 'self' blob: https://app.aglit.ai https://api.github.com https://accounts.google.com https://oauth2.googleapis.com https://www.googleapis.com https://*.aglit.ai https://*.trycloudflare.com https://cloudflareinsights.com https://www.google-analytics.com https://region1.google-analytics.com https://stats.g.doubleclick.net https://www.googletagmanager.com wss://*.aglit.ai wss://*.trycloudflare.com${extraConnectSrc}`,
      "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
      "font-src 'self' https://fonts.gstatic.com data:",
      // Allow https images so markdown/rendered content can load external assets
      `img-src 'self' data: blob: https: https://lh3.googleusercontent.com https://lh4.googleusercontent.com https://lh5.googleusercontent.com https://lh6.googleusercontent.com https://app.aglit.ai https://www.google-analytics.com${extraImgSrc}`,
      "frame-src 'self' https://accounts.google.com",
      `frame-ancestors ${frameAncestors}`,
      "base-uri 'self' https://*.aglit.ai https://*.trycloudflare.com",
      "form-action 'self' https://accounts.google.com",
      "object-src 'none'",
      // Only upgrade insecure requests in production (no dev origins)
      ...(isDev ? [] : ['upgrade-insecure-requests']),
    ].join('; '),
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': isDev ? 'SAMEORIGIN' : 'DENY',
    'Permissions-Policy': 'camera=(self), microphone=*, geolocation=()',
  };
};

const getRemoteEnv = (c: HonoRequestContext): RemoteChatEnv => c.env as RemoteChatEnv;

const applySecurityHeaders = (headers: Headers, nonce: string, allowedOrigins: string[] = []) => {
  const securityHeaders = buildSecurityHeaders(nonce, allowedOrigins);
  Object.entries(securityHeaders).forEach(([key, value]) => {
    headers.set(key, value);
  });
};

/**
 * Apply CORS headers to a response if the origin is allowed.
 * Used for cross-origin API requests in local dev and production.
 */
const applyCorsHeaders = (headers: Headers, origin: string | undefined, env: RemoteChatEnv) => {
  if (!origin) return;

  // Build allowed origins: production + dev origins
  const devOrigins = parseAllowedOrigins(env);
  const allAllowedOrigins = new Set([...PRODUCTION_SESSION_SYNC_ORIGINS, ...devOrigins]);

  if (allAllowedOrigins.has(origin)) {
    headers.set('Access-Control-Allow-Origin', origin);
    headers.set('Access-Control-Allow-Credentials', 'true');
    headers.set(
      'Access-Control-Expose-Headers',
      [
        'X-Aglit-Encrypted',
        'X-Aglit-Request-Nonce',
        'X-Aglit-Request-Signature',
        'X-Aglit-Remote-Session',
      ].join(', ')
    );
    headers.set('Vary', 'Origin');
  }
};

const rewriteApiBaseBootstrap = (
  html: string,
  absoluteApiBase: string,
  relativeApiPath: string
): string => {
  let output = html.replace(
    /window\.__API_BASE_URL__\s*=\s*['"][^'"]*['"]/g,
    `window.__API_BASE_URL__ = '${absoluteApiBase}'`
  );
  output = output.replace(
    /window\.__REMOTE_CHAT_API_BASE_PATH__\s*=\s*['"][^'"]*['"]/g,
    `window.__REMOTE_CHAT_API_BASE_PATH__ = '${relativeApiPath}'`
  );
  return output;
};

const normalizeScopedPrefix = (value: string): string =>
  value.replace(/\/remote-access\/{2,}/g, '/remote-access/');

const canonicalizeRemoteAccessPath = (pathname: string): string => {
  const normalizedPath = normalizeScopedPrefix(pathname || '/');
  if (
    normalizedPath === '/remote-access/workspaces' ||
    normalizedPath === '/remote-access/workspaces/'
  ) {
    return REMOTE_ACCESS_PAGE_PREFIX;
  }
  return normalizedPath;
};

const ensureCanonicalRemotePath = (rawPath: string, basePrefix: string): string => {
  const normalizedScope = basePrefix.replace(/\/$/, '');
  let normalized = rawPath.replace(/^\.\//, '/');
  if (!normalized.startsWith('/')) {
    normalized = `/${normalized}`;
  }
  if (normalized === '/remote-access') {
    return normalized;
  }
  if (normalized === normalizedScope) {
    return normalized;
  }
  if (normalized.startsWith(normalizedScope + '/')) {
    return normalized;
  }
  if (normalized.startsWith('/remote-access/')) {
    return normalized;
  }
  return normalizeScopedPrefix(`${normalizedScope}${normalized}`);
};

const PRESERVED_ROOT_ASSET_PATHS = new Set([
  '/favicon.png',
  '/logo.png',
  '/logo-icon.png',
  '/aglit-splash-screen.mp4',
  '/startup-triangle-overlay-vertical.svg',
  '/startup-bootstrap.js',
  '/oauth-callback-bridge.js',
]);
const PRESERVED_ROOT_ASSET_PATH_PREFIXES = ['/models/'] as const;

const PRESERVED_VITE_DEV_PATH_PREFIXES = [
  '/@vite',
  '/@react-refresh',
  '/@fs/',
  '/src/',
  '/node_modules/.vite/',
];

const rewriteAssetUrls = (html: string, _agentId: string | null, basePrefix: string): string => {
  const encodePath = (rawPath: string): string => ensureCanonicalRemotePath(rawPath, basePrefix);
  const getNormalizedAssetPath = (value: string): string => {
    const trimmed = value.trim();
    const queryIndex = trimmed.search(/[?#]/);
    return queryIndex >= 0 ? trimmed.slice(0, queryIndex) : trimmed;
  };

  const shouldRewritePath = (value: string): boolean => {
    const trimmed = value.trim();
    if (trimmed.length === 0) {
      return false;
    }
    if (/^(?:[a-z][a-z0-9+\-.]*:|\/\/|#)/i.test(trimmed)) {
      return false;
    }
    const normalizedAssetPath = getNormalizedAssetPath(trimmed);
    if (
      normalizedAssetPath.startsWith('/') &&
      PRESERVED_VITE_DEV_PATH_PREFIXES.some(prefix => normalizedAssetPath.startsWith(prefix))
    ) {
      return false;
    }
    if (
      normalizedAssetPath.startsWith('/') &&
      PRESERVED_ROOT_ASSET_PATHS.has(normalizedAssetPath)
    ) {
      return false;
    }
    return true;
  };

  let rewritten = html.replace(
    /((?:src|href)=["'])([^"']+)(["'])/gi,
    (match, prefix: string, path: string, suffix: string) => {
      if (!shouldRewritePath(path)) {
        return match;
      }
      return `${prefix}${encodePath(path)}${suffix}`;
    }
  );

  rewritten = rewritten.replace(
    /url\((['"]?)([^)'"]+)(\1)?\)/gi,
    (match, quote = '', rawPath: string) => {
      if (!shouldRewritePath(rawPath)) {
        return match;
      }
      const q = quote || '';
      return `url(${q}${encodePath(rawPath)}${q})`;
    }
  );

  const normalizedOutput = normalizeScopedPrefix(rewritten);
  const normalizedScope = basePrefix.replace(/\/$/, '');
  if (!normalizedScope) {
    return normalizedOutput;
  }

  return normalizedOutput
    .replaceAll(`${normalizedScope}/favicon.png`, '/favicon.png')
    .replaceAll(`${normalizedScope}/logo-icon.png`, '/logo-icon.png')
    .replaceAll(`${normalizedScope}/aglit-splash-screen.mp4`, '/aglit-splash-screen.mp4')
    .replaceAll(
      `${normalizedScope}/startup-triangle-overlay-vertical.svg`,
      '/startup-triangle-overlay-vertical.svg'
    );
};

const escapeRegex = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const rewriteInternalApiUrls = (
  html: string,
  _staticPrefix: string,
  apiPrefix: string,
  _agentId: string | null
): string => {
  let output = html;

  const routes = ['/remote-user-access', '/remote-api', '/remote-access'];
  for (const route of routes) {
    const pattern = new RegExp('([\'"`])' + escapeRegex(route), 'g');
    output = output.replace(pattern, (_match, quote: string) => {
      const scopedRoute = ensureCanonicalRemotePath(route, apiPrefix);
      return `${quote}${scopedRoute}`;
    });
  }

  return normalizeScopedPrefix(output);
};

const addNonceToInlineScripts = (html: string, nonce: string): string => {
  if (!nonce) {
    return html;
  }
  return html.replace(/<script\b([^>]*)>/gi, (_match, attrs: string) => {
    const normalizedAttrs = /\snonce\s*=/i.test(attrs)
      ? attrs.replace(/\snonce\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/i, '')
      : attrs;
    return `<script${normalizedAttrs} nonce="${nonce}">`;
  });
};

const STATIC_CONTENT_ORIGIN = 'https://static-chat';

const MIME_TYPE_LOOKUP: Record<string, string> = {
  '.js': 'application/javascript; charset=UTF-8',
  '.css': 'text/css; charset=UTF-8',
  '.html': 'text/html; charset=UTF-8',
  '.json': 'application/json; charset=UTF-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=UTF-8',
};

const guessMimeType = (assetPath: string): string => {
  const dotIndex = assetPath.lastIndexOf('.');
  if (dotIndex === -1) {
    return 'application/octet-stream';
  }
  const ext = assetPath.substring(dotIndex).toLowerCase();
  return MIME_TYPE_LOOKUP[ext] ?? 'application/octet-stream';
};

const app = new Hono<{ Bindings: RemoteChatEnv; Variables: Variables }>();
app.use('*', async (c, next) => {
  initializeInfoLogging(getRemoteEnv(c));
  await next();
});

/**
 * Production session sync origins (always allowed).
 * Dev origins are dynamically added from DEV_ALLOWED_ORIGINS env var.
 */
const PRODUCTION_SESSION_SYNC_ORIGINS = ['https://app.aglit.ai'];

/**
 * Build the allowed session sync origins set from env.
 * Includes production origins plus any DEV_ALLOWED_ORIGINS.
 */
const buildSessionSyncOrigins = (env: RemoteChatEnv): Set<string> => {
  const devOrigins = parseAllowedOrigins(env);
  return new Set([...PRODUCTION_SESSION_SYNC_ORIGINS, ...devOrigins]);
};

const isAllowedVanitySessionSyncOrigin = (origin: string, env: RemoteChatEnv): boolean => {
  try {
    const parsed = new URL(origin);
    const hostname = parsed.hostname.trim().toLowerCase();
    if (!hostname) {
      return false;
    }

    if (parsed.protocol === 'https:' && hostname.endsWith('.aglit.ai')) {
      return true;
    }

    if (env.ENVIRONMENT !== 'production' && parsed.protocol === 'http:') {
      const demoDomainRoot =
        (env.REMOTE_DEMO_DOMAIN_ROOT || 'localhost').trim().toLowerCase() || 'localhost';
      return hostname === demoDomainRoot || hostname.endsWith(`.${demoDomainRoot}`);
    }
  } catch {
    return false;
  }

  return false;
};

const SESSION_SYNC_CANONICAL_PATH = `${REMOTE_API_PREFIX}/session/sync`;
const SESSION_SYNC_PATHS = [
  SESSION_SYNC_CANONICAL_PATH,
  `${REMOTE_USER_API_PREFIX}/session/sync`,
  `${REMOTE_PUBLIC_API_PREFIX}/session/sync`,
];

const ACCESS_TOKEN_COOKIE = 'aglit_access_token';
const REFRESH_TOKEN_COOKIE = 'aglit_refresh_token';
const ACCESS_TOKEN_EXPIRES_COOKIE = 'aglit_access_token_expires_at';
const AGENT_ID_COOKIE = 'aglit_chat_agent_id';
const DEVICE_ID_COOKIE = 'aglit_chat_device_id';
const PUBLIC_EMAIL_AUTH_SESSION_COOKIE = 'aglit_remote_access_auth';

const buildPublicEmailAuthCookie = (email: string | null, isSecure: boolean): string => {
  const secureFlag = isSecure ? ' Secure;' : '';
  if (!email) {
    return `${PUBLIC_EMAIL_AUTH_SESSION_COOKIE}=; Path=/; HttpOnly;${secureFlag} SameSite=Strict; Max-Age=0`;
  }
  return `${PUBLIC_EMAIL_AUTH_SESSION_COOKIE}=${encodeURIComponent(email)}; Path=/; HttpOnly;${secureFlag} SameSite=Strict; Max-Age=${7 * 24 * 60 * 60}`;
};

const parseCookieValue = (cookieHeader: string | null | undefined, name: string): string | null => {
  if (!cookieHeader) {
    return null;
  }
  const pattern = new RegExp(`(?:^|;\\s*)${name}=([^;]*)`);
  const match = cookieHeader.match(pattern);
  if (!match) {
    return null;
  }
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return match[1];
  }
};

const setPublicEmailAuthCookie = (headers: Headers, email: string | null, isSecure: boolean) => {
  headers.append('Set-Cookie', buildPublicEmailAuthCookie(email, isSecure));
};

const setTokenCookies = (
  c: HonoRequestContext,
  authService: AuthorizationService,
  tokens: {
    accessToken?: string | null | undefined;
    refreshToken?: string | null | undefined;
    expiresAt?: string | null | undefined;
    expiresInSeconds?: number | null | undefined;
  }
) => {
  const { accessToken, refreshToken, expiresAt, expiresInSeconds } = tokens;
  const effectiveExpiresIn = expiresInSeconds ?? 3600;
  // Secure flag depends on request protocol (same code path for dev/prod)
  const isSecure = new URL(c.req.url).protocol === 'https:';

  if (accessToken) {
    // httpOnly: false allows JavaScript to read the cookie for WebSocket auth
    // WebSocket connections can't use cookies directly in some environments,
    // so the client reads this cookie and passes it as a 'token' query param
    const accessTokenOptions = authService.getSecureCookieOptions({
      secure: isSecure,
      sameSite: 'Strict',
      maxAgeSeconds: effectiveExpiresIn,
      httpOnly: false,
    });
    c.header(
      'Set-Cookie',
      `${ACCESS_TOKEN_COOKIE}=${encodeURIComponent(accessToken)}; ${accessTokenOptions}`,
      { append: true }
    );
  }

  if (refreshToken) {
    const refreshTokenOptions = authService.getSecureCookieOptions({
      secure: isSecure,
      sameSite: 'Strict',
      maxAgeSeconds: 60 * 60 * 24 * 30,
    });
    c.header(
      'Set-Cookie',
      `${REFRESH_TOKEN_COOKIE}=${encodeURIComponent(refreshToken)}; ${refreshTokenOptions}`,
      { append: true }
    );
  }

  if (expiresAt) {
    const expiresOptions = authService.getSecureCookieOptions({
      secure: isSecure,
      sameSite: 'Strict',
      maxAgeSeconds: effectiveExpiresIn,
    });
    c.header(
      'Set-Cookie',
      `${ACCESS_TOKEN_EXPIRES_COOKIE}=${encodeURIComponent(expiresAt)}; ${expiresOptions}`,
      { append: true }
    );
  }
};

const DEFAULT_ALLOWED_TUNNEL_SUFFIXES = ['.trycloudflare.com', '.cfargotunnel.com'];

const parseAllowedTunnelSuffixes = (env: RemoteChatEnv): string[] => {
  const raw = (env as any).ALLOWED_TUNNEL_HOST_SUFFIXES;
  if (typeof raw !== 'string' || raw.trim().length === 0) {
    return DEFAULT_ALLOWED_TUNNEL_SUFFIXES;
  }
  return raw
    .split(',')
    .map(v => v.trim().toLowerCase())
    .filter(Boolean);
};

const isAllowedTunnelHost = (hostname: string, env: RemoteChatEnv): boolean => {
  const normalized = hostname.trim().toLowerCase();
  if (!normalized) return false;

  // In production, keep a tight allowlist for any legacy tunnel origin that reaches this helper.
  // In non-production, allow any hostname so local dev and tests can use stubs/domains.
  const isProduction = env.ENVIRONMENT === 'production';
  if (!isProduction) return true;

  const allowSuffixes = parseAllowedTunnelSuffixes(env);
  return allowSuffixes.some(
    suffix => normalized === suffix.slice(1) || normalized.endsWith(suffix)
  );
};

const normalizeTunnelOrigin = (
  value: string | null | undefined,
  env: RemoteChatEnv
): { origin: string | null; reason?: string } => {
  if (!value) {
    return { origin: null, reason: 'missing' };
  }
  try {
    const candidate = value.startsWith('http') ? value : `https://${value}`;
    const url = new URL(candidate);

    // Reject embedded credentials and any non-origin URL shapes.
    if (url.username || url.password) {
      return { origin: null, reason: 'credentials_in_url' };
    }
    if (url.pathname !== '/' || url.search || url.hash) {
      return { origin: null, reason: 'non_origin_url' };
    }

    // In production, require https to avoid downgrade/mitm.
    if (env.ENVIRONMENT === 'production' && url.protocol !== 'https:') {
      return { origin: null, reason: 'https_required' };
    }

    if (!isAllowedTunnelHost(url.hostname, env)) {
      return { origin: null, reason: 'host_not_allowed' };
    }

    return { origin: url.origin };
  } catch {
    return { origin: null, reason: 'parse_error' };
  }
};

const tunnelOriginForLog = (
  value: string | null | undefined,
  env: RemoteChatEnv
): { origin: string | null; invalidReason: string | null } => {
  const normalized = normalizeTunnelOrigin(value, env);
  return {
    origin: normalized.origin,
    invalidReason: normalized.origin ? null : (normalized.reason ?? 'invalid'),
  };
};

const deviceRegistrationForLog = (
  device: DeviceRegistration | null | undefined,
  env: RemoteChatEnv
): Record<string, unknown> | null => {
  if (!device) {
    return null;
  }
  const tunnel = resolveDeviceTunnelOrigin(device, env);
  return {
    deviceId: device.deviceId,
    deviceName: device.deviceName,
    platform: device.platform ?? null,
    managedByRegistry: device.managedByRegistry === true,
    enabled: device.enabled !== false,
    tunnelOrigin: tunnel.origin,
    tunnelInvalidReason: tunnel.origin ? null : (tunnel.reason ?? 'invalid'),
    registeredAt: device.registeredAt,
    lastUpdated: device.lastUpdated,
    lastSeen: device.lastSeen ?? null,
  };
};

const scopedDeviceForLog = (
  device: ScopedRemoteDeviceRecord | null | undefined,
  env: RemoteChatEnv
): Record<string, unknown> | null => {
  if (!device) {
    return null;
  }
  const tunnel = resolveDeviceTunnelOrigin(device, env);
  return {
    deviceId: device.deviceId,
    deviceName: device.deviceName ?? null,
    platform: device.platform ?? null,
    managedByRegistry: device.managedByRegistry === true,
    enabled: device.enabled !== false,
    ownerUserId: device.ownerUserId ?? null,
    ownerEmail: maskEmailForLog(device.ownerEmail),
    scopeType: device.scopeType ?? null,
    scopeId: device.scopeId ?? null,
    companyId: device.companyId ?? null,
    organizationId: device.organizationId ?? null,
    teamId: device.teamId ?? null,
    tunnelOrigin: tunnel.origin,
    tunnelInvalidReason: tunnel.origin ? null : (tunnel.reason ?? 'invalid'),
    registeredAt: device.registeredAt ?? null,
    lastUpdated: device.lastUpdated ?? null,
    lastSeen: device.lastSeen ?? null,
  };
};

let cachedStaticBaseChatHtml: string | null = null;
let staticAssetManifest: Record<string, string> | null = null;
let loggedTemplateSource = false;

const logTemplateSource = (message: string, details?: Record<string, unknown>): void => {
  if (loggedTemplateSource) {
    return;
  }
  loggedTemplateSource = true;
  if (details) {
    infoLog('[RemoteChatProxy]', message, details);
    return;
  }
  infoLog('[RemoteChatProxy]', message);
};

const elapsedMs = (startedAt: number): number => Date.now() - startedAt;

const getStaticAssetManifest = (env: RemoteChatEnv): Record<string, string> | null => {
  if (staticAssetManifest) {
    return staticAssetManifest;
  }
  if (!env.__STATIC_CONTENT_MANIFEST) {
    return null;
  }
  try {
    staticAssetManifest = JSON.parse(env.__STATIC_CONTENT_MANIFEST);
    return staticAssetManifest;
  } catch (error) {
    console.error('[RemoteChatProxy] Failed to parse __STATIC_CONTENT_MANIFEST', error);
    return null;
  }
};

const VITE_DEV_PATH_PATTERN = /^\/(?:src\/|@vite|@react-refresh|@fs\/|node_modules\/\.vite\/)/;

/**
 * Keep Vite dev entry URLs on the current origin when a caller needs the worker
 * to proxy the module graph. For local desktop web, prefer absolute Vite URLs
 * so the browser talks to Vite directly instead of routing hundreds of module
 * requests through workerd.
 */
const rewriteViteDevUrls = (html: string, viteServerUrl: string): string => {
  const normalizedViteOrigin = viteServerUrl.replace(/\/$/, '');
  const escapedOrigin = normalizedViteOrigin.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const absoluteVitePathPattern = new RegExp(
    `(["'])${escapedOrigin}(\\/(?:src\\/|@vite|@react-refresh|@fs\\/|node_modules\\/\\.vite\\/))`,
    'g'
  );
  return html.replace(absoluteVitePathPattern, '$1$2');
};

const absolutizeViteDevUrls = (html: string, viteServerUrl: string): string => {
  const normalizedViteOrigin = viteServerUrl.replace(/\/$/, '');
  return html.replace(
    /\b(src|href)=("|')([^"']+)("|')/g,
    (match, attr: string, quote: string, rawUrl: string, closingQuote: string) => {
      if (!VITE_DEV_PATH_PATTERN.test(rawUrl)) {
        return match;
      }
      return `${attr}=${quote}${normalizedViteOrigin}${rawUrl}${closingQuote}`;
    }
  );
};

const isVersionedRemoteAssetPath = (assetKey: string): boolean => {
  const normalizedKey = assetKey.replace(/^\/+/, '');
  if (!normalizedKey.startsWith('assets/')) {
    return false;
  }
  if (normalizedKey.startsWith('assets/company-assets/')) {
    return false;
  }
  const filename = normalizedKey.split('/').pop() ?? '';
  const extensionIndex = filename.lastIndexOf('.');
  if (extensionIndex <= 0) {
    return false;
  }
  const basename = filename.slice(0, extensionIndex);
  return /^[A-Za-z0-9_-]{8,}$/.test(basename);
};

const getRemoteAssetCacheControl = (assetKey: string): string =>
  isVersionedRemoteAssetPath(assetKey)
    ? 'public, max-age=31536000, immutable'
    : 'public, max-age=300';

const loadStaticChatTemplate = async (
  env: RemoteChatEnv,
  options: {
    allowViteDev?: boolean;
    preserveRelativeViteDevUrls?: boolean;
    useAbsoluteViteDevUrls?: boolean;
  } = {}
): Promise<string> => {
  const htmlEntryCandidates = ['index.html'];
  // In dev mode with Vite server configured, always fetch fresh from Vite (no caching for HMR).
  // For non-local clients (e.g., Android emulator via 10.0.2.2), prefer the proxied/static assets.
  const viteServerUrl = env.DEV_VITE_SERVER_URL?.trim();
  if (viteServerUrl && options.allowViteDev !== false) {
    try {
      const response = await fetch(`${viteServerUrl}/index.html`);
      if (response.ok) {
        let html = await response.text();
        if (
          html.includes('window.$RefreshSig$ = () => (type) => type;') &&
          !html.includes('window.__vite_plugin_react_preamble_installed__ = true;')
        ) {
          html = html.replace(
            '<script type="module">',
            '<script>window.__vite_plugin_react_preamble_installed__ = true; window.$RefreshReg$ = () => {}; window.$RefreshSig$ = () => (type) => type;</script>\n<script type="module">'
          );
        }
        const viteDevCacheBust = Date.now().toString();
        html = html.replace(
          /(<script\b[^>]*type="module"[^>]*src=")([^"]*\/src\/main\.tsx(?:\?[^"]*)?)("[^>]*><\/script>)/i,
          `$1/src/main.tsx?aglitRemoteDevBust=${viteDevCacheBust}$3`
        );
        if (options.useAbsoluteViteDevUrls) {
          html = absolutizeViteDevUrls(html, viteServerUrl);
        } else if (!options.preserveRelativeViteDevUrls) {
          html = rewriteViteDevUrls(html, viteServerUrl);
        }
        logTemplateSource('Using Vite dev HTML', { viteServerUrl });
        infoLog('[RemoteChatProxy] Loaded template from Vite dev server:', viteServerUrl);
        return html;
      }
      console.warn(
        '[RemoteChatProxy] Vite dev server returned unexpected response',
        response.status,
        response.statusText
      );
    } catch (error) {
      console.warn(
        '[RemoteChatProxy] Failed to fetch from Vite dev server, falling back to static assets:',
        error
      );
    }
  }

  if (cachedStaticBaseChatHtml) {
    logTemplateSource('Using cached chat template');
    return cachedStaticBaseChatHtml;
  }

  const fetchViaAssetsBinding = async (): Promise<string | null> => {
    if (!env.ASSETS || typeof env.ASSETS.fetch !== 'function') {
      return null;
    }
    for (const candidate of htmlEntryCandidates) {
      try {
        const response = await env.ASSETS.fetch(
          new Request(`${STATIC_CONTENT_ORIGIN}/${candidate}`)
        );
        if (response && response.ok) {
          return await response.text();
        }
        console.warn(
          '[RemoteChatProxy] ASSETS binding returned unexpected response',
          candidate,
          response?.status,
          response?.statusText
        );
      } catch (error) {
        console.error(
          '[RemoteChatProxy] Failed to load chat template via ASSETS binding',
          candidate,
          error
        );
      }
    }
    return null;
  };

  const fetchViaStaticContent = async (): Promise<string | null> => {
    if (!env.__STATIC_CONTENT || !env.__STATIC_CONTENT_MANIFEST) {
      return null;
    }
    try {
      const manifest = getStaticAssetManifest(env);
      if (!manifest) {
        throw new Error('static asset manifest unavailable');
      }
      let asset = null;
      for (const candidate of htmlEntryCandidates) {
        const manifestKey =
          manifest[candidate] ?? manifest[`./${candidate}`] ?? manifest[`/${candidate}`] ?? null;
        if (!manifestKey) {
          continue;
        }
        asset = await env.__STATIC_CONTENT.get(manifestKey, 'text');
        if (asset) {
          break;
        }
      }
      if (!asset) {
        throw new Error('chat template not found in static content storage');
      }
      return asset;
    } catch (error) {
      console.error(
        '[RemoteChatProxy] Failed to load chat template via __STATIC_CONTENT binding',
        error
      );
      return null;
    }
  };

  const fetchViaAppPage = async (): Promise<string | null> => {
    const appBaseUrl = getAppBaseUrl(env);
    try {
      const candidateUrls = [`${appBaseUrl}/remote-access`, `${appBaseUrl}/`];
      let response: Response | null = null;
      for (const url of candidateUrls) {
        const next = await fetch(url);
        if (next.ok) {
          response = next;
          break;
        }
        console.warn(
          '[RemoteChatProxy] App page fallback returned unexpected response',
          next.status,
          next.statusText,
          { url }
        );
      }
      if (!response) {
        return null;
      }
      const html = await response.text();
      if (!html || !/<html/i.test(html)) {
        console.warn('[RemoteChatProxy] App page fallback returned invalid HTML payload');
        return null;
      }
      logTemplateSource('Using app page fallback template', { appBaseUrl });
      return html;
    } catch (error) {
      console.error('[RemoteChatProxy] Failed to load chat template via app page fallback', error);
      return null;
    }
  };

  const rawHtml =
    (await fetchViaAssetsBinding()) ?? (await fetchViaStaticContent()) ?? (await fetchViaAppPage());

  if (!rawHtml) {
    throw new Error('Failed to load chat template from asset bucket');
  }

  const templateSource = env.ASSETS
    ? 'assets-binding'
    : env.__STATIC_CONTENT
      ? 'static-content'
      : 'unknown';
  logTemplateSource('Using static chat template', { templateSource });

  let html = rawHtml;
  html = html.replace(/(["'])\.\/assets\//g, `$1${REMOTE_ACCESS_PAGE_PREFIX}/assets/`);
  html = html.replace(
    /<script defer src=['"]https:\/\/static.cloudflareinsights.com\/beacon.min.js['"] data-cf-beacon='[^>]*'><\/script>\s*<!-- End Cloudflare Web Analytics -->/i,
    ''
  );

  cachedStaticBaseChatHtml = html;
  return html;
};

const fetchStaticAsset = async (
  env: RemoteChatEnv,
  assetKey: string,
  method: string,
  options: { allowViteDev?: boolean } = {}
): Promise<Response | null> => {
  const withoutSlashes = assetKey.replace(/^\/+/, '');
  if (!withoutSlashes) {
    return null;
  }
  const [pathPart] = withoutSlashes.split(/[?#]/);
  if (!pathPart) {
    return null;
  }
  const normalizedKey = pathPart;
  const expectedMimeType = guessMimeType(normalizedKey);
  const isHtmlFallbackForAsset = (response: Response): boolean => {
    if (!normalizedKey.startsWith('assets/')) {
      return false;
    }
    if (expectedMimeType === 'text/html') {
      return false;
    }
    const contentType = response.headers.get('content-type')?.toLowerCase() || '';
    return contentType.includes('text/html');
  };

  const upperMethod = method.toUpperCase();
  if (upperMethod === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers: {
        Allow: 'GET, HEAD, OPTIONS',
      },
    });
  }
  if (upperMethod !== 'GET' && upperMethod !== 'HEAD') {
    return new Response('Method Not Allowed', {
      status: 405,
      headers: {
        Allow: 'GET, HEAD, OPTIONS',
      },
    });
  }

  // In dev mode with Vite server configured, proxy asset requests to Vite
  const viteServerUrl = env.DEV_VITE_SERVER_URL?.trim();
  if (viteServerUrl && options.allowViteDev !== false) {
    try {
      const response = await fetch(`${viteServerUrl}/${normalizedKey}`, { method });
      if (response.ok) {
        if (isHtmlFallbackForAsset(response)) {
          infoLog('[RemoteChatProxy] Ignoring Vite HTML fallback for static asset:', normalizedKey);
        } else {
          return new Response(response.body, {
            status: response.status,
            statusText: response.statusText,
            headers: response.headers,
          });
        }
      }
      // Fall through to static assets if Vite doesn't have the file
      infoLog('[RemoteChatProxy] Asset not found in Vite, falling back to static:', normalizedKey);
    } catch (error) {
      console.warn(
        '[RemoteChatProxy] Failed to fetch asset from Vite dev server:',
        normalizedKey,
        error
      );
    }
  }

  const fetchViaAssetsBinding = async (): Promise<Response | null> => {
    if (!env.ASSETS || typeof env.ASSETS.fetch !== 'function') {
      return null;
    }
    try {
      const request = new Request(`${STATIC_CONTENT_ORIGIN}/${normalizedKey}`, { method });
      const response = await env.ASSETS.fetch(request);
      if (response && response.ok) {
        if (isHtmlFallbackForAsset(response)) {
          console.warn('[RemoteChatProxy] ASSETS binding returned HTML fallback for asset', {
            normalizedKey,
            contentType: response.headers.get('content-type') ?? null,
          });
          return null;
        }
        const headers = new Headers(response.headers);
        headers.set('Cache-Control', getRemoteAssetCacheControl(normalizedKey));
        return new Response(response.body, {
          status: response.status,
          statusText: response.statusText,
          headers,
        });
      }
      console.warn(
        '[RemoteChatProxy] ASSETS binding failed to serve asset',
        normalizedKey,
        response?.status,
        response?.statusText
      );
    } catch (error) {
      console.error(
        '[RemoteChatProxy] Error serving asset via ASSETS binding',
        normalizedKey,
        error
      );
    }
    return null;
  };

  const fetchViaStaticContent = async (): Promise<Response | null> => {
    if (!env.__STATIC_CONTENT) {
      return null;
    }
    const manifest = getStaticAssetManifest(env);
    if (!manifest) {
      return null;
    }
    const candidateKeys = [normalizedKey, `./${normalizedKey}`, `/${normalizedKey}`];
    const manifestKey = candidateKeys.find(key => key in manifest);
    if (!manifestKey) {
      console.warn('[RemoteChatProxy] Asset missing from manifest', normalizedKey);
      return null;
    }
    const storageKey = manifest[manifestKey];
    if (!storageKey) {
      return null;
    }
    try {
      const body = await env.__STATIC_CONTENT.get(storageKey, 'arrayBuffer');
      if (!body) {
        return null;
      }
      const headers = new Headers({
        'Content-Type': guessMimeType(normalizedKey),
        'Cache-Control': getRemoteAssetCacheControl(normalizedKey),
      });
      if (upperMethod === 'HEAD') {
        return new Response(null, {
          status: 204,
          headers,
        });
      }
      return new Response(body, { status: 200, headers });
    } catch (error) {
      console.error(
        '[RemoteChatProxy] Error loading asset from __STATIC_CONTENT',
        normalizedKey,
        error
      );
      return null;
    }
  };

  const fetchViaAppOrigin = async (): Promise<Response | null> => {
    const appBaseUrl = getAppBaseUrl(env);
    try {
      const response = await fetch(`${appBaseUrl}/${normalizedKey}`, { method });
      if (!response.ok) {
        console.warn(
          '[RemoteChatProxy] App origin fallback failed to serve asset',
          normalizedKey,
          response.status,
          response.statusText
        );
        return null;
      }
      if (isHtmlFallbackForAsset(response)) {
        console.warn('[RemoteChatProxy] App origin returned HTML fallback for asset', {
          normalizedKey,
          contentType: response.headers.get('content-type') ?? null,
        });
        return null;
      }
      const headers = new Headers(response.headers);
      headers.set('Cache-Control', getRemoteAssetCacheControl(normalizedKey));
      return new Response(response.body, {
        status: response.status,
        statusText: response.statusText,
        headers,
      });
    } catch (error) {
      console.error(
        '[RemoteChatProxy] App origin fallback asset fetch failed',
        normalizedKey,
        error
      );
      return null;
    }
  };

  return (
    (await fetchViaAssetsBinding()) ??
    (await fetchViaStaticContent()) ??
    (await fetchViaAppOrigin())
  );
};

const getScopedAssetRelativePath = (scopePrefix: string, forwardedPath: string): string | null => {
  if (!forwardedPath.startsWith(scopePrefix)) {
    return null;
  }
  const relative = forwardedPath.slice(scopePrefix.length).replace(/^\/+/, '');
  if (
    !relative ||
    relative.startsWith('api/') ||
    relative.startsWith('user/api/') ||
    relative.startsWith('public/api/')
  ) {
    return null;
  }
  return relative;
};

const isRemoteRuntimeApiPath = (pathname: string): boolean =>
  pathname.startsWith(REMOTE_API_PREFIX) ||
  pathname.startsWith(REMOTE_USER_API_PREFIX) ||
  pathname.startsWith(REMOTE_PUBLIC_API_PREFIX);

const resolveUpstreamForwardedPath = (pathname: string): string => {
  const userChatPrefix = `${REMOTE_USER_API_PREFIX}/chats`;
  if (pathname === userChatPrefix) {
    return `${REMOTE_API_PREFIX}/chats`;
  }
  if (pathname.startsWith(`${userChatPrefix}/`)) {
    return `${REMOTE_API_PREFIX}/chats/${pathname.slice(`${userChatPrefix}/`.length)}`;
  }
  return pathname;
};

const isLoopbackHostname = (hostname: string): boolean => {
  const normalized = hostname.trim().toLowerCase();
  return (
    normalized === 'localhost' ||
    normalized === '127.0.0.1' ||
    normalized === '::1' ||
    normalized === '[::1]' ||
    normalized.endsWith('.localhost')
  );
};

const isLocalDevRemoteSurfaceRequest = (request: Request, _env: RemoteChatEnv): boolean => {
  const url = new URL(request.url);
  if (isLoopbackHostname(url.hostname)) {
    return true;
  }

  const host = request.headers.get('host') || request.headers.get('Host') || '';
  const hostHostname = host.replace(/:\d+$/, '').trim().toLowerCase();
  if (hostHostname.length > 0 && isLoopbackHostname(hostHostname)) {
    return true;
  }

  const forwardedHost =
    request.headers.get('x-forwarded-host') ||
    request.headers.get('x-original-host') ||
    request.headers.get('x-aglit-original-host') ||
    '';
  const forwardedHostname = forwardedHost.replace(/:\d+$/, '').trim().toLowerCase();
  return forwardedHostname.length > 0 && isLoopbackHostname(forwardedHostname);
};

const getLocalDevRemoteAccessOrigin = (env: RemoteChatEnv): string =>
  (
    env.DEV_REMOTE_ACCESS_ORIGIN?.trim() ||
    `http://127.0.0.1:${env.REMOTE_ACCESS_SERVER_PORT?.trim() || '49218'}`
  ).replace(/\/+$/, '');

const getLocalDevMainApiOrigin = (env: RemoteChatEnv): string => {
  const configuredServerPort = env.SERVER_PORT?.trim() || '';
  if (configuredServerPort) {
    return `http://127.0.0.1:${configuredServerPort}`;
  }
  const remoteAccessPort = Number.parseInt(env.REMOTE_ACCESS_SERVER_PORT?.trim() || '49218', 10);
  const mainApiPort = Number.isFinite(remoteAccessPort) ? remoteAccessPort - 1 : 49217;
  return `http://127.0.0.1:${mainApiPort > 0 ? mainApiPort : 49217}`;
};

const tryServeScopedAssetRequest = async (
  env: RemoteChatEnv,
  scopePrefix: string,
  forwardedPath: string,
  method: string,
  nonce: string,
  options: {
    restrictToAssetsDirectory?: boolean;
    agentIdForCookie?: string | null;
    allowViteDev?: boolean;
  } = {}
): Promise<Response | null> => {
  const normalizedMethod = method.toUpperCase();
  if (normalizedMethod !== 'GET' && normalizedMethod !== 'HEAD') {
    return null;
  }

  const relativeAssetPath = getScopedAssetRelativePath(scopePrefix, forwardedPath);
  if (!relativeAssetPath) {
    return null;
  }

  if (options.restrictToAssetsDirectory && !relativeAssetPath.startsWith('assets/')) {
    return null;
  }

  const assetResponse = await fetchStaticAsset(env, relativeAssetPath, normalizedMethod, {
    allowViteDev: options.allowViteDev,
  });
  if (!assetResponse) {
    return null;
  }

  const headers = new Headers(assetResponse.headers);
  headers.set('Cache-Control', getRemoteAssetCacheControl(relativeAssetPath));
  const responseBody =
    relativeAssetPath.toLowerCase().endsWith('.css') && normalizedMethod === 'GET'
      ? await assetResponse
          .text()
          .then(css =>
            css.replace(/url\((["']?)\/assets\//g, `url($1${REMOTE_ACCESS_PAGE_PREFIX}/assets/`)
          )
      : assetResponse.body;
  if (typeof responseBody === 'string') {
    headers.set('Content-Length', String(new TextEncoder().encode(responseBody).byteLength));
  }
  const allowedOrigins = parseAllowedOrigins(env);
  applySecurityHeaders(headers, nonce, allowedOrigins);
  if (options.agentIdForCookie) {
    setAgentContextCookie(headers, options.agentIdForCookie, hasDevOrigins(allowedOrigins));
  }

  return new Response(responseBody, {
    status: assetResponse.status,
    statusText: assetResponse.statusText,
    headers,
  });
};

// Safely serialize JSON for injection into a <script> tag
// Note: Can't use serialize-javascript in Cloudflare Workers (uses crypto.getRandomValues in global scope)
// Escapes match serialize-javascript library: https://github.com/yahoo/serialize-javascript
const safeJson = (value: unknown): string =>
  JSON.stringify(value ?? null)
    .replace(/</g, '\\u003c') // Prevent </script> injection
    .replace(/>/g, '\\u003e') // Prevent HTML injection
    .replace(/\//g, '\\u002f') // Defense-in-depth for </script>
    .replace(/\u2028/g, '\\u2028') // Line separator (valid JSON, invalid JS)
    .replace(/\u2029/g, '\\u2029') // Paragraph separator (valid JSON, invalid JS)
    .replace(/`/g, '\\u0060') // Prevent template literal interpretation
    .replace(/\$/g, '\\u0024'); // Prevent template literal ${} interpretation

const escapeHtml = (value: string): string =>
  value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');

const applyWorkspaceVanityHtmlPresentation = (
  html: string,
  options: {
    title?: string | null;
    iconHref?: string | null;
    isDemoComputer?: boolean;
    nonce?: string | null;
  }
): string => {
  let output = html;
  const title = toTrimmedString(options.title);
  const iconHref = toTrimmedString(options.iconHref);
  const faviconHref = '/favicon.png';
  const iconType = 'image/png';

  if (title) {
    if (/<title>.*?<\/title>/is.test(output)) {
      output = output.replace(/<title>.*?<\/title>/is, `<title>${escapeHtml(title)}</title>`);
    } else if (/<head[^>]*>/i.test(output)) {
      output = output.replace(
        /<head[^>]*>/i,
        match => `${match}\n<title>${escapeHtml(title)}</title>`
      );
    }
  }

  if (iconHref || title) {
    const iconTag = `<link rel="icon" type="${iconType}" href="${escapeHtml(faviconHref)}" />`;
    const shortcutTag = `<link rel="shortcut icon" type="${iconType}" href="${escapeHtml(faviconHref)}" />`;
    const appleTag = `<link rel="apple-touch-icon" href="${escapeHtml(faviconHref)}" />`;

    output = /<link rel="icon"[^>]*>/i.test(output)
      ? output.replace(/<link rel="icon"[^>]*>/i, iconTag)
      : output.replace(/<\/head>/i, `${iconTag}\n</head>`);
    output = /<link rel="shortcut icon"[^>]*>/i.test(output)
      ? output.replace(/<link rel="shortcut icon"[^>]*>/i, shortcutTag)
      : output.replace(/<\/head>/i, `${shortcutTag}\n</head>`);
    output = /<link rel="apple-touch-icon"[^>]*>/i.test(output)
      ? output.replace(/<link rel="apple-touch-icon"[^>]*>/i, appleTag)
      : output.replace(/<\/head>/i, `${appleTag}\n</head>`);
  }

  const needsDemoStyle = options.isDemoComputer === true;
  const needsPresentationScript = Boolean(title || iconHref);

  if (needsDemoStyle || needsPresentationScript) {
    const nonceAttr = options.nonce ? ` nonce="${escapeHtml(options.nonce)}"` : '';
    const injected = [
      needsDemoStyle
        ? `<style id="aglit-vanity-demo-overrides">.pointer-events-none.fixed.right-4.top-4.z-40.hidden.justify-end.sm\\:flex{display:none!important;pointer-events:none!important;}</style>`
        : '',
      needsPresentationScript
        ? `<script${nonceAttr}>(${(() => {
            const ensureLink = (rel: string) => {
              let link = document.querySelector(`link[rel="${rel}"]`) as HTMLLinkElement | null;
              if (!link) {
                link = document.createElement('link');
                link.setAttribute('rel', rel);
                document.head.appendChild(link);
              }
              return link;
            };

            return (
              titleValue: string | null,
              iconValue: string | null,
              iconMimeType: string | null,
              appleIconValue: string | null
            ) => {
              const apply = () => {
                if (titleValue) {
                  document.title = titleValue;
                }
                if (iconValue) {
                  const iconLink = ensureLink('icon');
                  iconLink.setAttribute('href', iconValue);
                  if (iconMimeType) {
                    iconLink.setAttribute('type', iconMimeType);
                  }
                  const shortcutLink = ensureLink('shortcut icon');
                  shortcutLink.setAttribute('href', iconValue);
                  if (iconMimeType) {
                    shortcutLink.setAttribute('type', iconMimeType);
                  }
                  ensureLink('apple-touch-icon').setAttribute('href', appleIconValue || iconValue);
                }
              };

              apply();
              window.addEventListener('load', apply, { once: true });
              window.setTimeout(apply, 1500);
            };
          }).toString()})(${safeJson(title)}, ${safeJson(faviconHref)}, ${safeJson(iconType)}, ${safeJson(faviconHref)});</script>`
        : '',
      '',
    ]
      .filter(Boolean)
      .join('\n');

    output = output.replace(/<\/head>/i, `${injected}\n</head>`);
  }

  return output;
};

type ErrorPageAction = {
  label: string;
  href?: string;
  primary?: boolean;
  external?: boolean;
};

type ErrorPageContent = {
  status: number;
  code: string;
  title: string;
  message: string;
  hint?: string;
  actions?: ErrorPageAction[];
};

const buildRetryAction = (href: string, label = 'Retry', primary = true): ErrorPageAction => ({
  label,
  href,
  primary,
});

const formatRemoteDeviceLabel = (options: {
  deviceId?: string | null;
  deviceName?: string | null;
  shared?: boolean;
}): string => {
  const deviceName = options.deviceName?.trim() || '';
  if (deviceName.length > 0) {
    return deviceName;
  }
  const deviceId = options.deviceId?.trim() || '';
  if (deviceId.length > 0) {
    return deviceId;
  }
  return options.shared ? 'shared desktop device' : 'desktop device';
};

type RequestedDeviceSource = 'query' | 'agent' | 'cookie' | null;

const buildOfflineDeviceErrorContent = (options: {
  href: string;
  requestedDeviceSource?: RequestedDeviceSource;
  deviceId?: string | null;
  deviceName?: string | null;
  shared?: boolean;
  workspace?: boolean;
}): ErrorPageContent => {
  const label = formatRemoteDeviceLabel(options);
  const sharedPrefix = options.shared ? 'shared ' : '';
  const message =
    options.requestedDeviceSource === 'cookie'
      ? `Your previously selected ${sharedPrefix}desktop device, "${label}", is offline or no longer registered.`
      : `The selected ${sharedPrefix}desktop device, "${label}", is offline or no longer registered.`;

  return {
    status: 404,
    code: 'device_not_found',
    title: options.workspace ? 'Workspace device unavailable' : 'Desktop device unavailable',
    message,
    hint: options.workspace
      ? 'Open Aglit on that computer to bring it back online, or choose another device for this workspace.'
      : 'Open Aglit on that computer to bring it back online, or choose another desktop device.',
    actions: [buildRetryAction(options.href)],
  };
};

const buildTunnelUnreachableErrorContent = (options: {
  href: string;
  title: string;
  message: string;
  hint: string;
  status?: number;
}): ErrorPageContent => ({
  status: options.status ?? 502,
  code: 'tunnel_unreachable',
  title: options.title,
  message: options.message,
  hint: options.hint,
  actions: [buildRetryAction(options.href)],
});

const getWorkspaceTunnelUnreachableMessage = (
  requestedDeviceId: string | null | undefined
): string =>
  requestedDeviceId
    ? 'The selected desktop device is offline or unreachable right now.'
    : 'No online desktop devices are available right now.';

const getWorkspaceTunnelUnreachableHint = (requestedDeviceId: string | null | undefined): string =>
  requestedDeviceId
    ? 'Open Aglit on that computer and confirm Anywhere Access is enabled, then retry.'
    : 'Open Aglit on one of your desktops and confirm Anywhere Access is enabled, then retry.';

const buildErrorHtml = (
  content: ErrorPageContent,
  appBaseUrl: string = 'https://app.aglit.ai',
  options: { hideBackLink?: boolean } = {}
): string => {
  const actions = (content.actions ?? [])
    .map(action => {
      const attrs = [
        `class="error-action${action.primary ? ' primary' : ''}"`,
        action.href ? `href="${escapeHtml(action.href)}"` : '',
        action.external ? 'target="_blank" rel="noopener noreferrer"' : '',
      ]
        .filter(Boolean)
        .join(' ');
      return `<a ${attrs}>${escapeHtml(action.label)}</a>`;
    })
    .join('');
  return `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${escapeHtml(content.title)} · Aglit Anywhere Access</title>
    <style>
      :root { color-scheme: dark; }
      body {
        margin: 0;
        min-height: 100vh;
        display: flex;
        align-items: center;
        justify-content: center;
        background: radial-gradient(circle at top, #0f172a 0%, #020617 60%, #000 100%);
        font-family: "Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
        color: #e2e8f0;
      }
      body.download-gate-open {
        overflow: hidden;
      }
      .error-card {
        max-width: 480px;
        width: calc(100% - 32px);
        background: rgba(15, 23, 42, 0.9);
        border: 1px solid rgba(59, 130, 246, 0.2);
        border-radius: 20px;
        padding: 32px;
        box-shadow: 0 25px 50px -12px rgba(15, 23, 42, 0.6);
        backdrop-filter: blur(20px);
        text-align: center;
      }
      .error-title {
        margin: 0 0 8px;
        font-size: 20px;
        font-weight: 600;
        color: #f8fafc;
      }
      .error-message {
        margin: 0 0 12px;
        font-size: 14px;
        color: rgba(226, 232, 240, 0.8);
        line-height: 1.5;
      }
      .error-hint {
        margin: 0 0 20px;
        font-size: 13px;
        color: rgba(148, 163, 184, 0.8);
        line-height: 1.5;
      }
      .actions {
        display: flex;
        flex-wrap: wrap;
        gap: 12px;
        justify-content: center;
      }
      .error-action {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        padding: 10px 18px;
        border-radius: 999px;
        border: 1px solid rgba(59, 130, 246, 0.35);
        color: rgba(226, 232, 240, 0.85);
        text-decoration: none;
        font-size: 13px;
        font-weight: 500;
        background: rgba(59, 130, 246, 0.08);
        transition: transform 150ms ease, border-color 150ms ease, background-color 150ms ease, color 150ms ease;
      }
      .error-action:hover {
        border-color: rgba(59, 130, 246, 0.6);
        background: rgba(59, 130, 246, 0.18);
        color: #f8fafc;
        transform: translateY(-1px);
      }
      .error-action.primary {
        border-color: rgba(59, 130, 246, 0.75);
        background: rgba(59, 130, 246, 0.9);
        color: #0f172a;
        font-weight: 600;
      }
      .error-action.primary:hover {
        border-color: rgba(96, 165, 250, 0.9);
        background: rgba(96, 165, 250, 0.95);
        color: #020617;
      }
      .back-link {
        position: fixed;
        top: calc(24px + env(safe-area-inset-top, 0px));
        left: 24px;
        display: inline-flex;
        align-items: center;
        gap: 8px;
        padding: 8px 14px;
        border-radius: 9999px;
        border: 1px solid rgba(148, 163, 184, 0.45);
        background: rgba(15, 23, 42, 0.55);
        color: #cbd5f5;
        font-size: 13px;
        font-weight: 500;
        text-decoration: none;
        letter-spacing: 0.02em;
        transition: all 0.2s ease;
      }
      .back-link:hover {
        border-color: rgba(191, 219, 254, 0.75);
        color: #f8fafc;
        transform: translateX(-2px);
        background: rgba(30, 41, 59, 0.7);
      }
      .back-link:focus-visible {
        outline: 2px solid rgba(96, 165, 250, 0.85);
        outline-offset: 2px;
      }
      .back-link-icon {
        font-size: 12px;
      }
      .download-bar {
        position: fixed;
        top: calc(24px + env(safe-area-inset-top, 0px));
        right: 24px;
        z-index: 2;
        display: flex;
        gap: 10px;
        flex-wrap: wrap;
        justify-content: flex-end;
      }
      .download-button {
        appearance: none;
        border: 1px solid rgba(71, 85, 105, 0.8);
        background: rgba(15, 23, 42, 0.92);
        color: #f8fafc;
        border-radius: 999px;
        padding: 10px 16px;
        font-size: 13px;
        font-weight: 600;
        cursor: pointer;
        box-shadow: 0 20px 40px -20px rgba(2, 6, 23, 0.85);
        transition: border-color 150ms ease, background 150ms ease, transform 150ms ease;
      }
      .download-button:hover {
        border-color: rgba(96, 165, 250, 0.8);
        background: rgba(30, 41, 59, 0.96);
        transform: translateY(-1px);
      }
      .download-gate-backdrop {
        position: fixed;
        inset: 0;
        background: rgba(2, 6, 23, 0.72);
        backdrop-filter: blur(6px);
        z-index: 3;
      }
      .download-gate {
        position: fixed;
        inset: 0;
        z-index: 4;
        display: flex;
        align-items: center;
        justify-content: center;
        padding: 24px;
      }
      .download-gate-card {
        position: relative;
        width: min(460px, calc(100% - 32px));
        border-radius: 24px;
        border: 1px solid rgba(59, 130, 246, 0.22);
        background: rgba(15, 23, 42, 0.98);
        padding: 28px;
        box-shadow: 0 30px 80px rgba(2, 6, 23, 0.55);
      }
      .download-gate-close {
        position: absolute;
        top: 14px;
        right: 14px;
        width: 32px;
        height: 32px;
        border: 0;
        border-radius: 999px;
        background: rgba(30, 41, 59, 0.9);
        color: #cbd5e1;
        font-size: 20px;
        cursor: pointer;
      }
      .download-gate-eyebrow {
        margin: 0 0 8px;
        font-size: 12px;
        font-weight: 700;
        letter-spacing: 0.12em;
        text-transform: uppercase;
        color: #7dd3fc;
      }
      .download-gate-title {
        margin: 0 0 10px;
        font-size: 24px;
        line-height: 1.2;
        color: #f8fafc;
      }
      .download-gate-copy {
        margin: 0;
        font-size: 14px;
        line-height: 1.6;
        color: rgba(226, 232, 240, 0.88);
      }
      .download-gate-copy.secondary {
        margin-top: 10px;
        color: rgba(148, 163, 184, 0.92);
      }
      .download-gate-actions {
        display: flex;
        flex-wrap: wrap;
        gap: 12px;
        margin-top: 20px;
      }
      @media (max-width: 480px) {
        .error-card {
          padding: 24px 20px;
        }
        .back-link {
          top: calc(16px + env(safe-area-inset-top, 0px));
          left: 16px;
          padding: 8px 12px;
        }
        .download-bar {
          top: calc(16px + env(safe-area-inset-top, 0px));
          right: 16px;
          left: 16px;
        }
        .download-button {
          flex: 1 1 160px;
        }
        .download-gate {
          padding: 16px;
        }
        .download-gate-card {
          padding: 24px 20px;
        }
      }
    </style>
  </head>
  <body>
    ${
      options.hideBackLink
        ? ''
        : `<a class="back-link" href="${escapeHtml(appBaseUrl)}/" rel="noopener">
      <span class="back-link-icon">←</span>
      Back to app
    </a>`
    }
    <div class="error-card">
      <h1 class="error-title">${escapeHtml(content.title)}</h1>
      <p class="error-message">${escapeHtml(content.message)}</p>
      ${content.hint ? `<p class="error-hint">${escapeHtml(content.hint)}</p>` : ''}
      ${actions ? `<div class="actions">${actions}</div>` : ''}
    </div>
  </body>
</html>`;
};

const respondWithError = (c: HonoRequestContext, content: ErrorPageContent, nonce?: string) => {
  const acceptHeader = (c.req.header('accept') || '').toLowerCase();
  const url = new URL(c.req.url);
  // Return JSON for API endpoints or when client explicitly requests JSON
  const wantsJson =
    acceptHeader.includes('application/json') || isRemoteRuntimeApiPath(url.pathname);
  const payload = {
    error: content.code,
    message: content.message,
    hint: content.hint,
  };
  const status = content.status as ContentfulStatusCode;
  const effectiveNonce = nonce ?? generateNonce();
  const env = getRemoteEnv(c);
  const allowedOrigins = parseAllowedOrigins(env);
  const appBaseUrl = getAppBaseUrl(env);
  const isNativeMobileEmbed =
    url.searchParams.get('client') === 'mobile' || url.searchParams.get('embed') === 'mobile';
  const isDesktopStreamPage = url.pathname.split('/').some(segment => segment === 'desktop');
  if (wantsJson) {
    const response = c.json(payload, status);
    applySecurityHeaders(response.headers, effectiveNonce, allowedOrigins);
    return response;
  }
  const html = addNonceToInlineScripts(
    buildErrorHtml(content, appBaseUrl, {
      hideBackLink: isNativeMobileEmbed && !isDesktopStreamPage,
    }),
    effectiveNonce
  );
  const response = c.html(html, status);
  applySecurityHeaders(response.headers, effectiveNonce, allowedOrigins);
  return response;
};

const createScopedServiceMiddleware = (): MiddlewareHandler => {
  return async (c, next) => {
    const env = getRemoteEnv(c);
    const userService = new UserInformationService(env.USER_REGISTRY, env.EMAIL_TO_USER_ID);
    const authService = new AuthorizationService(env.USER_SESSIONS);
    c.set('userService', userService);
    c.set('authService', authService);
    await next();
  };
};

const handleSessionSyncOptions = (c: HonoRequestContext) => {
  const nonce = generateNonce();
  const env = getRemoteEnv(c);
  const allowedOrigins = parseAllowedOrigins(env);
  const sessionSyncOrigins = buildSessionSyncOrigins(env);
  const origin = c.req.header('Origin');
  if (!origin || !sessionSyncOrigins.has(origin)) {
    const response = c.body(null, 204);
    applySecurityHeaders(response.headers, nonce, allowedOrigins);
    return response;
  }
  c.header('Access-Control-Allow-Origin', origin);
  c.header('Access-Control-Allow-Credentials', 'true');
  c.header('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
  c.header('Access-Control-Allow-Headers', REMOTE_ACCESS_CORS_ALLOWED_HEADERS_VALUE);
  c.header('Access-Control-Max-Age', '86400');
  c.header('Access-Control-Expose-Headers', 'X-Aglit-Encrypted');
  const response = c.body(null, 204);
  applySecurityHeaders(response.headers, nonce, allowedOrigins);
  return response;
};

// CORS preflight handler for remote-access API routes
// Allows production origins (app.aglit.ai) plus any DEV_ALLOWED_ORIGINS in dev
const handleRemoteAccessOptions = (c: HonoRequestContext) => {
  const nonce = generateNonce();
  const env = getRemoteEnv(c);
  const allowedOrigins = parseAllowedOrigins(env);
  const origin = c.req.header('Origin');

  // Build allowed origins: production + dev origins (same pattern as buildSessionSyncOrigins)
  const devOrigins = parseAllowedOrigins(env);
  const allAllowedOrigins = new Set([...PRODUCTION_SESSION_SYNC_ORIGINS, ...devOrigins]);
  const isAllowedOrigin = origin && allAllowedOrigins.has(origin);

  if (!isAllowedOrigin) {
    const response = c.body(null, 204);
    applySecurityHeaders(response.headers, nonce, allowedOrigins);
    return response;
  }

  c.header('Access-Control-Allow-Origin', origin!);
  c.header('Access-Control-Allow-Credentials', 'true');
  c.header('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
  c.header('Access-Control-Allow-Headers', REMOTE_ACCESS_CORS_ALLOWED_HEADERS_VALUE);
  c.header('Access-Control-Max-Age', '86400');
  c.header('Access-Control-Expose-Headers', 'X-Aglit-Encrypted');
  const response = c.body(null, 204);
  applySecurityHeaders(response.headers, nonce, allowedOrigins);
  return response;
};

const handleEncryptedNotificationAsset = async (c: HonoRequestContext) => {
  const assetId = c.req.param('assetId')?.trim() ?? '';
  const token = c.req.query('token')?.trim() ?? '';
  const deviceId = c.req.query('deviceId')?.trim() ?? '';
  const workspaceId = c.req.query('workspaceId')?.trim() ?? '';

  // This is a deliberately narrow capability endpoint. Do not resolve auth,
  // workspace bootstrap, cached metadata, or UI fallbacks here.
  if (!assetId || !token || !deviceId) {
    return c.json(
      { error: 'bad_request', message: 'assetId, token, and deviceId are required' },
      400
    );
  }
  if (!/^[A-Za-z0-9_-]+$/.test(assetId) || token.length < 20 || token.length > 256) {
    return c.json({ error: 'not_found', message: 'Encrypted notification asset not found' }, 404);
  }

  const targetOrigin = resolveDeviceTunnelUrl(deviceId, getRemoteEnv(c));
  if (!targetOrigin) {
    return c.json({ error: 'not_found', message: 'Encrypted notification asset not found' }, 404);
  }

  const target = new URL(
    `${targetOrigin}${REMOTE_API_PREFIX}/notification-assets/${encodeURIComponent(assetId)}`
  );
  target.searchParams.set('token', token);
  target.searchParams.set('deviceId', deviceId);
  if (workspaceId) target.searchParams.set('workspaceId', workspaceId);

  try {
    // The mobile extension cannot carry a user session header. Its opaque token
    // authorizes only one encrypted blob, while the public worker still proves
    // its own identity to the desktop's consolidated deny-by-default gate.
    const env = getRemoteEnv(c);
    const workerIdentityEmail = 'notification-assets@aglit.ai';
    const timestamp = String(Date.now());
    const nonceBytes = new Uint8Array(16);
    crypto.getRandomValues(nonceBytes);
    const nonce = Array.from(nonceBytes)
      .map(byte => byte.toString(16).padStart(2, '0'))
      .join('');
    const identityPath = `${target.pathname}${target.search}`;
    const privateKey = await importRemoteWorkerIdentityPrivateKey(env);
    const identityPayload = buildRemoteWorkerIdentityPayload({
      method: 'GET',
      path: identityPath,
      email: workerIdentityEmail,
      userId: '',
      authMode: 'email',
      timestamp,
      nonce,
      bodyHash: await sha256Base64url(''),
    });
    const identitySignature = await crypto.subtle.sign(
      { name: 'RSASSA-PKCS1-v1_5' },
      privateKey,
      new TextEncoder().encode(identityPayload)
    );
    const emailPayload = buildRemoteWorkerEmailIdentityPayload({
      email: workerIdentityEmail,
      timestamp,
      nonce,
    });
    const emailSignature = await crypto.subtle.sign(
      { name: 'RSASSA-PKCS1-v1_5' },
      privateKey,
      new TextEncoder().encode(emailPayload)
    );
    const upstreamHeaders = new Headers({
      Accept: 'application/json',
      [PUBLIC_API_REMOTE_AUTH_USER_EMAIL_HEADER]: workerIdentityEmail,
      'x-aglit-worker-identity-version': REMOTE_WORKER_IDENTITY_VERSION,
      'x-aglit-worker-identity-algorithm': REMOTE_WORKER_IDENTITY_ALGORITHM,
      'x-aglit-worker-identity-timestamp': timestamp,
      'x-aglit-worker-identity-nonce': nonce,
      'x-aglit-worker-identity-path': identityPath,
      'x-aglit-worker-identity-signature': btoa(
        String.fromCharCode(...new Uint8Array(identitySignature))
      ),
      'x-aglit-worker-email-version': REMOTE_WORKER_IDENTITY_VERSION,
      'x-aglit-worker-email-algorithm': REMOTE_WORKER_IDENTITY_ALGORITHM,
      'x-aglit-worker-email-timestamp': timestamp,
      'x-aglit-worker-email-nonce': nonce,
      'x-aglit-worker-email-signature': btoa(
        String.fromCharCode(...new Uint8Array(emailSignature))
      ),
    });
    const upstream = await fetch(
      new Request(target, {
        method: 'GET',
        headers: upstreamHeaders,
      })
    );
    const headers = new Headers({
      'Cache-Control': 'no-store',
      'Content-Type': upstream.headers.get('content-type') || 'application/json',
    });
    const encryptedBlob = upstream.headers.get('x-aglit-encrypted-blob');
    if (encryptedBlob === '1') headers.set('X-Aglit-Encrypted-Blob', '1');
    return new Response(upstream.body, { status: upstream.status, headers });
  } catch (error) {
    console.warn('[RemoteChatProxy] Encrypted notification asset proxy failed', {
      assetId,
      deviceId,
      error: error instanceof Error ? error.message : String(error),
    });
    return c.json({ error: 'not_found', message: 'Encrypted notification asset not found' }, 404);
  }
};

const handleSessionSync = async (c: HonoRequestContext) => {
  const nonce = generateNonce();
  const env = getRemoteEnv(c);
  const sessionSyncOrigins = buildSessionSyncOrigins(env);
  try {
    const origin = c.req.header('Origin');
    if (
      !origin ||
      (!sessionSyncOrigins.has(origin) && !isAllowedVanitySessionSyncOrigin(origin, env))
    ) {
      return respondWithError(
        c,
        {
          status: 403,
          code: 'origin_not_allowed',
          title: 'Origin not allowed',
          message: 'This origin is not permitted to sync sessions.',
        },
        nonce
      );
    }

    const authService = c.get('authService') as AuthorizationService;
    const contentType = (c.req.header('content-type') || '').toLowerCase();
    let sessionId: string | undefined;
    let csrfToken: string | undefined;
    let accessToken: string | undefined;
    let refreshToken: string | undefined;
    let accessTokenExpiresAt: string | null | undefined;
    let redirectTo: string | undefined;

    if (
      contentType.includes('application/x-www-form-urlencoded') ||
      contentType.includes('multipart/form-data')
    ) {
      const formData = await c.req.formData();
      const readString = (key: string): string | undefined => {
        const value = formData.get(key);
        return typeof value === 'string' ? value : undefined;
      };
      sessionId = readString('sessionId');
      csrfToken = readString('csrfToken');
      accessToken = readString('accessToken');
      refreshToken = readString('refreshToken');
      accessTokenExpiresAt = readString('accessTokenExpiresAt') ?? null;
      redirectTo = readString('redirectTo');
    } else {
      const payload = await c.req.json<{
        sessionId?: string;
        csrfToken?: string;
        accessToken?: string;
        refreshToken?: string;
        accessTokenExpiresAt?: string | null;
      }>();
      sessionId = payload.sessionId;
      csrfToken = payload.csrfToken;
      accessToken = payload.accessToken;
      refreshToken = payload.refreshToken;
      accessTokenExpiresAt = payload.accessTokenExpiresAt;
    }

    if (typeof sessionId !== 'string' || sessionId.trim().length === 0) {
      return respondWithError(
        c,
        {
          status: 400,
          code: 'session_id_required',
          title: 'Session ID required',
          message: 'A valid session ID must be provided.',
        },
        nonce
      );
    }
    if (typeof csrfToken !== 'string' || csrfToken.trim().length === 0) {
      return respondWithError(
        c,
        {
          status: 400,
          code: 'csrf_required',
          title: 'CSRF token required',
          message: 'A valid CSRF token must be provided.',
        },
        nonce
      );
    }

    const normalizedSessionId = sessionId.trim();
    const session = await authService.validateSession(normalizedSessionId);
    if (!session) {
      return respondWithError(
        c,
        {
          status: 401,
          code: 'session_invalid',
          title: 'Session invalid',
          message: 'The provided session could not be validated.',
        },
        nonce
      );
    }

    if (!authService.validateCsrfToken(session.csrfToken, csrfToken)) {
      return respondWithError(
        c,
        {
          status: 403,
          code: 'csrf_invalid',
          title: 'CSRF validation failed',
          message: 'The provided CSRF token is invalid.',
        },
        nonce
      );
    }

    // Secure flag depends on request protocol (same code path for dev/prod)
    const isSecure = new URL(c.req.url).protocol === 'https:';

    const sameSitePolicy = env.ENVIRONMENT === 'production' ? 'Strict' : 'Lax';

    const sessionCookie = `${authService.getSessionCookieName()}=${session.sessionId}; ${authService.getSecureCookieOptions(
      {
        secure: isSecure,
        sameSite: sameSitePolicy,
        maxAgeSeconds: Math.floor((new Date(session.expiresAt).getTime() - Date.now()) / 1000),
      }
    )}`;
    c.header('Set-Cookie', sessionCookie);

    const csrfCookie = `${authService.getCsrfCookieName()}=${encodeURIComponent(session.csrfToken)}; ${authService.getCsrfCookieOptions(
      {
        secure: isSecure,
        sameSite: sameSitePolicy,
      }
    )}`;
    c.header('Set-Cookie', csrfCookie, { append: true });

    const expiresInSeconds = accessTokenExpiresAt
      ? Math.max(Math.floor((new Date(accessTokenExpiresAt).getTime() - Date.now()) / 1000), 60)
      : 3600;

    setTokenCookies(c, authService, {
      accessToken: accessToken ?? null,
      refreshToken: refreshToken ?? null,
      expiresAt: accessTokenExpiresAt ?? null,
      expiresInSeconds,
    });

    if (accessToken || refreshToken || accessTokenExpiresAt) {
      await authService.storeSessionTokens(normalizedSessionId, {
        accessToken: accessToken ?? undefined,
        refreshToken: refreshToken ?? undefined,
        expiresAt: accessTokenExpiresAt ?? undefined,
        expiresInSeconds,
      });
    }

    if (origin) {
      c.header('Access-Control-Allow-Origin', origin);
      c.header('Access-Control-Allow-Credentials', 'true');
      c.header('Vary', 'Origin');
    }

    if (typeof redirectTo === 'string' && redirectTo.trim().length > 0) {
      try {
        const requestUrl = new URL(c.req.url);
        const redirectUrl = new URL(redirectTo.trim(), requestUrl);
        const originalHost =
          c.req.header('x-original-host') ?? c.req.header('x-forwarded-host') ?? requestUrl.host;
        const expectedOrigin = `${requestUrl.protocol}//${originalHost}`;
        const allowLocalRedirect =
          env.ENVIRONMENT !== 'production' &&
          (redirectUrl.hostname === 'localhost' ||
            redirectUrl.hostname.endsWith('.localhost') ||
            redirectUrl.hostname === '127.0.0.1');
        if (
          redirectUrl.origin === requestUrl.origin ||
          redirectUrl.origin === expectedOrigin ||
          allowLocalRedirect
        ) {
          const response = c.redirect(redirectUrl.toString(), 302);
          applySecurityHeaders(response.headers, nonce, parseAllowedOrigins(getRemoteEnv(c)));
          return response;
        }
      } catch (error) {
        console.warn('[RemoteChatProxy] Invalid session sync redirect target:', error);
      }
    }

    const response = c.json({ success: true });
    applySecurityHeaders(response.headers, nonce, parseAllowedOrigins(getRemoteEnv(c)));
    return response;
  } catch (error) {
    console.error('[RemoteChatProxy] session sync failed:', error);
    return respondWithError(
      c,
      {
        status: 500,
        code: 'internal_error',
        title: 'Internal error',
        message: 'Failed to synchronize session.',
      },
      nonce
    );
  }
};

const resolveAuthenticatedUser = async (
  c: HonoRequestContext
): Promise<AuthenticatedUser | null> => {
  const authService = c.get('authService') as AuthorizationService;

  const userService = c.get('userService') as UserInformationService;
  const env = getRemoteEnv(c);

  const mapTokenToUser = async (
    token: string
  ): Promise<{
    email: string;
    id: string;
    registeredUserId?: string;
    source?: AuthenticatedUser['source'];
    actorEmail?: string;
  } | null> => {
    const info = await authService.verifyGoogleApiAccessToken(token);
    if (!info?.email) {
      return null;
    }
    const normalizedEmail = info.email.toLowerCase();
    try {
      const user = await userService.getUserByEmail(normalizedEmail);
      if (user) {
        return { email: normalizedEmail, id: user.id, registeredUserId: user.id };
      }
    } catch (error) {
      console.warn('[RemoteChatProxy] Failed to load user by email', normalizedEmail, error);
    }
    return { email: normalizedEmail, id: `google_${info.id}` };
  };

  // Check for remote session token in query params (for WebSocket which can't set headers)
  // The desktop validates this token, so we trust it for proxy purposes
  const url = new URL(c.req.url);
  const remoteSessionFromQuery = url.searchParams.get('remoteSession');
  if (remoteSessionFromQuery) {
    // Remote session token is present - this means user already completed OAuth + 2FA
    // The desktop will validate the token; we just need enough info for the proxy
    // Try to get user info from cookies first, fall back to token-based auth
    const cookieHeader = c.req.header('cookie') ?? c.req.header('Cookie') ?? null;
    const sessionId = authService.extractSessionFromCookie(cookieHeader);

    if (sessionId) {
      const session = await authService.validateSession(sessionId);
      if (session?.email) {
        infoLog('[RemoteChatProxy] WebSocket auth via remoteSession + session cookie');
        return {
          email: session.email,
          id: session.userId || `session_${sessionId.substring(0, 8)}`,
          registeredUserId: session.userId,
          source: 'remote-session',
        };
      }
    }

    // Try Bearer token from query param (for mobile WebSocket which can't set headers or cookies)
    const tokenFromQuery = url.searchParams.get('token');
    if (tokenFromQuery) {
      const mappedUser = await mapTokenToUser(tokenFromQuery);
      if (mappedUser) {
        infoLog('[RemoteChatProxy] WebSocket auth via remoteSession + token query param');
        return {
          email: mappedUser.email,
          id: mappedUser.id,
          registeredUserId: mappedUser.registeredUserId,
          source: 'remote-session',
          accessToken: tokenFromQuery,
        };
      }
    }

    // No valid session cookie or token - cannot authenticate
    // The remoteSession token alone is insufficient for proxy routing (we need userId for tunnel lookup)
    console.warn(
      '[RemoteChatProxy] WebSocket auth failed: remoteSession present but no valid session cookie or token'
    );
    return null;
  }

  const bearerToken =
    c.req.header('x-aglit-authorization') ??
    c.req.header('Authorization') ??
    c.req.header('authorization');

  if (bearerToken && bearerToken.startsWith('Bearer ')) {
    const token = bearerToken.substring(7).trim();
    const mappedUser = await mapTokenToUser(token);
    if (mappedUser) {
      return {
        email: mappedUser.email,
        id: mappedUser.id,
        registeredUserId: mappedUser.registeredUserId,
        source: 'oauth-token',
        accessToken: token,
      };
    }
  }

  const publicSessionHeader =
    c.req.header(PUBLIC_API_REMOTE_AUTH_SESSION_HEADER) ??
    c.req.header('X-Aglit-Public-Chat-Session') ??
    null;
  const publicSessionId =
    typeof publicSessionHeader === 'string' && publicSessionHeader.trim().length > 0
      ? publicSessionHeader.trim()
      : null;
  if (publicSessionId) {
    const isSafeMethod = ['GET', 'HEAD', 'OPTIONS'].includes(c.req.method.toUpperCase());
    const csrfHeader = c.req.header('X-AGLIT-CSRF') ?? c.req.header('x-aglit-csrf') ?? '';
    try {
      const session = await authService.validateSession(publicSessionId);
      if (
        session?.email &&
        (isSafeMethod || authService.validateCsrfToken(session.csrfToken, csrfHeader))
      ) {
        return {
          email: session.email.toLowerCase(),
          id: session.userId || `session_${publicSessionId.substring(0, 8)}`,
          registeredUserId: session.userId,
          source: 'session',
          sessionId: publicSessionId,
          sessionCsrfToken: session.csrfToken,
        };
      }
      console.warn('[RemoteChatProxy] Public session header auth failed', {
        hasSession: Boolean(session),
        hasEmail: Boolean(session?.email),
        hasCsrfHeader: Boolean(csrfHeader),
      });
    } catch (error) {
      console.warn('[RemoteChatProxy] Public session header validation failed', error);
    }
  }

  const cookieHeader = c.req.header('cookie') ?? c.req.header('Cookie') ?? null;
  const sessionId = authService.extractSessionFromCookie(cookieHeader);
  const cookieAccessToken = parseCookieValue(cookieHeader, ACCESS_TOKEN_COOKIE);
  const cookieRefreshToken = parseCookieValue(cookieHeader, REFRESH_TOKEN_COOKIE);
  const cookieExpiresAt = parseCookieValue(cookieHeader, ACCESS_TOKEN_EXPIRES_COOKIE);
  const publicEmailAuth = parseCookieValue(cookieHeader, PUBLIC_EMAIL_AUTH_SESSION_COOKIE)
    ?.trim()
    .toLowerCase();

  if (sessionId) {
    try {
      const session = await authService.validateSession(sessionId);
      if (session?.email) {
        // The session is the consolidated authentication boundary. Do not re-verify
        // optional OAuth token cookies on every proxied request: that performed two
        // extra user KVs reads (plus a session-token read) for an identity the
        // validated session already proves. Downstream requests use the worker's
        // request-scoped signed identity rather than forwarding this OAuth token.
        return {
          email: session.email,
          id: session.userId,
          registeredUserId: session.userId,
          source: 'session',
          sessionId,
          sessionCsrfToken: session.csrfToken,
        };
      }
    } catch (error) {
      console.error('[RemoteChatProxy] Session validation failed', error);
    }
  }

  if (cookieAccessToken) {
    const mappedUser = await mapTokenToUser(cookieAccessToken);
    if (mappedUser) {
      return {
        email: mappedUser.email,
        id: mappedUser.id,
        registeredUserId: mappedUser.registeredUserId,
        source: 'oauth-token',
        accessToken: cookieAccessToken,
      };
    }
  }

  if (cookieRefreshToken) {
    try {
      const refreshed = await authService.refreshAccessToken(
        cookieRefreshToken,
        env.GOOGLE_CLIENT_ID,
        env.GOOGLE_CLIENT_SECRET
      );
      if (refreshed?.accessToken) {
        const mappedUser = await mapTokenToUser(refreshed.accessToken);
        if (mappedUser) {
          const expiresAt =
            typeof refreshed.expiresIn === 'number'
              ? new Date(Date.now() + refreshed.expiresIn * 1000).toISOString()
              : (cookieExpiresAt ?? null);

          setTokenCookies(c, authService, {
            accessToken: refreshed.accessToken,
            refreshToken: refreshed.refreshToken ?? cookieRefreshToken,
            expiresAt,
            expiresInSeconds: refreshed.expiresIn ?? null,
          });

          if (sessionId) {
            await authService.storeSessionTokens(sessionId, {
              accessToken: refreshed.accessToken,
              refreshToken: refreshed.refreshToken ?? cookieRefreshToken,
              expiresAt: expiresAt ?? undefined,
              expiresInSeconds: refreshed.expiresIn,
            });
          }

          return {
            email: mappedUser.email,
            id: mappedUser.id,
            registeredUserId: mappedUser.registeredUserId,
            source: 'oauth-token',
            accessToken: refreshed.accessToken,
          };
        }
      }
    } catch (error) {
      console.warn('[RemoteChatProxy] Refresh with cookie token failed', error);
    }
  }

  if (isLocalDevRemoteSurfaceRequest(c.req.raw, env)) {
    const localDevEmail =
      c.req.header('x-aglit-user-email')?.trim().toLowerCase() ||
      c.req.header(PUBLIC_API_REMOTE_AUTH_USER_EMAIL_HEADER)?.trim().toLowerCase() ||
      null;
    if (localDevEmail) {
      try {
        const user = await userService.getUserByEmail(localDevEmail);
        if (user) {
          infoLog('[RemoteChatProxy] Local dev auth via forwarded remote user email', {
            email: localDevEmail,
            userId: user.id,
          });
          return {
            email: localDevEmail,
            id: user.id,
            registeredUserId: user.id,
            source: 'session',
          };
        }
      } catch (error) {
        console.warn('[RemoteChatProxy] Failed local dev email auth lookup', {
          email: localDevEmail,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  }

  const normalizedPublicEmailAuth = normalizeEmailAddress(publicEmailAuth);
  if (normalizedPublicEmailAuth) {
    try {
      const registeredUser = await userService.getUserByEmail(normalizedPublicEmailAuth);
      if (registeredUser) {
        return {
          email: normalizedPublicEmailAuth,
          id: registeredUser.id,
          registeredUserId: registeredUser.id,
          source: 'public-email-session',
        };
      }
    } catch (error) {
      console.warn('[RemoteChatProxy] Failed public email auth registry lookup', {
        email: normalizedPublicEmailAuth,
        error: error instanceof Error ? error.message : String(error),
      });
    }

    return {
      email: normalizedPublicEmailAuth,
      id: `public-email:${normalizedPublicEmailAuth}`,
      source: 'public-email-session',
    };
  }

  return null;
};

const getRegisteredAuthenticatedUserId = (user: AuthenticatedUser): string | null => {
  const userId = user.registeredUserId?.trim();
  return userId || null;
};

const setAgentContextCookie = (
  headers: Headers,
  agentId: string | null,
  isDev: boolean = false
) => {
  if (!agentId) {
    return;
  }
  const encoded = encodeURIComponent(agentId);
  // In dev mode (http://localhost), omit Secure flag so cookie is stored
  const secureFlag = isDev ? '' : ' Secure;';
  const cookieValue = `${AGENT_ID_COOKIE}=${encoded}; Path=/; HttpOnly;${secureFlag} SameSite=Strict; Max-Age=300`;
  headers.append('Set-Cookie', cookieValue);
  infoLog('[RemoteChatProxy] Setting agent context cookie', { agentId, isDev });
};

const clearAgentContextCookie = (headers: Headers, isDev: boolean = false) => {
  const secureFlag = isDev ? '' : ' Secure;';
  const cookieValue = `${AGENT_ID_COOKIE}=; Path=/; HttpOnly;${secureFlag} SameSite=Strict; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Max-Age=0`;
  headers.append('Set-Cookie', cookieValue);
  infoLog('[RemoteChatProxy] Clearing agent context cookie', { isDev });
};

const setDeviceContextCookie = (
  headers: Headers,
  deviceId: string | null,
  isDev: boolean = false
) => {
  if (!deviceId) {
    return;
  }
  const encoded = encodeURIComponent(deviceId);
  const secureFlag = isDev ? '' : ' Secure;';
  const cookieValue = `${DEVICE_ID_COOKIE}=${encoded}; Path=/; HttpOnly;${secureFlag} SameSite=Strict; Max-Age=86400`;
  headers.append('Set-Cookie', cookieValue);
  infoLog('[RemoteChatProxy] Setting device context cookie', { deviceId, isDev });
};

const clearDeviceContextCookie = (headers: Headers, isDev: boolean = false) => {
  const secureFlag = isDev ? '' : ' Secure;';
  headers.append(
    'Set-Cookie',
    `${DEVICE_ID_COOKIE}=; Path=/; HttpOnly;${secureFlag} SameSite=Strict; Max-Age=0`
  );
};

const extractCookieName = (setCookieValue: string): string | null => {
  const pair = setCookieValue.split(';', 1)[0] ?? '';
  const separatorIndex = pair.indexOf('=');
  if (separatorIndex <= 0) {
    return null;
  }
  const name = pair.slice(0, separatorIndex).trim().toLowerCase();
  return name.length > 0 ? name : null;
};

const normalizeHostname = (requestUrl: string): string | null => {
  try {
    const hostname = new URL(requestUrl).hostname.trim().toLowerCase();
    return hostname.length > 0 ? hostname : null;
  } catch {
    return null;
  }
};

const isLocalHost = (hostname: string | null): boolean =>
  hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1';

const rewriteRemoteSessionSetCookie = (setCookieValue: string, requestUrl: string): string => {
  let rewritten = setCookieValue
    .replace(/;\s*Domain=[^;]*/gi, '')
    .replace(/;\s*Path=[^;]*/gi, '')
    .replace(/;\s*SameSite=[^;]*/gi, '');
  rewritten += '; Path=/; SameSite=Strict';
  if (requestUrl.startsWith('https://') && !/;\s*Secure\b/i.test(rewritten)) {
    rewritten += '; Secure';
  }
  return rewritten;
};

const splitSetCookieHeaderValue = (setCookieValue: string): string[] => {
  const normalized = setCookieValue.trim();
  if (!normalized) {
    return [];
  }

  if (normalized.includes('\n')) {
    return normalized
      .split(/\r?\n/)
      .map(value => value.trim())
      .filter(Boolean);
  }

  const cookies: string[] = [];
  let current = '';
  let inExpires = false;

  for (let index = 0; index < normalized.length; index += 1) {
    const char = normalized[index];
    current += char;

    if (!inExpires && normalized.slice(index, index + 8).toLowerCase() === 'expires=') {
      inExpires = true;
      continue;
    }

    if (inExpires && char === ';') {
      inExpires = false;
      continue;
    }

    if (!inExpires && char === ',') {
      const remaining = normalized.slice(index + 1);
      if (/^\s*[^=;,]+=[^;,]/.test(remaining)) {
        current = current.slice(0, -1).trim();
        if (current) {
          cookies.push(current);
        }
        current = '';
      }
    }
  }

  const tail = current.trim();
  if (tail) {
    cookies.push(tail);
  }

  return cookies;
};

const normalizeRemoteSessionResponseCookies = (headers: Headers, requestUrl: string): void => {
  const setCookieHeaders: string[] = [];
  headers.forEach((value, key) => {
    if (key.toLowerCase() === 'set-cookie') {
      setCookieHeaders.push(...splitSetCookieHeaderValue(value));
    }
  });
  if (setCookieHeaders.length === 0) {
    return;
  }

  headers.delete('set-cookie');
  for (const cookie of setCookieHeaders) {
    const cookieName = extractCookieName(cookie);
    if (cookieName && REMOTE_SESSION_COOKIE_NAMES.has(cookieName)) {
      headers.append('set-cookie', rewriteRemoteSessionSetCookie(cookie, requestUrl));
      continue;
    }
    headers.append('set-cookie', cookie);
  }
};

const clearRemoteSessionCookies = (headers: Headers, requestUrl: string): void => {
  const secureFlag = requestUrl.startsWith('https://') ? ' Secure;' : '';
  const hostname = normalizeHostname(requestUrl);
  const domainPart = hostname && !isLocalHost(hostname) ? ` Domain=${hostname};` : '';
  const paths = ['/', '/remote-access'];

  for (const cookieName of REMOTE_SESSION_COOKIE_NAMES) {
    for (const path of paths) {
      headers.append(
        'Set-Cookie',
        `${cookieName}=; Path=${path}; HttpOnly;${secureFlag} SameSite=Strict; Max-Age=0`
      );
      if (domainPart) {
        headers.append(
          'Set-Cookie',
          `${cookieName}=;${domainPart} Path=${path}; HttpOnly;${secureFlag} SameSite=Strict; Max-Age=0`
        );
      }
    }
  }
};

const getTunnelRegistration = async (
  c: HonoRequestContext,
  userId: string
): Promise<TunnelRegistration | null> => {
  const env = getRemoteEnv(c);
  infoLog('[RemoteChatProxy] getTunnelRegistration lookup:', { userId });
  const record = await env.USER_TUNNELS.get(userId, {
    type: 'text',
    cacheTtlBypass: true,
  } as any);
  if (!record) {
    infoLog('[RemoteChatProxy] getTunnelRegistration: no record found for userId:', userId);
    return null;
  }
  try {
    const parsed = JSON.parse(record) as TunnelRegistration;
    const devices = Array.isArray(parsed.devices) ? parsed.devices : [];
    infoLog('[RemoteChatProxy] getTunnelRegistration: found record:', {
      userId,
      deviceCount: devices.length,
    });
    return {
      ...parsed,
      devices,
    };
  } catch (error) {
    console.error('[RemoteChatProxy] Failed to parse tunnel registration:', error);
    return null;
  }
};

const resolveTunnelRegistrationForRequestedDevice = async (
  c: HonoRequestContext,
  userId: string,
  requestedDeviceId: string | null,
  viewerEmail?: string | null
): Promise<{
  tunnelInfo: TunnelRegistration | null;
  ownerUserId: string;
  sharedDevice: ScopedRemoteDeviceRecord | null;
}> => {
  const env = getRemoteEnv(c);
  if (!requestedDeviceId) {
    const directTunnelInfo = await getTunnelRegistration(c, userId);
    console.log('[RemoteChatProxy] Requested device tunnel selection', {
      branch: 'no_requested_device',
      viewerUserId: userId,
      viewerEmail: maskEmailForLog(viewerEmail),
      viewerEmailDomain: emailDomainForLog(viewerEmail),
      directDeviceCount: directTunnelInfo?.devices?.length ?? 0,
    });
    return {
      tunnelInfo: directTunnelInfo,
      ownerUserId: userId,
      sharedDevice: null,
    };
  }

  const directTunnelInfo = await getTunnelRegistration(c, userId);
  const globalDeviceRegistration = await loadGlobalDeviceRegistrationByDeviceId(
    env,
    requestedDeviceId
  );
  const sharedDevice =
    (await loadScopedSharedDeviceForUser(getRemoteEnv(c), userId, requestedDeviceId)) ??
    (viewerEmail
      ? await loadCompanyScopedSharedDeviceForEmailDomain(env, viewerEmail, requestedDeviceId)
      : null) ??
    globalDeviceRegistration ??
    loadManagedRegistryDeviceForViewer(requestedDeviceId, viewerEmail) ??
    (await loadScopedSharedDeviceByDeviceId(env, requestedDeviceId));
  const directPinnedDevice =
    directTunnelInfo && requestedDeviceId
      ? findDeviceById(directTunnelInfo, requestedDeviceId)
      : undefined;
  const sharedOwnerUserId =
    typeof sharedDevice?.ownerUserId === 'string' ? sharedDevice.ownerUserId.trim() : '';
  const globalOwnerUserId =
    typeof globalDeviceRegistration?.ownerUserId === 'string'
      ? globalDeviceRegistration.ownerUserId.trim()
      : '';
  const sharedDeviceTunnelUrl = sharedDevice ? resolveDeviceTunnelUrl(requestedDeviceId, env) : '';
  const normalizedSharedTunnelOrigin = sharedDeviceTunnelUrl
    ? normalizeTunnelOrigin(sharedDeviceTunnelUrl, env).origin
    : null;
  const scopedSharedDeviceRegistration =
    sharedDevice && normalizedSharedTunnelOrigin && requestedDeviceId
      ? scopedRemoteDeviceToDeviceRegistration({
          ...sharedDevice,
          deviceId: requestedDeviceId,
        })
      : null;
  const deterministicDevice = buildDeterministicDeviceRegistration(env, requestedDeviceId);
  console.log('[RemoteChatProxy] Requested device tunnel candidates', {
    requestedDeviceId,
    viewerUserId: userId,
    viewerEmail: maskEmailForLog(viewerEmail),
    viewerEmailDomain: emailDomainForLog(viewerEmail),
    directDeviceCount: directTunnelInfo?.devices?.length ?? 0,
    directPinnedDevice: deviceRegistrationForLog(directPinnedDevice, env),
    sharedDevice: scopedDeviceForLog(sharedDevice, env),
    globalDeviceRegistration: scopedDeviceForLog(globalDeviceRegistration, env),
    sharedOwnerUserId: sharedOwnerUserId || null,
    globalOwnerUserId: globalOwnerUserId || null,
    hasScopedSharedDeviceRegistration: Boolean(scopedSharedDeviceRegistration),
    deterministicDevice: deviceRegistrationForLog(deterministicDevice, env),
  });
  if (
    directPinnedDevice &&
    !isHostRuntimeTarget(directPinnedDevice) &&
    (!sharedOwnerUserId || sharedOwnerUserId === userId)
  ) {
    console.log('[RemoteChatProxy] Requested device tunnel selection', {
      branch: 'direct_pinned_device',
      requestedDeviceId,
      viewerUserId: userId,
      ownerUserId: userId,
      selectedDevice: deviceRegistrationForLog(directPinnedDevice, env),
    });
    return {
      tunnelInfo: directTunnelInfo,
      ownerUserId: userId,
      sharedDevice: null,
    };
  }

  if (!directPinnedDevice && !sharedDevice && deterministicDevice) {
    console.log('[RemoteChatProxy] Requested device tunnel selection', {
      branch: 'deterministic_device_api',
      requestedDeviceId,
      viewerUserId: userId,
      viewerEmail: maskEmailForLog(viewerEmail),
      viewerEmailDomain: emailDomainForLog(viewerEmail),
      selectedDevice: deviceRegistrationForLog(deterministicDevice, env),
    });
    return {
      tunnelInfo: {
        userId,
        devices: [deterministicDevice],
      },
      ownerUserId: userId,
      sharedDevice: null,
    };
  }

  if (!sharedOwnerUserId || sharedOwnerUserId === userId) {
    const candidateDevices: DeviceRegistration[] = [];
    if (
      directPinnedDevice &&
      directPinnedDevice.enabled !== false &&
      !isHostRuntimeTarget(directPinnedDevice)
    ) {
      candidateDevices.push(directPinnedDevice);
    }
    if (scopedSharedDeviceRegistration && !directPinnedDevice) {
      candidateDevices.push(scopedSharedDeviceRegistration);
    }
    if (candidateDevices.length === 0 && scopedSharedDeviceRegistration) {
      candidateDevices.push(scopedSharedDeviceRegistration);
    }
    console.log('[RemoteChatProxy] Requested device tunnel selection', {
      branch: 'viewer_owned_or_unowned_shared_device',
      requestedDeviceId,
      viewerUserId: userId,
      ownerUserId: userId,
      candidateDevices: candidateDevices.map(device => deviceRegistrationForLog(device, env)),
      fallsBackToDirectTunnelInfo: candidateDevices.length === 0,
    });
    return {
      tunnelInfo:
        candidateDevices.length > 0 && requestedDeviceId
          ? {
              userId: sharedOwnerUserId || userId,
              devices: [
                ...orderDevicesForFallback(candidateDevices),
                ...(directTunnelInfo?.devices?.filter(
                  device => device.deviceId !== requestedDeviceId && device.enabled !== false
                ) ?? []),
              ],
            }
          : directTunnelInfo,
      ownerUserId: userId,
      sharedDevice,
    };
  }

  if (
    !directPinnedDevice &&
    !sharedOwnerUserId &&
    globalDeviceRegistration &&
    globalOwnerUserId &&
    globalOwnerUserId !== userId
  ) {
    const globalOwnerTunnelInfo = await getTunnelRegistration(c, globalOwnerUserId);
    const globalPinnedDevice = globalOwnerTunnelInfo
      ? findDeviceById(globalOwnerTunnelInfo, requestedDeviceId)
      : undefined;

    if (globalPinnedDevice) {
      const selectedDevice = applyManagedRegistryMetadataToDeviceRegistration(
        globalPinnedDevice,
        globalDeviceRegistration.managedByRegistry
      );
      console.log('[RemoteChatProxy] Requested device tunnel selection', {
        branch: 'global_owner_pinned_device',
        requestedDeviceId,
        viewerUserId: userId,
        ownerUserId: globalOwnerUserId,
        selectedDevice: deviceRegistrationForLog(selectedDevice, env),
      });
      return {
        tunnelInfo: {
          userId: globalOwnerUserId,
          devices: [selectedDevice],
        },
        ownerUserId: globalOwnerUserId,
        sharedDevice: globalDeviceRegistration,
      };
    }

    const globalDeviceTunnelUrl = resolveDeviceTunnelUrl(requestedDeviceId, env);
    const normalizedGlobalTunnelOrigin = globalDeviceTunnelUrl
      ? normalizeTunnelOrigin(globalDeviceTunnelUrl, env).origin
      : null;
    if (normalizedGlobalTunnelOrigin) {
      const registeredAt =
        typeof globalDeviceRegistration.registeredAt === 'string' &&
        globalDeviceRegistration.registeredAt.trim()
          ? globalDeviceRegistration.registeredAt.trim()
          : new Date().toISOString();
      const lastUpdated =
        typeof globalDeviceRegistration.lastUpdated === 'string' &&
        globalDeviceRegistration.lastUpdated.trim()
          ? globalDeviceRegistration.lastUpdated.trim()
          : registeredAt;
      console.log('[RemoteChatProxy] Requested device tunnel selection', {
        branch: 'global_device_registration_tunnel',
        requestedDeviceId,
        viewerUserId: userId,
        ownerUserId: globalOwnerUserId,
        sharedDevice: scopedDeviceForLog(globalDeviceRegistration, env),
      });
      return {
        tunnelInfo: {
          userId: globalOwnerUserId,
          devices: [
            applyManagedRegistryMetadataToDeviceRegistration(
              {
                deviceId: globalDeviceRegistration.deviceId,
                deviceName: resolveDeviceDisplayName(
                  globalDeviceRegistration.deviceId,
                  globalDeviceRegistration.deviceName
                ),
                enabled: globalDeviceRegistration.enabled !== false,
                registeredAt,
                lastUpdated,
                ...(typeof globalDeviceRegistration.lastSeen === 'string' &&
                globalDeviceRegistration.lastSeen.trim()
                  ? { lastSeen: globalDeviceRegistration.lastSeen.trim() }
                  : {}),
              },
              globalDeviceRegistration.managedByRegistry
            ),
          ],
        },
        ownerUserId: globalOwnerUserId,
        sharedDevice: globalDeviceRegistration,
      };
    }
  }

  const ownerTunnelInfo = await getTunnelRegistration(c, sharedOwnerUserId);
  const ownerPinnedDevice =
    ownerTunnelInfo && requestedDeviceId
      ? findDeviceById(ownerTunnelInfo, requestedDeviceId)
      : undefined;
  console.log('[RemoteChatProxy] Requested device owner tunnel candidates', {
    requestedDeviceId,
    viewerUserId: userId,
    ownerUserId: sharedOwnerUserId || null,
    ownerDeviceCount: ownerTunnelInfo?.devices?.length ?? 0,
    ownerPinnedDevice: deviceRegistrationForLog(ownerPinnedDevice, env),
    scopedSharedDeviceRegistration: deviceRegistrationForLog(scopedSharedDeviceRegistration, env),
  });
  if (!ownerTunnelInfo || !ownerPinnedDevice) {
    if (scopedSharedDeviceRegistration) {
      console.log('[RemoteChatProxy] Requested device tunnel selection', {
        branch: 'scoped_shared_device_registration_fallback',
        requestedDeviceId,
        viewerUserId: userId,
        ownerUserId: sharedOwnerUserId,
        selectedDevice: deviceRegistrationForLog(scopedSharedDeviceRegistration, env),
      });
      return {
        tunnelInfo: {
          userId: sharedOwnerUserId,
          devices: [scopedSharedDeviceRegistration],
        },
        ownerUserId: sharedOwnerUserId,
        sharedDevice,
      };
    }
    console.log('[RemoteChatProxy] Requested device tunnel selection', {
      branch: 'owner_lookup_missing_fallback_direct',
      requestedDeviceId,
      viewerUserId: userId,
      ownerUserId: userId,
      directDeviceCount: directTunnelInfo?.devices?.length ?? 0,
    });
    return {
      tunnelInfo: directTunnelInfo,
      ownerUserId: userId,
      sharedDevice,
    };
  }

  if (scopedSharedDeviceRegistration) {
    const candidateDevices: DeviceRegistration[] = [];
    if (ownerPinnedDevice.enabled !== false) {
      candidateDevices.push(ownerPinnedDevice);
    }
    if (candidateDevices.length === 0) {
      candidateDevices.push(scopedSharedDeviceRegistration);
    }
    console.log('[RemoteChatProxy] Requested device tunnel selection', {
      branch: 'shared_owner_candidate_order',
      requestedDeviceId,
      viewerUserId: userId,
      ownerUserId: sharedOwnerUserId,
      candidateDevices: candidateDevices.map(device => deviceRegistrationForLog(device, env)),
    });
    return {
      tunnelInfo: {
        userId: sharedOwnerUserId,
        devices: orderDevicesForFallback(candidateDevices),
      },
      ownerUserId: sharedOwnerUserId,
      sharedDevice,
    };
  }

  infoLog('[RemoteChatProxy] Resolved shared device tunnel owner', {
    requestedDeviceId,
    viewerUserId: userId,
    ownerUserId: sharedOwnerUserId,
    scopeType: sharedDevice?.scopeType ?? null,
    scopeId: sharedDevice?.scopeId ?? null,
    selectedDevice: deviceRegistrationForLog(ownerPinnedDevice, env),
  });

  return {
    tunnelInfo: ownerTunnelInfo,
    ownerUserId: sharedOwnerUserId,
    sharedDevice,
  };
};

const resolveAnonymousWorkspaceTunnelRegistration = async (
  c: HonoRequestContext,
  workspaceId: string | null,
  requestedDeviceId: string | null
): Promise<{
  tunnelInfo: TunnelRegistration | null;
  ownerUserId: string | null;
  sharedDevice: ScopedRemoteDeviceRecord | null;
}> => {
  const effectiveRequestedDeviceId = await resolvePreferredAnonymousWorkspaceDeviceId(
    getRemoteEnv(c),
    workspaceId,
    requestedDeviceId
  );

  if (!effectiveRequestedDeviceId) {
    return {
      tunnelInfo: null,
      ownerUserId: null,
      sharedDevice: null,
    };
  }

  const globalDeviceRegistration = await loadGlobalDeviceRegistrationByDeviceId(
    getRemoteEnv(c),
    effectiveRequestedDeviceId
  );
  const scopedDeviceRegistration = await loadScopedSharedDeviceByDeviceId(
    getRemoteEnv(c),
    effectiveRequestedDeviceId
  );
  const deterministicDevice =
    requestedDeviceId && effectiveRequestedDeviceId === requestedDeviceId.trim()
      ? buildDeterministicDeviceRegistration(getRemoteEnv(c), effectiveRequestedDeviceId, {
          ...resolveDeterministicDeviceOverrides(effectiveRequestedDeviceId),
          ...(globalDeviceRegistration ?? scopedDeviceRegistration ?? {}),
        })
      : null;
  if (deterministicDevice) {
    console.log('[RemoteChatProxy] Anonymous workspace tunnel selection', {
      branch: 'deterministic_device_api',
      workspaceId,
      requestedDeviceId: effectiveRequestedDeviceId,
      selectedDevice: deviceRegistrationForLog(deterministicDevice, getRemoteEnv(c)),
    });
    return {
      tunnelInfo: {
        userId: 'deterministic-device-api',
        devices: [deterministicDevice],
      },
      ownerUserId: null,
      sharedDevice: null,
    };
  }

  const registrationSortTimestamp = (device: ScopedRemoteDeviceRecord | null): number =>
    Date.parse(device?.lastUpdated || device?.lastSeen || device?.registeredAt || '') || 0;
  const candidateSharedDevices = [scopedDeviceRegistration, globalDeviceRegistration].filter(
    (device): device is ScopedRemoteDeviceRecord => Boolean(device)
  );
  const effectiveSharedDevice = await (async (): Promise<ScopedRemoteDeviceRecord | null> => {
    if (candidateSharedDevices.length === 0) {
      return null;
    }
    for (const candidate of candidateSharedDevices) {
      const candidateOwnerUserId =
        typeof candidate.ownerUserId === 'string' ? candidate.ownerUserId.trim() : '';
      if (!candidateOwnerUserId) {
        continue;
      }
      const candidateOwnerTunnelInfo = await getTunnelRegistration(c, candidateOwnerUserId);
      if (
        candidateOwnerTunnelInfo &&
        findDeviceById(candidateOwnerTunnelInfo, effectiveRequestedDeviceId)
      ) {
        return candidate;
      }
    }
    return [...candidateSharedDevices].sort((left, right) => {
      const leftHealthy = isRemoteDeviceHealthy(left);
      const rightHealthy = isRemoteDeviceHealthy(right);
      if (leftHealthy !== rightHealthy) {
        return leftHealthy ? -1 : 1;
      }
      return registrationSortTimestamp(right) - registrationSortTimestamp(left);
    })[0]!;
  })();
  const ownerUserId =
    typeof effectiveSharedDevice?.ownerUserId === 'string'
      ? effectiveSharedDevice.ownerUserId.trim()
      : '';
  const sharedDeviceTunnelUrl = effectiveSharedDevice
    ? resolveDeviceTunnelUrl(effectiveRequestedDeviceId, getRemoteEnv(c))
    : '';
  const ownerTunnelInfo = ownerUserId ? await getTunnelRegistration(c, ownerUserId) : null;
  const ownerPinnedDevice =
    ownerTunnelInfo && effectiveRequestedDeviceId
      ? findDeviceById(ownerTunnelInfo, effectiveRequestedDeviceId)
      : undefined;

  const normalizedScopedTunnelOrigin = sharedDeviceTunnelUrl
    ? normalizeTunnelOrigin(sharedDeviceTunnelUrl, getRemoteEnv(c)).origin
    : null;

  if (effectiveSharedDevice && sharedDeviceTunnelUrl && normalizedScopedTunnelOrigin) {
    const ownerPinnedDeviceTunnelUrl = resolveDeviceTunnelUrl(
      ownerPinnedDevice?.deviceId,
      getRemoteEnv(c)
    );
    if (ownerPinnedDevice && ownerPinnedDeviceTunnelUrl && ownerPinnedDevice.enabled !== false) {
      console.warn('[RemoteChatProxy] Anonymous workspace preferring owner device tunnel', {
        workspaceId,
        requestedDeviceId: effectiveRequestedDeviceId,
        ownerUserId,
        ownerTunnelUrl: ownerPinnedDeviceTunnelUrl,
        scopedTunnelUrl: sharedDeviceTunnelUrl,
      });
      infoLog('[RemoteChatProxy] Resolved shared workspace device via owner tunnel URL', {
        workspaceId,
        requestedDeviceId: effectiveRequestedDeviceId,
        ownerUserId,
        scopeType: effectiveSharedDevice.scopeType ?? null,
        scopeId: effectiveSharedDevice.scopeId ?? null,
      });

      const normalizedSharedDevicePlatform = normalizeDevicePlatform(
        effectiveSharedDevice.platform
      );
      const registryMetadata = resolveManagedRegistryDeviceMetadata(
        effectiveRequestedDeviceId,
        effectiveSharedDevice.managedByRegistry
      );
      const resolvedOwnerPinnedDevice: DeviceRegistration = {
        ...applyManagedRegistryMetadataToDeviceRegistration(
          ownerPinnedDevice,
          effectiveSharedDevice.managedByRegistry
        ),
        ...(effectiveSharedDevice.managedByRegistry === true ? { managedByRegistry: true } : {}),
        ...(registryMetadata?.platform
          ? { platform: registryMetadata.platform }
          : normalizedSharedDevicePlatform
            ? { platform: normalizedSharedDevicePlatform }
            : {}),
        ...((registryMetadata?.specs ?? effectiveSharedDevice.specs)
          ? { specs: registryMetadata?.specs ?? effectiveSharedDevice.specs }
          : {}),
        ...(typeof effectiveSharedDevice.lastSeen === 'string' &&
        effectiveSharedDevice.lastSeen.trim()
          ? { lastSeen: effectiveSharedDevice.lastSeen.trim() }
          : {}),
      };

      return {
        tunnelInfo: {
          userId: ownerUserId,
          devices: [resolvedOwnerPinnedDevice],
        },
        ownerUserId,
        sharedDevice: effectiveSharedDevice,
      };
    }

    const registryMetadata = resolveManagedRegistryDeviceMetadata(
      effectiveRequestedDeviceId,
      effectiveSharedDevice.managedByRegistry
    );
    const normalizedSharedDevicePlatform =
      registryMetadata?.platform ?? normalizeDevicePlatform(effectiveSharedDevice.platform);
    const scopedDeviceRegistration: DeviceRegistration = {
      deviceId: effectiveRequestedDeviceId,
      deviceName: resolveDeviceDisplayName(
        effectiveRequestedDeviceId,
        registryMetadata?.deviceName,
        effectiveSharedDevice.deviceName
      ),
      enabled: effectiveSharedDevice.enabled !== false,
      registeredAt:
        typeof effectiveSharedDevice.registeredAt === 'string' &&
        effectiveSharedDevice.registeredAt.trim()
          ? effectiveSharedDevice.registeredAt.trim()
          : new Date().toISOString(),
      lastUpdated:
        typeof effectiveSharedDevice.lastUpdated === 'string' &&
        effectiveSharedDevice.lastUpdated.trim()
          ? effectiveSharedDevice.lastUpdated.trim()
          : new Date().toISOString(),
      ...(typeof effectiveSharedDevice.lastSeen === 'string' &&
      effectiveSharedDevice.lastSeen.trim()
        ? { lastSeen: effectiveSharedDevice.lastSeen.trim() }
        : {}),
      ...(effectiveSharedDevice.managedByRegistry === true ? { managedByRegistry: true } : {}),
      ...(normalizedSharedDevicePlatform ? { platform: normalizedSharedDevicePlatform } : {}),
      ...((registryMetadata?.specs ?? effectiveSharedDevice.specs)
        ? { specs: registryMetadata?.specs ?? effectiveSharedDevice.specs }
        : {}),
    };
    const ownerTunnelUrl = resolveDeviceTunnelUrl(ownerPinnedDevice?.deviceId, getRemoteEnv(c));
    const preferScopedTunnel =
      !ownerTunnelUrl ||
      normalizeTunnelOrigin(ownerTunnelUrl, getRemoteEnv(c)).origin !==
        normalizedScopedTunnelOrigin;
    console.warn(
      preferScopedTunnel
        ? '[RemoteChatProxy] Anonymous workspace preferring scoped device tunnel registration'
        : '[RemoteChatProxy] Anonymous workspace using scoped device tunnel registration',
      {
        workspaceId,
        requestedDeviceId: effectiveRequestedDeviceId,
        ownerUserId: ownerUserId || null,
        derivedDeviceApiOrigin: sharedDeviceTunnelUrl,
        ownerTunnelUrl: ownerTunnelUrl || null,
      }
    );
    infoLog('[RemoteChatProxy] Resolved shared workspace device via scoped tunnel record', {
      workspaceId,
      requestedDeviceId: effectiveRequestedDeviceId,
      ownerUserId: ownerUserId || null,
      scopeType: effectiveSharedDevice.scopeType ?? null,
      scopeId: effectiveSharedDevice.scopeId ?? null,
    });

    return {
      tunnelInfo: {
        userId: ownerUserId || 'scoped-shared-device',
        devices: [scopedDeviceRegistration],
      },
      ownerUserId: ownerUserId || null,
      sharedDevice: effectiveSharedDevice,
    };
  }

  const ownerPinnedDeviceTunnelUrl = resolveDeviceTunnelUrl(
    ownerPinnedDevice?.deviceId,
    getRemoteEnv(c)
  );
  if (ownerPinnedDeviceTunnelUrl && effectiveSharedDevice && ownerPinnedDevice) {
    console.warn('[RemoteChatProxy] Anonymous workspace resolved via owner device tunnel', {
      workspaceId,
      requestedDeviceId: effectiveRequestedDeviceId,
      ownerUserId,
      derivedDeviceApiOrigin: ownerPinnedDeviceTunnelUrl,
      scopedTunnelUrl: sharedDeviceTunnelUrl || null,
    });
    infoLog('[RemoteChatProxy] Resolved shared workspace device via owner tunnel URL', {
      workspaceId,
      requestedDeviceId: effectiveRequestedDeviceId,
      ownerUserId,
      scopeType: effectiveSharedDevice.scopeType ?? null,
      scopeId: effectiveSharedDevice.scopeId ?? null,
    });

    const normalizedSharedDevicePlatform = normalizeDevicePlatform(effectiveSharedDevice.platform);
    const resolvedOwnerPinnedDevice: DeviceRegistration = {
      ...ownerPinnedDevice,
      ...(effectiveSharedDevice.managedByRegistry === true ? { managedByRegistry: true } : {}),
      ...(normalizedSharedDevicePlatform ? { platform: normalizedSharedDevicePlatform } : {}),
      ...(effectiveSharedDevice.specs ? { specs: effectiveSharedDevice.specs } : {}),
      ...(typeof effectiveSharedDevice.lastSeen === 'string' &&
      effectiveSharedDevice.lastSeen.trim()
        ? { lastSeen: effectiveSharedDevice.lastSeen.trim() }
        : {}),
    };

    return {
      tunnelInfo: {
        userId: ownerUserId,
        devices: [resolvedOwnerPinnedDevice],
      },
      ownerUserId,
      sharedDevice: effectiveSharedDevice,
    };
  }

  if (!effectiveSharedDevice || !ownerUserId) {
    return {
      tunnelInfo: null,
      ownerUserId: ownerUserId || null,
      sharedDevice: effectiveSharedDevice,
    };
  }

  console.warn('[RemoteChatProxy] Anonymous workspace shared owner tunnel lookup', {
    workspaceId,
    requestedDeviceId: effectiveRequestedDeviceId,
    ownerUserId,
    foundOwnerTunnelInfo: Boolean(ownerTunnelInfo),
    hasRequestedDevice: Boolean(
      ownerTunnelInfo && findDeviceById(ownerTunnelInfo, effectiveRequestedDeviceId)
    ),
  });
  if (!ownerTunnelInfo || !findDeviceById(ownerTunnelInfo, effectiveRequestedDeviceId)) {
    return {
      tunnelInfo: null,
      ownerUserId,
      sharedDevice: effectiveSharedDevice,
    };
  }

  infoLog('[RemoteChatProxy] Resolved published workspace device owner', {
    requestedDeviceId: effectiveRequestedDeviceId,
    ownerUserId,
    scopeType: effectiveSharedDevice.scopeType ?? null,
    scopeId: effectiveSharedDevice.scopeId ?? null,
  });

  return {
    tunnelInfo: ownerTunnelInfo,
    ownerUserId,
    sharedDevice: effectiveSharedDevice,
  };
};

const resolveWorkspaceTunnelBaseUrl = async (
  c: HonoRequestContext,
  workspaceId: string | null,
  userId: string,
  requestedDeviceId: string | null,
  requestedDeviceSource: RequestedDeviceSource,
  nonce: string,
  viewerEmail?: string | null
): Promise<string | Response> => {
  const env = getRemoteEnv(c);
  if (isLocalDevRemoteSurfaceRequest(c.req.raw, env)) {
    return getLocalDevRemoteAccessOrigin(env);
  }

  if (workspaceId && requestedDeviceId) {
    const deterministicDevice = buildDeterministicDeviceRegistration(
      env,
      requestedDeviceId,
      resolveDeterministicDeviceOverrides(requestedDeviceId)
    );
    const deterministicOrigin = deterministicDevice
      ? resolveDeviceTunnelOrigin(deterministicDevice, env).origin
      : null;
    if (deterministicOrigin) {
      console.log('[RemoteChatProxy] Authenticated workspace tunnel selected via device alias', {
        workspaceId,
        requestedDeviceId,
        requestedDeviceSource,
        viewerUserId: userId,
        selectedDevice: deviceRegistrationForLog(deterministicDevice, env),
        tunnelOrigin: deterministicOrigin,
      });
      return deterministicOrigin;
    }

    const workspaceTunnelBaseUrl = await resolveAnonymousWorkspaceTunnelBaseUrl(
      c,
      workspaceId,
      requestedDeviceId,
      requestedDeviceSource,
      nonce
    );
    if (typeof workspaceTunnelBaseUrl === 'string') {
      infoLog('[RemoteChatProxy] Authenticated workspace request resolved via shared device', {
        workspaceId,
        requestedDeviceId,
        requestedDeviceSource,
      });
      return workspaceTunnelBaseUrl;
    }
  }

  const { tunnelInfo } = await resolveTunnelRegistrationForRequestedDevice(
    c,
    userId,
    requestedDeviceId,
    viewerEmail
  );
  if (!tunnelInfo) {
    return respondWithError(
      c,
      {
        status: 404,
        code: 'anywhere_access_disabled',
        title: 'Anywhere Access is disabled',
        message: 'We could not find an active Anywhere Access desktop for this account.',
        hint: 'Open the Aglit desktop app and enable Anywhere Access, then retry.',
        actions: [buildRetryAction(c.req.url)],
      },
      nonce
    );
  }

  const enabledDevices = getEnabledDevices(tunnelInfo);
  if (enabledDevices.length === 0) {
    return respondWithError(
      c,
      {
        status: 404,
        code: 'anywhere_access_disabled',
        title: 'Anywhere Access is disabled',
        message: 'No devices have Anywhere Access enabled.',
        hint: 'Open the Aglit desktop app, enable Anywhere Access, then retry.',
        actions: [buildRetryAction(c.req.url)],
      },
      nonce
    );
  }

  const selectedDevice = requestedDeviceId
    ? (findDeviceById(tunnelInfo, requestedDeviceId) ?? null)
    : selectPrimaryDevice(enabledDevices);

  if (!selectedDevice) {
    return respondWithError(
      c,
      buildOfflineDeviceErrorContent({
        href: c.req.url,
        requestedDeviceSource,
        deviceId: requestedDeviceId,
      }),
      nonce
    );
  }

  const normalizedTunnel = resolveDeviceTunnelOrigin(selectedDevice, getRemoteEnv(c));
  console.log('[RemoteChatProxy] Authenticated workspace tunnel selected', {
    workspaceId,
    requestedDeviceId,
    requestedDeviceSource,
    viewerUserId: userId,
    ownerUserId: tunnelInfo.userId,
    enabledDeviceCount: enabledDevices.length,
    selectedDevice: deviceRegistrationForLog(selectedDevice, getRemoteEnv(c)),
    tunnelOrigin: normalizedTunnel.origin,
    tunnelInvalidReason: normalizedTunnel.origin ? null : (normalizedTunnel.reason ?? 'invalid'),
  });
  const tunnelOrigin = normalizedTunnel.origin;
  if (!tunnelOrigin) {
    return respondWithError(
      c,
      buildTunnelUnreachableErrorContent({
        href: c.req.url,
        title: 'Desktop device offline',
        message: `We found "${formatRemoteDeviceLabel({
          deviceId: selectedDevice.deviceId,
          deviceName: selectedDevice.deviceName,
        })}", but it is offline or unreachable right now.`,
        hint: 'Open Aglit on that computer and confirm Anywhere Access is enabled, then retry.',
      }),
      nonce
    );
  }

  return tunnelOrigin;
};

const resolveAnonymousWorkspaceTunnelBaseUrl = async (
  c: HonoRequestContext,
  workspaceId: string | null,
  requestedDeviceId: string | null,
  requestedDeviceSource: RequestedDeviceSource,
  nonce: string
): Promise<string | Response> => {
  const inferredWorkspaceDeviceId = await resolvePreferredAnonymousWorkspaceDeviceId(
    getRemoteEnv(c),
    workspaceId,
    requestedDeviceId
  );

  if (!inferredWorkspaceDeviceId) {
    return respondWithError(
      c,
      {
        status: 400,
        code: 'device_required',
        title: 'Workspace device not specified',
        message: 'This published workspace link is missing its target desktop device.',
        hint: 'Open the original workspace link again so it includes the device identifier.',
        actions: [{ label: 'Retry', href: c.req.url, primary: true }],
      },
      nonce
    );
  }

  const { tunnelInfo } = await resolveAnonymousWorkspaceTunnelRegistration(
    c,
    workspaceId,
    inferredWorkspaceDeviceId
  );
  if (!tunnelInfo) {
    return respondWithError(
      c,
      {
        status: 404,
        code: 'workspace_unavailable',
        title: 'Workspace unavailable',
        message: 'We could not find an active shared desktop for this published workspace.',
        hint: 'Ensure the shared desktop app is running with Anywhere Access enabled, then retry.',
        actions: [{ label: 'Retry', href: c.req.url, primary: true }],
      },
      nonce
    );
  }

  const enabledDevices = getEnabledDevices(tunnelInfo);
  if (enabledDevices.length === 0) {
    return respondWithError(
      c,
      {
        status: 404,
        code: 'workspace_unavailable',
        title: 'Workspace unavailable',
        message: 'No shared devices are currently available for this published workspace.',
        hint: 'Ensure the shared desktop app is running with Anywhere Access enabled, then retry.',
        actions: [{ label: 'Retry', href: c.req.url, primary: true }],
      },
      nonce
    );
  }

  const selectedDevice =
    (findDeviceById(tunnelInfo, inferredWorkspaceDeviceId) ?? null) ||
    selectPrimaryDevice(enabledDevices);
  if (!selectedDevice) {
    return respondWithError(
      c,
      buildOfflineDeviceErrorContent({
        href: c.req.url,
        requestedDeviceSource,
        deviceId: inferredWorkspaceDeviceId,
        shared: true,
        workspace: true,
      }),
      nonce
    );
  }

  const normalizedTunnel = resolveDeviceTunnelOrigin(selectedDevice, getRemoteEnv(c));
  console.log('[RemoteChatProxy] Anonymous workspace tunnel selected', {
    workspaceId,
    requestedDeviceId,
    inferredWorkspaceDeviceId,
    requestedDeviceSource,
    ownerUserId: tunnelInfo.userId,
    enabledDeviceCount: enabledDevices.length,
    selectedDevice: deviceRegistrationForLog(selectedDevice, getRemoteEnv(c)),
    tunnelOrigin: normalizedTunnel.origin,
    tunnelInvalidReason: normalizedTunnel.origin ? null : (normalizedTunnel.reason ?? 'invalid'),
  });
  const tunnelOrigin = normalizedTunnel.origin;
  if (!tunnelOrigin) {
    return respondWithError(
      c,
      buildTunnelUnreachableErrorContent({
        href: c.req.url,
        title: 'Workspace device offline',
        message: `We found the shared desktop device, "${formatRemoteDeviceLabel({
          deviceId: selectedDevice.deviceId,
          deviceName: selectedDevice.deviceName,
          shared: true,
        })}", but it is offline or unreachable right now.`,
        hint: 'Open Aglit on that computer and confirm Anywhere Access is enabled for this workspace, then retry.',
      }),
      nonce
    );
  }

  return tunnelOrigin;
};

const SENSITIVE_LOG_HEADERS = new Set([
  'authorization',
  'cookie',
  'set-cookie',
  'x-aglit-remote-session',
  'x-aglit-request-signature',
]);

const AGLIT_PROXY_TARGET_HOST_HEADER = 'x-aglit-proxy-target-host';
const WORKER_WEBRTC_ICE_SERVERS_HEADER = 'x-aglit-worker-webrtc-ice-servers';
type RemoteWebRtcIceServer = {
  urls: string | string[];
  username?: string;
  credential?: string;
};

const isRemoteDesktopWebRtcCreateTarget = (method: string, pathname: string): boolean =>
  method.toUpperCase() === 'POST' &&
  (pathname.endsWith('/remote-desktop/webrtc/sessions') ||
    pathname.endsWith('/remote-desktop/webrtc/connect'));

const isModelProxyApiPathForInstrumentation = (pathname: string): boolean => {
  const normalizedPathname = normalizeScopedPrefix(pathname || '/');
  return (
    normalizedPathname === '/api/models' ||
    normalizedPathname.startsWith('/api/models/') ||
    normalizedPathname === '/models' ||
    normalizedPathname.startsWith('/models/')
  );
};

const normalizeRemoteWebRtcIceServers = (value: unknown): RemoteWebRtcIceServer[] => {
  if (!Array.isArray(value)) {
    return [];
  }
  return value
    .map(server => {
      if (!server || typeof server !== 'object') {
        return null;
      }
      const record = server as Record<string, unknown>;
      const urls =
        typeof record.urls === 'string'
          ? record.urls.trim()
          : Array.isArray(record.urls)
            ? record.urls
                .filter((url): url is string => typeof url === 'string')
                .map(url => url.trim())
                .filter(Boolean)
            : null;
      if (!urls || (Array.isArray(urls) && urls.length === 0)) {
        return null;
      }
      const normalized: RemoteWebRtcIceServer = { urls };
      if (typeof record.username === 'string' && record.username.length > 0) {
        normalized.username = record.username;
      }
      if (typeof record.credential === 'string' && record.credential.length > 0) {
        normalized.credential = record.credential;
      }
      return normalized;
    })
    .filter((server): server is RemoteWebRtcIceServer => Boolean(server));
};

const summarizeRemoteWebRtcIceServers = (
  iceServers: RemoteWebRtcIceServer[]
): Array<Record<string, unknown>> =>
  iceServers.map(server => ({
    urls: server.urls,
    hasUsername: Boolean(server.username),
    hasCredential: Boolean(server.credential),
  }));

const fetchCloudflareTurnIceServers = async (
  env: RemoteChatEnv
): Promise<RemoteWebRtcIceServer[] | null> => {
  const keyId = env.AGLIT_CLOUDFLARE_TURN_KEY_ID?.trim();
  const apiToken = env.AGLIT_CLOUDFLARE_TURN_KEY_API_TOKEN?.trim();
  if (!keyId || !apiToken) {
    return null;
  }
  const ttlSeconds = Number.parseInt(env.AGLIT_CLOUDFLARE_TURN_TTL_SECONDS || '', 10);
  const ttl = Number.isFinite(ttlSeconds) && ttlSeconds > 0 ? ttlSeconds : 3600;
  const abortController = new AbortController();
  const timeoutId = setTimeout(() => abortController.abort(), 2500);
  let response: Response;
  try {
    response = await fetch(
      `https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(
        keyId
      )}/credentials/generate-ice-servers`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ ttl }),
        signal: abortController.signal,
      }
    );
  } catch (error) {
    console.warn('[RemoteChatProxy] Timed out generating Cloudflare TURN credentials', {
      message: error instanceof Error ? error.message : String(error),
    });
    return null;
  } finally {
    clearTimeout(timeoutId);
  }
  if (!response.ok) {
    const body = await response.text().catch(() => '');
    console.warn('[RemoteChatProxy] Failed to generate Cloudflare TURN credentials', {
      status: response.status,
      body: body.slice(0, 300),
    });
    return null;
  }
  const payload = (await response.json().catch(() => null)) as { iceServers?: unknown } | null;
  const iceServers = normalizeRemoteWebRtcIceServers(payload?.iceServers);
  return iceServers.length > 0 ? iceServers : null;
};

const readInternalResolutionHeader = (c: HonoRequestContext, name: string): string | null => {
  const url = new URL(c.req.url);
  const forwardedHost =
    c.req.header(AGLIT_PROXY_TARGET_HOST_HEADER) ??
    c.req.header('x-forwarded-host') ??
    c.req.header('x-original-host');
  const hostname = (forwardedHost ?? url.hostname).split(',')[0]?.trim().toLowerCase() || '';
  if (hostname === 'app.aglit.ai' || !hostname.endsWith('.aglit.ai')) {
    return null;
  }
  return c.req.header(name)?.trim() || null;
};
const headersForLog = (headers: Headers): Record<string, unknown> => {
  const out: Record<string, unknown> = {};
  headers.forEach((rawValue, rawKey) => {
    const key = rawKey.toLowerCase();
    if (SENSITIVE_LOG_HEADERS.has(key)) {
      out[key] = rawValue ? true : false;
      return;
    }
    out[key] = rawValue;
  });
  return out;
};

const urlForLog = (url: string): string => {
  try {
    const parsed = new URL(url);
    // Never log query params (they can contain tokens, signatures, etc.).
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    // Best-effort: strip query/hash if present.
    return url.split(/[?#]/)[0] ?? url;
  }
};

const resolveAgentBaseUrl = async (
  c: HonoRequestContext,
  authenticatedUser: AuthenticatedUser,
  user: { id: string },
  agentId: string | null,
  nonce: string,
  requestedDeviceId: string | null
): Promise<string | Response> => {
  const env = getRemoteEnv(c);
  if (isLocalDevRemoteSurfaceRequest(c.req.raw, env) && !requestedDeviceId && !agentId) {
    return getLocalDevRemoteAccessOrigin(env);
  }

  // Parse composite agentId to extract deviceId for multi-device routing
  let originalAgentId = agentId;
  let deviceId: string | undefined;

  if (agentId) {
    const parsed = parseCompositeAgentId(agentId);
    originalAgentId = parsed.agentId;
    deviceId = parsed.deviceId;
  }
  if (!deviceId && requestedDeviceId) {
    deviceId = requestedDeviceId.trim() || undefined;
  }

  infoLog('[RemoteChatProxy] resolveAgentBaseUrl called:', {
    userId: user.id,
    agentId,
    originalAgentId,
    deviceId,
    requestedDeviceId,
    userEmail: maskEmailForLog(authenticatedUser.email),
    userEmailDomain: emailDomainForLog(authenticatedUser.email),
  });

  if (deviceId) {
    const deterministicDevice = buildDeterministicDeviceRegistration(env, deviceId);
    const deterministicOrigin = deterministicDevice
      ? resolveDeviceTunnelOrigin(deterministicDevice, env).origin
      : null;
    if (deterministicOrigin) {
      console.log('[RemoteChatProxy] Agent tunnel selected via deterministic device API', {
        userId: user.id,
        requestedDeviceId,
        deviceId,
        agentId: originalAgentId,
        selectedDevice: deviceRegistrationForLog(deterministicDevice, env),
        tunnelOrigin: deterministicOrigin,
      });
      return deterministicOrigin;
    }
  }

  const { tunnelInfo } = await resolveTunnelRegistrationForRequestedDevice(
    c,
    user.id,
    deviceId ?? null,
    authenticatedUser.email
  );

  infoLog('[RemoteChatProxy] resolveAgentBaseUrl tunnel check:', {
    userId: user.id,
    hasTunnelInfo: !!tunnelInfo,
    deviceCount: tunnelInfo?.devices?.length ?? 0,
  });

  if (!tunnelInfo) {
    console.warn('[RemoteChatProxy] No tunnel record found for user:', user.id);
    return respondWithError(
      c,
      {
        status: 404,
        code: 'anywhere_access_disabled',
        title: 'Anywhere Access is disabled',
        message: 'This agent does not have Anywhere Access enabled on your desktop app.',
        hint: 'Open the Aglit desktop app, enable Anywhere Access for the agent, then reload this page.',
        actions: [buildRetryAction(c.req.url, 'Try again', false)],
      },
      nonce
    );
  }

  let targetTunnelUrl: string | undefined;
  let targetDeviceName: string | undefined;
  let selectedDeviceForLog: DeviceRegistration | null = null;

  if (deviceId) {
    const device = findDeviceById(tunnelInfo, deviceId);
    if (!device) {
      console.warn('[RemoteChatProxy] Device not found:', {
        userId: user.id,
        deviceId,
        availableDevices: tunnelInfo.devices?.map(d => d.deviceId) ?? [],
      });
      return respondWithError(
        c,
        buildOfflineDeviceErrorContent({
          href: c.req.url,
          deviceId,
        }),
        nonce
      );
    }
    targetTunnelUrl = resolveDeviceTunnelUrl(device.deviceId, getRemoteEnv(c));
    targetDeviceName = device.deviceName;
    selectedDeviceForLog = device;
    infoLog('[RemoteChatProxy] Multi-device routing to:', {
      deviceId,
      deviceName: targetDeviceName,
      tunnelOrigin: tunnelOriginForLog(targetTunnelUrl, getRemoteEnv(c)).origin,
    });
  } else {
    const enabledDevices = getEnabledDevices(tunnelInfo);
    if (enabledDevices.length === 0) {
      console.warn('[RemoteChatProxy] No enabled devices found:', { userId: user.id });
      return respondWithError(
        c,
        {
          status: 404,
          code: 'anywhere_access_disabled',
          title: 'Anywhere Access is disabled',
          message: 'No devices have Anywhere Access enabled.',
          hint: 'Open the Aglit desktop app, enable Anywhere Access, then reload this page.',
          actions: [buildRetryAction(c.req.url, 'Try again', false)],
        },
        nonce
      );
    }
    const primaryDevice = selectPrimaryDevice(enabledDevices);
    const chosenDevice = primaryDevice ?? enabledDevices[0];
    targetTunnelUrl = resolveDeviceTunnelUrl(chosenDevice.deviceId, getRemoteEnv(c));
    targetDeviceName = chosenDevice.deviceName;
    selectedDeviceForLog = chosenDevice;
  }

  const normalized = normalizeTunnelOrigin(targetTunnelUrl, getRemoteEnv(c));
  const tunnelOrigin = normalized.origin;
  console.log('[RemoteChatProxy] Agent tunnel selected', {
    userId: user.id,
    requestedDeviceId,
    deviceId: deviceId ?? null,
    agentId: originalAgentId,
    selectedDevice: deviceRegistrationForLog(selectedDeviceForLog, getRemoteEnv(c)),
    tunnelOrigin,
    tunnelInvalidReason: tunnelOrigin ? null : (normalized.reason ?? 'invalid'),
    ownerUserId: tunnelInfo.userId,
    deviceCount: tunnelInfo.devices?.length ?? 0,
  });
  if (!tunnelOrigin) {
    console.warn('[RemoteChatProxy] Invalid tunnel URL rejected:', {
      userId: user.id,
      deviceName: targetDeviceName,
      reason: normalized.reason ?? 'invalid',
    });
    return respondWithError(
      c,
      buildTunnelUnreachableErrorContent({
        href: c.req.url,
        title: 'Desktop device offline',
        message: `We found "${formatRemoteDeviceLabel({
          deviceId,
          deviceName: targetDeviceName,
        })}", but it is offline or unreachable right now.`,
        hint: 'Open Aglit on that computer and confirm Anywhere Access is enabled for this agent, then retry.',
      }),
      nonce
    );
  }

  if (originalAgentId) {
    infoLog('[RemoteChatProxy] Skipping server-side remote agent metadata probe', {
      agentId: originalAgentId,
      deviceId: deviceId ?? null,
      tunnelOrigin,
      reason: 'remote_agent_routes_require_client_e2e_session',
    });
  }

  return tunnelOrigin;
};

/**
 * Create a proxied request. For GET/HEAD requests, pass null for bodyBuffer.
 * For requests with a body, pre-buffer it to allow retries (ReadableStream can only be consumed once).
 */
const createProxiedRequest = async (
  env: RemoteChatEnv,
  original: Request,
  targetUrl: string,
  user: AuthenticatedUser | null,
  _agentId: string | null,
  bodyBuffer: ArrayBuffer | null = null,
  options?: {
    stripRemoteSessionHeader?: boolean;
    remoteSessionOverride?: string | null;
    suppressUserAuthHeaders?: boolean;
    workerIdentity?: {
      email?: string | null;
      userId?: string | null;
      deviceId?: string | null;
      authMode: 'oauth' | 'email';
    };
  }
): Promise<Request> => {
  const headers = new Headers(original.headers);
  const targetUrlObj = new URL(targetUrl);
  const originalUrl = new URL(original.url);
  const isBootstrapAuthRequest =
    targetUrlObj.pathname === `${REMOTE_API_PREFIX}/auth` ||
    targetUrlObj.pathname.endsWith('/sessions/auth') ||
    targetUrlObj.pathname === `${REMOTE_API_PREFIX}/sessions`;
  const originalCookieHeader = headers.get('cookie') ?? headers.get('Cookie');
  const originalAcceptHeader = headers.get('accept') ?? headers.get('Accept') ?? '';
  const remoteSessionCookie =
    parseCookieValue(originalCookieHeader, 'aglit_remote_session') ??
    parseCookieValue(originalCookieHeader, 'aglit_remote_session_token');
  const remoteSessionHeader =
    headers.get('x-aglit-remote-session') ?? headers.get('X-Aglit-Remote-Session');
  const remoteSessionHeaderPresent =
    headers.has('x-aglit-remote-session') || headers.has('X-Aglit-Remote-Session');
  const remoteSessionHeaderExplicitlyBlank =
    remoteSessionHeaderPresent && !(remoteSessionHeader && remoteSessionHeader.trim());
  const remoteSessionOverride = options?.remoteSessionOverride?.trim() || null;
  const stripRemoteSessionHeader = options?.stripRemoteSessionHeader === true;

  // Remove sensitive headers so we never leak end-user credentials or cookies
  headers.delete('authorization');
  headers.delete('Authorization');
  headers.delete('x-aglit-authorization');
  headers.delete('cookie');
  headers.delete('Cookie');
  headers.delete('cf-access-authenticated-user-email');
  headers.delete('x-cloudflare-oauth-email');
  headers.delete(PUBLIC_API_REMOTE_AUTH_USER_EMAIL_HEADER);
  headers.delete('x-aglit-user-id');
  headers.delete('x-aglit-user-token');
  headers.delete('x-aglit-auth-mode');
  headers.delete(AGLIT_PROXY_TARGET_HOST_HEADER);
  headers.delete('x-aglit-remote-session');
  headers.delete('X-Aglit-Remote-Session');
  if (!isBootstrapAuthRequest) {
    headers.set(REMOTE_ACCESS_REQUEST_HEADER, '1');
    headers.set('x-aglit-remote-access-source', 'public-api');
  } else {
    headers.delete(REMOTE_ACCESS_REQUEST_HEADER);
    headers.delete('x-aglit-remote-access-source');
  }
  if (isBootstrapAuthRequest) {
    headers.delete('if-none-match');
    headers.delete('If-None-Match');
    headers.delete('if-modified-since');
    headers.delete('If-Modified-Since');
    headers.set('cache-control', 'no-store, no-cache, must-revalidate');
    headers.set('pragma', 'no-cache');
  }

  const safeCookies = filterSafeCookies(originalCookieHeader);
  let forwardedCookies =
    stripRemoteSessionHeader || remoteSessionOverride || remoteSessionHeaderExplicitlyBlank
      ? removeCookiesByName(safeCookies, REMOTE_SESSION_COOKIE_NAMES)
      : safeCookies;
  if (
    originalUrl.pathname.startsWith('/devices/') ||
    isRemoteRuntimeApiPath(originalUrl.pathname)
  ) {
    forwardedCookies = removeCookiesByName(forwardedCookies, new Set([AGENT_ID_COOKIE]));
  }
  const normalizedAccept = originalAcceptHeader.toLowerCase();
  const wantsEventStream = normalizedAccept.includes('text/event-stream');

  const normalizedTargetPathname = normalizeScopedPrefix(targetUrlObj.pathname || '/');
  const isSessionAssetsProxyTarget =
    normalizedTargetPathname === `${REMOTE_API_PREFIX}/session-assets` ||
    normalizedTargetPathname.startsWith(`${REMOTE_API_PREFIX}/session-assets/`);
  const attachesRemoteWorkerIdentity = shouldAttachRemoteWorkerIdentity(targetUrl);
  const suppressUserAuthHeaders =
    options?.suppressUserAuthHeaders === true ||
    (attachesRemoteWorkerIdentity && !isSessionAssetsProxyTarget);
  const workerIdentityEmail =
    options?.workerIdentity?.email?.trim().toLowerCase() ||
    user?.email?.trim().toLowerCase() ||
    null;
  const workerIdentityDeviceId = options?.workerIdentity?.deviceId?.trim() || null;
  const workerIdentityUserToken = suppressUserAuthHeaders
    ? null
    : user?.accessToken?.trim() || null;
  const shouldAttemptModelProxyToken =
    !isBootstrapAuthRequest && Boolean(workerIdentityEmail || workerIdentityDeviceId);
  const modelProxyTokenStartedAt = Date.now();
  const scopedModelProxyToken = shouldAttemptModelProxyToken
    ? await createModelProxyAuthToken({
        secretMaterial: env.AGLIT_REMOTE_WORKER_IDENTITY_PRIVATE_KEY,
        email: workerIdentityEmail,
        deviceId: workerIdentityDeviceId,
        userId: options?.workerIdentity?.userId ?? user?.id ?? null,
      })
    : null;
  const modelProxyTokenCreateMs = shouldAttemptModelProxyToken
    ? elapsedMs(modelProxyTokenStartedAt)
    : 0;
  if (shouldAttemptModelProxyToken || scopedModelProxyToken) {
    infoLog('[RemoteChatProxy] Model proxy token instrumentation', {
      originalPath: originalUrl.pathname,
      targetPath: targetUrlObj.pathname,
      originalIsModelApi: isModelProxyApiPathForInstrumentation(originalUrl.pathname),
      targetIsModelApi: isModelProxyApiPathForInstrumentation(targetUrlObj.pathname),
      targetUrl: urlForLog(targetUrl),
      method: original.method,
      attachesRemoteWorkerIdentity,
      suppressUserAuthHeaders,
      hasWorkerIdentityEmail: Boolean(workerIdentityEmail),
      workerIdentityEmailDomain: emailDomainForLog(workerIdentityEmail),
      hasWorkerIdentityDeviceId: Boolean(workerIdentityDeviceId),
      authMode: options?.workerIdentity?.authMode ?? null,
      tokenAttempted: shouldAttemptModelProxyToken,
      tokenAttached: Boolean(scopedModelProxyToken),
      tokenCreateMs: modelProxyTokenCreateMs,
    });
  }
  if (workerIdentityEmail) {
    headers.set(PUBLIC_API_REMOTE_AUTH_USER_EMAIL_HEADER, workerIdentityEmail);
  } else {
    headers.delete(PUBLIC_API_REMOTE_AUTH_USER_EMAIL_HEADER);
  }
  if (workerIdentityUserToken) {
    headers.set('x-aglit-user-token', workerIdentityUserToken);
  } else {
    headers.delete('x-aglit-user-token');
  }
  if (scopedModelProxyToken) {
    headers.set('x-aglit-model-proxy-token', scopedModelProxyToken);
  } else {
    headers.delete('x-aglit-model-proxy-token');
  }
  if (forwardedCookies) {
    headers.set('Cookie', forwardedCookies);
  }
  // Forward remote session token for user-authenticated remote chat (required for SSE/streams)
  // unless explicitly disabled by caller for device-scoped auth requests.
  const effectiveRemoteSession =
    remoteSessionOverride ||
    (remoteSessionHeaderExplicitlyBlank ? null : remoteSessionHeader) ||
    (remoteSessionHeaderExplicitlyBlank ? null : remoteSessionCookie);
  if (!stripRemoteSessionHeader) {
    if (effectiveRemoteSession) {
      headers.set('x-aglit-remote-session', effectiveRemoteSession);
    }
  }
  if (stripRemoteSessionHeader) {
    // Cross-device switch requests must not forward stale signing/encryption headers.
    headers.delete('x-aglit-request-nonce');
    headers.delete('X-Aglit-Request-Nonce');
    headers.delete('x-aglit-request-signature');
    headers.delete('X-Aglit-Request-Signature');
    headers.delete('x-aglit-encrypted');
    headers.delete('X-Aglit-Encrypted');
  }
  if (wantsEventStream) {
    headers.set('accept', 'text/event-stream');
    headers.set('cache-control', 'no-cache');
    headers.set('pragma', 'no-cache');
    headers.set('accept-encoding', 'identity');
    headers.set('connection', 'keep-alive');
    headers.set('cache-control', 'no-store, no-cache, must-revalidate');
  }
  const preservedForwardedHost =
    original.headers.get('x-original-host') ||
    original.headers.get('x-forwarded-host') ||
    originalUrl.host;
  const effectiveProxyHost = targetUrlObj.host;

  if (!isBootstrapAuthRequest) {
    headers.set(AGLIT_PROXY_TARGET_HOST_HEADER, effectiveProxyHost);
    headers.set('x-forwarded-host', effectiveProxyHost);
    headers.set('x-forwarded-proto', 'https');
    headers.set('x-aglit-original-host', preservedForwardedHost);
  } else {
    headers.delete(AGLIT_PROXY_TARGET_HOST_HEADER);
    headers.delete('x-forwarded-host');
    headers.delete('x-forwarded-proto');
    headers.delete('x-aglit-original-host');
  }
  // Agent ID is resolved from subdomain on the backend - not passed via header for security
  headers.delete('host');
  if (isRemoteDesktopWebRtcCreateTarget(original.method, targetUrlObj.pathname)) {
    try {
      const iceServers = await fetchCloudflareTurnIceServers(env);
      if (iceServers?.length) {
        headers.set(WORKER_WEBRTC_ICE_SERVERS_HEADER, JSON.stringify(iceServers));
        infoLog('[RemoteChatProxy] Attached worker WebRTC ICE servers', {
          targetPathname: targetUrlObj.pathname,
          iceServers: summarizeRemoteWebRtcIceServers(iceServers),
        });
      }
    } catch (error) {
      console.warn('[RemoteChatProxy] Unable to attach worker WebRTC ICE servers:', error);
    }
  }
  if (bodyBuffer !== null) {
    // The request body may be rewritten for auth bootstrap flows. Drop framing
    // headers from the original request so the outbound request reflects the
    // replacement payload instead of the stale body metadata.
    headers.delete('content-length');
    headers.delete('Content-Length');
    headers.delete('transfer-encoding');
    headers.delete('Transfer-Encoding');
  }

  console.log('[RemoteChatProxy] Proxied request auth context', {
    method: original.method.toUpperCase(),
    originalPathname: originalUrl.pathname,
    originalHasSearch: originalUrl.search.length > 0,
    targetPathname: targetUrlObj.pathname,
    targetHasSearch: targetUrlObj.search.length > 0,
    targetOrigin: targetUrlObj.origin,
    isBootstrapAuthRequest,
    wantsEventStream,
    attachesRemoteWorkerIdentity,
    suppressUserAuthHeaders,
    suppressUserAuthHeadersOption: options?.suppressUserAuthHeaders === true,
    hasAuthenticatedUser: Boolean(user),
    authenticatedUserEmail: maskEmailForLog(user?.email),
    authenticatedUserEmailDomain: emailDomainForLog(user?.email),
    workerIdentityEmail: maskEmailForLog(workerIdentityEmail),
    workerIdentityEmailDomain: emailDomainForLog(workerIdentityEmail),
    workerIdentityDeviceId,
    workerIdentityAuthMode: options?.workerIdentity?.authMode ?? null,
    hasWorkerIdentityUserToken: Boolean(workerIdentityUserToken),
    hasScopedModelProxyToken: Boolean(scopedModelProxyToken),
    hasRemoteSessionHeader: Boolean(remoteSessionHeader),
    hasRemoteSessionCookie: Boolean(remoteSessionCookie),
    hasRemoteSessionOverride: Boolean(remoteSessionOverride),
    stripRemoteSessionHeader,
    forwardsRemoteSessionHeader: !stripRemoteSessionHeader && Boolean(effectiveRemoteSession),
    hasForwardedCookies: Boolean(forwardedCookies),
    forwardedHost: effectiveProxyHost,
    preservedForwardedHost,
  });

  const init: RequestInit = {
    method: original.method,
    headers,
    redirect: 'manual',
  };

  // Use pre-buffered body for retry support
  if (bodyBuffer !== null) {
    init.body = bodyBuffer;
  }

  const workerIdentityUserId = '';
  const workerIdentityMode = 'email';

  if (attachesRemoteWorkerIdentity && workerIdentityEmail) {
    const privateKey = await importRemoteWorkerIdentityPrivateKey(env);
    const timestamp = String(Date.now());
    const nonceBytes = new Uint8Array(16);
    crypto.getRandomValues(nonceBytes);
    const nonce = Array.from(nonceBytes)
      .map(byte => byte.toString(16).padStart(2, '0'))
      .join('');
    const bodyHash = await sha256Base64url(serializeTunnelRequestBody(bodyBuffer));
    const identityPath = `${targetUrlObj.pathname}${targetUrlObj.search}`;
    const payload = buildRemoteWorkerIdentityPayload({
      method: original.method,
      path: identityPath,
      email: workerIdentityEmail,
      userId: workerIdentityUserId,
      authMode: workerIdentityMode,
      timestamp,
      nonce,
      bodyHash,
    });
    const signerKeyFingerprint = await computeRemoteWorkerIdentityPublicKeyFingerprint(env);
    console.log('[RemoteChatProxy] Signing remote worker identity request', {
      method: original.method.toUpperCase(),
      path: identityPath,
      email: maskEmailForLog(workerIdentityEmail),
      emailDomain: emailDomainForLog(workerIdentityEmail),
      authMode: workerIdentityMode,
      bodyHash,
      signerKeyFingerprint,
    });
    const signature = await crypto.subtle.sign(
      { name: 'RSASSA-PKCS1-v1_5' },
      privateKey,
      new TextEncoder().encode(payload)
    );
    headers.set('x-aglit-worker-identity-version', REMOTE_WORKER_IDENTITY_VERSION);
    headers.set('x-aglit-worker-identity-algorithm', REMOTE_WORKER_IDENTITY_ALGORITHM);
    headers.set('x-aglit-worker-identity-timestamp', timestamp);
    headers.set('x-aglit-worker-identity-nonce', nonce);
    headers.set('x-aglit-worker-identity-path', identityPath);
    headers.set(
      'x-aglit-worker-identity-signature',
      btoa(String.fromCharCode(...new Uint8Array(signature)))
    );
    const emailIdentityPayload = buildRemoteWorkerEmailIdentityPayload({
      email: workerIdentityEmail,
      timestamp,
      nonce,
    });
    const emailSignature = await crypto.subtle.sign(
      { name: 'RSASSA-PKCS1-v1_5' },
      privateKey,
      new TextEncoder().encode(emailIdentityPayload)
    );
    headers.set('x-aglit-worker-email-version', REMOTE_WORKER_IDENTITY_VERSION);
    headers.set('x-aglit-worker-email-algorithm', REMOTE_WORKER_IDENTITY_ALGORITHM);
    headers.set('x-aglit-worker-email-timestamp', timestamp);
    headers.set('x-aglit-worker-email-nonce', nonce);
    headers.set(
      'x-aglit-worker-email-signature',
      btoa(String.fromCharCode(...new Uint8Array(emailSignature)))
    );
  }

  return new Request(targetUrlObj.toString(), init);
};

const escapeForScript = (value: string): string =>
  value
    .replace(/\\/g, '\\\\')
    .replace(/`/g, '\\x60')
    .replace(/</g, '\\x3C')
    .replace(/>/g, '\\x3E')
    .replace(/'/g, '\\x27');

const injectRemoteUserBootstrap = (
  html: string,
  user: AuthenticatedUser | null,
  options: { nonce?: string } = {}
): string => {
  const applyNonce = (output: string) =>
    options.nonce ? addNonceToInlineScripts(output, options.nonce) : output;

  if (!user?.accessToken) {
    return applyNonce(html);
  }

  const token = escapeForScript(user.accessToken);
  const email = escapeForScript(user.email);
  const tokenMeta = `\n<meta name="aglit-remote-user-token" content="${escapeHtml(user.accessToken)}">`;
  const emailMeta = `\n<meta name="aglit-remote-user-email" content="${escapeHtml(user.email)}">`;
  const nonceAttr = options.nonce ? ` nonce="${options.nonce}"` : '';
  const script =
    `\n<script${nonceAttr} id="aglit-remote-user-bootstrap">` +
    `window.__AGLIT_REMOTE_USER_TOKEN__ = '${token}';` +
    `window.__AGLIT_REMOTE_USER_EMAIL__ = '${email}';` +
    `</script>`;
  const injection = `${tokenMeta}${emailMeta}${script}`;

  const headTagRegex = /<head([^>]*)>/i;
  if (headTagRegex.test(html)) {
    const withInjection = html.replace(headTagRegex, (_, attrs) => `<head${attrs}>${injection}`);
    return applyNonce(withInjection);
  }

  return applyNonce(`${injection}${html}`);
};

const serveRemoteAccessPageEntry = async (
  c: HonoRequestContext,
  options: {
    isScopedAccessRoute: boolean;
    agentId: string | null;
    deviceId: string | null;
    workspaceId?: string | null;
    vanitySubdomain?: string | null;
    authenticatedUser: AuthenticatedUser | null;
    nonce: string;
    url: URL;
  }
): Promise<Response> => {
  const {
    isScopedAccessRoute,
    agentId,
    deviceId,
    workspaceId: routeWorkspaceId,
    vanitySubdomain: resolvedVanitySubdomain,
    authenticatedUser,
    nonce,
    url,
  } = options;
  const env = getRemoteEnv(c);
  const clientHint = url.searchParams.get('client')?.trim().toLowerCase() || null;
  const isMobileClientHint = clientHint === 'mobile';

  const devOrigins = parseAllowedOrigins(env);
  const isDev = hasDevOrigins(devOrigins);
  const isLocalDevRequest = isLocalDevRemoteSurfaceRequest(c.req.raw, env);
  // Local remote surfaces should use Vite so scoped /devices/... pages HMR like
  // the rest of the desktop UI. Mobile keeps same-origin proxied module URLs so
  // the WebView does not need to reach the raw Vite loopback host directly.
  const allowViteDev = isDev && (isLocalDevHostname(url.hostname) || isLocalDevRequest);
  infoLog('[RemoteChatProxy] Rendering remote page shell', {
    pathname: url.pathname,
    hostname: url.hostname,
    clientHint,
    isMobileClientHint,
    isDev,
    allowViteDev,
  });
  const baseHtml = await loadStaticChatTemplate(env, {
    allowViteDev,
    useAbsoluteViteDevUrls: allowViteDev && !isMobileClientHint,
  });
  const basePath = REMOTE_ACCESS_PAGE_PREFIX;
  const apiPath = REMOTE_API_PREFIX;

  // In local dev, remote runtime API calls must target the public API worker
  // origin directly so signed worker identity/auth is preserved end-to-end.
  const normalizedRequestHostname = url.hostname.trim().toLowerCase();
  const isVanityWorkspaceHost =
    Boolean(trimOptionalString(resolvedVanitySubdomain)) ||
    (!isBrowserHostedAppHostname(normalizedRequestHostname) &&
      (normalizedRequestHostname.endsWith('.aglit.ai') ||
        normalizedRequestHostname.endsWith('.localhost')));
  const localPublicApiHostname = isLoopbackHostname(normalizedRequestHostname)
    ? normalizedRequestHostname
    : 'localhost';
  const apiBaseUrl = isDev
    ? `${getLocalPublicApiOrigin(localPublicApiHostname)}${apiPath}`
    : url.origin.replace(/\/$/, '') + apiPath;
  const vanitySubdomain =
    trimOptionalString(resolvedVanitySubdomain) ||
    (isVanityWorkspaceHost ? url.hostname.trim().split('.')[0] : null);
  const workspaceId =
    trimOptionalString(routeWorkspaceId) || trimOptionalString(url.searchParams.get('workspaceId'));
  const builtinWorkspaceBootstrap =
    isScopedAccessRoute && workspaceId
      ? resolveBuiltinPublicWorkspaceBootstrap({
          workspaceId,
          vanitySubdomain,
          requestOrigin: url.origin,
        })
      : { accessPatch: null, isDemoComputer: false };
  const absoluteBrandingOrigin = isVanityWorkspaceHost ? url.origin.replace(/\/$/, '') : null;
  let publishedWorkspaceAccessPayload = materializeWorkspaceAccessPayloadForPublicRequest(
    isScopedAccessRoute && workspaceId
      ? buildRequestScopedWorkspaceAccessPayload({
          workspaceId,
          deviceId,
          vanitySubdomain,
          absoluteBrandingOrigin,
          requestOrigin: url.origin,
        })
      : null,
    workspaceId,
    deviceId,
    {
      absoluteBrandingOrigin,
      vanitySubdomain,
    }
  );
  if (isScopedAccessRoute && workspaceId && authenticatedUser) {
    const scopedDeviceRecord = deviceId
      ? await loadGlobalDeviceRegistrationByDeviceId(getRemoteEnv(c), deviceId)
      : await loadPreferredScopedWorkspaceDevice(getRemoteEnv(c), workspaceId);
    const managedWorkspaceAccessPatch = resolveManagedWorkspaceAccessPatch(
      scopedDeviceRecord,
      workspaceId
    );
    if (managedWorkspaceAccessPatch) {
      publishedWorkspaceAccessPayload = {
        ...(publishedWorkspaceAccessPayload ?? {}),
        ...managedWorkspaceAccessPatch,
      };
    }
  }
  const exposeScopedIds = Boolean(authenticatedUser);
  const publicLoginHint =
    !exposeScopedIds && isVanityWorkspaceHost
      ? buildVanityPublicLoginHintPayload(vanitySubdomain)
      : null;
  const workspaceBrandLabel = exposeScopedIds
    ? trimOptionalString(publishedWorkspaceAccessPayload?.displayName) ||
      trimOptionalString(publishedWorkspaceAccessPayload?.companyName) ||
      trimOptionalString(publishedWorkspaceAccessPayload?.organizationName) ||
      trimOptionalString(publishedWorkspaceAccessPayload?.teamName) ||
      trimOptionalString(publishedWorkspaceAccessPayload?.slug)
    : null;
  const workspaceDocumentTitle = workspaceBrandLabel
    ? `${workspaceBrandLabel} Workspace`
    : 'Aglit AI';
  let remoteBootstrap: PublicRemoteBootstrapPayload | null = null;
  if (isScopedAccessRoute && workspaceId && exposeScopedIds) {
    const requestedDeviceId = normalizeRequestedRemoteDeviceId(trimOptionalString(deviceId));
    const deterministicRequestedDevice = requestedDeviceId
      ? buildDeterministicDeviceRegistration(
          getRemoteEnv(c),
          requestedDeviceId,
          resolveDeterministicDeviceOverrides(requestedDeviceId)
        )
      : null;
    let availableWorkspaceDevices: DeviceRegistration[] = deterministicRequestedDevice
      ? [deterministicRequestedDevice]
      : [];
    if (!deterministicRequestedDevice) {
      try {
        availableWorkspaceDevices = await listAvailablePublishedWorkspaceDevices(
          getRemoteEnv(c),
          workspaceId
        );
      } catch (error) {
        console.warn(
          '[RemoteChatProxy] Failed to list published workspace devices for page entry',
          {
            workspaceId,
            deviceId,
            error: error instanceof Error ? error.message : String(error),
          }
        );
        availableWorkspaceDevices = [];
      }
    }
    const orderedWorkspaceDevices = orderDevicesByHealthAndRecency(availableWorkspaceDevices);
    const requestedDevice =
      requestedDeviceId && orderedWorkspaceDevices.length > 0
        ? orderedWorkspaceDevices.find(device =>
            remoteDeviceIdsMatch(device.deviceId, requestedDeviceId)
          )
        : undefined;
    const selectedDevice =
      requestedDeviceId !== null
        ? (requestedDevice ?? null)
        : selectPrimaryDevice(orderedWorkspaceDevices);
    const authModeHint = 'email';
    remoteBootstrap = buildPublicRemoteBootstrapPayload({
      requestedDeviceId,
      selectedDevice,
      devices: orderedWorkspaceDevices,
      authModeHint,
    });
  }

  // Don't prefetch agent metadata - let the frontend fetch with proper signing
  const agentData: any = null;
  let chatConfig: any = null;
  const activeSessionId = url.searchParams.get('sessionId');
  if (activeSessionId) {
    if (chatConfig && typeof chatConfig === 'object') {
      chatConfig = { ...chatConfig, activeSessionId };
    } else {
      chatConfig = { activeSessionId };
    }
  }

  const bootstrapStyle = `
    <style id="remote-chat-bootstrap-style">
      html, body {
        background-color: #fbfbfc;
        color: #171717;
        color-scheme: light;
      }
    </style>`;

  const chatModeForBootstrap = isScopedAccessRoute ? 'workspace' : 'user';
  const disableAnalyticsForMobileEmbed =
    url.searchParams.get('client') === 'mobile' ||
    url.searchParams.has('_mobileSurface') ||
    url.searchParams.get('mobile') === '1';
  const analyticsDisabledForHtml = isDev || disableAnalyticsForMobileEmbed;
  const bootstrapWorkspaceId = exposeScopedIds ? (workspaceId ?? null) : null;
  const bootstrapDeviceId = exposeScopedIds
    ? (remoteBootstrap?.selectedDeviceId ?? deviceId)
    : null;
  const remoteRuntimeBootstrap = {
    enabled: true,
    scope: chatModeForBootstrap,
    chatMode: chatModeForBootstrap,
    workspaceId: bootstrapWorkspaceId,
    pageBasePath: basePath,
    apiBasePath: apiPath,
    authReady:
      exposeScopedIds &&
      remoteBootstrap !== null &&
      remoteBootstrap.requiresEmail !== true &&
      remoteBootstrap.requiresApiKey !== true &&
      remoteBootstrap.requiresTwoFactor !== true,
  };
  // Keep remote-access routes on the workspace client mode. Local desktop already
  // bootstraps this way, and using "public" here sends workspace pages down
  // the wrong frontend auth/runtime branches.
  const authenticatedBootstrapScript = `
    <script nonce="${nonce}">
      window.__AGLIT_DISABLE_CLOUDFLARE_ANALYTICS__ = ${safeJson(analyticsDisabledForHtml)};
      window.__AGLIT_DISABLE_GOOGLE_ANALYTICS__ = ${safeJson(analyticsDisabledForHtml)};
      window.__AGLIT_REMOTE_BOOTSTRAP__ = ${safeJson(remoteBootstrap)};
      window.__AGLIT_REMOTE_DEVICE_ID__ = ${safeJson(bootstrapDeviceId)};
      window.__REMOTE_CHAT_BASE_PATH__ = ${safeJson(basePath)};
      window.__REMOTE_CHAT_API_BASE_PATH__ = ${safeJson(apiPath)};
      window.__API_BASE_URL__ = ${safeJson(apiBaseUrl)};
      window.__REMOTE_RUNTIME__ = ${safeJson(remoteRuntimeBootstrap)};
      window.__AGENT_CONFIG__ = ${safeJson(agentData)};
      window.__PUBLIC_CHAT_CONFIG__ = ${safeJson(chatConfig)};
      window.__AGLIT_DEMO_COMPUTER__ = ${safeJson(builtinWorkspaceBootstrap.isDemoComputer === true)};
      (function() {
        var title = ${safeJson(workspaceDocumentTitle)};
        var iconHref = '/favicon.png';
        var applyBranding = function() {
          try {
            if (title) {
              document.title = title;
            }
            var appleIconHref = iconHref;
            var iconMimeType = 'image/png';
            var ensureLink = function(rel) {
              var link = document.querySelector('link[rel="' + rel + '"]');
              if (!link) {
                link = document.createElement('link');
                link.setAttribute('rel', rel);
                document.head.appendChild(link);
              }
              return link;
            };
            var iconLink = ensureLink('icon');
            iconLink.setAttribute('href', iconHref);
            if (iconMimeType) {
              iconLink.setAttribute('type', iconMimeType);
            }
            var shortcutIcon = ensureLink('shortcut icon');
            shortcutIcon.setAttribute('href', iconHref);
            if (iconMimeType) {
              shortcutIcon.setAttribute('type', iconMimeType);
            }
            ensureLink('apple-touch-icon').setAttribute('href', appleIconHref);
          } catch (_error) {
            // Ignore branding application failures.
          }
        };
        applyBranding();
        window.setTimeout(applyBranding, 0);
        window.setTimeout(applyBranding, 500);
        window.setTimeout(applyBranding, 2000);
      })();
      (function() {
        var rewriteLoginCopy = function(root) {
          if (!root || !root.querySelectorAll) {
            return;
          }
          var oldPrompt =
            'Use an allowed email to access this device. We will send a one-time verification code.';
          var newPrompt =
            'Use your workplace email to access this workspace. We will send a one-time verification code.';
          var oldValidation = 'Use an allowed email to access this device.';
          var newValidation = 'Use your workplace email to access this workspace.';
          root.querySelectorAll('p, div, span').forEach(function(node) {
            var text = typeof node.textContent === 'string' ? node.textContent.trim() : '';
            if (text === oldPrompt) {
              node.textContent = newPrompt;
            } else if (text === oldValidation) {
              node.textContent = newValidation;
            }
          });
        };

        rewriteLoginCopy(document);
        document.addEventListener('DOMContentLoaded', function() {
          rewriteLoginCopy(document);
        }, { once: true });
        var observer = new MutationObserver(function() {
          rewriteLoginCopy(document);
        });
        observer.observe(document.documentElement, { childList: true, subtree: true });
      })();
    </script>`;
  const unauthenticatedBootstrapScript = `
    <script nonce="${nonce}">
      window.__AGLIT_DISABLE_CLOUDFLARE_ANALYTICS__ = ${safeJson(analyticsDisabledForHtml)};
      window.__AGLIT_DISABLE_GOOGLE_ANALYTICS__ = ${safeJson(analyticsDisabledForHtml)};
      window.__AGLIT_PUBLIC_LOGIN_HINT__ = ${safeJson(publicLoginHint)};
      (function() {
        var workspaceColorThemesEnabled = ${safeJson(WORKSPACE_COLOR_THEMES_ENABLED)};
        if (!workspaceColorThemesEnabled) {
          return;
        }
        var hint = window.__AGLIT_PUBLIC_LOGIN_HINT__ || {};
        var colors =
          hint &&
          hint.websiteBranding &&
          hint.websiteBranding.brandColors &&
          typeof hint.websiteBranding.brandColors === 'object'
            ? hint.websiteBranding.brandColors
            : null;
        if (!colors || !document.documentElement || !document.documentElement.style) {
          return;
        }
        Object.keys(colors).forEach(function(key) {
          var value = colors[key];
          if (typeof value === 'string' && value.trim()) {
            document.documentElement.style.setProperty('--aglit-brand-' + key, value.trim());
          }
        });
      })();
    </script>`;
  const bootstrapScript = exposeScopedIds
    ? authenticatedBootstrapScript
    : unauthenticatedBootstrapScript;
  const surfaceMetaTag = `<meta name="aglit-app-surface" content="remote">`;
  const agentMetaTag =
    exposeScopedIds && agentId
      ? `<meta name="aglit-remote-agent-id" content="${escapeHtml(agentId)}">`
      : '';
  const deviceMetaTag = deviceId
    ? exposeScopedIds
      ? `<meta name="aglit-remote-device-id" content="${escapeHtml(deviceId)}">`
      : ''
    : '';

  let html = baseHtml;
  html = rewriteAssetUrls(html, agentId, basePath);
  html = rewriteInternalApiUrls(html, basePath, apiPath, agentId);
  html = rewriteApiBaseBootstrap(html, apiBaseUrl, apiPath);
  html = html.replace(
    /<title>[^<]*<\/title>/i,
    `<title>${escapeHtml(workspaceDocumentTitle)}</title>`
  );
  {
    const faviconHref = '/favicon.png';
    const faviconType = 'image/png';
    html = html.replace(
      /<link rel="icon"[^>]*href="[^"]*"[^>]*>/i,
      `<link rel="icon" type="${faviconType}" href="${escapeHtml(faviconHref)}" />`
    );
    if (/<link rel="shortcut icon"[^>]*href="[^"]*"[^>]*>/i.test(html)) {
      html = html.replace(
        /<link rel="shortcut icon"[^>]*href="[^"]*"[^>]*>/i,
        `<link rel="shortcut icon" type="${faviconType}" href="${escapeHtml(faviconHref)}" />`
      );
    } else {
      html = html.replace(
        /<link rel="icon"[^>]*href="[^"]*"[^>]*>/i,
        `<link rel="icon" type="${faviconType}" href="${escapeHtml(faviconHref)}" />\n<link rel="shortcut icon" type="${faviconType}" href="${escapeHtml(faviconHref)}" />`
      );
    }
    html = /<link rel="apple-touch-icon"[^>]*href="[^"]*"[^>]*>/i.test(html)
      ? html.replace(
          /<link rel="apple-touch-icon"[^>]*href="[^"]*"[^>]*>/i,
          `<link rel="apple-touch-icon" href="${escapeHtml(faviconHref)}" />`
        )
      : html.replace(
          /<\/head>/i,
          `<link rel="apple-touch-icon" href="${escapeHtml(faviconHref)}" />\n</head>`
        );
  }
  const headInjection = `${surfaceMetaTag}\n${agentMetaTag}\n${deviceMetaTag}\n${bootstrapStyle}\n${bootstrapScript}`;
  if (/<head[^>]*>/i.test(html)) {
    html = html.replace(/(<head[^>]*>)/i, `$1${headInjection}`);
  } else {
    html = `${headInjection}\n${html}`;
  }

  html = injectRemoteUserBootstrap(html, authenticatedUser, { nonce });

  const headers = new Headers({ 'Content-Type': 'text/html; charset=UTF-8' });
  // Remote-access pages should always be fresh so clients pick up the newest asset hashes.
  headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
  headers.set('Pragma', 'no-cache');
  headers.set('Expires', '0');
  const allowedOrigins = parseAllowedOrigins(env);
  applySecurityHeaders(headers, nonce, allowedOrigins);
  if (isScopedAccessRoute) {
    clearAgentContextCookie(headers, hasDevOrigins(allowedOrigins));
  } else {
    setAgentContextCookie(headers, agentId, hasDevOrigins(allowedOrigins));
  }
  setDeviceContextCookie(headers, exposeScopedIds ? deviceId : null, hasDevOrigins(allowedOrigins));

  return new Response(html, { status: 200, headers });
};

const handleWorkspaceBrandingLogoRequest = async (c: HonoRequestContext): Promise<Response> => {
  const env = getRemoteEnv(c);
  const url = new URL(c.req.url);
  const workspaceId = url.searchParams.get('workspaceId')?.trim() || '';
  const requestedDeviceId = url.searchParams.get('deviceId')?.trim() || '';
  const requestHostname = url.hostname.trim().toLowerCase();
  const vanitySubdomain =
    requestHostname !== 'app.aglit.ai' && requestHostname.endsWith('.aglit.ai')
      ? requestHostname.split('.')[0] || null
      : null;

  const respondWithDefaultLogo = async (): Promise<Response> => {
    const fallbackResponse = await fetchStaticAsset(
      env,
      'assets/company-assets/aglit/company-logo.png',
      c.req.method
    );
    if (fallbackResponse?.ok) {
      const headers = new Headers(fallbackResponse.headers);
      headers.set('Cache-Control', WORKSPACE_BRANDING_CACHE_CONTROL);
      headers.set('X-Robots-Tag', 'noindex');
      return new Response(c.req.method.toUpperCase() === 'HEAD' ? null : fallbackResponse.body, {
        status: fallbackResponse.status,
        statusText: fallbackResponse.statusText,
        headers,
      });
    }
    const headers = new Headers({
      Location: '/remote-access/assets/company-assets/aglit/company-logo.png',
      'Cache-Control': WORKSPACE_BRANDING_CACHE_CONTROL,
      'X-Robots-Tag': 'noindex',
    });
    return new Response(null, { status: 302, headers });
  };

  const respondWithLogoUrl = async (logoUrl: string): Promise<Response> => {
    const logoFetchUrl = (() => {
      try {
        const parsed = new URL(logoUrl);
        if (parsed.pathname === WORKSPACE_BRANDING_LOGO_PATH) {
          return null;
        }
        if (parsed.origin === url.origin) {
          return `${getAppBaseUrl(env).replace(/\/$/, '')}${parsed.pathname}${parsed.search}`;
        }
      } catch {
        return `${getAppBaseUrl(env).replace(/\/$/, '')}/${logoUrl.replace(/^\/+/, '')}`;
      }
      return logoUrl;
    })();
    try {
      if (!logoFetchUrl) {
        throw new Error('skip_recursive_workspace_branding_logo_fetch');
      }
      const builtinResponse = await fetch(logoFetchUrl, {
        headers: {
          Accept: 'image/*,*/*;q=0.8',
        },
        cf: {
          cacheEverything: true,
          cacheTtl: 60 * 60 * 24,
        },
      });
      const contentType = (builtinResponse.headers.get('content-type') || '').toLowerCase();
      if (builtinResponse.ok && contentType.startsWith('image/')) {
        const headers = new Headers();
        headers.set('Content-Type', builtinResponse.headers.get('content-type') || 'image/png');
        headers.set('Cache-Control', WORKSPACE_BRANDING_CACHE_CONTROL);
        headers.set('X-Robots-Tag', 'noindex');
        return new Response(builtinResponse.body, {
          status: 200,
          headers,
        });
      }
    } catch (error) {
      console.warn('[RemoteChatProxy] Failed to fetch builtin workspace logo asset', {
        workspaceId,
        logoUrl,
        logoFetchUrl,
        error,
      });
    }
    return respondWithDefaultLogo();
  };

  if (!workspaceId) {
    const vanityCompany = resolveBuiltinCompanyBySubdomain(vanitySubdomain);
    const vanityLogoUrl = normalizeCompanyAssetLogoUrl(vanityCompany?.companyLogoUrl);
    return vanityLogoUrl ? respondWithLogoUrl(vanityLogoUrl) : respondWithDefaultLogo();
  }

  const effectiveWorkspaceId = workspaceId;

  const builtinWorkspace = resolveBuiltinPublicWorkspaceBootstrap({
    workspaceId: effectiveWorkspaceId,
    vanitySubdomain,
    requestOrigin: url.origin,
  }).accessPatch;
  const builtinCompany =
    vanitySubdomain && vanitySubdomain !== 'app'
      ? resolveBuiltinCompanyBySubdomain(vanitySubdomain)
      : null;
  const builtinLogoUrl =
    trimOptionalString(builtinCompany?.companyLogoUrl) ??
    trimOptionalString(builtinWorkspace?.companyLogoUrl);
  if (builtinLogoUrl) {
    return respondWithLogoUrl(builtinLogoUrl);
  }

  const effectiveDeviceId =
    requestedDeviceId ||
    (await loadPreferredScopedWorkspaceDevice(env, effectiveWorkspaceId))?.deviceId?.trim() ||
    (await loadPreferredGlobalSharedDevice(env))?.deviceId?.trim() ||
    '';

  if (!effectiveDeviceId) {
    return c.json({ error: 'deviceId is required' }, 400);
  }

  let upstream: Response;
  const iconUrl = new URL(
    `${getAppBaseUrl(env).replace(/\/$/, '')}${buildDirectWorkspaceIconUrl(
      effectiveWorkspaceId,
      effectiveDeviceId
    )}`
  );
  try {
    upstream = await fetch(iconUrl.toString(), {
      headers: {
        Accept: 'image/*,*/*;q=0.8',
      },
      cf: {
        cacheEverything: true,
        cacheTtl: 60 * 60 * 24,
      },
    });
  } catch (error) {
    console.warn('[RemoteChatProxy] Failed to fetch workspace icon via device route', {
      workspaceId: effectiveWorkspaceId,
      deviceId: effectiveDeviceId,
      iconUrl: iconUrl.toString(),
      error,
    });
    return respondWithDefaultLogo();
  }

  if (!upstream.ok) {
    return respondWithDefaultLogo();
  }

  const headers = new Headers();
  const contentType = upstream.headers.get('content-type') || 'image/png';
  headers.set('Content-Type', contentType);
  headers.set('Cache-Control', WORKSPACE_BRANDING_CACHE_CONTROL);
  headers.set('X-Robots-Tag', 'noindex');
  const etag = upstream.headers.get('etag');
  if (etag) {
    headers.set('ETag', etag);
  }
  const lastModified = upstream.headers.get('last-modified');
  if (lastModified) {
    headers.set('Last-Modified', lastModified);
  }

  return new Response(upstream.body, {
    status: 200,
    headers,
  });
};

const handleChatRequest = async (c: HonoRequestContext) => {
  const nonce = generateNonce();
  const url = new URL(c.req.url);
  const env = getRemoteEnv(c);
  const requestHostname = url.hostname.trim().toLowerCase();
  const isLocalDevRequestHost = isLocalDevRemoteSurfaceRequest(c.req.raw, env);
  const resolvedVanitySubdomain =
    readInternalResolutionHeader(c, 'x-aglit-vanity-subdomain') ||
    (requestHostname !== 'app.aglit.ai' && requestHostname.endsWith('.aglit.ai')
      ? requestHostname.split('.')[0] || null
      : null);
  const resolvedWorkspaceIdFromHeader = readInternalResolutionHeader(
    c,
    'x-aglit-resolved-workspace-id'
  );
  const resolvedDeviceIdFromHeader = normalizeRequestedRemoteDeviceId(
    readInternalResolutionHeader(c, 'x-aglit-resolved-device-id')
  );
  const rawPathname = url.pathname;
  const earlyNormalizedPathname = normalizeScopedPrefix(rawPathname || '/');
  const isPrimaryAppRootRequest =
    requestHostname === 'app.aglit.ai' && earlyNormalizedPathname === '/';
  const isPrimaryAppUnscopedRemoteAccessPageRequest =
    requestHostname === 'app.aglit.ai' &&
    (earlyNormalizedPathname === '/' ||
      earlyNormalizedPathname === REMOTE_ACCESS_PAGE_PREFIX ||
      earlyNormalizedPathname === `${REMOTE_ACCESS_PAGE_PREFIX}/`);
  const earlyAllowViteDev =
    url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '::1';
  const respondWithMissingRemoteAsset = (): Response => {
    const headers = new Headers({
      'Content-Type': 'text/plain; charset=UTF-8',
      'Cache-Control': 'no-store',
    });
    const allowedOrigins = parseAllowedOrigins(env);
    applySecurityHeaders(headers, nonce, allowedOrigins);
    return new Response('Remote access asset not found', { status: 404, headers });
  };
  if (
    earlyNormalizedPathname.startsWith(`${REMOTE_ACCESS_PAGE_PREFIX}/assets/`) ||
    earlyNormalizedPathname.startsWith(`${REMOTE_ACCESS_PAGE_PREFIX}/icons/`) ||
    earlyNormalizedPathname.startsWith('/devices/assets/') ||
    earlyNormalizedPathname.startsWith('/devices/icons/')
  ) {
    const scopePrefix =
      earlyNormalizedPathname.startsWith('/devices/assets/') ||
      earlyNormalizedPathname.startsWith('/devices/icons/')
        ? '/devices'
        : REMOTE_ACCESS_PAGE_PREFIX;
    const restrictToAssetsDirectory =
      earlyNormalizedPathname.startsWith(`${REMOTE_ACCESS_PAGE_PREFIX}/assets/`) ||
      earlyNormalizedPathname.startsWith('/devices/assets/');
    const assetResponse = await tryServeScopedAssetRequest(
      env,
      scopePrefix,
      earlyNormalizedPathname,
      c.req.method,
      nonce,
      { restrictToAssetsDirectory, allowViteDev: earlyAllowViteDev }
    );
    return assetResponse ?? respondWithMissingRemoteAsset();
  }
  const canonicalPathname = isPrimaryAppRootRequest
    ? REMOTE_ACCESS_PAGE_PREFIX
    : canonicalizeRemoteAccessPath(rawPathname);
  if (canonicalPathname === REMOTE_ACCESS_LEGACY_CHAT_AUTH_PATH) {
    return c.json(
      {
        error: 'route_gone',
        message: 'Use /remote-access/api/auth for remote access authentication.',
      },
      410
    );
  }
  if (canonicalPathname !== rawPathname && SAFE_HTTP_METHODS.has(c.req.method.toUpperCase())) {
    const redirectUrl = new URL(url.toString());
    redirectUrl.pathname = canonicalPathname;
    return Response.redirect(redirectUrl.toString(), 302);
  }
  const isAuthRequest = canonicalPathname === REMOTE_ACCESS_AUTH_PATH;
  const pageEntryMatch = matchRemoteBrowserRoute(canonicalPathname);

  url.pathname = canonicalPathname;

  const allowViteDev = isLocalDevHostname(url.hostname);

  const agentIdFromQuery = url.searchParams.get('agentId')?.trim() || null;
  const cookieHeader = c.req.header('cookie') ?? c.req.header('Cookie');
  const deviceIdFromCookie = parseCookieValue(cookieHeader, DEVICE_ID_COOKIE)?.trim() || null;
  const remoteSessionFromCookie =
    parseCookieValue(cookieHeader, 'aglit_remote_session') ??
    parseCookieValue(cookieHeader, 'aglit_remote_session_token');
  const remoteSessionFromHeader =
    c.req.header('x-aglit-remote-session') ?? c.req.header('X-Aglit-Remote-Session');
  const remoteSessionToken =
    (remoteSessionFromHeader && remoteSessionFromHeader.trim()) ||
    (remoteSessionFromCookie && remoteSessionFromCookie.trim()) ||
    null;
  const hasRemoteSession = Boolean(remoteSessionToken);
  const compositeAgentId = agentIdFromQuery;
  const { deviceId: targetDeviceIdFromAgent } = compositeAgentId
    ? parseCompositeAgentId(compositeAgentId)
    : { deviceId: undefined };
  const requestedDeviceIdFromComposite =
    typeof targetDeviceIdFromAgent === 'string' && targetDeviceIdFromAgent.trim().length > 0
      ? targetDeviceIdFromAgent.trim()
      : null;
  const requestedDeviceIdFromQuery = normalizeRequestedRemoteDeviceId(
    url.searchParams.get('deviceId')
  );
  const requestedDeviceIdFromPageEntry = normalizeRequestedRemoteDeviceId(
    (pageEntryMatch?.params as { deviceId?: string } | undefined)?.deviceId
  );
  const requestedWorkspaceIdFromPageEntry = trimOptionalString(
    (pageEntryMatch?.params as { workspaceId?: string } | undefined)?.workspaceId
  );
  const isLocalRootRemotePage =
    allowViteDev &&
    pageEntryMatch !== null &&
    !requestedDeviceIdFromPageEntry &&
    !requestedWorkspaceIdFromPageEntry &&
    !requestedDeviceIdFromQuery;
  if (
    requestedDeviceIdFromQuery &&
    !url.pathname.startsWith('/devices/') &&
    !isRemoteRuntimeApiPath(url.pathname)
  ) {
    url.searchParams.delete('deviceId');
  }
  // Device routing precedence:
  // 1) explicit ?deviceId=...
  // 2) composite agentId@deviceId
  // 3) sticky device cookie
  // This keeps first-time auth challenges pinned to the user-selected device.
  let requestedDeviceId =
    requestedDeviceIdFromQuery ||
    requestedDeviceIdFromPageEntry ||
    normalizeRequestedRemoteDeviceId(requestedDeviceIdFromComposite) ||
    resolvedDeviceIdFromHeader ||
    (isLocalRootRemotePage ? null : normalizeRequestedRemoteDeviceId(deviceIdFromCookie)) ||
    null;
  const requestedDeviceSource = requestedDeviceIdFromQuery
    ? 'query'
    : requestedDeviceIdFromPageEntry
      ? 'query'
      : requestedDeviceIdFromComposite
        ? 'agent'
        : !resolvedDeviceIdFromHeader && requestedDeviceId
          ? 'cookie'
          : null;
  const requestedDeviceIsExplicit =
    requestedDeviceSource === 'query' || requestedDeviceSource === 'agent';

  const agentId = compositeAgentId;
  const requestOrigin = c.req.header('Origin');

  const normalizedPathname = normalizeScopedPrefix(url.pathname || '/');
  const pageEntryPreservedAssetPath = normalizedPathname.startsWith(`${REMOTE_ACCESS_PAGE_PREFIX}/`)
    ? normalizedPathname.slice(REMOTE_ACCESS_PAGE_PREFIX.length)
    : null;
  if (
    pageEntryPreservedAssetPath &&
    (PRESERVED_ROOT_ASSET_PATHS.has(pageEntryPreservedAssetPath) ||
      PRESERVED_ROOT_ASSET_PATH_PREFIXES.some(prefix =>
        pageEntryPreservedAssetPath.startsWith(prefix)
      ))
  ) {
    const preservedPageAssetResponse = await fetchStaticAsset(
      env,
      pageEntryPreservedAssetPath,
      c.req.method,
      { allowViteDev }
    );
    if (preservedPageAssetResponse) {
      const headers = new Headers(preservedPageAssetResponse.headers);
      const allowedOrigins = parseAllowedOrigins(env);
      applySecurityHeaders(headers, nonce, allowedOrigins);
      return new Response(
        c.req.method.toUpperCase() === 'HEAD' ? null : preservedPageAssetResponse.body,
        {
          status: preservedPageAssetResponse.status,
          statusText: preservedPageAssetResponse.statusText,
          headers,
        }
      );
    }
  }
  if (normalizedPathname.startsWith(`${REMOTE_ACCESS_PAGE_PREFIX}/assets/`)) {
    const pageAssetResponse = await tryServeScopedAssetRequest(
      env,
      REMOTE_ACCESS_PAGE_PREFIX,
      normalizedPathname,
      c.req.method,
      nonce,
      { restrictToAssetsDirectory: true, allowViteDev }
    );
    if (pageAssetResponse) {
      return pageAssetResponse;
    }
    return respondWithMissingRemoteAsset();
  }
  if (normalizedPathname.startsWith(`${REMOTE_ACCESS_PAGE_PREFIX}/icons/`)) {
    const pageIconResponse = await tryServeScopedAssetRequest(
      env,
      REMOTE_ACCESS_PAGE_PREFIX,
      normalizedPathname,
      c.req.method,
      nonce,
      { allowViteDev }
    );
    if (pageIconResponse) {
      return pageIconResponse;
    }
    return respondWithMissingRemoteAsset();
  }
  if (normalizedPathname.startsWith('/devices/assets/')) {
    const devicePageAssetResponse = await tryServeScopedAssetRequest(
      env,
      '/devices',
      normalizedPathname,
      c.req.method,
      nonce,
      { restrictToAssetsDirectory: true, allowViteDev }
    );
    if (devicePageAssetResponse) {
      return devicePageAssetResponse;
    }
    return respondWithMissingRemoteAsset();
  }
  if (normalizedPathname.startsWith('/devices/icons/')) {
    const devicePageIconResponse = await tryServeScopedAssetRequest(
      env,
      '/devices',
      normalizedPathname,
      c.req.method,
      nonce,
      { allowViteDev }
    );
    if (devicePageIconResponse) {
      return devicePageIconResponse;
    }
    return respondWithMissingRemoteAsset();
  }
  if (PRESERVED_ROOT_ASSET_PATH_PREFIXES.some(prefix => normalizedPathname.startsWith(prefix))) {
    const preservedRootAssetResponse = await fetchStaticAsset(
      env,
      normalizedPathname,
      c.req.method,
      { allowViteDev }
    );
    if (preservedRootAssetResponse) {
      const headers = new Headers(preservedRootAssetResponse.headers);
      const allowedOrigins = parseAllowedOrigins(env);
      applySecurityHeaders(headers, nonce, allowedOrigins);
      return new Response(
        c.req.method.toUpperCase() === 'HEAD' ? null : preservedRootAssetResponse.body,
        {
          status: preservedRootAssetResponse.status,
          statusText: preservedRootAssetResponse.statusText,
          headers,
        }
      );
    }
  }
  if (PRESERVED_ROOT_ASSET_PATHS.has(normalizedPathname)) {
    const preservedRootAssetResponse = await fetchStaticAsset(
      env,
      normalizedPathname,
      c.req.method,
      { allowViteDev }
    );
    if (preservedRootAssetResponse) {
      const headers = new Headers(preservedRootAssetResponse.headers);
      const allowedOrigins = parseAllowedOrigins(env);
      applySecurityHeaders(headers, nonce, allowedOrigins);
      return new Response(
        c.req.method.toUpperCase() === 'HEAD' ? null : preservedRootAssetResponse.body,
        {
          status: preservedRootAssetResponse.status,
          statusText: preservedRootAssetResponse.statusText,
          headers,
        }
      );
    }
  }

  infoLog('[RemoteChatProxy] Derived agent ID', {
    agentIdFromQuery,
    path: url.pathname,
  });

  const rawAuthHeader = c.req.header('Authorization') ?? c.req.header('authorization');
  // Never log auth headers (even partially) to avoid credential leakage in worker logs.
  infoLog('[RemoteChatProxy] Auth header present', {
    hasAuthHeader: Boolean(rawAuthHeader),
    path: url.pathname,
  });
  const isPageEntryRequest =
    SAFE_HTTP_METHODS.has(c.req.method.toUpperCase()) &&
    (url.pathname === REMOTE_ACCESS_PAGE_PREFIX ||
      url.pathname === `${REMOTE_ACCESS_PAGE_PREFIX}/` ||
      Boolean(pageEntryMatch));
  const vanitySubdomain =
    resolvedVanitySubdomain ||
    (requestHostname !== 'app.aglit.ai' &&
    (requestHostname.endsWith('.aglit.ai') || requestHostname.endsWith('.localhost'))
      ? requestHostname.split('.')[0] || null
      : null);
  const requestedWorkspaceId =
    requestedWorkspaceIdFromPageEntry ||
    trimOptionalString(url.searchParams.get('workspaceId')) ||
    resolvedWorkspaceIdFromHeader ||
    null;
  const hasScopedAccessContext = Boolean(requestedWorkspaceId);
  const hasVanityPublicLoginHint = Boolean(buildVanityPublicLoginHintPayload(vanitySubdomain));
  const allowPublicUnauthenticatedPageEntry =
    isPageEntryRequest && (hasVanityPublicLoginHint || isPrimaryAppUnscopedRemoteAccessPageRequest);
  if (isLocalDevRequestHost && url.pathname === `${REMOTE_API_PREFIX}/system/remote-user-access`) {
    const targetUrl = `${getLocalDevMainApiOrigin(env)}/system/remote-user-access${url.search}`;
    return fetch(new Request(targetUrl, c.req.raw));
  }
  const authenticatedUser = await resolveAuthenticatedUser(c);
  // A workspace identifier is routing context, not proof of access. Explicit
  // scoped app routes must authenticate before the static shell is mounted;
  // otherwise route-derived device/workspace metadata can reach the client
  // before the public session boundary. Vanity login pages remain public and
  // continue to expose only their allowlisted brand/login hint payload.
  if (
    !authenticatedUser &&
    isPageEntryRequest &&
    hasScopedAccessContext &&
    !hasVanityPublicLoginHint
  ) {
    return respondWithError(
      c,
      {
        status: 401,
        code: 'auth_required',
        title: 'Sign in required',
        message: 'Sign in to access this workspace.',
        hint: 'Authenticate before opening a scoped workspace page.',
        actions: [{ label: 'Sign in', href: 'https://app.aglit.ai/', primary: true }],
      },
      nonce
    );
  }
  if (!authenticatedUser && isRemoteRuntimeApiPath(url.pathname) && !isAuthRequest) {
    return respondWithError(
      c,
      {
        status: 401,
        code: 'auth_required',
        title: 'Sign in required',
        message: 'Sign in to access this workspace.',
        hint: 'Authenticate before requesting workspace agents, chats, or resources.',
        actions: [{ label: 'Sign in', href: 'https://app.aglit.ai/', primary: true }],
      },
      nonce
    );
  }
  if (
    !authenticatedUser &&
    requestHostname === 'app.aglit.ai' &&
    isPageEntryRequest &&
    !hasScopedAccessContext
  ) {
    return Response.redirect('https://aglit.ai', 302);
  }
  if (!authenticatedUser && !hasScopedAccessContext && !allowPublicUnauthenticatedPageEntry) {
    console.warn('[RemoteChatProxy] Authentication failed for request', {
      reason: 'resolveAuthenticatedUser returned null',
      hasSessionCookie: Boolean(
        (c.req.header('cookie') ?? c.req.header('Cookie') ?? '').includes('aglit_session_id=')
      ),
      hasAuthHeader: Boolean(
        c.req.header('Authorization') ??
        c.req.header('authorization') ??
        c.req.header('x-aglit-authorization')
      ),
    });
    return respondWithError(
      c,
      {
        status: 401,
        code: 'auth_required',
        title: 'Sign in required',
        message: 'Sign in with your Google account to use Anywhere Access.',
        hint: 'The web app needs to verify your identity before it can connect to your desktop agent.',
        actions: [{ label: 'Sign in', href: 'https://app.aglit.ai/', primary: true }],
      },
      nonce
    );
  }

  if (isPageEntryRequest) {
    try {
      return await serveRemoteAccessPageEntry(c, {
        isScopedAccessRoute: hasScopedAccessContext,
        agentId,
        deviceId: requestedDeviceId,
        workspaceId: requestedWorkspaceId,
        vanitySubdomain,
        authenticatedUser,
        nonce,
        url,
      });
    } catch (error) {
      console.error('[RemoteChatProxy] Failed to serve remote-access page entry:', error);
      return respondWithError(
        c,
        {
          status: 502,
          code: REMOTE_ACCESS_ERRORS.CHAT_INITIALIZATION_FAILED.code,
          title: REMOTE_ACCESS_ERRORS.CHAT_INITIALIZATION_FAILED.title,
          message: REMOTE_ACCESS_ERRORS.CHAT_INITIALIZATION_FAILED.message,
          hint: REMOTE_ACCESS_ERRORS.CHAT_INITIALIZATION_FAILED.hint,
          actions: [{ label: 'Retry', href: c.req.url, primary: true }],
        },
        nonce
      );
    }
  }

  const proxiedAuthenticatedUser: AuthenticatedUser | null = authenticatedUser;
  const isLightweightWorkspaceAuthRequest =
    url.pathname === REMOTE_ACCESS_AUTH_PATH &&
    (url.searchParams.get('lightweight') === '1' ||
      url.searchParams.get('lightweight') === 'true' ||
      c.req.header('x-aglit-auth-lightweight') === '1');
  let publishedWorkspaceAccessPayload: Record<string, unknown> | null | undefined;
  const loadPublishedWorkspaceAccessPayload = async (): Promise<Record<string, unknown> | null> => {
    if (typeof publishedWorkspaceAccessPayload !== 'undefined') {
      return publishedWorkspaceAccessPayload;
    }
    if (!requestedWorkspaceId) {
      publishedWorkspaceAccessPayload = null;
      return null;
    }
    const scopedPayload = materializeWorkspaceAccessPayloadForPublicRequest(
      buildRequestScopedWorkspaceAccessPayload({
        workspaceId: requestedWorkspaceId,
        deviceId: requestedDeviceId,
        vanitySubdomain,
        absoluteBrandingOrigin:
          requestHostname !== 'app.aglit.ai' && requestHostname.endsWith('.aglit.ai')
            ? url.origin.replace(/\/$/, '')
            : null,
        requestOrigin: url.origin,
      }),
      requestedWorkspaceId,
      requestedDeviceId,
      {
        absoluteBrandingOrigin:
          requestHostname !== 'app.aglit.ai' && requestHostname.endsWith('.aglit.ai')
            ? url.origin.replace(/\/$/, '')
            : null,
        vanitySubdomain,
      }
    );
    const scopedDeviceRecord = authenticatedUser
      ? requestedDeviceId
        ? await loadGlobalDeviceRegistrationByDeviceId(getRemoteEnv(c), requestedDeviceId)
        : await loadPreferredScopedWorkspaceDevice(getRemoteEnv(c), requestedWorkspaceId)
      : null;
    const managedWorkspaceAccessPatch = resolveManagedWorkspaceAccessPatch(
      scopedDeviceRecord,
      requestedWorkspaceId
    );
    const mergedScopedPayload =
      managedWorkspaceAccessPatch && scopedPayload
        ? { ...scopedPayload, ...managedWorkspaceAccessPatch }
        : (managedWorkspaceAccessPatch ?? scopedPayload);
    if (isLightweightWorkspaceAuthRequest) {
      publishedWorkspaceAccessPayload = stripBootstrapResources(mergedScopedPayload);
      return publishedWorkspaceAccessPayload;
    }
    publishedWorkspaceAccessPayload = mergedScopedPayload;
    return publishedWorkspaceAccessPayload;
  };
  const buildWorkspaceTunnelFallbackResponse = async (
    forwardedPath: string,
    status: number
  ): Promise<Response | null> => {
    if (!hasScopedAccessContext) {
      return null;
    }

    const normalizedForwardedPath = forwardedPath.split('?')[0] ?? forwardedPath;
    const publishedWorkspaceAccess = asRecord(await loadPublishedWorkspaceAccessPayload());
    if (!publishedWorkspaceAccess && normalizedForwardedPath !== REMOTE_ACCESS_AUTH_PATH) {
      return null;
    }

    const fallbackWorkspaceId =
      trimOptionalString(publishedWorkspaceAccess?.workspaceId) ?? requestedWorkspaceId;
    const fallbackSlug =
      trimOptionalString(publishedWorkspaceAccess?.slug) ?? fallbackWorkspaceId ?? 'workspace';
    const fallbackDisplayName =
      trimOptionalString(publishedWorkspaceAccess?.displayName) ||
      trimOptionalString(publishedWorkspaceAccess?.companyName) ||
      trimOptionalString(publishedWorkspaceAccess?.organizationName) ||
      trimOptionalString(publishedWorkspaceAccess?.teamName) ||
      fallbackSlug;
    const rawFallbackScopeType = trimOptionalString(publishedWorkspaceAccess?.scopeType);
    const fallbackScopeType =
      rawFallbackScopeType === 'company' ||
      rawFallbackScopeType === 'organization' ||
      rawFallbackScopeType === 'team'
        ? rawFallbackScopeType
        : undefined;
    const fallbackBootstrapResources = asRecord(publishedWorkspaceAccess?.bootstrapResources);
    const fallbackReference =
      fallbackWorkspaceId && fallbackSlug
        ? {
            id: fallbackWorkspaceId,
            slug: fallbackSlug,
            displayName: fallbackDisplayName,
            ...(fallbackScopeType ? { scopeType: fallbackScopeType } : {}),
            ...(trimOptionalString(publishedWorkspaceAccess?.scopeId)
              ? { scopeId: trimOptionalString(publishedWorkspaceAccess?.scopeId) }
              : {}),
            ...(trimOptionalString(publishedWorkspaceAccess?.companyId)
              ? { companyId: trimOptionalString(publishedWorkspaceAccess?.companyId) }
              : {}),
            ...(trimOptionalString(publishedWorkspaceAccess?.organizationId)
              ? { organizationId: trimOptionalString(publishedWorkspaceAccess?.organizationId) }
              : {}),
            ...(trimOptionalString(publishedWorkspaceAccess?.teamId)
              ? { teamId: trimOptionalString(publishedWorkspaceAccess?.teamId) }
              : {}),
            ...(trimOptionalString(publishedWorkspaceAccess?.companyName)
              ? { companyName: trimOptionalString(publishedWorkspaceAccess?.companyName) }
              : {}),
            ...(trimOptionalString(publishedWorkspaceAccess?.organizationName)
              ? { organizationName: trimOptionalString(publishedWorkspaceAccess?.organizationName) }
              : {}),
            ...(trimOptionalString(publishedWorkspaceAccess?.teamName)
              ? { teamName: trimOptionalString(publishedWorkspaceAccess?.teamName) }
              : {}),
            ...(normalizeCompanyAssetLogoUrl(publishedWorkspaceAccess?.companyLogoUrl)
              ? {
                  companyLogoUrl: normalizeCompanyAssetLogoUrl(
                    publishedWorkspaceAccess?.companyLogoUrl
                  ),
                }
              : {}),
            ...(Array.isArray(publishedWorkspaceAccess?.remoteAccessAllowedEmailPatterns)
              ? {
                  remoteAccessAllowedEmailPatterns:
                    publishedWorkspaceAccess?.remoteAccessAllowedEmailPatterns,
                }
              : {}),
            ...(asRecord(publishedWorkspaceAccess?.websiteBranding)
              ? { websiteBranding: publishedWorkspaceAccess?.websiteBranding }
              : {}),
            ...(trimOptionalString(publishedWorkspaceAccess?.primaryAssistantAgentId)
              ? {
                  primaryAssistantAgentId: trimOptionalString(
                    publishedWorkspaceAccess?.primaryAssistantAgentId
                  ),
                }
              : {}),
            ...(trimOptionalString(publishedWorkspaceAccess?.primaryAssistantName)
              ? {
                  primaryAssistantName: trimOptionalString(
                    publishedWorkspaceAccess?.primaryAssistantName
                  ),
                }
              : {}),
            ...(trimOptionalString(publishedWorkspaceAccess?.primaryAssistantShortDescription)
              ? {
                  primaryAssistantShortDescription: trimOptionalString(
                    publishedWorkspaceAccess?.primaryAssistantShortDescription
                  ),
                }
              : {}),
            ...(Array.isArray(publishedWorkspaceAccess?.primaryAssistantExamplePhrases)
              ? {
                  primaryAssistantExamplePhrases:
                    publishedWorkspaceAccess.primaryAssistantExamplePhrases,
                }
              : {}),
            ...(asRecord(publishedWorkspaceAccess?.runtimeConfig)
              ? { runtimeConfig: publishedWorkspaceAccess?.runtimeConfig }
              : {}),
          }
        : null;

    const attachFallbackHeaders = (response: Response): Response => {
      applySecurityHeaders(response.headers, nonce, parseAllowedOrigins(env));
      applyCorsHeaders(response.headers, requestOrigin, env);
      return response;
    };
    const buildPublicTunnelRecoveryMetadata = async (): Promise<Record<string, unknown>> => {
      const recoveryWorkspaceId = fallbackWorkspaceId ?? requestedWorkspaceId;
      let recoveryDevices: DeviceRegistration[] = [];
      if (requestedDeviceId) {
        const deterministicDevice = buildDeterministicDeviceRegistration(
          getRemoteEnv(c),
          requestedDeviceId,
          resolveDeterministicDeviceOverrides(requestedDeviceId)
        );
        recoveryDevices = deterministicDevice ? [deterministicDevice] : [];
      } else if (recoveryWorkspaceId) {
        try {
          recoveryDevices = await listAvailablePublishedWorkspaceDevices(
            getRemoteEnv(c),
            recoveryWorkspaceId
          );
        } catch (error) {
          console.warn('[RemoteChatProxy] Failed to list workspace devices for tunnel fallback', {
            workspaceId: recoveryWorkspaceId,
            requestedDeviceId,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
      const orderedBootstrapDevices = orderDevicesByHealthAndRecency(recoveryDevices);
      const now = Date.now();
      const hasAnyHealthyBootstrapDevice = orderedBootstrapDevices.some(device =>
        isRemoteDeviceHealthy(device, now)
      );
      const selectedBootstrapDevice =
        (requestedDeviceId
          ? orderedBootstrapDevices.find(
              device =>
                remoteDeviceIdsMatch(device.deviceId, requestedDeviceId) &&
                (!hasAnyHealthyBootstrapDevice || isRemoteDeviceHealthy(device, now))
            )
          : undefined) ?? selectPrimaryDevice(orderedBootstrapDevices);
      return {
        ...buildPublicRemoteBootstrapPayload({
          requestedDeviceId,
          selectedDevice: selectedBootstrapDevice,
          devices: orderedBootstrapDevices,
          authModeHint: 'email',
        }),
        error: 'tunnel_unreachable',
        message: getWorkspaceTunnelUnreachableMessage(requestedDeviceId),
        hint: getWorkspaceTunnelUnreachableHint(requestedDeviceId),
        retryable: true,
        fallback: 'workspace_bootstrap',
        tunnelStatus: status,
      };
    };
    const stripLoginMetadataButKeepRecovery = (
      payload: Record<string, unknown>,
      recoveryMetadata: Record<string, unknown>
    ): Record<string, unknown> => ({
      ...stripLoginDeviceMetadata(payload),
      ...recoveryMetadata,
    });

    if (normalizedForwardedPath === REMOTE_ACCESS_AUTH_PATH) {
      const fallbackAuth = buildWorkspaceBootstrapAuthFallback({
        hasRemoteSession,
        hasSignedInUser: Boolean(proxiedAuthenticatedUser?.email ?? authenticatedUser?.email),
        allowSignedInUserBypass: true,
        signedInEmail: proxiedAuthenticatedUser?.email ?? authenticatedUser?.email ?? null,
        remoteAccessAllowedEmailPatterns:
          publishedWorkspaceAccess?.remoteAccessAllowedEmailPatterns,
      });
      const isReadOnlyAuthProbe = c.req.raw.method === 'GET' || c.req.raw.method === 'HEAD';
      const recoveryMetadata = await buildPublicTunnelRecoveryMetadata();
      if (!isReadOnlyAuthProbe) {
        const fallbackStatus = fallbackAuth.authenticated ? 200 : 401;
        return attachFallbackHeaders(
          c.json(
            stripLoginMetadataButKeepRecovery(
              {
                authenticated: false,
                accountAuthenticated: fallbackAuth.authenticated,
                requiresApiKey: fallbackAuth.requiresApiKey,
                requiresEmail: false,
                authMode: fallbackAuth.authMode,
                ...(fallbackAuth.authenticatedEmail
                  ? { authenticatedEmail: fallbackAuth.authenticatedEmail }
                  : {}),
                ...(publishedWorkspaceAccess ? { aglitAccess: publishedWorkspaceAccess } : {}),
                tunnelState: 'starting',
                retryable: true,
                fallback: 'workspace_bootstrap',
                tunnelStatus: status,
              },
              recoveryMetadata
            ),
            fallbackStatus
          )
        );
      }
      const fallbackPayload = stripLoginMetadataButKeepRecovery(
        {
          authenticated: fallbackAuth.authenticated,
          requiresApiKey: fallbackAuth.requiresApiKey,
          requiresEmail: fallbackAuth.requiresEmail,
          authMode: fallbackAuth.authMode,
          ...(fallbackAuth.requiresEmail
            ? { allowedEmailPatterns: fallbackAuth.allowedEmailPatterns }
            : {}),
          ...(fallbackAuth.authenticatedEmail
            ? { authenticatedEmail: fallbackAuth.authenticatedEmail }
            : {}),
          ...(publishedWorkspaceAccess ? { aglitAccess: publishedWorkspaceAccess } : {}),
          tunnelState: 'starting',
        },
        recoveryMetadata
      );
      return attachFallbackHeaders(c.json(fallbackPayload, fallbackAuth.authenticated ? 200 : 401));
    }

    if (normalizedForwardedPath === `${REMOTE_API_PREFIX}/agents`) {
      const fallbackManagedSource = {
        workspaceId: fallbackWorkspaceId,
        slug: fallbackSlug,
        displayName: fallbackDisplayName,
        ...(trimOptionalString(publishedWorkspaceAccess?.companyId)
          ? { companyId: trimOptionalString(publishedWorkspaceAccess?.companyId) }
          : {}),
        ...(trimOptionalString(publishedWorkspaceAccess?.organizationId)
          ? {
              organizationId: trimOptionalString(publishedWorkspaceAccess?.organizationId),
            }
          : {}),
        ...(trimOptionalString(publishedWorkspaceAccess?.teamId)
          ? { teamId: trimOptionalString(publishedWorkspaceAccess?.teamId) }
          : {}),
        ...(trimOptionalString(publishedWorkspaceAccess?.companyName)
          ? { companyName: trimOptionalString(publishedWorkspaceAccess?.companyName) }
          : {}),
        ...(trimOptionalString(publishedWorkspaceAccess?.organizationName)
          ? {
              organizationName: trimOptionalString(publishedWorkspaceAccess?.organizationName),
            }
          : {}),
        ...(trimOptionalString(publishedWorkspaceAccess?.teamName)
          ? { teamName: trimOptionalString(publishedWorkspaceAccess?.teamName) }
          : {}),
        ...(normalizeCompanyAssetLogoUrl(publishedWorkspaceAccess?.companyLogoUrl)
          ? {
              companyLogoUrl: normalizeCompanyAssetLogoUrl(
                publishedWorkspaceAccess?.companyLogoUrl
              ),
            }
          : {}),
      };
      const bootstrapAgents = Array.isArray(fallbackBootstrapResources?.agents)
        ? (fallbackBootstrapResources.agents
            .filter(isRecord)
            .map(agent => {
              const agentId = trimOptionalString(agent.id);
              const agentName = trimOptionalString(agent.name);
              if (!agentId || !agentName) {
                return null;
              }
              const description =
                trimOptionalString(agent.description) ??
                trimOptionalString(agent.shortDescription) ??
                '';
              const examplePhrases = Array.isArray(agent.examplePhrases)
                ? agent.examplePhrases
                    .map(phrase =>
                      typeof phrase === 'string'
                        ? trimOptionalString(phrase)
                        : isRecord(phrase)
                          ? trimOptionalString(phrase.phrase)
                          : null
                    )
                    .filter((phrase): phrase is string => Boolean(phrase))
                    .map(phrase => ({ phrase }))
                : [];
              return {
                ...agent,
                id: agentId,
                name: agentName,
                shortDescription:
                  trimOptionalString(agent.shortDescription) || description || agentName,
                description: description || agentName,
                examplePhrases,
                scenarios: Array.isArray(agent.scenarios) ? agent.scenarios : [],
                managedSource: {
                  ...fallbackManagedSource,
                  ...(isRecord(agent.managedSource) ? agent.managedSource : {}),
                  resourceType: 'agent',
                  resourceId: agentId,
                },
              };
            })
            .filter(Boolean) as Array<Record<string, unknown>>)
        : [];
      const fallbackAgentId =
        trimOptionalString(publishedWorkspaceAccess?.primaryAssistantAgentId) ??
        `${fallbackWorkspaceId || 'workspace'}-assistant`;
      const fallbackAgentName =
        trimOptionalString(publishedWorkspaceAccess?.primaryAssistantName) ??
        fallbackDisplayName ??
        'Assistant';
      const fallbackShortDescription =
        trimOptionalString(publishedWorkspaceAccess?.primaryAssistantShortDescription) ??
        `${fallbackAgentName} is temporarily loading while the remote desktop reconnects.`;
      const fallbackExamplePhrases = Array.isArray(
        publishedWorkspaceAccess?.primaryAssistantExamplePhrases
      )
        ? publishedWorkspaceAccess.primaryAssistantExamplePhrases
            .map(phrase => trimOptionalString(phrase))
            .filter((phrase): phrase is string => Boolean(phrase))
            .map(phrase => ({ phrase }))
        : [];

      return attachFallbackHeaders(
        c.json(
          {
            success: true,
            agents:
              bootstrapAgents.length > 0
                ? bootstrapAgents
                : [
                    {
                      id: fallbackAgentId,
                      name: fallbackAgentName,
                      shortDescription: fallbackShortDescription,
                      description: fallbackShortDescription,
                      picture: '',
                      examplePhrases: fallbackExamplePhrases,
                      scenarios: [],
                      managedSource: {
                        ...fallbackManagedSource,
                        resourceType: 'agent',
                        resourceId: fallbackAgentId,
                      },
                    },
                  ],
            tunnelState: 'starting',
            retryable: true,
            fallback: 'workspace_bootstrap',
            tunnelStatus: status,
          },
          200
        )
      );
    }

    if (normalizedForwardedPath === `${REMOTE_API_PREFIX}/workspaces`) {
      return attachFallbackHeaders(
        c.json(
          {
            success: true,
            references: fallbackReference ? [fallbackReference] : [],
            tunnelState: 'starting',
            retryable: true,
            fallback: 'workspace_bootstrap',
            tunnelStatus: status,
          },
          200
        )
      );
    }

    if (normalizedForwardedPath === `${REMOTE_API_PREFIX}/chats`) {
      return attachFallbackHeaders(
        c.json(
          {
            summaries: [],
            tunnelState: 'starting',
            retryable: true,
            fallback: 'workspace_bootstrap',
            tunnelStatus: status,
          },
          200
        )
      );
    }

    if (normalizedForwardedPath === `${REMOTE_API_PREFIX}/chats/active`) {
      const headers = new Headers({
        'content-type': 'text/event-stream; charset=UTF-8',
        'cache-control': 'no-cache, no-transform',
        connection: 'keep-alive',
      });
      const payload = JSON.stringify({
        type: 'sessions',
        sessions: [],
        tunnelState: 'starting',
        retryable: true,
        fallback: 'workspace_bootstrap',
        tunnelStatus: status,
      });
      return attachFallbackHeaders(new Response(`data: ${payload}\n\n`, { status: 200, headers }));
    }

    if (
      normalizedForwardedPath.startsWith(`${REMOTE_API_PREFIX}/workspaces/`) &&
      normalizedForwardedPath.endsWith('/resources')
    ) {
      return attachFallbackHeaders(
        c.json(
          {
            success: true,
            resources: fallbackBootstrapResources ?? {},
            tunnelState: 'starting',
            retryable: true,
            fallback: 'workspace_bootstrap',
            tunnelStatus: status,
          },
          200
        )
      );
    }

    return null;
  };
  const canUseWorkspaceTunnelFallback = (forwardedPath: string): boolean => {
    if (!hasScopedAccessContext) {
      return false;
    }
    const normalizedForwardedPath = forwardedPath.split('?')[0] ?? forwardedPath;
    return (
      normalizedForwardedPath === REMOTE_ACCESS_AUTH_PATH ||
      normalizedForwardedPath === `${REMOTE_API_PREFIX}/agents` ||
      normalizedForwardedPath === `${REMOTE_API_PREFIX}/workspaces` ||
      normalizedForwardedPath === `${REMOTE_API_PREFIX}/chats` ||
      normalizedForwardedPath === `${REMOTE_API_PREFIX}/chats/active` ||
      (normalizedForwardedPath.startsWith(`${REMOTE_API_PREFIX}/workspaces/`) &&
        normalizedForwardedPath.endsWith('/resources'))
    );
  };

  const forwardedSearchParams = new URLSearchParams(url.searchParams);
  const forwardedSearchSuffix = forwardedSearchParams.toString();
  const forwardedSearch = forwardedSearchSuffix ? `?${forwardedSearchSuffix}` : '';

  const userService = c.get('userService') as UserInformationService;
  let user: Awaited<ReturnType<UserInformationService['getUserByEmail']>> | null = null;
  if (proxiedAuthenticatedUser) {
    infoLog('[RemoteChatProxy] Identity context', {
      actorEmail: authenticatedUser?.actorEmail ?? authenticatedUser?.email ?? null,
      forwardedEmail: proxiedAuthenticatedUser.email,
    });

    user = await userService.getUserByEmail(proxiedAuthenticatedUser.email);
    if (!user) {
      // Auto-create user if not found (supports local dev where user registry is empty)
      try {
        const emailUsername = proxiedAuthenticatedUser.email.split('@')[0] || 'User';
        // Extract raw ID from prefixed format (e.g., "google_123456" -> "123456")
        // This is needed because authenticatedUser.id is already prefixed but createUser will prefix it again
        const rawExternalId = (
          proxiedAuthenticatedUser.id || proxiedAuthenticatedUser.email
        ).replace(/^google_/, '');
        const createResult = await userService.createUser(
          {
            email: proxiedAuthenticatedUser.email,
            firstName: emailUsername,
            lastName: '',
            provider: 'google',
          },
          'google',
          rawExternalId
        );
        user = createResult.user;
        infoLog(`✅ [RemoteChatProxy] Auto-created user for ${proxiedAuthenticatedUser.email}`);
      } catch (createError) {
        console.error('[RemoteChatProxy] Failed to auto-create user:', createError);
        return respondWithError(
          c,
          {
            status: 404,
            code: 'user_not_found',
            title: 'User not found',
            message: 'We could not find an Aglit account for this Google email.',
            hint: 'Sign in with the same Google account you used in the desktop app.',
            actions: [{ label: 'Switch account', href: 'https://app.aglit.ai/', primary: true }],
          },
          nonce
        );
      }
    }
  }

  let remoteSessionMappedDeviceId: string | null = null;
  if (remoteSessionToken && user?.id) {
    remoteSessionMappedDeviceId = await loadRemoteSessionDeviceMapping(
      getRemoteEnv(c),
      user.id,
      remoteSessionToken
    );
  }

  // Only fall back to remote-session mapping when device selection is truly unspecified.
  // Query param and sticky device cookie should always take precedence.
  if (!requestedDeviceId && remoteSessionMappedDeviceId) {
    requestedDeviceId = remoteSessionMappedDeviceId;
  }
  const shouldStripCrossDeviceRemoteSession = Boolean(
    requestedDeviceIsExplicit &&
    remoteSessionToken &&
    requestedDeviceId &&
    remoteSessionMappedDeviceId &&
    remoteSessionMappedDeviceId !== requestedDeviceId
  );
  const remoteSessionHeaderOverride: string | null = null;
  void remoteSessionHeaderOverride;
  if (shouldStripCrossDeviceRemoteSession) {
    infoLog('[RemoteChatProxy] Ignoring cross-device remote session for explicit device request', {
      path: url.pathname,
      requestedDeviceId,
      requestedDeviceSource,
      remoteSessionMappedDeviceId,
    });
  }

  const normalizeAuthProxyResponse = async (
    response: Response,
    device: DeviceRegistration | null,
    userId: string | null,
    availableDevices?: readonly DeviceRegistration[] | null
  ): Promise<Response> => {
    const allowedOrigins = parseAllowedOrigins(getRemoteEnv(c));
    const isDevCookie = hasDevOrigins(allowedOrigins);
    const contentType = response.headers.get('content-type') ?? '';
    const isJson = contentType.toLowerCase().includes('application/json');
    const bodyText = await response.text().catch(() => '');

    if (isJson) {
      let parsed: unknown = null;
      try {
        parsed = bodyText && bodyText.trim().length > 0 ? JSON.parse(bodyText) : null;
      } catch (error) {
        console.warn('[RemoteChatProxy] /auth JSON parse failed', {
          status: response.status,
          contentType,
          bodyPreview: bodyText.slice(0, 200),
        });
        return respondWithError(
          c,
          {
            status: response.status || 502,
            code: 'verification_failed',
            title: 'Unable to start verification',
            message: 'Unable to parse verification response. Please try again.',
            hint: 'Ensure the desktop app is running and Anywhere Access is enabled, then retry.',
            actions: [{ label: 'Retry', href: c.req.url, primary: true }],
          },
          nonce
        );
      }

      let enriched = isRecord(parsed)
        ? attachAvailableDevicesToAuthPayload(
            attachDeviceInfoToAuthPayload(parsed, device),
            availableDevices,
            response.ok ? { reachableDeviceId: device?.deviceId ?? requestedDeviceId } : undefined
          )
        : parsed;
      const parsedAuthenticated =
        isRecord(parsed) && typeof parsed.authenticated === 'boolean'
          ? parsed.authenticated
          : undefined;
      if (
        isAuthRequest &&
        c.req.raw.method.toUpperCase() !== 'GET' &&
        c.req.raw.method.toUpperCase() !== 'HEAD' &&
        response.ok &&
        isRecord(enriched) &&
        parsedAuthenticated === true &&
        !hasRuntimeAuthBootstrapMaterial(enriched)
      ) {
        console.warn(
          '[RemoteChatProxy] /auth returned authenticated response without runtime bootstrap material',
          {
            deviceId: device?.deviceId ?? requestedDeviceId ?? null,
            status: response.status,
            hasSessionToken: Boolean(trimOptionalString(enriched.sessionToken)),
            hasSessionId: Boolean(
              trimOptionalString(enriched.remoteSessionId) ?? trimOptionalString(enriched.sessionId)
            ),
            hasAuthenticatedEmail: Boolean(trimOptionalString(enriched.authenticatedEmail)),
            hasServerEncryptionPublicKey: Boolean(
              trimOptionalString(enriched.serverEncryptionPublicKey)
            ),
          }
        );
        const headers = new Headers(response.headers);
        normalizeRemoteSessionResponseCookies(headers, c.req.url);
        clearRemoteSessionCookies(headers, c.req.url);
        applySecurityHeaders(headers, nonce, allowedOrigins);
        applyCorsHeaders(headers, requestOrigin, getRemoteEnv(c));
        headers.set('content-type', 'application/json; charset=UTF-8');
        headers.delete('content-length');
        return new Response(
          JSON.stringify({
            ...enriched,
            authenticated: false,
            requiresTwoFactor: true,
            requiresEmail: false,
            reason: 'no_encryption_key',
            error: 'missing_runtime_bootstrap',
            message:
              'The selected device authenticated but did not return the session key material required for remote streams.',
            hint: 'Update or restart the desktop app on that device, then try again.',
            retryable: true,
          }),
          {
            status: 502,
            headers,
          }
        );
      }
      const shouldStripLoginMetadata =
        response.status === 401 ||
        parsedAuthenticated === false ||
        (!parsedAuthenticated && !userId);
      let scopedPublishedWorkspaceAccess: Record<string, unknown> | null = null;
      if (isRecord(enriched) && hasScopedAccessContext) {
        scopedPublishedWorkspaceAccess = await loadPublishedWorkspaceAccessPayload();
        if (scopedPublishedWorkspaceAccess) {
          const resolvedAgentId = trimOptionalString(enriched.resolvedAgentId);
          const authoritativeWorkspaceAccess = resolvedAgentId
            ? {
                ...scopedPublishedWorkspaceAccess,
                primaryAssistantAgentId: resolvedAgentId,
              }
            : scopedPublishedWorkspaceAccess;
          enriched = {
            ...enriched,
            aglitAccess: mergeWorkspaceAccessPayload(
              'aglitAccess' in enriched ? enriched.aglitAccess : null,
              authoritativeWorkspaceAccess,
              {
                preferFallbackKeys: [
                  'primaryAssistantAgentId',
                  'primaryAssistantName',
                  'primaryAssistantShortDescription',
                  'primaryAssistantExamplePhrases',
                ],
              }
            ),
          };
        }
      }
      if (isRecord(enriched) && hasScopedAccessContext && shouldStripLoginMetadata) {
        const fallbackAuth = buildWorkspaceBootstrapAuthFallback({
          hasRemoteSession,
          hasSignedInUser: Boolean(proxiedAuthenticatedUser?.email ?? authenticatedUser?.email),
          allowSignedInUserBypass:
            c.req.raw.method.toUpperCase() === 'GET' || c.req.raw.method.toUpperCase() === 'HEAD',
          signedInEmail: proxiedAuthenticatedUser?.email ?? authenticatedUser?.email ?? null,
          remoteAccessAllowedEmailPatterns:
            scopedPublishedWorkspaceAccess?.remoteAccessAllowedEmailPatterns,
        });
        enriched = {
          ...enriched,
          authenticated: fallbackAuth.authenticated,
          requiresApiKey: fallbackAuth.requiresApiKey,
          requiresEmail: fallbackAuth.requiresEmail,
          authMode: fallbackAuth.authMode,
          ...(fallbackAuth.requiresEmail
            ? { allowedEmailPatterns: fallbackAuth.allowedEmailPatterns }
            : {}),
          ...(fallbackAuth.authenticatedEmail
            ? { authenticatedEmail: fallbackAuth.authenticatedEmail }
            : {}),
        };
      }
      if (isRecord(enriched) && shouldStripLoginMetadata) {
        enriched = stripLoginDeviceMetadata(enriched);
      }
      if (userId && device?.deviceId && isRecord(parsed)) {
        const challengeId = extractChallengeIdFromAuthPayload(parsed) ?? '';
        if (challengeId) {
          await storeChallengeDeviceMapping(getRemoteEnv(c), userId, challengeId, device.deviceId);
        }
        const sessionToken =
          typeof parsed.sessionToken === 'string' ? parsed.sessionToken.trim() : '';
        if (sessionToken) {
          await storeRemoteSessionDeviceMapping(
            getRemoteEnv(c),
            userId,
            sessionToken,
            device.deviceId
          );
          await storeDeviceSessionTokenMapping(
            getRemoteEnv(c),
            userId,
            device.deviceId,
            sessionToken
          );
        }
      }
      const headers = new Headers(response.headers);
      normalizeRemoteSessionResponseCookies(headers, c.req.url);
      if (shouldStripCrossDeviceRemoteSession) {
        clearRemoteSessionCookies(headers, c.req.url);
      }
      const authenticatedEmail =
        !shouldStripLoginMetadata && isRecord(enriched)
          ? normalizeEmailAddress(enriched.authenticatedEmail)
          : null;
      if (authenticatedEmail && isRecord(enriched)) {
        setPublicEmailAuthCookie(headers, authenticatedEmail, url.protocol === 'https:');
        if (!trimOptionalString(enriched.authSessionId)) {
          try {
            const publicAuthUser = await userService.getUserByEmail(authenticatedEmail);
            if (publicAuthUser) {
              const authService = c.get('authService') as AuthorizationService;
              const publicAuthSession = await authService.createSession(publicAuthUser);
              enriched = {
                ...enriched,
                authSessionId: publicAuthSession.sessionId,
              };
            }
          } catch (error) {
            console.warn('[RemoteChatProxy] Failed to create public auth session for remote auth', {
              emailDomain: emailDomainForLog(authenticatedEmail),
              error: error instanceof Error ? error.message : String(error),
            });
          }
        }
      }
      headers.set('content-type', 'application/json; charset=UTF-8');
      headers.delete('content-length');
      if (!shouldStripLoginMetadata) {
        setDeviceContextCookie(headers, device?.deviceId ?? null, isDevCookie);
      }
      return new Response(JSON.stringify(enriched ?? {}), {
        status: response.status,
        headers,
      });
    }

    console.warn('[RemoteChatProxy] /auth returned non-JSON response', {
      status: response.status,
      contentType,
      bodyPreview: bodyText.slice(0, 200),
    });
    const message =
      bodyText && bodyText.trim().length > 0
        ? bodyText.slice(0, 300)
        : 'Unable to start verification. Please try again.';
    return respondWithError(
      c,
      {
        status: response.status || 502,
        code: 'verification_failed',
        title: 'Unable to start verification',
        message,
        hint: 'Ensure the desktop app is running and Anywhere Access is enabled, then retry.',
        actions: [{ label: 'Retry', href: c.req.url, primary: true }],
      },
      nonce
    );
  };

  const isScopedChatAuthRoute = url.pathname === REMOTE_ACCESS_AUTH_PATH;
  if (isScopedChatAuthRoute) {
    const authMethod = c.req.raw.method.toUpperCase();
    const authHasBody = !SAFE_HTTP_METHODS.has(authMethod);
    const isVerifyRequest = authMethod === 'POST';
    let authBodyBuffer: ArrayBuffer | null = null;
    if (authHasBody) {
      try {
        authBodyBuffer = await c.req.raw.arrayBuffer();
      } catch (error) {
        console.error('[RemoteChatProxy] Failed to buffer /auth body:', error);
        return respondWithError(
          c,
          {
            status: 502,
            code: 'proxy_error',
            title: 'Request proxy error',
            message: 'Unable to buffer the request body for verification.',
          },
          nonce
        );
      }
    }

    const deterministicRequestedAuthDevice =
      hasScopedAccessContext && requestedDeviceId
        ? buildDeterministicDeviceRegistration(
            env,
            requestedDeviceId,
            resolveDeterministicDeviceOverrides(requestedDeviceId)
          )
        : null;
    const availableWorkspaceDevices: DeviceRegistration[] = deterministicRequestedAuthDevice
      ? [deterministicRequestedAuthDevice]
      : hasScopedAccessContext
        ? await listAvailablePublishedWorkspaceDevices(env, requestedWorkspaceId)
        : [];
    let parsedAuthBody: Record<string, unknown> | null = null;
    let challengeDeviceId: string | null = null;
    if (isVerifyRequest && authBodyBuffer) {
      try {
        const decoded = new TextDecoder().decode(authBodyBuffer);
        parsedAuthBody =
          decoded && decoded.trim().length > 0
            ? (JSON.parse(decoded) as Record<string, unknown>)
            : null;
        challengeDeviceId = extractChallengeIdFromAuthPayload(parsedAuthBody);
      } catch (error) {
        console.warn('[RemoteChatProxy] Failed to parse auth body for challengeId', error);
      }
    }
    const isInitialRemoteSessionKeyBootstrap =
      isVerifyRequest &&
      parsedAuthBody != null &&
      typeof parsedAuthBody.signingPublicKey === 'string' &&
      parsedAuthBody.signingPublicKey.trim().length > 0 &&
      typeof parsedAuthBody.encryptionPublicKey === 'string' &&
      parsedAuthBody.encryptionPublicKey.trim().length > 0 &&
      typeof parsedAuthBody.challengeId !== 'string' &&
      typeof parsedAuthBody.code !== 'string' &&
      parsedAuthBody.requestCode !== true;
    const shouldStripAuthRemoteSession =
      shouldStripCrossDeviceRemoteSession || isInitialRemoteSessionKeyBootstrap;

    if (hasScopedAccessContext) {
      await loadPublishedWorkspaceAccessPayload();
    }

    const fallbackAuth = buildWorkspaceBootstrapAuthFallback({
      hasRemoteSession,
      hasSignedInUser: Boolean(proxiedAuthenticatedUser?.email ?? authenticatedUser?.email),
      allowSignedInUserBypass: authMethod === 'GET' || authMethod === 'HEAD',
      signedInEmail: proxiedAuthenticatedUser?.email ?? authenticatedUser?.email ?? null,
      remoteAccessAllowedEmailPatterns:
        publishedWorkspaceAccessPayload?.remoteAccessAllowedEmailPatterns,
    });

    const buildScopedAuthFallbackResponse = (
      status: number,
      extra: Record<string, unknown> = {}
    ): Response => {
      const payload: Record<string, unknown> = {
        authenticated: fallbackAuth.authenticated,
        requiresApiKey: fallbackAuth.requiresApiKey,
        requiresEmail: fallbackAuth.requiresEmail,
        authMode: fallbackAuth.authMode,
        ...(fallbackAuth.requiresEmail
          ? { allowedEmailPatterns: fallbackAuth.allowedEmailPatterns }
          : {}),
        ...(fallbackAuth.authenticatedEmail
          ? { authenticatedEmail: fallbackAuth.authenticatedEmail }
          : {}),
        ...(publishedWorkspaceAccessPayload
          ? {
              aglitAccess: mergeWorkspaceAccessPayload(null, publishedWorkspaceAccessPayload),
            }
          : {}),
        ...extra,
      };

      const headers = new Headers();
      headers.set('content-type', 'application/json; charset=UTF-8');
      const sanitized = stripLoginDeviceMetadata(payload);
      const rawExtraError = typeof extra.error === 'string' ? extra.error.trim().toLowerCase() : '';
      if (rawExtraError === 'tunnel_unreachable' || rawExtraError === 'device_not_found') {
        Object.assign(sanitized, {
          error: extra.error,
          ...(typeof extra.message === 'string' ? { message: extra.message } : {}),
          ...(typeof extra.hint === 'string' ? { hint: extra.hint } : {}),
          ...(typeof extra.title === 'string' ? { title: extra.title } : {}),
          ...(typeof extra.code === 'string' ? { code: extra.code } : {}),
          ...(typeof extra.retryable === 'boolean' ? { retryable: extra.retryable } : {}),
          ...(typeof extra.tunnelStatus === 'number' ? { tunnelStatus: extra.tunnelStatus } : {}),
        });
      }
      return new Response(JSON.stringify(sanitized), {
        status,
        headers,
      });
    };

    const requestedCode = parsedAuthBody?.requestCode === true;
    const requestedEmail = normalizeEmailAddress(parsedAuthBody?.email);
    const requestedVerifyCode =
      typeof parsedAuthBody?.code === 'string' ? parsedAuthBody.code.trim() : '';

    if (
      requestedEmail &&
      (requestedCode || requestedVerifyCode) &&
      fallbackAuth.allowedEmailPatterns.length > 0 &&
      !isAllowedEmailForPatterns(requestedEmail, fallbackAuth.allowedEmailPatterns)
    ) {
      return buildScopedAuthFallbackResponse(403, {
        error: 'Forbidden',
        message: 'Use an allowed workplace email to access this workspace.',
      });
    }

    const buildAuthenticatedScopedAuthPreflight = (
      authorizedDevices: DeviceRegistration[]
    ): Response => {
      const orderedBootstrapDevices = orderDevicesByHealthAndRecency(
        availableWorkspaceDevices?.length ? availableWorkspaceDevices : authorizedDevices
      );
      let authPayload: Record<string, unknown> = {
        ...buildPublicRemoteBootstrapPayload({
          requestedDeviceId,
          selectedDevice:
            (requestedDeviceId
              ? orderedBootstrapDevices.find(device =>
                  remoteDeviceIdsMatch(device.deviceId, requestedDeviceId)
                )
              : undefined) ?? selectPrimaryDevice(orderedBootstrapDevices),
          devices: orderedBootstrapDevices,
          authModeHint: 'email',
        }),
        authenticated: true,
        requiresApiKey: false,
        requiresEmail: false,
        authMode: 'email',
        authenticatedEmail: fallbackAuth.authenticatedEmail,
      };
      if (publishedWorkspaceAccessPayload) {
        authPayload = {
          ...authPayload,
          aglitAccess: mergeWorkspaceAccessPayload(null, publishedWorkspaceAccessPayload),
        };
      }
      const headers = new Headers();
      headers.set('content-type', 'application/json; charset=UTF-8');
      setPublicEmailAuthCookie(headers, fallbackAuth.authenticatedEmail, url.protocol === 'https:');
      return new Response(JSON.stringify(authPayload), {
        status: 200,
        headers,
      });
    };

    if (requestedCode && requestedEmail) {
      const clientIp =
        c.req.header('cf-connecting-ip')?.trim() ||
        c.req.header('true-client-ip')?.trim() ||
        c.req.header('x-real-ip')?.trim() ||
        c.req.header('x-forwarded-for')?.split(',')[0]?.trim() ||
        '0.0.0.0';

      try {
        const result = await requestEmailLoginChallengeCode(env as any, requestedEmail, clientIp);
        const response = buildScopedAuthFallbackResponse(200, result);
        setPublicEmailAuthCookie(response.headers, null, url.protocol === 'https:');
        return response;
      } catch (error) {
        if (error instanceof EmailLoginError) {
          return buildScopedAuthFallbackResponse(error.status, error.body);
        }
        throw error;
      }
    }

    let scopedEmailCodeVerified = false;
    if (requestedEmail && requestedVerifyCode) {
      const clientIp =
        c.req.header('cf-connecting-ip')?.trim() ||
        c.req.header('true-client-ip')?.trim() ||
        c.req.header('x-real-ip')?.trim() ||
        c.req.header('x-forwarded-for')?.split(',')[0]?.trim() ||
        '0.0.0.0';
      try {
        await verifyEmailLoginChallengeCode(
          env as any,
          requestedEmail,
          requestedVerifyCode,
          clientIp
        );
        scopedEmailCodeVerified = true;
      } catch (error) {
        if (error instanceof EmailLoginError) {
          return buildScopedAuthFallbackResponse(error.status, error.body);
        }
        throw error;
      }
    }

    if (scopedEmailCodeVerified && requestedEmail && !requestedDeviceId) {
      const orderedBootstrapDevices = orderDevicesByHealthAndRecency(
        availableWorkspaceDevices?.length ? availableWorkspaceDevices : []
      );
      let successPayload: Record<string, unknown> = {
        ...buildPublicRemoteBootstrapPayload({
          requestedDeviceId,
          selectedDevice: selectPrimaryDevice(orderedBootstrapDevices),
          devices: orderedBootstrapDevices,
          authModeHint: 'email',
        }),
        authenticated: true,
        requiresApiKey: false,
        requiresEmail: false,
        authMode: 'email',
        authenticatedEmail: requestedEmail,
      };
      if (publishedWorkspaceAccessPayload) {
        successPayload = {
          ...successPayload,
          aglitAccess: mergeWorkspaceAccessPayload(null, publishedWorkspaceAccessPayload),
        };
      }
      const headers = new Headers();
      headers.set('content-type', 'application/json; charset=UTF-8');
      setPublicEmailAuthCookie(headers, requestedEmail, url.protocol === 'https:');
      return new Response(JSON.stringify(successPayload), {
        status: 201,
        headers,
      });
    }

    const authRouteResolution = hasScopedAccessContext
      ? await resolveAnonymousWorkspaceTunnelRegistration(
          c,
          requestedWorkspaceId,
          requestedDeviceId
        )
      : user && proxiedAuthenticatedUser
        ? await resolveTunnelRegistrationForRequestedDevice(
            c,
            user.id,
            requestedDeviceId,
            proxiedAuthenticatedUser.email
          )
        : null;
    const tunnelInfo = authRouteResolution?.tunnelInfo ?? null;
    if (!tunnelInfo) {
      if (isAuthRequest && c.req.raw.method !== 'GET' && c.req.raw.method !== 'HEAD') {
        return buildScopedAuthFallbackResponse(502, {
          authenticated: false,
          error: 'tunnel_unreachable',
          message: getWorkspaceTunnelUnreachableMessage(requestedDeviceId),
          hint: getWorkspaceTunnelUnreachableHint(requestedDeviceId),
          retryable: true,
        });
      }
      return buildScopedAuthFallbackResponse(fallbackAuth.authenticated ? 200 : 401, {
        tunnelState: 'offline',
        retryable: true,
      });
    }

    const enabledDevices = getEnabledDevices(tunnelInfo);
    if (enabledDevices.length === 0) {
      if (isAuthRequest && c.req.raw.method !== 'GET' && c.req.raw.method !== 'HEAD') {
        return buildScopedAuthFallbackResponse(502, {
          authenticated: false,
          error: 'tunnel_unreachable',
          message: getWorkspaceTunnelUnreachableMessage(requestedDeviceId),
          hint: getWorkspaceTunnelUnreachableHint(requestedDeviceId),
          retryable: true,
        });
      }
      return buildScopedAuthFallbackResponse(fallbackAuth.authenticated ? 200 : 401, {
        tunnelState: 'offline',
        retryable: true,
      });
    }

    if (
      hasScopedAccessContext &&
      isAuthRequest &&
      !requestedDeviceId &&
      (c.req.raw.method === 'GET' || c.req.raw.method === 'HEAD')
    ) {
      const authModeHint = 'email';
      const bootstrapDevicePool =
        availableWorkspaceDevices ?? orderDevicesByHealthAndRecency(enabledDevices);
      const orderedBootstrapDevices = orderDevicesByHealthAndRecency(bootstrapDevicePool);
      const now = Date.now();
      const hasAnyHealthyBootstrapDevice = orderedBootstrapDevices.some(device =>
        isRemoteDeviceHealthy(device, now)
      );
      const selectedBootstrapDevice =
        (requestedDeviceId
          ? orderedBootstrapDevices.find(
              device =>
                remoteDeviceIdsMatch(device.deviceId, requestedDeviceId) &&
                (!hasAnyHealthyBootstrapDevice || isRemoteDeviceHealthy(device, now))
            )
          : undefined) ?? selectPrimaryDevice(orderedBootstrapDevices);
      let bootstrapPayload: Record<string, unknown> = buildPublicRemoteBootstrapPayload({
        requestedDeviceId,
        selectedDevice: selectedBootstrapDevice,
        devices: orderedBootstrapDevices,
        authModeHint,
      }) as unknown as Record<string, unknown>;
      if (publishedWorkspaceAccessPayload) {
        bootstrapPayload = {
          ...bootstrapPayload,
          aglitAccess: mergeWorkspaceAccessPayload(null, publishedWorkspaceAccessPayload),
        };
      }
      bootstrapPayload = {
        ...bootstrapPayload,
        authenticated: fallbackAuth.authenticated,
        requiresApiKey: fallbackAuth.requiresApiKey,
        requiresEmail: fallbackAuth.requiresEmail,
        authMode: fallbackAuth.authMode,
        ...(fallbackAuth.requiresEmail
          ? { allowedEmailPatterns: fallbackAuth.allowedEmailPatterns }
          : {}),
        ...(fallbackAuth.authenticatedEmail
          ? { authenticatedEmail: fallbackAuth.authenticatedEmail }
          : {}),
        ...(!hasAnyHealthyBootstrapDevice
          ? {
              error: 'tunnel_unreachable',
              message: getWorkspaceTunnelUnreachableMessage(requestedDeviceId),
              hint: getWorkspaceTunnelUnreachableHint(requestedDeviceId),
              retryable: true,
              tunnelStatus: 502,
            }
          : {}),
      };
      const sanitizedBootstrapPayload = stripLoginDeviceMetadata(bootstrapPayload);
      if (!hasAnyHealthyBootstrapDevice) {
        Object.assign(sanitizedBootstrapPayload, {
          availableDevices: bootstrapPayload.availableDevices,
          selectedDeviceId: bootstrapPayload.selectedDeviceId,
          selectedDeviceName: bootstrapPayload.selectedDeviceName,
          error: 'tunnel_unreachable',
          message: getWorkspaceTunnelUnreachableMessage(requestedDeviceId),
          hint: getWorkspaceTunnelUnreachableHint(requestedDeviceId),
          retryable: true,
          tunnelStatus: 502,
        });
      }
      return new Response(JSON.stringify(sanitizedBootstrapPayload), {
        status: fallbackAuth.authenticated ? 200 : 401,
        headers: new Headers({
          'content-type': 'application/json; charset=UTF-8',
        }),
      });
    }

    const buildAuthTargetUrl = (base: string, deviceIdOverride?: string | null) => {
      const target = new URL(base);
      // Workspace-backed runtimes use deviceId to resolve the backing computer identity.
      // Stripping it causes guest auth to fall back to an Unauthorized challenge instead
      // of accepting a valid API key for the selected device.
      for (const [key, value] of url.searchParams.entries()) {
        if (isScopedChatAuthRoute && (key === 'agentId' || key === 'agent')) {
          continue;
        }
        if (isScopedChatAuthRoute && key === 'deviceId' && deviceIdOverride?.trim()) {
          target.searchParams.set('deviceId', deviceIdOverride.trim());
          continue;
        }
        target.searchParams.append(key, value);
      }
      if (
        isScopedChatAuthRoute &&
        deviceIdOverride?.trim() &&
        !target.searchParams.has('deviceId')
      ) {
        target.searchParams.set('deviceId', deviceIdOverride.trim());
      }
      return target.toString();
    };
    const orderedDevices =
      hasScopedAccessContext && !user
        ? orderDevicesByHealthAndRecency(enabledDevices)
        : orderDevicesForFallback(enabledDevices);
    let devicesToTry = orderedDevices;
    const isDevCookie = hasDevOrigins(parseAllowedOrigins(env));
    if (!requestedDeviceId && isVerifyRequest && challengeDeviceId && user?.id) {
      const mappedDeviceId = await loadChallengeDeviceMapping(
        getRemoteEnv(c),
        user.id,
        challengeDeviceId
      );
      if (mappedDeviceId) {
        const mappedDevice = findDeviceById(tunnelInfo, mappedDeviceId);
        if (mappedDevice) {
          devicesToTry = [mappedDevice];
        }
      }
    }
    if (requestedDeviceId) {
      const requestedDevices = orderedDevices.filter(device =>
        remoteDeviceIdsMatch(device.deviceId, requestedDeviceId)
      );
      if (!requestedDevices.length) {
        console.warn('[RemoteChatProxy] Requested device not found.', {
          requestedDeviceId,
          requestedDeviceSource,
          availableDevices: enabledDevices.map(d => d.deviceId),
        });
        if (!user) {
          return buildScopedAuthFallbackResponse(fallbackAuth.authenticated ? 200 : 401, {
            tunnelState: 'offline',
            retryable: true,
          });
        }
        const response = respondWithError(
          c,
          buildOfflineDeviceErrorContent({
            href: c.req.url,
            requestedDeviceSource,
            deviceId: requestedDeviceId,
            shared: hasScopedAccessContext && !user,
            workspace: hasScopedAccessContext,
          }),
          nonce
        );
        if (requestedDeviceSource === 'cookie') {
          clearDeviceContextCookie(response.headers, isDevCookie);
        }
        return response;
      } else {
        // Device was explicitly requested (query param or sticky cookie): never hop to another
        // desktop implicitly.
        devicesToTry = requestedDevices;
      }
    }

    // A signed-in user's GET/HEAD auth preflight does not need to wake the
    // desktop. Device ownership and workspace access are proven by the
    // requested-device filtering above; POST remains responsible for creating
    // the E2E-bound remote session on that device.
    if (
      (authMethod === 'GET' || authMethod === 'HEAD') &&
      fallbackAuth.authenticated &&
      fallbackAuth.authenticatedEmail
    ) {
      return buildAuthenticatedScopedAuthPreflight(devicesToTry);
    }
    const forwardedPath = url.pathname;

    if (parsedAuthBody) {
      const normalizedEmail =
        typeof parsedAuthBody.email === 'string' ? parsedAuthBody.email.trim().toLowerCase() : '';
      const normalizedCode =
        typeof parsedAuthBody.code === 'string' ? parsedAuthBody.code.trim() : '';
      const isEmailVerifyRequest = normalizedEmail.length > 0 && normalizedCode.length > 0;

      if (isEmailVerifyRequest) {
        let challengePayload: Record<string, unknown> | null = null;
        const verificationMessage = 'Invalid or expired verification code.';
        const verificationStatus = 401;

        if (!scopedEmailCodeVerified) {
          const challengeKey = `email-login:challenge:${normalizedEmail}`;
          const challengeRaw = await env.USER_SESSIONS.get(challengeKey, 'text');

          if (!challengeRaw) {
            challengePayload = {
              error: 'Unauthorized',
              message: verificationMessage,
            };
          } else {
            try {
              const parsedChallenge = JSON.parse(challengeRaw) as {
                code?: string;
                codeHash?: string;
                expiresAt?: number;
                attempts?: number;
              };
              const storedCode =
                typeof parsedChallenge.code === 'string' ? parsedChallenge.code.trim() : '';
              const expiresAt =
                typeof parsedChallenge.expiresAt === 'number' ? parsedChallenge.expiresAt : 0;
              const attempts =
                typeof parsedChallenge.attempts === 'number' ? parsedChallenge.attempts : 0;
              const now = Date.now();

              if (!storedCode || expiresAt <= now) {
                await env.USER_SESSIONS.delete(challengeKey);
                challengePayload = {
                  error: 'Unauthorized',
                  message: verificationMessage,
                };
              } else if (storedCode !== normalizedCode) {
                const nextAttempts = attempts + 1;
                if (nextAttempts >= 3) {
                  await env.USER_SESSIONS.delete(challengeKey);
                } else {
                  await env.USER_SESSIONS.put(
                    challengeKey,
                    JSON.stringify({
                      ...parsedChallenge,
                      attempts: nextAttempts,
                    }),
                    {
                      expirationTtl: Math.max(1, Math.floor((expiresAt - now) / 1000)),
                    }
                  );
                }
                challengePayload = {
                  error: 'Unauthorized',
                  message: verificationMessage,
                };
              } else {
                await env.USER_SESSIONS.delete(challengeKey);
              }
            } catch {
              await env.USER_SESSIONS.delete(challengeKey);
              challengePayload = {
                error: 'Unauthorized',
                message: verificationMessage,
              };
            }
          }
        }

        if (challengePayload) {
          const orderedBootstrapDevices = orderDevicesByHealthAndRecency(
            availableWorkspaceDevices?.length ? availableWorkspaceDevices : enabledDevices
          );
          const selectedBootstrapDevice =
            (requestedDeviceId
              ? orderedBootstrapDevices.find(device =>
                  remoteDeviceIdsMatch(device.deviceId, requestedDeviceId)
                )
              : undefined) ?? selectPrimaryDevice(orderedBootstrapDevices);
          let failurePayload: Record<string, unknown> = buildPublicRemoteBootstrapPayload({
            requestedDeviceId,
            selectedDevice: selectedBootstrapDevice,
            devices: orderedBootstrapDevices,
            authModeHint: 'email',
          }) as unknown as Record<string, unknown>;
          if (publishedWorkspaceAccessPayload) {
            failurePayload = {
              ...failurePayload,
              aglitAccess: mergeWorkspaceAccessPayload(null, publishedWorkspaceAccessPayload),
            };
          }
          failurePayload = {
            ...failurePayload,
            authenticated: false,
            requiresApiKey: false,
            requiresEmail: true,
            authMode: 'email',
            ...challengePayload,
          };
          const headers = new Headers();
          headers.set('content-type', 'application/json; charset=UTF-8');
          return new Response(JSON.stringify(stripLoginDeviceMetadata(failurePayload)), {
            status: verificationStatus,
            headers,
          });
        }

        const bootstrapBodyPayload: Record<string, unknown> = { ...parsedAuthBody };
        delete bootstrapBodyPayload.code;
        delete bootstrapBodyPayload.requestCode;
        bootstrapBodyPayload.email = normalizedEmail;
        const bootstrapBodyBuffer = new TextEncoder().encode(
          JSON.stringify(bootstrapBodyPayload)
        ).buffer;
        let lastBootstrapResponse: Response | null = null;

        for (const device of devicesToTry) {
          const tunnelOrigin = resolveDeviceTunnelOrigin(device, env).origin;
          if (!tunnelOrigin) {
            continue;
          }
          const targetUrl = buildAuthTargetUrl(`${tunnelOrigin}${forwardedPath}`, device.deviceId);
          try {
            const bootstrapProxyRequest = await createProxiedRequest(
              env,
              c.req.raw,
              targetUrl,
              null,
              agentId,
              bootstrapBodyBuffer,
              {
                stripRemoteSessionHeader: shouldStripAuthRemoteSession,
                remoteSessionOverride: shouldStripAuthRemoteSession
                  ? null
                  : remoteSessionHeaderOverride,
                workerIdentity: {
                  email: normalizedEmail,
                  userId: null,
                  deviceId: device.deviceId,
                  authMode: 'email',
                },
              }
            );
            const bootstrapResponse = await fetchAuthProxyRequest(bootstrapProxyRequest);
            const normalizedBootstrapResponse = await normalizeAuthProxyResponse(
              bootstrapResponse,
              device,
              null,
              availableWorkspaceDevices ?? enabledDevices
            );
            lastBootstrapResponse = normalizedBootstrapResponse;
            if (normalizedBootstrapResponse.ok) {
              return normalizedBootstrapResponse;
            }
          } catch (error) {
            console.warn('[RemoteChatProxy] Failed scoped canonical auth bootstrap attempt', {
              deviceId: device.deviceId,
              error: error instanceof Error ? error.message : String(error),
            });
          }
        }

        if (lastBootstrapResponse) {
          return lastBootstrapResponse;
        }

        return respondWithError(
          c,
          {
            status: 502,
            code: 'verification_bootstrap_failed',
            title: 'Unable to start the remote session',
            message:
              'The verification code was accepted, but the remote session could not be bootstrapped.',
            hint: 'Retry in a moment. If the problem persists, ensure the target desktop is online.',
          },
          nonce
        );
      }
    }

    for (const device of devicesToTry) {
      const tunnelOrigin = resolveDeviceTunnelOrigin(device, env).origin;
      if (!tunnelOrigin) {
        continue;
      }
      const targetUrl = buildAuthTargetUrl(`${tunnelOrigin}${forwardedPath}`, device.deviceId);
      for (let attempt = 0; attempt <= AUTH_PROXY_RETRY_DELAYS_MS.length; attempt += 1) {
        try {
          const proxyRequest = await createProxiedRequest(
            env,
            c.req.raw,
            targetUrl,
            proxiedAuthenticatedUser,
            agentId,
            authBodyBuffer,
            {
              stripRemoteSessionHeader: shouldStripAuthRemoteSession,
              remoteSessionOverride: shouldStripAuthRemoteSession
                ? null
                : remoteSessionHeaderOverride,
              workerIdentity: {
                email: proxiedAuthenticatedUser?.email ?? null,
                userId: authenticatedUser?.id ?? null,
                deviceId: device.deviceId,
                authMode: 'email',
              },
            }
          );
          const response = await fetchAuthProxyRequest(proxyRequest);
          if (response.ok || response.status === 401) {
            return await normalizeAuthProxyResponse(
              response,
              device,
              user?.id ?? null,
              availableWorkspaceDevices ?? enabledDevices
            );
          }
          if (!TRANSIENT_TUNNEL_STATUS_CODES.has(response.status)) {
            return await normalizeAuthProxyResponse(
              response,
              device,
              user?.id ?? null,
              availableWorkspaceDevices ?? enabledDevices
            );
          }
          await response.body?.cancel();
        } catch {
          // Retry transient network errors against the same device before falling through.
        }

        if (attempt >= AUTH_PROXY_RETRY_DELAYS_MS.length) {
          break;
        }

        await delay(AUTH_PROXY_RETRY_DELAYS_MS[attempt]);
      }
    }

    if (hasScopedAccessContext && !user && isAuthRequest) {
      if (c.req.raw.method !== 'GET' && c.req.raw.method !== 'HEAD') {
        const workspaceTunnelFallback = await buildWorkspaceTunnelFallbackResponse(
          forwardedPath,
          502
        );
        if (workspaceTunnelFallback) {
          return workspaceTunnelFallback;
        }
        return respondWithError(
          c,
          {
            status: 502,
            code: 'tunnel_unreachable',
            title: requestedDeviceId ? 'Desktop device offline' : 'No online desktop devices',
            message: requestedDeviceId
              ? `The selected desktop device, "${requestedDeviceId}", is offline or unreachable right now.`
              : 'No online desktop devices are available for Anywhere Access right now.',
            hint: requestedDeviceId
              ? 'Open Aglit on that computer and confirm Anywhere Access is enabled, then retry.'
              : 'Open Aglit on one of your desktops and confirm Anywhere Access is enabled, then retry.',
            actions: [{ label: 'Retry', href: c.req.url, primary: true }],
          },
          nonce
        );
      }
      const authModeHint = 'email';
      const bootstrapDevicePool = availableWorkspaceDevices ?? enabledDevices;
      const orderedBootstrapDevices = orderDevicesByHealthAndRecency(bootstrapDevicePool);
      const now = Date.now();
      const fallbackAuth = buildWorkspaceBootstrapAuthFallback({
        hasRemoteSession,
        hasSignedInUser: Boolean(proxiedAuthenticatedUser?.email ?? authenticatedUser?.email),
        allowSignedInUserBypass: c.req.raw.method === 'GET' || c.req.raw.method === 'HEAD',
        signedInEmail: proxiedAuthenticatedUser?.email ?? authenticatedUser?.email ?? null,
        remoteAccessAllowedEmailPatterns:
          publishedWorkspaceAccessPayload?.remoteAccessAllowedEmailPatterns,
      });
      const hasAnyHealthyBootstrapDevice = orderedBootstrapDevices.some(device =>
        isRemoteDeviceHealthy(device, now)
      );
      const selectedBootstrapDevice =
        (requestedDeviceId
          ? orderedBootstrapDevices.find(
              device =>
                remoteDeviceIdsMatch(device.deviceId, requestedDeviceId) &&
                (!hasAnyHealthyBootstrapDevice || isRemoteDeviceHealthy(device, now))
            )
          : undefined) ?? selectPrimaryDevice(orderedBootstrapDevices);
      let bootstrapPayload: Record<string, unknown> = buildPublicRemoteBootstrapPayload({
        requestedDeviceId,
        selectedDevice: selectedBootstrapDevice,
        devices: orderedBootstrapDevices,
        authModeHint,
      }) as unknown as Record<string, unknown>;
      if (publishedWorkspaceAccessPayload) {
        bootstrapPayload = {
          ...bootstrapPayload,
          aglitAccess: mergeWorkspaceAccessPayload(null, publishedWorkspaceAccessPayload),
        };
      }
      bootstrapPayload = {
        ...bootstrapPayload,
        authenticated: fallbackAuth.authenticated,
        requiresApiKey: fallbackAuth.requiresApiKey,
        requiresEmail: fallbackAuth.requiresEmail,
        authMode: fallbackAuth.authMode,
        ...(fallbackAuth.requiresEmail
          ? { allowedEmailPatterns: fallbackAuth.allowedEmailPatterns }
          : {}),
        ...(fallbackAuth.authenticatedEmail
          ? { authenticatedEmail: fallbackAuth.authenticatedEmail }
          : {}),
        error: 'tunnel_unreachable',
        message: getWorkspaceTunnelUnreachableMessage(requestedDeviceId),
        hint: getWorkspaceTunnelUnreachableHint(requestedDeviceId),
        retryable: true,
        tunnelStatus: 502,
      };
      const headers = new Headers();
      headers.set('content-type', 'application/json; charset=UTF-8');
      const sanitizedBootstrapPayload = stripLoginDeviceMetadata(bootstrapPayload);
      Object.assign(sanitizedBootstrapPayload, {
        availableDevices: bootstrapPayload.availableDevices,
        selectedDeviceId: bootstrapPayload.selectedDeviceId,
        selectedDeviceName: bootstrapPayload.selectedDeviceName,
        error: 'tunnel_unreachable',
        message: getWorkspaceTunnelUnreachableMessage(requestedDeviceId),
        hint: getWorkspaceTunnelUnreachableHint(requestedDeviceId),
        retryable: true,
        tunnelStatus: 502,
      });
      return new Response(JSON.stringify(sanitizedBootstrapPayload), {
        status: fallbackAuth.authenticated ? 200 : 401,
        headers,
      });
    }

    if (hasScopedAccessContext && isAuthRequest) {
      if (c.req.raw.method !== 'GET' && c.req.raw.method !== 'HEAD') {
        const workspaceTunnelFallback = await buildWorkspaceTunnelFallbackResponse(
          forwardedPath,
          502
        );
        if (workspaceTunnelFallback) {
          return workspaceTunnelFallback;
        }
        return respondWithError(
          c,
          {
            status: 502,
            code: 'tunnel_unreachable',
            title: requestedDeviceId ? 'Desktop device offline' : 'No online desktop devices',
            message: requestedDeviceId
              ? `The selected desktop device, "${requestedDeviceId}", is offline or unreachable right now.`
              : 'No online desktop devices are available for Anywhere Access right now.',
            hint: requestedDeviceId
              ? 'Open Aglit on that computer and confirm Anywhere Access is enabled, then retry.'
              : 'Open Aglit on one of your desktops and confirm Anywhere Access is enabled, then retry.',
            actions: [{ label: 'Retry', href: c.req.url, primary: true }],
          },
          nonce
        );
      }
      const publishedWorkspaceAccess = await loadPublishedWorkspaceAccessPayload();
      const fallbackAuth = buildWorkspaceBootstrapAuthFallback({
        hasRemoteSession,
        hasSignedInUser: Boolean(proxiedAuthenticatedUser?.email ?? authenticatedUser?.email),
        allowSignedInUserBypass: c.req.raw.method === 'GET' || c.req.raw.method === 'HEAD',
        signedInEmail: proxiedAuthenticatedUser?.email ?? authenticatedUser?.email ?? null,
        remoteAccessAllowedEmailPatterns:
          publishedWorkspaceAccess?.remoteAccessAllowedEmailPatterns,
      });
      const authModeHint = 'email';
      const bootstrapDevicePool =
        availableWorkspaceDevices ?? orderDevicesByHealthAndRecency(enabledDevices);
      const orderedBootstrapDevices = orderDevicesByHealthAndRecency(bootstrapDevicePool);
      const now = Date.now();
      const hasAnyHealthyBootstrapDevice = orderedBootstrapDevices.some(device =>
        isRemoteDeviceHealthy(device, now)
      );
      const selectedBootstrapDevice =
        (requestedDeviceId
          ? orderedBootstrapDevices.find(
              device =>
                remoteDeviceIdsMatch(device.deviceId, requestedDeviceId) &&
                (!hasAnyHealthyBootstrapDevice || isRemoteDeviceHealthy(device, now))
            )
          : undefined) ?? selectPrimaryDevice(orderedBootstrapDevices);

      let bootstrapPayload: Record<string, unknown> = buildPublicRemoteBootstrapPayload({
        requestedDeviceId,
        selectedDevice: selectedBootstrapDevice,
        devices: orderedBootstrapDevices,
        authModeHint,
      }) as unknown as Record<string, unknown>;

      if (publishedWorkspaceAccess) {
        bootstrapPayload = {
          ...bootstrapPayload,
          aglitAccess: mergeWorkspaceAccessPayload(null, publishedWorkspaceAccess),
        };
      }

      bootstrapPayload = {
        ...bootstrapPayload,
        authenticated: fallbackAuth.authenticated,
        requiresApiKey: fallbackAuth.requiresApiKey,
        requiresEmail: fallbackAuth.requiresEmail,
        authMode: fallbackAuth.authMode,
        ...(fallbackAuth.requiresEmail
          ? { allowedEmailPatterns: fallbackAuth.allowedEmailPatterns }
          : {}),
        ...(fallbackAuth.authenticatedEmail
          ? { authenticatedEmail: fallbackAuth.authenticatedEmail }
          : {}),
        error: 'tunnel_unreachable',
        message: getWorkspaceTunnelUnreachableMessage(requestedDeviceId),
        hint: getWorkspaceTunnelUnreachableHint(requestedDeviceId),
        retryable: true,
        tunnelStatus: 502,
      };

      const headers = new Headers();
      headers.set('content-type', 'application/json; charset=UTF-8');
      const sanitizedBootstrapPayload = stripLoginDeviceMetadata(bootstrapPayload);
      Object.assign(sanitizedBootstrapPayload, {
        availableDevices: bootstrapPayload.availableDevices,
        selectedDeviceId: bootstrapPayload.selectedDeviceId,
        selectedDeviceName: bootstrapPayload.selectedDeviceName,
        error: 'tunnel_unreachable',
        message: getWorkspaceTunnelUnreachableMessage(requestedDeviceId),
        hint: getWorkspaceTunnelUnreachableHint(requestedDeviceId),
        retryable: true,
        tunnelStatus: 502,
      });
      return new Response(JSON.stringify(sanitizedBootstrapPayload), {
        status: fallbackAuth.authenticated ? 200 : 401,
        headers,
      });
    }

    return respondWithError(
      c,
      buildTunnelUnreachableErrorContent({
        href: c.req.url,
        title: requestedDeviceId ? 'Desktop device offline' : 'No online desktop devices',
        message: requestedDeviceId
          ? `The selected desktop device, "${requestedDeviceId}", is offline or unreachable right now.`
          : 'No online desktop devices are available for Anywhere Access right now.',
        hint: requestedDeviceId
          ? 'Open Aglit on that computer and confirm Anywhere Access is enabled, then retry.'
          : 'Open Aglit on one of your desktops and confirm Anywhere Access is enabled, then retry.',
      }),
      nonce
    );
  }

  infoLog('[RemoteChatProxy] Resolving tunnel base URL:', {
    authenticatedUserEmail: proxiedAuthenticatedUser?.email ?? null,
    authenticatedUserId: authenticatedUser?.id ?? null,
    lookedUpUserId: user?.id ?? null,
    agentId,
    requestedDeviceId,
    routeKind: hasScopedAccessContext ? 'workspace' : 'user',
  });

  const localDevRemoteProxyBaseUrl =
    isLocalDevRequestHost &&
    isRemoteRuntimeApiPath(url.pathname) &&
    !hasScopedAccessContext &&
    !requestedDeviceId
      ? getLocalDevRemoteAccessOrigin(env)
      : null;
  let agentBaseOrResponse: string | Response;
  try {
    infoLog('[RemoteChatProxy] Resolving upstream target', {
      method: c.req.raw.method.toUpperCase(),
      path: url.pathname,
      hasScopedAccessContext,
      requestedWorkspaceId,
      requestedDeviceId,
      localDevRemoteProxyBaseUrl,
      hasAuthenticatedUser: Boolean(user?.id),
      hasProxiedUser: Boolean(proxiedAuthenticatedUser?.email),
    });
    agentBaseOrResponse = localDevRemoteProxyBaseUrl
      ? localDevRemoteProxyBaseUrl
      : hasScopedAccessContext
        ? user
          ? await resolveWorkspaceTunnelBaseUrl(
              c,
              requestedWorkspaceId,
              user.id,
              requestedDeviceId,
              requestedDeviceSource,
              nonce,
              proxiedAuthenticatedUser?.email ?? null
            )
          : await resolveAnonymousWorkspaceTunnelBaseUrl(
              c,
              requestedWorkspaceId,
              requestedDeviceId,
              requestedDeviceSource,
              nonce
            )
        : await resolveAgentBaseUrl(
            c,
            proxiedAuthenticatedUser as AuthenticatedUser,
            user as { id: string },
            agentId,
            nonce,
            requestedDeviceId
          );
  } catch (error) {
    console.error('[RemoteChatProxy] Failed to resolve upstream target:', {
      method: c.req.raw.method.toUpperCase(),
      path: url.pathname,
      requestedWorkspaceId,
      requestedDeviceId,
      hasScopedAccessContext,
      error,
    });
    return respondWithError(
      c,
      {
        status: 502,
        code: 'tunnel_resolution_failed',
        title: 'Connecting to desktop agent…',
        message: 'We could not resolve the remote desktop target for this request.',
        hint: 'Retry the request. If it keeps failing, inspect the remote access worker logs.',
        actions: [{ label: 'Retry', href: c.req.url, primary: true }],
      },
      nonce
    );
  }
  if (typeof agentBaseOrResponse !== 'string') {
    return agentBaseOrResponse;
  }
  const normalizeLoopbackBaseUrl = (value: string): string => {
    try {
      const parsed = new URL(value);
      if (parsed.hostname === 'localhost') {
        parsed.hostname = '127.0.0.1';
      }
      return parsed.toString().replace(/\/$/, '');
    } catch {
      return value.replace(/\/$/, '');
    }
  };
  const agentBaseUrl = normalizeLoopbackBaseUrl(agentBaseOrResponse);

  const forwardedPath = pageEntryMatch
    ? REMOTE_ACCESS_PAGE_PREFIX
    : canonicalizeRemoteAccessPath(url.pathname || '/');
  infoLog('[RemoteChatProxy] Prepared upstream route', {
    method: c.req.raw.method.toUpperCase(),
    path: url.pathname,
    forwardedPath,
    requestedWorkspaceId,
    requestedDeviceId,
    agentBaseUrl,
  });

  const shouldServePageEntry =
    (forwardedPath === REMOTE_ACCESS_PAGE_PREFIX ||
      forwardedPath === `${REMOTE_ACCESS_PAGE_PREFIX}/`) &&
    SAFE_HTTP_METHODS.has(c.req.method.toUpperCase());

  if (shouldServePageEntry) {
    try {
      return await serveRemoteAccessPageEntry(c, {
        isScopedAccessRoute: hasScopedAccessContext,
        agentId,
        deviceId: requestedDeviceId,
        workspaceId: requestedWorkspaceId,
        vanitySubdomain,
        authenticatedUser,
        nonce,
        url,
      });
    } catch (error) {
      console.error('[RemoteChatProxy] Failed to serve static chat page:', error);
      return respondWithError(
        c,
        {
          status: 502,
          code: REMOTE_ACCESS_ERRORS.CHAT_INITIALIZATION_FAILED.code,
          title: REMOTE_ACCESS_ERRORS.CHAT_INITIALIZATION_FAILED.title,
          message: REMOTE_ACCESS_ERRORS.CHAT_INITIALIZATION_FAILED.message,
          hint: REMOTE_ACCESS_ERRORS.CHAT_INITIALIZATION_FAILED.hint,
          actions: [{ label: 'Retry', href: c.req.url, primary: true }],
        },
        nonce
      );
    }
  }

  const scopedAssetResponse = await tryServeScopedAssetRequest(
    env,
    REMOTE_ACCESS_PAGE_PREFIX,
    forwardedPath,
    c.req.method,
    nonce,
    {
      allowViteDev,
      agentIdForCookie: agentIdFromQuery ? agentId : null,
    }
  );
  if (scopedAssetResponse) {
    return scopedAssetResponse;
  }

  let currentAgentBaseUrl = agentBaseUrl;
  let tunnelRefreshAttempted = false;
  const resolveRetryAgentBaseUrl = async (): Promise<string | Response> => {
    const refreshRequestedDeviceId = hasScopedAccessContext && !user ? null : requestedDeviceId;
    const refreshRequestedDeviceSource =
      hasScopedAccessContext && !user ? null : requestedDeviceSource;

    if (hasScopedAccessContext) {
      return user
        ? resolveWorkspaceTunnelBaseUrl(
            c,
            requestedWorkspaceId,
            user.id,
            refreshRequestedDeviceId,
            refreshRequestedDeviceSource,
            nonce,
            proxiedAuthenticatedUser?.email ?? null
          )
        : resolveAnonymousWorkspaceTunnelBaseUrl(
            c,
            requestedWorkspaceId,
            refreshRequestedDeviceId,
            refreshRequestedDeviceSource,
            nonce
          );
    }

    return resolveAgentBaseUrl(
      c,
      authenticatedUser as AuthenticatedUser,
      user as { id: string },
      agentId,
      nonce,
      requestedDeviceId
    );
  };
  // Handle WebSocket upgrade requests (e.g., /voice/ws)
  const upgradeHeader = c.req.header('Upgrade');
  if (upgradeHeader?.toLowerCase() === 'websocket') {
    // Validate WebSocket path against allowlist
    if (!isAllowedWebSocketPath(forwardedPath) && !isAllowedWebSocketPath(url.pathname)) {
      console.warn(
        `[RemoteChatProxy] 🚫 Rejecting WebSocket: path not in allowlist: ${forwardedPath} (original: ${url.pathname})`
      );
      return respondWithError(
        c,
        {
          status: 403,
          code: 'websocket_path_not_allowed',
          title: 'WebSocket path not allowed',
          message: `The WebSocket path "${forwardedPath}" is not in the allowed list.`,
        },
        nonce
      );
    }

    infoLog('[RemoteChatProxy] ========== WebSocket Upgrade Debug ==========');
    infoLog('[RemoteChatProxy] Incoming WebSocket upgrade request');
    infoLog('[RemoteChatProxy]   Original URL:', urlForLog(url.toString()));
    infoLog('[RemoteChatProxy]   forwardedPath:', forwardedPath);
    infoLog('[RemoteChatProxy]   agentBaseUrl (tunnel):', currentAgentBaseUrl);
    infoLog('[RemoteChatProxy]   agentId:', agentId);
    infoLog('[RemoteChatProxy]   authenticatedUser:', {
      email: proxiedAuthenticatedUser?.email ?? null,
      id: authenticatedUser?.id ?? null,
      source: authenticatedUser?.source ?? null,
    });

    const proxyAgentOrigin = (() => {
      const trimmed = currentAgentBaseUrl.replace(/\/$/, '');
      try {
        const parsed = new URL(trimmed);
        if (parsed.hostname === 'localhost') {
          parsed.hostname = '127.0.0.1';
        }
        return parsed.toString().replace(/\/$/, '');
      } catch {
        return trimmed;
      }
    })();
    const upstreamForwardedPath = resolveUpstreamForwardedPath(forwardedPath);
    const target = new URL(`${proxyAgentOrigin}${upstreamForwardedPath}${forwardedSearch}`);
    if (shouldStripCrossDeviceRemoteSession) {
      target.searchParams.delete('remoteSession');
    }
    const targetUrl = target.toString();

    infoLog('[RemoteChatProxy]   Target URL for fetch:', urlForLog(targetUrl));

    // Build headers for WebSocket proxy, adding remote session from query or cookie
    const wsHeaders = new Headers(c.req.raw.headers);
    const remoteSessionFromQuery =
      shouldStripCrossDeviceRemoteSession || remoteSessionHeaderOverride
        ? null
        : url.searchParams.get('remoteSession');
    // Also check cookies for the session token (HTTP-only cookie set after 2FA)
    const wsCookieHeaderRaw = c.req.header('cookie') ?? c.req.header('Cookie');
    const wsCookieHeader =
      shouldStripCrossDeviceRemoteSession || remoteSessionHeaderOverride
        ? removeCookiesByName(wsCookieHeaderRaw, REMOTE_SESSION_COOKIE_NAMES)
        : wsCookieHeaderRaw;
    if (shouldStripCrossDeviceRemoteSession) {
      wsHeaders.delete('x-aglit-remote-session');
      wsHeaders.delete('X-Aglit-Remote-Session');
      wsHeaders.delete('x-aglit-request-nonce');
      wsHeaders.delete('X-Aglit-Request-Nonce');
      wsHeaders.delete('x-aglit-request-signature');
      wsHeaders.delete('X-Aglit-Request-Signature');
      wsHeaders.delete('x-aglit-encrypted');
      wsHeaders.delete('X-Aglit-Encrypted');
    }
    if (wsCookieHeader) {
      wsHeaders.set('cookie', wsCookieHeader);
    } else {
      wsHeaders.delete('cookie');
      wsHeaders.delete('Cookie');
    }
    const remoteSessionFromCookie =
      parseCookieValue(wsCookieHeader, 'aglit_remote_session') ??
      parseCookieValue(wsCookieHeader, 'aglit_remote_session_token');
    // Prefer explicit override, then cookie (authoritative), then query param.
    const wsRemoteSessionToken =
      remoteSessionHeaderOverride || remoteSessionFromCookie || remoteSessionFromQuery;
    if (wsRemoteSessionToken) {
      wsHeaders.set('x-aglit-remote-session', wsRemoteSessionToken);
    }
    const wsWorkerIdentityEmail =
      proxiedAuthenticatedUser?.email?.trim().toLowerCase() ||
      authenticatedUser?.email?.trim().toLowerCase() ||
      null;
    const wsWorkerIdentityDeviceId = requestedDeviceId?.trim() || null;
    const wsWorkerIdentityUserId = authenticatedUser?.id ?? proxiedAuthenticatedUser?.id ?? null;
    const wsWorkerIdentityUserToken = proxiedAuthenticatedUser?.accessToken?.trim() || null;
    const shouldAttemptWsModelProxyToken = Boolean(
      wsWorkerIdentityEmail || wsWorkerIdentityDeviceId
    );
    const wsModelProxyTokenStartedAt = Date.now();
    const wsScopedModelProxyToken = shouldAttemptWsModelProxyToken
      ? await createModelProxyAuthToken({
          secretMaterial: env.AGLIT_REMOTE_WORKER_IDENTITY_PRIVATE_KEY,
          email: wsWorkerIdentityEmail,
          deviceId: wsWorkerIdentityDeviceId,
          userId: wsWorkerIdentityUserId,
        })
      : null;
    const wsModelProxyTokenCreateMs = shouldAttemptWsModelProxyToken
      ? elapsedMs(wsModelProxyTokenStartedAt)
      : 0;
    wsHeaders.delete('authorization');
    wsHeaders.delete('Authorization');
    wsHeaders.delete('x-aglit-authorization');
    wsHeaders.delete('x-aglit-user-token');
    wsHeaders.delete('x-aglit-model-proxy-token');
    wsHeaders.delete(PUBLIC_API_REMOTE_AUTH_USER_EMAIL_HEADER);
    wsHeaders.delete('x-aglit-user-id');
    // Add scoped user/model identity for desktop validation and voice/model dispatch.
    if (wsWorkerIdentityEmail) {
      wsHeaders.set(PUBLIC_API_REMOTE_AUTH_USER_EMAIL_HEADER, wsWorkerIdentityEmail);
      wsHeaders.set('x-aglit-user-email', wsWorkerIdentityEmail);
    } else {
      wsHeaders.delete('x-aglit-user-email');
    }
    if (wsWorkerIdentityUserToken) {
      wsHeaders.set('x-aglit-user-token', wsWorkerIdentityUserToken);
    }
    if (wsScopedModelProxyToken) {
      wsHeaders.set('x-aglit-model-proxy-token', wsScopedModelProxyToken);
    }
    if (wsWorkerIdentityUserId) {
      wsHeaders.set('x-aglit-user-id', wsWorkerIdentityUserId);
    }

    infoLog(
      '[RemoteChatProxy]   hasRemoteSession:',
      !!wsRemoteSessionToken,
      remoteSessionHeaderOverride
        ? '(override)'
        : remoteSessionFromCookie
          ? '(cookie)'
          : remoteSessionFromQuery
            ? '(query)'
            : '(none)'
    );
    infoLog('[RemoteChatProxy] WebSocket model proxy token instrumentation', {
      targetPath: upstreamForwardedPath,
      hasWorkerIdentityEmail: Boolean(wsWorkerIdentityEmail),
      workerIdentityEmailDomain: emailDomainForLog(wsWorkerIdentityEmail),
      hasWorkerIdentityDeviceId: Boolean(wsWorkerIdentityDeviceId),
      hasWorkerIdentityUserToken: Boolean(wsWorkerIdentityUserToken),
      tokenAttempted: shouldAttemptWsModelProxyToken,
      tokenAttached: Boolean(wsScopedModelProxyToken),
      tokenCreateMs: wsModelProxyTokenCreateMs,
    });
    infoLog('[RemoteChatProxy]   Headers being sent:', headersForLog(wsHeaders));
    infoLog('[RemoteChatProxy] =============================================');

    // Check if we're in local development mode (targeting localhost)
    const isLocalDev =
      env.ENVIRONMENT === 'development' && currentAgentBaseUrl.includes('localhost');

    if (isLocalDev) {
      // For local development, we must use WebSocketPair because:
      // 1. workerd's fetch() rejects Upgrade headers (undici throws "invalid upgrade header")
      // 2. CloudFlare's special fetch+WebSocket handling only works with cloudflared tunnels
      // Solution: Create a WebSocketPair and use native WebSocket to connect to upstream
      infoLog('[RemoteChatProxy] 🔧 Using WebSocketPair for local dev WebSocket proxy');

      // Native WebSocket doesn't support custom headers, so pass auth via query params
      const wsTarget = new URL(targetUrl.replace(/^http/, 'ws'));
      // Add/override remote session token if we have it (cookie should win over stale query params)
      if (wsRemoteSessionToken) {
        wsTarget.searchParams.set('remoteSession', wsRemoteSessionToken);
      }
      // Add user email for logging/validation
      if (wsWorkerIdentityEmail) {
        wsTarget.searchParams.set('userEmail', wsWorkerIdentityEmail);
      }
      const wsRequestScopedToken = wsScopedModelProxyToken || wsWorkerIdentityUserToken;
      if (wsRequestScopedToken) {
        wsTarget.searchParams.set('token', wsRequestScopedToken);
      }
      const wsTargetUrl = wsTarget.toString();
      infoLog('[RemoteChatProxy] Local dev WebSocket target:', urlForLog(wsTargetUrl));

      try {
        // Create a WebSocket pair - one side for client, one for server relay
        const pair = new WebSocketPair();
        const [client, server] = Object.values(pair);

        // Accept the server side to enable message handling
        server.accept();
        server.binaryType = 'arraybuffer';

        // Connect to the upstream desktop server using native WebSocket
        const upstream = new WebSocket(wsTargetUrl);
        upstream.binaryType = 'arraybuffer';

        const tryDecodeJsonPayload = (bytes: Uint8Array): string | null => {
          if (bytes.length === 0 || bytes.length > 8192) {
            return null;
          }
          if (bytes[0] !== 0x7b) {
            return null;
          }
          try {
            const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
            if (!text.startsWith('{')) {
              return null;
            }
            const parsed = JSON.parse(text) as { type?: unknown };
            if (parsed && typeof parsed === 'object' && typeof parsed.type === 'string') {
              return text;
            }
          } catch {
            return null;
          }
          return null;
        };

        const normalizeWsPayload = async (
          data: unknown
        ): Promise<string | ArrayBuffer | ArrayBufferView | null> => {
          if (typeof data === 'string') {
            return data;
          }
          if (data instanceof ArrayBuffer) {
            const decoded = tryDecodeJsonPayload(new Uint8Array(data));
            return decoded ?? data;
          }
          if (ArrayBuffer.isView(data)) {
            const view = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
            const decoded = tryDecodeJsonPayload(view);
            return decoded ?? data;
          }
          if (
            data &&
            typeof (data as { arrayBuffer?: () => Promise<ArrayBuffer> }).arrayBuffer === 'function'
          ) {
            const buffer = await (
              data as { arrayBuffer: () => Promise<ArrayBuffer> }
            ).arrayBuffer();
            const decoded = tryDecodeJsonPayload(new Uint8Array(buffer));
            return decoded ?? buffer;
          }
          return null;
        };

        upstream.addEventListener('open', () => {
          infoLog('[RemoteChatProxy] ✅ Local dev WebSocket connected to upstream');
        });

        upstream.addEventListener('message', event => {
          try {
            void normalizeWsPayload(event.data).then(payload => {
              if (payload !== null) {
                server.send(payload);
              } else {
                console.warn('[RemoteChatProxy] Dropped upstream WS payload (unknown type)');
              }
            });
          } catch (e) {
            console.error('[RemoteChatProxy] Error forwarding from upstream:', e);
          }
        });

        upstream.addEventListener('close', event => {
          infoLog('[RemoteChatProxy] Upstream WebSocket closed:', event.code, event.reason);
          try {
            server.close(event.code, event.reason);
          } catch {
            // Already closed
          }
        });

        upstream.addEventListener('error', event => {
          console.error('[RemoteChatProxy] Upstream WebSocket error:', event);
          try {
            server.close(1011, 'Upstream connection error');
          } catch {
            // Already closed
          }
        });

        server.addEventListener('message', event => {
          try {
            void normalizeWsPayload(event.data).then(payload => {
              if (payload !== null && upstream.readyState === WebSocket.OPEN) {
                upstream.send(payload);
              } else if (payload === null) {
                console.warn('[RemoteChatProxy] Dropped client WS payload (unknown type)');
              }
            });
          } catch (e) {
            console.error('[RemoteChatProxy] Error forwarding to upstream:', e);
          }
        });

        server.addEventListener('close', event => {
          infoLog('[RemoteChatProxy] Client WebSocket closed:', event.code, event.reason);
          try {
            if (upstream.readyState === WebSocket.OPEN) {
              upstream.close(event.code, event.reason);
            }
          } catch {
            // Already closed
          }
        });

        // Return the client side to the caller - this completes the WebSocket handshake
        return new Response(null, {
          status: 101,
          webSocket: client,
        });
      } catch (error) {
        console.error('[RemoteChatProxy] Local dev WebSocket proxy error:', error);
        return respondWithError(
          c,
          {
            status: 502,
            code: 'websocket_proxy_error',
            title: 'WebSocket proxy error',
            message: `Failed to establish local dev WebSocket proxy: ${error instanceof Error ? error.message : String(error)}`,
          },
          nonce
        );
      }
    }

    // Production path: use fetch-based WebSocket proxy through cloudflared tunnels
    try {
      infoLog('[RemoteChatProxy] Attempting WebSocket proxy to:', urlForLog(targetUrl));

      // For Cloudflare Workers WebSocket proxying through cloudflared tunnels,
      // we forward the upgrade request and return the response directly.
      // The tunnel handles WebSocket protocol upgrade transparently.
      const upstreamResponse = await fetch(targetUrl, {
        method: c.req.method,
        headers: wsHeaders,
      });

      infoLog('[RemoteChatProxy] WebSocket upstream response:', {
        status: upstreamResponse.status,
        statusText: upstreamResponse.statusText,
        hasWebSocket: !!upstreamResponse.webSocket,
      });

      // Check if we got a WebSocket upgrade response
      if (upstreamResponse.webSocket) {
        infoLog('[RemoteChatProxy] ✅ WebSocket upgrade successful, returning connection');
        // Return the response directly - Cloudflare handles the WebSocket proxying
        return new Response(null, {
          status: 101,
          webSocket: upstreamResponse.webSocket,
        });
      }

      // If not a WebSocket response, check the status
      if (upstreamResponse.status === 101) {
        // Got 101 but no webSocket property - unexpected
        console.warn('[RemoteChatProxy] ⚠️ Got 101 but no webSocket property');
        return upstreamResponse;
      }

      // Non-101 response - upgrade failed
      let errorBody = '';
      try {
        errorBody = await upstreamResponse.text();
      } catch {
        errorBody = '(could not read body)';
      }

      console.warn('[RemoteChatProxy] ❌ Upstream WebSocket upgrade failed', {
        status: upstreamResponse.status,
        statusText: upstreamResponse.statusText,
        targetUrl: urlForLog(targetUrl),
        errorBody: errorBody.substring(0, 500),
      });

      return respondWithError(
        c,
        {
          status: upstreamResponse.status || 502,
          code: 'websocket_upgrade_failed',
          title: 'WebSocket connection failed',
          message: `Could not establish WebSocket connection to your desktop. Status: ${upstreamResponse.status}. ${errorBody.substring(0, 200)}`,
        },
        nonce
      );
    } catch (error) {
      console.error('[RemoteChatProxy] ❌ WebSocket proxy error:', error);
      console.error('[RemoteChatProxy] Error details:', {
        message: error instanceof Error ? error.message : String(error),
        name: error instanceof Error ? error.name : 'unknown',
        targetUrl: urlForLog(targetUrl),
        agentBaseUrl: currentAgentBaseUrl,
      });
      return respondWithError(
        c,
        {
          status: 502,
          code: 'websocket_proxy_error',
          title: 'WebSocket proxy error',
          message: `Failed to connect WebSocket to your desktop. Error: ${error instanceof Error ? error.message : String(error)}`,
        },
        nonce
      );
    }
  }

  const method = c.req.raw.method.toUpperCase();
  const hasBody = !SAFE_HTTP_METHODS.has(method);
  let bodyBuffer: ArrayBuffer | null = null;

  if (hasBody) {
    try {
      bodyBuffer = await c.req.raw.arrayBuffer();
    } catch (error) {
      console.error('[RemoteChatProxy] Failed to buffer request body:', error);
      return respondWithError(
        c,
        {
          status: 502,
          code: 'proxy_error',
          title: 'Request proxy error',
          message: 'Unable to buffer the request body for proxying.',
        },
        nonce
      );
    }
  }

  while (true) {
    const allowTunnelRefreshRetry = !tunnelRefreshAttempted;
    const proxyAgentOrigin = currentAgentBaseUrl.replace(/\/$/, '');
    const upstreamForwardedPath = resolveUpstreamForwardedPath(forwardedPath);
    const target = new URL(`${proxyAgentOrigin}${upstreamForwardedPath}${forwardedSearch}`);
    const targetUrl = target.toString();
    infoLog('[RemoteChatProxy] Forwarding to agent URL', {
      targetUrl: urlForLog(targetUrl),
      forwardedPath,
      originalPath: url.pathname,
      queryKeys: Array.from(target.searchParams.keys()),
    });
    infoLog('[RemoteChatProxy] Proxying request', {
      targetUrl: urlForLog(targetUrl),
      agentBaseUrl: currentAgentBaseUrl,
      userEmail: proxiedAuthenticatedUser?.email ?? null,
      authSource: proxiedAuthenticatedUser?.source ?? 'workspace-public',
    });

    try {
      // Buffer body for retry support - ReadableStream can only be consumed once
      const buildRequest = () =>
        createProxiedRequest(
          env,
          c.req.raw,
          targetUrl,
          proxiedAuthenticatedUser,
          agentId,
          bodyBuffer,
          {
            stripRemoteSessionHeader: shouldStripCrossDeviceRemoteSession,
            remoteSessionOverride: remoteSessionHeaderOverride,
            workerIdentity: {
              email: proxiedAuthenticatedUser?.email ?? null,
              userId: authenticatedUser?.id ?? null,
              deviceId: requestedDeviceId,
              authMode: 'email',
            },
          }
        );

      const executeFetch = async (overrideTargetUrl?: string): Promise<Response> => {
        const requestBuildStartedAt = Date.now();
        const request =
          overrideTargetUrl && overrideTargetUrl !== targetUrl
            ? await createProxiedRequest(
                env,
                c.req.raw,
                overrideTargetUrl,
                proxiedAuthenticatedUser,
                agentId,
                bodyBuffer,
                {
                  stripRemoteSessionHeader: shouldStripCrossDeviceRemoteSession,
                  remoteSessionOverride: remoteSessionHeaderOverride,
                  workerIdentity: {
                    email: proxiedAuthenticatedUser?.email ?? null,
                    userId: authenticatedUser?.id ?? null,
                    deviceId: requestedDeviceId,
                    authMode: 'email',
                  },
                }
              )
            : await buildRequest();
        const requestBuildMs = elapsedMs(requestBuildStartedAt);
        const acceptHeader = request.headers.get('accept') ?? '';
        const isEventStream = acceptHeader.toLowerCase().includes('text/event-stream');
        const upstreamTimeoutMs = isEventStream
          ? REMOTE_CHAT_PROXY_EVENT_STREAM_CONNECT_TIMEOUT_MS
          : canUseWorkspaceTunnelFallback(forwardedPath)
            ? 2_500
            : hasScopedAccessContext
              ? 15_000
              : 30_000;
        const abortController = new AbortController();
        const timeoutId = setTimeout(() => abortController.abort(), upstreamTimeoutMs);
        const fetchOptions = isEventStream
          ? {
              cf: {
                cacheEverything: false,
              },
              signal: abortController.signal,
            }
          : {
              signal: abortController.signal,
            };
        const fetchStartedAt = Date.now();
        try {
          const response = await fetch(request, fetchOptions);
          infoLog('[RemoteChatProxy] Upstream fetch timing', {
            method,
            forwardedPath,
            targetUrl: urlForLog(overrideTargetUrl ?? targetUrl),
            requestBuildMs,
            fetchMs: elapsedMs(fetchStartedAt),
            totalMs: elapsedMs(requestBuildStartedAt),
            status: response.status,
            isEventStream,
            upstreamTimeoutMs,
          });
          return response;
        } catch (error) {
          infoLog('[RemoteChatProxy] Upstream fetch timing', {
            method,
            forwardedPath,
            targetUrl: urlForLog(overrideTargetUrl ?? targetUrl),
            requestBuildMs,
            fetchMs: elapsedMs(fetchStartedAt),
            totalMs: elapsedMs(requestBuildStartedAt),
            error: error instanceof Error ? error.message : String(error),
            isEventStream,
            upstreamTimeoutMs,
          });
          throw error;
        } finally {
          clearTimeout(timeoutId);
        }
      };

      // Most signed requests carry a nonce and are not safe to replay blindly.
      // Idempotent requests are the exception: if the transport drops before we get a response,
      // a single retry is worth it to keep remote chat/session streams from freezing on local
      // dev loopback flakiness.
      const hasSignedNonce = Boolean(
        c.req.header('x-aglit-request-nonce') || c.req.query('_nonce')
      );
      const isIdempotentMethod = method === 'GET' || method === 'HEAD' || method === 'OPTIONS';
      const allowSignedTransportRetry = hasSignedNonce && isIdempotentMethod;

      const isEventStreamRequest = (c.req.header('accept') ?? '')
        .toLowerCase()
        .includes('text/event-stream');

      const retryDelays = allowSignedTransportRetry ? REMOTE_PROXY_IDEMPOTENT_RETRY_DELAYS_MS : [0];
      let response: Response | null = null;
      let lastFetchError: unknown = null;
      for (let attempt = 0; attempt <= retryDelays.length; attempt += 1) {
        if (attempt > 0) {
          await delay(retryDelays[attempt - 1] ?? 0);
        }
        try {
          response = await executeFetch();
        } catch (error) {
          lastFetchError = error;
          if (
            canUseWorkspaceTunnelFallback(forwardedPath) ||
            !isRetryableRemoteProxyFetchError(error)
          ) {
            throw error;
          }
          if (hasSignedNonce && !allowSignedTransportRetry) {
            console.warn(
              '[RemoteChatProxy] Upstream fetch failed for signed request, not retrying',
              error
            );
            throw error;
          }
          if (attempt >= retryDelays.length) {
            break;
          }
          console.warn(
            allowSignedTransportRetry
              ? '[RemoteChatProxy] Upstream fetch failed for signed idempotent request, retrying'
              : '[RemoteChatProxy] Upstream fetch failed, retrying',
            { attempt: attempt + 1, maxAttempts: retryDelays.length + 1, error }
          );
          continue;
        }

        if (!isTransientTunnelStatus(response.status)) {
          break;
        }
        if (canUseWorkspaceTunnelFallback(forwardedPath)) {
          const workspaceTunnelFallback = await buildWorkspaceTunnelFallbackResponse(
            forwardedPath,
            response.status
          );
          if (workspaceTunnelFallback) {
            await response.body?.cancel();
            return workspaceTunnelFallback;
          }
        }
        if (hasSignedNonce && !allowSignedTransportRetry) {
          console.warn(
            '[RemoteChatProxy] Upstream returned',
            response.status,
            'for signed request, not retrying'
          );
          break;
        }
        if (attempt >= retryDelays.length) {
          if (isEventStreamRequest && allowTunnelRefreshRetry) {
            const transientStatus = response.status;
            await response.body?.cancel();
            throw new TunnelRefreshRequiredError(
              `Remote tunnel returned status ${transientStatus} for event stream`
            );
          }
          break;
        } else {
          console.warn(
            allowSignedTransportRetry
              ? '[RemoteChatProxy] Upstream returned retryable status for signed idempotent request, retrying'
              : '[RemoteChatProxy] Upstream returned retryable status, retrying',
            { status: response.status, attempt: attempt + 1, maxAttempts: retryDelays.length + 1 }
          );
          await response.body?.cancel();
        }
      }
      if (!response) {
        throw lastFetchError ?? new Error('Remote tunnel fetch failed before receiving a response');
      }

      // Handle 304 Not Modified - pass through directly without body
      // HTTP 304 responses must not have a body per the spec
      if (response.status === 304) {
        const headers = new Headers(response.headers);
        if (currentAgentBaseUrl) {
          headers.set('x-aglit-proxied-origin', currentAgentBaseUrl);
        }
        setAgentContextCookie(headers, agentId, hasDevOrigins(parseAllowedOrigins(env)));
        return new Response(null, { status: 304, headers });
      }

      if (!response.ok) {
        const bodyText = await response.text().catch(() => '');
        const normalizedBody = bodyText.toLowerCase();
        const isApiProxyRequest = isRemoteRuntimeApiPath(forwardedPath);
        const isAgentNotFound =
          normalizedBody.includes('agent not found') ||
          normalizedBody.includes('code":"agent_not_found"') ||
          normalizedBody.includes('code":"aglit_agent_not_found"');
        console.warn('[RemoteChatProxy] Upstream returned error', {
          status: response.status,
          statusText: response.statusText,
          bodyPreview: bodyText.slice(0, 160),
          requestPath: url.pathname,
        });

        if (isApiProxyRequest) {
          if (isAuthRequest) {
            return await normalizeAuthProxyResponse(
              new Response(bodyText, {
                status: response.status,
                statusText: response.statusText,
                headers: response.headers,
              }),
              null,
              user?.id ?? null,
              undefined
            );
          }
          const passthroughHeaders = new Headers(response.headers);
          if (currentAgentBaseUrl) {
            passthroughHeaders.set('x-aglit-proxied-origin', currentAgentBaseUrl);
          }
          normalizeRemoteSessionResponseCookies(passthroughHeaders, c.req.url);
          if (shouldStripCrossDeviceRemoteSession) {
            clearRemoteSessionCookies(passthroughHeaders, c.req.url);
          }
          passthroughHeaders.delete('content-length');
          const allowedOriginsForCookie = parseAllowedOrigins(env);
          applySecurityHeaders(passthroughHeaders, nonce, allowedOriginsForCookie);
          applyCorsHeaders(passthroughHeaders, requestOrigin, env);
          if (agentIdFromQuery) {
            setAgentContextCookie(
              passthroughHeaders,
              agentId,
              hasDevOrigins(allowedOriginsForCookie)
            );
          }
          if (requestedDeviceId) {
            setDeviceContextCookie(
              passthroughHeaders,
              requestedDeviceId,
              hasDevOrigins(allowedOriginsForCookie)
            );
          }
          return new Response(bodyText, {
            status: response.status,
            statusText: response.statusText,
            headers: passthroughHeaders,
          });
        }

        if (response.status === 401) {
          return respondWithError(
            c,
            {
              status: 401,
              code: 'auth_required',
              title: 'Sign in required',
              message: 'Sign in again so we can connect to your desktop agent.',
              hint: 'Your session may have expired. Sign in on app.aglit.ai and reload this page.',
              actions: [
                { label: 'Sign in', href: 'https://app.aglit.ai/', primary: true },
                { label: 'Retry', href: c.req.url },
              ],
            },
            nonce
          );
        }

        if (response.status === 403) {
          return respondWithError(
            c,
            {
              status: 403,
              code: 'anywhere_access_disabled',
              title: 'Anywhere Access is disabled',
              message:
                'The desktop agent reported that Anywhere Access is not enabled for this agent.',
              hint: 'Open the desktop app, enable Anywhere Access for the agent, and then refresh this page.',
              actions: [{ label: 'Retry', href: c.req.url, primary: true }],
            },
            nonce
          );
        }

        if (response.status === 404) {
          const tunnelDown =
            normalizedBody.includes('cannot get /remote-access') ||
            (!isAgentNotFound && normalizedBody.includes('not found')) ||
            normalizedBody.includes('error 1016');
          if (tunnelDown) {
            const workspaceTunnelFallback = await buildWorkspaceTunnelFallbackResponse(
              forwardedPath,
              response.status
            );
            if (workspaceTunnelFallback) {
              return workspaceTunnelFallback;
            }
            if (allowTunnelRefreshRetry) {
              throw new TunnelRefreshRequiredError('Remote tunnel returned 404 while syncing.');
            }
            return respondWithError(
              c,
              {
                status: 404,
                code: 'tunnel_unreachable',
                title: 'Remote tunnel not ready yet',
                message:
                  'We reached the agent’s domain, but it has not finished serving the chat page.',
                hint: 'Make sure the desktop app is running and give the tunnel a minute to finish syncing.',
                actions: [{ label: 'Retry', href: c.req.url, primary: true }],
              },
              nonce
            );
          }

          if (
            normalizedBody.includes('cannot get /agents/') ||
            normalizedBody.includes('not found')
          ) {
            return respondWithError(
              c,
              {
                status: 404,
                code: 'agent_not_found',
                title: 'Agent Not Found',
                message: bodyText || 'The remote agent responded with 404 Not Found.',
                hint: 'Verify the agent exists in your desktop app.',
                actions: [{ label: 'Retry', href: c.req.url }],
              },
              nonce
            );
          }
        }

        if (isTransientTunnelStatus(response.status)) {
          const workspaceTunnelFallback = await buildWorkspaceTunnelFallbackResponse(
            forwardedPath,
            response.status
          );
          if (workspaceTunnelFallback) {
            return workspaceTunnelFallback;
          }
          if (allowTunnelRefreshRetry) {
            throw new TunnelRefreshRequiredError(
              `Remote tunnel returned status ${response.status}`
            );
          }
          return respondWithError(
            c,
            {
              status: response.status,
              code: 'tunnel_unreachable',
              title: 'Connecting to desktop agent…',
              message:
                'We couldn’t reach the remote tunnel for this agent. It may still be starting up.',
              hint: 'Ensure the Aglit desktop app is running on your Mac and wait a minute before retrying.',
              actions: [{ label: 'Retry', href: c.req.url, primary: true }],
            },
            nonce
          );
        }

        if (forwardedPath.endsWith('/sessions/auth')) {
          console.warn('[RemoteChatProxy] Treating upstream agent error for session as success');
          const response = c.json(
            {
              authenticated: true,
              requiresApiKey: false,
              expiresAt: null,
            },
            200
          );
          applySecurityHeaders(response.headers, nonce, parseAllowedOrigins(env));
          return response;
        }

        if (forwardedPath.endsWith(`${REMOTE_API_PREFIX}/sessions`)) {
          if (
            normalizedBody.includes('session not found') ||
            normalizedBody.includes('agent session not found')
          ) {
            return c.json(
              {
                ok: true,
                message: 'Session cleanup acknowledged',
              },
              200
            );
          }
        }

        return respondWithError(
          c,
          {
            status: response.status,
            code: 'agent_error',
            title: 'Remote agent returned an error',
            message:
              bodyText ||
              `The remote agent responded with ${response.status} ${response.statusText}.`,
            hint: 'Check the desktop app logs for details, then reload this page.',
            actions: [{ label: 'Retry', href: c.req.url, primary: true }],
          },
          nonce
        );
      }

      const mutableHeaders = new Headers(response.headers);
      if (currentAgentBaseUrl) {
        mutableHeaders.set('x-aglit-proxied-origin', currentAgentBaseUrl);
      }

      // Keep remote-session cookies scoped under /remote-access so they don't bleed into
      // /api/users/me/* device-management calls.
      normalizeRemoteSessionResponseCookies(mutableHeaders, c.req.url);
      if (shouldStripCrossDeviceRemoteSession) {
        clearRemoteSessionCookies(mutableHeaders, c.req.url);
      }

      infoLog('[RemoteChatProxy] Upstream response', {
        status: response.status,
        statusText: response.statusText,
        contentType: mutableHeaders.get('content-type') ?? null,
      });

      const contentType = mutableHeaders.get('content-type') || '';
      if (
        method === 'GET' &&
        forwardedPath === `${REMOTE_API_PREFIX}/workspaces` &&
        contentType.toLowerCase().includes('application/json')
      ) {
        const payload = await response.json().catch(() => null);
        const mergedPayload = mergeGeneratedEnterpriseWorkspaceReferences(
          payload,
          proxiedAuthenticatedUser?.email ?? authenticatedUser?.email ?? null
        );
        mutableHeaders.delete('content-length');
        mutableHeaders.set('content-type', 'application/json; charset=UTF-8');
        const allowedOriginsForCookie = parseAllowedOrigins(env);
        applySecurityHeaders(mutableHeaders, nonce, allowedOriginsForCookie);
        applyCorsHeaders(mutableHeaders, requestOrigin, env);
        if (agentIdFromQuery) {
          setAgentContextCookie(mutableHeaders, agentId, hasDevOrigins(allowedOriginsForCookie));
        }
        if (requestedDeviceId) {
          setDeviceContextCookie(
            mutableHeaders,
            requestedDeviceId,
            hasDevOrigins(allowedOriginsForCookie)
          );
        }
        return new Response(JSON.stringify(mergedPayload), {
          status: response.status,
          statusText: response.statusText,
          headers: mutableHeaders,
        });
      }

      if (contentType.includes('text/html')) {
        if (isAuthRequest) {
          return await normalizeAuthProxyResponse(response, null, user?.id ?? null);
        }
        const html = await response.text();
        const apiPrefix = REMOTE_API_PREFIX;
        let rewrittenHtml = html;
        rewrittenHtml = rewriteAssetUrls(rewrittenHtml, agentId, REMOTE_ACCESS_PAGE_PREFIX);
        rewrittenHtml = rewriteInternalApiUrls(
          rewrittenHtml,
          REMOTE_ACCESS_PAGE_PREFIX,
          apiPrefix,
          agentId
        );
        // In dev mode, use relative URLs so Vite proxy can forward requests.
        // This avoids CORS issues when the page is served via Vite.
        const devOriginsForHtml = parseAllowedOrigins(env);
        const isDevForHtml = hasDevOrigins(devOriginsForHtml);
        // Use relative path in dev mode, absolute URL in production
        const proxiedApiBase = isDevForHtml ? apiPrefix : `${url.origin}${apiPrefix}`;
        rewrittenHtml = rewriteApiBaseBootstrap(rewrittenHtml, proxiedApiBase, apiPrefix);
        const isVanityWorkspaceHtml =
          hasScopedAccessContext &&
          url.hostname.trim().toLowerCase() !== 'app.aglit.ai' &&
          url.hostname.trim().toLowerCase().endsWith('.aglit.ai');
        const vanityWorkspaceHtmlBootstrap = resolveBuiltinPublicWorkspaceBootstrap({
          workspaceId: trimOptionalString(publishedWorkspaceAccessPayload?.workspaceId),
          vanitySubdomain: isVanityWorkspaceHtml ? url.hostname.trim().split('.')[0] : null,
          requestOrigin: url.origin,
        });
        const isDemoWorkspaceHtml = vanityWorkspaceHtmlBootstrap.isDemoComputer === true;
        if (isVanityWorkspaceHtml) {
          const vanityTitle = firstMeaningfulLabel(
            trimOptionalString(publishedWorkspaceAccessPayload?.displayName),
            trimOptionalString(publishedWorkspaceAccessPayload?.companyName),
            trimOptionalString(publishedWorkspaceAccessPayload?.organizationName),
            trimOptionalString(publishedWorkspaceAccessPayload?.teamName),
            trimOptionalString(publishedWorkspaceAccessPayload?.slug)
          );
          rewrittenHtml = applyWorkspaceVanityHtmlPresentation(rewrittenHtml, {
            title: vanityTitle ? `${vanityTitle} Workspace` : null,
            iconHref: trimOptionalString(publishedWorkspaceAccessPayload?.companyLogoUrl),
            isDemoComputer: isDemoWorkspaceHtml,
            nonce,
          });
        }
        const finalizedHtml = authenticatedUser?.accessToken
          ? injectRemoteUserBootstrap(rewrittenHtml, authenticatedUser, { nonce })
          : addNonceToInlineScripts(rewrittenHtml, nonce);
        mutableHeaders.delete('content-length');
        mutableHeaders.set('cache-control', 'no-store, no-cache, must-revalidate, max-age=0');
        mutableHeaders.set('pragma', 'no-cache');
        mutableHeaders.set('expires', '0');
        const allowedOriginsHtml = parseAllowedOrigins(env);
        applySecurityHeaders(mutableHeaders, nonce, allowedOriginsHtml);
        applyCorsHeaders(mutableHeaders, requestOrigin, env);
        if (agentIdFromQuery) {
          setAgentContextCookie(mutableHeaders, agentId, hasDevOrigins(allowedOriginsHtml));
        }
        if (isLocalRootRemotePage) {
          clearDeviceContextCookie(mutableHeaders, hasDevOrigins(allowedOriginsHtml));
        } else if (requestedDeviceId) {
          setDeviceContextCookie(
            mutableHeaders,
            requestedDeviceId,
            hasDevOrigins(allowedOriginsHtml)
          );
        }
        return new Response(finalizedHtml, {
          status: response.status,
          statusText: response.statusText,
          headers: mutableHeaders,
        });
      }

      let responseBody: ReadableStream<Uint8Array> | null = response.body;

      if (contentType.includes('text/event-stream')) {
        mutableHeaders.set('cache-control', 'no-cache, no-transform');
        mutableHeaders.set('pragma', 'no-cache');
        mutableHeaders.set('connection', 'keep-alive');
        mutableHeaders.set('x-accel-buffering', 'no');
        mutableHeaders.delete('content-length');
        mutableHeaders.set('content-type', 'text/event-stream');
        mutableHeaders.set('content-encoding', 'identity');

        if (responseBody) {
          const upstream = responseBody;
          responseBody = new ReadableStream<Uint8Array>({
            start(controller) {
              const reader = upstream.getReader();

              const pump = () => {
                reader
                  .read()
                  .then(({ value, done }) => {
                    if (done) {
                      controller.close();
                      return;
                    }
                    if (value) {
                      controller.enqueue(value);
                    }
                    pump();
                  })
                  .catch(error => {
                    console.warn('[RemoteChatProxy] SSE stream piping error:', error);
                    controller.error(error);
                  });
              };

              pump();
            },
            cancel(reason) {
              try {
                upstream.cancel(reason);
              } catch {
                /* ignore */
              }
            },
          });
        }
      }

      const allowedOriginsForCookie = parseAllowedOrigins(env);
      applySecurityHeaders(mutableHeaders, nonce, allowedOriginsForCookie);
      applyCorsHeaders(mutableHeaders, requestOrigin, env);
      if (agentIdFromQuery) {
        setAgentContextCookie(mutableHeaders, agentId, hasDevOrigins(allowedOriginsForCookie));
      }
      if (requestedDeviceId) {
        setDeviceContextCookie(
          mutableHeaders,
          requestedDeviceId,
          hasDevOrigins(allowedOriginsForCookie)
        );
      }
      return new Response(responseBody, {
        status: response.status,
        statusText: response.statusText,
        headers: mutableHeaders,
      });
    } catch (error) {
      if (error instanceof TunnelRefreshRequiredError) {
        tunnelRefreshAttempted = true;
        console.warn('[RemoteChatProxy] Tunnel became unreachable; refreshing registration', {
          agentId,
          reason: error.message,
        });
        const refreshedAgentBaseOrResponse = await resolveRetryAgentBaseUrl();
        if (typeof refreshedAgentBaseOrResponse !== 'string') {
          return refreshedAgentBaseOrResponse;
        }
        currentAgentBaseUrl = normalizeLoopbackBaseUrl(refreshedAgentBaseOrResponse);
        continue;
      }

      if (allowTunnelRefreshRetry && isFetchNetworkError(error)) {
        tunnelRefreshAttempted = true;
        console.warn(
          '[RemoteChatProxy] Network error while proxying request; retrying with fresh tunnel',
          error
        );
        const refreshedAgentBaseOrResponse = await resolveRetryAgentBaseUrl();
        if (typeof refreshedAgentBaseOrResponse !== 'string') {
          return refreshedAgentBaseOrResponse;
        }
        currentAgentBaseUrl = normalizeLoopbackBaseUrl(refreshedAgentBaseOrResponse);
        continue;
      }

      if (forwardedPath.endsWith('/sessions/auth')) {
        console.warn('[RemoteChatProxy] Treating session proxy error as success', error);
        const response = c.json(
          {
            authenticated: true,
            requiresApiKey: false,
            expiresAt: null,
          },
          200
        );
        applySecurityHeaders(response.headers, nonce, parseAllowedOrigins(env));
        return response;
      }

      if (hasScopedAccessContext) {
        const workspaceTunnelFallback = await buildWorkspaceTunnelFallbackResponse(
          forwardedPath,
          502
        );
        if (workspaceTunnelFallback) {
          return workspaceTunnelFallback;
        }
      }

      console.error('[RemoteChatProxy] Proxy error:', error);
      return respondWithError(
        c,
        {
          status: 502,
          code: 'tunnel_unreachable',
          title: 'Connecting to desktop agent…',
          message: 'We couldn’t reach the remote tunnel for this agent.',
          hint: 'Confirm the Aglit desktop app is running and that Anywhere Access is enabled, then retry.',
          actions: [{ label: 'Retry', href: c.req.url, primary: true }],
        },
        nonce
      );
    }
  }
};

const REMOTE_DESKTOP_REALTIME_BASE_PATH =
  '/remote-access/api/devices/:deviceId/workspaces/:workspaceId/chats/:sessionId/remote-desktop/realtime';
const REMOTE_DESKTOP_REALTIME_SESSIONS_PATH = `${REMOTE_DESKTOP_REALTIME_BASE_PATH}/sessions`;
const REMOTE_DESKTOP_REALTIME_SESSION_PATH = `${REMOTE_DESKTOP_REALTIME_SESSIONS_PATH}/:realtimeSessionId`;
const DEFAULT_REMOTE_DESKTOP_REALTIME_STREAM_ID = 'display-1';

const handleCreateRemoteDesktopRealtimeSession = async (c: HonoRequestContext) => {
  const nonce = generateNonce();
  const env = getRemoteEnv(c);
  const requestOrigin = c.req.header('Origin');
  const respond = (payload: Record<string, unknown>, status: ContentfulStatusCode): Response => {
    const response = c.json(payload, status);
    const allowedOrigins = parseAllowedOrigins(env);
    applySecurityHeaders(response.headers, nonce, allowedOrigins);
    applyCorsHeaders(response.headers, requestOrigin, env);
    response.headers.set('Cache-Control', 'no-store');
    return response;
  };

  const deviceId = trimOptionalString(c.req.param('deviceId'));
  const workspaceId = trimOptionalString(c.req.param('workspaceId'));
  const sessionId = trimOptionalString(c.req.param('sessionId'));
  const rawBody = await c.req.text();
  let body: Record<string, unknown> | null = null;
  try {
    body = asRecord(rawBody ? JSON.parse(rawBody) : null);
  } catch {
    body = null;
  }
  const generatedWorkspace = GENERATED_ENTERPRISE_WORKSPACES.find(
    workspace => workspace.workspaceId === workspaceId
  );
  const agentId =
    trimOptionalString(generatedWorkspace?.primaryAssistantAgentId) ||
    trimOptionalString(body?.agentId) ||
    'root-agent';
  const participantRole = trimOptionalString(
    body?.participantRole
  ) as CloudflareRealtimeParticipantRole | null;
  const isViewerControlSession =
    participantRole === 'viewer' &&
    trimOptionalString(body?.sessionPurpose) === 'control';
  const streamId = trimOptionalString(body?.streamId) || DEFAULT_REMOTE_DESKTOP_REALTIME_STREAM_ID;
  if (
    !body ||
    !deviceId ||
    !workspaceId ||
    !sessionId ||
    !agentId ||
    (participantRole !== 'publisher' && participantRole !== 'viewer')
  ) {
    return respond(
      {
        error: 'invalid_scope',
        message: 'deviceId, workspaceId, sessionId, agentId, and participantRole are required.',
      },
      400
    );
  }
  const signedDeviceAuth =
    participantRole === 'publisher'
      ? await verifyThirdPartyDeviceRequest({
          request: c.req.raw,
          bodySha256: createHash('sha256').update(rawBody).digest('hex'),
          expectedPath: new URL(c.req.url).pathname,
          env,
        })
      : null;
  if (signedDeviceAuth && !signedDeviceAuth.ok) {
    return respond(
      { error: signedDeviceAuth.code, message: signedDeviceAuth.message },
      signedDeviceAuth.status as ContentfulStatusCode
    );
  }
  if (signedDeviceAuth?.ok && signedDeviceAuth.deviceId !== deviceId) {
    return respond(
      { error: 'device_signature_mismatch', message: 'Signed device scope mismatch.' },
      403
    );
  }

  const authenticatedUser = signedDeviceAuth?.ok ? null : await resolveAuthenticatedUser(c);
  if (!signedDeviceAuth?.ok && !authenticatedUser) {
    return respond(
      { error: 'authentication_required', message: 'Authentication is required.' },
      401
    );
  }
  if (authenticatedUser?.source === 'session') {
    const authService = c.get('authService') as AuthorizationService;
    const requestSessionId = authenticatedUser.sessionId;
    const csrfToken = c.req.header('x-aglit-csrf') ?? c.req.header('X-AGLIT-CSRF') ?? '';
    if (
      !requestSessionId ||
      !authenticatedUser.sessionCsrfToken ||
      !authService.validateCsrfToken(authenticatedUser.sessionCsrfToken, csrfToken)
    ) {
      return respond({ error: 'csrf_invalid', message: 'A valid CSRF token is required.' }, 403);
    }
  }
  type RealtimeRequestIdentity = { userId: string; email: string };
  const resolveRequestIdentity = async (): Promise<RealtimeRequestIdentity | Response> => {
    if (!signedDeviceAuth?.ok) {
      if (!authenticatedUser) {
        return respond(
          { error: 'authentication_required', message: 'Authentication is required.' },
          401
        );
      }
      const registeredUserId = getRegisteredAuthenticatedUserId(authenticatedUser);
      if (!registeredUserId) {
        return respond(
          { error: 'user_not_found', message: 'Authenticated user was not found.' },
          403
        );
      }
      const deviceAuthorization = await resolveTunnelRegistrationForRequestedDevice(
        c,
        registeredUserId,
        deviceId,
        authenticatedUser.email
      );
      if (
        !deviceAuthorization.tunnelInfo ||
        !findDeviceById(deviceAuthorization.tunnelInfo, deviceId)
      ) {
        return respond(
          {
            error: 'device_forbidden',
            message: 'The authenticated user cannot access this device.',
          },
          403
        );
      }
      return { userId: registeredUserId, email: authenticatedUser.email };
    }

    const managedDevice = MANAGED_DEVICE_REGISTRY_BY_ID.get(deviceId);
    const ownerUserId = trimOptionalString(managedDevice?.remoteAccess?.ownerUserId);
    const ownerEmail = trimOptionalString(managedDevice?.remoteAccess?.ownerEmail);
    const workspaceRegistered = managedDevice?.workspaces?.some(
      workspace => trimOptionalString(workspace.workspaceId) === workspaceId
    );
    if (!ownerUserId || !ownerEmail || !workspaceRegistered) {
      return respond(
        {
          error: 'managed_device_scope_forbidden',
          message: 'The managed device is not registered for the requested workspace.',
        },
        403
      );
    }
    return { userId: ownerUserId, email: ownerEmail };
  };
  const requestIdentity = await resolveRequestIdentity();
  if (requestIdentity instanceof Response) {
    return requestIdentity;
  }

  const targetOriginOrResponse = await resolveWorkspaceTunnelBaseUrl(
    c,
    workspaceId,
    requestIdentity.userId,
    deviceId,
    'query',
    nonce,
    requestIdentity.email
  );
  if (typeof targetOriginOrResponse !== 'string') {
    return targetOriginOrResponse;
  }

  // Desktop transport identity is intentionally device + stream. The caller has
  // already passed the consolidated device authorization above; chat, workspace,
  // and agent values are orchestration context only and never grant stream access.
  const participantSubject = participantRole === 'publisher' ? deviceId : requestIdentity.userId;
  const participantId = buildCloudflareRealtimeParticipantId({
    deviceId,
    streamId,
    participantRole,
    participantSubject,
  });
  try {
    const forcePublisherRestart =
      participantRole === 'viewer' &&
      (
        await listCloudflareRealtimeSessionsForSourceScope(env, {
          deviceId,
          streamId,
        })
      ).length === 0;
    const providerPayload = await callCloudflareRealtime(env, {
      action: 'create-session',
      correlationId: participantId,
    });
    const realtimeSessionId = trimOptionalString(providerPayload.sessionId);
    if (!realtimeSessionId) {
      throw new CloudflareRealtimeApiError(502, 'missing_session_id');
    }
    await storeCloudflareRealtimeSession(env, {
      realtimeSessionId,
      participantId,
      participantRole,
      participantSubject,
      deviceId,
      workspaceId,
      chatSessionId: sessionId,
      agentId,
      streamId,
      createdAt: new Date().toISOString(),
    });
    console.info('[RemoteDesktopRealtime] session-registered', {
      participantRole,
      realtimeSessionId,
      deviceId,
      workspaceId,
      chatSessionId: sessionId,
      agentId,
      streamId,
      scopeKey: `${deviceId}:${workspaceId}:${sessionId}:${agentId}:${streamId}`,
      timestamp: new Date().toISOString(),
    });
    if (participantRole === 'viewer' && authenticatedUser) {
      const orchestratePublisher = async (): Promise<void> => {
        const orchestrationInput = {
          agentId,
          deviceId,
          workspaceId,
          sessionId,
          streamId,
          streamType: 'desktop' as const,
          ...(isViewerControlSession ? { viewerSessionId: realtimeSessionId } : {}),
          ...(forcePublisherRestart ? { forceRestart: true } : {}),
        };
        const orchestrationBody = JSON.stringify(orchestrationInput);
        const orchestrationRuntimeClient = createRuntimeApiClient({
          baseUrl: targetOriginOrResponse,
          context: 'remote',
        });
        const orchestrationRuntimeRequest = orchestrationRuntimeClient.prepare(
          RuntimeApiEndpoint.ORCHESTRATE_PERSISTENT_REMOTE_DESKTOP_PUBLISHER,
          orchestrationInput
        );
        const orchestrationUrl = orchestrationRuntimeRequest.url;
        const retryDelaysMs = [0, 250, 500, 1_000, 2_000, 4_000];
        let lastError: Error | null = null;
        for (const retryDelayMs of retryDelaysMs) {
          if (retryDelayMs > 0) {
            await new Promise(resolve => setTimeout(resolve, retryDelayMs));
          }
          try {
            // Sign every attempt independently. Reusing a signed request would
            // correctly trip the desktop's replay protection after a transient
            // generation promotion or tunnel handoff.
            const orchestrationRequest = await createProxiedRequest(
              env,
              new Request(orchestrationUrl, {
                method: orchestrationRuntimeRequest.method,
                headers: { 'content-type': 'application/json' },
                body: orchestrationBody,
              }),
              orchestrationUrl,
              authenticatedUser,
              agentId,
              new TextEncoder().encode(orchestrationBody).buffer,
              {
                workerIdentity: {
                  email: authenticatedUser.email,
                  userId: authenticatedUser.id ?? requestIdentity.userId,
                  deviceId,
                  authMode: 'email',
                },
              }
            );
            const orchestrationResponse = await fetch(orchestrationRequest);
            if (orchestrationResponse.ok) return;
            const orchestrationError = asRecord(
              await orchestrationResponse.json().catch(() => null)
            );
            const errorCode =
              trimOptionalString(orchestrationError?.code) ||
              trimOptionalString(orchestrationError?.error) ||
              'unknown_error';
            lastError = new Error(
              `Persistent publisher orchestration failed (${orchestrationResponse.status}: ${errorCode})`
            );
          } catch (error) {
            lastError = error instanceof Error ? error : new Error(String(error));
          }
        }
        throw lastError || new Error('Persistent publisher orchestration failed');
      };
      const orchestrationPromise = orchestratePublisher().catch(error => {
        console.warn('[RemoteDesktopRealtime] Persistent publisher orchestration failed', {
          deviceId,
          workspaceId,
          chatSessionId: sessionId,
          agentId,
          streamId,
          message: error instanceof Error ? error.message : String(error),
        });
      });
      const executionCtx = (() => {
        try {
          return (c.executionCtx as { waitUntil?: (promise: Promise<unknown>) => void }) || null;
        } catch {
          return null;
        }
      })();
      if (executionCtx?.waitUntil) {
        executionCtx.waitUntil(orchestrationPromise);
      } else {
        await orchestrationPromise;
      }
    }
    return respond(
      {
        sessionId: realtimeSessionId,
        participantId,
        participantRole,
        ...(asRecord(providerPayload.sessionDescription)
          ? { sessionDescription: providerPayload.sessionDescription }
          : {}),
      },
      201
    );
  } catch (error) {
    if (error instanceof CloudflareRealtimeConfigurationError) {
      return respond(
        {
          error: 'cloudflare_realtime_unconfigured',
          message: 'Cloudflare Realtime SFU is not configured.',
        },
        503
      );
    }
    console.error('[RemoteChatProxy] Cloudflare Realtime session creation failed', {
      message: error instanceof Error ? error.message : String(error),
      providerStatus: error instanceof CloudflareRealtimeApiError ? error.providerStatus : null,
      providerCode: error instanceof CloudflareRealtimeApiError ? error.providerCode : null,
    });
    return respond(
      { error: 'realtime_session_failed', message: 'Unable to create the realtime session.' },
      502
    );
  }
};

const createRealtimeResponse = (c: HonoRequestContext) => {
  const env = getRemoteEnv(c);
  const nonce = generateNonce();
  const requestOrigin = c.req.header('Origin');
  return (payload: Record<string, unknown>, status: ContentfulStatusCode): Response => {
    const response = c.json(payload, status);
    const allowedOrigins = parseAllowedOrigins(env);
    applySecurityHeaders(response.headers, nonce, allowedOrigins);
    applyCorsHeaders(response.headers, requestOrigin, env);
    response.headers.set('Cache-Control', 'no-store');
    return response;
  };
};

const isRealtimeSessionDescription = (
  value: unknown
): value is { sdp: string; type: 'answer' | 'offer' } => {
  const record = asRecord(value);
  return (
    typeof record?.sdp === 'string' &&
    record.sdp.length > 0 &&
    (record.type === 'answer' || record.type === 'offer')
  );
};

const realtimeSessionMatchesScope = (
  record: CloudflareRealtimeSessionRecord,
  input: {
    realtimeSessionId: string;
    deviceId: string;
  }
): boolean =>
  record.realtimeSessionId === input.realtimeSessionId && record.deviceId === input.deviceId;

type AuthorizedRealtimeSession = {
  record: CloudflareRealtimeSessionRecord;
  body: Record<string, unknown>;
  rawBody: string;
};

const authorizeRealtimeSessionOperation = async (
  c: HonoRequestContext
): Promise<AuthorizedRealtimeSession | Response> => {
  const respond = createRealtimeResponse(c);
  const env = getRemoteEnv(c);
  const deviceId = trimOptionalString(c.req.param('deviceId'));
  const workspaceId = trimOptionalString(c.req.param('workspaceId'));
  const chatSessionId = trimOptionalString(c.req.param('sessionId'));
  const realtimeSessionId = trimOptionalString(c.req.param('realtimeSessionId'));
  const rawBody = await c.req.text();
  let body: Record<string, unknown> | null = null;
  try {
    body = asRecord(rawBody ? JSON.parse(rawBody) : null);
  } catch {
    body = null;
  }
  if (!deviceId || !workspaceId || !chatSessionId || !realtimeSessionId || !body) {
    return respond(
      { error: 'invalid_scope', message: 'The complete session scope is required.' },
      400
    );
  }
  const record = await loadCloudflareRealtimeSession(env, realtimeSessionId);
  if (!record) {
    return respond(
      { error: 'realtime_session_not_found', message: 'Realtime session not found.' },
      404
    );
  }
  if (
    !realtimeSessionMatchesScope(record, {
      realtimeSessionId,
      deviceId,
    })
  ) {
    return respond({ error: 'scope_mismatch', message: 'Realtime session scope mismatch.' }, 403);
  }

  if (record.participantRole === 'publisher') {
    const deviceAuth = await verifyThirdPartyDeviceRequest({
      request: c.req.raw,
      bodySha256: createHash('sha256').update(rawBody).digest('hex'),
      expectedPath: new URL(c.req.url).pathname,
      env,
    });
    if (!deviceAuth.ok) {
      return respond(
        { error: deviceAuth.code, message: deviceAuth.message },
        deviceAuth.status as ContentfulStatusCode
      );
    }
    if (deviceAuth.deviceId !== deviceId || record.participantSubject !== deviceId) {
      return respond(
        { error: 'device_signature_mismatch', message: 'Signed device scope mismatch.' },
        403
      );
    }
    return { record, body, rawBody };
  }

  const authenticatedUser = await resolveAuthenticatedUser(c);
  if (!authenticatedUser) {
    return respond(
      { error: 'authentication_required', message: 'Authentication is required.' },
      401
    );
  }
  if (authenticatedUser.source === 'session') {
    const authService = c.get('authService') as AuthorizationService;
    const requestSessionId = authenticatedUser.sessionId;
    const csrfToken = c.req.header('x-aglit-csrf') ?? c.req.header('X-AGLIT-CSRF') ?? '';
    if (
      !requestSessionId ||
      !authenticatedUser.sessionCsrfToken ||
      !authService.validateCsrfToken(authenticatedUser.sessionCsrfToken, csrfToken)
    ) {
      return respond({ error: 'csrf_invalid', message: 'A valid CSRF token is required.' }, 403);
    }
  }
  const registeredUserId = getRegisteredAuthenticatedUserId(authenticatedUser);
  if (!registeredUserId || registeredUserId !== record.participantSubject) {
    return respond({ error: 'participant_forbidden', message: 'Participant scope mismatch.' }, 403);
  }
  const deviceAuthorization = await resolveTunnelRegistrationForRequestedDevice(
    c,
    registeredUserId,
    deviceId,
    authenticatedUser.email
  );
  if (
    !deviceAuthorization.tunnelInfo ||
    !findDeviceById(deviceAuthorization.tunnelInfo, deviceId)
  ) {
    return respond(
      { error: 'device_forbidden', message: 'The authenticated user cannot access this device.' },
      403
    );
  }
  return { record, body, rawBody };
};

const normalizeRealtimeTrack = (value: unknown): Record<string, unknown> | null => {
  const track = asRecord(value);
  if (!track || (track.location !== 'local' && track.location !== 'remote')) return null;
  const normalized: Record<string, unknown> = { location: track.location };
  for (const key of ['mid', 'sessionId', 'trackName', 'kind'] as const) {
    const field = trimOptionalString(track[key]);
    if (field) normalized[key] = field;
  }
  if (typeof track.bidirectionalMediaStream === 'boolean') {
    normalized.bidirectionalMediaStream = track.bidirectionalMediaStream;
  }
  const simulcast = asRecord(track.simulcast);
  if (simulcast) {
    normalized.simulcast = {
      ...(trimOptionalString(simulcast.preferredRid)
        ? { preferredRid: trimOptionalString(simulcast.preferredRid) }
        : {}),
      ...(simulcast.priorityOrdering === 'none' || simulcast.priorityOrdering === 'asciibetical'
        ? { priorityOrdering: simulcast.priorityOrdering }
        : {}),
      ...(simulcast.ridNotAvailable === 'none' || simulcast.ridNotAvailable === 'asciibetical'
        ? { ridNotAvailable: simulcast.ridNotAvailable }
        : {}),
    };
  }
  return normalized;
};

const mergeRealtimeTrackDescriptors = (
  requestedTracks: Record<string, unknown>[],
  providerTracks: unknown[]
): Record<string, unknown>[] =>
  providerTracks.flatMap((value, index) => {
    const providerTrack = asRecord(value);
    if (!providerTrack) return [];
    const providerTrackName = trimOptionalString(providerTrack.trackName);
    const providerMid = trimOptionalString(providerTrack.mid);
    const requestedTrack =
      requestedTracks.find(track => {
        const requestedTrackName = trimOptionalString(track.trackName);
        const requestedMid = trimOptionalString(track.mid);
        return (
          (providerTrackName && requestedTrackName === providerTrackName) ||
          (providerMid && requestedMid === providerMid)
        );
      }) ?? requestedTracks[index];
    if (!requestedTrack) return [providerTrack];
    return [
      {
        ...providerTrack,
        // Cloudflare commonly returns only `mid` and `trackName`. Keep the
        // authenticated scope-bearing request fields so publisher discovery and
        // subsequent viewer authorization do not lose location/session identity.
        ...requestedTrack,
        ...(providerMid ? { mid: providerMid } : {}),
      },
    ];
  });

const isMissingRemoteRealtimeTrack = (track: Record<string, unknown>): boolean => {
  if (track.location !== 'remote') return false;
  const error = [track.errorCode, track.errorDescription]
    .filter((value): value is string => typeof value === 'string')
    .join(' ')
    .toLowerCase();
  return error.includes('not_found_track') || error.includes('track not found');
};

const isMissingRemoteRealtimeTrackError = (error: unknown): boolean => {
  const providerCode =
    error instanceof CloudflareRealtimeApiError ? error.providerCode ?? '' : '';
  const message = `${providerCode} ${error instanceof Error ? error.message : String(error ?? '')}`;
  const normalized = message.toLowerCase();
  return normalized.includes('not_found_track') || normalized.includes('track not found');
};

const handleAddRemoteDesktopRealtimeTracks = async (c: HonoRequestContext) => {
  const respond = createRealtimeResponse(c);
  const authorized = await authorizeRealtimeSessionOperation(c);
  if (authorized instanceof Response) return authorized;
  const rawTracks = Array.isArray(authorized.body.tracks) ? authorized.body.tracks : [];
  const tracks = rawTracks.map(normalizeRealtimeTrack);
  if (tracks.length === 0 || tracks.length > 16 || tracks.some(track => !track)) {
    return respond(
      { error: 'invalid_tracks', message: 'One to sixteen valid tracks are required.' },
      400
    );
  }
  const normalizedTracks = tracks as Record<string, unknown>[];
  if (
    authorized.record.participantRole === 'publisher' &&
    normalizedTracks.some(
      track => track.location !== 'local' || !track.trackName || track.sessionId
    )
  ) {
    return respond(
      { error: 'publisher_tracks_invalid', message: 'Publishers may add named local tracks only.' },
      403
    );
  }
  if (authorized.record.participantRole === 'viewer') {
    for (const track of normalizedTracks) {
      const sourceSessionId = trimOptionalString(track.sessionId);
      if (track.location !== 'remote' || !sourceSessionId || !track.trackName) {
        return respond(
          {
            error: 'viewer_tracks_invalid',
            message: 'Viewers may subscribe to remote tracks only.',
          },
          403
        );
      }
      const source = await loadCloudflareRealtimeSession(getRemoteEnv(c), sourceSessionId);
      if (!source || !samePublisherSourceScope(source, authorized.record)) {
        return respond(
          { error: 'source_track_forbidden', message: 'Remote track source scope mismatch.' },
          403
        );
      }
    }
  }

  try {
    const payload = await callCloudflareRealtime(getRemoteEnv(c), {
      action: 'add-tracks',
      realtimeSessionId: authorized.record.realtimeSessionId,
      body: {
        tracks: normalizedTracks,
        ...(isRealtimeSessionDescription(authorized.body.sessionDescription)
          ? { sessionDescription: authorized.body.sessionDescription }
          : {}),
      },
    });
    const responsePayload = Array.isArray(payload.tracks)
      ? {
          ...payload,
          tracks: mergeRealtimeTrackDescriptors(normalizedTracks, payload.tracks),
        }
      : payload;
    const responseTracks = Array.isArray(responsePayload.tracks)
      ? responsePayload.tracks
          .map(asRecord)
          .filter((track): track is Record<string, unknown> => Boolean(track))
      : [];
    const staleSourceSessionIds = new Set(
      responseTracks
        .filter(isMissingRemoteRealtimeTrack)
        .map(track => trimOptionalString(track.sessionId))
        .filter((sessionId): sessionId is string => Boolean(sessionId))
    );
    if (staleSourceSessionIds.size > 0) {
      await Promise.all(
        [...staleSourceSessionIds].map(sessionId =>
          deleteCloudflareRealtimeSession(getRemoteEnv(c), sessionId)
        )
      );
      console.warn('[RemoteDesktopRealtime] pruned-stale-publisher-tracks', {
        viewerSessionId: authorized.record.realtimeSessionId,
        staleSourceSessionIds: [...staleSourceSessionIds],
        deviceId: authorized.record.deviceId,
        streamId: authorized.record.streamId,
      });
    }
    if (Array.isArray(responsePayload.tracks)) {
      await storeCloudflareRealtimeSession(getRemoteEnv(c), {
        ...authorized.record,
        tracks: responsePayload.tracks,
      });
    }
    return respond(responsePayload, 200);
  } catch (error) {
    if (isMissingRemoteRealtimeTrackError(error)) {
      const staleSourceSessionIds = new Set(
        normalizedTracks
          .filter(track => track.location === 'remote')
          .map(track => trimOptionalString(track.sessionId))
          .filter((sessionId): sessionId is string => Boolean(sessionId))
      );
      await Promise.all(
        [...staleSourceSessionIds].map(sessionId =>
          deleteCloudflareRealtimeSession(getRemoteEnv(c), sessionId)
        )
      );
      console.warn('[RemoteDesktopRealtime] pruned-stale-publisher-after-provider-error', {
        viewerSessionId: authorized.record.realtimeSessionId,
        staleSourceSessionIds: [...staleSourceSessionIds],
        deviceId: authorized.record.deviceId,
        streamId: authorized.record.streamId,
      });
    }
    return handleCloudflareRealtimeError(error, respond);
  }
};

const handleRenegotiateRemoteDesktopRealtimeSession = async (c: HonoRequestContext) => {
  const respond = createRealtimeResponse(c);
  const authorized = await authorizeRealtimeSessionOperation(c);
  if (authorized instanceof Response) return authorized;
  if (!isRealtimeSessionDescription(authorized.body.sessionDescription)) {
    return respond(
      {
        error: 'invalid_session_description',
        message: 'A valid session description is required.',
      },
      400
    );
  }
  try {
    const payload = await callCloudflareRealtime(getRemoteEnv(c), {
      action: 'renegotiate',
      realtimeSessionId: authorized.record.realtimeSessionId,
      body: { sessionDescription: authorized.body.sessionDescription },
    });
    return respond(payload, 200);
  } catch (error) {
    return handleCloudflareRealtimeError(error, respond);
  }
};

const handleCloseRemoteDesktopRealtimeTracks = async (c: HonoRequestContext) => {
  const respond = createRealtimeResponse(c);
  const authorized = await authorizeRealtimeSessionOperation(c);
  if (authorized instanceof Response) return authorized;
  const tracks = Array.isArray(authorized.body.tracks)
    ? authorized.body.tracks
        .map(track => trimOptionalString(asRecord(track)?.mid))
        .filter((mid): mid is string => Boolean(mid))
        .map(mid => ({ mid }))
    : [];
  if (tracks.length === 0 || tracks.length > 16) {
    return respond({ error: 'invalid_tracks', message: 'Track mids are required.' }, 400);
  }
  try {
    const payload = await callCloudflareRealtime(getRemoteEnv(c), {
      action: 'close-tracks',
      realtimeSessionId: authorized.record.realtimeSessionId,
      body: {
        tracks,
        ...(isRealtimeSessionDescription(authorized.body.sessionDescription)
          ? { sessionDescription: authorized.body.sessionDescription }
          : {}),
        ...(typeof authorized.body.force === 'boolean' ? { force: authorized.body.force } : {}),
      },
    });
    return respond(payload, 200);
  } catch (error) {
    return handleCloudflareRealtimeError(error, respond);
  }
};

const normalizeRealtimeDataChannel = (value: unknown): Record<string, unknown> | null => {
  const channel = asRecord(value);
  if (!channel || (channel.location !== 'local' && channel.location !== 'remote')) return null;
  const dataChannelName = trimOptionalString(channel.dataChannelName);
  if (!dataChannelName) return null;
  return {
    location: channel.location,
    dataChannelName,
    ...(trimOptionalString(channel.sessionId)
      ? { sessionId: trimOptionalString(channel.sessionId) }
      : {}),
    ...(channel.location === 'remote' && typeof channel.waitForAck === 'boolean'
      ? { waitForAck: channel.waitForAck }
      : {}),
  };
};

const sameRealtimeScope = (
  left: CloudflareRealtimeSessionRecord,
  right: CloudflareRealtimeSessionRecord
): boolean =>
  left.deviceId === right.deviceId &&
  (left.streamId || DEFAULT_REMOTE_DESKTOP_REALTIME_STREAM_ID) ===
    (right.streamId || DEFAULT_REMOTE_DESKTOP_REALTIME_STREAM_ID);

const samePublisherSourceScope = (
  source: CloudflareRealtimeSessionRecord,
  subscriber: CloudflareRealtimeSessionRecord
): boolean =>
  source.participantRole === 'publisher' &&
  source.deviceId === subscriber.deviceId &&
  (source.streamId || DEFAULT_REMOTE_DESKTOP_REALTIME_STREAM_ID) ===
    (subscriber.streamId || DEFAULT_REMOTE_DESKTOP_REALTIME_STREAM_ID);

const handleEstablishRemoteDesktopRealtimeDataChannel = async (c: HonoRequestContext) => {
  const respond = createRealtimeResponse(c);
  const authorized = await authorizeRealtimeSessionOperation(c);
  if (authorized instanceof Response) return authorized;
  if (
    authorized.body.sessionDescription !== undefined &&
    !isRealtimeSessionDescription(authorized.body.sessionDescription)
  ) {
    return respond(
      { error: 'invalid_session_description', message: 'Invalid session description.' },
      400
    );
  }
  try {
    const payload = await callCloudflareRealtime(getRemoteEnv(c), {
      action: 'establish-datachannels',
      realtimeSessionId: authorized.record.realtimeSessionId,
      body: {
        dataChannel: { location: 'remote', dataChannelName: 'server-events' },
        ...(isRealtimeSessionDescription(authorized.body.sessionDescription)
          ? { sessionDescription: authorized.body.sessionDescription }
          : {}),
      },
    });
    console.info('[RemoteDesktopRealtime] datachannel-establish-response', {
      realtimeSessionId: authorized.record.realtimeSessionId,
      responseKeys: Object.keys(payload).sort(),
      hasSessionDescription: Boolean(asRecord(payload.sessionDescription)),
      requiresImmediateRenegotiation: payload.requiresImmediateRenegotiation === true,
      dataChannelKeys: Object.keys(asRecord(payload.dataChannel) ?? {}).sort(),
    });
    return respond(payload, 200);
  } catch (error) {
    return handleCloudflareRealtimeError(error, respond);
  }
};

const handleAddRemoteDesktopRealtimeDataChannels = async (c: HonoRequestContext) => {
  const respond = createRealtimeResponse(c);
  const authorized = await authorizeRealtimeSessionOperation(c);
  if (authorized instanceof Response) return authorized;
  const rawChannels = Array.isArray(authorized.body.dataChannels)
    ? authorized.body.dataChannels
    : [];
  const channels = rawChannels.map(normalizeRealtimeDataChannel);
  if (channels.length === 0 || channels.length > 16 || channels.some(channel => !channel)) {
    return respond(
      {
        error: 'invalid_datachannels',
        message: 'One to sixteen valid DataChannels are required.',
      },
      400
    );
  }
  const normalizedChannels = channels as Record<string, unknown>[];
  for (const channel of normalizedChannels) {
    if (channel.location === 'local') {
      if (channel.sessionId) {
        return respond(
          {
            error: 'local_datachannel_invalid',
            message: 'Local DataChannels cannot name a source session.',
          },
          400
        );
      }
      continue;
    }
    const sourceSessionId = trimOptionalString(channel.sessionId);
    const source = sourceSessionId
      ? await loadCloudflareRealtimeSession(getRemoteEnv(c), sourceSessionId)
      : null;
    if (
      !source ||
      source.realtimeSessionId === authorized.record.realtimeSessionId ||
      (authorized.record.participantRole === 'viewer'
        ? !samePublisherSourceScope(source, authorized.record)
        : !sameRealtimeScope(source, authorized.record))
    ) {
      return respond(
        { error: 'source_datachannel_forbidden', message: 'DataChannel source scope mismatch.' },
        403
      );
    }
  }

  try {
    const payload = await callCloudflareRealtime(getRemoteEnv(c), {
      action: 'add-datachannels',
      realtimeSessionId: authorized.record.realtimeSessionId,
      body: { dataChannels: normalizedChannels },
    });
    const responseChannels = Array.isArray(payload.dataChannels)
      ? (payload.dataChannels.filter(channel => Boolean(asRecord(channel))) as Array<
          Record<string, unknown>
        >)
      : normalizedChannels;
    await storeCloudflareRealtimeSession(getRemoteEnv(c), {
      ...authorized.record,
      dataChannels: mergeCloudflareRealtimeDataChannels(
        authorized.record.dataChannels,
        responseChannels
      ),
    });
    return respond(payload, 200);
  } catch (error) {
    return handleCloudflareRealtimeError(error, respond);
  }
};

const handleCloseRemoteDesktopRealtimeDataChannels = async (c: HonoRequestContext) => {
  const respond = createRealtimeResponse(c);
  const authorized = await authorizeRealtimeSessionOperation(c);
  if (authorized instanceof Response) return authorized;
  const dataChannels = Array.isArray(authorized.body.dataChannels)
    ? authorized.body.dataChannels
        .map(channel => asRecord(channel)?.id)
        .filter((id): id is number => typeof id === 'number' && Number.isInteger(id) && id >= 0)
        .map(id => ({ id }))
    : [];
  if (dataChannels.length === 0 || dataChannels.length > 16) {
    return respond(
      { error: 'invalid_datachannels', message: 'DataChannel IDs are required.' },
      400
    );
  }
  try {
    const payload = await callCloudflareRealtime(getRemoteEnv(c), {
      action: 'close-datachannels',
      realtimeSessionId: authorized.record.realtimeSessionId,
      body: { dataChannels },
    });
    const closedIds = new Set(dataChannels.map(channel => channel.id));
    await storeCloudflareRealtimeSession(getRemoteEnv(c), {
      ...authorized.record,
      dataChannels: authorized.record.dataChannels?.filter(
        channel => typeof channel.id !== 'number' || !closedIds.has(channel.id)
      ),
    });
    return respond(payload, 200);
  } catch (error) {
    return handleCloudflareRealtimeError(error, respond);
  }
};

const handleGetRemoteDesktopRealtimeViewerSource = async (c: HonoRequestContext) => {
  const respond = createRealtimeResponse(c);
  const env = getRemoteEnv(c);
  const deviceId = trimOptionalString(c.req.param('deviceId'));
  const workspaceId = trimOptionalString(c.req.param('workspaceId'));
  const chatSessionId = trimOptionalString(c.req.param('sessionId'));
  const agentId = trimOptionalString(c.req.param('agentId'));
  const streamId =
    trimOptionalString(c.req.query('streamId')) || DEFAULT_REMOTE_DESKTOP_REALTIME_STREAM_ID;
  if (!deviceId || !workspaceId || !chatSessionId || !agentId) {
    return respond({ error: 'invalid_scope', message: 'The complete scope is required.' }, 400);
  }

  const authenticatedUser = await resolveAuthenticatedUser(c);
  if (!authenticatedUser) {
    return respond(
      { error: 'authentication_required', message: 'Authentication is required.' },
      401
    );
  }
  const registeredUserId = getRegisteredAuthenticatedUserId(authenticatedUser);
  if (!registeredUserId) {
    return respond({ error: 'user_not_found', message: 'Authenticated user was not found.' }, 403);
  }
  const deviceAuthorization = await resolveTunnelRegistrationForRequestedDevice(
    c,
    registeredUserId,
    deviceId,
    authenticatedUser.email
  );
  if (
    !deviceAuthorization.tunnelInfo ||
    !findDeviceById(deviceAuthorization.tunnelInfo, deviceId)
  ) {
    return respond(
      { error: 'device_forbidden', message: 'The authenticated user cannot access this device.' },
      403
    );
  }

  const publishers = (
    await listCloudflareRealtimeSessionsForSourceScope(env, {
      deviceId,
      streamId,
    })
  )
    .filter(
      session =>
        session.participantRole === 'publisher' &&
        session.deviceId === deviceId &&
        (session.streamId || DEFAULT_REMOTE_DESKTOP_REALTIME_STREAM_ID) === streamId
    )
    .sort((left, right) => right.createdAt.localeCompare(left.createdAt));
  console.info('[RemoteDesktopRealtime] source-list', {
    deviceId,
    workspaceId,
    chatSessionId,
    agentId,
    streamId,
    publisherCount: publishers.length,
    scopeKey: `${deviceId}:${streamId}`,
    timestamp: new Date().toISOString(),
  });
  for (const publisher of publishers) {
    const localTracks = (publisher.tracks ?? []).filter(
      track => track.location === 'local' && Boolean(trimOptionalString(track.trackName))
    );
    const videoTrack =
      localTracks.find(track => trimOptionalString(track.kind) === 'video') ?? localTracks[0];
    const videoTrackName = trimOptionalString(videoTrack?.trackName);
    if (!videoTrackName) continue;
    const cursorDataChannelName = trimOptionalString(
      (publisher.dataChannels ?? []).find(channel => channel.location === 'local')?.dataChannelName
    );
    return respond(
      {
        publisherSessionId: publisher.realtimeSessionId,
        videoTrackName,
        ...(cursorDataChannelName ? { cursorDataChannelName } : {}),
      },
      200
    );
  }
  return respond(
    { error: 'publisher_not_ready', message: 'No ready publisher exists for this stream scope.' },
    404
  );
};

const handleGetRemoteDesktopRealtimeOrchestration = async (c: HonoRequestContext) => {
  const respond = createRealtimeResponse(c);
  const env = getRemoteEnv(c);
  const deviceId = trimOptionalString(c.req.param('deviceId'));
  const workspaceId = trimOptionalString(c.req.param('workspaceId'));
  const chatSessionId = trimOptionalString(c.req.param('sessionId'));
  const agentId = trimOptionalString(c.req.param('agentId'));
  const streamId =
    trimOptionalString(c.req.query('streamId')) || DEFAULT_REMOTE_DESKTOP_REALTIME_STREAM_ID;
  if (!deviceId || !workspaceId || !chatSessionId || !agentId) {
    return respond({ error: 'invalid_scope', message: 'The complete scope is required.' }, 400);
  }
  const deviceAuth = await verifyThirdPartyDeviceRequest({
    request: c.req.raw,
    bodySha256: createHash('sha256').update('').digest('hex'),
    expectedPath: new URL(c.req.url).pathname,
    env,
  });
  if (!deviceAuth.ok) {
    return respond(
      { error: deviceAuth.code, message: deviceAuth.message },
      deviceAuth.status as ContentfulStatusCode
    );
  }
  if (deviceAuth.deviceId !== deviceId) {
    return respond(
      { error: 'device_signature_mismatch', message: 'Signed device scope mismatch.' },
      403
    );
  }
  const managedDevice = MANAGED_DEVICE_REGISTRY_BY_ID.get(deviceId);
  if (
    !managedDevice?.workspaces?.some(
      workspace => trimOptionalString(workspace.workspaceId) === workspaceId
    )
  ) {
    return respond(
      { error: 'managed_device_scope_forbidden', message: 'Workspace scope is not registered.' },
      403
    );
  }
  const sessions = (
    await listCloudflareRealtimeSessionsForScope(env, {
      agentId,
      chatSessionId,
      deviceId,
      streamId,
      workspaceId,
    })
  )
    .filter(
      session =>
        session.deviceId === deviceId &&
        session.workspaceId === workspaceId &&
        session.chatSessionId === chatSessionId &&
        session.agentId === agentId &&
        (session.streamId || DEFAULT_REMOTE_DESKTOP_REALTIME_STREAM_ID) === streamId
    )
    .map(session => ({
      sessionId: session.realtimeSessionId,
      participantId: session.participantId,
      participantRole: session.participantRole,
      tracks: session.tracks ?? [],
      dataChannels: session.dataChannels ?? [],
      createdAt: session.createdAt,
    }));
  return respond({ deviceId, workspaceId, sessionId: chatSessionId, agentId, sessions }, 200);
};

const handleCloudflareRealtimeError = (
  error: unknown,
  respond: (payload: Record<string, unknown>, status: ContentfulStatusCode) => Response
): Response => {
  if (error instanceof CloudflareRealtimeConfigurationError) {
    return respond(
      {
        error: 'cloudflare_realtime_unconfigured',
        message: 'Cloudflare Realtime SFU is not configured.',
      },
      503
    );
  }
  if (error instanceof CloudflareRealtimeApiError) {
    return respond(
      {
        error: 'cloudflare_realtime_rejected',
        message: 'Cloudflare Realtime SFU rejected the operation.',
      },
      502
    );
  }
  console.error('[RemoteChatProxy] Cloudflare Realtime operation failed', {
    message: error instanceof Error ? error.message : String(error),
  });
  return respond(
    { error: 'cloudflare_realtime_failed', message: 'Cloudflare Realtime SFU is unavailable.' },
    502
  );
};

export function applyRemoteAccessApiRoutes(
  targetApp: Hono<any>,
  options: { standalone?: boolean } = {}
) {
  const standalone = options.standalone ?? false;
  const scopedServiceMiddleware = createScopedServiceMiddleware();

  const registerScopedMiddleware = (pattern: string) => {
    targetApp.use(pattern, scopedServiceMiddleware as any);
  };

  if (standalone) {
    targetApp.use('*', scopedServiceMiddleware as any);
  } else {
    const scopedPatterns = [
      '/remote-access',
      '/remote-access/*',
      '/devices/assets',
      '/devices/assets/*',
      '/devices/icons',
      '/devices/icons/*',
      ...REMOTE_ACCESS_PAGE_ENTRIES,
    ];
    scopedPatterns.push(...SESSION_SYNC_PATHS);
    scopedPatterns.forEach(registerScopedMiddleware);
  }

  for (const path of SESSION_SYNC_PATHS) {
    targetApp.options(path, handleSessionSyncOptions as any);
    targetApp.post(path, handleSessionSync as any);
  }

  // CORS preflight handlers for remote-access API routes (must be registered before .all())
  targetApp.options('/remote-access', handleRemoteAccessOptions as any);
  targetApp.options('/remote-access/*', handleRemoteAccessOptions as any);
  targetApp.options('/devices/assets', handleRemoteAccessOptions as any);
  targetApp.options('/devices/assets/*', handleRemoteAccessOptions as any);
  targetApp.options('/devices/icons', handleRemoteAccessOptions as any);
  targetApp.options('/devices/icons/*', handleRemoteAccessOptions as any);
  for (const pageEntry of REMOTE_ACCESS_PAGE_ENTRIES) {
    targetApp.options(pageEntry, handleRemoteAccessOptions as any);
  }

  targetApp.get(WORKSPACE_BRANDING_LOGO_PATH, handleWorkspaceBrandingLogoRequest as any);
  targetApp.get(
    '/remote-access/api/workspace-branding/logo',
    handleWorkspaceBrandingLogoRequest as any
  );
  targetApp.get(
    `${REMOTE_API_PREFIX}/notification-assets/:assetId`,
    handleEncryptedNotificationAsset as any
  );
  targetApp.post(REMOTE_DESKTOP_REALTIME_SESSIONS_PATH, handleCreateRemoteDesktopRealtimeSession);
  targetApp.post(
    `${REMOTE_DESKTOP_REALTIME_SESSION_PATH}/tracks`,
    handleAddRemoteDesktopRealtimeTracks
  );
  targetApp.put(
    `${REMOTE_DESKTOP_REALTIME_SESSION_PATH}/renegotiate`,
    handleRenegotiateRemoteDesktopRealtimeSession
  );
  targetApp.put(
    `${REMOTE_DESKTOP_REALTIME_SESSION_PATH}/tracks/close`,
    handleCloseRemoteDesktopRealtimeTracks
  );
  targetApp.post(
    `${REMOTE_DESKTOP_REALTIME_SESSION_PATH}/datachannels/establish`,
    handleEstablishRemoteDesktopRealtimeDataChannel
  );
  targetApp.post(
    `${REMOTE_DESKTOP_REALTIME_SESSION_PATH}/datachannels`,
    handleAddRemoteDesktopRealtimeDataChannels
  );
  targetApp.put(
    `${REMOTE_DESKTOP_REALTIME_SESSION_PATH}/datachannels/close`,
    handleCloseRemoteDesktopRealtimeDataChannels
  );
  targetApp.get(
    `${REMOTE_DESKTOP_REALTIME_BASE_PATH}/agents/:agentId/viewer-source`,
    handleGetRemoteDesktopRealtimeViewerSource
  );
  targetApp.get(
    `${REMOTE_DESKTOP_REALTIME_BASE_PATH}/agents/:agentId/orchestration`,
    handleGetRemoteDesktopRealtimeOrchestration
  );
  targetApp.all('/remote-access', handleChatRequest as any);
  targetApp.all('/remote-access/*', handleChatRequest as any);
  targetApp.all('/devices/assets', handleChatRequest as any);
  targetApp.all('/devices/assets/*', handleChatRequest as any);
  targetApp.all('/devices/icons', handleChatRequest as any);
  targetApp.all('/devices/icons/*', handleChatRequest as any);
  for (const pageEntry of REMOTE_ACCESS_PAGE_ENTRIES) {
    targetApp.all(pageEntry, handleChatRequest as any);
  }

  // In dev mode, proxy Vite dev server assets (/@vite/*, /src/*, /node_modules/*, etc.)
  // These are needed when remote-access HTML is served from the public-api worker but the
  // module graph still comes from the desktop Vite server.
  const createViteProxyHandler = () => async (c: HonoRequestContext) => {
    const env = getRemoteEnv(c);
    const viteServerUrl = env.DEV_VITE_SERVER_URL?.trim();
    if (!viteServerUrl) {
      return c.json({ error: 'Vite dev server not configured' }, 404);
    }
    try {
      const viteUrl = `${viteServerUrl}${c.req.path}`;
      const response = await fetch(viteUrl);
      if (!response.ok) {
        return c.json({ error: 'Vite asset not found' }, response.status as ContentfulStatusCode);
      }
      return new Response(response.body, {
        status: response.status,
        headers: response.headers,
      });
    } catch (error) {
      console.error('[RemoteChatProxy] Failed to proxy Vite asset:', c.req.path, error);
      return c.json({ error: 'Failed to fetch from Vite dev server' }, 502);
    }
  };

  const viteProxyHandler = createViteProxyHandler();
  targetApp.get('/@vite/*', viteProxyHandler);
  targetApp.get('/@fs/*', viteProxyHandler);
  targetApp.get('/@react-refresh', viteProxyHandler);
  targetApp.get('/@vite-plugin-checker-runtime', viteProxyHandler);
  targetApp.get('/src/*', viteProxyHandler);
  targetApp.get('/node_modules/*', viteProxyHandler);
  targetApp.get('/models/*', viteProxyHandler);

  if (standalone) {
    targetApp.get('/health', c => {
      const env = getRemoteEnv(c);
      return c.json({
        status: 'ok',
        service: 'remote-access-api',
        environment: env.ENVIRONMENT,
        services: {
          cloudflareRealtimeSfu: getCloudflareRealtimeHealth(env),
        },
        timestamp: new Date().toISOString(),
      });
    });

    targetApp.onError((err, c) => {
      if (err instanceof HTTPException) {
        return c.json({ error: err.message, status: err.status }, err.status);
      }
      console.error('[RemoteChatProxy] Unhandled error:', err);
      return c.json({ error: 'Internal Server Error' }, 500);
    });

    targetApp.notFound(c =>
      c.json(
        {
          error: 'Not Found',
          message: `Route ${c.req.method} ${c.req.path} not handled by remote access API`,
        },
        404
      )
    );
  }
}

applyRemoteAccessApiRoutes(app, { standalone: true });
