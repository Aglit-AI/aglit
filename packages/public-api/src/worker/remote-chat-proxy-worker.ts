import type { AnalyticsEngineDataset, KVNamespace } from '@cloudflare/workers-types';
import type { Context, MiddlewareHandler } from 'hono';
import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { REMOTE_ACCESS_CORS_ALLOWED_HEADERS_VALUE, REMOTE_ACCESS_ERRORS } from '@aglit-ai/types';
import { UserInformationService } from '../core/services/user-information-service';
import { AuthorizationService } from '../services/authorization-service';
import { infoLog, initializeInfoLogging } from '../core/info-logging';
import {
  BUILTIN_COMPANY_ALLOWLIST,
  type BuiltinCompanyAllowlistEntry,
} from './builtin-company-allowlist';
import generatedEnterpriseWorkspaces from './generated-enterprise-workspaces.json';

type HonoRequestContext = Context;

/**
 * Single device registration for multi-device support.
 */
type DeviceRegistration = {
  deviceId: string;
  deviceName: string;
  platform?: 'mac' | 'win' | 'linux';
  specs?: {
    architecture?: string;
    osVersion?: string;
    cpuModel?: string;
    cpuCores?: number;
    memoryGb?: number;
    storageGb?: number;
    isVirtualMachine?: boolean;
  };
  tunnelUrl: string;
  enabled: boolean;
  registeredAt: string;
  lastUpdated: string;
  lastSeen?: string;
};

const REMOTE_DEVICE_HEALTHY_MAX_AGE_MS = 10 * 60 * 1000;
const LOCAL_DEV_WORKSPACE_TUNNEL_URL = 'http://localhost:49218';
const REMOTE_PUBLIC_API_PREFIX = '/remote-access/public/api';
const REMOTE_USER_API_PREFIX = '/remote-access/user/api';
const REMOTE_WORKSPACE_API_PREFIX = '/remote-access/api';

/**
 * User tunnel registration from KV.
 * Supports both legacy single-tunnel and new multi-device formats.
 */
type TunnelRegistration = {
  userId: string;
  // Legacy single-device fields
  tunnelUrl?: string;
  enabled?: boolean;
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
      architecture?: string;
      osVersion?: string;
      cpuModel?: string;
      cpuCores?: number;
      memoryGb?: number;
      storageGb?: number;
      isVirtualMachine?: boolean;
    };
    lastSeen?: string;
  }>;
  selectedDeviceId: string | null;
  selectedDeviceName: string | null;
  authModeHint: 'api_key' | 'email';
  requiresApiKey: boolean;
  requiresEmail: boolean;
};

const stripLoginDeviceMetadata = (payload: Record<string, unknown>): Record<string, unknown> => {
  const sanitized: Record<string, unknown> = { ...payload };
  delete sanitized.availableDevices;
  delete sanitized.selectedDeviceId;
  delete sanitized.selectedDeviceName;
  delete sanitized.deviceId;
  delete sanitized.deviceName;
  delete sanitized._challengeDeviceId;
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

/**
 * Get all enabled devices from a TunnelRegistration.
 */
const getEnabledDevices = (record: TunnelRegistration): DeviceRegistration[] => {
  if (record.devices && record.devices.length > 0) {
    return record.devices.filter(d => d.enabled);
  }
  // Legacy single-device format: { tunnelUrl, enabled }.
  // Treat it as a single enabled device so routing continues to work for older records.
  if (record.tunnelUrl && (record.enabled ?? true)) {
    const now = new Date().toISOString();
    return [
      {
        deviceId: 'legacy',
        deviceName: 'Desktop',
        tunnelUrl: record.tunnelUrl,
        enabled: true,
        registeredAt: now,
        lastUpdated: now,
      },
    ];
  }
  return [];
};

const isLocalDevRemoteChatEnv = (env: RemoteChatEnv): boolean => env.ENVIRONMENT === 'development';

const buildLocalDevWorkspaceDevice = (): DeviceRegistration => {
  const now = new Date().toISOString();
  return {
    deviceId: CANONICAL_HARDCODED_DEMO_MAC_DEVICE_ID,
    deviceName: 'Demo Mac',
    tunnelUrl: LOCAL_DEV_WORKSPACE_TUNNEL_URL,
    enabled: true,
    registeredAt: now,
    lastUpdated: now,
    lastSeen: now,
  };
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
const WORKER_API_KEY_IDENTITY_EMAIL = 'api-key@aglit.ai';

const delay = async (ms: number): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms));
};

const asRecord = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

const parseRequestedToolNameFromExecuteBody = (
  bodyBuffer: ArrayBuffer | null,
  targetUrl: URL
): string | null => {
  if (!bodyBuffer || !/\/tools\/execute$/.test(targetUrl.pathname)) {
    return null;
  }

  try {
    const decoded = new TextDecoder().decode(bodyBuffer);
    if (!decoded.trim()) {
      return null;
    }

    const parsed = JSON.parse(decoded) as unknown;
    const payload = asRecord(parsed);
    if (!payload) {
      return null;
    }

    if (asRecord(payload.params)) {
      const params = asRecord(payload.params);
      const name = typeof params?.name === 'string' ? params.name.trim() : '';
      return name || null;
    }

    const toolName = typeof payload.toolName === 'string' ? payload.toolName.trim() : '';
    return toolName || null;
  } catch {
    return null;
  }
};

const shouldForceRootAgentForXaiWorkspaceToolExecution = (
  requestUrl: URL,
  targetUrl: URL,
  toolName: string | null
): boolean => {
  if (toolName !== 'p1_task' && toolName !== 'p1_agent') {
    return false;
  }
  if (!/\/remote-access\/workspaces\/api\/tools\/execute$/.test(targetUrl.pathname)) {
    return false;
  }

  const workspaceId =
    targetUrl.searchParams.get('workspaceId')?.trim() ||
    requestUrl.searchParams.get('workspaceId')?.trim() ||
    '';
  const hostname = requestUrl.hostname.trim().toLowerCase();

  return (
    workspaceId === 'aglref_46fb942c6f30c888a746928b04a33b7a' ||
    hostname === 'xai.aglit.ai' ||
    hostname === 'x.aglit.ai'
  );
};

const isRemotePublicChatDisabledForbidden = (response: Response, responseBody: string): boolean => {
  if (response.status !== 403) {
    return false;
  }

  const normalizedBody = responseBody.toLowerCase();
  return (
    normalizedBody.includes('remote_public_chat_disabled') ||
    normalizedBody.includes('remote public chat access is not enabled for this agent')
  );
};

const shouldRetryWorkspaceToolOnRootAgentAfterForbidden = (
  targetUrl: URL,
  response: Response,
  responseBody: string
): boolean => {
  if (!isRemotePublicChatDisabledForbidden(response, responseBody)) {
    return false;
  }
  if (!/\/remote-access\/workspaces\/api\/tools\/execute$/.test(targetUrl.pathname)) {
    return false;
  }
  if (targetUrl.searchParams.get('agentId')?.trim().toLowerCase() === 'root-agent') {
    return false;
  }

  return true;
};

const shouldRetryWorkspaceChatOnRootAgentAfterForbidden = (
  targetUrl: URL,
  response: Response,
  responseBody: string
): boolean => {
  if (!isRemotePublicChatDisabledForbidden(response, responseBody)) {
    return false;
  }

  if (!/^\/remote-access\/workspaces\/api\/chats(?:\/|$)/.test(targetUrl.pathname)) {
    return false;
  }

  if (/^\/remote-access\/workspaces\/api\/chats\/auth(?:\/|$)/.test(targetUrl.pathname)) {
    return false;
  }

  if (targetUrl.searchParams.get('agentId')?.trim().toLowerCase() === 'root-agent') {
    return false;
  }

  return true;
};

const normalizeLegacyToolExecuteBodyBuffer = (
  bodyBuffer: ArrayBuffer | null,
  targetUrl: URL
): ArrayBuffer | null => {
  if (!bodyBuffer || !/\/tools\/execute$/.test(targetUrl.pathname)) {
    return bodyBuffer;
  }

  try {
    const decoded = new TextDecoder().decode(bodyBuffer);
    if (!decoded.trim()) {
      return bodyBuffer;
    }

    const parsed = JSON.parse(decoded) as unknown;
    const payload = asRecord(parsed);
    if (!payload) {
      return bodyBuffer;
    }

    if (asRecord(payload.params)) {
      return bodyBuffer;
    }

    const toolName =
      typeof payload.toolName === 'string' && payload.toolName.trim().length > 0
        ? payload.toolName.trim()
        : null;
    if (!toolName) {
      return bodyBuffer;
    }

    const args = asRecord(payload.args) ?? {};
    const context = asRecord(payload.context) ?? {};
    const meta = asRecord(payload._meta) ?? {};
    const reason =
      (typeof payload.x_aglit_ai_tool_reason === 'string' &&
      payload.x_aglit_ai_tool_reason.trim().length > 0
        ? payload.x_aglit_ai_tool_reason.trim()
        : null) ||
      (typeof args.x_aglit_ai_tool_reason === 'string' &&
      args.x_aglit_ai_tool_reason.trim().length > 0
        ? args.x_aglit_ai_tool_reason.trim()
        : null);
    const normalizedReason = reason || (toolName === 'p1_task' ? 'UI: Run task now' : null);

    const normalizedArguments = {
      ...args,
      ...(normalizedReason && typeof args.x_aglit_ai_tool_reason !== 'string'
        ? { x_aglit_ai_tool_reason: normalizedReason }
        : {}),
    };

    const normalizedRequest: Record<string, unknown> = {
      jsonrpc: '2.0',
      id:
        typeof payload.id === 'string' && payload.id.trim().length > 0
          ? payload.id.trim()
          : `proxy:${Date.now().toString(36)}`,
      params: {
        name: toolName,
        arguments: normalizedArguments,
      },
    };

    if (Object.keys(context).length > 0) {
      normalizedRequest.context = context;
    }
    if (Object.keys(meta).length > 0) {
      normalizedRequest._meta = meta;
    }
    if (payload.profiles && typeof payload.profiles === 'object') {
      normalizedRequest.profiles = payload.profiles;
    }

    return new TextEncoder().encode(JSON.stringify(normalizedRequest)).buffer;
  } catch {
    return bodyBuffer;
  }
};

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
  email: string;
  source: 'oauth-token' | 'session' | 'remote-session' | 'spoof-token';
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
  ENVIRONMENT: string;
  DEBUG?: string;
  REMOTE_CHAT_ANALYTICS?: AnalyticsEngineDataset;
  GOOGLE_CLIENT_ID: string;
  GOOGLE_CLIENT_SECRET: string;
  ASSETS?: Fetcher;
  __STATIC_CONTENT?: KVNamespace;
  __STATIC_CONTENT_MANIFEST?: string;
  /** Comma-separated list of allowed origins for dev (e.g., http://localhost:6173,http://localhost:8787) */
  DEV_ALLOWED_ORIGINS?: string;
  /** URL of the Vite dev server to proxy to in development (e.g., http://localhost:5174) */
  DEV_VITE_SERVER_URL?: string;
  /** Host for API endpoints in dev mode (e.g., localhost:8787) */
  DEV_APP_HOST?: string;
  REMOTE_DEMO_DOMAIN_ROOT?: string;
}

type Variables = {
  authService: AuthorizationService;
  userService: UserInformationService;
};
export type RemoteChatVariables = Variables;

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
  tunnelUrl?: string;
  enabled?: boolean;
  registeredAt?: string;
  lastUpdated?: string;
  lastSeen?: string;
  ownerUserId?: string;
  ownerEmail?: string;
  scopeType?: 'company' | 'organization' | 'team';
  scopeId?: string;
  companyId?: string;
  organizationId?: string;
  teamId?: string;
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

const isRemoteDeviceHealthy = (
  device:
    | {
        lastSeen?: string;
        lastUpdated?: string;
        registeredAt?: string;
      }
    | null
    | undefined,
  now = Date.now()
): boolean => {
  const timestamp = getRemoteDeviceTimestamp(device);
  return timestamp > 0 && now - timestamp <= REMOTE_DEVICE_HEALTHY_MAX_AGE_MS;
};

const GLOBAL_REMOTE_DEVICE_KEY_PREFIX = 'workspace-device:global:device:';
const AGLIT_REFERENCE_BY_ID_PREFIX = 'aglit-reference-by-id:';
const LEGACY_HARDCODED_DEMO_MAC_DEVICE_ID = '8430af16469281ea';
const CANONICAL_HARDCODED_DEMO_MAC_DEVICE_ID = 'vm-device:aglit.ai:demo_mac';

const getPublicRemoteDeviceId = (deviceId: string | null | undefined): string | null => {
  const normalizedDeviceId = typeof deviceId === 'string' ? deviceId.trim() : '';
  if (!normalizedDeviceId) {
    return null;
  }
  if (
    normalizedDeviceId === LEGACY_HARDCODED_DEMO_MAC_DEVICE_ID ||
    normalizedDeviceId === CANONICAL_HARDCODED_DEMO_MAC_DEVICE_ID
  ) {
    return LEGACY_HARDCODED_DEMO_MAC_DEVICE_ID;
  }
  if (normalizedDeviceId.startsWith('vm-device:')) {
    const suffix = normalizedDeviceId.split(':').pop()?.trim() || '';
    if (suffix) {
      return suffix;
    }
  }
  return normalizedDeviceId;
};

const getRemoteDeviceIdAliases = (deviceId: string | null | undefined): string[] => {
  const normalizedDeviceId = typeof deviceId === 'string' ? deviceId.trim() : '';
  if (!normalizedDeviceId) {
    return [];
  }
  const publicDeviceId = getPublicRemoteDeviceId(normalizedDeviceId);
  if (
    normalizedDeviceId === LEGACY_HARDCODED_DEMO_MAC_DEVICE_ID ||
    normalizedDeviceId === CANONICAL_HARDCODED_DEMO_MAC_DEVICE_ID
  ) {
    return Array.from(
      new Set([
        CANONICAL_HARDCODED_DEMO_MAC_DEVICE_ID,
        LEGACY_HARDCODED_DEMO_MAC_DEVICE_ID,
        ...(publicDeviceId ? [publicDeviceId] : []),
      ])
    );
  }
  return Array.from(new Set([normalizedDeviceId, ...(publicDeviceId ? [publicDeviceId] : [])]));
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

const normalizeRequestedRemoteDeviceId = (deviceId: string | null | undefined): string | null =>
  getRemoteDeviceIdAliases(deviceId)[0] ?? null;

const globalRemoteDeviceKey = (deviceId: string): string =>
  `${GLOBAL_REMOTE_DEVICE_KEY_PREFIX}${encodeURIComponent(deviceId.trim())}`;

const buildAglitReferenceByIdKey = (workspaceId: string): string =>
  `${AGLIT_REFERENCE_BY_ID_PREFIX}${workspaceId.trim()}`;

const COMPANY_MEMBERSHIP_USER_PREFIX = 'company-membership-user:';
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
  documentIconUrl?: string;
  primaryAssistantAgentId?: string;
  primaryAssistantName?: string;
  primaryAssistantShortDescription?: string;
  primaryAssistantExamplePhrases?: string[];
  websiteBranding?: Record<string, unknown>;
  bootstrapResources?: Record<string, unknown>;
  remoteAccessAllowedEmailPatterns?: string[];
  isDemoComputer?: boolean;
};

const GENERATED_ENTERPRISE_WORKSPACES =
  (generatedEnterpriseWorkspaces.workspaces as
    | GeneratedEnterpriseWorkspaceBootstrap[]
    | undefined) ?? [];

const GENERATED_ENTERPRISE_WORKSPACE_ID_BY_VANITY_TOKEN = new Map<string, string>(
  Object.entries(
    (generatedEnterpriseWorkspaces.workspaceIdByVanityToken as
      | Record<string, string>
      | undefined) ?? {}
  )
);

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
  const xaiEntry = {
    companyId: 'x.ai',
    companyName: 'xAI',
    companyLogoUrl: 'https://x.ai/favicon.ico',
  };
  lookup.set('xai', xaiEntry);
  lookup.set('x', xaiEntry);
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

  const requestOrigin = toTrimmedString(params.requestOrigin)?.replace(/\/$/, '') || null;
  const companyLogoUrl =
    requestOrigin &&
    typeof match.companyLogoUrl === 'string' &&
    match.companyLogoUrl.startsWith('/')
      ? `${requestOrigin}${match.companyLogoUrl}`
      : match.companyLogoUrl;
  const documentIconUrl =
    requestOrigin &&
    typeof match.documentIconUrl === 'string' &&
    match.documentIconUrl.startsWith('/')
      ? `${requestOrigin}${match.documentIconUrl}`
      : match.documentIconUrl;

  return {
    accessPatch: {
      workspaceId: match.workspaceId,
      slug: match.slug,
      displayName: match.displayName,
      companyId: match.companyId,
      companyName: match.companyName,
      ...(companyLogoUrl ? { companyLogoUrl } : {}),
      ...(documentIconUrl ? { documentIconUrl } : {}),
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
      ...(match.websiteBranding ? { websiteBranding: match.websiteBranding } : {}),
      ...(match.bootstrapResources ? { bootstrapResources: match.bootstrapResources } : {}),
      ...(match.remoteAccessAllowedEmailPatterns
        ? { remoteAccessAllowedEmailPatterns: match.remoteAccessAllowedEmailPatterns }
        : {}),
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

const resolveBuiltinCompanyBySubdomain = (
  subdomain: string | null | undefined
): BuiltinCompanyAllowlistEntry | null => {
  const token = normalizeCompanyLookupToken(subdomain);
  if (!token) {
    return null;
  }
  return BUILTIN_COMPANY_BY_SUBDOMAIN_TOKEN.get(token) ?? null;
};

const resolveBuiltinWorkspaceIdByVanitySubdomain = (
  subdomain: string | null | undefined
): string | null => {
  const token = normalizeCompanyLookupToken(subdomain);
  if (!token) {
    return null;
  }
  return GENERATED_ENTERPRISE_WORKSPACE_ID_BY_VANITY_TOKEN.get(token) ?? null;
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

const listCompanyMembershipsForUser = async (
  env: RemoteChatEnv,
  userId: string
): Promise<CompanyMembershipScopeRecord[]> => {
  const normalizedUserId = typeof userId === 'string' ? userId.trim() : '';
  if (!normalizedUserId) {
    return [];
  }

  const listed = await env.USER_REGISTRY.list({
    prefix: `${COMPANY_MEMBERSHIP_USER_PREFIX}${normalizedUserId}:`,
    limit: 300,
  });

  const records = await Promise.all(
    listed.keys.map(async entry => {
      const raw = await env.USER_REGISTRY.get(entry.name, 'text');
      if (!raw) {
        return null;
      }
      try {
        const parsed = JSON.parse(raw) as CompanyMembershipScopeRecord;
        if (
          !parsed ||
          typeof parsed.scopeType !== 'string' ||
          typeof parsed.scopeId !== 'string' ||
          typeof parsed.companyId !== 'string'
        ) {
          return null;
        }
        return parsed;
      } catch {
        return null;
      }
    })
  );

  return records.filter((record): record is CompanyMembershipScopeRecord => record !== null);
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
  if (!env.SCOPED_REMOTE_DEVICES) {
    return null;
  }

  const candidateDeviceIds = getRemoteDeviceIdAliases(deviceId);
  if (candidateDeviceIds.length === 0) {
    return null;
  }

  const memberships = await listCompanyMembershipsForUser(env, userId);
  const prefixes = buildScopedRemoteDeviceScopePrefixes(memberships);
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
  if (!env.SCOPED_REMOTE_DEVICES) {
    return null;
  }
  const candidateDeviceIds = getRemoteDeviceIdAliases(deviceId);
  const companyId = normalizeCompanyDomain(getEmailDomain(email));
  if (candidateDeviceIds.length === 0 || !companyId) {
    return null;
  }
  if (!(await isCompanyDomainAllowed(env, companyId))) {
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
  if (!env.SCOPED_REMOTE_DEVICES) {
    return null;
  }

  const candidateDeviceIds = getRemoteDeviceIdAliases(deviceId);
  if (candidateDeviceIds.length === 0) {
    return null;
  }

  const listed = await env.SCOPED_REMOTE_DEVICES.list({
    prefix: 'workspace-device:scope:',
    limit: 500,
  });

  for (const normalizedDeviceId of candidateDeviceIds) {
    for (const entry of listed.keys) {
      if (!entry.name.endsWith(`device:${normalizedDeviceId}`)) {
        continue;
      }
      const raw = await env.SCOPED_REMOTE_DEVICES.get(entry.name, {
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
        // Ignore malformed records and continue searching.
      }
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
  if (!env.SCOPED_REMOTE_DEVICES) {
    return null;
  }

  const reference = await loadPublishedWorkspaceReferenceById(env, workspaceId);
  if (!reference?.scopeType || !reference.scopeId) {
    return null;
  }

  const listed = await env.SCOPED_REMOTE_DEVICES.list({
    prefix: scopedRemoteDeviceScopePrefix(reference.scopeType, reference.scopeId),
    limit: 500,
  });

  let selected: ScopedRemoteDeviceRecord | null = null;
  let selectedTimestamp = 0;
  let selectedHealthy = false;
  const now = Date.now();
  for (const entry of listed.keys) {
    if (!entry.name.includes(':device:')) {
      continue;
    }
    const raw = await env.SCOPED_REMOTE_DEVICES.get(entry.name, {
      type: 'text',
      cacheTtlBypass: true,
    } as any);
    if (!raw) {
      continue;
    }
    try {
      const parsed = JSON.parse(raw) as ScopedRemoteDeviceRecord;
      if (!parsed || parsed.enabled === false || typeof parsed.deviceId !== 'string') {
        continue;
      }
      const timestamp = getRemoteDeviceTimestamp(parsed);
      const healthy = isRemoteDeviceHealthy(parsed, now);
      if (
        !selected ||
        healthy !== selectedHealthy ||
        (!selectedHealthy && healthy) ||
        (healthy === selectedHealthy && timestamp >= selectedTimestamp)
      ) {
        selected = parsed;
        selectedTimestamp = timestamp;
        selectedHealthy = healthy;
      }
    } catch {
      // Ignore malformed records and continue searching.
    }
  }

  return selected;
};

const loadGlobalDeviceRegistrationByDeviceId = async (
  env: RemoteChatEnv,
  deviceId: string
): Promise<ScopedRemoteDeviceRecord | null> => {
  if (!env.SCOPED_REMOTE_DEVICES) {
    return null;
  }

  const candidateDeviceIds = getRemoteDeviceIdAliases(deviceId);
  if (candidateDeviceIds.length === 0) {
    return null;
  }

  for (const normalizedDeviceId of candidateDeviceIds) {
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

const isSyntheticLegacyDeviceId = (deviceId: string | null | undefined): boolean =>
  typeof deviceId === 'string' && deviceId.trim().toLowerCase() === 'legacy';

const loadPreferredGlobalSharedDevice = async (
  env: RemoteChatEnv
): Promise<ScopedRemoteDeviceRecord | null> => {
  if (!env.SCOPED_REMOTE_DEVICES) {
    return null;
  }

  const listed = await env.SCOPED_REMOTE_DEVICES.list({
    prefix: GLOBAL_REMOTE_DEVICE_KEY_PREFIX,
    limit: 500,
  });

  let preferredNonLegacy: ScopedRemoteDeviceRecord | null = null;
  let preferredNonLegacyTimestamp = 0;
  let preferredNonLegacyHealthy = false;
  let preferredAny: ScopedRemoteDeviceRecord | null = null;
  let preferredAnyTimestamp = 0;
  let preferredAnyHealthy = false;
  const now = Date.now();
  for (const entry of listed.keys) {
    const raw = await env.SCOPED_REMOTE_DEVICES.get(entry.name, {
      type: 'text',
      cacheTtlBypass: true,
    } as any);
    if (!raw) {
      continue;
    }
    try {
      const parsed = JSON.parse(raw) as ScopedRemoteDeviceRecord;
      if (!parsed || parsed.enabled === false || typeof parsed.deviceId !== 'string') {
        continue;
      }
      const timestamp = getRemoteDeviceTimestamp(parsed);
      const healthy = isRemoteDeviceHealthy(parsed, now);
      if (
        !preferredAny ||
        healthy !== preferredAnyHealthy ||
        (!preferredAnyHealthy && healthy) ||
        (healthy === preferredAnyHealthy && timestamp >= preferredAnyTimestamp)
      ) {
        preferredAny = parsed;
        preferredAnyTimestamp = timestamp;
        preferredAnyHealthy = healthy;
      }
      if (!isSyntheticLegacyDeviceId(parsed.deviceId)) {
        if (
          !preferredNonLegacy ||
          healthy !== preferredNonLegacyHealthy ||
          (!preferredNonLegacyHealthy && healthy) ||
          (healthy === preferredNonLegacyHealthy && timestamp >= preferredNonLegacyTimestamp)
        ) {
          preferredNonLegacy = parsed;
          preferredNonLegacyTimestamp = timestamp;
          preferredNonLegacyHealthy = healthy;
        }
      }
    } catch {
      // Ignore malformed records and continue searching.
    }
  }

  return preferredNonLegacy ?? preferredAny;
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

  if (isLocalDevRemoteChatEnv(env)) {
    return CANONICAL_HARDCODED_DEMO_MAC_DEVICE_ID;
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
  return [...devices].sort((left, right) => {
    const leftHealthy = isRemoteDeviceHealthy(left, now);
    const rightHealthy = isRemoteDeviceHealthy(right, now);
    if (leftHealthy !== rightHealthy) {
      return leftHealthy ? -1 : 1;
    }
    return getRemoteDeviceTimestamp(right) - getRemoteDeviceTimestamp(left);
  });
};

const mergeUniqueDevicesById = <T extends DeviceRegistration>(devices: readonly T[]): T[] => {
  const byDeviceId = new Map<string, T>();
  for (const device of devices) {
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
        byDeviceId.set(deviceId, device);
      }
      continue;
    }
    if (getRemoteDeviceTimestamp(device) >= getRemoteDeviceTimestamp(existing)) {
      byDeviceId.set(deviceId, device);
    }
  }
  return orderDevicesByHealthAndRecency(Array.from(byDeviceId.values()));
};

const listAvailablePublishedWorkspaceDevices = async (
  env: RemoteChatEnv,
  workspaceId: string | null | undefined
): Promise<DeviceRegistration[]> => {
  const devices: DeviceRegistration[] = [];
  if (isLocalDevRemoteChatEnv(env)) {
    devices.push(buildLocalDevWorkspaceDevice());
  }
  const scopedPreferred = await loadPreferredScopedWorkspaceDevice(env, workspaceId);
  if (scopedPreferred) {
    const reference = await loadPublishedWorkspaceReferenceById(env, workspaceId);
    if (reference?.scopeType && reference.scopeId && env.SCOPED_REMOTE_DEVICES) {
      const listed = await env.SCOPED_REMOTE_DEVICES.list({
        prefix: scopedRemoteDeviceScopePrefix(reference.scopeType, reference.scopeId),
        limit: 500,
      });
      for (const entry of listed.keys) {
        if (!entry.name.includes(':device:')) {
          continue;
        }
        const raw = await env.SCOPED_REMOTE_DEVICES.get(entry.name, {
          type: 'text',
          cacheTtlBypass: true,
        } as any);
        if (!raw) {
          continue;
        }
        try {
          const parsed = JSON.parse(raw) as ScopedRemoteDeviceRecord;
          if (!parsed || parsed.enabled === false || typeof parsed.deviceId !== 'string') {
            continue;
          }
          devices.push({
            deviceId: parsed.deviceId,
            deviceName: parsed.deviceName || 'Shared Desktop',
            tunnelUrl: parsed.tunnelUrl || '',
            enabled: true,
            registeredAt: parsed.registeredAt || '',
            lastUpdated: parsed.lastUpdated || '',
            ...(parsed.lastSeen ? { lastSeen: parsed.lastSeen } : {}),
          });
        } catch {
          // Ignore malformed records and continue searching.
        }
      }
    }
  }

  // Always merge global shared devices as a fallback pool for published workspaces.
  // This keeps stable demo hardware available even when a workspace also has scoped
  // devices such as VMs, while deduping by deviceId below prevents duplicate rows.
  if (env.SCOPED_REMOTE_DEVICES) {
    const listedGlobals = await env.SCOPED_REMOTE_DEVICES.list({
      prefix: GLOBAL_REMOTE_DEVICE_KEY_PREFIX,
      limit: 500,
    });
    for (const entry of listedGlobals.keys) {
      const raw = await env.SCOPED_REMOTE_DEVICES.get(entry.name, {
        type: 'text',
        cacheTtlBypass: true,
      } as any);
      if (!raw) {
        continue;
      }
      try {
        const parsed = JSON.parse(raw) as ScopedRemoteDeviceRecord;
        if (!parsed || parsed.enabled === false || typeof parsed.deviceId !== 'string') {
          continue;
        }
        devices.push({
          deviceId: parsed.deviceId,
          deviceName: parsed.deviceName || 'Shared Desktop',
          tunnelUrl: parsed.tunnelUrl || '',
          enabled: true,
          registeredAt: parsed.registeredAt || '',
          lastUpdated: parsed.lastUpdated || '',
          ...(parsed.lastSeen ? { lastSeen: parsed.lastSeen } : {}),
        });
      } catch {
        // Ignore malformed records and continue searching.
      }
    }
  }

  return mergeUniqueDevicesById(devices);
};

const TRANSIENT_TUNNEL_STATUSES = new Set([502, 503, 504, 520, 521, 522, 523, 524, 525, 526]);
const isTransientTunnelStatus = (status: number): boolean => TRANSIENT_TUNNEL_STATUSES.has(status);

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
const isTransientNetworkError = (error: unknown): boolean => {
  if (!(error instanceof Error)) {
    return false;
  }
  const message = error.message.trim().toLowerCase();
  return (
    message.includes('fetch') ||
    message.includes('network') ||
    message.includes('dns') ||
    message.includes('timed out') ||
    message.includes('refused') ||
    message.includes('reset')
  );
};
const normalizeRemoteAccessAllowedEmailPatterns = (
  value: unknown,
  companyId?: string | null
): string[] => {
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

  const normalizedCompanyId = normalizeCompanyDomain(companyId);
  if (unique.size === 0 && normalizedCompanyId) {
    unique.add(`*@${normalizedCompanyId}`);
  }

  return Array.from(unique);
};

const isAllowedEmailForPatterns = (
  email: string | null | undefined,
  patterns: string[]
): boolean => {
  const normalizedEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
  if (!normalizedEmail || patterns.length === 0) {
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
  hasApiKey: boolean;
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
  authMode: 'api_key' | 'email' | 'user';
  allowedEmailPatterns: string[];
  authenticatedEmail: string | null;
} => {
  const signedInEmail = params.allowSignedInUserBypass
    ? (trimOptionalString(params.signedInEmail) ?? null)
    : null;
  const allowedEmailPatterns = normalizeRemoteAccessAllowedEmailPatterns(
    params.remoteAccessAllowedEmailPatterns,
    params.companyId
  );
  const workspacePrefersEmail = allowedEmailPatterns.length > 0;
  const emailAuthenticated = isAllowedEmailForPatterns(signedInEmail, allowedEmailPatterns);
  const authenticated =
    (params.allowSignedInUserBypass && params.hasSignedInUser) ||
    emailAuthenticated ||
    (!workspacePrefersEmail && (params.hasApiKey || params.hasRemoteSession));

  return {
    authenticated,
    requiresApiKey: !authenticated && !workspacePrefersEmail,
    requiresEmail: workspacePrefersEmail && !authenticated,
    authMode: workspacePrefersEmail ? 'email' : signedInEmail ? 'user' : 'api_key',
    allowedEmailPatterns,
    authenticatedEmail: emailAuthenticated ? signedInEmail : null,
  };
};

const buildDirectWorkspaceIconUrl = (
  workspaceId: string,
  deviceId: string,
  apiKey?: string | null
): string => {
  const normalizedWorkspaceId = workspaceId.trim();
  const normalizedDeviceId = deviceId.trim();
  const search = new URLSearchParams({
    workspaceId: normalizedWorkspaceId,
    deviceId: normalizedDeviceId,
  });
  const normalizedApiKey = trimOptionalString(apiKey);
  if (normalizedApiKey) {
    search.set('apiKey', normalizedApiKey);
  }
  return `/remote-access/api/system/package-resources/references/${encodeURIComponent(
    normalizedWorkspaceId
  )}/icon?${search.toString()}`;
};

const readApiKeyFromRequest = (request: Request | null | undefined): string | null => {
  if (!request) {
    return null;
  }
  const requestUrl = new URL(request.url);
  const directApiKey =
    request.headers.get('x-api-key')?.trim() ||
    requestUrl.searchParams.get('apiKey')?.trim() ||
    requestUrl.searchParams.get('api_key')?.trim();
  if (directApiKey) {
    return directApiKey;
  }

  const referer = request.headers.get('referer')?.trim() || request.headers.get('referrer')?.trim();
  if (!referer) {
    return null;
  }

  try {
    const refererUrl = new URL(referer);
    const isSameOrigin = refererUrl.origin === requestUrl.origin;
    const isWorkspaceScopedReferer =
      refererUrl.pathname.startsWith('/remote-access/workspaces') ||
      refererUrl.pathname.startsWith('/workspaces') ||
      refererUrl.pathname.startsWith('/devices/');
    if (!isSameOrigin || !isWorkspaceScopedReferer) {
      return null;
    }
    return (
      refererUrl.searchParams.get('apiKey')?.trim() ||
      refererUrl.searchParams.get('api_key')?.trim() ||
      null
    );
  } catch {
    return null;
  }
};

const buildRequestScopedWorkspaceAccessPayload = (params: {
  workspaceId: string;
  deviceId?: string | null;
  vanitySubdomain?: string | null;
  apiKey?: string | null;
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
    ...(builtinCompanyId || companyId
      ? {
          remoteAccessAllowedEmailPatterns: normalizeRemoteAccessAllowedEmailPatterns(
            Array.isArray(
              (builtinWorkspace as Record<string, unknown> | null)?.remoteAccessAllowedEmailPatterns
            )
              ? ((builtinWorkspace as Record<string, unknown>)
                  .remoteAccessAllowedEmailPatterns as string[])
              : [],
            builtinCompanyId || companyId
          ),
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
                apiKey: params.apiKey,
                absoluteOrigin: params.absoluteBrandingOrigin,
              }),
            }
          : {}),
    ...(builtinWorkspace ?? {}),
    ...(builtinWorkspaceAssistant ?? {}),
  };
};

const WORKSPACE_BRANDING_LOGO_PATH = '/api/workspace-branding/logo';
const LEGACY_WORKSPACE_BRANDING_LOGO_PATH = '/workspace-branding/logo';
const LEGACY_REMOTE_ACCESS_WORKSPACE_BRANDING_LOGO_PATH = '/remote-access/workspace-branding/logo';
const WORKSPACE_BRANDING_CACHE_CONTROL =
  'public, max-age=86400, s-maxage=86400, stale-while-revalidate=604800';
const WORKSPACE_BOOTSTRAP_RETRY_DELAYS_MS = [400, 900, 1500];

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
    apiKey?: string | null;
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
  const normalizedApiKey = trimOptionalString(params.apiKey);
  if (normalizedApiKey) {
    search.set('apiKey', normalizedApiKey);
  }
  const relativePath = `${WORKSPACE_BRANDING_LOGO_PATH}?${search.toString()}`;
  const absoluteOrigin = trimOptionalString(params.absoluteOrigin);
  return absoluteOrigin ? `${absoluteOrigin.replace(/\/$/, '')}${relativePath}` : relativePath;
};

export const materializeWorkspaceAccessPayloadForPublicRequest = (
  payload: Record<string, unknown> | null,
  workspaceId: string | null,
  deviceId?: string | null,
  params: {
    apiKey?: string | null;
    absoluteBrandingOrigin?: string | null;
    vanitySubdomain?: string | null;
  } = {}
): Record<string, unknown> | null => {
  if (!payload || !workspaceId) {
    return payload;
  }

  const rawCompanyLogoUrl = trimOptionalString(payload.companyLogoUrl);
  const rawDocumentIconUrl = trimOptionalString(payload.documentIconUrl);
  const builtinCompany =
    params.vanitySubdomain && params.vanitySubdomain !== 'app'
      ? resolveBuiltinCompanyBySubdomain(params.vanitySubdomain)
      : null;
  const normalizedBrandingUrl = buildWorkspaceBrandingLogoUrl(workspaceId, {
    deviceId,
    apiKey: params.apiKey,
    absoluteOrigin: params.absoluteBrandingOrigin,
  });
  const nextPayload = { ...payload };

  if (!rawCompanyLogoUrl && builtinCompany?.companyLogoUrl) {
    nextPayload.companyLogoUrl = normalizedBrandingUrl;
  } else if (rawCompanyLogoUrl) {
    nextPayload.companyLogoUrl = normalizedBrandingUrl;
  }

  if (rawDocumentIconUrl) {
    nextPayload.documentIconUrl = normalizedBrandingUrl;
  } else if (!rawDocumentIconUrl && typeof nextPayload.companyLogoUrl === 'string') {
    nextPayload.documentIconUrl = nextPayload.companyLogoUrl;
  }

  return nextPayload;
};

const buildWorkspaceResourcesUrlForPublicRequest = (
  origin: string,
  workspaceId: string,
  params: {
    companyId?: string | null;
    organizationId?: string | null;
    teamId?: string | null;
    deviceId?: string | null;
  } = {}
): string => {
  const search = new URLSearchParams({ workspaceId: workspaceId.trim() });
  const companyId = trimOptionalString(params.companyId);
  const organizationId = trimOptionalString(params.organizationId);
  const teamId = trimOptionalString(params.teamId);
  const deviceId = trimOptionalString(params.deviceId);

  if (companyId) {
    search.set('companyId', companyId);
  }
  if (organizationId) {
    search.set('organizationId', organizationId);
  }
  if (teamId) {
    search.set('teamId', teamId);
  }
  if (deviceId) {
    search.set('deviceId', deviceId);
  }

  return `${origin.replace(/\/$/, '')}/remote-access/api/system/package-resources/references/${encodeURIComponent(
    workspaceId.trim()
  )}/resources?${search.toString()}`;
};

const isWorkspaceBootstrapTunnelFailure = (status: number, bodyText: string): boolean => {
  if (TRANSIENT_TUNNEL_STATUS_CODES.has(status)) {
    return true;
  }
  const normalized = bodyText.trim().toLowerCase();
  return (
    normalized.includes('tunnel_unreachable') ||
    normalized.includes('tunnel not ready') ||
    normalized.includes('remote tunnel not ready') ||
    normalized.includes('has not finished serving the chat page')
  );
};

const buildWorkspaceBootstrapHeaders = (request: Request): Headers => {
  const headers = new Headers({
    Accept: 'application/json',
    'x-aglit-bootstrap-fetch': '1',
  });
  const apiKey = readApiKeyFromRequest(request);
  if (apiKey) {
    headers.set('x-api-key', apiKey);
  }
  const publicChatSession = readPublicChatSessionIdFromRequest(request);
  if (publicChatSession) {
    headers.set('x-aglit-public-chat-session', publicChatSession);
  }
  const spoofTargetEmail = request.headers.get('x-aglit-user-email')?.trim();
  if (spoofTargetEmail) {
    headers.set('x-aglit-user-email', spoofTargetEmail);
  }
  return headers;
};

const loadWorkspaceBootstrapResourcesForPublicRequest = async (
  requestUrl: URL,
  request: Request,
  workspaceId: string,
  params: {
    companyId?: string | null;
    organizationId?: string | null;
    teamId?: string | null;
    deviceId?: string | null;
  } = {}
): Promise<Record<string, unknown> | null> => {
  if (!workspaceId.trim()) {
    return null;
  }

  const headers = buildWorkspaceBootstrapHeaders(request);
  if (!headers.get('x-api-key')) {
    return null;
  }

  const targetUrl = buildWorkspaceResourcesUrlForPublicRequest(
    requestUrl.origin,
    workspaceId,
    params
  );

  for (let attempt = 0; attempt <= WORKSPACE_BOOTSTRAP_RETRY_DELAYS_MS.length; attempt += 1) {
    try {
      const response = await fetch(targetUrl, {
        method: 'GET',
        headers,
      });
      const bodyText = await response.text().catch(() => '');

      if (response.ok) {
        const parsed = bodyText.trim().length > 0 ? JSON.parse(bodyText) : null;
        if (isRecord(parsed) && parsed.success === true && isRecord(parsed.resources)) {
          return parsed.resources as Record<string, unknown>;
        }
        return null;
      }

      if (!isWorkspaceBootstrapTunnelFailure(response.status, bodyText)) {
        return null;
      }
    } catch (error) {
      if (!isTransientNetworkError(error)) {
        return null;
      }
    }

    if (attempt < WORKSPACE_BOOTSTRAP_RETRY_DELAYS_MS.length) {
      await delay(WORKSPACE_BOOTSTRAP_RETRY_DELAYS_MS[attempt]);
    }
  }

  return null;
};
const SAFE_COOKIE_NAMES = new Set([
  'aglit_session_id',
  'aglit_csrf_token',
  'aglit_access_token',
  'aglit_refresh_token',
  'aglit_access_token_expires_at',
  'aglit_public_chat_session',
  'aglit_remote_session', // 2FA session token for Anywhere Access
  'CF_Authorization',
]);
const REMOTE_SESSION_COOKIE_NAMES = new Set([
  'aglit_public_chat_session',
  'aglit_remote_session',
  'aglit_remote_session_token',
]);
const PUBLIC_CHAT_SESSION_COOKIE_NAMES = new Set(['aglit_public_chat_session']);
const REMOTE_WORKER_IDENTITY_PRIVATE_KEY_ENV = 'AGLIT_REMOTE_WORKER_IDENTITY_PRIVATE_KEY';
const REMOTE_WORKER_IDENTITY_ALGORITHM = 'RSA-SHA256';
const REMOTE_WORKER_IDENTITY_VERSION = 'v1';
let remoteWorkerIdentityPrivateKeyPromise: Promise<CryptoKey> | null = null;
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
  if (body == null) {
    return '';
  }
  if (typeof body === 'string') {
    return body;
  }
  if (body instanceof Uint8Array) {
    let text = '';
    for (let index = 0; index < body.length; index += 1) {
      text += String.fromCharCode(body[index]);
    }
    return text;
  }
  if (body instanceof ArrayBuffer) {
    return new TextDecoder().decode(new Uint8Array(body));
  }
  return JSON.stringify(body);
};

const sha256Base64url = async (value: string): Promise<string> => {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return base64urlEncode(new Uint8Array(digest));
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

const shouldAttachRemoteWorkerIdentity = (targetUrl: string): boolean => {
  try {
    const parsed = new URL(targetUrl);
    return (
      parsed.pathname === REMOTE_USER_API_PREFIX ||
      parsed.pathname.startsWith(`${REMOTE_USER_API_PREFIX}/`) ||
      parsed.pathname === REMOTE_WORKSPACE_API_PREFIX ||
      parsed.pathname.startsWith(`${REMOTE_WORKSPACE_API_PREFIX}/`)
    );
  } catch {
    return false;
  }
};

const shouldForwardBearerAuthToTarget = (targetUrl: string): boolean => {
  try {
    const parsed = new URL(targetUrl);
    return (
      parsed.pathname === REMOTE_USER_API_PREFIX ||
      parsed.pathname.startsWith(`${REMOTE_USER_API_PREFIX}/`)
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

const loadDeviceSessionTokenMapping = async (
  env: RemoteChatEnv,
  userId: string,
  deviceId: string
): Promise<string | null> => {
  if (!env.USER_SESSIONS) {
    return null;
  }
  const normalizedDeviceId = deviceId.trim();
  if (!normalizedDeviceId) {
    return null;
  }
  try {
    const stored = await env.USER_SESSIONS.get(
      buildDeviceSessionTokenKey(userId, normalizedDeviceId),
      'json'
    );
    if (stored && typeof (stored as any).sessionToken === 'string') {
      const token = String((stored as any).sessionToken).trim();
      return token.length > 0 ? token : null;
    }
  } catch (error) {
    console.warn('[RemoteChatProxy] Failed to load device->session mapping', error);
  }
  return null;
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
  if (payload._challengeDeviceId === undefined) {
    payload._challengeDeviceId = device.deviceId;
  }
  const publicDeviceName = typeof device.deviceName === 'string' ? device.deviceName.trim() : '';
  if (publicDeviceName && payload.deviceName === undefined) {
    payload.deviceName = publicDeviceName;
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
  devices: readonly DeviceRegistration[] | null | undefined
): Record<string, unknown> => {
  const now = Date.now();
  const normalizedDevices = Array.isArray(devices)
    ? devices
        .map(device => {
          const deviceId = typeof device.deviceId === 'string' ? device.deviceId.trim() : '';
          const deviceName = typeof device.deviceName === 'string' ? device.deviceName.trim() : '';
          if (!deviceId || !deviceName) {
            return null;
          }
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
            isHealthy: isRemoteDeviceHealthy(device, now),
            ...(device.platform ? { platform: device.platform } : {}),
            ...(device.specs ? { specs: device.specs } : {}),
            ...(lastSeen ? { lastSeen } : {}),
          };
        })
        .filter(
          (
            device
          ): device is {
            deviceId: string;
            deviceName: string;
            isHealthy: boolean;
            platform?: 'mac' | 'win' | 'linux';
            specs?: {
              architecture?: string;
              osVersion?: string;
              cpuModel?: string;
              cpuCores?: number;
              memoryGb?: number;
              storageGb?: number;
              isVirtualMachine?: boolean;
            };
            lastSeen?: string;
          } => device !== null
        )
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
  authModeHint: 'api_key' | 'email';
}): PublicRemoteBootstrapPayload => {
  const payload = attachAvailableDevicesToAuthPayload(
    attachDeviceInfoToAuthPayload({}, options.selectedDevice ?? null),
    options.devices ?? null
  );
  const availableDevices = Array.isArray(payload.availableDevices)
    ? (
        payload.availableDevices as Array<{
          deviceId: string;
          deviceName: string;
          isHealthy: boolean;
          platform?: 'mac' | 'win' | 'linux';
          specs?: {
            architecture?: string;
            osVersion?: string;
            cpuModel?: string;
            cpuCores?: number;
            memoryGb?: number;
            storageGb?: number;
            isVirtualMachine?: boolean;
          };
          lastSeen?: string;
        }>
      ).map(device => ({
        ...device,
        deviceId: getPublicRemoteDeviceId(device.deviceId) ?? device.deviceId,
      }))
    : [];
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
    requiresApiKey: options.authModeHint === 'api_key',
    requiresEmail: options.authModeHint === 'email',
  };
};

const invokeWorkerEmailAuth = async (
  env: RemoteChatEnv,
  requestUrl: URL,
  path: '/auth/email/request-code' | '/auth/email/verify-code',
  payload: Record<string, unknown>
): Promise<void> => {
  const targetUrl = new URL(
    path,
    `${getWorkerEmailAuthBaseUrl(env, requestUrl).replace(/\/$/, '')}/`
  );
  const response = await fetch(targetUrl.toString(), {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json',
    },
    body: JSON.stringify(payload),
  });
  if (response.ok) {
    return;
  }
  let message = 'Unable to verify email.';
  try {
    const text = await response.text();
    if (text.trim()) {
      message = text.trim();
    }
  } catch {
    // Ignore body parse errors.
  }
  throw new Error(message);
};

const mergeWorkspaceAccessPayload = (
  currentPayload: unknown,
  fallbackPayload: Record<string, unknown> | null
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
  const fallbackCompanyLogoUrl =
    typeof fallbackPayload.companyLogoUrl === 'string' ? fallbackPayload.companyLogoUrl.trim() : '';
  if (fallbackCompanyLogoUrl) {
    merged.companyLogoUrl = fallbackCompanyLogoUrl;
  }
  const fallbackDocumentIconUrl =
    typeof fallbackPayload.documentIconUrl === 'string'
      ? fallbackPayload.documentIconUrl.trim()
      : '';
  if (fallbackDocumentIconUrl) {
    merged.documentIconUrl = fallbackDocumentIconUrl;
  }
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

const readPublicChatSessionIdFromRequest = (request: Request): string | null => {
  const headerSession =
    request.headers.get('x-aglit-public-chat-session')?.trim() ||
    request.headers.get('X-Aglit-Public-Chat-Session')?.trim() ||
    null;
  if (headerSession) {
    return headerSession;
  }

  try {
    const url = new URL(request.url);
    const querySession =
      url.searchParams.get('publicChatSessionId')?.trim() ||
      url.searchParams.get('public_chat_session_id')?.trim() ||
      null;
    if (querySession) {
      return querySession;
    }
  } catch {
    // Ignore invalid URLs and fall back to cookies.
  }

  return parseCookieValue(
    request.headers.get('cookie') ?? request.headers.get('Cookie'),
    'aglit_public_chat_session'
  );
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

type ChatScope = 'public' | 'user' | 'workspace';

const CHAT_SCOPE_PREFIXES: Record<ChatScope, string> = {
  public: REMOTE_PUBLIC_API_PREFIX.replace(/\/api$/, ''),
  user: REMOTE_USER_API_PREFIX.replace(/\/api$/, ''),
  workspace: REMOTE_WORKSPACE_API_PREFIX.replace(/\/api$/, ''),
};

const CHAT_SCOPE_API_PREFIXES: Record<ChatScope, string> = {
  public: REMOTE_PUBLIC_API_PREFIX,
  user: REMOTE_USER_API_PREFIX,
  workspace: REMOTE_WORKSPACE_API_PREFIX,
};

const DEFAULT_CHAT_SCOPE: ChatScope = 'public';
const DEFAULT_SCOPE_PREFIX = CHAT_SCOPE_PREFIXES[DEFAULT_CHAT_SCOPE];

const ALL_CHAT_PATH_PREFIXES: Array<{ scope: ChatScope; prefix: string }> = [
  { scope: 'workspace', prefix: CHAT_SCOPE_PREFIXES.workspace },
  { scope: 'user', prefix: CHAT_SCOPE_PREFIXES.user },
  { scope: 'public', prefix: CHAT_SCOPE_PREFIXES.public },
];
const SAFE_HTTP_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Allowed WebSocket paths for remote access.
 * WebSocket upgrades to paths not in this list will be rejected.
 */
const ALLOWED_WEBSOCKET_PATHS = new Set([
  '/voice/ws',
  '/remote-access/user/api/voice/ws',
  '/remote-access/public/api/voice/ws',
  '/remote-access/api/voice/ws',
]);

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
    const webAppOrigin = allowedOrigins.find(o => o.includes(':6173'));
    return webAppOrigin || 'http://localhost:6173';
  }
  return 'https://app.aglit.ai';
};

const getWorkerEmailAuthBaseUrl = (env: RemoteChatEnv, requestUrl: URL): string => {
  const isDev = hasDevOrigins(parseAllowedOrigins(env));
  if (isDev) {
    return requestUrl.origin;
  }
  return getAppBaseUrl(env);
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
      `connect-src 'self' blob: https://app.aglit.ai https://api.github.com https://accounts.google.com https://oauth2.googleapis.com https://www.googleapis.com https://*.aglit.ai https://*.trycloudflare.com https://cloudflareinsights.com https://www.google-analytics.com https://region1.google-analytics.com https://www.googletagmanager.com wss://*.aglit.ai wss://*.trycloudflare.com${extraConnectSrc}`,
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

const ensureScopePrefixedPath = (rawPath: string, scopePrefix: string): string => {
  const normalizedScope = scopePrefix.replace(/\/$/, '');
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
  return `${normalizedScope}${normalized}`;
};

const PRESERVED_ROOT_ASSET_PATHS = new Set([
  '/favicon.png',
  '/logo-icon.png',
  '/aglit-splash-screen.mp4',
  '/startup-triangle-overlay-vertical.svg',
]);

const rewriteAssetUrls = (html: string, _agentId: string | null, scopePrefix: string): string => {
  const encodePath = (rawPath: string): string => ensureScopePrefixedPath(rawPath, scopePrefix);

  const shouldRewritePath = (value: string): boolean => {
    const trimmed = value.trim();
    if (trimmed.length === 0) {
      return false;
    }
    if (/^(?:[a-z][a-z0-9+\-.]*:|\/\/|#)/i.test(trimmed)) {
      return false;
    }
    if (trimmed.startsWith('/') && PRESERVED_ROOT_ASSET_PATHS.has(trimmed)) {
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
  const normalizedScope = scopePrefix.replace(/\/$/, '');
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
      const scopedRoute = ensureScopePrefixedPath(route, apiPrefix);
      return `${quote}${scopedRoute}`;
    });
  }

  return normalizeScopedPrefix(output);
};

const resolveScopeFromPath = (
  pathname: string
): { scope: ChatScope; prefix: string; matchedPrefix: string } | null => {
  for (const entry of ALL_CHAT_PATH_PREFIXES) {
    if (pathname === entry.prefix || pathname.startsWith(`${entry.prefix}/`)) {
      return { ...entry, matchedPrefix: entry.prefix };
    }
  }
  if (pathname === '/chat' || pathname.startsWith('/chat/')) {
    return { scope: DEFAULT_CHAT_SCOPE, prefix: DEFAULT_SCOPE_PREFIX, matchedPrefix: '/chat' };
  }
  return null;
};

const joinScopePath = (scopePrefix: string, remainder: string): string => {
  const normalizedScope = scopePrefix.replace(/\/$/, '');
  const normalizedRemainder =
    remainder.length === 0 ? '' : remainder.startsWith('/') ? remainder : `/${remainder}`;
  return normalizeScopedPrefix(`${normalizedScope}${normalizedRemainder}`);
};

const addNonceToInlineScripts = (html: string, nonce: string): string => {
  if (!nonce) {
    return html;
  }
  return html.replace(
    /<script\b(?![^>]*\bnonce\b)([^>]*)>/gi,
    (_match, attrs) => `<script${attrs} nonce="${nonce}">`
  );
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

const SESSION_SYNC_PUBLIC_PATH = `${REMOTE_PUBLIC_API_PREFIX}/session/sync`;
const SESSION_SYNC_USER_PATH = `${REMOTE_USER_API_PREFIX}/session/sync`;
const SESSION_SYNC_LEGACY_PATH = '/session/sync';
const WEB_SPOOF_TOKEN_COOKIE_NAME = 'aglit_spoof_token';
const WEB_SPOOF_TARGET_EMAIL_COOKIE_NAME = 'aglit_spoof_target_email';
const WEB_SPOOF_ACTOR_EMAIL_COOKIE_NAME = 'aglit_spoof_actor_email';
const SESSION_SYNC_PATHS = [SESSION_SYNC_PUBLIC_PATH, SESSION_SYNC_USER_PATH];

const ACCESS_TOKEN_COOKIE = 'aglit_access_token';
const REFRESH_TOKEN_COOKIE = 'aglit_refresh_token';
const ACCESS_TOKEN_EXPIRES_COOKIE = 'aglit_access_token_expires_at';
const AGENT_ID_COOKIE = 'aglit_chat_agent_id';
const DEVICE_ID_COOKIE = 'aglit_chat_device_id';
const SPOOF_TOKEN_COOKIE = 'aglit_spoof_token';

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

  // In production, keep a tight allowlist to reduce SSRF risk if tunnelUrl is ever polluted.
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

let cachedBaseChatHtml: string | null = null;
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

/**
 * Rewrite Vite dev asset URLs to use absolute paths to the Vite dev server.
 * This allows remote chat to work when accessed via a different origin (e.g., web-app proxy).
 *
 * Rewrites:
 * - /src/... → {viteServerUrl}/src/...
 * - /@vite/... → {viteServerUrl}/@vite/...
 * - /@react-refresh → {viteServerUrl}/@react-refresh
 * - /node_modules/.vite/... → {viteServerUrl}/node_modules/.vite/...
 */
const rewriteViteDevUrls = (html: string, viteServerUrl: string): string => {
  // Match src/href attributes with Vite dev paths (but not already absolute URLs)
  // Paths to rewrite: /src/, /@vite, /@react-refresh, /@fs/, /node_modules/.vite/
  const vitePathPattern = /(["'])(\/(?:src\/|@vite|@react-refresh|@fs\/|node_modules\/\.vite\/))/g;
  return html.replace(vitePathPattern, `$1${viteServerUrl}$2`);
};

const loadStaticChatTemplate = async (
  env: RemoteChatEnv,
  options: { allowViteDev?: boolean } = {}
): Promise<string> => {
  // In dev mode with Vite server configured, always fetch fresh from Vite (no caching for HMR).
  // For non-local clients (e.g., Android emulator via 10.0.2.2), prefer the proxied/static assets.
  const viteServerUrl = env.DEV_VITE_SERVER_URL?.trim();
  if (viteServerUrl && options.allowViteDev !== false) {
    try {
      const response = await fetch(`${viteServerUrl}/index.html`);
      if (response.ok) {
        let html = await response.text();
        // Rewrite Vite dev paths to absolute URLs so they work when served from a different origin
        html = rewriteViteDevUrls(html, viteServerUrl);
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

  if (cachedBaseChatHtml) {
    logTemplateSource('Using cached chat template');
    return cachedBaseChatHtml;
  }

  const fetchViaAssetsBinding = async (): Promise<string | null> => {
    if (!env.ASSETS || typeof env.ASSETS.fetch !== 'function') {
      return null;
    }
    try {
      const response = await env.ASSETS.fetch(new Request(`${STATIC_CONTENT_ORIGIN}/index.html`));
      if (response && response.ok) {
        return await response.text();
      }
      console.warn(
        '[RemoteChatProxy] ASSETS binding returned unexpected response',
        response?.status,
        response?.statusText
      );
    } catch (error) {
      console.error('[RemoteChatProxy] Failed to load chat template via ASSETS binding', error);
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
      const manifestKey =
        manifest['index.html'] ?? manifest['./index.html'] ?? manifest['/index.html'] ?? null;
      if (!manifestKey) {
        throw new Error('index.html missing from static content manifest');
      }
      const asset = await env.__STATIC_CONTENT.get(manifestKey, 'text');
      if (!asset) {
        throw new Error('index.html not found in static content storage');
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

  const fetchViaAppShell = async (): Promise<string | null> => {
    const appBaseUrl = getAppBaseUrl(env);
    try {
      const candidateUrls = [`${appBaseUrl}/remote-access/workspaces`, `${appBaseUrl}/`];
      let response: Response | null = null;
      for (const url of candidateUrls) {
        const next = await fetch(url);
        if (next.ok) {
          response = next;
          break;
        }
        console.warn(
          '[RemoteChatProxy] App shell fallback returned unexpected response',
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
        console.warn('[RemoteChatProxy] App shell fallback returned invalid HTML payload');
        return null;
      }
      logTemplateSource('Using app shell fallback template', { appBaseUrl });
      return html;
    } catch (error) {
      console.error('[RemoteChatProxy] Failed to load chat template via app shell fallback', error);
      return null;
    }
  };

  const rawHtml =
    (await fetchViaAssetsBinding()) ??
    (await fetchViaStaticContent()) ??
    (await fetchViaAppShell());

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
  html = html.replace(/(["'])\.\/assets\//g, '$1/assets/');
  html = html.replace(
    /<script defer src=['"]https:\/\/static.cloudflareinsights.com\/beacon.min.js['"] data-cf-beacon='[^>]*'><\/script>\s*<!-- End Cloudflare Web Analytics -->/i,
    ''
  );

  cachedBaseChatHtml = html;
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

  const upperMethod = method.toUpperCase();
  if (upperMethod !== 'GET' && upperMethod !== 'HEAD') {
    return new Response('Method Not Allowed', { status: 405 });
  }

  // In dev mode with Vite server configured, proxy asset requests to Vite
  const viteServerUrl = env.DEV_VITE_SERVER_URL?.trim();
  if (viteServerUrl && options.allowViteDev !== false) {
    try {
      const response = await fetch(`${viteServerUrl}/${normalizedKey}`, { method });
      if (response.ok) {
        return new Response(response.body, {
          status: response.status,
          statusText: response.statusText,
          headers: response.headers,
        });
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
        return new Response(response.body, {
          status: response.status,
          statusText: response.statusText,
          headers: response.headers,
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
        'Cache-Control': 'public, max-age=300',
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
      return new Response(response.body, {
        status: response.status,
        statusText: response.statusText,
        headers: response.headers,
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
  if (!relative || relative.startsWith('api/')) {
    return null;
  }
  return relative;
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
  const allowedOrigins = parseAllowedOrigins(env);
  applySecurityHeaders(headers, nonce, allowedOrigins);
  if (options.agentIdForCookie) {
    setAgentContextCookie(headers, options.agentIdForCookie, hasDevOrigins(allowedOrigins));
  }

  return new Response(assetResponse.body, {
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
    workspaceId?: string | null;
    companyId?: string | null;
    nonce?: string | null;
  }
): string => {
  let output = html;
  const title = toTrimmedString(options.title);
  const iconHref = toTrimmedString(options.iconHref);
  const iconType = iconHref?.toLowerCase().endsWith('.ico') ? 'image/x-icon' : null;
  const appleIconHref =
    iconHref?.toLowerCase().endsWith('/xai-logo.ico') === true
      ? iconHref.replace(/\/xai-logo\.ico$/i, '/xai-logo.png')
      : iconHref;
  const workspaceId = toTrimmedString(options.workspaceId);
  const companyId = toTrimmedString(options.companyId);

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

  if (iconHref) {
    const iconTag = `<link rel="icon"${iconType ? ` type="${iconType}"` : ''} href="${escapeHtml(iconHref)}" />`;
    const shortcutTag = `<link rel="shortcut icon"${iconType ? ` type="${iconType}"` : ''} href="${escapeHtml(iconHref)}" />`;
    const appleTag = `<link rel="apple-touch-icon" href="${escapeHtml(appleIconHref ?? iconHref)}" />`;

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
  const needsXaiTheme =
    workspaceId === 'aglref_46fb942c6f30c888a746928b04a33b7a' || companyId === 'x.ai';

  if (needsDemoStyle || needsPresentationScript || needsXaiTheme) {
    const nonceAttr = options.nonce ? ` nonce="${escapeHtml(options.nonce)}"` : '';
    const injected = [
      needsDemoStyle
        ? `<style id="aglit-vanity-demo-overrides">.pointer-events-none.fixed.right-4.top-4.z-40.hidden.justify-end.sm\\:flex{display:none!important;pointer-events:none!important;}</style>`
        : '',
      needsXaiTheme
        ? `<style id="aglit-xai-theme-overrides">:root{--aglit-theme-primary-rgb:196 203 212;--aglit-theme-secondary-rgb:126 134 146;--aglit-theme-app-bg:#06080d;--aglit-theme-bg-start:#11151c;--aglit-theme-bg-end:#05070b;--aglit-theme-sidebar-start:rgba(37,42,51,.9);--aglit-theme-sidebar-end:rgba(10,12,16,.72);--aglit-theme-text-gradient-start:#f3f6fb;--aglit-theme-text-gradient-end:#c3ccd8;}</style>`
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
          }).toString()})(${safeJson(title)}, ${safeJson(iconHref)}, ${safeJson(iconType)}, ${safeJson(appleIconHref)});</script>`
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

const buildErrorHtml = (
  content: ErrorPageContent,
  appBaseUrl: string = 'https://app.aglit.ai'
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
      @media (max-width: 480px) {
        .error-card {
          padding: 24px 20px;
        }
        .back-link {
          top: calc(16px + env(safe-area-inset-top, 0px));
          left: 16px;
          padding: 8px 12px;
        }
      }
    </style>
  </head>
  <body>
    <a class="back-link" href="${escapeHtml(appBaseUrl)}/" rel="noopener">
      <span class="back-link-icon">←</span>
      Back to app
    </a>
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
  // API endpoints are under /remote-access/{scope}/api/ paths
  const isApiEndpoint =
    url.pathname.startsWith(CHAT_SCOPE_API_PREFIXES.user) ||
    url.pathname.startsWith(CHAT_SCOPE_API_PREFIXES.public) ||
    url.pathname.startsWith(CHAT_SCOPE_API_PREFIXES.workspace);
  const wantsJson = acceptHeader.includes('application/json') || isApiEndpoint;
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
  if (wantsJson) {
    const response = c.json(payload, status);
    applySecurityHeaders(response.headers, effectiveNonce, allowedOrigins);
    return response;
  }
  const html = addNonceToInlineScripts(buildErrorHtml(content, appBaseUrl), effectiveNonce);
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
    let spoofToken: string | undefined;
    let spoofTargetEmail: string | undefined;
    let spoofActorEmail: string | undefined;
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
      spoofToken = readString('spoofToken');
      spoofTargetEmail = readString('spoofTargetEmail');
      spoofActorEmail = readString('spoofActorEmail');
      redirectTo = readString('redirectTo');
    } else {
      const payload = await c.req.json<{
        sessionId?: string;
        csrfToken?: string;
        accessToken?: string;
        refreshToken?: string;
        accessTokenExpiresAt?: string | null;
        spoofToken?: string | null;
        spoofTargetEmail?: string | null;
        spoofActorEmail?: string | null;
      }>();
      sessionId = payload.sessionId;
      csrfToken = payload.csrfToken;
      accessToken = payload.accessToken;
      refreshToken = payload.refreshToken;
      accessTokenExpiresAt = payload.accessTokenExpiresAt;
      spoofToken = payload.spoofToken ?? undefined;
      spoofTargetEmail = payload.spoofTargetEmail ?? undefined;
      spoofActorEmail = payload.spoofActorEmail ?? undefined;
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

    const buildClientCookie = (
      name: string,
      value: string | null,
      maxAgeSeconds?: number
    ): string =>
      `${name}=${encodeURIComponent(value ?? '')}; Path=/; SameSite=${sameSitePolicy}${
        isSecure ? '; Secure' : ''
      }${typeof maxAgeSeconds === 'number' ? `; Max-Age=${maxAgeSeconds}` : '; Max-Age=0'}`;

    c.header(
      'Set-Cookie',
      buildClientCookie(
        WEB_SPOOF_TOKEN_COOKIE_NAME,
        typeof spoofToken === 'string' && spoofToken.trim().length > 0 ? spoofToken.trim() : null,
        typeof spoofToken === 'string' && spoofToken.trim().length > 0 ? 60 * 60 * 8 : undefined
      ),
      { append: true }
    );
    c.header(
      'Set-Cookie',
      buildClientCookie(
        WEB_SPOOF_TARGET_EMAIL_COOKIE_NAME,
        typeof spoofTargetEmail === 'string' && spoofTargetEmail.trim().length > 0
          ? spoofTargetEmail.trim().toLowerCase()
          : null,
        typeof spoofTargetEmail === 'string' && spoofTargetEmail.trim().length > 0
          ? 60 * 60 * 8
          : undefined
      ),
      { append: true }
    );
    c.header(
      'Set-Cookie',
      buildClientCookie(
        WEB_SPOOF_ACTOR_EMAIL_COOKIE_NAME,
        typeof spoofActorEmail === 'string' && spoofActorEmail.trim().length > 0
          ? spoofActorEmail.trim().toLowerCase()
          : null,
        typeof spoofActorEmail === 'string' && spoofActorEmail.trim().length > 0
          ? 60 * 60 * 8
          : undefined
      ),
      { append: true }
    );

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
        if (redirectUrl.pathname === '/remote-access/user/desktop') {
          redirectUrl.pathname = '/workspaces';
        }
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

  const mapTokenToUser = async (token: string) => {
    if (token.startsWith('aglit_spoof_')) {
      const spoofRecord = await authService.validateSpoofToken(token);
      if (!spoofRecord) {
        return null;
      }
      return {
        email: spoofRecord.subjectEmail,
        id: spoofRecord.subjectUserId,
        actorEmail: spoofRecord.actorEmail,
        source: 'spoof-token' as const,
      };
    }
    const info = await authService.verifyGoogleToken(token);
    if (!info?.email) {
      return null;
    }
    const normalizedEmail = info.email.toLowerCase();
    try {
      const user = await userService.getUserByEmail(normalizedEmail);
      if (user) {
        return { email: normalizedEmail, id: user.id };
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
          source: mappedUser.source === 'spoof-token' ? 'spoof-token' : 'remote-session',
          accessToken: tokenFromQuery,
          actorEmail: mappedUser.actorEmail,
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
        source: mappedUser.source ?? 'oauth-token',
        accessToken: token,
        actorEmail: mappedUser.actorEmail,
      };
    }
  }

  const cookieHeader = c.req.header('cookie') ?? c.req.header('Cookie') ?? null;
  const spoofTokenFromCookie = parseCookieValue(cookieHeader, SPOOF_TOKEN_COOKIE);
  if (spoofTokenFromCookie) {
    const mappedUser = await mapTokenToUser(spoofTokenFromCookie.trim());
    if (mappedUser) {
      return {
        email: mappedUser.email,
        id: mappedUser.id,
        source: mappedUser.source ?? 'spoof-token',
        accessToken: spoofTokenFromCookie.trim(),
        actorEmail: mappedUser.actorEmail,
      };
    }
  }
  const sessionId = authService.extractSessionFromCookie(cookieHeader);
  const cookieAccessToken = parseCookieValue(cookieHeader, ACCESS_TOKEN_COOKIE);
  const cookieRefreshToken = parseCookieValue(cookieHeader, REFRESH_TOKEN_COOKIE);
  const cookieExpiresAt = parseCookieValue(cookieHeader, ACCESS_TOKEN_EXPIRES_COOKIE);

  if (sessionId) {
    try {
      const session = await authService.validateSession(sessionId);
      if (session?.email) {
        return {
          email: session.email,
          id: session.userId,
          source: 'session',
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
        source: mappedUser.source ?? 'oauth-token',
        accessToken: cookieAccessToken,
        actorEmail: mappedUser.actorEmail,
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
            source: 'oauth-token',
            accessToken: refreshed.accessToken,
          };
        }
      }
    } catch (error) {
      console.warn('[RemoteChatProxy] Refresh with cookie token failed', error);
    }
  }

  return null;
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
  const cookieValue = `${AGENT_ID_COOKIE}=${encoded}; Path=/remote-access; HttpOnly;${secureFlag} SameSite=Strict; Max-Age=300`;
  headers.append('Set-Cookie', cookieValue);
  infoLog('[RemoteChatProxy] Setting agent context cookie', { agentId, isDev });
};

const clearAgentContextCookie = (headers: Headers, isDev: boolean = false) => {
  const secureFlag = isDev ? '' : ' Secure;';
  const cookieValue = `${AGENT_ID_COOKIE}=; Path=/remote-access; HttpOnly;${secureFlag} SameSite=Strict; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Max-Age=0`;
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
  const cookieValue = `${DEVICE_ID_COOKIE}=${encoded}; Path=/remote-access; HttpOnly;${secureFlag} SameSite=Strict; Max-Age=86400`;
  headers.append('Set-Cookie', cookieValue);
  infoLog('[RemoteChatProxy] Setting device context cookie', { deviceId, isDev });
};

const clearDeviceContextCookie = (headers: Headers, isDev: boolean = false) => {
  const secureFlag = isDev ? '' : ' Secure;';
  headers.append(
    'Set-Cookie',
    `${DEVICE_ID_COOKIE}=; Path=/remote-access; HttpOnly;${secureFlag} SameSite=Strict; Max-Age=0`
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
  rewritten += '; Path=/remote-access; SameSite=Strict';
  if (requestUrl.startsWith('https://') && !/;\s*Secure\b/i.test(rewritten)) {
    rewritten += '; Secure';
  }
  return rewritten;
};

const splitSetCookieHeaderValue = (setCookieValue: string): string[] =>
  setCookieValue
    .split(/\r?\n/)
    .map(value => value.trim())
    .filter(Boolean);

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
    infoLog('[RemoteChatProxy] getTunnelRegistration: found record:', {
      userId,
      enabled: parsed.enabled,
      hasTunnelUrl: Boolean(parsed.tunnelUrl),
    });
    return parsed;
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
  const directTunnelInfo = await getTunnelRegistration(c, userId);
  if (!requestedDeviceId) {
    return {
      tunnelInfo: directTunnelInfo,
      ownerUserId: userId,
      sharedDevice: null,
    };
  }

  const sharedDevice =
    (await loadScopedSharedDeviceForUser(getRemoteEnv(c), userId, requestedDeviceId)) ??
    (viewerEmail
      ? await loadCompanyScopedSharedDeviceForEmailDomain(
          getRemoteEnv(c),
          viewerEmail,
          requestedDeviceId
        )
      : null) ??
    (await loadScopedSharedDeviceByDeviceId(getRemoteEnv(c), requestedDeviceId));
  const directPinnedDevice =
    directTunnelInfo && requestedDeviceId
      ? findDeviceById(directTunnelInfo, requestedDeviceId)
      : undefined;
  const sharedOwnerUserId =
    typeof sharedDevice?.ownerUserId === 'string' ? sharedDevice.ownerUserId.trim() : '';
  const sharedDeviceTunnelUrl =
    sharedDevice && typeof sharedDevice.tunnelUrl === 'string' ? sharedDevice.tunnelUrl.trim() : '';
  const normalizedSharedTunnelOrigin = sharedDeviceTunnelUrl
    ? normalizeTunnelOrigin(sharedDeviceTunnelUrl, getRemoteEnv(c)).origin
    : null;
  const scopedSharedDeviceRegistration =
    sharedDevice && sharedDeviceTunnelUrl && normalizedSharedTunnelOrigin && requestedDeviceId
      ? {
          deviceId: requestedDeviceId,
          deviceName:
            typeof sharedDevice.deviceName === 'string' && sharedDevice.deviceName.trim()
              ? sharedDevice.deviceName.trim()
              : 'Shared Desktop',
          tunnelUrl: sharedDeviceTunnelUrl,
          enabled: sharedDevice.enabled !== false,
          registeredAt:
            typeof sharedDevice.registeredAt === 'string' && sharedDevice.registeredAt.trim()
              ? sharedDevice.registeredAt.trim()
              : new Date().toISOString(),
          lastUpdated:
            typeof sharedDevice.lastUpdated === 'string' && sharedDevice.lastUpdated.trim()
              ? sharedDevice.lastUpdated.trim()
              : new Date().toISOString(),
          ...(typeof sharedDevice.lastSeen === 'string' && sharedDevice.lastSeen.trim()
            ? { lastSeen: sharedDevice.lastSeen.trim() }
            : {}),
        }
      : null;
  if (directPinnedDevice && (!sharedOwnerUserId || sharedOwnerUserId === userId)) {
    return {
      tunnelInfo: directTunnelInfo,
      ownerUserId: userId,
      sharedDevice: null,
    };
  }

  if (!sharedOwnerUserId || sharedOwnerUserId === userId) {
    const candidateDevices: DeviceRegistration[] = [];
    if (directPinnedDevice?.tunnelUrl && directPinnedDevice.enabled !== false) {
      candidateDevices.push(directPinnedDevice);
    }
    if (
      scopedSharedDeviceRegistration &&
      (!directPinnedDevice?.tunnelUrl ||
        directPinnedDevice.tunnelUrl !== scopedSharedDeviceRegistration.tunnelUrl)
    ) {
      candidateDevices.push(scopedSharedDeviceRegistration);
    }
    if (candidateDevices.length === 0 && scopedSharedDeviceRegistration) {
      candidateDevices.push(scopedSharedDeviceRegistration);
    }
    return {
      tunnelInfo:
        candidateDevices.length > 0 && requestedDeviceId
          ? {
              userId: sharedOwnerUserId || userId,
              enabled: true,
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

  const ownerTunnelInfo = await getTunnelRegistration(c, sharedOwnerUserId);
  const ownerPinnedDevice =
    ownerTunnelInfo && requestedDeviceId
      ? findDeviceById(ownerTunnelInfo, requestedDeviceId)
      : undefined;
  if (!ownerTunnelInfo || !ownerPinnedDevice) {
    if (scopedSharedDeviceRegistration) {
      return {
        tunnelInfo: {
          userId: sharedOwnerUserId,
          enabled: true,
          devices: [scopedSharedDeviceRegistration],
        },
        ownerUserId: sharedOwnerUserId,
        sharedDevice,
      };
    }
    return {
      tunnelInfo: directTunnelInfo,
      ownerUserId: userId,
      sharedDevice,
    };
  }

  if (scopedSharedDeviceRegistration) {
    const candidateDevices: DeviceRegistration[] = [scopedSharedDeviceRegistration];
    if (
      ownerPinnedDevice.tunnelUrl &&
      ownerPinnedDevice.enabled !== false &&
      ownerPinnedDevice.tunnelUrl !== scopedSharedDeviceRegistration.tunnelUrl
    ) {
      candidateDevices.push(ownerPinnedDevice);
    }
    return {
      tunnelInfo: {
        userId: sharedOwnerUserId,
        enabled: true,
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

  if (
    isLocalDevRemoteChatEnv(getRemoteEnv(c)) &&
    effectiveRequestedDeviceId &&
    getRemoteDeviceIdAliases(effectiveRequestedDeviceId).includes(
      CANONICAL_HARDCODED_DEMO_MAC_DEVICE_ID
    )
  ) {
    return {
      tunnelInfo: {
        userId: 'local-dev-demo-mac',
        enabled: true,
        devices: [buildLocalDevWorkspaceDevice()],
      },
      ownerUserId: 'local-dev-demo-mac',
      sharedDevice: null,
    };
  }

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
  const sharedDeviceTunnelUrl =
    effectiveSharedDevice && typeof effectiveSharedDevice.tunnelUrl === 'string'
      ? effectiveSharedDevice.tunnelUrl.trim()
      : '';
  const ownerTunnelInfo = ownerUserId ? await getTunnelRegistration(c, ownerUserId) : null;
  const ownerPinnedDevice =
    ownerTunnelInfo && effectiveRequestedDeviceId
      ? findDeviceById(ownerTunnelInfo, effectiveRequestedDeviceId)
      : undefined;

  const normalizedScopedTunnelOrigin = sharedDeviceTunnelUrl
    ? normalizeTunnelOrigin(sharedDeviceTunnelUrl, getRemoteEnv(c)).origin
    : null;

  // Published workspaces can have duplicate candidates for the same device: a scoped/shared
  // mapping plus the owner's current USER_TUNNELS record. Keep both, but order them by
  // freshness so an old shared tunnel cannot pin the workspace to a dead trycloudflare URL.
  if (effectiveSharedDevice && sharedDeviceTunnelUrl && normalizedScopedTunnelOrigin) {
    const scopedDeviceRegistration: DeviceRegistration = {
      deviceId: effectiveRequestedDeviceId,
      deviceName:
        typeof effectiveSharedDevice.deviceName === 'string' &&
        effectiveSharedDevice.deviceName.trim()
          ? effectiveSharedDevice.deviceName.trim()
          : 'Shared Desktop',
      tunnelUrl: sharedDeviceTunnelUrl,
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
    };
    // Prefer the owner's current USER_TUNNELS mapping for the requested device.
    // Scoped shared-device records can lag behind quick-tunnel hostname rotations,
    // so using the owner tunnel first gives us autoheal behavior.
    const candidateDevices: DeviceRegistration[] = [scopedDeviceRegistration];
    if (
      ownerPinnedDevice?.tunnelUrl &&
      ownerPinnedDevice.enabled !== false &&
      ownerPinnedDevice.tunnelUrl !== sharedDeviceTunnelUrl
    ) {
      candidateDevices.push(ownerPinnedDevice);
    }
    console.warn('[RemoteChatProxy] Anonymous workspace resolved via scoped device tunnel', {
      workspaceId,
      requestedDeviceId: effectiveRequestedDeviceId,
      ownerUserId: ownerUserId || null,
      tunnelUrl: sharedDeviceTunnelUrl,
      ownerTunnelUrl: ownerPinnedDevice?.tunnelUrl ?? null,
    });
    infoLog('[RemoteChatProxy] Resolved shared workspace device via scoped tunnel URL', {
      workspaceId,
      requestedDeviceId: effectiveRequestedDeviceId,
      ownerUserId: ownerUserId || null,
      scopeType: effectiveSharedDevice.scopeType ?? null,
      scopeId: effectiveSharedDevice.scopeId ?? null,
    });

    return {
      tunnelInfo: {
        userId: ownerUserId || 'scoped-shared-device',
        enabled: true,
        devices: orderDevicesForFallback(candidateDevices),
      },
      ownerUserId: ownerUserId || null,
      sharedDevice: effectiveSharedDevice,
    };
  }

  if (ownerPinnedDevice?.tunnelUrl && effectiveSharedDevice) {
    console.warn('[RemoteChatProxy] Anonymous workspace resolved via owner device tunnel', {
      workspaceId,
      requestedDeviceId: effectiveRequestedDeviceId,
      ownerUserId,
      tunnelUrl: ownerPinnedDevice.tunnelUrl,
      scopedTunnelUrl: sharedDeviceTunnelUrl || null,
    });
    infoLog('[RemoteChatProxy] Resolved shared workspace device via owner tunnel URL', {
      workspaceId,
      requestedDeviceId: effectiveRequestedDeviceId,
      ownerUserId,
      scopeType: effectiveSharedDevice.scopeType ?? null,
      scopeId: effectiveSharedDevice.scopeId ?? null,
    });

    return {
      tunnelInfo: {
        userId: ownerUserId,
        enabled: true,
        devices: [ownerPinnedDevice],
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
  requestedDeviceSource: 'query' | 'agent' | 'cookie' | null,
  nonce: string,
  viewerEmail?: string | null
): Promise<string | Response> => {
  if (workspaceId && requestedDeviceId) {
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
        code: 'anywhere_access_disabled',
        title: 'Anywhere Access is disabled',
        message: 'No devices have Anywhere Access enabled.',
        hint: 'Open the Aglit desktop app, enable Anywhere Access, then retry.',
        actions: [{ label: 'Retry', href: c.req.url, primary: true }],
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
      {
        status: 404,
        code: 'device_not_found',
        title: 'Device not found',
        message:
          requestedDeviceSource === 'cookie'
            ? 'Your previous desktop device is no longer available.'
            : 'The requested desktop device is no longer available.',
        hint: 'Open the desktop app to re-enable Anywhere Access, then retry.',
        actions: [{ label: 'Retry', href: c.req.url, primary: true }],
      },
      nonce
    );
  }

  const tunnelOrigin = normalizeTunnelOrigin(selectedDevice.tunnelUrl, getRemoteEnv(c)).origin;
  if (!tunnelOrigin) {
    return respondWithError(
      c,
      {
        status: 502,
        code: 'tunnel_unreachable',
        title: 'Connecting to desktop…',
        message: 'We could not connect to the selected desktop device.',
        hint: 'Ensure the Aglit desktop app is running, then retry.',
        actions: [{ label: 'Retry', href: c.req.url, primary: true }],
      },
      nonce
    );
  }

  return tunnelOrigin;
};

const resolveAnonymousWorkspaceTunnelBaseUrl = async (
  c: HonoRequestContext,
  workspaceId: string | null,
  requestedDeviceId: string | null,
  requestedDeviceSource: 'query' | 'agent' | 'cookie' | null,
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
      {
        status: 404,
        code: 'device_not_found',
        title: 'Device not found',
        message:
          requestedDeviceSource === 'cookie'
            ? 'Your previous shared desktop device is no longer available.'
            : 'The requested shared desktop device is no longer available.',
        hint: 'Open the original workspace link again or re-enable Anywhere Access on the desktop app.',
        actions: [{ label: 'Retry', href: c.req.url, primary: true }],
      },
      nonce
    );
  }

  const tunnelOrigin = normalizeTunnelOrigin(selectedDevice.tunnelUrl, getRemoteEnv(c)).origin;
  if (!tunnelOrigin) {
    return respondWithError(
      c,
      {
        status: 502,
        code: 'tunnel_unreachable',
        title: 'Connecting to workspace…',
        message: 'We could not connect to the shared desktop device for this workspace.',
        hint: 'Ensure the desktop app is running, then retry.',
        actions: [{ label: 'Retry', href: c.req.url, primary: true }],
      },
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
    userEmail: authenticatedUser.email,
  });

  const { tunnelInfo } = await resolveTunnelRegistrationForRequestedDevice(
    c,
    user.id,
    deviceId ?? null,
    authenticatedUser.email
  );

  infoLog('[RemoteChatProxy] resolveAgentBaseUrl tunnel check:', {
    userId: user.id,
    hasTunnelInfo: !!tunnelInfo,
    enabled: tunnelInfo?.enabled ?? null,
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
        actions: [{ label: 'Try again', href: c.req.url }],
      },
      nonce
    );
  }

  // Determine the tunnel URL based on device routing
  let targetTunnelUrl: string | undefined;
  let targetDeviceName: string | undefined;

  if (deviceId) {
    // Multi-device routing: find the specific device
    const device = findDeviceById(tunnelInfo, deviceId);
    if (!device) {
      console.warn('[RemoteChatProxy] Device not found:', {
        userId: user.id,
        deviceId,
        availableDevices: tunnelInfo.devices?.map(d => d.deviceId) ?? [],
      });
      return respondWithError(
        c,
        {
          status: 404,
          code: 'device_not_found',
          title: 'Device not found',
          message: `The device "${deviceId}" is not registered or is offline.`,
          hint: 'The device may have been disconnected. Try refreshing your agent list.',
          actions: [{ label: 'Refresh', href: c.req.url }],
        },
        nonce
      );
    }
    targetTunnelUrl = device.tunnelUrl;
    targetDeviceName = device.deviceName;
    infoLog('[RemoteChatProxy] Multi-device routing to:', {
      deviceId,
      deviceName: targetDeviceName,
      tunnelUrl: targetTunnelUrl,
    });
  } else {
    // Legacy single-device mode or no device specified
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
          actions: [{ label: 'Try again', href: c.req.url }],
        },
        nonce
      );
    }
    // Use primary (most recently updated, prefer non-legacy) device
    const primaryDevice = selectPrimaryDevice(enabledDevices);
    const chosenDevice = primaryDevice ?? enabledDevices[0];
    targetTunnelUrl = chosenDevice.tunnelUrl;
    targetDeviceName = chosenDevice.deviceName;
  }

  const normalized = normalizeTunnelOrigin(targetTunnelUrl, getRemoteEnv(c));
  const tunnelOrigin = normalized.origin;
  if (!tunnelOrigin) {
    console.warn('[RemoteChatProxy] Invalid tunnel URL rejected:', {
      userId: user.id,
      deviceName: targetDeviceName,
      reason: normalized.reason ?? 'invalid',
    });
    return respondWithError(
      c,
      {
        status: 502,
        code: 'tunnel_unreachable',
        title: 'Connecting to desktop agent…',
        message: 'We could not determine the remote tunnel address for your desktop app.',
        hint: 'Ensure the desktop app is running and Anywhere Access is enabled, then retry.',
        actions: [{ label: 'Retry', href: c.req.url, primary: true }],
      },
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
      email: string;
      userId?: string | null;
      authMode: 'oauth' | 'api_key' | 'email';
    };
  }
): Promise<Request> => {
  const headers = new Headers(original.headers);
  const targetUrlObj = new URL(targetUrl);
  const originalUrl = new URL(original.url);
  const originalCookieHeader = headers.get('cookie') ?? headers.get('Cookie');
  const originalAcceptHeader = headers.get('accept') ?? headers.get('Accept') ?? '';
  const explicitPublicChatSessionHeader = readPublicChatSessionIdFromRequest(original);
  const cookiePublicChatSessionId = parseCookieValue(
    originalCookieHeader,
    'aglit_public_chat_session'
  );
  const normalizedPublicChatSessionHeader =
    explicitPublicChatSessionHeader?.startsWith('workspace:') &&
    cookiePublicChatSessionId &&
    !cookiePublicChatSessionId.startsWith('workspace:')
      ? cookiePublicChatSessionId
      : explicitPublicChatSessionHeader;
  const remoteSessionCookie =
    parseCookieValue(originalCookieHeader, 'aglit_remote_session') ??
    parseCookieValue(originalCookieHeader, 'aglit_remote_session_token');
  const remoteSessionHeader =
    headers.get('x-aglit-remote-session') ?? headers.get('X-Aglit-Remote-Session');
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
  headers.delete('x-aglit-user-email');
  headers.delete('x-aglit-user-id');
  headers.delete('x-aglit-user-token');
  headers.delete('x-aglit-auth-mode');
  headers.delete(AGLIT_PROXY_TARGET_HOST_HEADER);
  headers.delete('x-aglit-remote-session');
  headers.delete('X-Aglit-Remote-Session');

  const requestScopedApiKey = readApiKeyFromRequest(original);
  if (requestScopedApiKey && !headers.get('x-api-key')) {
    headers.set('x-api-key', requestScopedApiKey);
  }
  if (normalizedPublicChatSessionHeader && !headers.get('x-aglit-public-chat-session')) {
    headers.set('x-aglit-public-chat-session', normalizedPublicChatSessionHeader);
  }
  if (
    explicitPublicChatSessionHeader?.startsWith('workspace:') &&
    normalizedPublicChatSessionHeader &&
    normalizedPublicChatSessionHeader !== explicitPublicChatSessionHeader
  ) {
    targetUrlObj.searchParams.delete('publicChatSessionId');
    targetUrlObj.searchParams.delete('public_chat_session_id');
  }
  if (
    normalizedPublicChatSessionHeader &&
    (targetUrlObj.pathname.startsWith(`${REMOTE_WORKSPACE_API_PREFIX}/`) ||
      targetUrlObj.pathname.startsWith('/remote-access/public/api/')) &&
    !targetUrlObj.searchParams.has('publicChatSessionId')
  ) {
    targetUrlObj.searchParams.set('publicChatSessionId', normalizedPublicChatSessionHeader);
  }

  const safeCookies = filterSafeCookies(originalCookieHeader);
  let forwardedCookies =
    stripRemoteSessionHeader || remoteSessionOverride
      ? removeCookiesByName(safeCookies, REMOTE_SESSION_COOKIE_NAMES)
      : safeCookies;
  if (
    originalUrl.pathname.startsWith('/devices/') ||
    originalUrl.pathname.startsWith(REMOTE_WORKSPACE_API_PREFIX)
  ) {
    forwardedCookies = removeCookiesByName(forwardedCookies, new Set([AGENT_ID_COOKIE]));
  }
  if (normalizedPublicChatSessionHeader?.trim()) {
    forwardedCookies = removeCookiesByName(forwardedCookies, PUBLIC_CHAT_SESSION_COOKIE_NAMES);
    forwardedCookies = removeCookiesByName(forwardedCookies, new Set([AGENT_ID_COOKIE]));
  }
  const normalizedAccept = originalAcceptHeader.toLowerCase();
  const wantsEventStream = normalizedAccept.includes('text/event-stream');

  if (user && options?.suppressUserAuthHeaders !== true) {
    headers.set('cf-access-authenticated-user-email', user.email);
    headers.set('x-cloudflare-oauth-email', user.email);
    headers.set('x-aglit-user-email', user.email);
    if (user.id) {
      headers.set('x-aglit-user-id', user.id);
    }
    if (user.accessToken && shouldForwardBearerAuthToTarget(targetUrl)) {
      headers.set('x-aglit-user-token', user.accessToken);
      headers.set('Authorization', `Bearer ${user.accessToken}`);
      headers.set('X-Aglit-Authorization', `Bearer ${user.accessToken}`);
    }
  }
  if (options?.workerIdentity) {
    headers.set('x-aglit-user-email', options.workerIdentity.email);
    headers.delete('cf-access-authenticated-user-email');
    headers.delete('x-cloudflare-oauth-email');
    if (options.workerIdentity.userId?.trim()) {
      headers.set('x-aglit-user-id', options.workerIdentity.userId.trim());
    } else {
      headers.delete('x-aglit-user-id');
    }
  }
  if (forwardedCookies) {
    headers.set('Cookie', forwardedCookies);
  }
  // Forward remote session token for user-authenticated remote chat (required for SSE/streams)
  // unless explicitly disabled by caller for device-scoped auth requests.
  if (!stripRemoteSessionHeader) {
    const effectiveRemoteSession =
      remoteSessionOverride || remoteSessionHeader || remoteSessionCookie;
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
  const effectiveProxyHost = preservedForwardedHost || targetUrlObj.host;

  const workerIdentityAuthMode = options?.workerIdentity?.authMode;
  if (workerIdentityAuthMode) {
    headers.set('x-aglit-auth-mode', workerIdentityAuthMode);
  } else if (user) {
    headers.set('x-aglit-auth-mode', user.accessToken ? 'oauth' : user.source);
  } else if (requestScopedApiKey) {
    headers.set('x-aglit-auth-mode', 'api_key');
  }
  headers.set(AGLIT_PROXY_TARGET_HOST_HEADER, effectiveProxyHost);
  headers.set('x-forwarded-host', effectiveProxyHost);
  headers.set('x-forwarded-proto', 'https');
  headers.set('x-aglit-original-host', preservedForwardedHost);
  // Agent ID is resolved from subdomain on the backend - not passed via header for security
  headers.delete('host');

  const normalizedBodyBuffer = normalizeLegacyToolExecuteBodyBuffer(bodyBuffer, targetUrlObj);

  const init: RequestInit = {
    method: original.method,
    headers,
    redirect: 'manual',
  };

  // Use pre-buffered body for retry support
  if (normalizedBodyBuffer !== null) {
    init.body = normalizedBodyBuffer;
  }

  const workerIdentityEmail =
    options?.workerIdentity?.email?.trim().toLowerCase() ||
    user?.email?.trim().toLowerCase() ||
    null;
  const workerIdentityUserId = options?.workerIdentity?.userId?.trim() || user?.id?.trim() || '';
  const workerIdentityMode =
    options?.workerIdentity?.authMode ||
    (user?.id ? 'oauth' : requestScopedApiKey ? 'api_key' : null);

  if (shouldAttachRemoteWorkerIdentity(targetUrl) && workerIdentityEmail && workerIdentityMode) {
    const privateKey = await importRemoteWorkerIdentityPrivateKey(env);
    const timestamp = String(Date.now());
    const nonceBytes = new Uint8Array(16);
    crypto.getRandomValues(nonceBytes);
    const nonce = Array.from(nonceBytes)
      .map(byte => byte.toString(16).padStart(2, '0'))
      .join('');
    const bodyHash = await sha256Base64url(serializeTunnelRequestBody(normalizedBodyBuffer));
    const identityPath = `${targetUrlObj.pathname}${targetUrlObj.search}`;
    const payload = buildRemoteWorkerIdentityPayload({
      method: original.method,
      path: identityPath,
      email: workerIdentityEmail || WORKER_API_KEY_IDENTITY_EMAIL,
      userId: workerIdentityUserId,
      authMode: workerIdentityMode,
      timestamp,
      nonce,
      bodyHash,
    });
    const signature = await crypto.subtle.sign(
      { name: 'RSASSA-PKCS1-v1_5' },
      privateKey,
      new TextEncoder().encode(payload)
    );
    headers.set('x-aglit-auth-mode', workerIdentityMode);
    headers.set('x-aglit-worker-identity-version', REMOTE_WORKER_IDENTITY_VERSION);
    headers.set('x-aglit-worker-identity-algorithm', REMOTE_WORKER_IDENTITY_ALGORITHM);
    headers.set('x-aglit-worker-identity-timestamp', timestamp);
    headers.set('x-aglit-worker-identity-nonce', nonce);
    headers.set(
      'x-aglit-worker-identity-signature',
      btoa(String.fromCharCode(...new Uint8Array(signature)))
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

const serveStaticChatPage = async (
  c: HonoRequestContext,
  options: {
    scope: ChatScope;
    agentId: string | null;
    deviceId: string | null;
    authenticatedUser: AuthenticatedUser | null;
    nonce: string;
    url: URL;
  }
): Promise<Response> => {
  const { scope, agentId, deviceId, authenticatedUser, nonce, url } = options;
  const env = getRemoteEnv(c);

  const devOrigins = parseAllowedOrigins(env);
  const isDev = hasDevOrigins(devOrigins);
  const allowViteDev =
    Boolean(env.DEV_VITE_SERVER_URL?.trim()) &&
    (isDev ||
      url.hostname === 'localhost' ||
      url.hostname === '127.0.0.1' ||
      url.hostname === '::1');
  const baseHtml = await loadStaticChatTemplate(env, { allowViteDev });
  const basePath = CHAT_SCOPE_PREFIXES[scope] ?? CHAT_SCOPE_PREFIXES[DEFAULT_CHAT_SCOPE];
  const apiPath = CHAT_SCOPE_API_PREFIXES[scope] ?? CHAT_SCOPE_API_PREFIXES[DEFAULT_CHAT_SCOPE];

  // In dev mode, use relative URLs so Vite proxy can forward requests to the worker.
  // This avoids CORS issues when the page is served via Vite (6173) but API is at worker (8787).
  // In production, use the request origin since everything is on the same domain.
  // Use relative URL in dev mode, absolute URL in production
  const isVanityWorkspaceHost =
    scope === 'workspace' &&
    url.hostname.trim().toLowerCase() !== 'app.aglit.ai' &&
    url.hostname.trim().toLowerCase().endsWith('.aglit.ai');
  const apiBaseUrl = isDev ? apiPath : url.origin.replace(/\/$/, '') + apiPath;
  const vanitySubdomain =
    scope === 'workspace' && isVanityWorkspaceHost ? url.hostname.trim().split('.')[0] : null;
  const workspaceId =
    url.searchParams.get('workspaceId') ||
    (scope === 'workspace' ? resolveBuiltinWorkspaceIdByVanitySubdomain(vanitySubdomain) : null);
  const requestApiKey = readApiKeyFromRequest(c.req.raw);
  const builtinWorkspaceBootstrap =
    scope === 'workspace' && workspaceId
      ? resolveBuiltinPublicWorkspaceBootstrap({
          workspaceId,
          vanitySubdomain,
          requestOrigin: url.origin,
        })
      : { accessPatch: null, isDemoComputer: false };
  const absoluteBrandingOrigin = isVanityWorkspaceHost ? url.origin.replace(/\/$/, '') : null;
  let publishedWorkspaceAccessPayload = materializeWorkspaceAccessPayloadForPublicRequest(
    scope === 'workspace' && workspaceId
      ? buildRequestScopedWorkspaceAccessPayload({
          workspaceId,
          deviceId,
          vanitySubdomain,
          apiKey: requestApiKey,
          absoluteBrandingOrigin,
          requestOrigin: url.origin,
        })
      : null,
    workspaceId,
    deviceId,
    {
      apiKey: requestApiKey,
      absoluteBrandingOrigin,
      vanitySubdomain,
    }
  );
  if (scope === 'workspace' && workspaceId) {
    try {
      const bootstrapResources = await loadWorkspaceBootstrapResourcesForPublicRequest(
        url,
        c.req.raw,
        workspaceId,
        {
          companyId: trimOptionalString(publishedWorkspaceAccessPayload?.companyId),
          organizationId: trimOptionalString(publishedWorkspaceAccessPayload?.organizationId),
          teamId: trimOptionalString(publishedWorkspaceAccessPayload?.teamId),
          deviceId,
        }
      );
      if (bootstrapResources) {
        publishedWorkspaceAccessPayload = {
          ...(publishedWorkspaceAccessPayload ?? {}),
          bootstrapResources,
        };
      }
    } catch (error) {
      console.warn('[RemoteChatProxy] Failed to load workspace bootstrap resources for shell', {
        workspaceId,
        deviceId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  const workspacePrimaryAssistantAgentId =
    trimOptionalString(publishedWorkspaceAccessPayload?.primaryAssistantAgentId) || null;
  const bootstrapAgentId =
    trimOptionalString(agentId) ||
    (scope === 'workspace' ? workspacePrimaryAssistantAgentId : null) ||
    null;
  const workspaceBrandLabel =
    trimOptionalString(publishedWorkspaceAccessPayload?.displayName) ||
    trimOptionalString(publishedWorkspaceAccessPayload?.companyName) ||
    trimOptionalString(publishedWorkspaceAccessPayload?.organizationName) ||
    trimOptionalString(publishedWorkspaceAccessPayload?.teamName) ||
    trimOptionalString(publishedWorkspaceAccessPayload?.slug);
  const workspaceDocumentTitle = workspaceBrandLabel
    ? `${workspaceBrandLabel} Workspace`
    : 'Aglit AI';
  const isXaiWorkspace =
    trimOptionalString(publishedWorkspaceAccessPayload?.companyId)?.toLowerCase() === 'x.ai' ||
    trimOptionalString(publishedWorkspaceAccessPayload?.companyName)?.toLowerCase() === 'xai' ||
    trimOptionalString(publishedWorkspaceAccessPayload?.displayName)?.toLowerCase() === 'xai';
  const workspaceIconHref = isXaiWorkspace
    ? trimOptionalString(publishedWorkspaceAccessPayload?.documentIconUrl) ||
      `${url.origin.replace(/\/$/, '')}/xai-logo.ico`
    : trimOptionalString(publishedWorkspaceAccessPayload?.companyLogoUrl) || null;
  let remoteBootstrap: PublicRemoteBootstrapPayload | null = null;
  if (scope === 'workspace' && workspaceId) {
    const requestedDeviceId = normalizeRequestedRemoteDeviceId(trimOptionalString(deviceId));
    let availableWorkspaceDevices: DeviceRegistration[] = [];
    try {
      availableWorkspaceDevices = await listAvailablePublishedWorkspaceDevices(
        getRemoteEnv(c),
        workspaceId
      );
    } catch (error) {
      console.warn('[RemoteChatProxy] Failed to list published workspace devices for shell', {
        workspaceId,
        deviceId,
        error: error instanceof Error ? error.message : String(error),
      });
      availableWorkspaceDevices = [];
    }
    const orderedWorkspaceDevices = orderDevicesByHealthAndRecency(availableWorkspaceDevices);
    const now = Date.now();
    const hasAnyHealthyWorkspaceDevice = orderedWorkspaceDevices.some(device =>
      isRemoteDeviceHealthy(device, now)
    );
    const requestedHealthyDevice =
      requestedDeviceId && orderedWorkspaceDevices.length > 0
        ? orderedWorkspaceDevices.find(
            device =>
              remoteDeviceIdsMatch(device.deviceId, requestedDeviceId) &&
              (!hasAnyHealthyWorkspaceDevice || isRemoteDeviceHealthy(device, now))
          )
        : undefined;
    const selectedDevice =
      requestedHealthyDevice ??
      (requestedDeviceId && orderedWorkspaceDevices.length === 0
        ? null
        : selectPrimaryDevice(orderedWorkspaceDevices));
    const authModeHint =
      Array.isArray(publishedWorkspaceAccessPayload?.remoteAccessAllowedEmailPatterns) &&
      publishedWorkspaceAccessPayload.remoteAccessAllowedEmailPatterns.length > 0
        ? 'email'
        : 'api_key';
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
        background-color: #020617;
        color: #e2e8f0;
        color-scheme: dark;
      }
    </style>`;

  const chatModeForBootstrap = scope;
  const remoteRuntimeBootstrap = {
    enabled: true,
    scope,
    chatMode: chatModeForBootstrap,
    workspaceId: workspaceId ?? null,
    pageBasePath: basePath,
    apiBasePath: apiPath,
    capabilities:
      scope === 'user'
        ? {
            canBootstrapAgentStore: true,
            canReadSystemSettings: true,
            canReadUserSettings: true,
            canReadCliAuthStatus: true,
            canReadDependencySetup: true,
            canReadWorkspaceReferenceResources: true,
            canReadHomeWidgets: true,
            canListWorkspaceReferences: true,
          }
        : scope === 'workspace'
          ? {
              canBootstrapAgentStore: false,
              canReadSystemSettings: false,
              canReadUserSettings: false,
              canReadCliAuthStatus: false,
              canReadDependencySetup: false,
              canReadWorkspaceReferenceResources: true,
              canReadHomeWidgets: true,
              canListWorkspaceReferences: true,
            }
          : {
              canBootstrapAgentStore: false,
              canReadSystemSettings: false,
              canReadUserSettings: false,
              canReadCliAuthStatus: false,
              canReadDependencySetup: false,
              canReadWorkspaceReferenceResources: false,
              canReadHomeWidgets: false,
              canListWorkspaceReferences: false,
            },
  };
  // Keep workspace routes on the workspace client mode. Local desktop already
  // bootstraps this way, and using "public" here sends workspace pages down
  // the wrong frontend auth/runtime branches.
  const bootstrapScript = `
    <script nonce="${nonce}">
      window.__AGENT_ID__ = ${safeJson(bootstrapAgentId)};
      window.__AGLIT_REMOTE_BOOTSTRAP__ = ${safeJson(remoteBootstrap)};
      window.__AGLIT_REMOTE_DEVICE_ID__ = ${safeJson(
        remoteBootstrap?.selectedDeviceId ?? deviceId
      )};
      window.__AGLIT_ACCESS__ = Object.assign({}, window.__AGLIT_ACCESS__ || {}, ${safeJson(
        scope === 'workspace' && workspaceId
          ? {
              ...(publishedWorkspaceAccessPayload &&
              typeof publishedWorkspaceAccessPayload === 'object'
                ? publishedWorkspaceAccessPayload
                : {}),
              workspaceId,
            }
          : {}
      )});
      window.__REMOTE_CHAT_BASE_PATH__ = ${safeJson(basePath)};
      window.__REMOTE_CHAT_API_BASE_PATH__ = ${safeJson(apiPath)};
      window.__API_BASE_URL__ = ${safeJson(apiBaseUrl)};
      window.__REMOTE_RUNTIME__ = ${safeJson(remoteRuntimeBootstrap)};
      window.__AGENT_CONFIG__ = ${safeJson(agentData)};
      window.__PUBLIC_CHAT_CONFIG__ = ${safeJson(chatConfig)};
      window.__AGLIT_DEMO_COMPUTER__ = ${safeJson(builtinWorkspaceBootstrap.isDemoComputer === true)};
      (function() {
        var title = ${safeJson(workspaceDocumentTitle)};
        var iconHref = ${safeJson(workspaceIconHref)};
        var applyBranding = function() {
          try {
            if (title) {
              document.title = title;
            }
            if (!iconHref) {
              return;
            }
            var normalizedIconHref =
              typeof iconHref === 'string' ? iconHref.split('?')[0].toLowerCase() : '';
            var appleIconHref =
              normalizedIconHref.endsWith('/xai-logo.ico')
                ? iconHref.slice(0, iconHref.length - '/xai-logo.ico'.length) + '/xai-logo.png'
                : iconHref;
            var iconMimeType =
              normalizedIconHref.endsWith('.ico')
                ? 'image/x-icon'
                : null;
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
        var remoteRuntime = window.__REMOTE_RUNTIME__ || {};
        if (
          !(typeof remoteRuntime.workspaceId === 'string' && remoteRuntime.workspaceId.trim()) ||
          !window.__AGLIT_REMOTE_DEVICE_ID__
        ) {
          return;
        }
        var originalFetch = window.fetch;
        if (typeof originalFetch !== 'function') {
          return;
        }
        var authPath = ${safeJson(`${apiPath}/chats/auth`)};
        window.fetch = function(input, init) {
          try {
            var rawUrl =
              typeof input === 'string'
                ? input
                : input instanceof URL
                  ? input.toString()
                  : input && typeof input.url === 'string'
                    ? input.url
                    : null;
            if (rawUrl) {
              var parsed = new URL(rawUrl, window.location.origin);
              if (parsed.pathname === authPath && !parsed.searchParams.has('deviceId')) {
                parsed.searchParams.set('deviceId', String(window.__AGLIT_REMOTE_DEVICE_ID__));
                if (typeof input === 'string' || input instanceof URL) {
                  input = parsed.toString();
                } else if (input instanceof Request) {
                  input = new Request(parsed.toString(), input);
                }
              }
            }
          } catch (_error) {
            // Ignore URL rewrite failures and let the request continue unchanged.
          }
          return originalFetch.call(this, input, init);
        };
      })();
    </script>`;
  const agentMetaTag = agentId
    ? `<meta name="aglit-remote-agent-id" content="${escapeHtml(agentId)}">`
    : '';
  const deviceMetaTag = deviceId
    ? `<meta name="aglit-remote-device-id" content="${escapeHtml(deviceId)}">`
    : '';

  let html = baseHtml;
  html = rewriteAssetUrls(html, agentId, basePath);
  html = rewriteInternalApiUrls(html, basePath, apiPath, agentId);
  html = rewriteApiBaseBootstrap(html, apiBaseUrl, apiPath);
  html = html.replace(
    /<title>[^<]*<\/title>/i,
    `<title>${escapeHtml(workspaceDocumentTitle)}</title>`
  );
  if (workspaceIconHref) {
    const workspaceIconType = workspaceIconHref.toLowerCase().endsWith('.ico')
      ? 'image/x-icon'
      : 'image/png';
    const workspaceAppleIconHref = workspaceIconHref.toLowerCase().endsWith('/xai-logo.ico')
      ? workspaceIconHref.replace(/\/xai-logo\.ico$/i, '/xai-logo.png')
      : workspaceIconHref;
    html = html.replace(
      /<link rel="icon"[^>]*href="[^"]*"[^>]*>/i,
      `<link rel="icon" type="${workspaceIconType}" href="${escapeHtml(workspaceIconHref)}" />`
    );
    if (/<link rel="shortcut icon"[^>]*href="[^"]*"[^>]*>/i.test(html)) {
      html = html.replace(
        /<link rel="shortcut icon"[^>]*href="[^"]*"[^>]*>/i,
        `<link rel="shortcut icon" type="${workspaceIconType}" href="${escapeHtml(workspaceIconHref)}" />`
      );
    } else {
      html = html.replace(
        /<link rel="icon"[^>]*href="[^"]*"[^>]*>/i,
        `<link rel="icon" type="${workspaceIconType}" href="${escapeHtml(workspaceIconHref)}" />\n<link rel="shortcut icon" type="${workspaceIconType}" href="${escapeHtml(workspaceIconHref)}" />`
      );
    }
    html = html.replace(
      /<link rel="apple-touch-icon"[^>]*href="[^"]*"[^>]*>/i,
      `<link rel="apple-touch-icon" href="${escapeHtml(workspaceAppleIconHref)}" />`
    );
  }
  const headInjection = `${agentMetaTag}\n${deviceMetaTag}\n${bootstrapStyle}\n${bootstrapScript}`;
  if (/<head[^>]*>/i.test(html)) {
    html = html.replace(/(<head[^>]*>)/i, `$1${headInjection}`);
  } else {
    html = `${headInjection}\n${html}`;
  }

  html = injectRemoteUserBootstrap(html, authenticatedUser, { nonce });

  const headers = new Headers({ 'Content-Type': 'text/html; charset=UTF-8' });
  // Remote chat shell should always be fresh so clients pick up the newest asset hashes.
  headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
  headers.set('Pragma', 'no-cache');
  headers.set('Expires', '0');
  const allowedOrigins = parseAllowedOrigins(env);
  applySecurityHeaders(headers, nonce, allowedOrigins);
  if (scope === 'workspace') {
    clearAgentContextCookie(headers, hasDevOrigins(allowedOrigins));
  } else {
    setAgentContextCookie(headers, agentId, hasDevOrigins(allowedOrigins));
  }
  setDeviceContextCookie(headers, deviceId, hasDevOrigins(allowedOrigins));

  return new Response(html, { status: 200, headers });
};

const handleWorkspaceBrandingLogoRequest = async (c: HonoRequestContext): Promise<Response> => {
  const env = getRemoteEnv(c);
  const url = new URL(c.req.url);
  const workspaceId = url.searchParams.get('workspaceId')?.trim() || '';
  const requestedDeviceId = url.searchParams.get('deviceId')?.trim() || '';
  const apiKey = readApiKeyFromRequest(c.req.raw);
  const requestHostname = url.hostname.trim().toLowerCase();
  const vanitySubdomain =
    requestHostname !== 'app.aglit.ai' && requestHostname.endsWith('.aglit.ai')
      ? requestHostname.split('.')[0] || null
      : null;
  const effectiveWorkspaceId =
    workspaceId || resolveBuiltinWorkspaceIdByVanitySubdomain(vanitySubdomain);
  if (!effectiveWorkspaceId) {
    return c.json({ error: 'workspaceId is required' }, 400);
  }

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
    const logoFetchUrl = (() => {
      try {
        const parsed = new URL(builtinLogoUrl);
        if (parsed.pathname === WORKSPACE_BRANDING_LOGO_PATH) {
          return null;
        }
        if (parsed.origin === url.origin) {
          return `${getAppBaseUrl(env).replace(/\/$/, '')}${parsed.pathname}${parsed.search}`;
        }
      } catch {
        // Fall through to the original URL.
      }
      return builtinLogoUrl;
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
        builtinLogoUrl,
        logoFetchUrl,
        error,
      });
    }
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
      effectiveDeviceId,
      apiKey
    )}`
  );
  try {
    upstream = await fetch(iconUrl.toString(), {
      headers: {
        Accept: 'image/*,*/*;q=0.8',
        ...(apiKey ? { 'x-api-key': apiKey } : {}),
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
    return c.json({ error: 'Failed to fetch workspace logo' }, 502);
  }

  if (!upstream.ok) {
    return c.json({ error: 'Workspace logo not available' }, 404);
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

const shouldAutoAppendAgentIdToProxyTarget = (forwardedPath: string, target: URL): boolean => {
  if (target.searchParams.has('agentId')) {
    return false;
  }

  const normalizedPath = forwardedPath.trim();
  if (
    normalizedPath === `${REMOTE_WORKSPACE_API_PREFIX}/tools/execute` ||
    normalizedPath.startsWith(`${REMOTE_WORKSPACE_API_PREFIX}/chats/`)
  ) {
    return false;
  }
  if (
    (normalizedPath.startsWith('/devices/') ||
      normalizedPath.startsWith(REMOTE_WORKSPACE_API_PREFIX)) &&
    !(
      normalizedPath === `${REMOTE_WORKSPACE_API_PREFIX}/chats` ||
      normalizedPath === `${REMOTE_WORKSPACE_API_PREFIX}/chats/init` ||
      normalizedPath === `${REMOTE_WORKSPACE_API_PREFIX}/chats/stream` ||
      normalizedPath === `${REMOTE_WORKSPACE_API_PREFIX}/tools/execute`
    )
  ) {
    return false;
  }
  const workspaceChatSessionPath = /^\/remote-access\/workspaces\/api\/chats\/[^/]+$/;
  const publicChatSessionPath = /^\/remote-access\/public\/api\/chats\/[^/]+$/;
  const userChatSessionPath = /^\/remote-access\/user\/api\/chats\/[^/]+$/;

  if (
    workspaceChatSessionPath.test(normalizedPath) ||
    publicChatSessionPath.test(normalizedPath) ||
    userChatSessionPath.test(normalizedPath)
  ) {
    return false;
  }

  return true;
};

const rewriteWorkspaceSessionAssetPathForTarget = (
  _forwardedPath: string,
  _agentId: string | null | undefined
): string | null => {
  // Keep workspace-scoped session-assets on their original public/workspace route.
  // The tunnel-facing remote runtime already resolves the correct owning agent/session
  // for these paths, and rewriting them here reintroduces agent-specific divergence.
  return null;
};

const rewriteLegacyWorkspaceLiveFramePath = (_forwardedPath: string): string | null => {
  // Workspace live-frame PNGs already map to normal session-assets files on disk.
  // Keep them on the standard session-assets proxy path instead of rewriting to
  // the synthetic /live-streams/frame route, which is not consistently available
  // on every tunnel-facing runtime.
  return null;
};

const handleChatRequest = async (c: HonoRequestContext) => {
  const nonce = generateNonce();
  const url = new URL(c.req.url);
  const isAuthRequest =
    url.pathname === '/remote-access/user/api/chats/auth' ||
    url.pathname === `${REMOTE_WORKSPACE_API_PREFIX}/chats/auth`;
  const isRemoteUserPath = url.pathname.startsWith('/remote-access/user');
  const isWorkspacePath = url.pathname.startsWith('/remote-access/workspaces');
  const userChatMatch = url.pathname.match(/^\/agents\/([^/]+)\/chats(?:\/([^/]+))?$/);
  if (userChatMatch) {
    const agentIdFromPath = decodeURIComponent(userChatMatch[1] ?? '').trim();
    const sessionIdFromPath = userChatMatch[2]
      ? decodeURIComponent(userChatMatch[2] ?? '').trim()
      : '';

    if (agentIdFromPath && !url.searchParams.has('agentId')) {
      url.searchParams.set('agentId', agentIdFromPath);
    }

    if (sessionIdFromPath && !url.searchParams.has('sessionId')) {
      url.searchParams.set('sessionId', sessionIdFromPath);
    }
  }

  // Extract agentId from remote-access API paths like:
  // /remote-access/user/api/agents/{agentId}/tools/execute
  // /remote-access/user/api/agents/{agentId}/send
  // /remote-access/user/api/agents/{agentId}/chat-config
  // /remote-access/public/api/agents/{agentId}/...
  const remoteAccessAgentsMatch = url.pathname.match(
    /^\/remote-access\/(?:user|public|workspace|workspaces)\/api\/agents\/([^/]+)(?:\/|$)/
  );
  if (remoteAccessAgentsMatch) {
    const agentIdFromPath = decodeURIComponent(remoteAccessAgentsMatch[1] ?? '').trim();
    if (agentIdFromPath && !url.searchParams.has('agentId')) {
      url.searchParams.set('agentId', agentIdFromPath);
    }
  }

  // Extract agentId for session-assets paths when client omits ?agentId=...
  // Example:
  // /remote-access/user/session-assets/{agentId}/{sessionId}/...
  // /remote-access/user/api/session-assets/{agentId}/{sessionId}/...
  const remoteAccessSessionAssetsMatch = url.pathname.match(
    /^\/remote-access\/(?:user|public|workspace|workspaces)\/(?:api\/)?session-assets\/([^/]+)(?:\/|$)/
  );
  const isWorkspaceSessionAssetsPath =
    /^\/remote-access\/(?:workspace|workspaces)\/(?:api\/)?session-assets\/[^/]+(?:\/|$)/.test(
      url.pathname
    );
  if (remoteAccessSessionAssetsMatch && !isWorkspaceSessionAssetsPath) {
    const agentIdFromPath = decodeURIComponent(remoteAccessSessionAssetsMatch[1] ?? '').trim();
    if (agentIdFromPath && !url.searchParams.has('agentId')) {
      url.searchParams.set('agentId', agentIdFromPath);
    }
  }

  // Legacy mobile builds request this endpoint without ?agentId.
  // Default to root-agent so routing and remote security can resolve the target agent.
  if (
    url.pathname === '/remote-access/user/api/system/package-resources/home-widgets' &&
    !url.searchParams.has('agentId')
  ) {
    url.searchParams.set('agentId', 'root-agent');
  }

  const publicChatMatch = url.pathname === '/chats' || url.pathname.startsWith('/chats/');
  const agentOptionalPaths = new Set([
    '/remote-access/user/api/agents',
    '/remote-access/user/api/chats',
    '/remote-access/user/api/chats/auth',
    '/remote-access/user/api/chats/search',
    '/remote-access/user/api/chats/stream',
    '/remote-access/user/api/chats/active',
    `${REMOTE_WORKSPACE_API_PREFIX}/chats`,
    `${REMOTE_WORKSPACE_API_PREFIX}/chats/auth`,
    `${REMOTE_WORKSPACE_API_PREFIX}/chats/search`,
    `${REMOTE_WORKSPACE_API_PREFIX}/chats/stream`,
    `${REMOTE_WORKSPACE_API_PREFIX}/chats/active`,
  ]);
  const explicitPublicChatSessionHeader =
    c.req.header('x-aglit-public-chat-session')?.trim() ??
    c.req.header('X-Aglit-Public-Chat-Session')?.trim() ??
    null;
  const isWorkspaceScopedSessionChatPath =
    /^\/remote-access\/workspaces\/api\/chats\/[^/]+(?:\/(?:events\/stream|queue|live-streams\/desktop(?:\/(?:start|stop))?|remote-desktop\/webrtc(?:\/.*)?)?)?$/.test(
      url.pathname
    );
  const isAgentOptional = agentOptionalPaths.has(url.pathname);
  const shouldIgnoreAgentCookieForRouting =
    isWorkspacePath ||
    isAgentOptional ||
    (isWorkspaceScopedSessionChatPath &&
      typeof explicitPublicChatSessionHeader === 'string' &&
      explicitPublicChatSessionHeader.startsWith('workspace:'));
  let scopeInfo = resolveScopeFromPath(url.pathname);
  const allowViteDev =
    url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '::1';

  const agentIdFromQuery = url.searchParams.get('agentId')?.trim() || null;
  const cookieHeader = c.req.header('cookie') ?? c.req.header('Cookie');
  const agentIdFromCookie = parseCookieValue(cookieHeader, AGENT_ID_COOKIE) ?? null;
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
  const compositeAgentId =
    agentIdFromQuery || (shouldIgnoreAgentCookieForRouting ? null : agentIdFromCookie);
  const { agentId: originalAgentId, deviceId: targetDeviceIdFromAgent } = compositeAgentId
    ? parseCompositeAgentId(compositeAgentId)
    : { agentId: null, deviceId: undefined };
  const requestedDeviceIdFromComposite =
    typeof targetDeviceIdFromAgent === 'string' && targetDeviceIdFromAgent.trim().length > 0
      ? targetDeviceIdFromAgent.trim()
      : null;
  const requestedDeviceIdFromQuery = normalizeRequestedRemoteDeviceId(
    url.searchParams.get('deviceId')
  );
  if (
    requestedDeviceIdFromQuery &&
    !url.pathname.startsWith('/devices/') &&
    !url.pathname.startsWith(REMOTE_WORKSPACE_API_PREFIX)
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
    normalizeRequestedRemoteDeviceId(requestedDeviceIdFromComposite) ||
    normalizeRequestedRemoteDeviceId(deviceIdFromCookie) ||
    null;
  const requestedDeviceSource = requestedDeviceIdFromQuery
    ? 'query'
    : requestedDeviceIdFromComposite
      ? 'agent'
      : requestedDeviceId
        ? 'cookie'
        : null;
  const requestedDeviceIsExplicit =
    requestedDeviceSource === 'query' || requestedDeviceSource === 'agent';

  // Use compositeAgentId for routing (passed to resolveAgentBaseUrl to determine tunnel)
  // Use originalAgentId when forwarding to desktop (desktop expects plain agentId)
  const agentId = compositeAgentId; // Used for tunnel resolution
  const agentIdForDesktop = originalAgentId; // Used when proxying to desktop
  const env = getRemoteEnv(c);
  const requestOrigin = c.req.header('Origin');

  if (
    url.pathname.startsWith('/devices/') ||
    url.pathname.startsWith(REMOTE_WORKSPACE_API_PREFIX)
  ) {
    url.searchParams.delete('agentId');
  }

  if (scopeInfo?.prefix) {
    const normalizedPathname = normalizeScopedPrefix(url.pathname || '/');
    const earlyAssetResponse = await tryServeScopedAssetRequest(
      env,
      scopeInfo.prefix,
      normalizedPathname,
      c.req.method,
      nonce,
      { restrictToAssetsDirectory: true, allowViteDev }
    );
    if (earlyAssetResponse) {
      return earlyAssetResponse;
    }
  }
  infoLog('[RemoteChatProxy] Derived agent ID', {
    agentIdFromQuery,
    hasAgentCookie: Boolean(agentIdFromCookie),
    ignoredAgentCookieForRouting: shouldIgnoreAgentCookieForRouting,
    path: url.pathname,
  });

  const rawAuthHeader = c.req.header('Authorization') ?? c.req.header('authorization');
  // Never log auth headers (even partially) to avoid credential leakage in worker logs.
  infoLog('[RemoteChatProxy] Auth header present', {
    hasAuthHeader: Boolean(rawAuthHeader),
    path: url.pathname,
  });
  if (isRemoteUserPath) {
    infoLog('[RemoteChatProxy] Debug request (remote-access/user)', {
      path: url.pathname,
      method: c.req.raw.method,
      hasAuthHeader: Boolean(rawAuthHeader),
      accept: c.req.header('accept') ?? null,
      origin: c.req.header('origin') ?? null,
      agentIdParam: url.searchParams.get('agentId'),
      requestedDeviceId,
      requestedDeviceIdFromQuery,
      hasRemoteSession,
    });
  }

  const isWorkspaceScopeRequest = scopeInfo?.scope === 'workspace';
  const isWorkspaceEntryRequest =
    isWorkspaceScopeRequest &&
    (url.pathname === CHAT_SCOPE_PREFIXES.workspace ||
      url.pathname === `${CHAT_SCOPE_PREFIXES.workspace}/`);
  const allowAnonymousWorkspaceProxy = isWorkspaceScopeRequest;

  if (!agentId && !isAgentOptional && !isWorkspaceEntryRequest && !isWorkspacePath) {
    return respondWithError(
      c,
      {
        status: 400,
        code: 'agent_required',
        title: 'Agent not specified',
        message:
          'An agent identifier is required (for example /agents/<agent-id>/chats or ?agentId=<agent-id>).',
        hint: 'Select an agent from the Anywhere Access home page to continue.',
        actions: [
          { label: 'Back to Anywhere Access', href: 'https://app.aglit.ai/', primary: true },
        ],
      },
      nonce
    );
  }

  const authenticatedUser = await resolveAuthenticatedUser(c);
  if (!authenticatedUser && !allowAnonymousWorkspaceProxy) {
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

  const proxiedAuthenticatedUser: AuthenticatedUser | null = authenticatedUser;
  const requestHostname = url.hostname.trim().toLowerCase();
  const vanitySubdomain =
    requestHostname !== 'app.aglit.ai' && requestHostname.endsWith('.aglit.ai')
      ? requestHostname.split('.')[0] || null
      : null;
  const requestedWorkspaceId =
    url.searchParams.get('workspaceId')?.trim() ||
    resolveBuiltinWorkspaceIdByVanitySubdomain(vanitySubdomain) ||
    null;
  const isLightweightWorkspaceAuthRequest =
    (url.pathname === '/remote-access/user/api/chats/auth' ||
      url.pathname === `${REMOTE_WORKSPACE_API_PREFIX}/chats/auth`) &&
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
        apiKey: readApiKeyFromRequest(c.req.raw),
        absoluteBrandingOrigin:
          requestHostname !== 'app.aglit.ai' && requestHostname.endsWith('.aglit.ai')
            ? url.origin.replace(/\/$/, '')
            : null,
        requestOrigin: url.origin,
      }),
      requestedWorkspaceId,
      requestedDeviceId,
      {
        apiKey: readApiKeyFromRequest(c.req.raw),
        absoluteBrandingOrigin:
          requestHostname !== 'app.aglit.ai' && requestHostname.endsWith('.aglit.ai')
            ? url.origin.replace(/\/$/, '')
            : null,
        vanitySubdomain,
      }
    );
    if (isLightweightWorkspaceAuthRequest) {
      publishedWorkspaceAccessPayload = stripBootstrapResources(scopedPayload);
      return publishedWorkspaceAccessPayload;
    }
    const bootstrapResources = await loadWorkspaceBootstrapResourcesForPublicRequest(
      url,
      c.req.raw,
      requestedWorkspaceId,
      {
        companyId: trimOptionalString(scopedPayload?.companyId),
        organizationId: trimOptionalString(scopedPayload?.organizationId),
        teamId: trimOptionalString(scopedPayload?.teamId),
        deviceId: requestedDeviceId,
      }
    );
    publishedWorkspaceAccessPayload =
      bootstrapResources && scopedPayload
        ? {
            ...scopedPayload,
            bootstrapResources,
          }
        : scopedPayload;
    return publishedWorkspaceAccessPayload;
  };
  const buildWorkspaceTunnelFallbackResponse = async (
    forwardedPath: string,
    status: number
  ): Promise<Response | null> => {
    if (scopeInfo?.scope !== 'workspace') {
      return null;
    }

    const publishedWorkspaceAccess = asRecord(await loadPublishedWorkspaceAccessPayload());
    if (!publishedWorkspaceAccess) {
      return null;
    }

    const normalizedForwardedPath = forwardedPath.split('?')[0] ?? forwardedPath;
    const fallbackWorkspaceId =
      trimOptionalString(publishedWorkspaceAccess.workspaceId) ?? requestedWorkspaceId;
    const fallbackSlug =
      trimOptionalString(publishedWorkspaceAccess.slug) ?? fallbackWorkspaceId ?? 'workspace';
    const fallbackDisplayName =
      trimOptionalString(publishedWorkspaceAccess.displayName) ||
      trimOptionalString(publishedWorkspaceAccess.companyName) ||
      trimOptionalString(publishedWorkspaceAccess.organizationName) ||
      trimOptionalString(publishedWorkspaceAccess.teamName) ||
      fallbackSlug;
    const fallbackScopeType =
      publishedWorkspaceAccess.scopeType === 'company' ||
      publishedWorkspaceAccess.scopeType === 'organization' ||
      publishedWorkspaceAccess.scopeType === 'team'
        ? publishedWorkspaceAccess.scopeType
        : undefined;
    const fallbackBootstrapResources = asRecord(publishedWorkspaceAccess.bootstrapResources);
    const fallbackReference =
      fallbackWorkspaceId && fallbackSlug
        ? {
            id: fallbackWorkspaceId,
            slug: fallbackSlug,
            displayName: fallbackDisplayName,
            ...(fallbackScopeType ? { scopeType: fallbackScopeType } : {}),
            ...(trimOptionalString(publishedWorkspaceAccess.scopeId)
              ? { scopeId: trimOptionalString(publishedWorkspaceAccess.scopeId) }
              : {}),
            ...(trimOptionalString(publishedWorkspaceAccess.companyId)
              ? { companyId: trimOptionalString(publishedWorkspaceAccess.companyId) }
              : {}),
            ...(trimOptionalString(publishedWorkspaceAccess.organizationId)
              ? { organizationId: trimOptionalString(publishedWorkspaceAccess.organizationId) }
              : {}),
            ...(trimOptionalString(publishedWorkspaceAccess.teamId)
              ? { teamId: trimOptionalString(publishedWorkspaceAccess.teamId) }
              : {}),
            ...(trimOptionalString(publishedWorkspaceAccess.companyName)
              ? { companyName: trimOptionalString(publishedWorkspaceAccess.companyName) }
              : {}),
            ...(trimOptionalString(publishedWorkspaceAccess.organizationName)
              ? { organizationName: trimOptionalString(publishedWorkspaceAccess.organizationName) }
              : {}),
            ...(trimOptionalString(publishedWorkspaceAccess.teamName)
              ? { teamName: trimOptionalString(publishedWorkspaceAccess.teamName) }
              : {}),
            ...(trimOptionalString(publishedWorkspaceAccess.companyLogoUrl)
              ? { companyLogoUrl: trimOptionalString(publishedWorkspaceAccess.companyLogoUrl) }
              : {}),
            ...(Array.isArray(publishedWorkspaceAccess.remoteAccessAllowedEmailPatterns)
              ? {
                  remoteAccessAllowedEmailPatterns:
                    publishedWorkspaceAccess.remoteAccessAllowedEmailPatterns,
                }
              : {}),
            ...(asRecord(publishedWorkspaceAccess.websiteBranding)
              ? { websiteBranding: publishedWorkspaceAccess.websiteBranding }
              : {}),
            ...(trimOptionalString(publishedWorkspaceAccess.primaryAssistantAgentId)
              ? {
                  primaryAssistantAgentId: trimOptionalString(
                    publishedWorkspaceAccess.primaryAssistantAgentId
                  ),
                }
              : {}),
            ...(trimOptionalString(publishedWorkspaceAccess.primaryAssistantName)
              ? {
                  primaryAssistantName: trimOptionalString(
                    publishedWorkspaceAccess.primaryAssistantName
                  ),
                }
              : {}),
            ...(trimOptionalString(publishedWorkspaceAccess.primaryAssistantShortDescription)
              ? {
                  primaryAssistantShortDescription: trimOptionalString(
                    publishedWorkspaceAccess.primaryAssistantShortDescription
                  ),
                }
              : {}),
            ...(Array.isArray(publishedWorkspaceAccess.primaryAssistantExamplePhrases)
              ? {
                  primaryAssistantExamplePhrases:
                    publishedWorkspaceAccess.primaryAssistantExamplePhrases,
                }
              : {}),
          }
        : null;

    const attachFallbackHeaders = (response: Response): Response => {
      applySecurityHeaders(response.headers, nonce, parseAllowedOrigins(env));
      applyCorsHeaders(response.headers, requestOrigin, env);
      return response;
    };

    if (normalizedForwardedPath === `${REMOTE_WORKSPACE_API_PREFIX}/chats/auth`) {
      const fallbackAuth = buildWorkspaceBootstrapAuthFallback({
        hasApiKey: Boolean(readApiKeyFromRequest(c.req.raw)),
        hasRemoteSession,
        hasSignedInUser: Boolean(proxiedAuthenticatedUser?.email ?? authenticatedUser?.email),
        allowSignedInUserBypass: c.req.raw.method === 'GET' || c.req.raw.method === 'HEAD',
        signedInEmail: proxiedAuthenticatedUser?.email ?? authenticatedUser?.email ?? null,
        remoteAccessAllowedEmailPatterns: publishedWorkspaceAccess.remoteAccessAllowedEmailPatterns,
        companyId: trimOptionalString(publishedWorkspaceAccess.companyId),
      });
      return attachFallbackHeaders(
        c.json(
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
            aglitAccess: publishedWorkspaceAccess,
            tunnelState: 'starting',
            retryable: true,
            fallback: 'workspace_bootstrap',
            tunnelStatus: status,
          },
          fallbackAuth.authenticated ? 200 : 401
        )
      );
    }

    if (normalizedForwardedPath === `${REMOTE_WORKSPACE_API_PREFIX}/chats`) {
      return attachFallbackHeaders(
        c.json(
          {
            success: true,
            summaries: [],
            totalCount: 0,
            hasMore: false,
            lastScanTime: null,
            tunnelState: 'starting',
            retryable: true,
            fallback: 'workspace_bootstrap',
            tunnelStatus: status,
          },
          200
        )
      );
    }

    if (
      normalizedForwardedPath ===
      `${REMOTE_WORKSPACE_API_PREFIX}/system/package-resources/references`
    ) {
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

    if (
      normalizedForwardedPath.startsWith(
        `${REMOTE_WORKSPACE_API_PREFIX}/system/package-resources/references/`
      ) &&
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

    const legacyWorkspaceLiveFramePath =
      rewriteLegacyWorkspaceLiveFramePath(normalizedForwardedPath);
    if (legacyWorkspaceLiveFramePath) {
      const redirectUrl = new URL(c.req.url);
      redirectUrl.pathname = legacyWorkspaceLiveFramePath;
      return attachFallbackHeaders(Response.redirect(redirectUrl.toString(), 307));
    }

    return null;
  };
  const workspacePrimaryAssistantAgentId =
    scopeInfo?.scope === 'workspace'
      ? trimOptionalString((await loadPublishedWorkspaceAccessPayload())?.primaryAssistantAgentId)
      : null;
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
  let shouldStripCrossDeviceRemoteSession = Boolean(
    requestedDeviceIsExplicit &&
    remoteSessionToken &&
    requestedDeviceId &&
    remoteSessionMappedDeviceId &&
    remoteSessionMappedDeviceId !== requestedDeviceId
  );
  let remoteSessionHeaderOverride: string | null = null;
  if (shouldStripCrossDeviceRemoteSession && requestedDeviceId && user?.id) {
    const cachedDeviceSessionToken = await loadDeviceSessionTokenMapping(
      getRemoteEnv(c),
      user.id,
      requestedDeviceId
    );
    if (cachedDeviceSessionToken) {
      const cachedMappedDeviceId = await loadRemoteSessionDeviceMapping(
        getRemoteEnv(c),
        user.id,
        cachedDeviceSessionToken
      );
      if (cachedMappedDeviceId && cachedMappedDeviceId === requestedDeviceId) {
        remoteSessionHeaderOverride = cachedDeviceSessionToken;
        shouldStripCrossDeviceRemoteSession = false;
        infoLog('[RemoteChatProxy] Reusing cached remote session for explicit device request', {
          path: url.pathname,
          requestedDeviceId,
          requestedDeviceSource,
        });
      } else {
        console.warn(
          '[RemoteChatProxy] Cached device session token does not map to requested device, ignoring',
          {
            path: url.pathname,
            requestedDeviceId,
            cachedMappedDeviceId: cachedMappedDeviceId ?? null,
          }
        );
      }
    }
  }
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
        console.warn('[RemoteChatProxy] /chats/auth JSON parse failed', {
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
            availableDevices
          )
        : parsed;
      const parsedAuthenticated =
        isRecord(parsed) && typeof parsed.authenticated === 'boolean'
          ? parsed.authenticated
          : undefined;
      const shouldStripLoginMetadata =
        response.status === 401 ||
        parsedAuthenticated === false ||
        (!parsedAuthenticated && !userId);
      if (isRecord(enriched) && scopeInfo?.scope === 'workspace') {
        const publishedWorkspaceAccess = await loadPublishedWorkspaceAccessPayload();
        if (publishedWorkspaceAccess) {
          enriched = {
            ...enriched,
            aglitAccess: mergeWorkspaceAccessPayload(
              'aglitAccess' in enriched ? enriched.aglitAccess : null,
              publishedWorkspaceAccess
            ),
          };
        }
      }
      if (isRecord(enriched) && shouldStripLoginMetadata && scopeInfo?.scope !== 'workspace') {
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
      headers.set('content-type', 'application/json; charset=UTF-8');
      headers.delete('content-length');
      setDeviceContextCookie(headers, device?.deviceId ?? null, isDevCookie);
      return new Response(JSON.stringify(enriched ?? {}), {
        status: response.status,
        headers,
      });
    }

    console.warn('[RemoteChatProxy] /chats/auth returned non-JSON response', {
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

  const isWorkspaceChatAuthRoute = url.pathname === `${REMOTE_WORKSPACE_API_PREFIX}/chats/auth`;
  const isUserChatAuthRoute = url.pathname === '/remote-access/user/api/chats/auth';
  if ((isUserChatAuthRoute && !agentId) || isWorkspaceChatAuthRoute) {
    const authMethod = c.req.raw.method.toUpperCase();
    const authHasBody = !SAFE_HTTP_METHODS.has(authMethod);
    let authBodyBuffer: ArrayBuffer | null = null;
    if (authHasBody) {
      try {
        authBodyBuffer = await c.req.raw.arrayBuffer();
      } catch (error) {
        console.error('[RemoteChatProxy] Failed to buffer /chats/auth body:', error);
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

    const authRouteResolution =
      scopeInfo?.scope === 'workspace' && !user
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
      return respondWithError(
        c,
        {
          status: 404,
          code: 'anywhere_access_disabled',
          title: 'Anywhere Access is disabled',
          message: 'This agent does not have Anywhere Access enabled on your desktop app.',
          hint: 'Open the Aglit desktop app, enable Anywhere Access for the agent, then retry.',
          actions: [{ label: 'Try again', href: c.req.url }],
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
          actions: [{ label: 'Try again', href: c.req.url }],
        },
        nonce
      );
    }

    const buildAuthTargetUrl = (base: string, deviceIdOverride?: string | null) => {
      const target = new URL(base);
      // Workspace-backed runtimes use deviceId to resolve the backing computer identity.
      // Stripping it causes guest auth to fall back to an Unauthorized challenge instead
      // of accepting a valid API key for the selected device.
      for (const [key, value] of url.searchParams.entries()) {
        if (isWorkspaceChatAuthRoute && (key === 'agentId' || key === 'agent')) {
          continue;
        }
        if (isWorkspaceChatAuthRoute && key === 'deviceId' && deviceIdOverride?.trim()) {
          target.searchParams.set('deviceId', deviceIdOverride.trim());
          continue;
        }
        target.searchParams.append(key, value);
      }
      if (
        isWorkspaceChatAuthRoute &&
        deviceIdOverride?.trim() &&
        !target.searchParams.has('deviceId')
      ) {
        target.searchParams.set('deviceId', deviceIdOverride.trim());
      }
      return target.toString();
    };
    const availableWorkspaceDevices =
      scopeInfo?.scope === 'workspace' && !user
        ? await listAvailablePublishedWorkspaceDevices(env, requestedWorkspaceId)
        : null;
    const orderedDevices =
      scopeInfo?.scope === 'workspace' && !user
        ? orderDevicesByHealthAndRecency(enabledDevices)
        : orderDevicesForFallback(enabledDevices);
    const isVerifyRequest = authMethod === 'POST';
    let devicesToTry = orderedDevices;
    const isDevCookie = hasDevOrigins(parseAllowedOrigins(env));
    let challengeDeviceId: string | null = null;
    let parsedAuthBody: Record<string, unknown> | null = null;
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
    const isExplicitWorkspaceEmailAuthSubmission =
      scopeInfo?.scope === 'workspace' &&
      isWorkspaceChatAuthRoute &&
      isVerifyRequest &&
      (parsedAuthBody?.requestCode === true || typeof parsedAuthBody?.code === 'string');
    const workspaceEmailAuthEmail =
      typeof parsedAuthBody?.email === 'string' ? parsedAuthBody.email.trim().toLowerCase() : '';
    const workspaceEmailAuthCode =
      typeof parsedAuthBody?.code === 'string' ? parsedAuthBody.code.trim() : '';
    const workspaceEmailAuthRequestCode = parsedAuthBody?.requestCode === true;
    const workerSignedWorkspaceEmail =
      isExplicitWorkspaceEmailAuthSubmission &&
      workspaceEmailAuthEmail &&
      !workspaceEmailAuthRequestCode &&
      workspaceEmailAuthCode
        ? workspaceEmailAuthEmail
        : null;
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
        const anonymousWorkspaceFallbackCandidate =
          scopeInfo?.scope === 'workspace' && !user
            ? orderDevicesByHealthAndRecency(availableWorkspaceDevices ?? enabledDevices)[0]
            : undefined;
        const authenticatedWorkspaceFallbackCandidate =
          scopeInfo?.scope === 'workspace' && user
            ? orderDevicesByHealthAndRecency(availableWorkspaceDevices ?? enabledDevices).find(
                device =>
                  !remoteDeviceIdsMatch(device.deviceId, requestedDeviceId) &&
                  isRemoteDeviceHealthy(device)
              )
            : undefined;
        const fallbackDeviceCandidate =
          anonymousWorkspaceFallbackCandidate ?? authenticatedWorkspaceFallbackCandidate;
        const fallbackDevice =
          fallbackDeviceCandidate && isRemoteDeviceHealthy(fallbackDeviceCandidate)
            ? orderedDevices.find(device => device.deviceId === fallbackDeviceCandidate.deviceId)
            : undefined;
        if (fallbackDevice) {
          devicesToTry = [fallbackDevice];
        } else {
          console.warn('[RemoteChatProxy] Requested device not found.', {
            requestedDeviceId,
            requestedDeviceSource,
            availableDevices: enabledDevices.map(d => d.deviceId),
          });
          const response = respondWithError(
            c,
            {
              status: 404,
              code: 'device_not_found',
              title: 'Device not found',
              message:
                requestedDeviceSource === 'cookie'
                  ? 'Your previous desktop device is no longer available. Open that desktop app again, or request a new verification code.'
                  : 'The requested desktop device is no longer available.',
              hint: 'Open the desktop app to re-enable Anywhere Access, then request a new code.',
              actions: [{ label: 'Retry', href: c.req.url, primary: true }],
            },
            nonce
          );
          if (requestedDeviceSource === 'cookie') {
            clearDeviceContextCookie(response.headers, isDevCookie);
          }
          return response;
        }
      } else {
        const now = Date.now();
        const requestedDevice = requestedDevices[0] ?? null;
        const anonymousWorkspaceFallbackCandidate =
          scopeInfo?.scope === 'workspace' && !user
            ? orderDevicesByHealthAndRecency(availableWorkspaceDevices ?? enabledDevices).find(
                device =>
                  device.deviceId !== requestedDeviceId && isRemoteDeviceHealthy(device, now)
              )
            : undefined;

        if (
          requestedDevice &&
          anonymousWorkspaceFallbackCandidate &&
          !isRemoteDeviceHealthy(requestedDevice, now)
        ) {
          const fallbackDevice = orderedDevices.find(
            device => device.deviceId === anonymousWorkspaceFallbackCandidate.deviceId
          );
          devicesToTry = fallbackDevice ? [fallbackDevice] : requestedDevices;
        } else {
          const authenticatedWorkspaceFallbackDevices =
            scopeInfo?.scope === 'workspace' &&
            user &&
            requestedDeviceSource === 'query' &&
            requestedDevice
              ? orderDevicesByHealthAndRecency(availableWorkspaceDevices ?? enabledDevices).filter(
                  device => device.deviceId !== requestedDevice.deviceId
                )
              : [];

          // For authenticated workspace requests with an explicit query device, try that device
          // first, then fall back to other active workspace devices.
          if (authenticatedWorkspaceFallbackDevices.length > 0) {
            devicesToTry = [requestedDevice, ...authenticatedWorkspaceFallbackDevices];
          } else {
            // Device was explicitly requested (query param or sticky cookie): never hop to another
            // desktop implicitly, even on reconnect retries unless this is an anonymous published
            // workspace request and the requested device is currently unhealthy.
            devicesToTry = requestedDevices;
          }
        }
      }
    }
    if (
      scopeInfo?.scope === 'workspace' &&
      isWorkspaceChatAuthRoute &&
      isExplicitWorkspaceEmailAuthSubmission
    ) {
      const authModeHint =
        Array.isArray(publishedWorkspaceAccessPayload?.remoteAccessAllowedEmailPatterns) &&
        publishedWorkspaceAccessPayload.remoteAccessAllowedEmailPatterns.length > 0
          ? 'email'
          : 'api_key';
      const bootstrapDevicePool = availableWorkspaceDevices ?? enabledDevices;
      const orderedBootstrapDevices = orderDevicesByHealthAndRecency(bootstrapDevicePool);
      const selectedBootstrapDevice = selectPrimaryDevice(orderedBootstrapDevices);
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

      if (!workspaceEmailAuthEmail) {
        return new Response(
          JSON.stringify({
            ...bootstrapPayload,
            authenticated: false,
            requiresEmail: true,
            authMode: 'email',
            error: 'invalid_email',
            message: 'A valid email is required.',
          }),
          {
            status: 400,
            headers: { 'content-type': 'application/json; charset=UTF-8' },
          }
        );
      }

      try {
        if (workspaceEmailAuthRequestCode) {
          await invokeWorkerEmailAuth(env, url, '/auth/email/request-code', {
            email: workspaceEmailAuthEmail,
          });
          return new Response(
            JSON.stringify({
              ...bootstrapPayload,
              authenticated: false,
              requiresEmail: true,
              authMode: 'email',
              codeSent: true,
            }),
            {
              status: 200,
              headers: { 'content-type': 'application/json; charset=UTF-8' },
            }
          );
        }

        if (!workspaceEmailAuthCode) {
          return new Response(
            JSON.stringify({
              ...bootstrapPayload,
              authenticated: false,
              requiresEmail: true,
              authMode: 'email',
              error: 'code_required',
              message: 'Verification code is required.',
            }),
            {
              status: 400,
              headers: { 'content-type': 'application/json; charset=UTF-8' },
            }
          );
        }

        await invokeWorkerEmailAuth(env, url, '/auth/email/verify-code', {
          email: workspaceEmailAuthEmail,
          code: workspaceEmailAuthCode,
        });
      } catch (error) {
        return new Response(
          JSON.stringify({
            ...bootstrapPayload,
            authenticated: false,
            requiresEmail: true,
            authMode: 'email',
            error: 'invalid_code',
            message:
              error instanceof Error ? error.message : 'Invalid or expired verification code.',
          }),
          {
            status: 401,
            headers: { 'content-type': 'application/json; charset=UTF-8' },
          }
        );
      }
    }
    const forwardedPath = url.pathname;

    for (const device of devicesToTry) {
      const tunnelOrigin = normalizeTunnelOrigin(device.tunnelUrl, env).origin;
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
            workerSignedWorkspaceEmail ? new TextEncoder().encode('{}').buffer : authBodyBuffer,
            {
              stripRemoteSessionHeader: shouldStripCrossDeviceRemoteSession,
              remoteSessionOverride: remoteSessionHeaderOverride,
              suppressUserAuthHeaders: isExplicitWorkspaceEmailAuthSubmission,
              ...(workerSignedWorkspaceEmail
                ? {
                    workerIdentity: {
                      email: workerSignedWorkspaceEmail,
                      authMode: 'email' as const,
                    },
                  }
                : {}),
            }
          );
          const response = await fetch(proxyRequest);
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

    if (scopeInfo?.scope === 'workspace' && !user && isWorkspaceChatAuthRoute) {
      const authModeHint =
        Array.isArray(publishedWorkspaceAccessPayload?.remoteAccessAllowedEmailPatterns) &&
        publishedWorkspaceAccessPayload.remoteAccessAllowedEmailPatterns.length > 0
          ? 'email'
          : 'api_key';
      const bootstrapDevicePool = availableWorkspaceDevices ?? enabledDevices;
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
        authenticated: false,
        error: 'tunnel_unreachable',
        message: 'We could not connect to any desktop device.',
        hint: 'Ensure at least one desktop app is running with Anywhere Access enabled, then retry.',
      };
      const headers = new Headers();
      headers.set('content-type', 'application/json; charset=UTF-8');
      setDeviceContextCookie(
        headers,
        requestedDeviceId ?? selectedBootstrapDevice?.deviceId ?? null,
        isDevCookie
      );
      return new Response(JSON.stringify(bootstrapPayload), {
        status: 401,
        headers,
      });
    }

    if (scopeInfo?.scope === 'workspace' && isWorkspaceChatAuthRoute) {
      const publishedWorkspaceAccess = await loadPublishedWorkspaceAccessPayload();
      const fallbackAuth = buildWorkspaceBootstrapAuthFallback({
        hasApiKey: Boolean(readApiKeyFromRequest(c.req.raw)),
        hasRemoteSession,
        hasSignedInUser: Boolean(proxiedAuthenticatedUser?.email ?? authenticatedUser?.email),
        allowSignedInUserBypass: c.req.raw.method === 'GET' || c.req.raw.method === 'HEAD',
        signedInEmail: proxiedAuthenticatedUser?.email ?? authenticatedUser?.email ?? null,
        remoteAccessAllowedEmailPatterns:
          publishedWorkspaceAccess?.remoteAccessAllowedEmailPatterns,
        companyId: trimOptionalString(publishedWorkspaceAccess?.companyId),
      });
      const authModeHint =
        Array.isArray(publishedWorkspaceAccess?.remoteAccessAllowedEmailPatterns) &&
        publishedWorkspaceAccess.remoteAccessAllowedEmailPatterns.length > 0
          ? 'email'
          : 'api_key';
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
        message: 'We could not connect to any desktop device.',
        hint: 'Ensure at least one desktop app is running with Anywhere Access enabled, then retry.',
      };

      const headers = new Headers();
      headers.set('content-type', 'application/json; charset=UTF-8');
      setDeviceContextCookie(
        headers,
        requestedDeviceId ?? selectedBootstrapDevice?.deviceId ?? null,
        isDevCookie
      );

      return new Response(JSON.stringify(bootstrapPayload), {
        status: fallbackAuth.authenticated ? 200 : 401,
        headers,
      });
    }

    return respondWithError(
      c,
      {
        status: 502,
        code: 'tunnel_unreachable',
        title: 'Connecting to desktop agent…',
        message: 'We could not connect to any desktop device.',
        hint: 'Ensure at least one desktop app is running with Anywhere Access enabled, then retry.',
        actions: [{ label: 'Retry', href: c.req.url, primary: true }],
      },
      nonce
    );
  }

  infoLog('[RemoteChatProxy] Resolving tunnel base URL:', {
    authenticatedUserEmail: proxiedAuthenticatedUser?.email ?? null,
    authenticatedUserId: authenticatedUser?.id ?? null,
    lookedUpUserId: user?.id ?? null,
    agentId,
    requestedDeviceId,
    scope: scopeInfo?.scope ?? DEFAULT_CHAT_SCOPE,
  });

  if (isWorkspaceEntryRequest) {
    try {
      return await serveStaticChatPage(c, {
        scope: scopeInfo?.scope ?? DEFAULT_CHAT_SCOPE,
        agentId,
        deviceId: requestedDeviceId,
        authenticatedUser,
        nonce,
        url,
      });
    } catch (error) {
      console.error('[RemoteChatProxy] Failed to serve workspace entry page:', error);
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

  const agentBaseOrResponse =
    scopeInfo?.scope === 'workspace'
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
  if (typeof agentBaseOrResponse !== 'string') {
    return agentBaseOrResponse;
  }
  const agentBaseUrl = agentBaseOrResponse;

  let scopePrefix = scopeInfo?.prefix ?? DEFAULT_SCOPE_PREFIX;
  let matchedPrefix = scopeInfo?.matchedPrefix ?? scopePrefix;

  let forwardedPath: string;
  if (userChatMatch) {
    scopePrefix = CHAT_SCOPE_PREFIXES.user;
    matchedPrefix = scopePrefix;
    scopeInfo = { scope: 'user', prefix: scopePrefix, matchedPrefix: scopePrefix };
    forwardedPath = scopePrefix;
  } else if (publicChatMatch) {
    // Route /chats/* to user scope (authenticated) and preserve the API path
    scopePrefix = CHAT_SCOPE_PREFIXES.user;
    matchedPrefix = '/chats';
    scopeInfo = { scope: 'user', prefix: scopePrefix, matchedPrefix };
    // Preserve the remainder after /chats (e.g., /active/stream) and route to the API
    const remainder = url.pathname.slice('/chats'.length);
    forwardedPath = joinScopePath(CHAT_SCOPE_API_PREFIXES.user + '/chats', remainder);
  } else if (scopeInfo) {
    if (url.pathname === scopeInfo.prefix || url.pathname.startsWith(`${scopeInfo.prefix}/`)) {
      forwardedPath = normalizeScopedPrefix(url.pathname || '/');
    } else {
      const remainder = url.pathname.slice(matchedPrefix.length);
      forwardedPath = joinScopePath(scopeInfo.prefix, remainder);
    }
  } else if (url.pathname === '/chat' || url.pathname.startsWith('/chat/')) {
    const remainder = url.pathname.slice('/chat'.length);
    forwardedPath = joinScopePath(CHAT_SCOPE_PREFIXES.public, remainder);
  } else {
    forwardedPath = normalizeScopedPrefix(url.pathname || '/');
  }

  const scope = scopeInfo?.scope ?? DEFAULT_CHAT_SCOPE;
  if (forwardedPath === scopePrefix || forwardedPath === `${scopePrefix}/`) {
    try {
      return await serveStaticChatPage(c, {
        scope,
        agentId,
        deviceId: requestedDeviceId,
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
    scopePrefix,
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

    const proxyAgentOrigin = currentAgentBaseUrl.replace(/\/$/, '');
    const target = new URL(`${proxyAgentOrigin}${forwardedPath}${forwardedSearch}`);
    const effectiveAgentIdForDesktop = agentIdForDesktop || workspacePrimaryAssistantAgentId;
    if (effectiveAgentIdForDesktop && shouldAutoAppendAgentIdToProxyTarget(forwardedPath, target)) {
      // Use original agentId (without device suffix) when proxying to desktop
      target.searchParams.set('agentId', effectiveAgentIdForDesktop);
    }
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
    // Add user info for desktop validation
    if (proxiedAuthenticatedUser?.email) {
      wsHeaders.set('x-aglit-user-email', proxiedAuthenticatedUser.email);
    }
    if (authenticatedUser?.id) {
      wsHeaders.set('x-aglit-user-id', authenticatedUser.id);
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
      if (proxiedAuthenticatedUser?.email) {
        wsTarget.searchParams.set('userEmail', proxiedAuthenticatedUser.email);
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
    const effectiveAgentIdForDesktop = agentIdForDesktop || workspacePrimaryAssistantAgentId;
    const rewrittenLegacyLiveFramePath = rewriteLegacyWorkspaceLiveFramePath(forwardedPath);
    const rewrittenSessionAssetPath =
      rewriteWorkspaceSessionAssetPathForTarget(forwardedPath, effectiveAgentIdForDesktop) ??
      rewriteWorkspaceSessionAssetPathForTarget(forwardedPath, agentId);
    const targetForwardedPath =
      rewrittenLegacyLiveFramePath ?? rewrittenSessionAssetPath ?? forwardedPath;
    const target = new URL(`${proxyAgentOrigin}${targetForwardedPath}${forwardedSearch}`);
    const requestedToolName = parseRequestedToolNameFromExecuteBody(bodyBuffer, target);
    if (
      effectiveAgentIdForDesktop &&
      shouldAutoAppendAgentIdToProxyTarget(targetForwardedPath, target)
    ) {
      // Use original agentId (without device suffix) when proxying to desktop
      target.searchParams.set('agentId', effectiveAgentIdForDesktop);
    }
    const targetUrl = target.toString();
    const shouldRedirectWorkspaceFrameRequest =
      scopeInfo?.scope === 'workspace' &&
      method === 'GET' &&
      /^\/remote-access\/workspaces\/api\/session-assets\/[^/]+\/live-streams\/frame\//.test(
        targetForwardedPath
      );
    if (shouldRedirectWorkspaceFrameRequest) {
      infoLog('[RemoteChatProxy] Redirecting workspace live-frame request to tunnel origin', {
        targetUrl: urlForLog(targetUrl),
      });
      return Response.redirect(targetUrl, 302);
    }
    const shouldRetryXaiToolOnRootAgent =
      shouldForceRootAgentForXaiWorkspaceToolExecution(url, target, requestedToolName) &&
      target.searchParams.get('agentId')?.trim().toLowerCase() !== 'root-agent';
    infoLog('[RemoteChatProxy] Forwarding to agent URL', {
      targetUrl: urlForLog(targetUrl),
      forwardedPath: targetForwardedPath,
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
          }
        );

      const executeFetch = async (overrideTargetUrl?: string): Promise<Response> => {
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
                }
              )
            : await buildRequest();
        const acceptHeader = request.headers.get('accept') ?? '';
        const isEventStream = acceptHeader.toLowerCase().includes('text/event-stream');
        const upstreamTimeoutMs = scopeInfo?.scope === 'workspace' ? 15_000 : 30_000;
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
        try {
          return await fetch(request, fetchOptions);
        } finally {
          clearTimeout(timeoutId);
        }
      };

      // Don't retry requests with nonces - they'll fail due to replay detection.
      // The frontend should handle retries with fresh nonces instead.
      const hasSignedNonce = Boolean(
        c.req.header('x-aglit-request-nonce') || c.req.query('_nonce')
      );

      let response: Response;
      try {
        response = await executeFetch();
      } catch (error) {
        if (hasSignedNonce) {
          console.warn(
            '[RemoteChatProxy] Upstream fetch failed for signed request, not retrying',
            error
          );
          throw error;
        }
        console.warn('[RemoteChatProxy] Upstream fetch failed, retrying once...', error);
        response = await executeFetch();
      }

      if (response.status === 502 || response.status === 503 || response.status === 504) {
        if (hasSignedNonce) {
          console.warn(
            '[RemoteChatProxy] Upstream returned',
            response.status,
            'for signed request, not retrying'
          );
        } else {
          console.warn('[RemoteChatProxy] Upstream returned', response.status, 'retrying once');
          await response.body?.cancel();
          response = await executeFetch();
        }
      }

      let forbiddenBodyText: string | null = null;
      if (response.status === 403) {
        forbiddenBodyText = await response
          .clone()
          .text()
          .catch(() => null);
      }

      if (response.status === 403 && shouldRetryXaiToolOnRootAgent) {
        const fallbackTargetUrl = new URL(targetUrl);
        fallbackTargetUrl.searchParams.set('agentId', 'root-agent');
        console.warn('[RemoteChatProxy] Retrying xAI workspace tool execution with root-agent', {
          requestPath: url.pathname,
          toolName: requestedToolName,
          workspaceId: fallbackTargetUrl.searchParams.get('workspaceId'),
        });
        await response.body?.cancel();
        response = await executeFetch(fallbackTargetUrl.toString());
        forbiddenBodyText = null;
      } else if (
        forbiddenBodyText &&
        shouldRetryWorkspaceToolOnRootAgentAfterForbidden(target, response, forbiddenBodyText)
      ) {
        const fallbackTargetUrl = new URL(targetUrl);
        fallbackTargetUrl.searchParams.set('agentId', 'root-agent');
        console.warn(
          '[RemoteChatProxy] Retrying workspace tool execution with root-agent after public access 403',
          {
            requestPath: url.pathname,
            toolName: requestedToolName,
            workspaceId: fallbackTargetUrl.searchParams.get('workspaceId'),
          }
        );
        await response.body?.cancel();
        response = await executeFetch(fallbackTargetUrl.toString());
        forbiddenBodyText = null;
      } else if (
        forbiddenBodyText &&
        shouldRetryWorkspaceChatOnRootAgentAfterForbidden(target, response, forbiddenBodyText)
      ) {
        const fallbackTargetUrl = new URL(targetUrl);
        fallbackTargetUrl.searchParams.set('agentId', 'root-agent');
        console.warn(
          '[RemoteChatProxy] Retrying workspace chat request with root-agent after public access 403',
          {
            requestPath: url.pathname,
            workspaceId: fallbackTargetUrl.searchParams.get('workspaceId'),
            sessionId: fallbackTargetUrl.searchParams.get('sessionId'),
          }
        );
        await response.body?.cancel();
        response = await executeFetch(fallbackTargetUrl.toString());
        forbiddenBodyText = null;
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
        const isApiProxyRequest =
          forwardedPath.startsWith(CHAT_SCOPE_API_PREFIXES.user) ||
          forwardedPath.startsWith(CHAT_SCOPE_API_PREFIXES.public) ||
          forwardedPath.startsWith(CHAT_SCOPE_API_PREFIXES.workspace);
        console.warn('[RemoteChatProxy] Upstream returned error', {
          status: response.status,
          statusText: response.statusText,
          bodyPreview: bodyText.slice(0, 160),
          requestPath: url.pathname,
        });

        if (
          isApiProxyRequest &&
          (response.status === 403 ||
            (response.status === 401 && !forwardedPath.endsWith('/sessions/auth')))
        ) {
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
          const isAgentNotFound =
            normalizedBody.includes('agent not found') ||
            normalizedBody.includes('code":"agent_not_found"') ||
            normalizedBody.includes('code":"aglit_agent_not_found"');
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

        if (forwardedPath.endsWith('/remote-access/user/api/sessions')) {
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
      if (contentType.includes('text/html')) {
        if (isRemoteUserPath) {
          try {
            const previewBody = await response.clone().text();
            console.warn('[RemoteChatProxy] HTML response for remote-access/user', {
              path: url.pathname,
              status: response.status,
              contentType,
              bodyPreview: previewBody.slice(0, 200),
            });
          } catch (error) {
            console.warn('[RemoteChatProxy] Failed to preview HTML response', error);
          }
        }
        if (isAuthRequest) {
          return await normalizeAuthProxyResponse(response, null, user?.id ?? null);
        }
        const html = await response.text();
        const apiPrefix =
          CHAT_SCOPE_API_PREFIXES[scopeInfo?.scope ?? DEFAULT_CHAT_SCOPE] ??
          CHAT_SCOPE_API_PREFIXES[DEFAULT_CHAT_SCOPE];
        let rewrittenHtml = html;
        rewrittenHtml = rewriteAssetUrls(rewrittenHtml, agentId, scopePrefix);
        rewrittenHtml = rewriteInternalApiUrls(rewrittenHtml, scopePrefix, apiPrefix, agentId);
        // In dev mode, use relative URLs so Vite proxy can forward requests.
        // This avoids CORS issues when the page is served via Vite.
        const devOriginsForHtml = parseAllowedOrigins(env);
        const isDevForHtml = hasDevOrigins(devOriginsForHtml);
        // Use relative path in dev mode, absolute URL in production
        const proxiedApiBase = isDevForHtml ? apiPrefix : `${url.origin}${apiPrefix}`;
        rewrittenHtml = rewriteApiBaseBootstrap(rewrittenHtml, proxiedApiBase, apiPrefix);
        const isVanityWorkspaceHtml =
          scopeInfo?.scope === 'workspace' &&
          url.hostname.trim().toLowerCase() !== 'app.aglit.ai' &&
          url.hostname.trim().toLowerCase().endsWith('.aglit.ai');
        const isDemoWorkspaceHtml =
          trimOptionalString(publishedWorkspaceAccessPayload?.workspaceId) ===
            'aglref_46fb942c6f30c888a746928b04a33b7a' ||
          trimOptionalString(publishedWorkspaceAccessPayload?.companyId) === 'x.ai';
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
            iconHref:
              trimOptionalString(publishedWorkspaceAccessPayload?.documentIconUrl) ??
              trimOptionalString(publishedWorkspaceAccessPayload?.companyLogoUrl),
            isDemoComputer: isDemoWorkspaceHtml,
            workspaceId: trimOptionalString(publishedWorkspaceAccessPayload?.workspaceId),
            companyId: trimOptionalString(publishedWorkspaceAccessPayload?.companyId),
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
        if (requestedDeviceId) {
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
        const refreshRequestedDeviceId =
          scopeInfo?.scope === 'workspace' && !user ? null : requestedDeviceId;
        const refreshRequestedDeviceSource =
          scopeInfo?.scope === 'workspace' && !user ? null : requestedDeviceSource;
        const refreshedAgentBaseOrResponse =
          scopeInfo?.scope === 'workspace' && !user
            ? await resolveAnonymousWorkspaceTunnelBaseUrl(
                c,
                requestedWorkspaceId,
                refreshRequestedDeviceId,
                refreshRequestedDeviceSource,
                nonce
              )
            : await resolveAgentBaseUrl(
                c,
                authenticatedUser as AuthenticatedUser,
                user as { id: string },
                agentId,
                nonce,
                requestedDeviceId
              );
        if (typeof refreshedAgentBaseOrResponse !== 'string') {
          return refreshedAgentBaseOrResponse;
        }
        currentAgentBaseUrl = refreshedAgentBaseOrResponse;
        continue;
      }

      if (allowTunnelRefreshRetry && isFetchNetworkError(error)) {
        tunnelRefreshAttempted = true;
        console.warn(
          '[RemoteChatProxy] Network error while proxying request; retrying with fresh tunnel',
          error
        );
        const refreshRequestedDeviceId =
          scopeInfo?.scope === 'workspace' && !user ? null : requestedDeviceId;
        const refreshRequestedDeviceSource =
          scopeInfo?.scope === 'workspace' && !user ? null : requestedDeviceSource;
        const refreshedAgentBaseOrResponse =
          scopeInfo?.scope === 'workspace' && !user
            ? await resolveAnonymousWorkspaceTunnelBaseUrl(
                c,
                requestedWorkspaceId,
                refreshRequestedDeviceId,
                refreshRequestedDeviceSource,
                nonce
              )
            : await resolveAgentBaseUrl(
                c,
                authenticatedUser as AuthenticatedUser,
                user as { id: string },
                agentId,
                nonce,
                requestedDeviceId
              );
        if (typeof refreshedAgentBaseOrResponse !== 'string') {
          return refreshedAgentBaseOrResponse;
        }
        currentAgentBaseUrl = refreshedAgentBaseOrResponse;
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

export function applyRemoteChatRoutes(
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
      '/agents',
      '/agents/*',
      '/chats',
      '/chats/*',
      SESSION_SYNC_LEGACY_PATH,
    ];
    scopedPatterns.push(...SESSION_SYNC_PATHS);
    scopedPatterns.forEach(registerScopedMiddleware);
  }

  const sessionSyncTargets = [...SESSION_SYNC_PATHS, SESSION_SYNC_LEGACY_PATH];
  for (const path of sessionSyncTargets) {
    targetApp.options(path, handleSessionSyncOptions as any);
    targetApp.post(path, handleSessionSync as any);
  }

  // CORS preflight handlers for remote-access API routes (must be registered before .all())
  targetApp.options('/remote-access', handleRemoteAccessOptions as any);
  targetApp.options('/remote-access/*', handleRemoteAccessOptions as any);
  targetApp.options('/agents/:agentId/chats', handleRemoteAccessOptions as any);
  targetApp.options('/agents/:agentId/chats/:sessionId', handleRemoteAccessOptions as any);
  targetApp.options('/agents/:agentId/tools/*', handleRemoteAccessOptions as any);
  targetApp.options('/chats', handleRemoteAccessOptions as any);
  targetApp.options('/chats/*', handleRemoteAccessOptions as any);
  targetApp.options('/session-live-streams/*', handleRemoteAccessOptions as any);

  targetApp.get(WORKSPACE_BRANDING_LOGO_PATH, handleWorkspaceBrandingLogoRequest as any);
  targetApp.get(LEGACY_WORKSPACE_BRANDING_LOGO_PATH, handleWorkspaceBrandingLogoRequest as any);
  targetApp.get(
    LEGACY_REMOTE_ACCESS_WORKSPACE_BRANDING_LOGO_PATH,
    handleWorkspaceBrandingLogoRequest as any
  );
  targetApp.all('/remote-access', handleChatRequest as any);
  targetApp.all('/remote-access/*', handleChatRequest as any);
  targetApp.all('/chat', handleChatRequest as any);
  targetApp.all('/chat/*', handleChatRequest as any);
  targetApp.all('/agents/:agentId/chats', handleChatRequest as any);
  targetApp.all('/agents/:agentId/chats/:sessionId', handleChatRequest as any);
  targetApp.all('/agents/:agentId/tools/*', handleChatRequest as any);
  targetApp.all('/chats', handleChatRequest as any);
  targetApp.all('/chats/*', handleChatRequest as any);
  targetApp.all('/session-live-streams/*', handleChatRequest as any);

  if (standalone) {
    targetApp.get('/health', c => {
      const env = getRemoteEnv(c);
      return c.json({
        status: 'ok',
        service: 'remote-chat-proxy',
        environment: env.ENVIRONMENT,
        timestamp: new Date().toISOString(),
      });
    });

    // In dev mode, proxy Vite dev server assets (/@vite/*, /src/*, /node_modules/*, etc.)
    // These are needed when serving index.html from Vite which includes HMR client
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
    // Vite internal paths
    targetApp.get('/@vite/*', viteProxyHandler);
    targetApp.get('/@fs/*', viteProxyHandler);
    targetApp.get('/@react-refresh', viteProxyHandler);
    targetApp.get('/@vite-plugin-checker-runtime', viteProxyHandler);
    // Source and module paths
    targetApp.get('/src/*', viteProxyHandler);
    targetApp.get('/node_modules/*', viteProxyHandler);
    // Static assets (models, etc.) from Vite public directory
    targetApp.get('/models/*', viteProxyHandler);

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
          message: `Route ${c.req.method} ${c.req.path} not handled by remote chat proxy`,
        },
        404
      )
    );
  }
}

applyRemoteChatRoutes(app, { standalone: true });
