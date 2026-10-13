import { persistRemoteSessionMapping } from './remote-session-mapping';
import {
  assertInvitationProxyTarget,
  invitationProxyCapability as invitationCapability,
} from '../invitation-proxy-guard';
import {
  requestTeamPolicy,
  TeamPolicyError,
  type TeamMember,
  type TeamPolicy,
} from '../team-access-state';
import type { TeamDefinition } from '../team-access-catalog';
import type { InvitationBootstrapRuntime, PersistedInvitationChat } from '../team-access-bootstrap';
import {
  RemoteAuthenticationUnavailableError,
  remoteAuthenticationUnavailableResponse,
  validateRemotePublicSession,
} from './session-validation';
import type { Context, Env, MiddlewareHandler } from 'hono';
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
  getLocalPublicApiOrigin,
  isBrowserHostedAppHostname,
  matchRemoteBrowserRoute,
} from '@aglit-ai/types';
import { UserInformationService } from '../../core/services/user-information-service';
import {
  AuthorizationService,
  createAuthorizationService,
} from '../../services/authorization-service';
import { infoLog, initializeInfoLogging } from '../../core/info-logging';
import { warnRepeatedUpstreamFailure } from '../../core/dev-request-logging';
import {
  EmailLoginError,
  normalizeEmailAddress,
  requestEmailLoginChallengeCode,
  verifyEmailLoginChallengeCode,
} from '../email-login-shared';
import {
  BUILTIN_COMPANY_ALLOWLIST,
  type BuiltinCompanyAllowlistEntry,
} from '../builtin-company-allowlist';
import generatedEnterpriseWorkspaces from '../generated-enterprise-workspaces.json';
import {
  alignResolvedEmployeeAuthContext,
  applyEmployeeAuthAgent,
  resolveEmployeeAuthContext,
} from './employee-auth-context';
import managedDeviceRegistryRaw from '../managed-device-registry.json';
import { isManagedDeviceViewerAuthorizedWithTeamAccess } from './managed-device-viewer-access';
import {
  collectRemoteRequestScope,
  authorizeCollectedRemoteRequestScope,
  InvalidRemoteRequestScope,
} from './request-scope';

export {
  isManagedDeviceViewerAuthorized,
  isManagedDeviceViewerAuthorizedWithTeamAccess,
} from './managed-device-viewer-access';
import {
  normalizeManagedDeviceRegistry as normalizeManagedDeviceRegistryEntries,
  isManagedNativeWindowsRuntime,
  type ManagedDeviceRegistryEntry,
} from '../managed-device-registry-types';
import { buildManagedDeviceAgentEmailBoxes } from '../managed-device-email-boxes';
import { createModelProxyAuthToken } from '../model-proxy-auth-token';
import { createHash, createPrivateKey, createPublicKey } from 'node:crypto';
import { getCloudflareRealtimeHealth } from '../cloudflare-realtime-sfu';
import { verifyThirdPartyDeviceRequest, type DeviceAuthResult } from '../third-party-api/device-signature-auth';
import type { AuthenticatedEmployeeRequest } from './employee-task-delegation-auth';
import {
  AUTH_PROXY_RETRY_DELAYS_MS,
  REMOTE_ACCESS_REQUEST_HEADER,
  REMOTE_PROXY_IDEMPOTENT_RETRY_DELAYS_MS,
  delay,
  fetchAuthProxyRequest,
  shouldRetryAuthProxyFailure,
} from './proxy-transport';
import {
  buildDeterministicDeviceApiOrigin,
  getPublicRemoteDeviceId,
  getRemoteDeviceIdAliases,
  remoteDeviceIdsMatch,
  resolveDeviceTunnelOrigin,
  resolveDeviceTunnelUrl,
} from './device-registry';
import {
  fetchStaticAsset,
  getLocalDevMainApiOrigin,
  getLocalDevRemoteAccessOrigin,
  getLocalDevRemoteAccessOriginForDevice,
  resolveRegisteredDeviceTunnelOrigin,
  isLocalDevRemoteSurfaceRequest,
  resolveAuthProxyTunnelOrigin,
  isLoopbackHostname,
  isRemoteRuntimeApiPath,
  loadStaticChatTemplate,
  resolveDevelopmentRemoteApiBaseUrl,
  resolveUpstreamForwardedPath,
  shouldUseAbsoluteViteDevUrls,
  tryServeScopedAssetRequest,
} from './static-shell';
import {
  REMOTE_SESSION_COOKIE_NAMES,
  clearRemoteSessionCookies,
  normalizeRemoteSessionResponseCookies,
} from './auth-session';
import { registerRemoteDesktopRealtimeRoutes, matchManagedDeviceRealtimeAuthRoute } from './realtime-handlers';
import { isLongLivedRemoteChatProxyRequest } from './long-lived-proxy-request';
import { createRemoteDesktopRealtimeHandlers } from './realtime-service';
import {
  buildWorkspaceBootstrapAuthFallback,
  emailDomainForLog,
  hasRuntimeAuthBootstrapMaterial,
  isAllowedEmailForPatterns,
  maskEmailForLog,
  normalizeRemoteAccessAllowedEmailPatterns,
  trimOptionalString,
} from './email-access-policy';
export { buildWorkspaceBootstrapAuthFallback } from './email-access-policy';
import {
  PRODUCTION_SESSION_SYNC_ORIGINS,
  SAFE_HTTP_METHODS,
  applyCorsHeaders,
  applySecurityHeaders,
  generateNonce,
  getAppBaseUrl,
  getRemoteEnv,
  hasDevOrigins,
  isAllowedWebSocketPath,
  isLocalDevHostname,
  parseAllowedOrigins,
} from './http-security';
import {
  PRESERVED_ROOT_ASSET_PATH_PREFIXES,
  PRESERVED_ROOT_ASSET_PATHS,
  canonicalizeRemoteAccessPath,
  normalizeScopedPrefix,
  transformRemoteHtml,
} from './shell-path-rewrite';
import type {
  AuthenticatedUser,
  CompanyMembershipScopeRecord,
  CompanyMembershipUserIndexRecord,
  DevicePlatform,
  DeviceRegistration,
  GlobalRemoteDeviceIndexRecord,
  ProxiedRequestOptions,
  PublicRemoteBootstrapDevice,
  PublicRemoteBootstrapPayload,
  PublishedWorkspaceReferenceRecord,
  RemoteChatEnv,
  ScopedRemoteDeviceByDeviceIndexRecord,
  ScopedRemoteDeviceRecord,
  ScopedRemoteDeviceScopeIndexRecord,
  TunnelRegistration,
} from './contracts';

type HonoRequestContext = Context;

const WORKSPACE_COLOR_THEMES_ENABLED = false;
const AGLIT_REMOTE_ACCESS_ALLOWED_EMAIL_PATTERNS = ['allen@aglit.ai'];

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
const REMOTE_ACCESS_PROXY_ROUTE_PATTERNS = [
  '/',
  '/remote-access',
  '/remote-access/*',
  '/employees/assets',
  '/employees/assets/*',
  '/employees/icons',
  '/employees/icons/*',
  ...REMOTE_ACCESS_PAGE_ENTRIES,
  ...REMOTE_ACCESS_PAGE_ENTRIES.map(route => `${route}/`),
] as const;
const MANAGED_DEVICE_REGISTRY_ENTRIES =
  normalizeManagedDeviceRegistryEntries(managedDeviceRegistryRaw);
const MANAGED_DEVICE_REGISTRY_BY_ID = new Map(
  MANAGED_DEVICE_REGISTRY_ENTRIES.filter(
    entry => typeof entry.deviceId === 'string' && entry.deviceId.trim().length > 0
  ).map(entry => [entry.deviceId!.trim(), entry])
);

const isHiddenHostRuntimeTarget = (value: unknown): boolean => {
  if (!value || typeof value !== 'object') {
    return false;
  }
  const record = value as { deviceId?: unknown; runtimeTarget?: unknown };
  const deviceId = typeof record.deviceId === 'string' ? record.deviceId.trim() : '';
  const registryEntry = deviceId ? MANAGED_DEVICE_REGISTRY_BY_ID.get(deviceId) : undefined;
  // Registry placement wins over a stale stored host flag.
  if (registryEntry) {
    return registryEntry.runtimeTarget === 'host' && !isManagedNativeWindowsRuntime(registryEntry);
  }
  return record.runtimeTarget === 'host';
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

type Variables = {
  authService: AuthorizationService;
  userService: UserInformationService;
  managedDeviceAuth?: Extract<DeviceAuthResult, { ok: true }>;
  managedDeviceRawBody?: string;
  employeeDelegation?: AuthenticatedEmployeeRequest;
};
export type RemoteAccessApiVariables = Variables;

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

/** Code-owned managed-device restrictions are a ceiling on stored sharing records.
 * A true result for an unmanaged device leaves ordinary ownership checks in charge.
 */
const loadManagedRegistryDeviceForViewer = async (
  env: import('../team-access-state').TeamAccessEnv,
  requestedDeviceId: string | null | undefined,
  viewerEmail: string | null | undefined
): Promise<ScopedRemoteDeviceRecord | null> => {
  const normalizedDeviceId = typeof requestedDeviceId === 'string' ? requestedDeviceId.trim() : '';
  if (!normalizedDeviceId) {
    return null;
  }
  const entry = MANAGED_DEVICE_REGISTRY_BY_ID.get(normalizedDeviceId);
  if (!entry || entry.remoteAccess?.enabled === false) {
    return null;
  }
  if (entry.runtimeTarget === 'host' && !isManagedNativeWindowsRuntime(entry)) {
    return null;
  }

  const normalizedViewerEmail =
    typeof viewerEmail === 'string' ? viewerEmail.trim().toLowerCase() : '';
  const allowedPatterns = normalizeRemoteAccessAllowedEmailPatterns(
    entry.remoteAccessAllowedEmailPatterns
  );
  const canView = await isManagedDeviceViewerAuthorizedWithTeamAccess(
    env,
    normalizedDeviceId,
    normalizedViewerEmail
  );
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
      (url.hostname === 'console.aglit.ai' || url.hostname.endsWith('.aglit.ai'))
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
    if (!isAllowedEmailForPatterns(viewerEmail, workspace.remoteAccessAllowedEmailPatterns ?? [])) {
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
  const raw = await env.SCOPED_REMOTE_DEVICES.get(
    scopedRemoteDeviceByDeviceIndexKey(deviceId),
    'text'
  );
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
    'text'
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
  const raw = await env.SCOPED_REMOTE_DEVICES.get(GLOBAL_REMOTE_DEVICE_LIST_INDEX_KEY, 'text');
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
  if (isHiddenHostRuntimeTarget(device)) {
    return null;
  }
  const registryOwnsRuntimeTarget = MANAGED_DEVICE_REGISTRY_BY_ID.has(device.deviceId.trim());
  const effectiveRuntimeTarget = registryOwnsRuntimeTarget
    ? registryMetadata?.runtimeTarget
    : (registryMetadata?.runtimeTarget ?? device.runtimeTarget);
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
    ...(effectiveRuntimeTarget ? { runtimeTarget: effectiveRuntimeTarget } : {}),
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

  const indexedRaw = await env.USER_REGISTRY.get(
    companyMembershipUserIndexKey(normalizedUserId),
    'text'
  );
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
      const raw = await env.SCOPED_REMOTE_DEVICES.get(
        `${prefix}device:${normalizedDeviceId}`,
        'text'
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
      'text'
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
    const raw = await env.SCOPED_REMOTE_DEVICES.get(keyName, 'text');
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
    'text'
  );
  if (!referenceKey) {
    return null;
  }

  const raw = await env.USER_REGISTRY.get(referenceKey, 'text');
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
    const raw = await env.SCOPED_REMOTE_DEVICES.get(
      globalRemoteDeviceKey(normalizedDeviceId),
      'text'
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
  requestedDeviceId: string | null,
  authorizedDeviceIds: readonly string[]
): Promise<string | null> => {
  const normalizedRequestedDeviceId = getRemoteDeviceIdAliases(requestedDeviceId)[0] || '';
  // Explicit device selection must be sticky for workspace URLs.
  // Do not auto-hop to another "healthier" device when a concrete deviceId
  // is requested, or users will get redirected to stale ids.
  if (normalizedRequestedDeviceId) {
    return normalizedRequestedDeviceId;
  }

  const publishedDevices = await listAvailablePublishedWorkspaceDevices(env, workspaceId, authorizedDeviceIds);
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
  if (preferredScopedDeviceId && authorizedDeviceIds.includes(preferredScopedDeviceId)) {
    return preferredScopedDeviceId;
  }

  const preferredGlobalDeviceId =
    (await loadPreferredGlobalSharedDevice(env))?.deviceId?.trim() || '';
  return authorizedDeviceIds.includes(preferredGlobalDeviceId) ? preferredGlobalDeviceId : null;
};

const orderDevicesByHealthAndRecency = <T extends DeviceRegistration>(
  devices: readonly T[]
): T[] => {
  const now = Date.now();
  return devices
    .filter(device => !isHiddenHostRuntimeTarget(device))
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
    if (isHiddenHostRuntimeTarget(device)) {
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
  workspaceId: string | null | undefined,
  authorizedDeviceIds?: readonly string[]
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

  const merged = mergeUniqueDevicesById(devices);
  return authorizedDeviceIds === undefined ? merged : merged.filter(device =>
    authorizedDeviceIds.some(id => remoteDeviceIdsMatch(id, device.deviceId))
  );
};

// Cloudflare returns 530 when the stable device alias temporarily resolves to an
// unavailable quick-tunnel origin. Treat it like the other transport failures:
// retry once through freshly resolved device registration before reporting the
// device unreachable. A single stale edge/origin response must not mark a
// healthy managed device offline.
const TRANSIENT_TUNNEL_STATUSES = new Set([502, 503, 504, 520, 521, 522, 523, 524, 525, 526, 530]);
// Establishing a signed desktop stream includes remote-session validation before the route can
// flush its first SSE comment. Keep this below the general proxy timeout, but leave enough room
// for a busy desktop runtime; aborting an otherwise healthy streaming fetch tears down the local
// Worker proxy and turns every concurrent app request into a transient 502.
const REMOTE_CHAT_PROXY_EVENT_STREAM_CONNECT_TIMEOUT_MS = 30_000;
// WebRTC signaling long-polls hold until waitMs (25s) or an event arrives. Aborting them at the
// scoped 15s / default 30s proxy budget kills the origin request, immediately retries, and stacks
// overlapping 30s holds on the device tunnel.
const REMOTE_CHAT_PROXY_LONG_POLL_TIMEOUT_MS = 45_000;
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
    // Device-scoped auth must describe its employee, not the workspace manager.
    ...resolveEmployeeAuthContext(scopedDeviceRecord, normalizedWorkspaceId),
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
    const storedRecord = asRecord(stored);
    if (typeof storedRecord?.deviceId === 'string') {
      return storedRecord.deviceId;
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
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
};

const decodeBase64DerOrPem = (input: string, pemLabel: string): Uint8Array => {
  const trimmed = input.trim();
  const withoutPemMarkers = trimmed.includes(`BEGIN ${pemLabel}`)
    ? trimmed
        .replaceAll(`-----BEGIN ${pemLabel}-----`, '')
        .replaceAll(`-----END ${pemLabel}-----`, '')
    : trimmed;
  const normalized = [...withoutPemMarkers].filter(character => character.trim() !== '').join('');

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
    await persistRemoteSessionMapping(
      env.USER_SESSIONS,
      buildRemoteSessionDeviceKey(userId, tokenHash),
      { deviceId },
      REMOTE_SESSION_DEVICE_TTL_SECONDS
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
    await persistRemoteSessionMapping(
      env.USER_SESSIONS,
      buildDeviceSessionTokenKey(userId, normalizedDeviceId),
      { sessionToken: normalizedToken },
      DEVICE_SESSION_TOKEN_TTL_SECONDS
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
    const storedRecord = asRecord(stored);
    if (typeof storedRecord?.deviceId === 'string') {
      return storedRecord.deviceId;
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
          const registryEntry = MANAGED_DEVICE_REGISTRY_BY_ID.get(deviceId);
          const isDemoComputer =
            registryEntry?.sourceAccess === 'demo-only' ||
            registryEntry?.tags?.includes('demo') === true;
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
            isDemoComputer,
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

const app = new Hono<{ Bindings: RemoteChatEnv; Variables: Variables }>();
app.use('*', async (c, next) => {
  initializeInfoLogging(getRemoteEnv(c));
  if ((c.req.method === 'GET' || c.req.method === 'HEAD') &&
      /\/session-assets(?:\/|$)/.test(new URL(c.req.url).pathname)) {
    c.header('Cache-Control', 'no-store');
    return c.json({ error: 'asset_url_retired' }, 410);
  }
  await next();
});

const elapsedMs = (startedAt: number): number => Date.now() - startedAt;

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

const parseCookieValue = (cookieHeader: string | null | undefined, name: string): string | null => {
  if (!cookieHeader) {
    return null;
  }
  const matchingPair = cookieHeader
    .split(';')
    .map(pair => pair.trim())
    .find(pair => {
      const separatorIndex = pair.indexOf('=');
      return separatorIndex > 0 && pair.slice(0, separatorIndex).trim() === name;
    });
  if (!matchingPair) {
    return null;
  }
  const encodedValue = matchingPair.slice(matchingPair.indexOf('=') + 1);
  try {
    return decodeURIComponent(encodedValue);
  } catch {
    return encodedValue;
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
  const raw = env.ALLOWED_TUNNEL_HOST_SUFFIXES;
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

export type RequestedDeviceSource = 'query' | 'agent' | 'cookie' | null;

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
  appBaseUrl: string = 'https://console.aglit.ai',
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
  const html = buildErrorHtml(content, appBaseUrl, {
    hideBackLink: isNativeMobileEmbed && !isDesktopStreamPage,
  });
  const response = c.html(html, status);
  applySecurityHeaders(response.headers, effectiveNonce, allowedOrigins);
  return response;
};

const respondWithLoginHandoff = (
  c: HonoRequestContext,
  loginUrl: string,
  nonce?: string
): Response => {
  const effectiveNonce = nonce ?? generateNonce();
  const env = getRemoteEnv(c);
  const allowedOrigins = parseAllowedOrigins(env);
  const escapedLoginUrl = escapeHtml(loginUrl);
  const html = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta http-equiv="refresh" content="0;url=${escapedLoginUrl}" />
    <title>Aglit AI</title>
    <script nonce="${escapeHtml(effectiveNonce)}">window.location.replace(${safeJson(loginUrl)});</script>
  </head>
  <body></body>
</html>`;
  const response = c.html(html, 401);
  response.headers.set('Cache-Control', 'no-store');
  applySecurityHeaders(response.headers, effectiveNonce, allowedOrigins);
  return response;
};

/** One pre-dispatch viewer boundary shared by the parent and standalone remote worker. */
export const authorizeRemoteRequestScope = async (c: HonoRequestContext): Promise<Response | null> => {
  if (c.get('remoteViewerScopeAuthorized') === true) return null;
  const env = getRemoteEnv(c);
  let scope;
  try {
    scope = collectRemoteRequestScope(c.req.raw);
  } catch (error) {
    if (!(error instanceof InvalidRemoteRequestScope)) throw error;
    return c.json({ error: 'invalid_device_scope' }, 400);
  }
  const hostname = new URL(c.req.url).hostname.toLowerCase();
  const hostnameWorkspace = GENERATED_ENTERPRISE_WORKSPACES.find(workspace =>
    workspace.vanitySubdomains.some(token => `${token}.aglit.ai` === hostname)
  );
  if (hostnameWorkspace) scope.workspaceIds.push(hostnameWorkspace.workspaceId);
  for (const vanity of scope.vanitySubdomains) {
    const workspace = GENERATED_ENTERPRISE_WORKSPACES.find(entry =>
      entry.vanitySubdomains.includes(vanity.toLowerCase())
    );
    if (workspace) {
      scope.workspaceIds.push(workspace.workspaceId);
      continue;
    }
    // Dynamically registered vanity hosts use the same authoritative KV entry
    // as the subdomain router. A claimed forwarded host/header is insufficient.
    const registry = (c.env as { SUBDOMAIN_REGISTRY?: RemoteChatEnv['USER_REGISTRY'] }).SUBDOMAIN_REGISTRY;
    const registration = await registry?.get(vanity.toLowerCase(), 'json') as {
      status?: string; routeKind?: string; workspaceId?: string;
    } | null | undefined;
    if (registration?.status !== 'active' || registration.routeKind !== 'workspace-vanity' ||
        !registration.workspaceId?.trim()) return c.json({ error: 'device_forbidden' }, 403);
    scope.workspaceIds.push(registration.workspaceId.trim());
  }
  // Employee routes derive their assigned workspace in the child router. Validate
  // that same inferred workspace before it can contribute bootstrap metadata.
  if (!scope.workspaceIds.length) {
    for (const deviceId of scope.deviceIds) {
      const workspaceId = MANAGED_DEVICE_REGISTRY_BY_ID.get(deviceId.toLowerCase())?.workspaces?.[0]?.workspaceId;
      if (workspaceId) scope.workspaceIds.push(workspaceId);
    }
  }
  scope.workspaceIds = [...new Set(scope.workspaceIds)];
  const url = new URL(c.req.url);
  const remoteSessionToken = url.searchParams.get('remoteSession')?.trim() ||
    c.req.header('x-aglit-remote-session')?.trim() ||
    parseCookieValue(c.req.header('cookie'), 'aglit_remote_session') ||
    parseCookieValue(c.req.header('cookie'), 'aglit_remote_session_token');
  if (!scope.deviceIds.length && !scope.workspaceIds.length && !remoteSessionToken) return null;
  const viewer = await resolveAuthenticatedUser(c);
  if (!viewer) return c.json({ error: 'auth_required' }, 401);
  const userId = viewer.registeredUserId || viewer.id;
  if (!scope.deviceIds.length && remoteSessionToken && userId) {
    const mappedDeviceId = await loadRemoteSessionDeviceMapping(env, userId, remoteSessionToken);
    if (mappedDeviceId) scope.deviceIds.push(mappedDeviceId);
  }
  if (!scope.deviceIds.length && !scope.workspaceIds.length) return null;
  const deviceAuthorization = new Map<string, boolean>();
  const authorizeDevice = async (deviceId: string): Promise<boolean> => {
    if (deviceAuthorization.has(deviceId)) return deviceAuthorization.get(deviceId)!;
    let authorized = false;
    if (MANAGED_DEVICE_REGISTRY_BY_ID.has(deviceId.toLowerCase())) {
      authorized = await isManagedDeviceViewerAuthorizedWithTeamAccess(env, deviceId, viewer.email);
    } else if (userId) {
      // An unknown identifier, global registration or deterministic alias alone
      // never grants access to an unmanaged device.
      const owned = findDeviceById((await getTunnelRegistration(c, userId)) ?? { userId }, deviceId);
      const shared = owned ? null :
        (await loadScopedSharedDeviceForUser(env, userId, deviceId)) ??
        (await loadCompanyScopedSharedDeviceForEmailDomain(env, viewer.email, deviceId));
      authorized = Boolean(
        (owned && owned.enabled !== false && !isHiddenHostRuntimeTarget(owned)) ||
        (shared && shared.enabled !== false && !isHiddenHostRuntimeTarget(shared))
      );
    }
    deviceAuthorization.set(deviceId, authorized);
    return authorized;
  };
  const authorizedWorkspaceDevices: Record<string, string[]> = {};
  const authorizeWorkspace = async (workspaceId: string, deviceIds: string[]): Promise<boolean> => {
    const reference = await loadPublishedWorkspaceReferenceById(env, workspaceId);
    if (!reference) return false;
    const candidates = await listAvailablePublishedWorkspaceDevices(env, workspaceId);
    const scopedDevices = reference.scopeType && reference.scopeId
      ? (await loadIndexedScopeDevices(env, reference.scopeType, reference.scopeId)) ?? []
      : [];
    const belongsToWorkspace = (device: DeviceRegistration) =>
      device.managedWorkspaces?.some(workspace => workspace.workspaceId === workspaceId) === true ||
      MANAGED_DEVICE_REGISTRY_BY_ID.get(device.deviceId.toLowerCase())?.workspaces?.some(
        workspace => workspace.workspaceId === workspaceId
      ) === true || scopedDevices.some(scoped => scoped.deviceId === device.deviceId);
    const accessible: DeviceRegistration[] = [];
    for (const device of candidates) if (await authorizeDevice(device.deviceId)) accessible.push(device);
    authorizedWorkspaceDevices[workspaceId] = accessible.map(device => device.deviceId);
    const memberships = userId ? await listCompanyMembershipsForUser(env, userId) : [];
    const member = Boolean(reference.scopeType && reference.scopeId &&
      buildScopedRemoteDeviceScopePrefixes(memberships).includes(
        scopedRemoteDeviceScopePrefix(reference.scopeType, reference.scopeId)
      ));
    // Access to one employee does not expose another workspace's published data.
    return member || accessible.some(device => belongsToWorkspace(device) &&
      (deviceIds.length === 0 || deviceIds.some(id => remoteDeviceIdsMatch(id, device.deviceId))));
  };
  try {
    if (!await authorizeCollectedRemoteRequestScope(scope, authorizeDevice, authorizeWorkspace)) {
      return c.json({ error: 'device_forbidden' }, 403);
    }
  } catch {
    return c.json({ error: 'authorization_unavailable' }, 503);
  }
  c.set('authorizedRemoteWorkspaceDevices', authorizedWorkspaceDevices);
  c.set('remoteViewerScopeAuthorized', true);
  return null;
};

const authorizedWorkspaceDeviceIds = (c: HonoRequestContext, workspaceId: string | null | undefined): string[] =>
  (c.get('authorizedRemoteWorkspaceDevices') as Record<string, string[]> | undefined)?.[workspaceId || ''] ?? [];

const buildAuthorizedWorkspaceBootstrapAuthFallback = (
  c: HonoRequestContext, params: Parameters<typeof buildWorkspaceBootstrapAuthFallback>[0]
) => {
  const fallback = buildWorkspaceBootstrapAuthFallback(params);
  if (c.get('remoteViewerScopeAuthorized') === true && params.signedInEmail) {
    return { ...fallback, authenticated: true, requiresEmail: false, authenticatedEmail: params.signedInEmail };
  }
  return fallback;
};

const loadAuthorizedWorkspaceBootstrapDevice = async (
  c: HonoRequestContext, workspaceId: string | null | undefined
): Promise<ScopedRemoteDeviceRecord | null> => {
  const deviceId = authorizedWorkspaceDeviceIds(c, workspaceId)[0];
  if (!deviceId) return null;
  const env = getRemoteEnv(c);
  const global = await loadGlobalDeviceRegistrationByDeviceId(env, deviceId);
  if (global) return global;
  const reference = await loadPublishedWorkspaceReferenceById(env, workspaceId);
  const devices = reference?.scopeType && reference.scopeId
    ? await loadIndexedScopeDevices(env, reference.scopeType, reference.scopeId) : null;
  return devices?.find(device => remoteDeviceIdsMatch(device.deviceId, deviceId)) ?? null;
};

const createScopedServiceMiddleware = (): MiddlewareHandler => {
  return async (c, next) => {
    const env = getRemoteEnv(c);
    if (!c.get('userService') || !c.get('authService')) {
      c.set('userService', new UserInformationService(env.USER_REGISTRY, env.EMAIL_TO_USER_ID));
      c.set('authService', createAuthorizationService(env));
    }
    const url = new URL(c.req.url);
    const signedRealtimeScope = matchManagedDeviceRealtimeAuthRoute(c.req.method, url.pathname);
    if (!c.get('managedDeviceAuth') && signedRealtimeScope && c.req.header('x-aglit-request-signature')?.trim()) {
      const rawBody = SAFE_HTTP_METHODS.has(c.req.method.toUpperCase()) ? '' : await c.req.raw.clone().text();
      const deviceAuth = await verifyThirdPartyDeviceRequest({
        request: c.req.raw,
        bodySha256: createHash('sha256').update(rawBody).digest('hex'),
        expectedPath: url.pathname,
        env,
      });
      if (!deviceAuth.ok) return c.json({ error: deviceAuth.code, message: deviceAuth.message }, deviceAuth.status as ContentfulStatusCode);
      if (deviceAuth.deviceId !== signedRealtimeScope.deviceId) return c.json({ error: 'device_signature_mismatch' }, 403);
      c.set('managedDeviceAuth', deviceAuth);
      c.set('managedDeviceRawBody', rawBody);
    }
    const isPublicBootstrap = c.req.method === 'OPTIONS' ||
      (c.req.method === 'POST' && SESSION_SYNC_PATHS.includes(url.pathname)) || url.pathname === '/health' ||
      url.pathname === WORKSPACE_BRANDING_LOGO_PATH ||
      url.pathname === '/remote-access/api/workspace-branding/logo';
    // Anonymous vanity documents expose only the existing public brand/login hint.
    const publicVanityPage = SAFE_HTTP_METHODS.has(c.req.method.toUpperCase()) &&
      ['/', '/remote-access', '/remote-access/'].includes(url.pathname) &&
      !await resolveAuthenticatedUser(c) &&
      Boolean(buildVanityPublicLoginHintPayload(
        c.req.header('x-aglit-vanity-subdomain') || url.hostname.split('.')[0]
      ));
    if (!isPublicBootstrap && !publicVanityPage && !c.get('employeeDelegation') && !c.get('managedDeviceAuth')) {
      const denial = await authorizeRemoteRequestScope(c);
      if (denial) return denial;
    }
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
// Allows production origins (console.aglit.ai) plus any DEV_ALLOWED_ORIGINS in dev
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
    // Pipeline starts on the shared marketing login, which is a different
    // origin from workspace vanity hosts. This exception is only a session
    // handoff source; persisted session + CSRF and Pipeline operator checks
    // still authorize the resulting request.
    const pipelineHomepageHandoff = origin === 'https://aglit.ai' &&
      new URL(c.req.url).origin === 'https://pipeline.aglit.ai';
    if (
      !origin ||
      (!pipelineHomepageHandoff && !sessionSyncOrigins.has(origin) && !isAllowedVanitySessionSyncOrigin(origin, env))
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
    let session = await validateRemotePublicSession(authService, normalizedSessionId);
    if (!session) {
      const cookieToken = authService.extractSessionFromCookie(
        c.req.header('cookie') ?? c.req.header('Cookie') ?? null
      );
      if (cookieToken && cookieToken !== normalizedSessionId) {
        session = await validateRemotePublicSession(authService, cookieToken);
      }
    }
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

    const sessionCookie = `${authService.getSessionCookieName()}=${authService.toSessionCookieValue(session)}; ${authService.getSecureCookieOptions(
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
      await authService.storeSessionTokens(session.sessionId, {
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
            redirectUrl.hostname === '127.0.0.1' ||
            redirectUrl.hostname === 'aglit.test' ||
            redirectUrl.hostname.endsWith('.aglit.test') ||
            redirectUrl.hostname === 'aglit.app' ||
            redirectUrl.hostname.endsWith('.aglit.app'));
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
    if (error instanceof RemoteAuthenticationUnavailableError) throw error;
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
  const alreadyAuthenticated = c.get('authenticatedUser') as
    | { email?: string; id?: string }
    | undefined;
  const alreadyEmail = alreadyAuthenticated?.email?.trim();
  const alreadyId = alreadyAuthenticated?.id?.trim();
  if (alreadyEmail && alreadyId) {
    const sessionId = c.get('sessionId') as string | null | undefined;
    const sessionCsrfToken = c.get('sessionCsrfToken') as string | null | undefined;
    const authContext = c.get('authContext') as { source?: string } | undefined;
    return {
      email: alreadyEmail.toLowerCase(),
      id: alreadyId,
      registeredUserId: alreadyId,
      // Preserve the mechanism verified by the consolidated middleware. OAuth requests
      // have no cookie-session CSRF state; treating them as sessions rejects every
      // Realtime mutation even after a successful /api/users/me auth refresh.
      // Unknown sources remain session-bound so missing provenance cannot skip CSRF.
      source: authContext?.source === 'oauth-token' ? 'oauth-token' : 'session',
      ...(sessionId ? { sessionId } : {}),
      ...(sessionCsrfToken ? { sessionCsrfToken } : {}),
    };
  }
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
      const session = await validateRemotePublicSession(authService, sessionId);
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

  const cookieHeader = c.req.header('cookie') ?? c.req.header('Cookie') ?? null;
  const sessionId = authService.extractSessionFromCookie(cookieHeader);
  const cookieAccessToken = parseCookieValue(cookieHeader, ACCESS_TOKEN_COOKIE);
  const cookieRefreshToken = parseCookieValue(cookieHeader, REFRESH_TOKEN_COOKIE);
  const cookieExpiresAt = parseCookieValue(cookieHeader, ACCESS_TOKEN_EXPIRES_COOKIE);

  if (sessionId) {
    try {
      const session = await validateRemotePublicSession(authService, sessionId);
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
      if (error instanceof RemoteAuthenticationUnavailableError) throw error;
      console.error('[RemoteChatProxy] Session validation failed', error);
    }
  }

  // Match the public API boundary: a valid browser session cookie is
  // authoritative before legacy/native session headers cached by an open tab.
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
      const session = await validateRemotePublicSession(authService, publicSessionId);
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
      if (error instanceof RemoteAuthenticationUnavailableError) throw error;
      console.warn('[RemoteChatProxy] Public session header validation failed', error);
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

const getTunnelRegistration = async (
  c: HonoRequestContext,
  userId: string
): Promise<TunnelRegistration | null> => {
  const env = getRemoteEnv(c);
  infoLog('[RemoteChatProxy] getTunnelRegistration lookup:', { userId });
  const record = await env.USER_TUNNELS.get(userId, 'text');
  if (!record) {
    infoLog('[RemoteChatProxy] getTunnelRegistration: no record found for userId:', userId);
    return null;
  }
  try {
    const parsed = JSON.parse(record) as TunnelRegistration;
    const storedDevices = Array.isArray(parsed.devices) ? parsed.devices : [];
    const viewer = await resolveAuthenticatedUser(c);
    const devices: DeviceRegistration[] = [];
    for (const device of storedDevices) {
      if (device.enabled === false || isHiddenHostRuntimeTarget(device)) continue;
      if (MANAGED_DEVICE_REGISTRY_BY_ID.has(device.deviceId.toLowerCase()) &&
          !await isManagedDeviceViewerAuthorizedWithTeamAccess(env, device.deviceId, viewer?.email)) continue;
      devices.push(device);
    }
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
  // Resolve authorization before any stored sharing record, owner tunnel, or
  // deterministic alias can be mistaken for evidence of viewer access.
  if (
    requestedDeviceId &&
    !(await isManagedDeviceViewerAuthorizedWithTeamAccess(env, requestedDeviceId, viewerEmail))
  ) {
    return { tunnelInfo: null, ownerUserId: userId, sharedDevice: null };
  }
  if (!requestedDeviceId) {
    const directTunnelInfo = await getTunnelRegistration(c, userId);
    infoLog('[RemoteChatProxy] Requested device tunnel selection', {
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
    (await loadManagedRegistryDeviceForViewer(env, requestedDeviceId, viewerEmail)) ??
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
  infoLog('[RemoteChatProxy] Requested device tunnel candidates', {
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
    !isHiddenHostRuntimeTarget(directPinnedDevice) &&
    (!sharedOwnerUserId || sharedOwnerUserId === userId)
  ) {
    infoLog('[RemoteChatProxy] Requested device tunnel selection', {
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
    infoLog('[RemoteChatProxy] Requested device tunnel selection', {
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
      !isHiddenHostRuntimeTarget(directPinnedDevice)
    ) {
      candidateDevices.push(directPinnedDevice);
    }
    if (scopedSharedDeviceRegistration && !directPinnedDevice) {
      candidateDevices.push(scopedSharedDeviceRegistration);
    }
    if (candidateDevices.length === 0 && scopedSharedDeviceRegistration) {
      candidateDevices.push(scopedSharedDeviceRegistration);
    }
    infoLog('[RemoteChatProxy] Requested device tunnel selection', {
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
      infoLog('[RemoteChatProxy] Requested device tunnel selection', {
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
      infoLog('[RemoteChatProxy] Requested device tunnel selection', {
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
  infoLog('[RemoteChatProxy] Requested device owner tunnel candidates', {
    requestedDeviceId,
    viewerUserId: userId,
    ownerUserId: sharedOwnerUserId || null,
    ownerDeviceCount: ownerTunnelInfo?.devices?.length ?? 0,
    ownerPinnedDevice: deviceRegistrationForLog(ownerPinnedDevice, env),
    scopedSharedDeviceRegistration: deviceRegistrationForLog(scopedSharedDeviceRegistration, env),
  });
  if (!ownerTunnelInfo || !ownerPinnedDevice) {
    if (scopedSharedDeviceRegistration) {
      infoLog('[RemoteChatProxy] Requested device tunnel selection', {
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
    infoLog('[RemoteChatProxy] Requested device tunnel selection', {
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
    infoLog('[RemoteChatProxy] Requested device tunnel selection', {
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
    requestedDeviceId,
    authorizedWorkspaceDeviceIds(c, workspaceId)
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
    infoLog('[RemoteChatProxy] Anonymous workspace tunnel selection', {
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
  const localOrigin = getLocalDevRemoteAccessOriginForDevice(requestedDeviceId, env, c.req.raw);
  if (localOrigin) return localOrigin;
  const squadOrigin = await resolveRegisteredDeviceTunnelOrigin(requestedDeviceId, env);
  if (squadOrigin) return squadOrigin;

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
      infoLog('[RemoteChatProxy] Authenticated workspace tunnel selected via device alias', {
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
  infoLog('[RemoteChatProxy] Authenticated workspace tunnel selected', {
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
    requestedDeviceId,
    authorizedWorkspaceDeviceIds(c, workspaceId)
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

  const squadOrigin = await resolveRegisteredDeviceTunnelOrigin(
    selectedDevice.deviceId,
    getRemoteEnv(c)
  );
  const normalizedTunnel = squadOrigin
    ? { origin: squadOrigin }
    : resolveDeviceTunnelOrigin(selectedDevice, getRemoteEnv(c));
  infoLog('[RemoteChatProxy] Anonymous workspace tunnel selected', {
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

let cachedTurnIceServers: { servers: RemoteWebRtcIceServer[]; expiresAt: number } | null = null;

const fetchCloudflareTurnIceServers = async (
  env: RemoteChatEnv
): Promise<RemoteWebRtcIceServer[] | null> => {
  const now = Date.now();
  if (cachedTurnIceServers && cachedTurnIceServers.expiresAt > now) {
    return cachedTurnIceServers.servers;
  }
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
  if (iceServers.length === 0) return null;
  const cacheMs = Math.min(300_000, Math.max(30_000, (ttl - 60) * 1_000));
  cachedTurnIceServers = { servers: iceServers, expiresAt: Date.now() + cacheMs };
  return iceServers;
};

const readInternalResolutionHeader = (c: HonoRequestContext, name: string): string | null => {
  // Scope hints from a service binding and client-supplied headers receive the
  // same authorization. Forwarded host claims never establish internal trust.
  return c.req.header(name)?.trim() || null;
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
    const squadOrigin = await resolveRegisteredDeviceTunnelOrigin(deviceId, env);
    if (squadOrigin) {
      infoLog('[RemoteChatProxy] Agent tunnel selected from device registration', {
        userId: user.id,
        requestedDeviceId,
        deviceId,
        agentId: originalAgentId,
        tunnelOrigin: squadOrigin,
      });
      return squadOrigin;
    }
    const deterministicDevice = buildDeterministicDeviceRegistration(env, deviceId);
    const deterministicOrigin = deterministicDevice
      ? resolveDeviceTunnelOrigin(deterministicDevice, env).origin
      : null;
    if (deterministicOrigin) {
      infoLog('[RemoteChatProxy] Agent tunnel selected via deterministic device API', {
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
  infoLog('[RemoteChatProxy] Agent tunnel selected', {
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
export function createInvitationBootstrapRuntime(
  c: HonoRequestContext,
  team: TeamDefinition,
  member: TeamMember,
  welcome: string
): InvitationBootstrapRuntime {
  const principal = c.get('authenticatedUser') as { id?: string; email?: string } | undefined;
  if (!principal?.id || !principal.email || !member.invitationId)
    throw new TeamPolicyError('Authenticated invitation administrator required');
  const actorEmail = principal.email.trim().toLowerCase();
  const env = getRemoteEnv(c);
  const authorizeTarget: InvitationBootstrapRuntime['authorizeTarget'] = async (actor, scope) => {
    if (
      actor !== actorEmail ||
      scope.companyId !== team.companyId ||
      scope.teamId !== team.teamId ||
      !team.deviceIds.includes(scope.deviceId)
    )
      throw new TeamPolicyError('Invitation target denied');
    const current = await requestTeamPolicy<TeamPolicy>(env, team, {
      action: 'view',
      email: actorEmail,
    });
    if (
      !current.members.some(
        m => m.email === actorEmail && m.status === 'accepted' && m.role === 'team_admin'
      ) ||
      !current.members.some(
        m =>
          m.email === member.email &&
          m.invitationId === member.invitationId &&
          m.status !== 'revoked'
      )
    )
      throw new TeamPolicyError('Current approved invitation required');
    if (!(await isManagedDeviceViewerAuthorizedWithTeamAccess(env, scope.deviceId, actorEmail)))
      throw new TeamPolicyError('Invitation device denied');
  };
  const call = async (
    action: 'read' | 'prepare' | 'deliver',
    scope: Parameters<InvitationBootstrapRuntime['authorizeTarget']>[1],
    sessionId: string,
    deliveryAttempt?: string
  ) => {
    await authorizeTarget(actorEmail, scope);
    const origin = await resolveWorkspaceTunnelBaseUrl(
      c,
      null,
      principal.id!,
      scope.deviceId,
      'query',
      crypto.randomUUID(),
      actorEmail
    );
    if (typeof origin !== 'string')
      throw new TeamPolicyError('Invitation runtime unavailable', 409);
    const target = new URL(REMOTE_API_PREFIX + '/invitation-conversations', origin);
    target.searchParams.set('agentId', scope.agentId);
    target.searchParams.set('deviceId', scope.deviceId);
    const body = JSON.stringify({
      ...scope,
      action,
      sessionId,
      invitationId: member.invitationId,
      inviterEmail: member.invitedBy || actorEmail,
      inviterName: member.inviterName || actorEmail,
      welcome,
      ...(action === 'deliver'
        ? {
            deliveryAttempt,
            environment: env.ENVIRONMENT === 'development' ? 'development' : 'production',
          }
        : {}),
    });
    const original = new Request(c.req.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body,
    });
    const request = await createProxiedRequest(
      env,
      original,
      target.toString(),
      { id: principal.id, email: actorEmail, source: 'session' },
      scope.agentId,
      new TextEncoder().encode(body).buffer,
      { stripRemoteSessionHeader: true, invitationCapability }
    );
    let response: Response;
    try {
      response = await fetch(request);
    } catch (error) {
      if (action === 'deliver')
        return {
          delivery: {
            delivery: 'uncertain' as const,
            error:
              'Invitation device response was interrupted; reconcile delivery before retrying.',
          },
        };
      throw error;
    }
    if (action === 'deliver' && response.status >= 500)
      return {
        delivery: {
          delivery: 'uncertain' as const,
          error: 'Invitation device delivery response is unavailable; reconcile before retrying.',
        },
      };
    if (!response.ok) throw new TeamPolicyError('Invitation runtime readback unavailable', 409);
    try {
      return (await response.json()) as {
        conversation?: PersistedInvitationChat | null;
        delivery?: { delivery: 'sent' | 'failed' | 'uncertain'; error?: string };
      };
    } catch (error) {
      if (action === 'deliver')
        return {
          delivery: {
            delivery: 'uncertain' as const,
            error: 'Invitation device receipt is unreadable; reconcile delivery before retrying.',
          },
        };
      throw error;
    }
  };
  return {
    authorizeTarget,
    readPersistedChat: async (scope, sessionId) =>
      (await call('read', scope, sessionId)).conversation ?? null,
    deliverEmail: async (scope, sessionId, attempt) => {
      const result = await call('deliver', scope, sessionId, attempt);
      if (!result.delivery || !['sent', 'failed', 'uncertain'].includes(result.delivery.delivery))
        return {
          delivery: 'uncertain',
          error: 'Invitation device receipt is incomplete; reconcile before retrying.',
        };
      return result.delivery;
    },
    preparePersistedChat: async (scope, reservation) => {
      await call('prepare', scope, reservation.sessionId);
    },
    executeChat: async () => {
      throw new TeamPolicyError('Invitation persistence only', 409);
    },
  };
}
const createProxiedRequest = async (
  env: RemoteChatEnv,
  original: Request,
  targetUrl: string,
  user: AuthenticatedUser | null,
  _agentId: string | null,
  bodyBuffer: ArrayBuffer | null = null,
  options?: ProxiedRequestOptions & { invitationCapability?: symbol }
): Promise<Request> => {
  assertInvitationProxyTarget(targetUrl, options?.invitationCapability);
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
    stripRemoteSessionHeader || remoteSessionHeaderExplicitlyBlank
      ? removeCookiesByName(safeCookies, REMOTE_SESSION_COOKIE_NAMES)
      : safeCookies;
  if (
    originalUrl.pathname.startsWith('/employees/') ||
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
    // A loopback transport is not the client-visible host. Retain that host so
    // the runtime cannot mistake a hosted page for a direct local API request.
    headers.set(
      'x-forwarded-host',
      isLoopbackHostname(targetUrlObj.hostname) ? preservedForwardedHost : effectiveProxyHost
    );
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

  const isLoopbackProxyTarget = isLoopbackHostname(targetUrlObj.hostname);
  if (!isLoopbackProxyTarget)
    infoLog('[RemoteChatProxy] Proxied request auth context', {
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
    if (!isLoopbackProxyTarget)
      infoLog('[RemoteChatProxy] Signing remote worker identity request', {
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

  const deviceAliasOrigin = workerIdentityDeviceId
    ? buildDeterministicDeviceApiOrigin(workerIdentityDeviceId, env)
    : null;
  if (
    env.ENVIRONMENT !== 'production' &&
    deviceAliasOrigin &&
    targetUrlObj.origin === new URL(deviceAliasOrigin).origin
  ) {
    // Use the existing local alias worker; it resolves the requested device's
    // registered candidate transport and independently checks its identity.
    headers.set(AGLIT_PROXY_TARGET_HOST_HEADER, targetUrlObj.host);
    const transportUrl = new URL(
      `${targetUrlObj.pathname}${targetUrlObj.search}`,
      env.DEV_SUBDOMAIN_PROXY_UPSTREAM_ORIGIN?.trim() || 'http://127.0.0.1:8789'
    );
    return new Request(transportUrl.toString(), init);
  }
  return new Request(targetUrlObj.toString(), init);
};

const buildRemoteUserBootstrapHtml = (user: AuthenticatedUser | null, nonce: string): string => {
  if (!user?.accessToken) {
    return '';
  }
  const tokenMeta = `\n<meta name="aglit-remote-user-token" content="${escapeHtml(user.accessToken)}">`;
  const emailMeta = `\n<meta name="aglit-remote-user-email" content="${escapeHtml(user.email)}">`;
  const script =
    `\n<script nonce="${escapeHtml(nonce)}" id="aglit-remote-user-bootstrap">` +
    `window.__AGLIT_REMOTE_USER_TOKEN__ = ${safeJson(user.accessToken)};` +
    `window.__AGLIT_REMOTE_USER_EMAIL__ = ${safeJson(user.email)};` +
    `</script>`;
  return `${tokenMeta}${emailMeta}${script}`;
};

export const normalizeProxiedResponseHeaders = (source: Headers): Headers => {
  const headers = new Headers(source);
  const connectionTokens = (headers.get('connection') ?? '')
    .split(',')
    .map(value => value.trim().toLowerCase())
    .filter(Boolean);
  for (const header of [
    ...connectionTokens,
    'connection',
    'keep-alive',
    'proxy-authenticate',
    'proxy-authorization',
    'te',
    'trailer',
    'transfer-encoding',
    'upgrade',
  ]) {
    headers.delete(header);
  }
  return headers;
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
  // Local remote surfaces should use Vite so scoped /employees/... pages HMR like
  // the rest of the desktop UI. Mobile keeps same-origin proxied module URLs so
  // the WebView does not need to reach the raw Vite loopback host directly.
  const allowViteDev =
    isDev &&
    (isLocalDevHostname(url.hostname) ||
      isLocalDevRequest ||
      (env.ENVIRONMENT === 'development' && url.hostname === 'console.aglit.app'));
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
    useAbsoluteViteDevUrls: allowViteDev && shouldUseAbsoluteViteDevUrls(url.hostname, clientHint),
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
        normalizedRequestHostname.endsWith('.aglit.test') ||
        normalizedRequestHostname.endsWith('.aglit.app') ||
        normalizedRequestHostname.endsWith('.localhost')));
  const localPublicApiHostname = isLoopbackHostname(normalizedRequestHostname)
    ? normalizedRequestHostname
    : 'localhost';
  const apiBaseUrl = isDev
    ? resolveDevelopmentRemoteApiBaseUrl(
        normalizedRequestHostname,
        getLocalPublicApiOrigin(localPublicApiHostname),
        apiPath
      )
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
      : await loadAuthorizedWorkspaceBootstrapDevice(c, workspaceId);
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
          workspaceId,
          authorizedWorkspaceDeviceIds(c, workspaceId)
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
  const activeSessionId = url.searchParams.get('sessionId');
  const agentData: null = null;
  const chatConfig: { activeSessionId: string } | null = activeSessionId
    ? { activeSessionId }
    : null;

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

  const headInjection =
    `${surfaceMetaTag}\n${agentMetaTag}\n${deviceMetaTag}\n${bootstrapStyle}\n${bootstrapScript}` +
    buildRemoteUserBootstrapHtml(authenticatedUser, nonce);
  const html = await transformRemoteHtml(baseHtml, {
    basePrefix: basePath,
    headHtml: headInjection,
    title: workspaceDocumentTitle,
    faviconHref: '/favicon.png',
    nonce,
  });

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
    requestHostname !== 'console.aglit.ai' && requestHostname.endsWith('.aglit.ai')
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

/** Authenticated employee task/file operations never enter user bootstrap or fallback. */
const proxyEmployeeRequest = async (
  c: HonoRequestContext,
  request: AuthenticatedEmployeeRequest
): Promise<Response> => {
  const env = getRemoteEnv(c);
  const registeredOrigin = await resolveRegisteredDeviceTunnelOrigin(request.targetDeviceId, env);
  const origin =
    registeredOrigin || resolveDeviceTunnelOrigin({ deviceId: request.targetDeviceId }, env).origin;
  if (!origin) return c.json({ error: 'Employee transport unavailable' }, 503);
  const pathname = new URL(c.req.url).pathname;
  const file = request.kind === 'file';
  const headers = new Headers({
    'content-type': file ? 'application/octet-stream' : 'application/json',
    'cache-control': 'no-store',
  });
  if (file && request.byteCount !== undefined)
    headers.set('content-length', String(request.byteCount));
  // Only signed metadata crosses the gateway. No caller cookies, user identity,
  // remote session, internal target, or worker-proof headers are inherited.
  for (const name of [
    'x-aglit-device-id',
    'x-aglit-request-timestamp',
    'x-aglit-request-nonce',
    'x-aglit-signed-path',
    'x-aglit-body-sha256',
    'x-aglit-signature-version',
    'x-aglit-signature-algorithm',
    'x-aglit-request-signature',
    'x-aglit-employee-file-manifest',
  ]) {
    const value = c.req.header(name);
    if (value) headers.set(name, value);
  }
  const timestamp = String(Date.now()),
    nonce = crypto.randomUUID();
  const bodyHash = await sha256Base64url(serializeTunnelRequestBody(request.rawBody));
  const payload = buildRemoteWorkerIdentityPayload({
    method: file ? 'PUT' : 'POST',
    path: pathname,
    email: '',
    userId: '',
    authMode: 'employee-delegation',
    timestamp,
    nonce,
    bodyHash,
  });
  let transportStage: 'worker-identity' | 'request' | 'fetch' | 'response' = 'worker-identity';
  let selectedTransportOrigin: string | null = null;
  try {
    const signature = await crypto.subtle.sign(
      { name: 'RSASSA-PKCS1-v1_5' },
      await importRemoteWorkerIdentityPrivateKey(env),
      new TextEncoder().encode(payload)
    );
    headers.set('x-aglit-worker-identity-version', REMOTE_WORKER_IDENTITY_VERSION);
    headers.set('x-aglit-worker-identity-algorithm', REMOTE_WORKER_IDENTITY_ALGORITHM);
    headers.set('x-aglit-worker-identity-timestamp', timestamp);
    headers.set('x-aglit-worker-identity-nonce', nonce);
    headers.set('x-aglit-worker-identity-path', pathname);
    headers.set(
      'x-aglit-worker-identity-signature',
      btoa(String.fromCharCode(...new Uint8Array(signature)))
    );
    transportStage = 'request';
    const init = {
      method: file ? 'PUT' : 'POST',
      headers,
      body: file ? c.req.raw.body : request.rawBody,
      redirect: 'manual' as const,
      signal: c.req.raw.signal,
      ...(file ? { duplex: 'half' as const } : {}),
    };
    // No transport retries: the manager recovers the known task after ambiguity.
    let transportOrigin = origin;
    // The authenticated public worker can dispatch through an internal service
    // URL, so incoming host detection does not identify the configured alias
    // transport. Match the same environment used by the canonical alias builder.
    if (env.ENVIRONMENT !== 'production' && !registeredOrigin) {
      headers.set(AGLIT_PROXY_TARGET_HOST_HEADER, new URL(origin).host);
      transportOrigin = env.DEV_SUBDOMAIN_PROXY_UPSTREAM_ORIGIN?.trim() || 'http://127.0.0.1:8789';
    }
    selectedTransportOrigin = transportOrigin;
    const upstreamRequest = new Request(`${transportOrigin}${pathname}`, init);
    transportStage = 'fetch';
    const result = await fetch(upstreamRequest);
    transportStage = 'response';
    const resultHeaders = new Headers({ 'cache-control': 'no-store' });
    const contentType = result.headers.get('content-type');
    if (contentType) resultHeaders.set('content-type', contentType);
    return new Response(result.body, { status: result.status, headers: resultHeaders });
  } catch (error) {
    console.warn('[RemoteChatProxy] Employee transport failed', {
      stage: transportStage,
      targetDeviceId: request.targetDeviceId,
      origin: selectedTransportOrigin,
      localSurface: isLocalDevRemoteSurfaceRequest(c.req.raw, env),
      requestAborted: c.req.raw.signal.aborted,
      errorName: error instanceof Error ? error.name : 'UnknownError',
    });
    return c.json({ error: 'Employee execution transport unavailable' }, 503);
  }
};

const handleChatRequest = async (c: HonoRequestContext) => {
  const employee = c.get('employeeDelegation') as AuthenticatedEmployeeRequest | undefined;
  if (employee) return proxyEmployeeRequest(c, employee);
  const nonce = generateNonce();
  const url = new URL(c.req.url);
  const env = getRemoteEnv(c);
  const requestHostname = url.hostname.trim().toLowerCase();
  const isLocalDevRequestHost = isLocalDevRemoteSurfaceRequest(c.req.raw, env);
  const resolvedVanitySubdomain =
    readInternalResolutionHeader(c, 'x-aglit-vanity-subdomain') ||
    (requestHostname !== 'console.aglit.ai' && requestHostname.endsWith('.aglit.ai')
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
    (isBrowserHostedAppHostname(requestHostname) ||
      (env.ENVIRONMENT === 'development' && isLocalDevHostname(requestHostname))) &&
    earlyNormalizedPathname === '/';
  const isPrimaryAppUnscopedRemoteAccessPageRequest =
    requestHostname === 'console.aglit.ai' &&
    (earlyNormalizedPathname === '/' ||
      earlyNormalizedPathname === REMOTE_ACCESS_PAGE_PREFIX ||
      earlyNormalizedPathname === `${REMOTE_ACCESS_PAGE_PREFIX}/`);
  const isExplicitPrimaryAppLoginRequest =
    isPrimaryAppUnscopedRemoteAccessPageRequest && url.searchParams.get('login') === '1';
  // Authentication is owned by the app root. /remote-access is the worker-owned
  // remote surface and intentionally hard-redirects there; using it as the login
  // destination leaves the app router on an empty remote-route fallback.
  const primaryAppLoginUrl = `${getAppBaseUrl(env).replace(/\/$/, '')}/?login=1`;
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
    earlyNormalizedPathname.startsWith('/employees/assets/') ||
    earlyNormalizedPathname.startsWith('/employees/icons/')
  ) {
    const scopePrefix =
      earlyNormalizedPathname.startsWith('/employees/assets/') ||
      earlyNormalizedPathname.startsWith('/employees/icons/')
        ? '/employees'
        : REMOTE_ACCESS_PAGE_PREFIX;
    const restrictToAssetsDirectory =
      earlyNormalizedPathname.startsWith(`${REMOTE_ACCESS_PAGE_PREFIX}/assets/`) ||
      earlyNormalizedPathname.startsWith('/employees/assets/');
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
  if (
    requestHostname === 'console.aglit.ai' &&
    !buildVanityPublicLoginHintPayload(resolvedVanitySubdomain) &&
    (earlyNormalizedPathname === REMOTE_ACCESS_PAGE_PREFIX ||
      earlyNormalizedPathname === `${REMOTE_ACCESS_PAGE_PREFIX}/`) &&
    SAFE_HTTP_METHODS.has(c.req.method.toUpperCase())
  ) {
    const redirectUrl = new URL(url.toString());
    redirectUrl.pathname = '/';
    return Response.redirect(redirectUrl.toString(), 302);
  }
  if (canonicalPathname === REMOTE_ACCESS_LEGACY_CHAT_AUTH_PATH) {
    return c.json(
      {
        error: 'route_gone',
        message: 'Use /remote-access/api/auth for remote access authentication.',
      },
      410
    );
  }
  if (
    !isPrimaryAppRootRequest &&
    canonicalPathname !== rawPathname &&
    SAFE_HTTP_METHODS.has(c.req.method.toUpperCase())
  ) {
    const redirectUrl = new URL(url.toString());
    redirectUrl.pathname = canonicalPathname;
    return Response.redirect(redirectUrl.toString(), 302);
  }
  const isAuthRequest = canonicalPathname === REMOTE_ACCESS_AUTH_PATH;
  const pageEntryMatch = matchRemoteBrowserRoute(canonicalPathname);

  url.pathname = canonicalPathname;

  const allowViteDev =
    isLocalDevHostname(url.hostname) ||
    (env.ENVIRONMENT === 'development' && url.hostname === 'console.aglit.app');

  const agentIdFromQuery = url.searchParams.get('agentId')?.trim() || null;
  const cookieHeader = c.req.header('cookie') ?? c.req.header('Cookie');
  const deviceIdFromCookie = isExplicitPrimaryAppLoginRequest
    ? null : parseCookieValue(cookieHeader, DEVICE_ID_COOKIE)?.trim() || null;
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
    (pageEntryMatch?.params as { employeeId?: string } | undefined)?.employeeId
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
    !url.pathname.startsWith('/employees/') &&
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
  if (normalizedPathname.startsWith('/employees/assets/')) {
    const devicePageAssetResponse = await tryServeScopedAssetRequest(
      env,
      '/employees',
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
  if (normalizedPathname.startsWith('/employees/icons/')) {
    const devicePageIconResponse = await tryServeScopedAssetRequest(
      env,
      '/employees',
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

  const isPageEntryRequest =
    SAFE_HTTP_METHODS.has(c.req.method.toUpperCase()) &&
    (url.pathname === REMOTE_ACCESS_PAGE_PREFIX ||
      url.pathname === `${REMOTE_ACCESS_PAGE_PREFIX}/` ||
      Boolean(pageEntryMatch));
  const vanitySubdomain =
    resolvedVanitySubdomain ||
    (requestHostname !== 'console.aglit.ai' &&
    (requestHostname.endsWith('.aglit.ai') || requestHostname.endsWith('.localhost'))
      ? requestHostname.split('.')[0] || null
      : null);
  const requestedWorkspaceId =
    requestedWorkspaceIdFromPageEntry ||
    trimOptionalString(url.searchParams.get('workspaceId')) ||
    resolvedWorkspaceIdFromHeader ||
    // Canonical employee URLs intentionally omit workspace metadata. Resolve the
    // employee's single registered workspace before building its authenticated
    // bootstrap; otherwise fresh viewers never receive a desktop owner.
    (requestedDeviceId
      ? trimOptionalString(
          MANAGED_DEVICE_REGISTRY_BY_ID.get(requestedDeviceId)?.workspaces?.[0]?.workspaceId
        )
      : null) ||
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
    return respondWithLoginHandoff(c, primaryAppLoginUrl, nonce);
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
        actions: [{ label: 'Sign in', href: primaryAppLoginUrl, primary: true }],
      },
      nonce
    );
  }
  if (
    !authenticatedUser &&
    requestHostname === 'console.aglit.ai' &&
    isPageEntryRequest &&
    !hasVanityPublicLoginHint &&
    !hasScopedAccessContext &&
    !isExplicitPrimaryAppLoginRequest &&
    // Local console.aglit.app is presented to the worker as the production route host.
    // Keep that dev surface on the app shell instead of sending the browser to the marketing site.
    !isLocalDevRequestHost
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
        actions: [{ label: 'Sign in', href: primaryAppLoginUrl, primary: true }],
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
          requestHostname !== 'console.aglit.ai' && requestHostname.endsWith('.aglit.ai')
            ? url.origin.replace(/\/$/, '')
            : null,
        requestOrigin: url.origin,
      }),
      requestedWorkspaceId,
      requestedDeviceId,
      {
        absoluteBrandingOrigin:
          requestHostname !== 'console.aglit.ai' && requestHostname.endsWith('.aglit.ai')
            ? url.origin.replace(/\/$/, '')
            : null,
        vanitySubdomain,
      }
    );
    const scopedDeviceRecord = authenticatedUser
      ? requestedDeviceId
        ? await loadGlobalDeviceRegistrationByDeviceId(getRemoteEnv(c), requestedDeviceId)
        : await loadAuthorizedWorkspaceBootstrapDevice(c, requestedWorkspaceId)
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
    const normalizedForwardedPath = forwardedPath.split('?')[0] ?? forwardedPath;
    // Only the auth/bootstrap contract may describe an unavailable tunnel. Returning
    // fabricated 200 responses for agents, workspaces, chats, active sessions, or resources
    // turns a transport failure into authoritative empty product state. On a concrete chat URL
    // that can remount the home/new-chat shell even though routing never changed.
    if (!hasScopedAccessContext || normalizedForwardedPath !== REMOTE_ACCESS_AUTH_PATH) {
      return null;
    }

    const publishedWorkspaceAccess = asRecord(await loadPublishedWorkspaceAccessPayload());
    const fallbackWorkspaceId =
      trimOptionalString(publishedWorkspaceAccess?.workspaceId) ?? requestedWorkspaceId;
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
            recoveryWorkspaceId,
            authorizedWorkspaceDeviceIds(c, recoveryWorkspaceId)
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
      const fallbackAuth = buildAuthorizedWorkspaceBootstrapAuthFallback(c, {
        hasRemoteSession,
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

    return null;
  };
  const canUseWorkspaceTunnelFallback = (forwardedPath: string): boolean => {
    if (!hasScopedAccessContext) {
      return false;
    }
    const normalizedForwardedPath = forwardedPath.split('?')[0] ?? forwardedPath;
    return normalizedForwardedPath === REMOTE_ACCESS_AUTH_PATH;
  };

  const forwardedSearchParams = new URLSearchParams(url.searchParams);
  const forwardedSearchSuffix = forwardedSearchParams.toString();
  const forwardedSearch = forwardedSearchSuffix ? `?${forwardedSearchSuffix}` : '';

  const userService = c.get('userService') as UserInformationService;
  let user: { id: string; email: string } | null = null;
  if (proxiedAuthenticatedUser) {
    infoLog('[RemoteChatProxy] Identity context', {
      actorEmail: authenticatedUser?.actorEmail ?? authenticatedUser?.email ?? null,
      forwardedEmail: proxiedAuthenticatedUser.email,
    });

    const registeredUserId = getRegisteredAuthenticatedUserId(proxiedAuthenticatedUser);
    if (registeredUserId) {
      // Session/OAuth already proved this internal user id. Do not spend EMAIL_TO_USER_ID
      // + USER_REGISTRY reads on every proxied poll for the same identity.
      user = { id: registeredUserId, email: proxiedAuthenticatedUser.email };
    } else {
      const loaded = await userService.getUserByEmail(proxiedAuthenticatedUser.email);
      user = loaded ? { id: loaded.id, email: loaded.email } : null;
    }
    if (!user) {
      // Authentication may identify only an existing registered user. Creating an account in a
      // scoped proxy handler would turn a routing request into an authorization-side mutation and
      // makes local/prod behavior diverge. Account creation belongs to the public auth flow.
      return respondWithError(
        c,
        {
          status: 404,
          code: 'user_not_found',
          title: 'User not found',
          message: 'We could not find an Aglit account for this Google email.',
          hint: 'Sign in with the same Google account you used in the desktop app.',
          actions: [{ label: 'Switch account', href: 'https://console.aglit.ai/', primary: true }],
        },
        nonce
      );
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
        const headers = normalizeProxiedResponseHeaders(response.headers);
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
      const isPendingRuntimeTwoFactorChallenge = Boolean(
        isRecord(parsed) &&
        parsed.authenticated === false &&
        parsed.requiresTwoFactor === true &&
        isRecord(parsed.challenge)
      );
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
            ...alignResolvedEmployeeAuthContext(enriched, scopedPublishedWorkspaceAccess, requestedWorkspaceId ?? ''),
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
        const fallbackAuth = buildAuthorizedWorkspaceBootstrapAuthFallback(c, {
          hasRemoteSession,
          signedInEmail: proxiedAuthenticatedUser?.email ?? authenticatedUser?.email ?? null,
          remoteAccessAllowedEmailPatterns:
            scopedPublishedWorkspaceAccess?.remoteAccessAllowedEmailPatterns,
        });
        enriched = {
          ...enriched,
          // A signed-in public account and a verified remote runtime session are
          // distinct boundaries. Preserve a device-issued 2FA challenge instead of
          // rewriting it into an email-login response merely because the runtime has
          // not authenticated yet.
          authenticated: isPendingRuntimeTwoFactorChallenge ? false : fallbackAuth.authenticated,
          requiresApiKey: fallbackAuth.requiresApiKey,
          requiresEmail: isPendingRuntimeTwoFactorChallenge ? false : fallbackAuth.requiresEmail,
          authMode: fallbackAuth.authMode,
          ...(!isPendingRuntimeTwoFactorChallenge && fallbackAuth.requiresEmail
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
      const headers = normalizeProxiedResponseHeaders(response.headers);
      normalizeRemoteSessionResponseCookies(headers, c.req.url);
      if (shouldStripCrossDeviceRemoteSession) {
        clearRemoteSessionCookies(headers, c.req.url);
      }
      const authenticatedEmail =
        !shouldStripLoginMetadata && isRecord(enriched)
          ? normalizeEmailAddress(enriched.authenticatedEmail)
          : null;
      if (authenticatedEmail && isRecord(enriched)) {
        // Device bootstrap must not create or rotate the public login. The
        // consolidated boundary already authenticated this request; reuse its
        // session when present and leave the host session/CSRF cookie pair alone.
        if (
          authenticatedUser?.sessionId &&
          normalizeEmailAddress(authenticatedUser.email) === authenticatedEmail
        ) {
          enriched = { ...enriched, authSessionId: authenticatedUser.sessionId };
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
    if (shouldRetryAuthProxyFailure(response.status, bodyText)) {
      return respondWithError(
        c,
        {
          status: 502,
          code: 'tunnel_unreachable',
          title: 'Connecting to desktop agent…',
          message: getWorkspaceTunnelUnreachableMessage(requestedDeviceId),
          hint: getWorkspaceTunnelUnreachableHint(requestedDeviceId),
          actions: [{ label: 'Retry', href: c.req.url, primary: true }],
        },
        nonce
      );
    }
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
        ? await listAvailablePublishedWorkspaceDevices(env, requestedWorkspaceId, authorizedWorkspaceDeviceIds(c, requestedWorkspaceId))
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

    const fallbackAuth = buildAuthorizedWorkspaceBootstrapAuthFallback(c, {
      hasRemoteSession,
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
        const result = await requestEmailLoginChallengeCode(env, requestedEmail, clientIp);
        const response = buildScopedAuthFallbackResponse(200, result);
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
        await verifyEmailLoginChallengeCode(env, requestedEmail, requestedVerifyCode, clientIp);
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
      const sanitizedBootstrapPayload = c.get('remoteViewerScopeAuthorized') === true && fallbackAuth.authenticated
        ? bootstrapPayload : stripLoginDeviceMetadata(bootstrapPayload);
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
      if (isScopedChatAuthRoute) {
        applyEmployeeAuthAgent(target, requestedWorkspaceId);
      }
      return target.toString();
    };
    const orderedDevices =
      hasScopedAccessContext && !user
        ? orderDevicesByHealthAndRecency(enabledDevices)
        : orderDevicesForFallback(enabledDevices);
    // Keep an unscoped auth request on its initially selected desktop. A failed
    // desktop must not silently move the session to another employee's device.
    let devicesToTry = orderedDevices.slice(0, 1);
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
        // The consolidated email-login verifier above is the only authority for codes. Do not
        // re-read or compare challenge records here; a second verifier can drift on hashing,
        // attempt limits, expiry, and deletion semantics.
        if (!scopedEmailCodeVerified) {
          return buildScopedAuthFallbackResponse(401, {
            authenticated: false,
            error: 'Unauthorized',
            message: 'Invalid or expired verification code.',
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
          const tunnelOrigin = resolveAuthProxyTunnelOrigin(device, env, c.req.raw);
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
      const tunnelOrigin = resolveAuthProxyTunnelOrigin(device, env, c.req.raw);
      if (!tunnelOrigin) {
        continue;
      }
      infoLog('[RemoteChatProxy] Auth proxy tunnel origin', {
        deviceId: device.deviceId,
        tunnelOrigin,
        localDev: isLocalDevRemoteSurfaceRequest(c.req.raw, env),
      });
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
          const failureBody = await response
            .clone()
            .text()
            .catch(() => '');
          if (!shouldRetryAuthProxyFailure(response.status, failureBody)) {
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

    if (hasScopedAccessContext && isAuthRequest) {
      const workspaceTunnelFallback = await buildWorkspaceTunnelFallbackResponse(
        forwardedPath,
        502
      );
      if (workspaceTunnelFallback) {
        return workspaceTunnelFallback;
      }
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

  // The local public worker already owns the authenticated and signed boundary.
  // Keep its exact configured development device on the explicit loopback transport;
  // a nested fetch to the local HTTPS alias re-enters Wrangler and can fail before the
  // healthy packaged runtime is reached.
  const localDevRemoteProxyBaseUrl =
    isRemoteRuntimeApiPath(url.pathname) && requestedDeviceId
      ? getLocalDevRemoteAccessOriginForDevice(requestedDeviceId, env, c.req.raw)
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
  if (!localDevRemoteProxyBaseUrl)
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
      setAgentCookie: setAgentContextCookie,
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

    // WebSocket upgrades use the same signed identity and registered-device transport as HTTP.
    // A model token alone cannot authenticate the desktop publisher presence channel.
    try {
      const proxyRequest = await createProxiedRequest(
        env,
        c.req.raw,
        targetUrl,
        proxiedAuthenticatedUser,
        agentId,
        null,
        {
          stripRemoteSessionHeader: shouldStripCrossDeviceRemoteSession,
          workerIdentity: {
            email: proxiedAuthenticatedUser?.email ?? authenticatedUser?.email ?? null,
            userId: authenticatedUser?.id ?? null,
            deviceId: requestedDeviceId,
            authMode: 'email',
          },
        }
      );
      infoLog(
        '[RemoteChatProxy] Attempting signed WebSocket proxy to:',
        urlForLog(proxyRequest.url)
      );
      const upstreamResponse = await fetch(proxyRequest);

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
    // Local desktop HMR briefly closes the loopback origin. Retrying every open mini-chat inside
    // Wrangler amplifies that normal gap into a CPU/log storm. Fail one request quickly and let
    // the browser's existing retry reconnect after the single desktop runtime is listening again.
    const allowTunnelRefreshRetry = !tunnelRefreshAttempted && !localDevRemoteProxyBaseUrl;
    const proxyAgentOrigin = currentAgentBaseUrl.replace(/\/$/, '');
    const upstreamForwardedPath = resolveUpstreamForwardedPath(forwardedPath);
    const target = new URL(`${proxyAgentOrigin}${upstreamForwardedPath}${forwardedSearch}`);
    const targetUrl = target.toString();
    if (!localDevRemoteProxyBaseUrl)
      infoLog('[RemoteChatProxy] Forwarding to agent URL', {
        targetUrl: urlForLog(targetUrl),
        forwardedPath,
        originalPath: url.pathname,
        queryKeys: Array.from(target.searchParams.keys()),
      });
    if (!localDevRemoteProxyBaseUrl)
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
          : isLongLivedRemoteChatProxyRequest(forwardedPath, acceptHeader)
            ? REMOTE_CHAT_PROXY_LONG_POLL_TIMEOUT_MS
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
          if (!localDevRemoteProxyBaseUrl)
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
          if (!localDevRemoteProxyBaseUrl)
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

      const retryDelays = localDevRemoteProxyBaseUrl
        ? []
        : allowSignedTransportRetry
          ? REMOTE_PROXY_IDEMPOTENT_RETRY_DELAYS_MS
          : [0];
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
        const headers = normalizeProxiedResponseHeaders(response.headers);
        if (currentAgentBaseUrl) {
          headers.set('x-aglit-proxied-origin', currentAgentBaseUrl);
        }
        setAgentContextCookie(headers, agentId, hasDevOrigins(parseAllowedOrigins(env)));
        return new Response(null, { status: 304, headers });
      }

      // Manual tunnel fetches retain redirects. Preserve their Location through the
      // normal response/security path instead of rendering a redirect body as an error.
      const isUpstreamRedirect =
        [301, 302, 303, 307, 308].includes(response.status) && response.headers.has('location');
      if (!response.ok && !isUpstreamRedirect) {
        const bodyText = await response.text().catch(() => '');
        const normalizedBody = bodyText.toLowerCase();
        const isApiProxyRequest = isRemoteRuntimeApiPath(forwardedPath);
        const isAgentNotFound =
          normalizedBody.includes('agent not found') ||
          normalizedBody.includes('code":"agent_not_found"') ||
          normalizedBody.includes('code":"aglit_agent_not_found"');
        warnRepeatedUpstreamFailure(getRemoteEnv(c), '[RemoteChatProxy] Upstream returned error', {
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
          const passthroughHeaders = normalizeProxiedResponseHeaders(response.headers);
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
              hint: 'Your session may have expired. Sign in on console.aglit.ai and reload this page.',
              actions: [
                { label: 'Sign in', href: 'https://console.aglit.ai/', primary: true },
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
            actions: [{ label: 'Retry', href: `${url.pathname}${url.search}`, primary: true }],
          },
          nonce
        );
      }

      const mutableHeaders = normalizeProxiedResponseHeaders(response.headers);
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
        // In dev mode, use relative URLs so Vite proxy can forward requests.
        // This avoids CORS issues when the page is served via Vite.
        const devOriginsForHtml = parseAllowedOrigins(env);
        const isDevForHtml = hasDevOrigins(devOriginsForHtml);
        // Use relative path in dev mode, absolute URL in production
        const proxiedApiBase = isDevForHtml ? apiPrefix : `${url.origin}${apiPrefix}`;
        const isVanityWorkspaceHtml =
          hasScopedAccessContext &&
          url.hostname.trim().toLowerCase() !== 'console.aglit.ai' &&
          url.hostname.trim().toLowerCase().endsWith('.aglit.ai');
        const vanityWorkspaceHtmlBootstrap = resolveBuiltinPublicWorkspaceBootstrap({
          workspaceId: trimOptionalString(publishedWorkspaceAccessPayload?.workspaceId),
          vanitySubdomain: isVanityWorkspaceHtml ? url.hostname.trim().split('.')[0] : null,
          requestOrigin: url.origin,
        });
        const isDemoWorkspaceHtml = vanityWorkspaceHtmlBootstrap.isDemoComputer === true;
        let vanityTitle: string | null = null;
        if (isVanityWorkspaceHtml) {
          vanityTitle = firstMeaningfulLabel(
            trimOptionalString(publishedWorkspaceAccessPayload?.displayName),
            trimOptionalString(publishedWorkspaceAccessPayload?.companyName),
            trimOptionalString(publishedWorkspaceAccessPayload?.organizationName),
            trimOptionalString(publishedWorkspaceAccessPayload?.teamName),
            trimOptionalString(publishedWorkspaceAccessPayload?.slug)
          );
        }
        const runtimeBootstrapHtml = `<script nonce="${escapeHtml(nonce)}">window.__API_BASE_URL__=${safeJson(proxiedApiBase)};window.__REMOTE_CHAT_API_BASE_PATH__=${safeJson(apiPrefix)};</script>`;
        const demoStyleHtml = isDemoWorkspaceHtml
          ? '<style id="aglit-vanity-demo-overrides">.pointer-events-none.fixed.right-4.top-4.z-40.hidden.justify-end.sm\\:flex{display:none!important;pointer-events:none!important;}</style>'
          : '';
        const finalizedHtml = await transformRemoteHtml(html, {
          basePrefix: REMOTE_ACCESS_PAGE_PREFIX,
          headHtml:
            runtimeBootstrapHtml +
            demoStyleHtml +
            buildRemoteUserBootstrapHtml(authenticatedUser, nonce),
          title: vanityTitle ? `${vanityTitle} Workspace` : null,
          faviconHref: isVanityWorkspaceHtml ? '/favicon.png' : null,
          nonce,
        });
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
        mutableHeaders.set('x-accel-buffering', 'no');
        mutableHeaders.delete('content-length');
        mutableHeaders.set('content-type', 'text/event-stream');
        mutableHeaders.set('content-encoding', 'identity');

        if (responseBody) {
          const reader = responseBody.getReader();
          let cancelled = false;
          let settled = false;
          responseBody = new ReadableStream<Uint8Array>({
            start(controller) {
              const close = () => {
                if (settled) return;
                settled = true;
                try {
                  controller.close();
                } catch {
                  // The browser may cancel between read completion and close.
                }
              };
              const pump = async () => {
                while (!cancelled) {
                  try {
                    const { value, done } = await reader.read();
                    if (done) {
                      close();
                      return;
                    }
                    if (value) controller.enqueue(value);
                  } catch (error) {
                    if (!cancelled && (error as { name?: unknown })?.name !== 'AbortError') {
                      console.warn('[RemoteChatProxy] SSE upstream closed unexpectedly', error);
                    }
                    close();
                    return;
                  }
                }
                close();
              };
              void pump();
            },
            async cancel(reason) {
              cancelled = true;
              settled = true;
              try {
                await reader.cancel(reason);
              } catch {
                // Browser disconnects are normal SSE lifecycle, including during worker reload.
              }
              try {
                reader.releaseLock();
              } catch {
                // Ignore a reader that was already released by the runtime.
              }
            },
          });
        }
      }

      const allowedOriginsForCookie = parseAllowedOrigins(env);
      if (
        /\/session-assets\/sessions\/[^/]+\/.+\/(?:frame-[^/]+|[^/]+-[0-9]{10,}-[^/]+)\.(?:png|jpe?g|webp|gif|avif)$/i.test(
          url.pathname
        )
      ) {
        // Captured frames have unique names and never mutate. Let the browser reuse
        // them when React renders the same frame in multiple previews or rerenders.
        mutableHeaders.set('cache-control', 'private, max-age=31536000, immutable');
      }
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

const remoteDesktopRealtimeHandlers = createRemoteDesktopRealtimeHandlers({
  applyCorsHeaders,
  applySecurityHeaders,
  asRecord,
  authorizeUserDeviceAccess: async (c, userId, deviceId, viewerEmail) => {
    const resolution = await resolveTunnelRegistrationForRequestedDevice(
      c,
      userId,
      deviceId,
      viewerEmail
    );
    return Boolean(resolution.tunnelInfo && findDeviceById(resolution.tunnelInfo, deviceId));
  },
  createProxiedRequest,
  generateNonce,
  getRegisteredAuthenticatedUserId,
  getRemoteEnv,
  managedDeviceRegistryById: MANAGED_DEVICE_REGISTRY_BY_ID,
  parseAllowedOrigins,
  resolveAuthenticatedUser,
  resolveWorkspaceTunnelBaseUrl,
  trimOptionalString,
});

export function registerRemoteAccessWorkerApp<E extends Env>(
  targetApp: Hono<E>,
  options: { standalone?: boolean } = {}
) {
  const standalone = options.standalone ?? false;
  const scopedServiceMiddleware = createScopedServiceMiddleware();
  // Hono's route-builder type is invariant in the parent app environment. The
  // registrar only uses the common routing surface; request bindings are read
  // by the handlers from their validated RemoteChatEnv contract.
  const routeApp = targetApp as unknown as Hono;

  const registerScopedMiddleware = (pattern: string) => {
    routeApp.use(pattern, scopedServiceMiddleware);
  };

  if (standalone) {
    routeApp.use('*', scopedServiceMiddleware);
  } else {
    const scopedPatterns = [...REMOTE_ACCESS_PROXY_ROUTE_PATTERNS];
    scopedPatterns.push(...SESSION_SYNC_PATHS);
    scopedPatterns.forEach(registerScopedMiddleware);
  }

  for (const path of SESSION_SYNC_PATHS) {
    routeApp.options(path, handleSessionSyncOptions);
    routeApp.post(path, handleSessionSync);
  }

  // CORS preflight handlers for remote-access API routes (must be registered before .all())
  for (const routePattern of REMOTE_ACCESS_PROXY_ROUTE_PATTERNS) {
    routeApp.options(routePattern, handleRemoteAccessOptions);
  }

  routeApp.get(WORKSPACE_BRANDING_LOGO_PATH, handleWorkspaceBrandingLogoRequest);
  routeApp.get('/remote-access/api/workspace-branding/logo', handleWorkspaceBrandingLogoRequest);
  registerRemoteDesktopRealtimeRoutes(routeApp, remoteDesktopRealtimeHandlers);
  for (const routePattern of REMOTE_ACCESS_PROXY_ROUTE_PATTERNS) {
    routeApp.all(routePattern, handleChatRequest);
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
  routeApp.get('/@vite/*', viteProxyHandler);
  routeApp.get('/@fs/*', viteProxyHandler);
  routeApp.get('/@react-refresh', viteProxyHandler);
  routeApp.get('/@vite-plugin-checker-runtime', viteProxyHandler);
  routeApp.get('/src/*', viteProxyHandler);
  routeApp.get('/node_modules/*', viteProxyHandler);
  routeApp.get('/models/*', viteProxyHandler);

  if (standalone) {
    routeApp.get('/health', c => {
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

    routeApp.onError((err, c) => {
      if (err instanceof RemoteAuthenticationUnavailableError)
        return remoteAuthenticationUnavailableResponse();
      if (err instanceof HTTPException) {
        return c.json({ error: err.message, status: err.status }, err.status);
      }
      console.error('[RemoteChatProxy] Unhandled error:', err);
      return c.json({ error: 'Internal Server Error' }, 500);
    });

    routeApp.notFound(c =>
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

registerRemoteAccessWorkerApp(app, { standalone: true });
