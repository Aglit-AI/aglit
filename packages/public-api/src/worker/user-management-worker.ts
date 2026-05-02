/**
 * Public API - Cloudflare Worker for User Management Service
 *
 * This worker handles CRUD operations for user data using Cloudflare KV storage.
 * Built with Hono for optimal Cloudflare Workers performance.
 */

import {
  CreateUserWithOAuthRequest,
  CreateUserWithOAuthResponse,
  type PhysicalDeviceWorkspaceRoutingTarget,
  type WorkspaceGuestImage,
  type WorkspaceHostRegistration,
  type WorkspaceRecord,
  type WorkspaceResourceSpec,
  EnterpriseSeatRecord,
  PublishableAgentInfo,
  PushNotificationPayload,
  RegisteredPushDevice,
  SubdomainRegistration,
  UpdateUserRequest,
  User,
  validateAgentInfo,
  validateToolName,
} from '@aglit-ai/types';
import { createPublicApiClient } from '@aglit-ai/public-api-client';
import { unzipSync, zipSync } from 'fflate';
import type { Context } from 'hono';
import { Hono } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { SubscriptionService } from '../core/services/subscription-service';
import { UserInformationService } from '../core/services/user-information-service';
import { FetchWorkspaceHostAgentClient } from '../core/services/host-agent-client';
import { KvWorkspaceOrchestratorStore } from '../core/services/kv-workspace-orchestrator-store';
import { WorkspaceHostRegistryService } from '../core/services/workspace-host-registry-service';
import { WorkspaceOrchestratorService } from '../core/services/workspace-orchestrator-service';
import { AuthorizationService } from '../services/authorization-service';
import {
  getEmailDomain,
  hasAglitInternalAdminAccess,
  hasAglitScopeAdminAccess,
  hasAglitScopeReadAccess,
  normalizeAglitScopeDescriptor,
  normalizeCompanyDomain,
  normalizeCompanyScopeDescriptor,
  resolveApprovalRoleForScope,
  resolveRequiredApprovalRole,
  resolveRequiredAglitAdminRole,
  type AuthenticatedScopeUser,
  type MemberRole,
  type ScopeMembershipRecord,
} from '../services/company-scope-access-service';
import type { DatadogMetricInput, DatadogMetricsEnv } from '../core/datadog-metrics';
import { sendDatadogMetrics } from '../core/datadog-metrics';
import type { DatadogLogsEnv } from '../core/datadog-logs';
import { sendDatadogLogs } from '../core/datadog-logs';
import {
  redactDatadogAttributes,
  redactDatadogTag,
  redactDatadogText,
} from '../core/datadog-redaction';
import { infoLog, initializeInfoLogging } from '../core/info-logging';
import {
  buildRouteMatcher,
  createDefaultDenyAuthMiddleware,
} from './middleware/default-deny-auth-policy';
import { BUILTIN_COMPANY_ALLOWLIST } from './builtin-company-allowlist';
import managedDeviceRegistryRaw from './managed-device-registry.json';
import {
  type AgentEmailBox,
  type DeviceRegistration,
  type ProxyAttemptRawResult,
  type ProxyAttemptResult,
  type ProxyRequestFactory,
  type RegisteredDevicePlatform,
  type RegisteredDeviceSpecs,
  type RemoteComputerContext,
  type UserTunnelRecord,
} from './remote-computer-worker-types';
import type { RemoteComputerWorkerDependencies } from './remote-computer-worker';
import type { PushNotificationManagementWorkerDependencies } from './push-notification-management-worker';
import type { WorkspaceManagementWorkerDependencies } from './workspace-management-worker';

// Import Cloudflare Workers types
import type { KVNamespace, R2Bucket } from '@cloudflare/workers-types';

const isLocalDevHost = (hostname: string): boolean =>
  hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '10.0.2.2';

const isSecureRequest = (requestUrl: string): boolean => {
  const url = new URL(requestUrl);
  if (isLocalDevHost(url.hostname)) {
    return false;
  }
  return url.protocol === 'https:';
};

type AuthenticatedContextUser = AuthenticatedScopeUser;
type AuthContext = {
  actor: AuthenticatedContextUser;
  subject: AuthenticatedContextUser;
  isImpersonating: boolean;
  source: 'session' | 'oauth-token' | 'spoof-token';
};

type Variables = {
  userService: UserInformationService;
  authService: AuthorizationService;
  subscriptionService?: SubscriptionService;
  authenticatedUser?: AuthenticatedContextUser;
  authenticatedActor?: AuthenticatedContextUser;
  authContext?: AuthContext;
  sessionId?: string | null;
  sessionCsrfToken?: string | null;
};

interface Env extends DatadogMetricsEnv, DatadogLogsEnv {
  USER_REGISTRY: KVNamespace;
  SCOPED_REMOTE_DEVICES?: KVNamespace;
  AGENT_STORE: KVNamespace;
  AGLIT_ARTIFACTS?: R2Bucket;
  EMAIL_TO_USER_ID: KVNamespace;
  USER_TUNNELS: KVNamespace;
  USER_SESSIONS: KVNamespace;
  SUBDOMAIN_REGISTRY: KVNamespace;
  SUBSCRIPTION_REGISTRY: KVNamespace;
  PUSH_DEVICES: KVNamespace;
  ENTERPRISE_SEATS?: KVNamespace;
  ENVIRONMENT: string;
  GOOGLE_CLIENT_ID: string;
  GOOGLE_CLIENT_SECRET: string;
  // Preferred credentials for Facebook Login (user sign-in via /create-with-oauth).
  FACEBOOK_LOGIN_APP_ID?: string;
  FACEBOOK_LOGIN_APP_SECRET?: string;
  // Preferred credentials for Meta Graph API OAuth exchange (/oauth/meta/exchange).
  FACEBOOK_API_APP_ID?: string;
  FACEBOOK_API_APP_SECRET?: string;
  // Legacy/alias keys retained for backward compatibility.
  FACEBOOK_APP_ID?: string;
  FACEBOOK_APP_SECRET?: string;
  META_API_FACEBOOK_APP_ID?: string;
  META_API_FACEBOOK_APP_SECRET?: string;
  X_CONSUMER_KEY?: string;
  X_CONSUMER_SECRET?: string;
  X_CLIENT_ID?: string;
  X_CLIENT_SECRET?: string;
  MICROSOFT_LOGIN_CLIENT_ID?: string;
  MICROSOFT_LOGIN_CLIENT_SECRET?: string;
  MICROSOFT_CLIENT_ID?: string;
  MICROSOFT_CLIENT_SECRET?: string;
  AZURE_CLIENT_ID?: string;
  AZURE_CLIENT_SECRET?: string;
  MICROSOFT_TENANT_ID?: string;
  AZURE_TENANT_ID?: string;
  // Apple Sign In configuration
  APPLE_CLIENT_ID: string;
  APPLE_BUNDLE_ID?: string; // iOS app bundle ID for native Sign in with Apple
  APPLE_TEAM_ID: string;
  APPLE_KEY_ID: string;
  APPLE_PRIVATE_KEY: string; // Set as Cloudflare secret
  DOMAIN_NAME: string;
  STRIPE_SECRET_KEY: string;
  STRIPE_PRO_PRICE_ID: string;
  STRIPE_BUSINESS_PRICE_ID: string;
  STRIPE_ENTERPRISE_PRICE_ID: string;
  STRIPE_WEBHOOK_SECRET: string;
  // APNs Push Notification configuration
  APNS_KEY: string;
  APNS_KEY_ID: string;
  APNS_TEAM_ID: string;
  APNS_USE_SANDBOX?: string;
  AGLIT_EMAIL_LOGIN_SIGNING_KEY?: string;
  AGLIT_REMOTE_WORKER_IDENTITY_PRIVATE_KEY?: string;
  AGLIT_REMOTE_WORKER_IDENTITY_PUBLIC_KEY?: string;
  GOOGLE_OAUTH_REFRESH_TOKEN?: string;
  GOOGLE_OAUTH_ACCESS_TOKEN?: string;
  GOOGLE_OAUTH_FROM_EMAIL?: string;
  // FCM Push Notification configuration (Android)
  FCM_SERVICE_ACCOUNT_JSON?: string;
  FCM_PROJECT_ID?: string;
  FCM_CLIENT_EMAIL?: string;
  FCM_PRIVATE_KEY?: string;
  FCM_TOKEN_URI?: string;
  ALLOWED_TUNNEL_HOST_SUFFIXES?: string;
  DEBUG?: string;
  AGLIT_MANAGED_DEVICE_HOST_URL?: string;
  AGLIT_MANAGED_DEVICE_HOST_ID?: string;
  AGLIT_MANAGED_DEVICE_HOST_TOKEN?: string;
  AGLIT_MANAGED_DEVICE_COMPANIES?: string;
  AGLIT_MANAGED_DEVICE_TUNNEL_URL?: string;
  AGLIT_EXPERIMENTAL_PERSISTENT_WORKSPACE_HOST_URL?: string;
  AGLIT_EXPERIMENTAL_PERSISTENT_WORKSPACE_HOST_ID?: string;
  AGLIT_EXPERIMENTAL_PERSISTENT_WORKSPACE_HOST_TOKEN?: string;
  AGLIT_EXPERIMENTAL_PERSISTENT_WORKSPACE_COMPANIES?: string;
  AGLIT_EXPERIMENTAL_PERSISTENT_WORKSPACE_TUNNEL_URL?: string;
}

// Create Hono app with type safety
type WorkerContext = Context<{ Bindings: Env; Variables: Variables }>;

const app = new Hono<{ Bindings: Env; Variables: Variables }>();
const workspaceManagementInternalApp = new Hono<{ Bindings: Env; Variables: Variables }>();
app.use('*', async (c, next) => {
  initializeInfoLogging(c.env as Env);
  await next();
});

const SAFE_HTTP_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const SECURITY_HEADERS: Record<string, string> = {
  'Strict-Transport-Security': 'max-age=31536000; includeSubDomains; preload',
  'Content-Security-Policy':
    "default-src 'self'; script-src 'self' blob: https://accounts.google.com https://apis.google.com; connect-src 'self' blob: https://app.aglit.ai https://api.github.com https://accounts.google.com https://oauth2.googleapis.com https://www.googleapis.com https://*.aglit.ai https://*.trycloudflare.com wss://*.aglit.ai wss://*.trycloudflare.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com data:; img-src 'self' data: blob: https://lh3.googleusercontent.com https://lh4.googleusercontent.com https://lh5.googleusercontent.com https://lh6.googleusercontent.com; frame-src 'self' https://accounts.google.com; frame-ancestors 'none'; base-uri 'self'; form-action 'self' https://accounts.google.com; object-src 'none'; upgrade-insecure-requests",
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  'Cross-Origin-Resource-Policy': 'same-origin',
};

const ensureMutableResponse = (c: Context) => {
  try {
    c.res.headers.set('x-aglit-mutable-test', '1');
    c.res.headers.delete('x-aglit-mutable-test');
  } catch {
    c.res = new Response(c.res.body, {
      status: c.res.status,
      statusText: c.res.statusText,
      headers: new Headers(c.res.headers),
    });
  }
};

const toStatusCode = (status: number): ContentfulStatusCode => {
  const normalized = Math.min(599, Math.max(200, status));
  if (normalized === 204 || normalized === 205 || normalized === 304) {
    return 200 as ContentfulStatusCode;
  }
  return normalized as ContentfulStatusCode;
};

type RemoteDeviceRegistrationListRow = {
  registrationType: 'personal' | 'scoped';
  deviceId: string;
  deviceName: string;
  agentEmailBoxes?: AgentEmailBox[];
  appVersion?: string;
  platform?: RegisteredDevicePlatform;
  specs?: RegisteredDeviceSpecs;
  enabled: boolean;
  shared: boolean;
  registeredAt?: string;
  lastSeen?: string;
  lastUpdated?: string;
  scopeType?: 'company' | 'organization' | 'team';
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

type CompanyDynamicWorkspaceDeviceConfig = {
  companyId: string;
  enabled: boolean;
  deviceMode: 'static_device' | 'dynamic_vm';
  hostId?: string;
  guestImage?: WorkspaceGuestImage;
  defaultResources?: Partial<WorkspaceResourceSpec>;
  autoCreateOnFirstAccess?: boolean;
  tunnelBaseUrl?: string;
  createdAt: string;
  updatedAt: string;
};

type WorkspaceDynamicWorkspaceDeviceConfig = {
  workspaceId: string;
  companyId?: string;
  enabled: boolean;
  deviceMode: 'static_device' | 'dynamic_vm';
  hostId?: string;
  guestImage?: WorkspaceGuestImage;
  defaultResources?: Partial<WorkspaceResourceSpec>;
  autoCreateOnFirstAccess?: boolean;
  tunnelBaseUrl?: string;
  createdAt: string;
  updatedAt: string;
};

const normalizeDeviceMailboxEmail = (value: unknown): string | undefined => {
  if (typeof value !== 'string') {
    return undefined;
  }
  const normalized = value.trim().toLowerCase();
  return normalized.length > 0 ? normalized : undefined;
};

const normalizeAliasGroupEmail = (value: unknown): string | undefined =>
  normalizeDeviceMailboxEmail(value);

const normalizeDeviceAppVersion = (value: unknown): string | undefined => {
  if (typeof value !== 'string') {
    return undefined;
  }
  const normalized = value.trim();
  return normalized.length > 0 ? normalized : undefined;
};

const normalizeRegisteredDevicePlatform = (
  value: unknown
): RegisteredDevicePlatform | undefined => {
  if (value === 'mac' || value === 'win' || value === 'linux') {
    return value;
  }
  return undefined;
};

const normalizePositiveInteger = (value: unknown): number | undefined => {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return undefined;
  }
  const normalized = Math.round(value);
  return normalized > 0 ? normalized : undefined;
};

const normalizePositiveNumber = (value: unknown): number | undefined => {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return undefined;
  }
  const normalized = Math.round(value * 10) / 10;
  return normalized > 0 ? normalized : undefined;
};

const normalizeRegisteredDeviceSpecs = (value: unknown): RegisteredDeviceSpecs | undefined => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return undefined;
  }

  const record = value as Record<string, unknown>;
  const specs: RegisteredDeviceSpecs = {
    ...(typeof record.architecture === 'string' && record.architecture.trim().length > 0
      ? { architecture: record.architecture.trim() }
      : {}),
    ...(typeof record.osVersion === 'string' && record.osVersion.trim().length > 0
      ? { osVersion: record.osVersion.trim() }
      : {}),
    ...(typeof record.cpuModel === 'string' && record.cpuModel.trim().length > 0
      ? { cpuModel: record.cpuModel.trim() }
      : {}),
    ...(normalizePositiveInteger(record.cpuCores)
      ? { cpuCores: normalizePositiveInteger(record.cpuCores) }
      : {}),
    ...(normalizePositiveNumber(record.memoryGb)
      ? { memoryGb: normalizePositiveNumber(record.memoryGb) }
      : {}),
    ...(normalizePositiveNumber(record.storageGb)
      ? { storageGb: normalizePositiveNumber(record.storageGb) }
      : {}),
    ...(typeof record.isVirtualMachine === 'boolean'
      ? { isVirtualMachine: record.isVirtualMachine }
      : {}),
  };

  return Object.keys(specs).length > 0 ? specs : undefined;
};

const normalizeAgentId = (value: unknown): string | undefined => {
  if (typeof value !== 'string') {
    return undefined;
  }
  const normalized = value.trim();
  return normalized.length > 0 ? normalized : undefined;
};

const normalizeAgentEmailBoxes = (value: unknown): AgentEmailBox[] | undefined => {
  const normalized = Array.isArray(value)
    ? value
        .map(entry => {
          if (!entry || typeof entry !== 'object') {
            return null;
          }
          const record = entry as Record<string, unknown>;
          const agentId = normalizeAgentId(record.agentId);
          const actualEmail = normalizeDeviceMailboxEmail(record.actualEmail);
          const emailAlias = normalizeAliasGroupEmail(record.emailAlias);
          if (!agentId && !actualEmail && !emailAlias) {
            return null;
          }
          return {
            ...(agentId ? { agentId } : {}),
            ...(actualEmail ? { actualEmail } : {}),
            ...(emailAlias ? { emailAlias } : {}),
          } satisfies AgentEmailBox;
        })
        .filter((entry): entry is AgentEmailBox => !!entry)
    : [];

  return normalized.length > 0 ? normalized : undefined;
};

const DEMO_ACCOUNT_HASH_LENGTH = 12;
const EXPERIMENTAL_PERSISTENT_WORKSPACE_COMPANIES = Object.freeze([
  'aglit-test',
  'aglit-test.ai',
  'aglit-test.local',
] as const);

const buildDemoAccountHash = (seed: string): string => {
  const normalized = seed.trim().toLowerCase();
  if (!normalized) {
    return '';
  }

  let primary = 0x811c9dc5;
  let secondary = 0x9e3779b9;

  for (let index = 0; index < normalized.length; index += 1) {
    const code = normalized.charCodeAt(index);

    primary ^= code;
    primary = Math.imul(primary, 0x01000193);

    secondary ^= code + index;
    secondary = Math.imul(secondary, 0x85ebca6b);
  }

  const primaryPart = (primary >>> 0).toString(36).padStart(7, '0');
  const secondaryPart = (secondary >>> 0).toString(36).padStart(7, '0');
  return `u${primaryPart}${secondaryPart}`.slice(0, 1 + DEMO_ACCOUNT_HASH_LENGTH);
};

const resolveDemoAccountHash = (
  user: Pick<AuthenticatedScopeUser, 'userId' | 'id' | 'email'>
): string => buildDemoAccountHash(user.userId || user.id || user.email);

const buildDemoSubdomainRegistration = (
  subdomainHash: string,
  tunnelUrl: string,
  timestamp: string
): SubdomainRegistration => ({
  subdomainHash,
  publicKey: 'demo-user-remote-access',
  publicKeyFingerprint: `demo:${subdomainHash}`,
  allowedAgents: [],
  registeredAt: timestamp,
  lastVerified: timestamp,
  accessCount: 0,
  status: 'active',
  verificationMethod: 'rsa-sha256',
  mcpServerInfo: {
    localPort: 0,
    tunnelUrl,
    tunnelStartedAt: timestamp,
    lastHeartbeat: timestamp,
    tunnelStatus: 'active',
  },
});

const deleteDemoSubdomainRegistrationByHash = async (
  env: Env,
  subdomainHash: string | null | undefined
): Promise<void> => {
  const normalized = subdomainHash?.trim();
  if (!normalized) {
    return;
  }
  await env.SUBDOMAIN_REGISTRY.delete(normalized);
};

const LEGACY_HARDCODED_DEMO_MAC_DEVICE_ID = '8430af16469281ea';
const HARDCODED_DEMO_MAC_DEVICE_ID = 'vm-device:aglit.ai:demo_mac';
const normalizeHardcodedCompanyVmDeviceId = (deviceId: string): string => {
  const normalizedDeviceId = deviceId.trim();
  if (normalizedDeviceId === LEGACY_HARDCODED_DEMO_MAC_DEVICE_ID) {
    return HARDCODED_DEMO_MAC_DEVICE_ID;
  }
  return normalizedDeviceId;
};

const isHardcodedCompanyVmDeviceId = (deviceId: string): boolean => {
  const normalizedDeviceId = normalizeHardcodedCompanyVmDeviceId(deviceId);
  return MANAGED_DEVICE_REGISTRY.some(host =>
    host.vms.some(vm => vm.deviceId === normalizedDeviceId)
  );
};

const syncDemoSubdomainRegistration = async (
  env: Env,
  user: Pick<AuthenticatedScopeUser, 'userId' | 'id' | 'email'>,
  record: UserTunnelRecord | null
): Promise<void> => {
  const legacyUserHash = resolveDemoAccountHash(user);
  if (legacyUserHash) {
    await env.SUBDOMAIN_REGISTRY.delete(legacyUserHash);
  }

  const enabledDevices = record ? getEnabledDevices(record) : [];

  if (enabledDevices.length === 0) {
    infoLog(`🧹 [UserManagement] Removed demo subdomain mappings for ${user.email}`);
    return;
  }

  await Promise.all(
    enabledDevices.map(async device => {
      const routingHash = device.deviceId.trim();
      if (!routingHash) {
        return;
      }
      let resolvedTunnelUrl = device.tunnelUrl?.trim() || '';
      if (isHardcodedCompanyVmDeviceId(routingHash)) {
        const globalRecordRaw = await env.SCOPED_REMOTE_DEVICES?.get(
          globalRemoteDeviceKey(routingHash),
          {
            type: 'text',
            cacheTtlBypass: true,
          } as any
        );
        if (globalRecordRaw) {
          try {
            const globalRecord = JSON.parse(globalRecordRaw) as { tunnelUrl?: string };
            if (typeof globalRecord.tunnelUrl === 'string' && globalRecord.tunnelUrl.trim()) {
              resolvedTunnelUrl = globalRecord.tunnelUrl.trim();
            }
          } catch {
            // Ignore parse errors and fall back to the record value.
          }
        }
      }
      if (!resolvedTunnelUrl) {
        infoLog(
          `⏭️ [UserManagement] Skipping demo subdomain sync for ${routingHash}: no registered tunnel URL`
        );
        return;
      }
      const timestamp = device.lastUpdated || device.registeredAt || new Date().toISOString();
      const registration = buildDemoSubdomainRegistration(
        routingHash,
        resolvedTunnelUrl,
        timestamp
      );
      await env.SUBDOMAIN_REGISTRY.put(routingHash, JSON.stringify(registration));
      infoLog(
        `🔗 [UserManagement] Synced demo subdomain mapping ${routingHash} -> ${resolvedTunnelUrl} for ${user.email}`
      );
    })
  );
};

type ScopedRemoteDeviceListRow = {
  deviceId: string;
  deviceName: string;
  agentEmailBoxes?: AgentEmailBox[];
  appVersion?: string;
  platform?: RegisteredDevicePlatform;
  specs?: RegisteredDeviceSpecs;
  tunnelUrl?: string;
  enabled?: boolean;
  registeredAt?: string;
  lastSeen?: string;
  lastUpdated?: string;
  scopeType?: 'company' | 'organization' | 'team';
  scopeId?: string;
  companyId?: string;
  organizationId?: string;
  teamId?: string;
  ownerUserId?: string;
  ownerEmail?: string;
  registeredByUserId?: string;
  registeredByEmail?: string;
  registeredByRole?: MemberRole | 'aglit_employee';
};

type ManagedVmRegistryEntry = {
  deviceId: string;
  deviceName: string;
  platform: 'mac' | 'win' | 'linux';
};

type ManagedHostRegistryEntry = {
  hostId: string;
  deviceName: string;
  platform: 'mac' | 'win' | 'linux';
  user: string;
  endpoint: string;
  vms: ManagedVmRegistryEntry[];
};

const normalizeManagedDeviceRegistry = (value: unknown): ManagedHostRegistryEntry[] => {
  if (!Array.isArray(value)) {
    return [];
  }

  return value
    .map(entry => {
      if (!entry || typeof entry !== 'object') {
        return null;
      }
      const record = entry as Record<string, unknown>;
      const hostId =
        typeof record.hostId === 'string' && record.hostId.trim().length > 0
          ? record.hostId.trim()
          : '';
      const deviceName =
        typeof record.deviceName === 'string' && record.deviceName.trim().length > 0
          ? record.deviceName.trim()
          : '';
      const platform =
        record.platform === 'mac' || record.platform === 'win' || record.platform === 'linux'
          ? record.platform
          : null;
      const user =
        typeof record.user === 'string' && record.user.trim().length > 0 ? record.user.trim() : '';
      const endpoint =
        typeof record.endpoint === 'string' && record.endpoint.trim().length > 0
          ? record.endpoint.trim()
          : '';
      const vms = Array.isArray(record.vms)
        ? record.vms
            .map(vm => {
              if (!vm || typeof vm !== 'object') {
                return null;
              }
              const vmRecord = vm as Record<string, unknown>;
              const deviceId =
                typeof vmRecord.deviceId === 'string' && vmRecord.deviceId.trim().length > 0
                  ? vmRecord.deviceId.trim()
                  : '';
              const vmDeviceName =
                typeof vmRecord.deviceName === 'string' && vmRecord.deviceName.trim().length > 0
                  ? vmRecord.deviceName.trim()
                  : '';
              const vmPlatform =
                vmRecord.platform === 'mac' ||
                vmRecord.platform === 'win' ||
                vmRecord.platform === 'linux'
                  ? vmRecord.platform
                  : null;
              if (!deviceId || !vmDeviceName || !vmPlatform) {
                return null;
              }
              return {
                deviceId,
                deviceName: vmDeviceName,
                platform: vmPlatform,
              } satisfies ManagedVmRegistryEntry;
            })
            .filter((vm): vm is ManagedVmRegistryEntry => !!vm)
        : [];

      if (!hostId || !deviceName || !platform || !user || !endpoint || vms.length === 0) {
        return null;
      }

      return {
        hostId,
        deviceName,
        platform,
        user,
        endpoint,
        vms,
      } satisfies ManagedHostRegistryEntry;
    })
    .filter((entry): entry is ManagedHostRegistryEntry => !!entry);
};

/**
 * Get all stored devices from a UserTunnelRecord, including legacy single-device state.
 */
const getStoredDevices = (record: UserTunnelRecord): DeviceRegistration[] => {
  if (record.devices && record.devices.length > 0) {
    return record.devices;
  }

  if (
    typeof record.tunnelUrl === 'string' &&
    record.tunnelUrl.trim().length > 0 &&
    (record.enabled ?? true)
  ) {
    const registeredAt =
      typeof record.registeredAt === 'string' && record.registeredAt.trim().length > 0
        ? record.registeredAt.trim()
        : new Date().toISOString();
    return [
      {
        deviceId: 'legacy',
        deviceName: 'Desktop',
        tunnelUrl: record.tunnelUrl.trim(),
        enabled: record.enabled ?? true,
        registeredAt,
        lastUpdated: registeredAt,
        lastSeen: registeredAt,
      },
    ];
  }

  return [];
};

const getEnabledDevices = (record: UserTunnelRecord): DeviceRegistration[] =>
  getStoredDevices(record).filter(d => d.enabled);

const getPrimaryEnabledDevice = (
  record: UserTunnelRecord | null | undefined
): DeviceRegistration | null => {
  if (!record) {
    return null;
  }
  return getEnabledDevices(record)[0] ?? null;
};

const getDemoRoutingDeviceIdFromPersonalRecord = (
  record: UserTunnelRecord | null | undefined
): string => getPrimaryEnabledDevice(record)?.deviceId?.trim() || '';

const resolveDemoRoutingDeviceId = async (
  env: Env,
  authenticatedUser: AuthenticatedContextUser | undefined,
  scope?: {
    companyId?: string;
    organizationId?: string;
    teamId?: string;
  }
): Promise<string> => {
  const normalizedTeamId = scope?.teamId?.trim() || '';
  const normalizedOrganizationId = scope?.organizationId?.trim() || '';
  const normalizedCompanyId = scope?.companyId?.trim() || '';
  const scopedCandidate = normalizedTeamId
    ? { scopeType: 'team' as const, scopeId: normalizedTeamId }
    : normalizedOrganizationId
      ? { scopeType: 'organization' as const, scopeId: normalizedOrganizationId }
      : normalizedCompanyId
        ? { scopeType: 'company' as const, scopeId: normalizedCompanyId }
        : null;

  if (scopedCandidate) {
    const scopedDevices = await listScopedRemoteDevicesForScope(env, scopedCandidate);
    const scopedDeviceId =
      scopedDevices.find(device => device.enabled !== false)?.deviceId?.trim() || '';
    if (scopedDeviceId) {
      return scopedDeviceId;
    }
  }

  if (!authenticatedUser?.id) {
    return '';
  }

  const tunnelDataStr = await env.USER_TUNNELS.get(authenticatedUser.id, {
    type: 'text',
    cacheTtlBypass: true,
  } as any);
  if (!tunnelDataStr) {
    return '';
  }

  try {
    return getDemoRoutingDeviceIdFromPersonalRecord(JSON.parse(tunnelDataStr) as UserTunnelRecord);
  } catch {
    return '';
  }
};

const parseScopedRemoteDeviceKey = (
  key: string
): {
  scopeType?: 'company' | 'organization' | 'team';
  scopeId?: string;
  deviceId?: string;
} => {
  const match = key.match(
    /^workspace-device:scope:(company|organization|team):([^:]+):device:(.+)$/
  );
  if (!match) {
    return {};
  }
  return {
    scopeType: match[1] as 'company' | 'organization' | 'team',
    scopeId: decodeURIComponent(match[2]),
    deviceId: decodeURIComponent(match[3]),
  };
};

const normalizeScopedRemoteDeviceListRow = (
  value: unknown,
  keyName?: string
): ScopedRemoteDeviceListRow | null => {
  if (!value || typeof value !== 'object') {
    return null;
  }
  const record = value as Record<string, unknown>;
  const keyMetadata = typeof keyName === 'string' ? parseScopedRemoteDeviceKey(keyName) : {};
  const deviceId =
    typeof record.deviceId === 'string' && record.deviceId.trim().length > 0
      ? record.deviceId.trim()
      : keyMetadata.deviceId || '';
  const deviceName = typeof record.deviceName === 'string' ? record.deviceName.trim() : '';
  const agentEmailBoxes = normalizeAgentEmailBoxes(record.agentEmailBoxes);
  if (!deviceId || !deviceName) {
    return null;
  }
  const scopeType =
    record.scopeType === 'company' ||
    record.scopeType === 'organization' ||
    record.scopeType === 'team'
      ? record.scopeType
      : keyMetadata.scopeType;
  const scopeId =
    typeof record.scopeId === 'string' && record.scopeId.trim().length > 0
      ? record.scopeId.trim()
      : keyMetadata.scopeId;
  const companyId =
    typeof record.companyId === 'string' && record.companyId.trim().length > 0
      ? record.companyId.trim()
      : scopeType === 'company'
        ? scopeId
        : undefined;
  const organizationId =
    typeof record.organizationId === 'string' && record.organizationId.trim().length > 0
      ? record.organizationId.trim()
      : scopeType === 'organization'
        ? scopeId
        : undefined;
  const teamId =
    typeof record.teamId === 'string' && record.teamId.trim().length > 0
      ? record.teamId.trim()
      : scopeType === 'team'
        ? scopeId
        : undefined;
  return {
    deviceId,
    deviceName,
    ...(agentEmailBoxes ? { agentEmailBoxes } : {}),
    appVersion:
      typeof record.appVersion === 'string' && record.appVersion.trim().length > 0
        ? record.appVersion.trim()
        : undefined,
    ...(normalizeRegisteredDevicePlatform(record.platform)
      ? { platform: normalizeRegisteredDevicePlatform(record.platform) }
      : {}),
    ...(normalizeRegisteredDeviceSpecs(record.specs)
      ? { specs: normalizeRegisteredDeviceSpecs(record.specs) }
      : {}),
    tunnelUrl:
      typeof record.tunnelUrl === 'string' && record.tunnelUrl.trim().length > 0
        ? record.tunnelUrl.trim()
        : undefined,
    enabled: typeof record.enabled === 'boolean' ? record.enabled : true,
    registeredAt:
      typeof record.registeredAt === 'string' && record.registeredAt.trim().length > 0
        ? record.registeredAt.trim()
        : undefined,
    lastSeen:
      typeof record.lastSeen === 'string' && record.lastSeen.trim().length > 0
        ? record.lastSeen.trim()
        : undefined,
    lastUpdated:
      typeof record.lastUpdated === 'string' && record.lastUpdated.trim().length > 0
        ? record.lastUpdated.trim()
        : undefined,
    scopeType,
    scopeId,
    companyId,
    organizationId,
    teamId,
    ownerUserId:
      typeof record.ownerUserId === 'string' && record.ownerUserId.trim().length > 0
        ? record.ownerUserId.trim()
        : undefined,
    ownerEmail:
      typeof record.ownerEmail === 'string' && record.ownerEmail.trim().length > 0
        ? record.ownerEmail.trim().toLowerCase()
        : undefined,
    registeredByUserId:
      typeof record.registeredByUserId === 'string' && record.registeredByUserId.trim().length > 0
        ? record.registeredByUserId.trim()
        : undefined,
    registeredByEmail:
      typeof record.registeredByEmail === 'string' && record.registeredByEmail.trim().length > 0
        ? record.registeredByEmail.trim().toLowerCase()
        : undefined,
    registeredByRole:
      record.registeredByRole === 'company_admin' ||
      record.registeredByRole === 'organization_admin' ||
      record.registeredByRole === 'team_admin' ||
      record.registeredByRole === 'aglit_employee'
        ? record.registeredByRole
        : undefined,
  };
};

const GLOBAL_REMOTE_DEVICE_KEY_PREFIX = 'workspace-device:global:device:';
const COMPANY_DEVICE_ALLOCATION_CONFIG_PREFIX = 'device-allocation-config:company:';
const WORKSPACE_DEVICE_ALLOCATION_CONFIG_PREFIX = 'device-allocation-config:workspace:';
const LEGACY_COMPANY_DYNAMIC_WORKSPACE_DEVICE_CONFIG_PREFIX = 'workspace-device-config:company:';
const HARDCODED_DEMO_OWNER_USER_ID = 'google_100000000000000000002';
const HARDCODED_DEMO_OWNER_EMAIL = 'allen@aglit.ai';
const HARDCODED_DEMO_AGENT_EMAIL_BOXES: AgentEmailBox[] = [
  {
    agentId: 'aglit-lucas-agent',
    actualEmail: 'allen@aglit.ai',
    emailAlias: 'lucas@aglit.ai',
  },
];
const HARDCODED_LOCALHOST_TUNNEL_URL = 'http://localhost:49218';
const MANAGED_DEVICE_REGISTRY = normalizeManagedDeviceRegistry(managedDeviceRegistryRaw);

const getManagedDeviceRegistryHosts = (env: Env): ManagedHostRegistryEntry[] =>
  env.ENVIRONMENT !== 'production'
    ? MANAGED_DEVICE_REGISTRY.map(host =>
        host.platform === 'mac'
          ? {
              ...host,
              endpoint: HARDCODED_LOCALHOST_TUNNEL_URL,
            }
          : host
      )
    : MANAGED_DEVICE_REGISTRY;

const getManagedDeviceRegistryVmEntries = (
  env: Env
): Array<
  ManagedVmRegistryEntry & {
    hostId: string;
    hostDeviceName: string;
    hostPlatform: 'mac' | 'win' | 'linux';
    user: string;
    endpoint: string;
  }
> =>
  getManagedDeviceRegistryHosts(env).flatMap(host =>
    host.vms.map(vm => ({
      ...vm,
      hostId: host.hostId,
      hostDeviceName: host.deviceName,
      hostPlatform: host.platform,
      user: host.user,
      endpoint: host.endpoint,
    }))
  );

const globalRemoteDeviceKey = (deviceId: string): string =>
  `${GLOBAL_REMOTE_DEVICE_KEY_PREFIX}${encodeURIComponent(
    normalizeHardcodedCompanyVmDeviceId(deviceId)
  )}`;

const companyDynamicWorkspaceDeviceConfigKey = (companyId: string): string =>
  `${COMPANY_DEVICE_ALLOCATION_CONFIG_PREFIX}${encodeURIComponent(
    normalizeCompanyDomain(companyId) || companyId.trim()
  )}`;

const workspaceDynamicWorkspaceDeviceConfigKey = (workspaceId: string): string =>
  `${WORKSPACE_DEVICE_ALLOCATION_CONFIG_PREFIX}${encodeURIComponent(workspaceId.trim())}`;

const legacyCompanyDynamicWorkspaceDeviceConfigKey = (companyId: string): string =>
  `${LEGACY_COMPANY_DYNAMIC_WORKSPACE_DEVICE_CONFIG_PREFIX}${encodeURIComponent(
    normalizeCompanyDomain(companyId) || companyId.trim()
  )}`;

const upsertGlobalRemoteDevice = async (
  env: Env,
  authenticatedUser: AuthenticatedContextUser,
  device: Pick<
    DeviceRegistration,
    | 'deviceId'
    | 'deviceName'
    | 'agentEmailBoxes'
    | 'appVersion'
    | 'platform'
    | 'specs'
    | 'tunnelUrl'
    | 'enabled'
    | 'registeredAt'
    | 'lastSeen'
    | 'lastUpdated'
  >
): Promise<void> => {
  if (!env.SCOPED_REMOTE_DEVICES) {
    return;
  }

  const normalizedDeviceId = device.deviceId.trim();
  const normalizedDeviceName = device.deviceName.trim();
  const agentEmailBoxes = normalizeAgentEmailBoxes(device.agentEmailBoxes);
  const platform = normalizeRegisteredDevicePlatform(device.platform);
  const specs = normalizeRegisteredDeviceSpecs(device.specs);
  const normalizedTunnel = normalizeTunnelOrigin(device.tunnelUrl, env);
  if (!normalizedDeviceId || !normalizedDeviceName || !normalizedTunnel.origin) {
    return;
  }

  await env.SCOPED_REMOTE_DEVICES.put(
    globalRemoteDeviceKey(normalizedDeviceId),
    JSON.stringify({
      deviceId: normalizedDeviceId,
      deviceName: normalizedDeviceName,
      ...(agentEmailBoxes ? { agentEmailBoxes } : {}),
      ...(typeof device.appVersion === 'string' && device.appVersion.trim().length > 0
        ? { appVersion: device.appVersion.trim() }
        : {}),
      ...(platform ? { platform } : {}),
      ...(specs ? { specs } : {}),
      tunnelUrl: normalizedTunnel.origin,
      enabled: device.enabled ?? true,
      registeredAt: device.registeredAt,
      lastSeen: device.lastSeen,
      lastUpdated: device.lastUpdated,
      ownerUserId: authenticatedUser.id,
      ownerEmail: authenticatedUser.email.trim().toLowerCase(),
    })
  );
};

const deleteGlobalRemoteDevice = async (env: Env, deviceId: string): Promise<void> => {
  if (!env.SCOPED_REMOTE_DEVICES) {
    return;
  }
  const normalizedDeviceId = deviceId.trim();
  if (!normalizedDeviceId) {
    return;
  }
  await env.SCOPED_REMOTE_DEVICES.delete(globalRemoteDeviceKey(normalizedDeviceId));
};

const getDeviceSortTimestamp = (device: {
  lastSeen?: string;
  lastUpdated?: string;
  registeredAt?: string;
}): number => {
  const timestamp = Date.parse(device.lastSeen || device.lastUpdated || device.registeredAt || '');
  return Number.isFinite(timestamp) ? timestamp : 0;
};

const toPersonalDeviceRegistrationRow = (
  subject: AuthenticatedContextUser,
  device: Pick<
    DeviceRegistration,
    | 'deviceId'
    | 'deviceName'
    | 'agentEmailBoxes'
    | 'appVersion'
    | 'platform'
    | 'specs'
    | 'enabled'
    | 'registeredAt'
    | 'lastSeen'
    | 'lastUpdated'
  >
): RemoteDeviceRegistrationListRow => ({
  registrationType: 'personal',
  deviceId: device.deviceId,
  deviceName: device.deviceName,
  ...(normalizeAgentEmailBoxes(device.agentEmailBoxes)
    ? { agentEmailBoxes: normalizeAgentEmailBoxes(device.agentEmailBoxes) }
    : {}),
  ...(typeof device.appVersion === 'string' && device.appVersion.trim().length > 0
    ? { appVersion: device.appVersion.trim() }
    : {}),
  ...(normalizeRegisteredDevicePlatform(device.platform)
    ? { platform: normalizeRegisteredDevicePlatform(device.platform) }
    : {}),
  ...(normalizeRegisteredDeviceSpecs(device.specs)
    ? { specs: normalizeRegisteredDeviceSpecs(device.specs) }
    : {}),
  enabled: device.enabled !== false,
  shared: false,
  registeredAt: device.registeredAt,
  lastSeen: device.lastSeen,
  lastUpdated: device.lastUpdated,
  ownerUserId: subject.id,
  ownerEmail: subject.email,
});

const toScopedDeviceRegistrationRow = (
  device: ScopedRemoteDeviceListRow
): RemoteDeviceRegistrationListRow => ({
  registrationType: 'scoped',
  deviceId: device.deviceId,
  deviceName: device.deviceName,
  ...(normalizeAgentEmailBoxes(device.agentEmailBoxes)
    ? { agentEmailBoxes: normalizeAgentEmailBoxes(device.agentEmailBoxes) }
    : {}),
  ...(typeof device.appVersion === 'string' && device.appVersion.trim().length > 0
    ? { appVersion: device.appVersion.trim() }
    : {}),
  ...(normalizeRegisteredDevicePlatform(device.platform)
    ? { platform: normalizeRegisteredDevicePlatform(device.platform) }
    : {}),
  ...(normalizeRegisteredDeviceSpecs(device.specs)
    ? { specs: normalizeRegisteredDeviceSpecs(device.specs) }
    : {}),
  enabled: device.enabled !== false,
  shared: true,
  registeredAt: device.registeredAt,
  lastSeen: device.lastSeen,
  lastUpdated: device.lastUpdated,
  scopeType: device.scopeType,
  scopeId: device.scopeId,
  companyId: device.companyId,
  organizationId: device.organizationId,
  teamId: device.teamId,
  ownerUserId: device.ownerUserId,
  ownerEmail: device.ownerEmail,
  registeredByUserId: device.registeredByUserId,
  registeredByEmail: device.registeredByEmail,
  registeredByRole:
    device.registeredByRole === 'company_admin' ||
    device.registeredByRole === 'organization_admin' ||
    device.registeredByRole === 'team_admin' ||
    device.registeredByRole === 'aglit_employee'
      ? device.registeredByRole
      : undefined,
});

const MAX_TUNNEL_PROXY_ATTEMPTS = 5;
const TUNNEL_PROXY_RETRY_DELAY_MS = 1000;
const AGENT_ARCHIVE_PREFIX = 'agent-archive:';
const AGENT_INFO_PREFIX = 'agent-info:';
const AGENT_INDEX_PREFIX = 'agent-index:'; // Maps agentId -> userId for store lookups
const AGENT_PICTURE_PREFIX = 'agent-picture:';
const AGENT_ARCHIVE_MAX_BYTES = 25 * 1024 * 1024; // 25 MB limit for KV
const AGENT_INFO_MAX_BYTES = 100 * 1024; // 100 KB limit for JSON info
const DEFAULT_AGENT_ARCHIVE_CONTENT_TYPE = 'application/zip';
const MAX_AGENT_PICTURE_BYTES = 1024 * 1024;
const EXPECTED_AGENT_PICTURE_SIZE = 100;
const AGENT_FILENAME_HEADER = 'x-aglit-agent-filename';
const AGENT_SCENARIOS_PREFIX = 'agent-scenarios:';
const AGENT_SCENARIOS_ZIP_PREFIX = 'agent-scenarios-zip:';
// Apple mobile bundle ID - must match app.json and Info.plist
// Loaded from env (APPLE_BUNDLE_ID in worker env), falls back to production value
const getAppleMobileBundleId = (env: Env): string => env.APPLE_BUNDLE_ID || 'ai.aglit.mobile';

const requiresSandboxInDevelopment = (env: Env): boolean =>
  env.ENVIRONMENT === 'development' && env.APNS_USE_SANDBOX !== 'true';

// =============================================================================
// PUSH NOTIFICATION HELPERS
// =============================================================================

// KV key prefixes for push device storage
const PUSH_DEVICE_PREFIX = 'push-device:'; // {userId}:{deviceId} -> RegisteredPushDevice
const PUSH_USER_DEVICES_PREFIX = 'push-user-devices:'; // {userId} -> string[] (device IDs)
const PUSH_TOKEN_TO_DEVICE_PREFIX = 'push-token:'; // {tokenHash} -> {userId}:{deviceId}
const REMOTE_SESSION_DEVICE_PREFIX = 'remote-session-device:'; // {userId}:{sessionTokenHash} -> {deviceId}
const DEVICE_SESSION_TOKEN_PREFIX = 'device-session-token:'; // {userId}:{deviceId} -> {sessionToken}
const DEVICE_SESSION_TOKEN_TTL_SECONDS = 7 * 24 * 60 * 60;
const REMOTE_CHAT_DEVICE_COOKIE = 'aglit_chat_device_id';
const REMOTE_CHAT_DEVICE_COOKIE_MAX_AGE_SECONDS = 24 * 60 * 60;
const REMOTE_SESSION_COOKIE_NAMES = ['aglit_remote_session', 'aglit_remote_session_token'] as const;
const AGLIT_REFERENCE_PREFIX = 'aglit-reference:';
const AGLIT_REFERENCE_BY_ID_PREFIX = 'aglit-reference-by-id:';
const AGLIT_ARTIFACT_PREFIX = 'aglit-artifact/';
const AGLIT_COMPANY_DIRECTORY_PREFIX = 'aglit-company:';
const COMPANY_MEMBERSHIP_USER_PREFIX = 'company-membership-user:';
const DEFAULT_COMPANY_SCOPE_ID = 'Default';
const MAX_AGLIT_REFERENCE_AUDIT_ENTRIES = 200;
const AGLIT_REFERENCE_METADATA_HEADER = 'x-aglit-reference-metadata';
type AglitReferenceScopeType = 'team' | 'organization' | 'company';
type AglitReferenceSourceType = 'local_path' | 'zip_url' | 'package';
type AglitReferenceAction = 'created' | 'updated' | 'refreshed' | 'deleted';

type AglitReferenceAuditEntry = {
  id: string;
  timestamp: string;
  action: AglitReferenceAction;
  summary: string;
  changedFields: string[];
  actorUserId: string;
  actorEmail: string;
};

type AglitScopedReference = {
  id: string;
  scopeType: AglitReferenceScopeType;
  scopeId: string;
  sourceType: AglitReferenceSourceType;
  source: string;
  slug?: string;
  displayName?: string;
  version?: string;
  checksum?: string;
  idPrefix?: string;
  enabled: boolean;
  ownerUserId: string;
  ownerUserEmail?: string;
  lastUpdatedByUserId?: string;
  lastUpdatedByEmail?: string;
  createdAt: string;
  updatedAt: string;
  lastIndexedAt?: string;
  lastError?: string;
  artifactKey?: string;
  artifactSha256?: string;
  artifactSizeBytes?: number;
  metadata?: Record<string, unknown>;
  auditLog?: AglitReferenceAuditEntry[];
};

type RegisteredCompanyDomain = {
  domain: string;
  companyId?: string;
  companyName?: string;
  firstSeenAt: string;
  firstSeenByUserId?: string;
  firstSeenEmail?: string;
  lastSeenAt: string;
  lastSeenByUserId?: string;
  lastSeenEmail?: string;
};

type CompanyMembershipScopeRecord = ScopeMembershipRecord & {
  id?: string;
  userId?: string;
  userEmail?: string;
  createdAt?: string;
  updatedAt?: string;
  createdByUserId?: string;
  createdByEmail?: string;
};

type AssociatedCompanyInfo = {
  companyId: string;
  companyName?: string;
  organizationId?: string;
};

/**
 * Generate a short hash of a token for KV lookups
 */
async function hashToken(token: string): Promise<string> {
  const encoder = new TextEncoder();
  const data = encoder.encode(token);
  const hashBuffer = await crypto.subtle.digest('SHA-256', data);
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  return hashArray
    .slice(0, 16)
    .map(b => b.toString(16).padStart(2, '0'))
    .join('');
}

/**
 * Generate a unique device ID
 */
function generateDeviceId(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return `device_${Array.from(bytes)
    .map(b => b.toString(16).padStart(2, '0'))
    .join('')}`;
}

/**
 * Base64url encode (no padding, URL-safe)
 */
function base64urlEncode(input: string | Uint8Array): string {
  let base64: string;
  if (typeof input === 'string') {
    base64 = btoa(input);
  } else {
    let binary = '';
    for (let i = 0; i < input.length; i++) {
      binary += String.fromCharCode(input[i]);
    }
    base64 = btoa(binary);
  }
  return base64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '');
}

const REMOTE_WORKER_IDENTITY_PRIVATE_KEY_ENV = 'AGLIT_REMOTE_WORKER_IDENTITY_PRIVATE_KEY';
const REMOTE_WORKER_IDENTITY_ALGORITHM = 'RSA-SHA256';
const REMOTE_WORKER_IDENTITY_VERSION = 'v1';
let remoteWorkerIdentityPrivateKeyPromise: Promise<CryptoKey> | null = null;

function decodeBase64DerOrPem(input: string, pemLabel: string): Uint8Array {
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
}

async function importRemoteWorkerIdentityPrivateKey(env: Env): Promise<CryptoKey> {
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
}

function serializeTunnelRequestBody(body: unknown): string {
  if (body == null) {
    return '';
  }
  const canonicalizeJsonText = (value: string): string => {
    try {
      return JSON.stringify(JSON.parse(value));
    } catch {
      return value;
    }
  };
  if (typeof body === 'string') {
    return canonicalizeJsonText(body);
  }
  if (body instanceof Uint8Array) {
    let text = '';
    for (let index = 0; index < body.length; index += 1) {
      text += String.fromCharCode(body[index]);
    }
    return canonicalizeJsonText(text);
  }
  return JSON.stringify(body);
}

async function sha256Base64url(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return base64urlEncode(new Uint8Array(digest));
}

function buildRemoteWorkerIdentityPayload(input: {
  method: string;
  path: string;
  email: string;
  userId: string;
  authMode: string;
  timestamp: string;
  nonce: string;
  bodyHash: string;
}): string {
  return [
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
}

async function attachRemoteWorkerIdentityHeaders(
  env: Env,
  headers: Record<string, string>,
  input: {
    method: string;
    path: string;
    body?: unknown;
    email: string;
    userId: string;
    authMode: string;
  }
): Promise<void> {
  const privateKey = await importRemoteWorkerIdentityPrivateKey(env);
  const timestamp = String(Date.now());
  const nonceBytes = new Uint8Array(16);
  crypto.getRandomValues(nonceBytes);
  const nonce = Array.from(nonceBytes)
    .map(byte => byte.toString(16).padStart(2, '0'))
    .join('');
  const bodyHash = await sha256Base64url(serializeTunnelRequestBody(input.body));
  const payload = buildRemoteWorkerIdentityPayload({
    method: input.method,
    path: input.path,
    email: input.email.trim().toLowerCase(),
    userId: input.userId.trim(),
    authMode: input.authMode.trim().toLowerCase(),
    timestamp,
    nonce,
    bodyHash,
  });
  const signature = await crypto.subtle.sign(
    { name: 'RSASSA-PKCS1-v1_5' },
    privateKey,
    new TextEncoder().encode(payload)
  );

  headers['x-aglit-worker-identity-version'] = REMOTE_WORKER_IDENTITY_VERSION;
  headers['x-aglit-worker-identity-algorithm'] = REMOTE_WORKER_IDENTITY_ALGORITHM;
  headers['x-aglit-worker-identity-timestamp'] = timestamp;
  headers['x-aglit-worker-identity-nonce'] = nonce;
  headers['x-aglit-worker-identity-signature'] = btoa(
    String.fromCharCode(...new Uint8Array(signature))
  );
}

async function createSignedTunnelAuthHeaders(
  c: WorkerContext,
  input: {
    oauthEmail: string;
    userId: string;
    path: string;
    method: string;
    body?: unknown;
  }
): Promise<Record<string, string>> {
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    accept: 'application/json, text/plain, */*',
    'cf-access-authenticated-user-email': input.oauthEmail,
    'x-cloudflare-oauth-email': input.oauthEmail,
    'x-aglit-user-email': input.oauthEmail,
    'x-aglit-user-id': input.userId,
    'x-aglit-auth-mode': 'oauth',
  };
  const originalAuthorization = c.req.header('Authorization');
  if (originalAuthorization?.trim()) {
    headers.Authorization = originalAuthorization;
    headers['x-aglit-user-token'] = originalAuthorization.replace(/^Bearer\s+/i, '').trim();
    headers['X-Aglit-Authorization'] = originalAuthorization;
  }
  const originalCookie = c.req.header('Cookie') ?? c.req.header('cookie');
  if (originalCookie?.trim()) {
    headers.Cookie = originalCookie;
  }
  const originalUrl = new URL(c.req.url);
  headers['x-forwarded-host'] = originalUrl.host;
  headers['x-forwarded-proto'] = originalUrl.protocol.replace(':', '');
  headers['x-aglit-original-host'] = originalUrl.host;
  forwardRemoteUserToken(c, headers);
  await attachRemoteWorkerIdentityHeaders(c.env, headers, {
    method: input.method,
    path: input.path,
    body: input.body,
    email: input.oauthEmail,
    userId: input.userId,
    authMode: 'oauth',
  });
  console.log(
    `🔏 [Proxy] Signed worker identity: method=${input.method.toUpperCase()} path=${input.path} email=${input.oauthEmail.trim().toLowerCase()} userId=${input.userId.trim()} bodyHash=${await sha256Base64url(serializeTunnelRequestBody(input.body))}`
  );
  return headers;
}

/**
 * Import APNs .p8 key (PKCS#8 PEM format) as CryptoKey
 */
async function importAPNsKey(pemKey: string): Promise<CryptoKey> {
  // Remove PEM headers and whitespace
  const pemContents = pemKey
    .replace(/REDACTED PRIVATE KEY/, '')
    .replace(/\s/g, '');

  // Decode base64 to ArrayBuffer
  const binaryString = atob(pemContents);
  const bytes = new Uint8Array(binaryString.length);
  for (let i = 0; i < binaryString.length; i++) {
    bytes[i] = binaryString.charCodeAt(i);
  }

  // Import as ECDSA P-256 private key
  return crypto.subtle.importKey(
    'pkcs8',
    bytes.buffer,
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign']
  );
}

/**
 * Generate a JWT token for APNs authentication
 * Uses ES256 algorithm (ECDSA with P-256 and SHA-256)
 */
async function generateAPNsJWT(env: Env): Promise<string> {
  const header = {
    alg: 'ES256',
    kid: env.APNS_KEY_ID,
  };

  const now = Math.floor(Date.now() / 1000);
  const payload = {
    iss: env.APNS_TEAM_ID,
    iat: now,
  };

  // Base64url encode header and payload
  const encoder = new TextEncoder();
  const headerB64 = base64urlEncode(JSON.stringify(header));
  const payloadB64 = base64urlEncode(JSON.stringify(payload));
  const signatureInput = `${headerB64}.${payloadB64}`;

  // Import the private key
  const privateKey = await importAPNsKey(env.APNS_KEY);

  // Sign with ECDSA P-256 SHA-256
  const signature = await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    privateKey,
    encoder.encode(signatureInput)
  );

  // Convert signature from DER to raw format and base64url encode
  const signatureB64 = base64urlEncode(new Uint8Array(signature));

  return `${signatureInput}.${signatureB64}`;
}

/**
 * APNs payload structure with strong typing
 */
interface APNsPayload {
  aps: {
    alert: {
      title: string;
      body: string;
    };
    sound?: string;
    badge?: number;
    'mutable-content'?: number;
    /** Category identifier for actionable notifications - must match categories registered in the mobile app */
    category?: string;
  };
  /** Notification type (tool_approval_required, session_completed, etc.) */
  type?: string;
  /** Whether this is an actionable notification with full details */
  actionable?: boolean;
  /** URL to image for rich notifications (processed by Notification Service Extension) */
  imageUrl?: string;
  /** Agent ID for handling actions */
  agentId?: string;
  /** Agent display name */
  agentName?: string;
  /** Session ID for navigation */
  sessionId?: string;
  /** Tool execution ID for approval actions */
  id?: string;
  /** Tool name being executed */
  toolName?: string;
  /** Reason for tool execution */
  toolReason?: string;
  /** Deep link for app navigation */
  deepLink?: string;
  /** Additional custom data */
  [key: string]: unknown;
}

/**
 * Build a strongly-typed APNs payload from a PushNotificationPayload
 * This ensures all required fields are included, especially the category for actionable notifications
 */
function buildAPNsPayload(payload: PushNotificationPayload): APNsPayload {
  return {
    aps: {
      alert: {
        title: payload.title,
        body: payload.body,
      },
      sound: 'default',
      'mutable-content': 1,
      // Category MUST be set for iOS to show action buttons
      // This maps to notification categories registered in the mobile app
      ...(payload.category ? { category: payload.category } : {}),
    },
    // Spread notification data (agentId, sessionId, id, toolName, etc.)
    ...payload.data,
    // Include top-level fields
    type: payload.type,
    ...(payload.actionable !== undefined ? { actionable: payload.actionable } : {}),
    // Include image URL for rich notifications (processed by Notification Service Extension)
    ...(payload.imageUrl ? { imageUrl: payload.imageUrl } : {}),
  };
}

/**
 * Send a push notification via APNs
 */
async function sendAPNsNotification(
  env: Env,
  deviceToken: string,
  apnsPayload: APNsPayload
): Promise<{ success: boolean; apnsId?: string; error?: string; statusCode?: number }> {
  if (requiresSandboxInDevelopment(env)) {
    return {
      success: false,
      error: 'APNS sandbox must be enabled in development',
      statusCode: 503,
    };
  }

  const useSandbox = env.APNS_USE_SANDBOX === 'true';
  const host = useSandbox ? 'api.sandbox.push.apple.com' : 'api.push.apple.com';
  const url = `https://${host}/3/device/${deviceToken}`;

  try {
    const jwt = await generateAPNsJWT(env);

    const response = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `bearer ${jwt}`,
        'apns-topic': getAppleMobileBundleId(env),
        'apns-push-type': 'alert',
        'apns-priority': '10',
        'apns-expiration': '0',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(apnsPayload),
    });

    const apnsId = response.headers.get('apns-id') || undefined;

    if (response.ok) {
      return { success: true, apnsId, statusCode: response.status };
    }

    // Handle APNs error response
    let errorBody: { reason?: string } = {};
    try {
      errorBody = await response.json();
    } catch {
      // Ignore JSON parse errors
    }

    return {
      success: false,
      apnsId,
      error: errorBody.reason || `APNs returned ${response.status}`,
      statusCode: response.status,
    };
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Unknown error sending to APNs',
    };
  }
}

type FcmServiceAccount = {
  client_email: string;
  private_key: string;
  project_id: string;
  token_uri?: string;
};

let cachedFcmToken: { token: string; expiresAt: number; projectId: string } | null = null;

const normalizeServiceAccountKey = (privateKey: string): string => privateKey.replace(/\\n/g, '\n');

const resolveFcmServiceAccount = (env: Env): FcmServiceAccount | null => {
  if (env.FCM_SERVICE_ACCOUNT_JSON) {
    try {
      const parsed = JSON.parse(env.FCM_SERVICE_ACCOUNT_JSON) as FcmServiceAccount;
      if (!parsed.client_email || !parsed.private_key || !parsed.project_id) {
        return null;
      }
      return {
        client_email: parsed.client_email,
        private_key: normalizeServiceAccountKey(parsed.private_key),
        project_id: env.FCM_PROJECT_ID || parsed.project_id,
        token_uri: env.FCM_TOKEN_URI || parsed.token_uri,
      };
    } catch {
      return null;
    }
  }

  if (env.FCM_CLIENT_EMAIL && env.FCM_PRIVATE_KEY && env.FCM_PROJECT_ID) {
    return {
      client_email: env.FCM_CLIENT_EMAIL,
      private_key: normalizeServiceAccountKey(env.FCM_PRIVATE_KEY),
      project_id: env.FCM_PROJECT_ID,
      token_uri: env.FCM_TOKEN_URI,
    };
  }

  return null;
};

async function importServiceAccountKey(privateKeyPem: string): Promise<CryptoKey> {
  const pemContents = privateKeyPem
    .replace(/REDACTED PRIVATE KEY/, '')
    .replace(/\s/g, '');

  const binaryString = atob(pemContents);
  const bytes = new Uint8Array(binaryString.length);
  for (let i = 0; i < binaryString.length; i++) {
    bytes[i] = binaryString.charCodeAt(i);
  }

  return crypto.subtle.importKey(
    'pkcs8',
    bytes.buffer,
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['sign']
  );
}

async function generateFcmJwt(
  serviceAccount: FcmServiceAccount,
  tokenUri: string
): Promise<string> {
  const header = {
    alg: 'RS256',
    typ: 'JWT',
  };

  const now = Math.floor(Date.now() / 1000);
  const payload = {
    iss: serviceAccount.client_email,
    scope: 'https://www.googleapis.com/auth/firebase.messaging',
    aud: tokenUri,
    iat: now,
    exp: now + 3600,
  };

  const encoder = new TextEncoder();
  const headerB64 = base64urlEncode(JSON.stringify(header));
  const payloadB64 = base64urlEncode(JSON.stringify(payload));
  const signatureInput = `${headerB64}.${payloadB64}`;

  const privateKey = await importServiceAccountKey(serviceAccount.private_key);
  const signature = await crypto.subtle.sign(
    { name: 'RSASSA-PKCS1-v1_5' },
    privateKey,
    encoder.encode(signatureInput)
  );
  const signatureB64 = base64urlEncode(new Uint8Array(signature));

  return `${signatureInput}.${signatureB64}`;
}

async function getFcmAccessToken(env: Env): Promise<{ token: string; projectId: string } | null> {
  const serviceAccount = resolveFcmServiceAccount(env);
  if (!serviceAccount || !serviceAccount.project_id) {
    return null;
  }

  const now = Math.floor(Date.now() / 1000);
  if (cachedFcmToken && cachedFcmToken.expiresAt - 60 > now) {
    return { token: cachedFcmToken.token, projectId: cachedFcmToken.projectId };
  }

  const tokenUri = serviceAccount.token_uri || 'https://oauth2.googleapis.com/token';
  const jwt = await generateFcmJwt(serviceAccount, tokenUri);

  const response = await fetch(tokenUri, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: jwt,
    }).toString(),
  });

  if (!response.ok) {
    return null;
  }

  const body = (await response.json()) as { access_token?: string; expires_in?: number };
  if (!body.access_token || !body.expires_in) {
    return null;
  }

  cachedFcmToken = {
    token: body.access_token,
    expiresAt: now + body.expires_in,
    projectId: serviceAccount.project_id,
  };

  return { token: body.access_token, projectId: serviceAccount.project_id };
}

function buildFcmData(payload: PushNotificationPayload): Record<string, string> {
  const data: Record<string, string> = {
    title: payload.title,
    message: payload.body,
    type: payload.type,
  };

  if (payload.actionable !== undefined) {
    data.actionable = payload.actionable ? 'true' : 'false';
  }
  if (payload.category) {
    data.categoryId = payload.category;
  }
  if (payload.imageUrl) {
    data.imageUrl = payload.imageUrl;
  }

  const extraData = payload.data ?? {};
  for (const [key, value] of Object.entries(extraData)) {
    if (value === undefined || value === null) {
      continue;
    }
    if (key === 'encryptedPayload' && typeof value === 'object') {
      data.encryptedPayload = JSON.stringify(value);
      continue;
    }
    data[key] = typeof value === 'string' ? value : JSON.stringify(value);
  }

  const bodyPayload: Record<string, unknown> = {
    ...extraData,
    type: payload.type,
    title: payload.title,
    body: payload.body,
    message: payload.body,
    imageUrl: payload.imageUrl,
    categoryId: payload.category,
    actionable: payload.actionable,
  };
  data.body = JSON.stringify(bodyPayload);

  return data;
}

async function sendFcmNotification(
  env: Env,
  deviceToken: string,
  payload: PushNotificationPayload
): Promise<{ success: boolean; error?: string; statusCode?: number }> {
  const tokenInfo = await getFcmAccessToken(env);
  if (!tokenInfo) {
    return { success: false, error: 'FCM not configured on server' };
  }

  const url = `https://fcm.googleapis.com/v1/projects/${tokenInfo.projectId}/messages:send`;
  const data = buildFcmData(payload);

  const response = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${tokenInfo.token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      message: {
        token: deviceToken,
        data,
        android: {
          priority: 'HIGH',
        },
      },
    }),
  });

  if (response.ok) {
    return { success: true, statusCode: response.status };
  }

  let errorMessage = `FCM returned ${response.status}`;
  try {
    const errorBody = (await response.json()) as { error?: { message?: string } };
    if (errorBody.error?.message) {
      errorMessage = errorBody.error.message;
    }
  } catch {
    // Ignore JSON parse errors
  }

  return { success: false, error: errorMessage, statusCode: response.status };
}

/**
 * Validate custom tools from an agent archive.
 * Extracts defaults/tools/custom-tools.json and validates each tool's ID and name.
 *
 * @returns null if valid, or an array of validation errors
 */
function validateArchiveCustomTools(
  archiveBuffer: ArrayBuffer
): { field: string; message: string }[] | null {
  try {
    const files = unzipSync(new Uint8Array(archiveBuffer));

    // Find custom-tools.json
    const customToolsPath = 'defaults/tools/custom-tools.json';
    const customToolsData = files[customToolsPath];

    if (!customToolsData) {
      // No custom tools in archive - that's fine
      return null;
    }

    // Parse the JSON
    let customTools: Array<{
      id?: string;
      tool?: { id?: string; name?: string; normalizedName?: string };
    }>;
    try {
      const jsonStr = new TextDecoder().decode(customToolsData);
      customTools = JSON.parse(jsonStr);
    } catch {
      return [{ field: 'custom-tools.json', message: 'Invalid JSON in custom-tools.json' }];
    }

    if (!Array.isArray(customTools)) {
      return [{ field: 'custom-tools.json', message: 'custom-tools.json must be an array' }];
    }

    const errors: { field: string; message: string }[] = [];

    for (let i = 0; i < customTools.length; i++) {
      const record = customTools[i];

      // Only validate tool.normalizedName which is the user-visible name
      // IDs can contain hyphens, UUIDs, etc. - they just need to be unique
      if (record.tool?.normalizedName) {
        const nameResult = validateToolName(record.tool.normalizedName);
        if (!nameResult.valid) {
          errors.push({
            field: `customTools[${i}].tool.normalizedName`,
            message: nameResult.error || 'Invalid tool name format',
          });
        }
      }
    }

    return errors.length > 0 ? errors : null;
  } catch (error) {
    // If we can't parse the ZIP, return an error
    return [
      {
        field: 'archive',
        message: `Failed to parse archive: ${error instanceof Error ? error.message : 'Unknown error'}`,
      },
    ];
  }
}

const extractScenarioArtifacts = (
  archiveBuffer: ArrayBuffer
): { manifest: any[]; zipBuffer: ArrayBuffer } | null => {
  try {
    const files = unzipSync(new Uint8Array(archiveBuffer));
    const manifestEntry = files['defaults/scenarios/manifest.json'];
    const manifest: any[] = manifestEntry
      ? JSON.parse(new TextDecoder().decode(manifestEntry))
      : [];

    const scenarioEntries: Record<string, Uint8Array> = {};
    for (const [name, data] of Object.entries(files)) {
      if (name.startsWith('defaults/scenarios/')) {
        scenarioEntries[name] = data;
      }
    }

    if (Object.keys(scenarioEntries).length === 0) {
      return null;
    }

    const zipped = zipSync(scenarioEntries);
    const zipBuffer = zipped.buffer as ArrayBuffer;
    return {
      manifest: Array.isArray(manifest) ? manifest : [],
      zipBuffer,
    };
  } catch (error) {
    console.warn('⚠️ [AgentArchive] Failed to extract scenarios:', error);
    return null;
  }
};

const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

const DEFAULT_ALLOWED_TUNNEL_SUFFIXES = ['.trycloudflare.com', '.cfargotunnel.com'];
const RESERVED_TUNNEL_HOSTNAMES = new Set(['api.trycloudflare.com']);

const parseAllowedTunnelSuffixes = (env: Env): string[] => {
  const raw = env.ALLOWED_TUNNEL_HOST_SUFFIXES;
  if (typeof raw !== 'string' || raw.trim().length === 0) {
    return DEFAULT_ALLOWED_TUNNEL_SUFFIXES;
  }
  return raw
    .split(',')
    .map(value => value.trim().toLowerCase())
    .filter(Boolean);
};

const isAllowedTunnelHost = (hostname: string, env: Env): boolean => {
  const normalized = hostname.trim().toLowerCase();
  if (!normalized) {
    return false;
  }

  if (RESERVED_TUNNEL_HOSTNAMES.has(normalized)) {
    return false;
  }

  if (env.ENVIRONMENT !== 'production') {
    return true;
  }

  const allowSuffixes = parseAllowedTunnelSuffixes(env);
  return allowSuffixes.some(
    suffix => normalized === suffix.slice(1) || normalized.endsWith(suffix)
  );
};

const normalizeTunnelOrigin = (
  tunnelUrl: string | null | undefined,
  env: Env
): { origin: string | null; reason?: string } => {
  if (!tunnelUrl || typeof tunnelUrl !== 'string') {
    return { origin: null, reason: 'missing' };
  }

  try {
    const candidate = tunnelUrl.startsWith('http') ? tunnelUrl : `https://${tunnelUrl}`;
    const url = new URL(candidate);

    if (url.username || url.password) {
      return { origin: null, reason: 'credentials_in_url' };
    }
    if (url.pathname !== '/' || url.search || url.hash) {
      return { origin: null, reason: 'non_origin_url' };
    }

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

const ensureTunnelUrl = (tunnelUrl: string, env: Env): string => {
  const normalized = normalizeTunnelOrigin(tunnelUrl, env);
  return normalized.origin ?? tunnelUrl;
};

const buildTunnelPath = (tunnelUrl: string, path: string, env: Env): string => {
  const normalizedBase = ensureTunnelUrl(tunnelUrl, env);
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  return `${normalizedBase}${normalizedPath}`;
};

const loadUserTunnelRecord = async (
  c: WorkerContext,
  userId: string
): Promise<UserTunnelRecord | null> => {
  const tunnelDataStr = await c.env.USER_TUNNELS.get(userId, {
    type: 'text',
    cacheTtlBypass: true,
  } as any);

  if (!tunnelDataStr) {
    return null;
  }

  try {
    return JSON.parse(tunnelDataStr) as UserTunnelRecord;
  } catch (error) {
    console.error(`❌ [Proxy] Failed to parse tunnel data for user ${userId}:`, error);
    return null;
  }
};

const forwardRemoteSessionHeaders = async (
  c: WorkerContext,
  headers: Record<string, string>,
  options: { userId: string; requestedDeviceId?: string | null; endpoint: string }
): Promise<{ remoteSession: string | null; source: string }> => {
  // Check header first, then fall back to cookie
  let remoteSession =
    c.req.header('x-aglit-remote-session') ?? c.req.header('X-Aglit-Remote-Session') ?? null;
  let source = remoteSession ? 'header' : 'none';

  // If not in header, check the cookie (consistent with remote-chat-proxy-worker)
  if (!remoteSession) {
    const cookieHeader = c.req.header('Cookie') ?? c.req.header('cookie') ?? null;
    if (cookieHeader) {
      remoteSession =
        parseCookieValue(cookieHeader, 'aglit_remote_session') ??
        parseCookieValue(cookieHeader, 'aglit_remote_session_token');
      if (remoteSession) {
        source = 'cookie';
      }
    }
  }

  const requestedDeviceId = options.requestedDeviceId?.trim() || null;
  if (remoteSession && requestedDeviceId) {
    const mappedDeviceId = await loadRemoteSessionDeviceMapping(
      c.env,
      options.userId,
      remoteSession
    );
    if (mappedDeviceId && mappedDeviceId !== requestedDeviceId) {
      const replacementToken = await loadDeviceSessionTokenMapping(
        c.env,
        options.userId,
        requestedDeviceId
      );
      if (replacementToken) {
        const replacementMappedDeviceId = await loadRemoteSessionDeviceMapping(
          c.env,
          options.userId,
          replacementToken
        );
        if (replacementMappedDeviceId === requestedDeviceId) {
          infoLog('[UserManagement] Reusing cached session token for explicit device request', {
            endpoint: options.endpoint,
            requestedDeviceId,
            mappedDeviceId,
            source,
          });
          remoteSession = replacementToken;
          source = 'device-cache';
        } else {
          infoLog('[UserManagement] Dropping cross-device remote session token', {
            endpoint: options.endpoint,
            requestedDeviceId,
            mappedDeviceId,
            source,
            reason: 'cached-token-mismatch',
          });
          remoteSession = null;
          source = 'dropped-mismatch';
        }
      } else {
        // Never remap an explicit device request to another device via stale session cookie.
        // A mismatched session token must be ignored so the target device handles auth/2FA directly.
        infoLog('[UserManagement] Dropping cross-device remote session token', {
          endpoint: options.endpoint,
          requestedDeviceId,
          mappedDeviceId,
          source,
        });
        remoteSession = null;
        source = 'dropped-mismatch';
      }
    }
  }

  if (remoteSession) {
    headers['x-aglit-remote-session'] = remoteSession;
  }
  const nonce = c.req.header('x-aglit-request-nonce') ?? c.req.header('X-Aglit-Request-Nonce');
  const signature =
    c.req.header('x-aglit-request-signature') ?? c.req.header('X-Aglit-Request-Signature');
  const encrypted = c.req.header('x-aglit-encrypted') ?? c.req.header('X-Aglit-Encrypted');

  // Always forward request-signing headers when present.
  // Desktop can authenticate by signature even if the stale remote session token is dropped
  // during explicit cross-device routing.
  if (nonce) {
    headers['x-aglit-request-nonce'] = nonce;
  }
  if (signature) {
    headers['x-aglit-request-signature'] = signature;
  }
  if (encrypted) {
    headers['x-aglit-encrypted'] = encrypted;
  }
  return { remoteSession, source };
};

const logProxyAuthFailure = async (
  label: string,
  response: Response,
  userId: string
): Promise<void> => {
  try {
    const contentType = response.headers.get('content-type') ?? '';
    const isJson = contentType.toLowerCase().includes('application/json');
    const cloned = response.clone();
    if (isJson) {
      const payload = await cloned.json().catch(() => null);
      if (payload) {
        console.warn(`⚠️ [Proxy] ${label} auth failed for user ${userId}`, payload);
        return;
      }
    }
    const rawText = await cloned.text().catch(() => '');
    console.warn(`⚠️ [Proxy] ${label} auth failed for user ${userId}`, {
      status: response.status,
      contentType,
      bodyPreview: rawText.slice(0, 300),
    });
  } catch (error) {
    console.warn(`⚠️ [Proxy] ${label} auth failure logging errored for user ${userId}`, error);
  }
};

const TRANSIENT_TUNNEL_STATUSES = new Set([502, 503, 504, 520, 521, 522, 523, 524, 525, 526, 530]);
const isTransientTunnelStatus = (status: number): boolean => TRANSIENT_TUNNEL_STATUSES.has(status);
const CLOUDFLARE_ORIGIN_DNS_ERROR_CODE = /error code:\s*1016/i;
const CLOUDFLARE_ORIGIN_DNS_ERROR_TEXT = /origin dns error/i;

const buildProxyResponseSnippet = (responseText: string): string =>
  responseText.slice(0, 200).replace(/\s+/g, ' ').trim();

const isCloudflareOriginDnsError = (
  status: number,
  contentType: string,
  snippet: string
): boolean => {
  if (status !== 530) {
    return false;
  }

  const normalizedContentType = contentType.toLowerCase();
  const textLikeContentType =
    normalizedContentType.includes('text/plain') || normalizedContentType.includes('text/html');
  if (!textLikeContentType) {
    return false;
  }

  return (
    CLOUDFLARE_ORIGIN_DNS_ERROR_CODE.test(snippet) || CLOUDFLARE_ORIGIN_DNS_ERROR_TEXT.test(snippet)
  );
};

const selectPrimaryDevice = (devices: DeviceRegistration[]): DeviceRegistration | null => {
  if (!devices.length) {
    return null;
  }
  const sorted = [...devices].sort((a, b) => {
    const aTime = Date.parse(a.lastUpdated || a.registeredAt || '') || 0;
    const bTime = Date.parse(b.lastUpdated || b.registeredAt || '') || 0;
    return bTime - aTime;
  });
  return sorted[0];
};

const orderDevicesForFallback = (devices: DeviceRegistration[]): DeviceRegistration[] => {
  const primary = selectPrimaryDevice(devices);
  if (!primary) {
    return [];
  }
  const rest = devices.filter(device => device.deviceId !== primary.deviceId);
  return [primary, ...rest];
};

const findDeviceById = (record: UserTunnelRecord, deviceId: string): DeviceRegistration | null => {
  const trimmed = deviceId.trim();
  if (!trimmed) {
    return null;
  }

  if (record.devices && record.devices.length > 0) {
    return record.devices.find(device => device.deviceId === trimmed && device.enabled) ?? null;
  }

  return null;
};

const proxyDesktopWithDeviceFallback = async (
  c: WorkerContext,
  userId: string,
  tunnelRecord: UserTunnelRecord,
  devices: DeviceRegistration[],
  requestFactory: ProxyRequestFactory,
  logLabel: string
): Promise<ProxyAttemptRawResult> => {
  const orderedDevices = orderDevicesForFallback(devices);
  if (orderedDevices.length === 0) {
    return {
      ok: false,
      reason: 'missing',
      details: 'No enabled devices available',
    };
  }

  let lastError: ProxyAttemptRawResult | null = null;

  for (const device of orderedDevices) {
    const proxyResult = await proxyDesktopWithRetriesRaw(
      c,
      userId,
      {
        userId: tunnelRecord.userId,
        devices: [device],
      },
      requestFactory
    );

    if (!proxyResult.ok) {
      lastError = proxyResult;
      if (proxyResult.reason === 'missing' || proxyResult.reason === 'disabled') {
        return proxyResult;
      }
      continue;
    }

    const response = proxyResult.response;
    if (response.ok || !isTransientTunnelStatus(response.status)) {
      return proxyResult;
    }

    console.warn(
      `⚠️ [Proxy] ${logLabel} device ${device.deviceId} returned ${response.status}; trying next device`
    );
    await response.body?.cancel();
    lastError = {
      ok: false,
      reason: 'network',
      details: `Transient status ${response.status}`,
    };
  }

  return (
    lastError ?? {
      ok: false,
      reason: 'invalid',
      details: 'Unable to obtain valid response from any device',
    }
  );
};

const parseCookieValue = (cookieHeader: string | null, name: string): string | null => {
  if (!cookieHeader) {
    return null;
  }
  const parts = cookieHeader.split(';');
  for (const part of parts) {
    const [key, ...rest] = part.trim().split('=');
    if (key === name) {
      return rest.join('=');
    }
  }
  return null;
};

const SPOOF_TOKEN_COOKIE_NAME = 'aglit_spoof_token';

const appendRemoteChatDeviceCookie = (
  headers: Headers,
  requestUrl: string,
  deviceId: string | null | undefined
): void => {
  const normalizedDeviceId = deviceId?.trim();
  if (!normalizedDeviceId) {
    return;
  }
  const secureFlag = isSecureRequest(requestUrl) ? ' Secure;' : '';
  headers.append(
    'Set-Cookie',
    `${REMOTE_CHAT_DEVICE_COOKIE}=${encodeURIComponent(normalizedDeviceId)}; Path=/remote-access; HttpOnly;${secureFlag} SameSite=Strict; Max-Age=${REMOTE_CHAT_DEVICE_COOKIE_MAX_AGE_SECONDS}`
  );
};

const clearRemoteSessionCookies = (headers: Headers, requestUrl: string): void => {
  const secureFlag = isSecureRequest(requestUrl) ? ' Secure;' : '';
  let hostname: string | null = null;
  try {
    const parsed = new URL(requestUrl);
    hostname = parsed.hostname.trim().toLowerCase();
  } catch {
    hostname = null;
  }
  const isLocalHost = hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1';
  const domainPart = hostname && !isLocalHost ? ` Domain=${hostname};` : '';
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

const toHex = (bytes: ArrayBuffer): string =>
  Array.from(new Uint8Array(bytes))
    .map(byte => byte.toString(16).padStart(2, '0'))
    .join('');

const isScopeType = (value: string): value is AglitReferenceScopeType =>
  value === 'team' || value === 'organization' || value === 'company';

const isSourceType = (value: string): value is AglitReferenceSourceType =>
  value === 'local_path' || value === 'zip_url' || value === 'package';

const normalizeCompanyName = (value: string | null | undefined): string | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const normalized = value.trim().replace(/\s+/g, ' ');
  return normalized.length > 0 ? normalized : null;
};

const getManagedDeviceCompanies = (env: Env): ReadonlySet<string> => {
  const configured = (
    env.AGLIT_MANAGED_DEVICE_COMPANIES ||
    env.AGLIT_EXPERIMENTAL_PERSISTENT_WORKSPACE_COMPANIES ||
    ''
  )
    .split(',')
    .map(value => normalizeCompanyDomain(value))
    .filter((value): value is string => Boolean(value));
  return new Set(
    configured.length > 0 ? configured : Array.from(EXPERIMENTAL_PERSISTENT_WORKSPACE_COMPANIES)
  );
};

const normalizeCompanyDynamicWorkspaceDeviceConfig = (
  value: unknown
): CompanyDynamicWorkspaceDeviceConfig | null => {
  if (!value || typeof value !== 'object') {
    return null;
  }

  const record = value as Record<string, unknown>;
  const companyId = normalizeCompanyDomain(
    typeof record.companyId === 'string' ? record.companyId : null
  );
  if (!companyId) {
    return null;
  }

  const deviceMode =
    record.deviceMode === 'dynamic_vm' || record.deviceMode === 'static_device'
      ? record.deviceMode
      : null;
  if (!deviceMode) {
    return null;
  }

  return {
    companyId,
    enabled: record.enabled !== false,
    deviceMode,
    ...(typeof record.hostId === 'string' && record.hostId.trim().length > 0
      ? { hostId: record.hostId.trim() }
      : {}),
    ...(record.guestImage === 'ubuntu-desktop-stable' ? { guestImage: record.guestImage } : {}),
    ...(record.defaultResources && typeof record.defaultResources === 'object'
      ? { defaultResources: record.defaultResources as Partial<WorkspaceResourceSpec> }
      : {}),
    ...(record.autoCreateOnFirstAccess === true || record.autoCreateOnFirstAccess === false
      ? { autoCreateOnFirstAccess: record.autoCreateOnFirstAccess }
      : {}),
    ...(typeof record.tunnelBaseUrl === 'string' && record.tunnelBaseUrl.trim().length > 0
      ? { tunnelBaseUrl: record.tunnelBaseUrl.trim() }
      : {}),
    createdAt:
      typeof record.createdAt === 'string' && record.createdAt.trim().length > 0
        ? record.createdAt
        : new Date().toISOString(),
    updatedAt:
      typeof record.updatedAt === 'string' && record.updatedAt.trim().length > 0
        ? record.updatedAt
        : new Date().toISOString(),
  };
};

const normalizeWorkspaceDynamicWorkspaceDeviceConfig = (
  value: unknown
): WorkspaceDynamicWorkspaceDeviceConfig | null => {
  if (!value || typeof value !== 'object') {
    return null;
  }

  const record = value as Record<string, unknown>;
  const workspaceId =
    typeof record.workspaceId === 'string' && record.workspaceId.trim().length > 0
      ? record.workspaceId.trim()
      : null;
  if (!workspaceId) {
    return null;
  }

  const deviceMode =
    record.deviceMode === 'dynamic_vm' || record.deviceMode === 'static_device'
      ? record.deviceMode
      : null;
  if (!deviceMode) {
    return null;
  }

  return {
    workspaceId,
    ...(typeof record.companyId === 'string' && normalizeCompanyDomain(record.companyId)
      ? { companyId: normalizeCompanyDomain(record.companyId)! }
      : {}),
    enabled: record.enabled !== false,
    deviceMode,
    ...(typeof record.hostId === 'string' && record.hostId.trim().length > 0
      ? { hostId: record.hostId.trim() }
      : {}),
    ...(record.guestImage === 'ubuntu-desktop-stable' ? { guestImage: record.guestImage } : {}),
    ...(record.defaultResources && typeof record.defaultResources === 'object'
      ? { defaultResources: record.defaultResources as Partial<WorkspaceResourceSpec> }
      : {}),
    ...(record.autoCreateOnFirstAccess === true || record.autoCreateOnFirstAccess === false
      ? { autoCreateOnFirstAccess: record.autoCreateOnFirstAccess }
      : {}),
    ...(typeof record.tunnelBaseUrl === 'string' && record.tunnelBaseUrl.trim().length > 0
      ? { tunnelBaseUrl: record.tunnelBaseUrl.trim() }
      : {}),
    createdAt:
      typeof record.createdAt === 'string' && record.createdAt.trim().length > 0
        ? record.createdAt
        : new Date().toISOString(),
    updatedAt:
      typeof record.updatedAt === 'string' && record.updatedAt.trim().length > 0
        ? record.updatedAt
        : new Date().toISOString(),
  };
};

const getCompanyDynamicWorkspaceDeviceConfig = async (
  env: Env,
  companyId: string
): Promise<CompanyDynamicWorkspaceDeviceConfig | null> => {
  const normalizedCompanyId = normalizeCompanyDomain(companyId);
  if (!normalizedCompanyId || !env.SCOPED_REMOTE_DEVICES) {
    return null;
  }

  const raw =
    (await env.SCOPED_REMOTE_DEVICES.get(
      companyDynamicWorkspaceDeviceConfigKey(normalizedCompanyId)
    )) ||
    (await env.SCOPED_REMOTE_DEVICES.get(
      legacyCompanyDynamicWorkspaceDeviceConfigKey(normalizedCompanyId)
    ));
  if (!raw) {
    return null;
  }

  try {
    return normalizeCompanyDynamicWorkspaceDeviceConfig(JSON.parse(raw));
  } catch {
    return null;
  }
};

const getWorkspaceDynamicWorkspaceDeviceConfig = async (
  env: Env,
  workspaceId: string
): Promise<WorkspaceDynamicWorkspaceDeviceConfig | null> => {
  const normalizedWorkspaceId = workspaceId.trim();
  if (!normalizedWorkspaceId || !env.SCOPED_REMOTE_DEVICES) {
    return null;
  }

  const raw = await env.SCOPED_REMOTE_DEVICES.get(
    workspaceDynamicWorkspaceDeviceConfigKey(normalizedWorkspaceId)
  );
  if (!raw) {
    return null;
  }

  try {
    return normalizeWorkspaceDynamicWorkspaceDeviceConfig(JSON.parse(raw));
  } catch {
    return null;
  }
};

const getEffectiveDynamicWorkspaceDeviceConfig = async (
  env: Env,
  params: {
    companyId?: string | null;
    workspaceId?: string | null;
  }
): Promise<
  | {
      scope: 'workspace';
      config: WorkspaceDynamicWorkspaceDeviceConfig;
    }
  | {
      scope: 'company';
      config: CompanyDynamicWorkspaceDeviceConfig;
    }
  | null
> => {
  const normalizedWorkspaceId = params.workspaceId?.trim() || null;
  if (normalizedWorkspaceId) {
    const workspaceConfig = await getWorkspaceDynamicWorkspaceDeviceConfig(
      env,
      normalizedWorkspaceId
    );
    if (
      workspaceConfig &&
      workspaceConfig.enabled &&
      workspaceConfig.deviceMode === 'dynamic_vm' &&
      (!params.companyId ||
        !workspaceConfig.companyId ||
        workspaceConfig.companyId === normalizeCompanyDomain(params.companyId))
    ) {
      return {
        scope: 'workspace',
        config: workspaceConfig,
      };
    }
  }

  const normalizedCompanyId = normalizeCompanyDomain(params.companyId);
  if (!normalizedCompanyId) {
    return null;
  }

  const companyConfig = await getCompanyDynamicWorkspaceDeviceConfig(env, normalizedCompanyId);
  if (companyConfig && companyConfig.enabled && companyConfig.deviceMode === 'dynamic_vm') {
    return {
      scope: 'company',
      config: companyConfig,
    };
  }

  if (getManagedDeviceCompanies(env).has(normalizedCompanyId)) {
    return {
      scope: 'company',
      config: {
        companyId: normalizedCompanyId,
        enabled: true,
        deviceMode: 'dynamic_vm',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
    };
  }

  return null;
};

const resolveExperimentalPersistentWorkspaceScope = async (
  env: Env,
  authenticatedUser: AuthenticatedContextUser | undefined,
  query: {
    scopeType?: string | null;
    scopeId?: string | null;
    companyId?: string | null;
    workspaceId?: string | null;
  }
): Promise<
  | {
      ok: true;
      companyId: string;
    }
  | {
      ok: false;
      status: number;
      error: string;
    }
> => {
  const companyId = normalizeCompanyDomain(query.companyId || query.scopeId);
  const workspaceId =
    typeof query.workspaceId === 'string' && query.workspaceId.trim().length > 0
      ? query.workspaceId.trim()
      : null;
  const scopeType = (query.scopeType || '').trim();
  if (scopeType && scopeType !== 'company') {
    return {
      ok: false,
      status: 400,
      error: 'Experimental persistent workspaces currently support company scope only.',
    };
  }
  if (!companyId) {
    return {
      ok: false,
      status: 400,
      error: 'scopeType=company and scopeId are required.',
    };
  }
  if (!(await assertCanReadAglitScope(env, authenticatedUser, 'company', companyId))) {
    return {
      ok: false,
      status: 403,
      error: `You are not authorized to access company scoped workspaces for ${companyId}.`,
    };
  }
  if (
    !(await shouldRouteToPersistentVm(env, {
      companyId,
      workspaceId,
    }))
  ) {
    return {
      ok: false,
      status: 403,
      error: `Persistent workspace allocation is not enabled for ${companyId}.`,
    };
  }
  return {
    ok: true,
    companyId,
  };
};

const createExperimentalWorkspaceHostRegistration = async (
  env: Env,
  companyId?: string | null
): Promise<WorkspaceHostRegistration | null> => {
  const baseUrl =
    env.AGLIT_MANAGED_DEVICE_HOST_URL?.trim() ||
    env.AGLIT_EXPERIMENTAL_PERSISTENT_WORKSPACE_HOST_URL?.trim();
  if (!baseUrl) {
    return null;
  }
  const companyConfig =
    companyId && companyId.trim().length > 0
      ? await getCompanyDynamicWorkspaceDeviceConfig(env, companyId)
      : null;
  const hostId =
    companyConfig?.hostId?.trim() ||
    env.AGLIT_MANAGED_DEVICE_HOST_ID?.trim() ||
    env.AGLIT_EXPERIMENTAL_PERSISTENT_WORKSPACE_HOST_ID?.trim() ||
    'experimental-host';
  return {
    hostId,
    baseUrl,
    zone: 'experimental',
    displayName: 'Experimental Persistent Workspace Host',
    capacity: {
      cpuThreads: 20,
      memoryMb: 32768,
      diskGb: 1000,
      maxRunningWorkspaces: 8,
    },
    usage: {
      runningWorkspaces: 0,
      cpuThreadsReserved: 0,
      memoryMbReserved: 0,
      diskGbReserved: 0,
    },
    supportsSnapshots: true,
    supportedGuestImages: ['ubuntu-desktop-stable'],
    lastHeartbeatAt: new Date().toISOString(),
  };
};

const createExperimentalWorkspaceOrchestrator = async (
  env: Env
): Promise<{
  orchestrator: WorkspaceOrchestratorService;
  store: KvWorkspaceOrchestratorStore;
} | null> => {
  const host = await createExperimentalWorkspaceHostRegistration(env);
  if (!host) {
    return null;
  }
  const hostRegistry = new WorkspaceHostRegistryService();
  hostRegistry.registerHost(host);
  const store = new KvWorkspaceOrchestratorStore(env.USER_REGISTRY);
  const hostAuthToken =
    env.AGLIT_MANAGED_DEVICE_HOST_TOKEN?.trim() ||
    env.AGLIT_EXPERIMENTAL_PERSISTENT_WORKSPACE_HOST_TOKEN?.trim() ||
    null;
  return {
    orchestrator: new WorkspaceOrchestratorService(
      store,
      hostRegistry,
      new FetchWorkspaceHostAgentClient((input, init) => fetch(input, init), {
        authToken: hostAuthToken,
      })
    ),
    store,
  };
};

const buildExperimentalPersistentWorkspaceId = (userId: string): string =>
  `ws_${userId.replace(/[^a-z0-9]+/gi, '_').replace(/^_+|_+$/g, '') || 'user'}`;

const ensurePersistentWorkspaceForUser = async (params: {
  env: Env;
  authenticatedUser?: AuthenticatedContextUser;
  userId: string;
  companyId: string;
}): Promise<{
  workspace: WorkspaceRecord;
  allocated: boolean;
  started: boolean;
}> => {
  const wiring = await createExperimentalWorkspaceOrchestrator(params.env);
  if (!wiring) {
    throw new Error('Managed device host is not configured. Set AGLIT_MANAGED_DEVICE_HOST_URL.');
  }

  let existing = await wiring.store.getWorkspaceByAssignment(
    params.userId,
    'company',
    params.companyId
  );
  let allocated = false;
  let started = false;

  if (!existing) {
    const companyConfig = await getCompanyDynamicWorkspaceDeviceConfig(
      params.env,
      params.companyId
    );
    existing = await wiring.orchestrator.allocateWorkspace({
      userId: params.userId,
      workspaceId: buildExperimentalPersistentWorkspaceId(params.userId),
      assignmentScopeType: 'company',
      assignmentScopeId: params.companyId,
      ...(companyConfig?.guestImage ? { guestImage: companyConfig.guestImage } : {}),
      ...(companyConfig?.defaultResources ? { resources: companyConfig.defaultResources } : {}),
    });
    allocated = true;
  }

  let workspace = existing;
  if (
    workspace.state === 'allocated' ||
    workspace.state === 'stopped' ||
    workspace.state === 'suspended' ||
    workspace.state === 'failed'
  ) {
    workspace = await wiring.orchestrator.startWorkspace(workspace.workspaceId);
    started = true;
  } else {
    workspace = await wiring.orchestrator.refreshWorkspaceStatus(workspace.workspaceId);
  }

  if (params.authenticatedUser) {
    await syncExperimentalPersistentWorkspaceDeviceRegistration({
      env: params.env,
      authenticatedUser: params.authenticatedUser,
      companyId: params.companyId,
      workspace,
    });
  }

  return {
    workspace,
    allocated,
    started,
  };
};

const buildPhysicalDeviceRoutingTarget = (params: {
  deviceId: string;
  backingType?: 'host_machine' | 'persistent_vm';
  scopeType?: 'company' | 'organization' | 'team';
  scopeId?: string;
  workspaceId?: string | null;
  hostId?: string | null;
  vmExternalId?: string | null;
  state?: WorkspaceRecord['state'] | null;
  connectionInfo?: WorkspaceRecord['connectionInfo'] | null;
}): PhysicalDeviceWorkspaceRoutingTarget => ({
  targetType: 'physical_device',
  deviceId: params.deviceId.trim() || null,
  backingType: params.backingType ?? 'host_machine',
  scopeType: params.scopeType ?? null,
  scopeId: params.scopeId?.trim() || null,
  workspaceId: params.workspaceId ?? null,
  hostId: params.hostId ?? null,
  vmExternalId: params.vmExternalId ?? null,
  state: params.state ?? null,
  connectionInfo: params.connectionInfo ?? null,
});

const buildExperimentalPersistentDeviceId = (companyId: string, userId: string): string =>
  `vm-device:${normalizeCompanyDomain(companyId) || 'company'}:${userId.replace(/[^a-z0-9]+/gi, '_')}`;

const buildPersistentVmRoutingTarget = (
  companyId: string,
  userId: string,
  workspace: WorkspaceRecord | null
): PhysicalDeviceWorkspaceRoutingTarget =>
  buildPhysicalDeviceRoutingTarget({
    deviceId: buildExperimentalPersistentDeviceId(companyId, userId),
    backingType: 'persistent_vm',
    scopeType: 'company',
    scopeId: companyId,
    workspaceId: workspace?.workspaceId ?? null,
    hostId: workspace?.hostId ?? null,
    vmExternalId: workspace?.vmExternalId ?? null,
    state: workspace?.state ?? null,
    connectionInfo: workspace?.connectionInfo ?? null,
  });

const shouldRouteToPersistentVm = async (
  env: Env,
  params: {
    companyId?: string | null;
    workspaceId?: string | null;
  }
): Promise<boolean> => {
  const effectiveConfig = await getEffectiveDynamicWorkspaceDeviceConfig(env, params);
  const normalizedCompanyId =
    normalizeCompanyDomain(params.companyId) ||
    (effectiveConfig?.scope === 'workspace' ? effectiveConfig.config.companyId || null : null);
  if (!effectiveConfig || !normalizedCompanyId) {
    return false;
  }
  return (
    Boolean(await createExperimentalWorkspaceHostRegistration(env, normalizedCompanyId)) &&
    effectiveConfig.config.enabled &&
    effectiveConfig.config.deviceMode === 'dynamic_vm'
  );
};

const syncExperimentalPersistentWorkspaceDeviceRegistration = async (params: {
  env: Env;
  authenticatedUser: AuthenticatedContextUser;
  companyId: string;
  workspace: WorkspaceRecord;
}): Promise<void> => {
  const tunnelUrl = await resolveExperimentalPersistentWorkspaceTunnelUrlFromConfig(
    params.env,
    params.companyId,
    params.workspace
  );
  if (!tunnelUrl) {
    return;
  }

  await upsertScopedRemoteDevice(params.env, {
    actor: params.authenticatedUser,
    subject: params.authenticatedUser,
    scope: {
      scopeType: 'company',
      scopeId: params.companyId,
      companyId: params.companyId,
    },
    device: {
      deviceId: buildExperimentalPersistentDeviceId(params.companyId, params.authenticatedUser.id),
      deviceName: `${params.companyId} persistent workspace`,
      tunnelUrl,
      enabled: true,
      registeredAt: params.workspace.createdAt,
      lastSeen: params.workspace.lastSeenAt ?? params.workspace.updatedAt,
      lastUpdated: params.workspace.updatedAt,
    },
    roleUsed: 'aglit_employee',
  });
};

const resolveExperimentalPersistentWorkspaceTunnelUrlFromConfig = async (
  env: Env,
  companyId: string,
  workspace: WorkspaceRecord | null
): Promise<string | null> => {
  const companyConfig = await getCompanyDynamicWorkspaceDeviceConfig(env, companyId);
  if (companyConfig?.tunnelBaseUrl?.trim()) {
    return companyConfig.tunnelBaseUrl.trim();
  }

  const configuredTunnelUrl =
    env.AGLIT_MANAGED_DEVICE_TUNNEL_URL?.trim() ||
    env.AGLIT_EXPERIMENTAL_PERSISTENT_WORKSPACE_TUNNEL_URL?.trim();
  if (configuredTunnelUrl) {
    return configuredTunnelUrl;
  }

  const agentApiBaseUrl = workspace?.connectionInfo?.agentApiBaseUrl?.trim();
  if (agentApiBaseUrl) {
    try {
      return new URL(agentApiBaseUrl).origin;
    } catch {
      // Fall through to the next best source.
    }
  }

  const connectionUrl = workspace?.connectionInfo?.url?.trim();
  if (connectionUrl) {
    try {
      return new URL(connectionUrl).origin;
    } catch {
      // Fall through to the next best source.
    }
  }

  const hostUrl =
    env.AGLIT_MANAGED_DEVICE_HOST_URL?.trim() ||
    env.AGLIT_EXPERIMENTAL_PERSISTENT_WORKSPACE_HOST_URL?.trim();
  if (hostUrl) {
    try {
      return new URL(hostUrl).origin;
    } catch {
      return hostUrl;
    }
  }

  return null;
};

const getCompanyDirectoryKey = (companyDomain: string): string =>
  `${AGLIT_COMPANY_DIRECTORY_PREFIX}${companyDomain}`;

const resolveRegisteredCompany = async (
  env: Env,
  companyDomain: string
): Promise<{ companyId: string; companyName: string } | null> => {
  const normalizedDomain = normalizeCompanyDomain(companyDomain);
  if (!normalizedDomain) {
    return null;
  }
  const builtin = BUILTIN_COMPANY_ALLOWLIST.get(normalizedDomain);
  if (builtin) {
    return builtin;
  }

  const raw = await env.USER_REGISTRY.get(getCompanyDirectoryKey(normalizedDomain));
  if (!raw) {
    return null;
  }
  try {
    const parsed = JSON.parse(raw) as RegisteredCompanyDomain;
    const companyId = normalizeCompanyDomain(parsed.companyId) || normalizedDomain;
    const companyName = normalizeCompanyName(parsed.companyName) || companyId;
    return { companyId, companyName };
  } catch {
    return {
      companyId: normalizedDomain,
      companyName: normalizedDomain,
    };
  }
};

const upsertCompanyAllowlistDomain = async (
  env: Env,
  companyDomain: string,
  actor?: { userId?: string; email?: string },
  options?: { companyName?: string }
): Promise<void> => {
  const normalizedDomain = normalizeCompanyDomain(companyDomain);
  if (!normalizedDomain) {
    throw new Error('Invalid company domain.');
  }
  const normalizedCompanyName = normalizeCompanyName(options?.companyName);

  const key = getCompanyDirectoryKey(normalizedDomain);
  const existingRaw = await env.USER_REGISTRY.get(key);
  const nowIso = new Date().toISOString();
  if (existingRaw) {
    try {
      const existing = JSON.parse(existingRaw) as RegisteredCompanyDomain;
      const nextRecord: RegisteredCompanyDomain = {
        ...existing,
        domain: normalizedDomain,
        companyId: normalizedDomain,
        ...(normalizedCompanyName ? { companyName: normalizedCompanyName } : {}),
        lastSeenAt: nowIso,
        ...(actor?.userId ? { lastSeenByUserId: actor.userId } : {}),
        ...(actor?.email ? { lastSeenEmail: actor.email } : {}),
      };
      await env.USER_REGISTRY.put(key, JSON.stringify(nextRecord));
    } catch {
      const fallbackRecord: RegisteredCompanyDomain = {
        domain: normalizedDomain,
        companyId: normalizedDomain,
        ...(normalizedCompanyName ? { companyName: normalizedCompanyName } : {}),
        firstSeenAt: nowIso,
        ...(actor?.userId ? { firstSeenByUserId: actor.userId } : {}),
        ...(actor?.email ? { firstSeenEmail: actor.email } : {}),
        lastSeenAt: nowIso,
        ...(actor?.userId ? { lastSeenByUserId: actor.userId } : {}),
        ...(actor?.email ? { lastSeenEmail: actor.email } : {}),
      };
      await env.USER_REGISTRY.put(key, JSON.stringify(fallbackRecord));
    }
    return;
  }

  const record: RegisteredCompanyDomain = {
    domain: normalizedDomain,
    companyId: normalizedDomain,
    ...(normalizedCompanyName ? { companyName: normalizedCompanyName } : {}),
    firstSeenAt: nowIso,
    ...(actor?.userId ? { firstSeenByUserId: actor.userId } : {}),
    ...(actor?.email ? { firstSeenEmail: actor.email } : {}),
    lastSeenAt: nowIso,
    ...(actor?.userId ? { lastSeenByUserId: actor.userId } : {}),
    ...(actor?.email ? { lastSeenEmail: actor.email } : {}),
  };
  await env.USER_REGISTRY.put(key, JSON.stringify(record));
};

const registerCompanyDomainFromEmail = async (
  env: Env,
  email: string,
  actor?: { userId?: string; email?: string },
  options?: { companyName?: string }
): Promise<string> => {
  const companyDomain = normalizeCompanyDomain(getEmailDomain(email));
  if (!companyDomain) {
    throw new Error('A valid email is required to derive company domain.');
  }
  await upsertCompanyAllowlistDomain(env, companyDomain, actor, options);
  return companyDomain;
};

const isCompanyDomainRegistered = async (env: Env, companyDomain: string): Promise<boolean> => {
  const normalizedDomain = normalizeCompanyDomain(companyDomain);
  if (!normalizedDomain) {
    return false;
  }
  if (BUILTIN_COMPANY_ALLOWLIST.has(normalizedDomain)) {
    return true;
  }
  const existingRaw = await env.USER_REGISTRY.get(getCompanyDirectoryKey(normalizedDomain));
  return typeof existingRaw === 'string' && existingRaw.trim().length > 0;
};

const assertCompanyDomainAllowed = async (env: Env, companyDomain: string): Promise<void> => {
  const normalizedDomain = normalizeCompanyDomain(companyDomain);
  if (!normalizedDomain) {
    throw new Error('Invalid company domain.');
  }
  if (!(await isCompanyDomainRegistered(env, normalizedDomain))) {
    throw new Error(`Company domain ${normalizedDomain} is not allow-listed.`);
  }
};

const listCompanyMembershipsForUser = async (
  env: Env,
  userId: string
): Promise<CompanyMembershipScopeRecord[]> => {
  const normalizedUserId = typeof userId === 'string' ? userId.trim() : '';
  if (!normalizedUserId) {
    return [];
  }

  const prefix = `${COMPANY_MEMBERSHIP_USER_PREFIX}${normalizedUserId}:`;
  const listed = await env.USER_REGISTRY.list({ prefix, limit: 300 });
  const records: Array<CompanyMembershipScopeRecord | null> = await Promise.all(
    listed.keys.map(async (entry): Promise<CompanyMembershipScopeRecord | null> => {
      const raw = await env.USER_REGISTRY.get(entry.name);
      if (!raw) {
        return null;
      }
      try {
        const parsed = JSON.parse(raw) as CompanyMembershipScopeRecord;
        const inferred = inferMembershipFieldsFromUserKey(entry.name);
        const scopeType = parsed.scopeType ?? inferred.scopeType;
        const scopeId =
          typeof parsed.scopeId === 'string' && parsed.scopeId.trim().length > 0
            ? parsed.scopeId
            : inferred.scopeId;
        const role = parsed.role ?? inferred.role;
        if (
          typeof scopeType !== 'string' ||
          typeof scopeId !== 'string' ||
          scopeId.trim().length === 0 ||
          typeof parsed.companyId !== 'string' ||
          parsed.companyId.trim().length === 0 ||
          typeof role !== 'string'
        ) {
          return null;
        }
        return {
          ...parsed,
          scopeType,
          scopeId: scopeId.trim(),
          companyId: parsed.companyId.trim(),
          role,
          organizationId:
            typeof parsed.organizationId === 'string' && parsed.organizationId.trim().length > 0
              ? parsed.organizationId.trim()
              : undefined,
          teamId:
            typeof parsed.teamId === 'string' && parsed.teamId.trim().length > 0
              ? parsed.teamId.trim()
              : undefined,
        } satisfies CompanyMembershipScopeRecord;
      } catch {
        return null;
      }
    })
  );

  return records.filter((record): record is CompanyMembershipScopeRecord => record !== null);
};

const withImplicitCompanyMembership = async (
  env: Env,
  authenticatedUser: AuthenticatedContextUser,
  memberships: CompanyMembershipScopeRecord[]
): Promise<CompanyMembershipScopeRecord[]> => {
  const companyId = normalizeCompanyDomain(getEmailDomain(authenticatedUser.email));
  if (!companyId || !(await isCompanyDomainRegistered(env, companyId))) {
    return memberships;
  }

  const hasCompanyMembership = memberships.some(
    membership =>
      membership.scopeType === 'company' &&
      normalizeCompanyDomain(membership.companyId) === companyId
  );
  if (hasCompanyMembership) {
    return memberships;
  }

  return [
    {
      id: `implicit-company:${companyId}:${authenticatedUser.id}`,
      userId: authenticatedUser.id,
      userEmail: authenticatedUser.email,
      scopeType: 'company',
      scopeId: companyId,
      companyId,
      role: 'member',
      createdAt: '',
      updatedAt: '',
      createdByUserId: authenticatedUser.id,
      createdByEmail: authenticatedUser.email,
    },
    ...memberships,
  ];
};

const parseCompanyMembershipScopeRecordFromUserEntry = (
  key: string,
  raw: string
): CompanyMembershipScopeRecord | null => {
  try {
    const parsed = JSON.parse(raw) as CompanyMembershipScopeRecord;
    const inferred = inferMembershipFieldsFromUserKey(key);
    const inferredUserId =
      key.startsWith(COMPANY_MEMBERSHIP_USER_PREFIX) &&
      key.length > COMPANY_MEMBERSHIP_USER_PREFIX.length
        ? key.slice(COMPANY_MEMBERSHIP_USER_PREFIX.length).split(':')[0]?.trim() || undefined
        : undefined;
    const scopeType = parsed.scopeType ?? inferred.scopeType;
    const scopeId =
      typeof parsed.scopeId === 'string' && parsed.scopeId.trim().length > 0
        ? parsed.scopeId
        : inferred.scopeId;
    const role = parsed.role ?? inferred.role;
    const companyId =
      typeof parsed.companyId === 'string' && parsed.companyId.trim().length > 0
        ? parsed.companyId.trim()
        : '';
    if (
      typeof scopeType !== 'string' ||
      typeof scopeId !== 'string' ||
      scopeId.trim().length === 0 ||
      !companyId ||
      typeof role !== 'string'
    ) {
      return null;
    }
    return {
      ...parsed,
      scopeType,
      scopeId: scopeId.trim(),
      companyId,
      userId:
        typeof parsed.userId === 'string' && parsed.userId.trim().length > 0
          ? parsed.userId.trim()
          : inferredUserId,
      userEmail:
        typeof parsed.userEmail === 'string' && parsed.userEmail.trim().length > 0
          ? parsed.userEmail.trim().toLowerCase()
          : undefined,
      role,
      organizationId:
        typeof parsed.organizationId === 'string' && parsed.organizationId.trim().length > 0
          ? parsed.organizationId.trim()
          : undefined,
      teamId:
        typeof parsed.teamId === 'string' && parsed.teamId.trim().length > 0
          ? parsed.teamId.trim()
          : undefined,
    } satisfies CompanyMembershipScopeRecord;
  } catch {
    return null;
  }
};

const listAllCompanyMemberships = async (env: Env): Promise<CompanyMembershipScopeRecord[]> => {
  const records: CompanyMembershipScopeRecord[] = [];
  let cursor: string | undefined;

  do {
    const listed = await env.USER_REGISTRY.list({
      prefix: COMPANY_MEMBERSHIP_USER_PREFIX,
      limit: 1000,
      ...(cursor ? { cursor } : {}),
    });

    const rows = await Promise.all(
      listed.keys.map(async entry => {
        const raw = await env.USER_REGISTRY.get(entry.name);
        if (!raw) {
          return null;
        }
        return parseCompanyMembershipScopeRecordFromUserEntry(entry.name, raw);
      })
    );
    for (const row of rows) {
      if (row) {
        records.push(row);
      }
    }

    cursor = listed.list_complete ? undefined : listed.cursor;
  } while (cursor);

  return records;
};

const membershipFallsWithinScope = (
  membership: CompanyMembershipScopeRecord,
  scope: {
    scopeType: 'company' | 'organization' | 'team';
    scopeId: string;
    companyId: string;
    organizationId?: string;
    teamId?: string;
  }
): boolean => {
  if (normalizeCompanyDomain(membership.companyId) !== normalizeCompanyDomain(scope.companyId)) {
    return false;
  }

  if (scope.scopeType === 'company') {
    return true;
  }

  if (scope.scopeType === 'organization') {
    const membershipOrganizationId =
      membership.organizationId ||
      (membership.scopeType === 'organization' ? membership.scopeId : undefined);
    return membershipOrganizationId === scope.organizationId;
  }

  const membershipTeamId =
    membership.teamId || (membership.scopeType === 'team' ? membership.scopeId : undefined);
  return membershipTeamId === scope.teamId;
};

const listRemoteDeviceRegistrationsForScope = async (
  env: Env,
  scope: {
    scopeType: 'company' | 'organization' | 'team';
    scopeId: string;
    companyId: string;
    organizationId?: string;
    teamId?: string;
  },
  options?: {
    includeDisabled?: boolean;
  }
): Promise<RemoteDeviceRegistrationListRow[]> => {
  const memberships = await listAllCompanyMemberships(env);
  const scopedUsers = new Map<string, { userId: string; email?: string }>();

  for (const membership of memberships) {
    if (!membershipFallsWithinScope(membership, scope)) {
      continue;
    }
    if (!membership.userId) {
      continue;
    }
    const userId = membership.userId.trim();
    if (!userId) {
      continue;
    }
    const existing = scopedUsers.get(userId);
    if (!existing) {
      scopedUsers.set(userId, {
        userId,
        email: membership.userEmail,
      });
      continue;
    }
    if (!existing.email && membership.userEmail) {
      scopedUsers.set(userId, {
        userId,
        email: membership.userEmail,
      });
    }
  }

  const personalRegistrations = (
    await Promise.all(
      Array.from(scopedUsers.values()).map(async scopedUser => {
        const existingStr = await env.USER_TUNNELS.get(scopedUser.userId, {
          type: 'text',
          cacheTtlBypass: true,
        } as any);
        if (!existingStr) {
          return [];
        }
        let personalRecord: UserTunnelRecord | null = null;
        try {
          personalRecord = JSON.parse(existingStr) as UserTunnelRecord;
        } catch {
          personalRecord = null;
        }
        if (!personalRecord) {
          return [];
        }
        const subject = {
          id: scopedUser.userId,
          userId: scopedUser.userId,
          email: scopedUser.email || '',
          firstName: '',
          lastName: '',
        } satisfies AuthenticatedContextUser;
        return getStoredDevices(personalRecord)
          .filter(device => options?.includeDisabled || device.enabled !== false)
          .map(device => toPersonalDeviceRegistrationRow(subject, device));
      })
    )
  ).flat();

  const scopedRegistrations = (await listScopedRemoteDevicesForScope(env, scope, options)).map(
    toScopedDeviceRegistrationRow
  );

  return [...personalRegistrations, ...scopedRegistrations].sort(
    (left, right) => getDeviceSortTimestamp(right) - getDeviceSortTimestamp(left)
  );
};

const resolveCurrentDeviceActingContext = async (
  c: WorkerContext,
  authenticatedUser: AuthenticatedContextUser
): Promise<{
  actor: AuthenticatedContextUser;
  subject: AuthenticatedContextUser;
  memberships: CompanyMembershipScopeRecord[];
}> => {
  const authContext = c.get('authContext') as AuthContext | undefined;
  const actor = authContext?.actor ?? authenticatedUser;
  const subject = authContext?.subject ?? authenticatedUser;
  const memberships = await withImplicitCompanyMembership(
    c.env,
    subject,
    await listCompanyMembershipsForUser(c.env, subject.id)
  );
  return {
    actor,
    subject,
    memberships,
  };
};

const scopedRemoteDeviceScopePrefix = (
  scopeType: 'company' | 'organization' | 'team',
  scopeId: string
): string => `workspace-device:scope:${scopeType}:${scopeId}:`;

const buildScopedRemoteDeviceScopePrefixes = (
  memberships: CompanyMembershipScopeRecord[]
): string[] => {
  const prefixes = new Set<string>();

  for (const membership of memberships) {
    const normalizedCompanyId = normalizeCompanyDomain(membership.companyId || '');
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

const listScopedRemoteDeviceRegistrationsForUser = async (
  env: Env,
  userId: string,
  options?: {
    includeDisabled?: boolean;
  }
): Promise<ScopedRemoteDeviceListRow[]> => {
  if (!env.SCOPED_REMOTE_DEVICES) {
    return [];
  }

  const memberships = await listCompanyMembershipsForUser(env, userId);
  const scopePrefixes = buildScopedRemoteDeviceScopePrefixes(memberships);
  if (scopePrefixes.length === 0) {
    return [];
  }

  const deduped = new Map<string, ScopedRemoteDeviceListRow>();

  for (const prefix of scopePrefixes) {
    const listed = await env.SCOPED_REMOTE_DEVICES.list({ prefix, limit: 200 });
    const rows = await Promise.all(
      listed.keys.map(async entry => {
        const raw = await env.SCOPED_REMOTE_DEVICES?.get(entry.name);
        if (!raw) {
          return null;
        }
        try {
          return normalizeScopedRemoteDeviceListRow(JSON.parse(raw), entry.name);
        } catch {
          return null;
        }
      })
    );

    for (const row of rows) {
      if (!row || (!options?.includeDisabled && row.enabled === false)) {
        continue;
      }
      const dedupeKey = `${row.scopeType || 'unknown'}:${row.scopeId || ''}:${row.deviceId}`;
      const existing = deduped.get(dedupeKey);
      if (!existing || getDeviceSortTimestamp(row) > getDeviceSortTimestamp(existing)) {
        deduped.set(dedupeKey, row);
      }
    }
  }

  // Inject centrally managed VM demo devices only when no real company-scoped
  // devices are registered for that company.
  for (const membership of memberships) {
    const companyId = normalizeCompanyDomain(membership.companyId || '');
    if (!companyId) {
      continue;
    }
    const hasRealCompanyScopedDevice = Array.from(deduped.values()).some(
      row =>
        row.scopeType === 'company' &&
        normalizeCompanyDomain(row.scopeId || '') === companyId &&
        row.ownerUserId !== HARDCODED_DEMO_OWNER_USER_ID
    );
    if (hasRealCompanyScopedDevice) {
      continue;
    }
    for (const row of buildHardcodedCompanyVmRows(env, companyId, companyId)) {
      const dedupeKey = `${row.scopeType || 'unknown'}:${row.scopeId || ''}:${row.deviceId}`;
      const existing = deduped.get(dedupeKey);
      if (!existing || getDeviceSortTimestamp(row) > getDeviceSortTimestamp(existing)) {
        deduped.set(dedupeKey, row);
      }
    }
  }

  return Array.from(deduped.values()).sort(
    (left, right) => getDeviceSortTimestamp(right) - getDeviceSortTimestamp(left)
  );
};

const listScopedRemoteDevicesForUser = async (
  env: Env,
  userId: string
): Promise<ScopedRemoteDeviceListRow[]> => {
  const rows = await listScopedRemoteDeviceRegistrationsForUser(env, userId);
  const deduped = new Map<string, ScopedRemoteDeviceListRow>();
  for (const row of rows) {
    const existing = deduped.get(row.deviceId);
    if (!existing || getDeviceSortTimestamp(row) > getDeviceSortTimestamp(existing)) {
      deduped.set(row.deviceId, row);
    }
  }
  return Array.from(deduped.values()).sort(
    (left, right) => getDeviceSortTimestamp(right) - getDeviceSortTimestamp(left)
  );
};

const loadScopedSharedDeviceForUser = async (
  env: Env,
  userId: string,
  deviceId: string
): Promise<ScopedRemoteDeviceListRow | null> => {
  if (!env.SCOPED_REMOTE_DEVICES) {
    return null;
  }

  const normalizedDeviceId = deviceId.trim();
  if (!normalizedDeviceId) {
    return null;
  }

  const memberships = await listCompanyMembershipsForUser(env, userId);
  const scopePrefixes = buildScopedRemoteDeviceScopePrefixes(memberships);
  for (const prefix of scopePrefixes) {
    const raw = await env.SCOPED_REMOTE_DEVICES.get(`${prefix}device:${normalizedDeviceId}`);
    if (!raw) {
      continue;
    }
    try {
      const parsed = normalizeScopedRemoteDeviceListRow(
        JSON.parse(raw),
        `${prefix}device:${normalizedDeviceId}`
      );
      if (parsed && parsed.enabled !== false) {
        return parsed;
      }
    } catch {
      continue;
    }
  }

  for (const membership of memberships) {
    const companyId = normalizeCompanyDomain(membership.companyId || '');
    if (!companyId) {
      continue;
    }
    const hardcoded = getHardcodedCompanyVmRowByDeviceId(
      env,
      companyId,
      companyId,
      normalizedDeviceId
    );
    if (hardcoded && hardcoded.enabled !== false) {
      return hardcoded;
    }
  }

  return null;
};

const loadCompanyScopedSharedDeviceForEmailDomain = async (
  env: Env,
  email: string | null | undefined,
  deviceId: string
): Promise<ScopedRemoteDeviceListRow | null> => {
  const normalizedDeviceId = deviceId.trim();
  const companyId = normalizeCompanyDomain(getEmailDomain(email));
  if (!normalizedDeviceId || !companyId) {
    return null;
  }

  const registeredCompany = await resolveRegisteredCompany(env, companyId);
  const scopeId = normalizeCompanyDomain(registeredCompany?.companyId) || companyId;
  if (!scopeId) {
    return null;
  }

  if (!env.SCOPED_REMOTE_DEVICES) {
    const hardcoded = getHardcodedCompanyVmRowByDeviceId(env, scopeId, scopeId, normalizedDeviceId);
    return hardcoded;
  }

  const key = `${scopedRemoteDeviceScopePrefix('company', scopeId)}device:${normalizedDeviceId}`;
  const raw = await env.SCOPED_REMOTE_DEVICES.get(key);
  if (!raw) {
    return null;
  }

  try {
    const parsed = normalizeScopedRemoteDeviceListRow(JSON.parse(raw), key);
    if (parsed && parsed.enabled !== false) {
      return parsed;
    }
  } catch {
    // Fall through to hardcoded fallback.
  }

  return getHardcodedCompanyVmRowByDeviceId(env, scopeId, scopeId, normalizedDeviceId);
};

const loadScopedSharedDeviceByDeviceId = async (
  env: Env,
  deviceId: string
): Promise<ScopedRemoteDeviceListRow | null> => {
  const normalizedDeviceId = deviceId.trim();
  if (!normalizedDeviceId) {
    return null;
  }

  if (!env.SCOPED_REMOTE_DEVICES) {
    return getHardcodedCompanyVmRowByDeviceId(env, 'aglit.ai', 'aglit.ai', normalizedDeviceId);
  }

  const listed = await env.SCOPED_REMOTE_DEVICES.list({
    prefix: 'workspace-device:scope:',
    limit: 500,
  });

  for (const entry of listed.keys) {
    if (!entry.name.endsWith(`device:${normalizedDeviceId}`)) {
      continue;
    }

    const raw = await env.SCOPED_REMOTE_DEVICES.get(entry.name);
    if (!raw) {
      continue;
    }

    try {
      const parsed = normalizeScopedRemoteDeviceListRow(JSON.parse(raw), entry.name);
      if (parsed && parsed.enabled !== false) {
        return parsed;
      }
    } catch {
      continue;
    }
  }

  return getHardcodedCompanyVmRowByDeviceId(env, 'aglit.ai', 'aglit.ai', normalizedDeviceId);
};

const resolveRemoteComputerContext = async (
  c: WorkerContext,
  options: {
    viewer: AuthenticatedContextUser;
    requestedDeviceId?: string | null;
    endpoint: string;
  }
): Promise<RemoteComputerContext | null> => {
  const requestedDeviceId = options.requestedDeviceId?.trim() || null;
  const directTunnelRecord = await loadUserTunnelRecord(c, options.viewer.id);

  if (!requestedDeviceId) {
    if (!directTunnelRecord) {
      return null;
    }
    const enabledDevices = getEnabledDevices(directTunnelRecord);
    const deviceRecord = enabledDevices.length === 1 ? enabledDevices[0] : null;
    return {
      viewerUserId: options.viewer.id,
      viewerEmail: options.viewer.email,
      selectedDeviceId: null,
      ownerUserId: options.viewer.id,
      ownerEmail: options.viewer.email,
      isSharedDevice: false,
      tunnelRecord: directTunnelRecord,
      deviceRecord,
      sharedDeviceRecord: null,
    };
  }

  const directDevice = directTunnelRecord
    ? findDeviceById(directTunnelRecord, requestedDeviceId)
    : null;
  if (directTunnelRecord && directDevice) {
    return {
      viewerUserId: options.viewer.id,
      viewerEmail: options.viewer.email,
      selectedDeviceId: requestedDeviceId,
      ownerUserId: options.viewer.id,
      ownerEmail: options.viewer.email,
      isSharedDevice: false,
      tunnelRecord: directTunnelRecord,
      deviceRecord: directDevice,
      sharedDeviceRecord: null,
    };
  }

  const sharedDeviceRecord =
    (await loadScopedSharedDeviceForUser(c.env, options.viewer.id, requestedDeviceId)) ??
    (await loadCompanyScopedSharedDeviceForEmailDomain(
      c.env,
      options.viewer.email,
      requestedDeviceId
    )) ??
    (await loadScopedSharedDeviceByDeviceId(c.env, requestedDeviceId));
  const sharedOwnerUserId = sharedDeviceRecord?.ownerUserId?.trim() || '';

  if (!sharedDeviceRecord || !sharedOwnerUserId) {
    return directTunnelRecord
      ? {
          viewerUserId: options.viewer.id,
          viewerEmail: options.viewer.email,
          selectedDeviceId: requestedDeviceId,
          ownerUserId: options.viewer.id,
          ownerEmail: options.viewer.email,
          isSharedDevice: false,
          tunnelRecord: directTunnelRecord,
          deviceRecord: null,
          sharedDeviceRecord: null,
        }
      : null;
  }

  if (sharedOwnerUserId === options.viewer.id && directTunnelRecord) {
    return {
      viewerUserId: options.viewer.id,
      viewerEmail: options.viewer.email,
      selectedDeviceId: requestedDeviceId,
      ownerUserId: options.viewer.id,
      ownerEmail: options.viewer.email,
      isSharedDevice: false,
      tunnelRecord: directTunnelRecord,
      deviceRecord: findDeviceById(directTunnelRecord, requestedDeviceId) ?? null,
      sharedDeviceRecord,
    };
  }

  const ownerTunnelRecord = await loadUserTunnelRecord(c, sharedOwnerUserId);
  const ownerDevice = ownerTunnelRecord
    ? findDeviceById(ownerTunnelRecord, requestedDeviceId)
    : null;
  if (!ownerTunnelRecord || !ownerDevice) {
    return directTunnelRecord
      ? {
          viewerUserId: options.viewer.id,
          viewerEmail: options.viewer.email,
          selectedDeviceId: requestedDeviceId,
          ownerUserId: options.viewer.id,
          ownerEmail: options.viewer.email,
          isSharedDevice: false,
          tunnelRecord: directTunnelRecord,
          deviceRecord: null,
          sharedDeviceRecord,
        }
      : null;
  }

  infoLog(
    `🧭 [RemoteComputer] Resolved shared device owner for ${options.endpoint}: viewer=${options.viewer.id} owner=${sharedOwnerUserId} device=${requestedDeviceId}`
  );

  return {
    viewerUserId: options.viewer.id,
    viewerEmail: options.viewer.email,
    selectedDeviceId: requestedDeviceId,
    ownerUserId: sharedOwnerUserId,
    ownerEmail: sharedDeviceRecord.ownerEmail?.trim() || null,
    isSharedDevice: true,
    tunnelRecord: ownerTunnelRecord,
    deviceRecord: ownerDevice,
    sharedDeviceRecord,
  };
};

const listScopedRemoteDevicesForScope = async (
  env: Env,
  scope: {
    scopeType: 'company' | 'organization' | 'team';
    scopeId: string;
  },
  options?: {
    includeDisabled?: boolean;
  }
): Promise<ScopedRemoteDeviceListRow[]> => {
  if (!env.SCOPED_REMOTE_DEVICES) {
    return [];
  }

  const prefix = scopedRemoteDeviceScopePrefix(scope.scopeType, scope.scopeId);
  const listed = await env.SCOPED_REMOTE_DEVICES.list({ prefix, limit: 200 });
  const rows = await Promise.all(
    listed.keys.map(async entry => {
      const raw = await env.SCOPED_REMOTE_DEVICES?.get(entry.name);
      if (!raw) {
        return null;
      }
      try {
        return normalizeScopedRemoteDeviceListRow(JSON.parse(raw), entry.name);
      } catch {
        return null;
      }
    })
  );
  return rows
    .filter((row): row is ScopedRemoteDeviceListRow => {
      return Boolean(row && (options?.includeDisabled || row.enabled !== false));
    })
    .sort((left, right) => getDeviceSortTimestamp(right) - getDeviceSortTimestamp(left));
};

const scopedRemoteDeviceKey = (
  scopeType: 'company' | 'organization' | 'team',
  scopeId: string,
  deviceId: string
): string => `${scopedRemoteDeviceScopePrefix(scopeType, scopeId)}device:${deviceId}`;

const buildHardcodedCompanyVmRows = (
  env: Env,
  scopeId: string,
  companyId: string
): ScopedRemoteDeviceListRow[] => {
  const nowIso = new Date().toISOString();
  return getManagedDeviceRegistryVmEntries(env).map(device => ({
    deviceId: device.deviceId,
    deviceName: device.deviceName,
    agentEmailBoxes: HARDCODED_DEMO_AGENT_EMAIL_BOXES,
    enabled: true,
    scopeType: 'company',
    scopeId,
    companyId,
    ownerUserId: HARDCODED_DEMO_OWNER_USER_ID,
    ownerEmail: HARDCODED_DEMO_OWNER_EMAIL,
    registeredAt: nowIso,
    lastSeen: nowIso,
    lastUpdated: nowIso,
  }));
};

const getHardcodedCompanyVmRowByDeviceId = (
  env: Env,
  scopeId: string,
  companyId: string,
  deviceId: string
): ScopedRemoteDeviceListRow | null => {
  const normalizedDeviceId = deviceId.trim();
  const aliasedDeviceId = normalizeHardcodedCompanyVmDeviceId(normalizedDeviceId);
  if (!aliasedDeviceId) {
    return null;
  }
  const match = getManagedDeviceRegistryVmEntries(env).find(
    device => device.deviceId === aliasedDeviceId
  );
  if (!match) {
    return null;
  }
  const nowIso = new Date().toISOString();
  return {
    deviceId: match.deviceId,
    deviceName: match.deviceName,
    agentEmailBoxes: HARDCODED_DEMO_AGENT_EMAIL_BOXES,
    enabled: true,
    scopeType: 'company',
    scopeId,
    companyId,
    ownerUserId: HARDCODED_DEMO_OWNER_USER_ID,
    ownerEmail: HARDCODED_DEMO_OWNER_EMAIL,
    registeredAt: nowIso,
    lastSeen: nowIso,
    lastUpdated: nowIso,
  };
};

const resolveCompanyScopedRemoteDeviceScopeForUser = async (
  env: Env,
  authenticatedUser: AuthenticatedContextUser | undefined
): Promise<{
  scopeType: 'company';
  scopeId: string;
  companyId: string;
} | null> => {
  const companyDomain = normalizeCompanyDomain(getEmailDomain(authenticatedUser?.email));
  if (!companyDomain) {
    return null;
  }

  const registeredCompany = await resolveRegisteredCompany(env, companyDomain);
  if (!registeredCompany) {
    return null;
  }

  const scopeId = normalizeCompanyDomain(registeredCompany.companyId) || companyDomain;
  return scopeId
    ? {
        scopeType: 'company',
        scopeId,
        companyId: scopeId,
      }
    : null;
};

const upsertScopedRemoteDevice = async (
  env: Env,
  params: {
    actor: AuthenticatedContextUser | undefined;
    subject: AuthenticatedContextUser | undefined;
    scope: {
      scopeType: 'company' | 'organization' | 'team';
      scopeId: string;
      companyId: string;
      organizationId?: string;
      teamId?: string;
    };
    device: Pick<
      DeviceRegistration,
      | 'deviceId'
      | 'deviceName'
      | 'agentEmailBoxes'
      | 'appVersion'
      | 'platform'
      | 'specs'
      | 'tunnelUrl'
      | 'enabled'
      | 'registeredAt'
      | 'lastSeen'
      | 'lastUpdated'
    >;
    roleUsed?: MemberRole | 'aglit_employee';
  }
): Promise<void> => {
  if (!env.SCOPED_REMOTE_DEVICES) {
    return;
  }

  const normalizedDeviceId =
    typeof params.device.deviceId === 'string' ? params.device.deviceId.trim() : '';
  const agentEmailBoxes = normalizeAgentEmailBoxes(params.device.agentEmailBoxes);
  const platform = normalizeRegisteredDevicePlatform(params.device.platform);
  const specs = normalizeRegisteredDeviceSpecs(params.device.specs);
  if (!normalizedDeviceId) {
    return;
  }

  const key = scopedRemoteDeviceKey(
    params.scope.scopeType,
    params.scope.scopeId,
    normalizedDeviceId
  );
  if (params.device.enabled === false) {
    await env.SCOPED_REMOTE_DEVICES.delete(key);
    infoLog(
      `🧹 [UserManagement] Removed scoped ${params.scope.scopeType} device ${normalizedDeviceId} from ${params.scope.scopeId}`
    );
    return;
  }

  await env.SCOPED_REMOTE_DEVICES.put(
    key,
    JSON.stringify({
      deviceId: normalizedDeviceId,
      deviceName: params.device.deviceName,
      ...(agentEmailBoxes ? { agentEmailBoxes } : {}),
      ...(typeof params.device.appVersion === 'string' && params.device.appVersion.trim().length > 0
        ? { appVersion: params.device.appVersion.trim() }
        : {}),
      ...(platform ? { platform } : {}),
      ...(specs ? { specs } : {}),
      tunnelUrl: params.device.tunnelUrl,
      enabled: true,
      registeredAt: params.device.registeredAt,
      lastSeen: params.device.lastSeen,
      lastUpdated: params.device.lastUpdated,
      scopeType: params.scope.scopeType,
      scopeId: params.scope.scopeId,
      companyId: params.scope.companyId,
      organizationId: params.scope.organizationId,
      teamId: params.scope.teamId,
      ownerUserId: params.subject?.id,
      ownerEmail: params.subject?.email,
      registeredByUserId: params.actor?.id,
      registeredByEmail: params.actor?.email,
      registeredByRole: params.roleUsed,
    })
  );
  infoLog(
    `🛰️ [UserManagement] Synced scoped ${params.scope.scopeType} device ${normalizedDeviceId} into ${params.scope.scopeId}`
  );
};

const resolveScopedDeviceManagementContext = async (
  c: WorkerContext,
  authenticatedUser: AuthenticatedContextUser,
  input: {
    scopeType?: 'company' | 'organization' | 'team';
    scopeId?: string;
    companyId?: string;
    organizationId?: string;
    teamId?: string;
  }
): Promise<
  | {
      ok: true;
      acting: {
        actor: AuthenticatedContextUser;
        subject: AuthenticatedContextUser;
        memberships: CompanyMembershipScopeRecord[];
      };
      scope: {
        scopeType: 'company' | 'organization' | 'team';
        scopeId: string;
        companyId: string;
        organizationId?: string;
        teamId?: string;
      };
      roleUsed: MemberRole | 'aglit_employee';
    }
  | {
      ok: false;
      status: 400 | 403 | 404;
      error: string;
      message: string;
    }
> => {
  const acting = await resolveCurrentDeviceActingContext(c, authenticatedUser);
  const isImpersonating =
    acting.actor.id !== acting.subject.id ||
    acting.actor.email.trim().toLowerCase() !== acting.subject.email.trim().toLowerCase();
  const scope = input.scopeType
    ? normalizeCompanyScopeDescriptor({
        scopeType: input.scopeType,
        scopeId: input.scopeId || '',
        companyId: input.companyId,
        organizationId: input.organizationId,
        teamId: input.teamId,
      })
    : null;
  if (!scope) {
    return {
      ok: false,
      status: 400,
      error: 'Bad Request',
      message:
        'A valid scope is required. organization scopes require companyId; team scopes require companyId and organizationId.',
    };
  }

  const roleUsed =
    !isImpersonating && hasAglitInternalAdminAccess(acting.actor.email)
      ? 'aglit_employee'
      : resolveApprovalRoleForScope(
          acting.memberships,
          scope,
          resolveRequiredApprovalRole(scope.scopeType)
        );
  if (!roleUsed) {
    return {
      ok: false,
      status: 403,
      error: 'Forbidden',
      message: `Admin access is required to manage devices for ${scope.scopeType} scope ${scope.scopeId}.`,
    };
  }

  return {
    ok: true,
    acting,
    scope,
    roleUsed,
  };
};

const deleteScopedRemoteDeviceForUser = async (
  env: Env,
  authenticatedUser: AuthenticatedContextUser | undefined,
  deviceId: string
): Promise<void> => {
  if (!env.SCOPED_REMOTE_DEVICES) {
    return;
  }

  const normalizedDeviceId = typeof deviceId === 'string' ? deviceId.trim() : '';
  if (!normalizedDeviceId) {
    return;
  }

  const scope = await resolveCompanyScopedRemoteDeviceScopeForUser(env, authenticatedUser);
  if (!scope) {
    return;
  }

  await env.SCOPED_REMOTE_DEVICES.delete(
    scopedRemoteDeviceKey(scope.scopeType, scope.scopeId, normalizedDeviceId)
  );
  infoLog(
    `🧹 [UserManagement] Removed scoped company device ${normalizedDeviceId} from ${scope.scopeId}`
  );
};

const deleteScopedRemoteDevicesForUserRecord = async (
  env: Env,
  authenticatedUser: AuthenticatedContextUser | undefined,
  record: UserTunnelRecord | null
): Promise<void> => {
  if (!record) {
    return;
  }

  const deviceIds = new Set<string>();
  for (const device of record.devices ?? []) {
    const normalizedDeviceId = typeof device.deviceId === 'string' ? device.deviceId.trim() : '';
    if (normalizedDeviceId) {
      deviceIds.add(normalizedDeviceId);
    }
  }

  if (
    typeof record.tunnelUrl === 'string' &&
    record.tunnelUrl.trim().length > 0 &&
    !deviceIds.has('legacy')
  ) {
    deviceIds.add('legacy');
  }

  await Promise.all(
    Array.from(deviceIds.values()).map(deviceId =>
      deleteScopedRemoteDeviceForUser(env, authenticatedUser, deviceId)
    )
  );
};

const inferMembershipFieldsFromUserKey = (
  key: string
): {
  scopeType?: CompanyMembershipScopeRecord['scopeType'];
  scopeId?: string;
  role?: MemberRole;
} => {
  if (!key.startsWith(COMPANY_MEMBERSHIP_USER_PREFIX)) {
    return {};
  }
  const parts = key.slice(COMPANY_MEMBERSHIP_USER_PREFIX.length).split(':');
  if (parts.length < 4) {
    return {};
  }
  const [, scopeTypeRaw, scopeIdRaw, roleRaw] = parts;
  const scopeType =
    scopeTypeRaw === 'company' || scopeTypeRaw === 'organization' || scopeTypeRaw === 'team'
      ? scopeTypeRaw
      : undefined;
  const role =
    roleRaw === 'company_admin' ||
    roleRaw === 'organization_admin' ||
    roleRaw === 'team_admin' ||
    roleRaw === 'member'
      ? roleRaw
      : undefined;

  return {
    scopeType,
    scopeId: scopeIdRaw?.trim() || undefined,
    role,
  };
};

const resolveAssociatedCompanyForUser = async (
  env: Env,
  authenticatedUser: AuthenticatedContextUser
): Promise<AssociatedCompanyInfo | null> => {
  const companyId = normalizeCompanyDomain(getEmailDomain(authenticatedUser.email));
  if (!companyId) {
    return null;
  }

  const registeredCompany = await resolveRegisteredCompany(env, companyId);
  if (!registeredCompany) {
    return null;
  }

  const memberships = await listCompanyMembershipsForUser(env, authenticatedUser.id);
  const matchingMemberships = memberships.filter(
    membership =>
      normalizeCompanyDomain(membership.companyId) === companyId &&
      typeof membership.organizationId === 'string' &&
      membership.organizationId.trim().length > 0
  );
  const sortedOrganizationIds =
    matchingMemberships.length > 0
      ? matchingMemberships
          .sort((a, b) => Date.parse(b.updatedAt || '') - Date.parse(a.updatedAt || ''))
          .map(membership => membership.organizationId?.trim() || '')
      : [];
  const organizationId =
    sortedOrganizationIds.find(
      value => value.length > 0 && value.toLowerCase() !== DEFAULT_COMPANY_SCOPE_ID.toLowerCase()
    ) || sortedOrganizationIds.find(value => value.length > 0);

  return {
    companyId: registeredCompany.companyId,
    companyName: registeredCompany.companyName,
    ...(organizationId ? { organizationId } : {}),
  };
};

const assertCanReadAglitScope = async (
  env: Env,
  authenticatedUser: AuthenticatedContextUser | undefined,
  scopeType: AglitReferenceScopeType,
  scopeId: string
): Promise<boolean> => {
  if (!authenticatedUser?.email) {
    return false;
  }
  const memberships = await withImplicitCompanyMembership(
    env,
    authenticatedUser,
    await listCompanyMembershipsForUser(env, authenticatedUser.id)
  );
  return hasAglitScopeReadAccess(authenticatedUser, memberships, scopeType, scopeId);
};

const assertCanAdminAglitScope = async (
  env: Env,
  authenticatedUser: AuthenticatedContextUser | undefined,
  scope: {
    scopeType: AglitReferenceScopeType;
    scopeId: string;
    companyId: string;
    organizationId?: string;
    teamId?: string;
  }
): Promise<boolean> => {
  if (!authenticatedUser?.email) {
    return false;
  }
  if (hasAglitInternalAdminAccess(authenticatedUser.email)) {
    return true;
  }
  const memberships = await listCompanyMembershipsForUser(env, authenticatedUser.id);
  return hasAglitScopeAdminAccess(memberships, scope);
};

const buildAglitReferenceKey = (
  scopeType: AglitReferenceScopeType,
  scopeId: string,
  workspaceId: string
): string => `${AGLIT_REFERENCE_PREFIX}${scopeType}:${scopeId}:${workspaceId}`;

const buildAglitReferenceByIdKey = (workspaceId: string): string =>
  `${AGLIT_REFERENCE_BY_ID_PREFIX}${workspaceId}`;

const buildAglitReferenceScopePrefix = (
  scopeType: AglitReferenceScopeType,
  scopeId: string
): string => `${AGLIT_REFERENCE_PREFIX}${scopeType}:${scopeId}:`;

const normalizeAglitReferenceIdentityString = (value: string | null | undefined): string | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim().toLowerCase();
  return trimmed.length > 0 ? trimmed : null;
};

const buildAglitReferenceLogicalIdentityKey = (params: {
  slug?: string | null;
  sourceType?: string | null;
  source?: string | null;
}): string | null => {
  const normalizedSlug = normalizeAglitReferenceIdentityString(params.slug);
  if (normalizedSlug) {
    return `slug:${normalizedSlug}`;
  }

  const normalizedSourceType = normalizeAglitReferenceIdentityString(params.sourceType);
  const normalizedSource = normalizeAglitReferenceIdentityString(params.source);
  if (normalizedSourceType && normalizedSource) {
    return `source:${normalizedSourceType}:${normalizedSource}`;
  }

  return null;
};

const findExistingAglitReferenceForLogicalWorkspace = async (
  env: Env,
  params: {
    scopeType: AglitReferenceScopeType;
    scopeId: string;
    workspaceId: string;
    slug?: string | null;
    sourceType?: string | null;
    source?: string | null;
  }
): Promise<AglitScopedReference | null> => {
  const identityKey = buildAglitReferenceLogicalIdentityKey(params);
  if (!identityKey) {
    return null;
  }

  const references = await listAglitReferencesForScope(env, params.scopeType, params.scopeId);
  const normalizedWorkspaceId = params.workspaceId.trim();
  return (
    references.find(reference => {
      if (!reference?.id || reference.id.trim() === normalizedWorkspaceId) {
        return false;
      }
      return (
        buildAglitReferenceLogicalIdentityKey({
          slug: reference.slug,
          sourceType: reference.sourceType,
          source: reference.source,
        }) === identityKey
      );
    }) || null
  );
};

const syncAglitReferenceByIdIndex = async (
  env: Env,
  referenceKey: string,
  workspaceId: string
): Promise<void> => {
  const normalizedWorkspaceId = workspaceId.trim();
  if (!normalizedWorkspaceId) {
    return;
  }
  await env.USER_REGISTRY.put(buildAglitReferenceByIdKey(normalizedWorkspaceId), referenceKey);
};

const removeAglitReferenceByIdIndex = async (env: Env, workspaceId: string): Promise<void> => {
  const normalizedWorkspaceId = workspaceId.trim();
  if (!normalizedWorkspaceId) {
    return;
  }
  await env.USER_REGISTRY.delete(buildAglitReferenceByIdKey(normalizedWorkspaceId));
};

const buildAglitArtifactKey = (
  scopeType: AglitReferenceScopeType,
  scopeId: string,
  workspaceId: string,
  checksum: string
): string =>
  `${AGLIT_ARTIFACT_PREFIX}${scopeType}/${encodeURIComponent(scopeId)}/${encodeURIComponent(workspaceId)}/${checksum}.zip`;

const buildAglitArtifactDownloadUrl = (
  requestUrl: string,
  workspaceId: string,
  scopeType: AglitReferenceScopeType,
  scopeId: string
): string => {
  const url = new URL(requestUrl);
  url.pathname = `/api/users/me/workspaces/${encodeURIComponent(workspaceId)}/artifact`;
  url.search = '';
  url.searchParams.set('scopeType', scopeType);
  url.searchParams.set('scopeId', scopeId);
  return url.toString();
};

const decodeArtifactPublishMetadata = (
  headerValue: string | null | undefined
): Record<string, unknown> => {
  if (typeof headerValue !== 'string' || headerValue.trim().length === 0) {
    return {};
  }
  try {
    const decoded = Buffer.from(headerValue.trim(), 'base64').toString('utf8');
    const parsed = JSON.parse(decoded);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
};

const sha256Hex = async (value: ArrayBuffer): Promise<string> => {
  const digest = await crypto.subtle.digest('SHA-256', value);
  return toHex(digest);
};

const createAglitReferenceId = async (seed: string): Promise<string> => {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(seed));
  return `aglref_${toHex(digest).slice(0, 12)}`;
};

const createAglitReferenceAuditEntry = (params: {
  authenticatedUser: AuthenticatedContextUser;
  action: AglitReferenceAction;
  summary: string;
  changedFields?: string[];
}): AglitReferenceAuditEntry => {
  const nowIso = new Date().toISOString();
  const randomSuffix = crypto.randomUUID().replace(/-/g, '').slice(0, 12);
  return {
    id: `agraud_${randomSuffix}`,
    timestamp: nowIso,
    action: params.action,
    summary: params.summary,
    changedFields: Array.isArray(params.changedFields)
      ? Array.from(new Set(params.changedFields.filter(Boolean)))
      : [],
    actorUserId: params.authenticatedUser.id,
    actorEmail: params.authenticatedUser.email,
  };
};

const appendAglitReferenceAuditEntry = (
  existing: AglitReferenceAuditEntry[] | undefined,
  entry: AglitReferenceAuditEntry
): AglitReferenceAuditEntry[] => {
  const previous = Array.isArray(existing) ? existing : [];
  return [entry, ...previous].slice(0, MAX_AGLIT_REFERENCE_AUDIT_ENTRIES);
};

const extractAglitReferenceChangedFields = (
  previous: AglitScopedReference | null,
  next: AglitScopedReference
): string[] => {
  if (!previous) {
    return ['created'];
  }

  const trackedFields: Array<keyof AglitScopedReference> = [
    'scopeType',
    'scopeId',
    'sourceType',
    'source',
    'slug',
    'displayName',
    'version',
    'checksum',
    'idPrefix',
    'enabled',
    'lastIndexedAt',
    'lastError',
    'artifactKey',
    'artifactSha256',
    'artifactSizeBytes',
    'metadata',
  ];
  const changed: string[] = [];
  for (const field of trackedFields) {
    if (JSON.stringify(previous[field]) !== JSON.stringify(next[field])) {
      changed.push(String(field));
    }
  }
  return changed;
};

const hasActivePaidAglitUploadPlan = (user: User | null | undefined): boolean => {
  if (!user) {
    return false;
  }

  if (
    user.plan !== 'Pro' &&
    user.plan !== 'Business' &&
    user.plan !== 'EnterpriseBasic' &&
    user.plan !== 'EnterprisePro'
  ) {
    return false;
  }

  if (
    typeof user.planExpirationDate === 'number' &&
    Number.isFinite(user.planExpirationDate) &&
    user.planExpirationDate <= Date.now()
  ) {
    return false;
  }

  return true;
};

const canUploadScopedAglitArtifact = async (
  userService: UserInformationService,
  authenticatedUser: AuthenticatedContextUser | undefined
): Promise<boolean> => {
  if (!authenticatedUser?.email) {
    return false;
  }

  if (hasAglitInternalAdminAccess(authenticatedUser.email)) {
    return true;
  }

  let userRecord: User | null = null;
  try {
    const lookup = await userService.getUser(authenticatedUser.id);
    userRecord = lookup.user;
  } catch {
    try {
      userRecord = await userService.getUserByEmail(authenticatedUser.email);
    } catch {
      userRecord = null;
    }
  }

  return hasActivePaidAglitUploadPlan(userRecord);
};

const listAglitReferencesForScope = async (
  env: Env,
  scopeType: AglitReferenceScopeType,
  scopeId: string
): Promise<AglitScopedReference[]> => {
  const listed = await env.USER_REGISTRY.list({
    prefix: buildAglitReferenceScopePrefix(scopeType, scopeId),
    limit: 1000,
  });

  const records = await Promise.all(
    listed.keys.map(async key => {
      const raw = await env.USER_REGISTRY.get(key.name);
      if (!raw) {
        return null;
      }
      try {
        return JSON.parse(raw) as AglitScopedReference;
      } catch {
        return null;
      }
    })
  );

  return records
    .filter((record): record is AglitScopedReference => !!record)
    .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
};

const normalizeReferenceCriterion = (value: string | null | undefined): string | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim().toLowerCase();
  return trimmed.length > 0 ? trimmed : null;
};

const toMetadataRecord = (value: unknown): Record<string, unknown> | null => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null;
  }
  return value as Record<string, unknown>;
};

const readReferenceCriteria = (
  reference: AglitScopedReference
): { companyId: string | null; organizationId: string | null; teamId: string | null } => {
  const metadata = toMetadataRecord(reference.metadata);
  const metadataCompanyId =
    typeof metadata?.companyId === 'string'
      ? normalizeReferenceCriterion(metadata.companyId)
      : null;
  const metadataOrganizationId =
    typeof metadata?.organizationId === 'string'
      ? normalizeReferenceCriterion(metadata.organizationId)
      : null;
  const metadataTeamId =
    typeof metadata?.teamId === 'string' ? normalizeReferenceCriterion(metadata.teamId) : null;
  const scopeId = normalizeReferenceCriterion(reference.scopeId);

  return {
    companyId: metadataCompanyId || (reference.scopeType === 'company' ? scopeId : null) || null,
    organizationId:
      metadataOrganizationId || (reference.scopeType === 'organization' ? scopeId : null) || null,
    teamId: metadataTeamId || (reference.scopeType === 'team' ? scopeId : null) || null,
  };
};

const matchesRequestedAglitCriteria = (
  reference: AglitScopedReference,
  filters: { companyId?: string; organizationId?: string; teamId?: string }
): boolean => {
  const criteria = readReferenceCriteria(reference);
  const normalizedCompanyId = normalizeReferenceCriterion(filters.companyId) || null;
  const normalizedOrganizationId = normalizeReferenceCriterion(filters.organizationId) || null;
  const normalizedTeamId = normalizeReferenceCriterion(filters.teamId) || null;

  if (normalizedCompanyId && criteria.companyId !== normalizedCompanyId) {
    return false;
  }
  if (normalizedOrganizationId && criteria.organizationId !== normalizedOrganizationId) {
    return false;
  }
  if (normalizedTeamId && criteria.teamId !== normalizedTeamId) {
    return false;
  }
  return true;
};

const hashRemoteSessionToken = async (token: string): Promise<string | null> => {
  const trimmed = token.trim();
  if (!trimmed) {
    return null;
  }
  try {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(trimmed));
    return toHex(digest);
  } catch (error) {
    console.warn('[UserManagement] Failed to hash remote session token', error);
    return null;
  }
};

const buildRemoteSessionDeviceKey = (userId: string, tokenHash: string): string =>
  `${REMOTE_SESSION_DEVICE_PREFIX}${userId}:${tokenHash}`;

const loadRemoteSessionDeviceMapping = async (
  env: Env,
  userId: string,
  sessionToken: string
): Promise<string | null> => {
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
    console.warn('[UserManagement] Failed to load remote-session->device mapping', error);
  }
  return null;
};

const buildDeviceSessionTokenKey = (userId: string, deviceId: string): string =>
  `${DEVICE_SESSION_TOKEN_PREFIX}${userId}:${deviceId}`;

const loadDeviceSessionTokenMapping = async (
  env: Env,
  userId: string,
  deviceId: string
): Promise<string | null> => {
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
    console.warn('[UserManagement] Failed to load device->session mapping', error);
  }
  return null;
};

const storeDeviceSessionTokenMapping = async (
  env: Env,
  userId: string,
  deviceId: string,
  sessionToken: string
): Promise<void> => {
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
    console.warn('[UserManagement] Failed to persist device->session mapping', error);
  }
};

const forwardRemoteUserToken = (c: WorkerContext, headers: Record<string, string>): void => {
  const existingAuth = headers.Authorization?.trim();
  if (existingAuth) {
    return;
  }
  const cookieHeader = c.req.header('Cookie') ?? c.req.header('cookie') ?? null;
  const accessToken = parseCookieValue(cookieHeader, 'aglit_access_token');
  if (!accessToken) {
    return;
  }
  const bearer = `Bearer ${accessToken}`;
  headers.Authorization = bearer;
  headers['X-Aglit-Authorization'] = bearer;
  headers['X-Aglit-User-Token'] = accessToken;
  if (!headers.Cookie) {
    headers.Cookie = `aglit_access_token=${encodeURIComponent(accessToken)}`;
  }
};

type AgentArchiveMetadata = {
  contentType?: string;
  uploadedAt: string;
  size: number;
  filename?: string;
  /** The local agent ID from the desktop app (may contain user-defined names) */
  localAgentId?: string;
};

type AgentPictureMetadata = {
  contentType: string;
  uploadedAt: string;
  size: number;
};

const proxyDesktopWithRetries = async (
  c: WorkerContext,
  userId: string,
  initialTunnelData: UserTunnelRecord,
  requestFactory: ProxyRequestFactory
): Promise<ProxyAttemptResult> => {
  let tunnelData: UserTunnelRecord | null = initialTunnelData;
  const pinnedDeviceId =
    tunnelData?.devices && tunnelData.devices.length === 1 ? tunnelData.devices[0].deviceId : null;

  for (let attempt = 1; attempt <= MAX_TUNNEL_PROXY_ATTEMPTS; attempt++) {
    if (!tunnelData) {
      return {
        ok: false,
        reason: 'missing',
        details: 'Tunnel mapping is unavailable',
      };
    }

    // Get tunnel URL from first enabled device
    const effectiveDevice = getEnabledDevices(tunnelData)[0];
    const effectiveTunnelUrl = effectiveDevice?.tunnelUrl;
    if (!effectiveTunnelUrl) {
      return {
        ok: false,
        reason: 'missing',
        details: 'No tunnel URL available',
      };
    }

    const normalizedTunnel = normalizeTunnelOrigin(effectiveTunnelUrl, c.env);
    if (!normalizedTunnel.origin) {
      return {
        ok: false,
        reason: 'invalid',
        details: `Invalid tunnel URL (${normalizedTunnel.reason ?? 'unknown'})`,
      };
    }

    const { url, init } = requestFactory(normalizedTunnel.origin);
    infoLog(
      `🔁 [Proxy] Attempt ${attempt}/${MAX_TUNNEL_PROXY_ATTEMPTS} for user ${userId} to ${url}`
    );

    try {
      const response = await fetch(url, {
        ...init,
        headers: { ...(init.headers || {}) },
      });
      const responseText = await response.text();
      const contentType = response.headers.get('content-type') ?? '';
      const isJsonContent = /json/i.test(contentType);
      const snippet = buildProxyResponseSnippet(responseText);
      const transientTunnelStatus = isTransientTunnelStatus(response.status);
      const cloudflareOriginDnsError = isCloudflareOriginDnsError(
        response.status,
        contentType,
        snippet
      );
      const transientTunnelResponse = transientTunnelStatus || cloudflareOriginDnsError;

      if (isJsonContent) {
        try {
          const data = JSON.parse(responseText);
          return {
            ok: true,
            status: response.status,
            data,
          };
        } catch (parseError) {
          console.error(
            `❌ [Proxy] Failed to parse JSON from ${url} (attempt ${attempt}):`,
            snippet
          );
        }
      } else if (transientTunnelResponse) {
        console.warn(`[Proxy] Transient tunnel response from ${url} (attempt ${attempt}):`, {
          status: response.status,
          contentType,
          snippet,
        });
      } else {
        console.error(`[Proxy] Unexpected content-type from ${url} (attempt ${attempt}):`, {
          status: response.status,
          contentType,
          snippet,
        });
      }

      if (attempt === MAX_TUNNEL_PROXY_ATTEMPTS) {
        if (transientTunnelResponse) {
          return {
            ok: false,
            reason: 'network',
            details: cloudflareOriginDnsError
              ? 'Cloudflare tunnel origin DNS error (1016)'
              : `Transient tunnel response ${response.status}`,
          };
        }
        return {
          ok: false,
          reason: 'invalid',
          details: 'Response did not contain valid JSON after retries',
        };
      }
    } catch (error: any) {
      console.error(
        `❌ [Proxy] Tunnel fetch failed for user ${userId} on attempt ${attempt}:`,
        error
      );

      if (attempt === MAX_TUNNEL_PROXY_ATTEMPTS) {
        return {
          ok: false,
          reason: 'network',
          details: error instanceof Error ? error.message : String(error),
        };
      }
    }

    await sleep(TUNNEL_PROXY_RETRY_DELAY_MS * attempt);

    const latestTunnelData = await loadUserTunnelRecord(c, userId);
    if (!latestTunnelData) {
      return {
        ok: false,
        reason: 'missing',
        details: 'Tunnel mapping removed during retry',
      };
    }

    if (pinnedDeviceId) {
      const pinnedDevice = latestTunnelData.devices?.find(
        device => device.deviceId === pinnedDeviceId && device.enabled
      );
      if (!pinnedDevice) {
        return {
          ok: false,
          reason: 'disabled',
          details: 'Target device is no longer enabled',
        };
      }
      const latestUrl = pinnedDevice.tunnelUrl;
      if (latestUrl && latestUrl !== effectiveTunnelUrl) {
        infoLog(`🔄 [Proxy] Detected updated tunnel mapping for user ${userId}: ${latestUrl}`);
      }
      tunnelData = {
        userId: latestTunnelData.userId,
        devices: [pinnedDevice],
      };
    } else {
      const enabledDevices = getEnabledDevices(latestTunnelData);
      if (enabledDevices.length === 0) {
        return {
          ok: false,
          reason: 'disabled',
          details: 'No enabled devices during retry',
        };
      }
      const latestUrl = enabledDevices[0]?.tunnelUrl;
      if (latestUrl && latestUrl !== effectiveTunnelUrl) {
        infoLog(`🔄 [Proxy] Detected updated tunnel mapping for user ${userId}: ${latestUrl}`);
      }
      tunnelData = latestTunnelData;
    }
  }

  return {
    ok: false,
    reason: 'invalid',
    details: 'Unable to obtain valid response from desktop tunnel',
  };
};

const proxyDesktopWithRetriesRaw = async (
  c: WorkerContext,
  userId: string,
  initialTunnelData: UserTunnelRecord,
  requestFactory: ProxyRequestFactory
): Promise<ProxyAttemptRawResult> => {
  let tunnelData: UserTunnelRecord | null = initialTunnelData;
  const pinnedDeviceId =
    tunnelData?.devices && tunnelData.devices.length === 1 ? tunnelData.devices[0].deviceId : null;

  for (let attempt = 1; attempt <= MAX_TUNNEL_PROXY_ATTEMPTS; attempt++) {
    if (!tunnelData) {
      return {
        ok: false,
        reason: 'missing',
        details: 'Tunnel mapping is unavailable',
      };
    }

    // Get tunnel URL from first enabled device
    const effectiveDevice = getEnabledDevices(tunnelData)[0];
    const effectiveTunnelUrl = effectiveDevice?.tunnelUrl;
    if (!effectiveTunnelUrl) {
      return {
        ok: false,
        reason: 'missing',
        details: 'No tunnel URL available',
      };
    }

    const normalizedTunnel = normalizeTunnelOrigin(effectiveTunnelUrl, c.env);
    if (!normalizedTunnel.origin) {
      return {
        ok: false,
        reason: 'invalid',
        details: `Invalid tunnel URL (${normalizedTunnel.reason ?? 'unknown'})`,
      };
    }

    const { url, init } = requestFactory(normalizedTunnel.origin);
    infoLog(
      `🔁 [Proxy] Raw attempt ${attempt}/${MAX_TUNNEL_PROXY_ATTEMPTS} for user ${userId} to ${url}`
    );

    try {
      const response = await fetch(url, {
        ...init,
        headers: { ...(init.headers || {}) },
      });

      return {
        ok: true,
        response,
      };
    } catch (error: any) {
      console.error(
        `❌ [Proxy] Raw tunnel fetch failed for user ${userId} on attempt ${attempt}:`,
        error
      );

      if (attempt === MAX_TUNNEL_PROXY_ATTEMPTS) {
        return {
          ok: false,
          reason: 'network',
          details: error instanceof Error ? error.message : String(error),
        };
      }
    }

    await sleep(TUNNEL_PROXY_RETRY_DELAY_MS * attempt);

    const latestTunnelData = await loadUserTunnelRecord(c, userId);
    if (!latestTunnelData) {
      return {
        ok: false,
        reason: 'missing',
        details: 'Tunnel mapping removed during retry',
      };
    }

    if (pinnedDeviceId) {
      const pinnedDevice = latestTunnelData.devices?.find(
        device => device.deviceId === pinnedDeviceId && device.enabled
      );
      if (!pinnedDevice) {
        return {
          ok: false,
          reason: 'disabled',
          details: 'Target device is no longer enabled',
        };
      }
      const latestUrl = pinnedDevice.tunnelUrl;
      if (latestUrl && latestUrl !== effectiveTunnelUrl) {
        infoLog(`🔄 [Proxy] Detected updated tunnel mapping for user ${userId}: ${latestUrl}`);
      }
      tunnelData = {
        userId: latestTunnelData.userId,
        devices: [pinnedDevice],
      };
    } else {
      const enabledDevices = getEnabledDevices(latestTunnelData);
      if (enabledDevices.length === 0) {
        return {
          ok: false,
          reason: 'disabled',
          details: 'No enabled devices during retry',
        };
      }
      const latestUrl = enabledDevices[0]?.tunnelUrl;
      if (latestUrl && latestUrl !== effectiveTunnelUrl) {
        infoLog(`🔄 [Proxy] Detected updated tunnel mapping for user ${userId}: ${latestUrl}`);
      }
      tunnelData = latestTunnelData;
    }
  }

  return {
    ok: false,
    reason: 'invalid',
    details: 'Unable to obtain valid response from desktop tunnel',
  };
};

// Note: CORS is handled by the main public-api-worker.ts
// No need to add CORS middleware here as it will be inherited

// Initialize services middleware
app.use('*', async (c, next) => {
  const userService = new UserInformationService(c.env.USER_REGISTRY, c.env.EMAIL_TO_USER_ID);
  const authService = new AuthorizationService(c.env.USER_SESSIONS);
  let subscriptionService: SubscriptionService | undefined;

  try {
    subscriptionService = new SubscriptionService(
      c.env.SUBSCRIPTION_REGISTRY,
      c.env.STRIPE_SECRET_KEY,
      c.env,
      c.env.USER_REGISTRY,
      c.env.ENTERPRISE_SEATS,
      c.env.EMAIL_TO_USER_ID
    );
  } catch (error) {
    console.error('[UserManagement] Failed to initialize SubscriptionService:', error);
  }

  c.set('userService', userService);
  c.set('authService', authService);
  if (subscriptionService) {
    c.set('subscriptionService', subscriptionService);
  }

  await next();
});

app.use('*', async (c, next) => {
  await next();
  ensureMutableResponse(c);
  const preserveExistingSecurityHeaders = c.req.path.startsWith('/remote-access/');
  Object.entries(SECURITY_HEADERS).forEach(([key, value]) => {
    if (preserveExistingSecurityHeaders && c.res.headers.has(key)) {
      return;
    }
    c.res.headers.set(key, value);
  });
});

const extractBearerToken = (c: WorkerContext): string | null => {
  const authHeader =
    c.req.header('x-aglit-authorization') ??
    c.req.header('Authorization') ??
    c.req.header('authorization');
  if (!authHeader?.startsWith('Bearer ')) {
    return null;
  }
  const token = authHeader.substring(7).trim();
  return token || null;
};

const setAuthenticatedContext = (
  c: WorkerContext,
  authContext: AuthContext,
  session: { sessionId?: string | null; csrfToken?: string | null } = {}
) => {
  c.set('authenticatedActor', authContext.actor);
  c.set('authenticatedUser', authContext.subject);
  c.set('authContext', authContext);
  c.set('sessionId', session.sessionId ?? null);
  c.set('sessionCsrfToken', session.csrfToken ?? null);
};

const resolveSpoofActorSession = async (
  authService: AuthorizationService,
  actorSessionId?: string | null
): Promise<{ sessionId?: string | null; csrfToken?: string | null }> => {
  if (typeof actorSessionId !== 'string' || actorSessionId.trim().length === 0) {
    return {};
  }
  const session = await authService.validateSession(actorSessionId.trim());
  if (!session) {
    return {};
  }
  return {
    sessionId: session.sessionId,
    csrfToken: session.csrfToken ?? null,
  };
};

const resolveStoredUserByEmail = async (
  userService: UserInformationService,
  email: string,
  fallbackId?: string
): Promise<AuthenticatedContextUser> => {
  const existing = await userService.getUserByEmail(email).catch(() => null);
  if (existing) {
    return {
      id: existing.id,
      userId: existing.userId || existing.id,
      email: existing.email,
      firstName: existing.firstName || '',
      lastName: existing.lastName || '',
      picture: existing.picture,
    };
  }
  return {
    id: fallbackId || email,
    userId: fallbackId || email,
    email,
    firstName: '',
    lastName: '',
  };
};

// Authentication middleware (for protected routes)
const requireAuth = async (c: WorkerContext, next: () => Promise<void>) => {
  if (c.get('authenticatedUser')) {
    await next();
    return;
  }

  const authService = c.get('authService') as AuthorizationService;
  const userService = c.get('userService') as UserInformationService;

  const bearerToken = extractBearerToken(c);
  const hasBearerToken = Boolean(bearerToken);

  if (bearerToken?.startsWith('aglit_spoof_')) {
    const spoofRecord = await authService.validateSpoofToken(bearerToken);
    if (!spoofRecord) {
      return c.json(
        {
          error: 'Unauthorized',
          message: 'Invalid or expired spoof token',
        },
        401
      );
    }

    const actor =
      (await resolveStoredUserByEmail(
        userService,
        spoofRecord.actorEmail,
        spoofRecord.actorUserId
      ).catch(() => null)) ??
      ({
        id: spoofRecord.actorUserId,
        userId: spoofRecord.actorUserId,
        email: spoofRecord.actorEmail,
        firstName: '',
        lastName: '',
      } satisfies AuthenticatedContextUser);
    const subject =
      (await resolveStoredUserByEmail(
        userService,
        spoofRecord.subjectEmail,
        spoofRecord.subjectUserId
      ).catch(() => null)) ??
      ({
        id: spoofRecord.subjectUserId,
        userId: spoofRecord.subjectUserId,
        email: spoofRecord.subjectEmail,
        firstName: spoofRecord.subjectFirstName || '',
        lastName: spoofRecord.subjectLastName || '',
        picture: spoofRecord.subjectPicture,
      } satisfies AuthenticatedContextUser);

    setAuthenticatedContext(
      c,
      {
        actor,
        subject,
        isImpersonating: true,
        source: 'spoof-token',
      },
      await resolveSpoofActorSession(authService, spoofRecord.actorSessionId)
    );
    await next();
    return;
  }

  // Prefer session cookie authentication (unless Bearer token is present)
  const cookieHeader = c.req.header('Cookie') ?? c.req.header('cookie') ?? null;
  const spoofTokenFromCookie = parseCookieValue(cookieHeader, SPOOF_TOKEN_COOKIE_NAME)?.trim();
  if (spoofTokenFromCookie && !hasBearerToken) {
    const spoofRecord = await authService.validateSpoofToken(spoofTokenFromCookie);
    if (spoofRecord) {
      const actor =
        (await resolveStoredUserByEmail(
          userService,
          spoofRecord.actorEmail,
          spoofRecord.actorUserId
        ).catch(() => null)) ??
        ({
          id: spoofRecord.actorUserId,
          userId: spoofRecord.actorUserId,
          email: spoofRecord.actorEmail,
          firstName: '',
          lastName: '',
        } satisfies AuthenticatedContextUser);
      const subject =
        (await resolveStoredUserByEmail(
          userService,
          spoofRecord.subjectEmail,
          spoofRecord.subjectUserId
        ).catch(() => null)) ??
        ({
          id: spoofRecord.subjectUserId,
          userId: spoofRecord.subjectUserId,
          email: spoofRecord.subjectEmail,
          firstName: spoofRecord.subjectFirstName || '',
          lastName: spoofRecord.subjectLastName || '',
          picture: spoofRecord.subjectPicture,
        } satisfies AuthenticatedContextUser);

      setAuthenticatedContext(
        c,
        {
          actor,
          subject,
          isImpersonating: true,
          source: 'spoof-token',
        },
        await resolveSpoofActorSession(authService, spoofRecord.actorSessionId)
      );
      await next();
      return;
    }
  }
  // Never log raw Cookie headers (they can contain session IDs, CSRF tokens, etc.).
  const cookieNames =
    cookieHeader
      ?.split(';')
      .map(part => part.trim())
      .filter(Boolean)
      .map(part => part.split('=')[0]?.trim())
      .filter(Boolean) ?? [];
  infoLog('🍪 [Auth] Cookie header received:', {
    hasCookieHeader: Boolean(cookieHeader),
    cookieNames: cookieNames.slice(0, 20),
  });
  infoLog('🍪 [Auth] Looking for cookie name:', authService.getSessionCookieName());
  const sessionId = authService.extractSessionFromCookie(cookieHeader);
  infoLog(
    '🍪 [Auth] Extracted session ID:',
    sessionId ? `${sessionId.substring(0, 8)}...` : 'none'
  );

  // If Bearer token is present, skip session/CSRF auth and use Bearer token instead
  // Mobile apps may send cookies automatically but intend to use Bearer auth
  if (sessionId && !hasBearerToken) {
    const session = await authService.validateSession(sessionId);
    if (session) {
      if (!SAFE_HTTP_METHODS.has(c.req.method.toUpperCase())) {
        const headerToken = c.req.header('X-AGLIT-CSRF') ?? c.req.header('x-aglit-csrf') ?? '';
        if (!authService.validateCsrfToken(session.csrfToken, headerToken)) {
          return c.json(
            {
              error: 'Forbidden',
              message: 'Invalid CSRF token',
            },
            403
          );
        }
      }

      let userProfile: User | null = null;
      try {
        const { user } = await userService.getUser(session.userId);
        userProfile = user;
      } catch (error) {
        console.warn('[UserManagement] Failed to load user profile for session:', error);
      }

      c.set('authenticatedUser', {
        id: session.userId,
        userId: userProfile?.userId ?? session.userId, // Public UUID, fallback to internal ID if not available
        email: session.email,
        firstName: userProfile?.firstName ?? '',
        lastName: userProfile?.lastName ?? '',
        picture: userProfile?.picture,
      });
      const authenticatedUser = {
        id: session.userId,
        userId: userProfile?.userId ?? session.userId,
        email: session.email,
        firstName: userProfile?.firstName ?? '',
        lastName: userProfile?.lastName ?? '',
        picture: userProfile?.picture,
      } satisfies AuthenticatedContextUser;
      setAuthenticatedContext(
        c,
        {
          actor: authenticatedUser,
          subject: authenticatedUser,
          isImpersonating: false,
          source: 'session',
        },
        { sessionId, csrfToken: session.csrfToken }
      );

      await next();
      return;
    }
  }

  // Fall back to Google OAuth bearer token authentication
  // authHeader already defined above
  if (!bearerToken) {
    return c.json(
      {
        error: 'Unauthorized',
        message:
          'Missing authentication. Provide session cookie or Authorization: Bearer <google_access_token> header.',
      },
      401
    );
  }

  const accessToken = bearerToken;
  const googleUserInfo = await authService.verifyGoogleToken(accessToken);

  if (!googleUserInfo) {
    return c.json(
      {
        error: 'Unauthorized',
        message: 'Invalid or expired Google access token',
      },
      401
    );
  }

  let resolvedUserId = `google_${googleUserInfo.id}`;
  let resolvedPublicUserId = resolvedUserId; // Fallback to internal ID if user not found

  infoLog('🔍 [BearerAuth] Google token validated:', {
    googleUserId: googleUserInfo.id,
    fallbackId: resolvedUserId,
    email: googleUserInfo.email,
  });

  try {
    const existing = await userService.getUserByEmail(googleUserInfo.email);
    if (existing) {
      resolvedUserId = existing.id;
      resolvedPublicUserId = existing.userId || existing.id; // Use public UUID if available
      infoLog('✅ [BearerAuth] Found existing user:', {
        email: googleUserInfo.email,
        storedId: existing.id,
        storedPublicId: existing.userId,
      });
    } else {
      infoLog('ℹ️ [BearerAuth] No existing user found, using fallback ID');
    }
  } catch (error) {
    console.warn('⚠️ [BearerAuth] User lookup failed, using fallback ID:', {
      email: googleUserInfo.email,
      error: error instanceof Error ? error.message : String(error),
    });
  }

  const authenticatedUser = {
    id: resolvedUserId,
    userId: resolvedPublicUserId,
    email: googleUserInfo.email,
    firstName: googleUserInfo.given_name || '',
    lastName: googleUserInfo.family_name || '',
    picture: googleUserInfo.picture,
  } satisfies AuthenticatedContextUser;
  setAuthenticatedContext(c, {
    actor: authenticatedUser,
    subject: authenticatedUser,
    isImpersonating: false,
    source: 'oauth-token',
  });

  await next();
};

// =============================================================================
// USER MANAGEMENT ROUTES
// =============================================================================

// System owner ID for pre-published agents (matches deploy.ts DEFAULT_OWNER_ID)
const SYSTEM_OWNER_ID = '00000000-0000-0000-0000-000000000000';

// Optional authentication middleware - populates user if available but doesn't fail
const optionalAuth = async (c: WorkerContext, next: () => Promise<void>) => {
  if (c.get('authenticatedUser')) {
    await next();
    return;
  }

  const authService = c.get('authService') as AuthorizationService;
  const userService = c.get('userService') as UserInformationService;
  const bearerToken = extractBearerToken(c);

  if (bearerToken?.startsWith('aglit_spoof_')) {
    const spoofRecord = await authService.validateSpoofToken(bearerToken);
    if (spoofRecord) {
      const actor = await resolveStoredUserByEmail(
        userService,
        spoofRecord.actorEmail,
        spoofRecord.actorUserId
      );
      const subject = await resolveStoredUserByEmail(
        userService,
        spoofRecord.subjectEmail,
        spoofRecord.subjectUserId
      );
      setAuthenticatedContext(c, {
        actor,
        subject,
        isImpersonating: true,
        source: 'spoof-token',
      });
    }
  }

  // Try session cookie authentication
  const cookieHeader = c.req.header('Cookie') ?? c.req.header('cookie') ?? null;
  const sessionId = authService.extractSessionFromCookie(cookieHeader);

  if (!c.get('authenticatedUser') && sessionId) {
    const session = await authService.validateSession(sessionId);
    if (session) {
      let userProfile: User | null = null;
      try {
        const { user } = await userService.getUser(session.userId);
        userProfile = user;
      } catch (error) {
        // Ignore - just use what we have
      }
      const authenticatedUser = {
        id: session.userId,
        userId: userProfile?.userId ?? session.userId,
        email: session.email,
        firstName: userProfile?.firstName ?? '',
        lastName: userProfile?.lastName ?? '',
        picture: userProfile?.picture,
      } satisfies AuthenticatedContextUser;
      setAuthenticatedContext(
        c,
        {
          actor: authenticatedUser,
          subject: authenticatedUser,
          isImpersonating: false,
          source: 'session',
        },
        { sessionId, csrfToken: session.csrfToken }
      );
    }
  }

  // Try bearer token if no session
  if (!c.get('authenticatedUser')) {
    if (bearerToken) {
      const accessToken = bearerToken;
      const googleUserInfo = await authService.verifyGoogleToken(accessToken);

      if (googleUserInfo) {
        let resolvedUserId = `google_${googleUserInfo.id}`;
        let resolvedPublicUserId = resolvedUserId;
        try {
          const existing = await userService.getUserByEmail(googleUserInfo.email);
          if (existing) {
            resolvedUserId = existing.id;
            resolvedPublicUserId = existing.userId || existing.id;
            infoLog('✅ [Auth] Found existing user by email:', {
              email: googleUserInfo.email,
              internalId: resolvedUserId,
              publicUserId: resolvedPublicUserId,
            });
          } else {
            console.warn('⚠️ [Auth] No existing user found for email:', googleUserInfo.email);
          }
        } catch (error) {
          console.warn('⚠️ [Auth] Failed to lookup user by email:', {
            email: googleUserInfo.email,
            error: error instanceof Error ? error.message : String(error),
          });
        }

        const authenticatedUser = {
          id: resolvedUserId,
          userId: resolvedPublicUserId,
          email: googleUserInfo.email,
          firstName: googleUserInfo.given_name || '',
          lastName: googleUserInfo.family_name || '',
          picture: googleUserInfo.picture,
        } satisfies AuthenticatedContextUser;
        setAuthenticatedContext(c, {
          actor: authenticatedUser,
          subject: authenticatedUser,
          isImpersonating: false,
          source: 'oauth-token',
        });
      }
    }
  }

  await next();
};

const USER_WORKER_PUBLIC_ROUTES = [
  buildRouteMatcher('GET', /^\/oauth\/microsoft\/client-config$/),
  buildRouteMatcher('GET', /^\/oauth\/x\/client-config$/),
  buildRouteMatcher('GET', /^\/oauth\/x\/request-token$/),
  buildRouteMatcher('OPTIONS', /^\/remote-access\/(?:public|user)\/api\/session\/sync$/),
  buildRouteMatcher('POST', /^\/remote-access\/(?:public|user)\/api\/session\/sync$/),
  buildRouteMatcher('GET', /^\/remote-access\/workspaces(?:\/.*)?$/),
  buildRouteMatcher('HEAD', /^\/remote-access\/workspaces(?:\/.*)?$/),
  buildRouteMatcher('POST', /^\/remote-access\/workspaces(?:\/.*)?$/),
  buildRouteMatcher('PUT', /^\/remote-access\/workspaces(?:\/.*)?$/),
  buildRouteMatcher('PATCH', /^\/remote-access\/workspaces(?:\/.*)?$/),
  buildRouteMatcher('DELETE', /^\/remote-access\/workspaces(?:\/.*)?$/),
  buildRouteMatcher('OPTIONS', /^\/remote-access\/workspaces(?:\/.*)?$/),
  buildRouteMatcher('GET', /^\/workspace-branding\/logo$/),
  buildRouteMatcher('HEAD', /^\/workspace-branding\/logo$/),
  buildRouteMatcher('GET', /^\/api\/workspace-branding\/logo$/),
  buildRouteMatcher('HEAD', /^\/api\/workspace-branding\/logo$/),
  buildRouteMatcher('OPTIONS', /^\/session\/sync$/),
  buildRouteMatcher('POST', /^\/session\/sync$/),
  buildRouteMatcher('POST', /^\/create-with-oauth$/),
  buildRouteMatcher('POST', /^\/auth\/email\/demo-eligibility$/),
  buildRouteMatcher('POST', /^\/auth\/email\/request-code$/),
  buildRouteMatcher('POST', /^\/auth\/email\/verify-code$/),
  buildRouteMatcher('POST', /^\/oauth\/meta\/exchange$/),
  buildRouteMatcher('POST', /^\/refresh-token$/),
  buildRouteMatcher('POST', /^\/telemetry$/),
  buildRouteMatcher('POST', /^\/me\/push\/diagnostic$/),
  buildRouteMatcher('GET', /^\/[^/]+\/agents\/[^/]+$/),
  buildRouteMatcher('GET', /^\/[^/]+\/agents\/[^/]+\/info$/),
];

const ALLOWED_OAUTH_REDIRECT_ORIGINS = new Set([
  'https://app.aglit.ai',
  'http://localhost:49117',
  'http://127.0.0.1:49117',
  'http://localhost:49118',
  'http://127.0.0.1:49118',
  'http://localhost:49217',
  'http://127.0.0.1:49217',
  'http://localhost:49218',
  'http://127.0.0.1:49218',
  'http://localhost:6173',
  'http://127.0.0.1:6173',
  'http://localhost:8787',
  'http://127.0.0.1:8787',
  'http://10.0.2.2:8787',
]);

const ALLOWED_CUSTOM_OAUTH_REDIRECT_URIS = new Set([
  'aglit-ai://oauth/google/callback',
  'aglit-ai://oauth/facebook/callback',
  'aglit-ai://oauth/microsoft/callback',
  'aglit-ai://oauth/x/callback',
  'aglit-ai-dev://oauth/google/callback',
  'aglit-ai-dev://oauth/facebook/callback',
  'aglit-ai-dev://oauth/microsoft/callback',
  'aglit-ai-dev://oauth/x/callback',
]);

const normalizeCustomOauthRedirectUri = (parsed: URL): string =>
  `${parsed.protocol}//${parsed.host}${parsed.pathname}`.replace(/\/+$/, '');

const isAllowedOauthRedirectUri = (redirectUri: string): boolean => {
  try {
    const parsed = new URL(redirectUri);
    if (ALLOWED_OAUTH_REDIRECT_ORIGINS.has(parsed.origin)) {
      return true;
    }
    if (parsed.protocol === 'aglit-ai:' || parsed.protocol === 'aglit-ai-dev:') {
      return ALLOWED_CUSTOM_OAUTH_REDIRECT_URIS.has(normalizeCustomOauthRedirectUri(parsed));
    }
    return false;
  } catch {
    return false;
  }
};

const resolveMetaGraphOauthCredentials = (
  env: Env
): {
  appId: string;
  appSecret: string;
  source: 'api_explicit' | 'legacy_default';
} | null => {
  const metaApiAppId = (env.FACEBOOK_API_APP_ID || env.META_API_FACEBOOK_APP_ID || '').trim();
  const metaApiAppSecret = (
    env.FACEBOOK_API_APP_SECRET ||
    env.META_API_FACEBOOK_APP_SECRET ||
    ''
  ).trim();
  if (metaApiAppId && metaApiAppSecret) {
    return {
      appId: metaApiAppId,
      appSecret: metaApiAppSecret,
      source: 'api_explicit',
    };
  }

  const defaultAppId = (env.FACEBOOK_APP_ID || '').trim();
  const defaultAppSecret = (env.FACEBOOK_APP_SECRET || '').trim();
  if (defaultAppId && defaultAppSecret) {
    return {
      appId: defaultAppId,
      appSecret: defaultAppSecret,
      source: 'legacy_default',
    };
  }

  return null;
};

const resolveFacebookLoginOauthCredentials = (
  env: Env
): {
  appId: string;
  appSecret: string;
  source: 'login_explicit' | 'legacy_default';
} | null => {
  const loginAppId = (env.FACEBOOK_LOGIN_APP_ID || '').trim();
  const loginAppSecret = (env.FACEBOOK_LOGIN_APP_SECRET || '').trim();
  if (loginAppId && loginAppSecret) {
    return {
      appId: loginAppId,
      appSecret: loginAppSecret,
      source: 'login_explicit',
    };
  }

  const defaultAppId = (env.FACEBOOK_APP_ID || '').trim();
  const defaultAppSecret = (env.FACEBOOK_APP_SECRET || '').trim();
  if (defaultAppId && defaultAppSecret) {
    return {
      appId: defaultAppId,
      appSecret: defaultAppSecret,
      source: 'legacy_default',
    };
  }

  return null;
};

const resolveMicrosoftLoginOauthCredentials = (
  env: Env
): {
  clientId: string;
  clientSecret?: string;
  tenantId: string;
  source: 'login_explicit' | 'legacy_default';
} | null => {
  const loginClientId = (env.MICROSOFT_LOGIN_CLIENT_ID || '').trim();
  const loginClientSecret = (env.MICROSOFT_LOGIN_CLIENT_SECRET || '').trim();
  const loginTenantId = (env.MICROSOFT_TENANT_ID || env.AZURE_TENANT_ID || 'common').trim();
  if (loginClientId) {
    return {
      clientId: loginClientId,
      clientSecret: loginClientSecret || undefined,
      tenantId: loginTenantId || 'common',
      source: 'login_explicit',
    };
  }

  const defaultClientId = (env.MICROSOFT_CLIENT_ID || env.AZURE_CLIENT_ID || '').trim();
  const defaultClientSecret = (env.MICROSOFT_CLIENT_SECRET || env.AZURE_CLIENT_SECRET || '').trim();
  if (defaultClientId) {
    return {
      clientId: defaultClientId,
      clientSecret: defaultClientSecret || undefined,
      tenantId: loginTenantId || 'common',
      source: 'legacy_default',
    };
  }

  return null;
};

const buildSyntheticXEmail = (xId: string): string => `x_${xId}@users.x.aglit.local`;

const EMAIL_LOGIN_SIGNING_SECRET_ENV = 'AGLIT_EMAIL_LOGIN_SIGNING_KEY';
const EMAIL_LOGIN_FROM = 'no-reply@aglit.ai';
const EMAIL_LOGIN_SUBJECT = 'Your Aglit AI sign in code';
const EMAIL_LOGIN_CODE_TTL_SECONDS = 24 * 60 * 60;
const EMAIL_LOGIN_CHALLENGE_MAX_ATTEMPTS = 3;
const EMAIL_LOGIN_REQUEST_WINDOW_SECONDS = 5 * 60;
const EMAIL_LOGIN_MAX_REQUESTS_PER_EMAIL_WINDOW = 5;
const EMAIL_LOGIN_MAX_REQUESTS_PER_IP_WINDOW = 20;
const EMAIL_LOGIN_VERIFY_WINDOW_SECONDS = 5 * 60;
const EMAIL_LOGIN_MAX_VERIFY_ATTEMPTS_PER_IP_WINDOW = 30;
const EMAIL_LOGIN_CHALLENGE_PREFIX = 'email-login:challenge:';
const EMAIL_LOGIN_RATE_PREFIX = 'email-login:rate:';
const EMAIL_LOGIN_ADDRESS_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const EMAIL_LOGIN_CODE_RE = /^\d{6}$/;

type EmailLoginChallengeRecord = {
  email: string;
  codeHash: string;
  createdAt: number;
  expiresAt: number;
  attempts: number;
};

const normalizeEmailAddress = (value: unknown): string | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const normalized = value.trim().toLowerCase();
  if (!normalized || !EMAIL_LOGIN_ADDRESS_RE.test(normalized)) {
    return null;
  }
  return normalized;
};

const resolveClientIp = (req: WorkerContext['req']): string => {
  const cfIp = req.header('cf-connecting-ip')?.trim();
  if (cfIp) {
    return cfIp;
  }
  const forwarded = req.header('x-forwarded-for');
  if (forwarded) {
    const first = forwarded
      .split(',')
      .map(part => part.trim())
      .find(Boolean);
    if (first) {
      return first;
    }
  }
  return 'unknown';
};

const challengeKeyForEmail = (email: string): string => `${EMAIL_LOGIN_CHALLENGE_PREFIX}${email}`;

const rateLimitKey = (
  scope: 'request_ip' | 'request_email' | 'verify_ip',
  identifier: string,
  windowSeconds: number
): string => {
  const bucket = Math.floor(Date.now() / (windowSeconds * 1000));
  return `${EMAIL_LOGIN_RATE_PREFIX}${scope}:${identifier}:${bucket}`;
};

const incrementRateLimit = async (
  kv: KVNamespace,
  key: string,
  ttlSeconds: number
): Promise<number> => {
  const currentRaw = await kv.get(key, 'text');
  const current = Number.parseInt(currentRaw || '0', 10);
  const next = Number.isFinite(current) && current >= 0 ? current + 1 : 1;
  await kv.put(key, String(next), { expirationTtl: Math.max(1, ttlSeconds * 2) });
  return next;
};

const generateEmailLoginCode = (): string => {
  const random = crypto.getRandomValues(new Uint32Array(1))[0] % 1_000_000;
  return String(random).padStart(6, '0');
};

const hashEmailLoginCode = async (secret: string, email: string, code: string): Promise<string> => {
  const encoder = new TextEncoder();
  const payload = encoder.encode(`${secret}:${email}:${code}`);
  const digest = await crypto.subtle.digest('SHA-256', payload);
  const bytes = new Uint8Array(digest);
  return Array.from(bytes)
    .map(byte => byte.toString(16).padStart(2, '0'))
    .join('');
};

const timingSafeEqualHex = (left: string, right: string): boolean => {
  if (left.length !== right.length) {
    return false;
  }
  let mismatch = 0;
  for (let index = 0; index < left.length; index += 1) {
    mismatch |= left.charCodeAt(index) ^ right.charCodeAt(index);
  }
  return mismatch === 0;
};

const sanitizeHeaderValue = (value: string): string =>
  value.replace(/\r/g, ' ').replace(/\n/g, ' ').trim();

const escapeHtmlText = (value: string): string =>
  value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

const buildMimeMessage = (payload: {
  from: string;
  to: string;
  subject: string;
  text: string;
  html: string;
}): string => {
  const boundary = `aglit_alt_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
  const headers = [
    `From: ${sanitizeHeaderValue(payload.from)}`,
    `To: ${sanitizeHeaderValue(payload.to)}`,
    `Subject: ${sanitizeHeaderValue(payload.subject)}`,
    'MIME-Version: 1.0',
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    '',
  ];

  const parts = [
    `--${boundary}`,
    'Content-Type: text/plain; charset="UTF-8"',
    'Content-Transfer-Encoding: 7bit',
    '',
    payload.text,
    `--${boundary}`,
    'Content-Type: text/html; charset="UTF-8"',
    'Content-Transfer-Encoding: 7bit',
    '',
    payload.html,
    `--${boundary}--`,
    '',
  ];

  return [...headers, ...parts].join('\r\n');
};

const buildEmailLoginCodeContent = (code: string): { text: string; html: string } => {
  const safeCode = escapeHtmlText(code.trim());
  return {
    text: `Aglit AI sign in code: ${code.trim()}\n\nThis code expires in 5 minutes.\nIf you did not request this, you can ignore this email.`,
    html: `<!doctype html>
<html>
  <head>
    <meta name="color-scheme" content="light dark" />
    <meta name="supported-color-schemes" content="light dark" />
    <style>
      @media (prefers-color-scheme: dark) {
        body,
        .email-bg {
          background: #020617 !important;
          color: #e2e8f0 !important;
        }

        .email-card {
          background: #0f172a !important;
          border-color: #1e293b !important;
        }

        .email-title {
          color: #f8fafc !important;
        }

        .email-subcopy,
        .email-footnote {
          color: #94a3b8 !important;
        }

        .email-code {
          background: #020617 !important;
          border-color: #334155 !important;
          color: #f8fafc !important;
        }

        .email-logo {
          filter: invert(1) !important;
        }
      }

      [data-ogsc] .email-bg {
        background: #020617 !important;
        color: #e2e8f0 !important;
      }

      [data-ogsc] .email-card {
        background: #0f172a !important;
        border-color: #1e293b !important;
      }

      [data-ogsc] .email-title {
        color: #f8fafc !important;
      }

      [data-ogsc] .email-subcopy,
      [data-ogsc] .email-footnote {
        color: #94a3b8 !important;
      }

      [data-ogsc] .email-code {
        background: #020617 !important;
        border-color: #334155 !important;
        color: #f8fafc !important;
      }

      [data-ogsc] .email-logo {
        filter: invert(1) !important;
      }
    </style>
  </head>
  <body class="email-bg" style="margin:0;padding:0;background:#f5f7fb;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#0f172a;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" class="email-bg" style="padding:24px 12px;">
      <tr>
        <td align="center">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" class="email-card" style="max-width:480px;background:#ffffff;border:1px solid #e5e7eb;border-radius:14px;padding:28px;">
            <tr>
              <td align="center" style="padding-bottom:16px;">
                <img src="https://app.aglit.ai/logo-icon.png" alt="Aglit AI" width="42" height="42" class="email-logo" style="display:block;border-radius:10px;" />
              </td>
            </tr>
            <tr>
              <td align="center" class="email-title" style="font-size:22px;line-height:28px;font-weight:600;padding-bottom:8px;">Your sign in code</td>
            </tr>
            <tr>
              <td align="center" class="email-subcopy" style="font-size:14px;line-height:20px;color:#475569;padding-bottom:14px;">
                Enter this code to continue signing in.
              </td>
            </tr>
            <tr>
              <td align="center" style="padding:8px 0 18px 0;">
                <div class="email-code" style="display:inline-block;padding:12px 16px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:10px;font-size:30px;line-height:34px;letter-spacing:0.24em;font-weight:700;color:#0f172a;">
                  ${safeCode}
                </div>
              </td>
            </tr>
            <tr>
              <td align="center" class="email-footnote" style="font-size:13px;line-height:20px;color:#64748b;">
                Expires in 5 minutes. Do not share this code.
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`,
  };
};

const sendEmailLoginCode = async (env: Env, to: string, code: string): Promise<void> => {
  const refreshToken = env.GOOGLE_OAUTH_REFRESH_TOKEN?.trim();
  if (!refreshToken) {
    throw new Error('Google OAuth refresh token is not configured.');
  }

  const content = buildEmailLoginCodeContent(code);
  const fromAddress = env.GOOGLE_OAUTH_FROM_EMAIL?.trim() || EMAIL_LOGIN_FROM;
  const raw = buildMimeMessage({
    from: fromAddress,
    to,
    subject: EMAIL_LOGIN_SUBJECT,
    text: content.text,
    html: content.html,
  });

  const tokenBody = new URLSearchParams({
    client_id: env.GOOGLE_CLIENT_ID,
    client_secret: env.GOOGLE_CLIENT_SECRET,
    refresh_token: refreshToken,
    grant_type: 'refresh_token',
  });
  const tokenResponse = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: tokenBody.toString(),
  });
  if (!tokenResponse.ok) {
    const tokenError = await tokenResponse.text().catch(() => '');
    throw new Error(`Failed to refresh Google OAuth token: ${tokenError || tokenResponse.status}`);
  }
  const tokenPayload = (await tokenResponse.json()) as { access_token?: string };
  const accessToken = tokenPayload.access_token?.trim() || env.GOOGLE_OAUTH_ACCESS_TOKEN?.trim();
  if (!accessToken) {
    throw new Error('Google OAuth access token is unavailable.');
  }

  const sendResponse = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      raw: base64urlEncode(new TextEncoder().encode(raw)),
    }),
  });
  if (!sendResponse.ok) {
    const sendError = await sendResponse.text().catch(() => '');
    throw new Error(`Failed to send Gmail message: ${sendError || sendResponse.status}`);
  }
};

const shouldDelegateEmailLoginAuth = (env: Env): boolean =>
  env.ENVIRONMENT === 'development' && !env.GOOGLE_OAUTH_REFRESH_TOKEN?.trim();

const resolveCanonicalPublicApiBaseUrl = (env: Env): string => {
  const domainName = (env.DOMAIN_NAME || 'aglit.ai').trim().replace(/^https?:\/\//, '');
  const rootDomain = domainName.replace(/^app\./, '');
  return `https://app.${rootDomain}`;
};

const proxyCanonicalEmailLoginAuth = async (
  c: WorkerContext,
  path: '/auth/email/request-code' | '/auth/email/verify-code',
  payload: Record<string, unknown>
): Promise<Response> => {
  const publicApiClient = createPublicApiClient({
    baseUrl: resolveCanonicalPublicApiBaseUrl(c.env),
  });
  const routeInput =
    path === '/auth/email/request-code'
      ? ({ email: String(payload.email || '') } as const)
      : ({
          email: String(payload.email || ''),
          code: String(payload.code || ''),
        } as const);
  const response = await publicApiClient.request(path, routeInput);
  const responseHeaders = new Headers();
  const contentType = response.headers.get('content-type');
  if (contentType) {
    responseHeaders.set('content-type', contentType);
  }
  return new Response(await response.text(), {
    status: response.status,
    headers: responseHeaders,
  });
};

const deriveEmailLoginNames = (email: string): { firstName: string; lastName: string } => {
  const local = (email.split('@')[0] || '').trim();
  const compact = local.replace(/[^a-z0-9._-]/gi, '').trim();
  const firstName = compact.length > 0 ? compact.slice(0, 64) : 'Aglit';
  return {
    firstName,
    lastName: 'User',
  };
};

app.use('*', createDefaultDenyAuthMiddleware(USER_WORKER_PUBLIC_ROUTES, requireAuth));

const buildAgentArchiveKey = (userId: string, agentId: string): string =>
  `${AGENT_ARCHIVE_PREFIX}${userId}:${agentId}`;

const buildAgentInfoKey = (userId: string, agentId: string): string =>
  `${AGENT_INFO_PREFIX}${userId}:${agentId}`;

const buildAgentIndexKey = (agentId: string): string => `${AGENT_INDEX_PREFIX}${agentId}`;

const buildAgentPictureKey = (userId: string, agentId: string): string =>
  `${AGENT_PICTURE_PREFIX}${userId}:${agentId}`;

const buildAgentScenariosKey = (userId: string, agentId: string): string =>
  `${AGENT_SCENARIOS_PREFIX}${userId}:${agentId}`;

const buildAgentScenariosZipKey = (userId: string, agentId: string): string =>
  `${AGENT_SCENARIOS_ZIP_PREFIX}${userId}:${agentId}`;

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const JPEG_SIGNATURE = [0xff, 0xd8];

const hasSignature = (buffer: Uint8Array, signature: number[]): boolean => {
  if (buffer.length < signature.length) return false;
  for (let i = 0; i < signature.length; i += 1) {
    if (buffer[i] !== signature[i]) return false;
  }
  return true;
};

const readUInt32BE = (buffer: Uint8Array, offset: number): number =>
  (buffer[offset] << 24) |
  (buffer[offset + 1] << 16) |
  (buffer[offset + 2] << 8) |
  buffer[offset + 3];

const readUInt16BE = (buffer: Uint8Array, offset: number): number =>
  (buffer[offset] << 8) | buffer[offset + 1];

const getPngDimensions = (buffer: Uint8Array): { width: number; height: number } | null => {
  if (!hasSignature(buffer, PNG_SIGNATURE) || buffer.length < 24) return null;
  const width = readUInt32BE(buffer, 16);
  const height = readUInt32BE(buffer, 20);
  if (!width || !height) return null;
  return { width, height };
};

const getJpegDimensions = (buffer: Uint8Array): { width: number; height: number } | null => {
  if (!hasSignature(buffer, JPEG_SIGNATURE) || buffer.length < 4) return null;
  let offset = 2;
  while (offset + 3 < buffer.length) {
    if (buffer[offset] !== 0xff) {
      offset += 1;
      continue;
    }
    let marker = buffer[offset + 1];
    while (marker === 0xff && offset + 2 < buffer.length) {
      offset += 1;
      marker = buffer[offset + 1];
    }
    const markerType = marker & 0xff;
    if (markerType === 0xd9 || markerType === 0xda) {
      break;
    }
    if (offset + 3 >= buffer.length) break;
    const segmentLength = readUInt16BE(buffer, offset + 2);
    if (segmentLength < 2 || offset + 1 + segmentLength >= buffer.length) break;
    if (markerType === 0xc0 || markerType === 0xc2) {
      if (offset + 7 >= buffer.length) break;
      const height = readUInt16BE(buffer, offset + 5);
      const width = readUInt16BE(buffer, offset + 7);
      if (!width || !height) return null;
      return { width, height };
    }
    offset += 2 + segmentLength;
  }
  return null;
};

const detectImageMetadata = (
  buffer: Uint8Array
): { mimeType: string; width: number; height: number } | null => {
  const png = getPngDimensions(buffer);
  if (png) {
    return { mimeType: 'image/png', width: png.width, height: png.height };
  }
  const jpeg = getJpegDimensions(buffer);
  if (jpeg) {
    return { mimeType: 'image/jpeg', width: jpeg.width, height: jpeg.height };
  }
  return null;
};

const sanitizeFilename = (filename: string | undefined | null, fallback: string): string => {
  const trimmed = typeof filename === 'string' ? filename.trim() : '';
  if (!trimmed) {
    return fallback;
  }
  const withoutDangerousChars = trimmed.replace(/["\\]/g, '').replace(/[\r\n]/g, '');
  if (!withoutDangerousChars) {
    return fallback;
  }
  return withoutDangerousChars.slice(0, 180);
};

const deleteAllAgentArchivesForUser = async (c: WorkerContext, userId: string): Promise<number> => {
  let deletedCount = 0;
  const agentIds: string[] = [];

  // Delete agent archives and collect agent IDs for index deletion
  const archivePrefix = `${AGENT_ARCHIVE_PREFIX}${userId}:`;
  let archiveCursor: string | undefined;

  while (true) {
    const list = await c.env.AGENT_STORE.list({ prefix: archivePrefix, cursor: archiveCursor });

    if (list.keys.length > 0) {
      // Extract agent IDs from keys (format: agent-archive:{userId}:{agentId})
      for (const key of list.keys) {
        const agentId = key.name.replace(archivePrefix, '');
        if (agentId) agentIds.push(agentId);
      }
      await Promise.all(list.keys.map(key => c.env.AGENT_STORE.delete(key.name)));
      deletedCount += list.keys.length;
    }

    if (list.list_complete || !list.cursor) {
      break;
    }

    archiveCursor = list.cursor;
  }

  // Delete agent info entries
  const infoPrefix = `${AGENT_INFO_PREFIX}${userId}:`;
  let infoCursor: string | undefined;

  while (true) {
    const list = await c.env.AGENT_STORE.list({ prefix: infoPrefix, cursor: infoCursor });

    if (list.keys.length > 0) {
      await Promise.all(list.keys.map(key => c.env.AGENT_STORE.delete(key.name)));
      // Don't add to count as these are metadata entries, not agent archives
    }

    if (list.list_complete || !list.cursor) {
      break;
    }

    infoCursor = list.cursor;
  }

  // Delete agent picture entries
  const picturePrefix = `${AGENT_PICTURE_PREFIX}${userId}:`;
  let pictureCursor: string | undefined;

  while (true) {
    const list = await c.env.AGENT_STORE.list({ prefix: picturePrefix, cursor: pictureCursor });

    if (list.keys.length > 0) {
      await Promise.all(list.keys.map(key => c.env.AGENT_STORE.delete(key.name)));
    }

    if (list.list_complete || !list.cursor) {
      break;
    }

    pictureCursor = list.cursor;
  }

  // Delete agent index entries (agentId -> userId mappings for store lookups)
  if (agentIds.length > 0) {
    await Promise.all(
      agentIds.map(agentId => c.env.AGENT_STORE.delete(buildAgentIndexKey(agentId)))
    );
    await Promise.all(
      agentIds.map(agentId =>
        Promise.all([
          c.env.AGENT_STORE.delete(buildAgentScenariosKey(userId, agentId)),
          c.env.AGENT_STORE.delete(buildAgentScenariosZipKey(userId, agentId)),
        ])
      )
    );
  }

  return deletedCount;
};

const resolveRequestedUserId = (
  requestedUserId: string | undefined,
  authenticatedUser: AuthenticatedContextUser | undefined
): { userId: string; publicUserId: string } | null => {
  if (!authenticatedUser?.id) {
    return null;
  }

  // Accept 'me', internal ID, or public userId
  if (
    requestedUserId &&
    requestedUserId !== 'me' &&
    requestedUserId !== authenticatedUser.id &&
    requestedUserId !== authenticatedUser.userId
  ) {
    return null;
  }

  return {
    userId: authenticatedUser.id, // Internal ID for storage
    publicUserId: authenticatedUser.userId, // Public UUID for URLs/sharing
  };
};

type TelemetryLogLevel = 'info' | 'warn' | 'error';

interface TelemetryLogInput {
  message: string;
  level?: TelemetryLogLevel;
  tags?: string[];
  attributes?: Record<string, unknown>;
}

const MAX_TELEMETRY_METRICS = 100;
const MAX_TELEMETRY_LOGS = 50;
const MAX_TELEMETRY_MESSAGE_LENGTH = 2000;
const TELEMETRY_USER_MESSAGE_TAG = 'telemetry_kind:user_message';
const TELEMETRY_RESPOND_TO_USER_MESSAGE_TAG = 'telemetry_kind:respond_to_user_message';

const isTelemetryUserMessageLog = (log: TelemetryLogInput): boolean =>
  (log.tags ?? []).some(
    tag => typeof tag === 'string' && tag.trim().toLowerCase() === TELEMETRY_USER_MESSAGE_TAG
  );

const isTelemetryRespondToUserLog = (log: TelemetryLogInput): boolean =>
  (log.tags ?? []).some(
    tag =>
      typeof tag === 'string' && tag.trim().toLowerCase() === TELEMETRY_RESPOND_TO_USER_MESSAGE_TAG
  );

const sanitizeTelemetryMetric = (metric: unknown): DatadogMetricInput | null => {
  if (!metric || typeof metric !== 'object') {
    return null;
  }
  const candidate = metric as Record<string, unknown>;
  const name = typeof candidate.metric === 'string' ? candidate.metric.trim() : '';
  if (!name || !name.startsWith('aglit.')) {
    return null;
  }
  const type = candidate.type;
  if (type !== 'count' && type !== 'gauge' && type !== 'rate' && type !== 'distribution') {
    return null;
  }
  const value = typeof candidate.value === 'number' ? candidate.value : Number(candidate.value);
  if (!Number.isFinite(value)) {
    return null;
  }
  const tags = Array.isArray(candidate.tags)
    ? candidate.tags
        .filter(tag => typeof tag === 'string' && tag.trim().length > 0)
        .map(tag => redactDatadogTag(String(tag)))
    : undefined;
  return {
    metric: name,
    type,
    value,
    tags,
  };
};

const sanitizeTelemetryLog = (log: unknown): TelemetryLogInput | null => {
  if (!log || typeof log !== 'object') {
    return null;
  }
  const candidate = log as Record<string, unknown>;
  const messageRaw = typeof candidate.message === 'string' ? candidate.message.trim() : '';
  if (!messageRaw) {
    return null;
  }
  const level =
    candidate.level === 'warn' || candidate.level === 'error' || candidate.level === 'info'
      ? candidate.level
      : 'info';
  const tags = Array.isArray(candidate.tags)
    ? candidate.tags
        .filter(tag => typeof tag === 'string' && tag.trim().length > 0)
        .map(tag => redactDatadogTag(String(tag)))
    : undefined;
  const attributes =
    candidate.attributes && typeof candidate.attributes === 'object'
      ? redactDatadogAttributes(candidate.attributes as Record<string, unknown>)
      : undefined;
  return {
    message: redactDatadogText(messageRaw).slice(0, MAX_TELEMETRY_MESSAGE_LENGTH),
    level,
    tags,
    attributes,
  };
};

// POST /oauth/meta/exchange - Exchange Meta/Facebook OAuth code for Graph token (server-side)
app.post('/oauth/meta/exchange', async c => {
  try {
    const requestBody = (await c.req.json()) as {
      authorizationCode?: string;
      redirectUri?: string;
      provider?: 'facebook' | 'instagram' | 'threads';
    };
    const authorizationCode = requestBody.authorizationCode?.trim();
    const redirectUri = requestBody.redirectUri?.trim();
    const provider = requestBody.provider || 'facebook';

    if (!authorizationCode) {
      return c.json(
        {
          error: 'Bad Request',
          message: 'authorizationCode is required',
        },
        400
      );
    }
    if (!redirectUri) {
      return c.json(
        {
          error: 'Bad Request',
          message: 'redirectUri is required',
        },
        400
      );
    }

    if (!isAllowedOauthRedirectUri(redirectUri)) {
      return c.json(
        {
          error: 'Unauthorized',
          message: 'Invalid redirect origin',
        },
        401
      );
    }

    const credentials = resolveMetaGraphOauthCredentials(c.env);
    if (!credentials) {
      return c.json(
        {
          error: 'Service Unavailable',
          message: 'Meta Graph OAuth is not configured',
          reason: 'public_api_facebook_oauth_not_configured',
          requiredEnv: [
            'FACEBOOK_API_APP_ID',
            'FACEBOOK_API_APP_SECRET',
            'META_API_FACEBOOK_APP_ID',
            'META_API_FACEBOOK_APP_SECRET',
            'FACEBOOK_APP_ID',
            'FACEBOOK_APP_SECRET',
          ],
        },
        503
      );
    }

    infoLog('Meta OAuth exchange credential source selected', {
      source: credentials.source,
      provider,
    });

    const authService = c.get('authService');
    const result = await authService.exchangeFacebookAuthorizationCode(
      authorizationCode,
      credentials.appId,
      credentials.appSecret,
      redirectUri
    );

    if (!result?.accessToken) {
      return c.json(
        {
          error: 'Unauthorized',
          message: 'Invalid authorization code or redirect URI',
        },
        401
      );
    }

    const accessTokenExpiresAt =
      typeof result.expiresIn === 'number'
        ? new Date(Date.now() + result.expiresIn * 1000).toISOString()
        : undefined;

    return c.json(
      {
        provider,
        accessToken: result.accessToken,
        expiresIn: result.expiresIn,
        accessTokenExpiresAt,
        scopes: result.scopes,
        user: result.userInfo
          ? {
              id: result.userInfo.id,
              email: result.userInfo.email,
              name: result.userInfo.name,
              firstName: result.userInfo.first_name,
              lastName: result.userInfo.last_name,
              picture: result.userInfo.picture?.data?.url,
            }
          : undefined,
      },
      200
    );
  } catch (error) {
    console.error('Meta OAuth exchange error:', error);
    return c.json(
      {
        error: 'Internal Server Error',
        message: error instanceof Error ? error.message : 'Unknown error',
      },
      500
    );
  }
});

// GET /oauth/x/request-token - Start Sign in with X (OAuth 1.0a)
app.get('/oauth/microsoft/client-config', async c => {
  const config = resolveMicrosoftLoginOauthCredentials(c.env);
  if (!config) {
    return c.json(
      {
        error: 'Service Unavailable',
        message: 'Microsoft Sign In client config is not available',
        reason: 'public_api_microsoft_oauth_not_configured',
        requiredEnv: ['MICROSOFT_LOGIN_CLIENT_ID', 'MICROSOFT_CLIENT_ID', 'AZURE_CLIENT_ID'],
      },
      503
    );
  }

  return c.json({
    clientId: config.clientId,
    tenantId: config.tenantId,
    redirectUris: [
      'http://localhost:49117/oauth/microsoft/callback',
      'http://127.0.0.1:49117/oauth/microsoft/callback',
      'http://localhost:49118/oauth/microsoft/callback',
      'http://127.0.0.1:49118/oauth/microsoft/callback',
      'http://localhost:49217/oauth/microsoft/callback',
      'http://127.0.0.1:49217/oauth/microsoft/callback',
      'http://localhost:49218/oauth/microsoft/callback',
      'http://127.0.0.1:49218/oauth/microsoft/callback',
      'aglit-ai://oauth/microsoft/callback',
      'aglit-ai-dev://oauth/microsoft/callback',
    ],
  });
});

// GET /oauth/x/client-config - Fetch X OAuth client ID for desktop PKCE setup
app.get('/oauth/x/client-config', async c => {
  const clientId = c.env.X_CLIENT_ID?.trim();
  if (!clientId) {
    return c.json(
      {
        error: 'Service Unavailable',
        message: 'X Sign In client config is not available',
      },
      503
    );
  }

  return c.json({
    clientId,
    redirectUris: ['aglit-ai://oauth/x/callback', 'aglit-ai-dev://oauth/x/callback'],
  });
});

// GET /oauth/x/request-token - Start Sign in with X (OAuth 1.0a)
app.get('/oauth/x/request-token', async c => {
  try {
    const authService = c.get('authService');
    const callbackUrl = c.req.query('callbackUrl')?.trim();

    if (!callbackUrl) {
      return c.json(
        {
          error: 'Bad Request',
          message: 'callbackUrl is required',
        },
        400
      );
    }

    if (!isAllowedOauthRedirectUri(callbackUrl)) {
      return c.json(
        {
          error: 'Unauthorized',
          message: 'Invalid redirect origin',
        },
        401
      );
    }

    const consumerKey = c.env.X_CONSUMER_KEY?.trim();
    const consumerSecret = c.env.X_CONSUMER_SECRET?.trim();
    if (!consumerKey || !consumerSecret) {
      return c.json(
        {
          error: 'Service Unavailable',
          message: 'X Sign In is not configured',
          reason: 'public_api_x_oauth1_not_configured',
          requiredEnv: ['X_CONSUMER_KEY', 'X_CONSUMER_SECRET'],
        },
        503
      );
    }

    const requestToken = await authService.createXRequestToken(
      callbackUrl,
      consumerKey,
      consumerSecret
    );

    if (!requestToken) {
      return c.json(
        {
          error: 'Unauthorized',
          message: 'Failed to create X request token',
        },
        401
      );
    }

    return c.json(requestToken);
  } catch (error) {
    console.error('X request token error:', error);
    return c.json(
      {
        error: 'Internal Server Error',
        message: error instanceof Error ? error.message : 'Unknown error',
      },
      500
    );
  }
});

// POST /auth/email/request-code - Request a one-time email login code
app.post('/auth/email/request-code', async c => {
  try {
    const requestBody = (await c.req.json().catch(() => ({}))) as { email?: string };
    const normalizedEmail = normalizeEmailAddress(requestBody.email);
    if (!normalizedEmail) {
      return c.json(
        {
          error: 'Bad Request',
          message: 'A valid email is required.',
        },
        400
      );
    }

    if (shouldDelegateEmailLoginAuth(c.env)) {
      return proxyCanonicalEmailLoginAuth(c, '/auth/email/request-code', {
        email: normalizedEmail,
      });
    }

    const signingSecret = c.env.AGLIT_EMAIL_LOGIN_SIGNING_KEY?.trim();
    if (!signingSecret) {
      return c.json(
        {
          error: 'Service Unavailable',
          message: `${EMAIL_LOGIN_SIGNING_SECRET_ENV} is not configured`,
        },
        503
      );
    }

    const clientIp = resolveClientIp(c.req);
    const requestIpCount = await incrementRateLimit(
      c.env.USER_SESSIONS,
      rateLimitKey('request_ip', clientIp, EMAIL_LOGIN_REQUEST_WINDOW_SECONDS),
      EMAIL_LOGIN_REQUEST_WINDOW_SECONDS
    );
    if (requestIpCount > EMAIL_LOGIN_MAX_REQUESTS_PER_IP_WINDOW) {
      return c.json(
        {
          error: 'Too Many Requests',
          message: 'Too many code requests. Please wait before trying again.',
          retryAfterSeconds: EMAIL_LOGIN_REQUEST_WINDOW_SECONDS,
        },
        429
      );
    }

    const requestEmailCount = await incrementRateLimit(
      c.env.USER_SESSIONS,
      rateLimitKey('request_email', normalizedEmail, EMAIL_LOGIN_REQUEST_WINDOW_SECONDS),
      EMAIL_LOGIN_REQUEST_WINDOW_SECONDS
    );
    if (requestEmailCount > EMAIL_LOGIN_MAX_REQUESTS_PER_EMAIL_WINDOW) {
      return c.json(
        {
          error: 'Too Many Requests',
          message: 'Too many code requests for this email. Please wait before trying again.',
          retryAfterSeconds: EMAIL_LOGIN_REQUEST_WINDOW_SECONDS,
        },
        429
      );
    }

    const code = generateEmailLoginCode();
    const now = Date.now();
    const expiresAt = now + EMAIL_LOGIN_CODE_TTL_SECONDS * 1000;
    const challenge: EmailLoginChallengeRecord = {
      email: normalizedEmail,
      codeHash: await hashEmailLoginCode(signingSecret, normalizedEmail, code),
      createdAt: now,
      expiresAt,
      attempts: 0,
    };

    await c.env.USER_SESSIONS.put(
      challengeKeyForEmail(normalizedEmail),
      JSON.stringify(challenge),
      {
        expirationTtl: EMAIL_LOGIN_CODE_TTL_SECONDS + 60,
      }
    );

    try {
      await sendEmailLoginCode(c.env, normalizedEmail, code);
    } catch (error) {
      await c.env.USER_SESSIONS.delete(challengeKeyForEmail(normalizedEmail));
      throw error;
    }

    return c.json({
      success: true,
      codeSent: true,
      expiresInSeconds: EMAIL_LOGIN_CODE_TTL_SECONDS,
    });
  } catch (error) {
    console.error('Email login code request error:', error);
    return c.json(
      {
        error: 'Internal Server Error',
        message: error instanceof Error ? error.message : 'Unknown error',
      },
      500
    );
  }
});

// POST /auth/email/demo-eligibility - Check whether an email domain is eligible for demo access
app.post('/auth/email/demo-eligibility', async c => {
  try {
    const requestBody = (await c.req.json().catch(() => ({}))) as { email?: string };
    const normalizedEmail = normalizeEmailAddress(requestBody.email);
    if (!normalizedEmail) {
      return c.json(
        {
          error: 'Bad Request',
          message: 'A valid email is required.',
        },
        400
      );
    }

    const companyDomain = normalizeCompanyDomain(getEmailDomain(normalizedEmail));
    if (!companyDomain) {
      return c.json({
        success: true,
        eligible: false,
        companyDomain: null,
      });
    }

    const registeredCompany = await resolveRegisteredCompany(c.env, companyDomain);
    if (!registeredCompany) {
      return c.json({
        success: true,
        eligible: false,
        companyDomain,
      });
    }

    return c.json({
      success: true,
      eligible: true,
      companyDomain,
      companyId: registeredCompany.companyId,
      companyName: registeredCompany.companyName,
    });
  } catch (error) {
    console.error('Email demo eligibility check error:', error);
    return c.json(
      {
        error: 'Internal Server Error',
        message: error instanceof Error ? error.message : 'Unknown error',
      },
      500
    );
  }
});

// POST /auth/email/verify-code - Verify one-time code and create a user session
app.post('/auth/email/verify-code', async c => {
  try {
    const requestBody = (await c.req.json().catch(() => ({}))) as { email?: string; code?: string };
    const normalizedEmail = normalizeEmailAddress(requestBody.email);
    const normalizedCode = typeof requestBody.code === 'string' ? requestBody.code.trim() : '';

    if (!normalizedEmail) {
      return c.json(
        {
          error: 'Bad Request',
          message: 'A valid email is required.',
        },
        400
      );
    }

    if (!EMAIL_LOGIN_CODE_RE.test(normalizedCode)) {
      return c.json(
        {
          error: 'Bad Request',
          message: 'A valid 6-digit code is required.',
        },
        400
      );
    }

    if (shouldDelegateEmailLoginAuth(c.env)) {
      return proxyCanonicalEmailLoginAuth(c, '/auth/email/verify-code', {
        email: normalizedEmail,
        code: normalizedCode,
      });
    }

    const signingSecret = c.env.AGLIT_EMAIL_LOGIN_SIGNING_KEY?.trim();
    if (!signingSecret) {
      return c.json(
        {
          error: 'Service Unavailable',
          message: `${EMAIL_LOGIN_SIGNING_SECRET_ENV} is not configured`,
        },
        503
      );
    }

    const clientIp = resolveClientIp(c.req);
    const verifyIpCount = await incrementRateLimit(
      c.env.USER_SESSIONS,
      rateLimitKey('verify_ip', clientIp, EMAIL_LOGIN_VERIFY_WINDOW_SECONDS),
      EMAIL_LOGIN_VERIFY_WINDOW_SECONDS
    );
    if (verifyIpCount > EMAIL_LOGIN_MAX_VERIFY_ATTEMPTS_PER_IP_WINDOW) {
      return c.json(
        {
          error: 'Too Many Requests',
          message: 'Too many verification attempts. Please wait before trying again.',
          retryAfterSeconds: EMAIL_LOGIN_VERIFY_WINDOW_SECONDS,
        },
        429
      );
    }

    const challengeKey = challengeKeyForEmail(normalizedEmail);
    const challengeRaw = await c.env.USER_SESSIONS.get(challengeKey, 'text');
    if (!challengeRaw) {
      return c.json(
        {
          error: 'Unauthorized',
          message: 'Invalid or expired verification code.',
        },
        401
      );
    }

    let challenge: EmailLoginChallengeRecord;
    try {
      challenge = JSON.parse(challengeRaw) as EmailLoginChallengeRecord;
    } catch {
      await c.env.USER_SESSIONS.delete(challengeKey);
      return c.json(
        {
          error: 'Unauthorized',
          message: 'Invalid or expired verification code.',
        },
        401
      );
    }

    const now = Date.now();
    if (challenge.expiresAt <= now) {
      await c.env.USER_SESSIONS.delete(challengeKey);
      return c.json(
        {
          error: 'Unauthorized',
          message: 'Invalid or expired verification code.',
        },
        401
      );
    }

    const expectedHash = await hashEmailLoginCode(signingSecret, normalizedEmail, normalizedCode);
    const matches = timingSafeEqualHex(expectedHash, challenge.codeHash);
    if (!matches) {
      challenge.attempts = Number.isFinite(challenge.attempts) ? challenge.attempts + 1 : 1;
      if (challenge.attempts >= EMAIL_LOGIN_CHALLENGE_MAX_ATTEMPTS) {
        await c.env.USER_SESSIONS.delete(challengeKey);
      } else {
        const remainingTtlSeconds = Math.max(1, Math.floor((challenge.expiresAt - now) / 1000));
        await c.env.USER_SESSIONS.put(challengeKey, JSON.stringify(challenge), {
          expirationTtl: remainingTtlSeconds,
        });
      }
      return c.json(
        {
          error: 'Unauthorized',
          message: 'Invalid or expired verification code.',
        },
        401
      );
    }

    await c.env.USER_SESSIONS.delete(challengeKey);

    const userService = c.get('userService');
    const authService = c.get('authService');
    let user = await userService.getUserByEmail(normalizedEmail);
    if (!user) {
      const names = deriveEmailLoginNames(normalizedEmail);
      const createResult = await userService.createUser(
        {
          email: normalizedEmail,
          firstName: names.firstName,
          lastName: names.lastName,
          provider: 'email' as User['provider'],
        },
        'email' as User['provider'],
        `email_${crypto.randomUUID()}`
      );
      user = createResult.user;
    }

    const session = await authService.createSession(user);
    const isSecure = isSecureRequest(c.req.url);
    const hostSessionOptions = authService.getSecureCookieOptions({
      secure: isSecure,
      sameSite: 'Lax',
    });
    const hostCsrfOptions = authService.getCsrfCookieOptions({
      secure: isSecure,
      sameSite: 'Lax',
    });
    const sessionCookie = `${authService.getSessionCookieName()}=${session.sessionId}; ${hostSessionOptions}`;
    const csrfCookie = `${authService.getCsrfCookieName()}=${encodeURIComponent(session.csrfToken)}; ${hostCsrfOptions}`;
    c.header('Set-Cookie', sessionCookie);
    c.header('Set-Cookie', csrfCookie, { append: true });

    return c.json(
      {
        user,
        sessionId: session.sessionId,
        csrfToken: session.csrfToken,
        message: 'User authenticated successfully',
        authMethod: 'email_code',
      },
      201
    );
  } catch (error) {
    console.error('Email login code verification error:', error);
    return c.json(
      {
        error: 'Internal Server Error',
        message: error instanceof Error ? error.message : 'Unknown error',
      },
      500
    );
  }
});

// POST /create-with-oauth - Create user with Google, Apple, Facebook, Microsoft, or X OAuth
app.post('/create-with-oauth', async c => {
  try {
    const requestBody = (await c.req.json()) as CreateUserWithOAuthRequest & {
      // Additional fields for code exchange flow
      authorizationCode?: string;
      redirectUri?: string;
      codeVerifier?: string;
    };

    const authService = c.get('authService');
    const userService = c.get('userService');
    let enterpriseSeatWarning: string | undefined;

    // Resolve user info based on provider
    let userEmail: string;
    let userId: string;
    let firstName: string | undefined;
    let lastName: string | undefined;
    let accessToken: string | undefined;
    let refreshToken: string | undefined;
    let expiresIn: number | undefined;
    let scopes: string[] | undefined;
    let provider: 'google' | 'apple' | 'facebook' | 'x' | 'microsoft';
    let appleSignInClientId: string | undefined;
    let xUsername: string | undefined;

    if (requestBody.provider === 'apple') {
      // ==================== Apple Sign In Flow ====================
      provider = 'apple';
      infoLog('🍎 [Hono] Processing Apple Sign In request');

      const {
        identityToken,
        authorizationCode,
        firstName: appleFirstName,
        lastName: appleLastName,
      } = requestBody;

      if (!identityToken) {
        return c.json(
          {
            error: 'Bad Request',
            message: 'identityToken is required for Apple Sign In',
          },
          400
        );
      }

      // Verify Apple identity token
      // Accept both Services ID (web) and Bundle ID (iOS native) as valid audiences
      const validAudiences = [
        c.env.APPLE_CLIENT_ID,
        c.env.APPLE_BUNDLE_ID,
        getAppleMobileBundleId(c.env),
      ].filter((s): s is string => Boolean(s));
      const appleUserInfo = await authService.verifyAppleIdentityToken(
        identityToken,
        validAudiences
      );

      if (!appleUserInfo) {
        return c.json(
          {
            error: 'Unauthorized',
            message: 'Invalid Apple identity token',
          },
          401
        );
      }

      userEmail = appleUserInfo.email;
      userId = appleUserInfo.id;
      appleSignInClientId = appleUserInfo.matchedClientId || undefined;
      // Apple only provides name on first sign-in
      firstName = appleFirstName ?? appleUserInfo.firstName;
      lastName = appleLastName ?? appleUserInfo.lastName;

      // If authorization code provided, exchange for refresh token
      if (authorizationCode && c.env.APPLE_PRIVATE_KEY) {
        try {
          // Use the client ID that was matched during identity token verification
          // iOS native auth uses Bundle ID, web auth uses Services ID
          const tokenExchangeClientId = appleUserInfo.matchedClientId || c.env.APPLE_CLIENT_ID;
          appleSignInClientId = tokenExchangeClientId;
          infoLog('🍎 [Hono] Using client ID for token exchange:', tokenExchangeClientId);

          // Generate client secret (Apple requires JWT as client_secret)
          const clientSecret = await authService.generateAppleClientSecret(
            c.env.APPLE_TEAM_ID,
            tokenExchangeClientId,
            c.env.APPLE_KEY_ID,
            c.env.APPLE_PRIVATE_KEY
          );

          // For Apple, redirect_uri should match what was used in the sign-in request
          const appleRedirectUri =
            requestBody.redirectUri || 'https://app.aglit.ai/auth/apple/callback';

          const tokenResult = await authService.exchangeAppleAuthorizationCode(
            authorizationCode,
            tokenExchangeClientId,
            clientSecret,
            appleRedirectUri
          );

          if (tokenResult) {
            accessToken = tokenResult.accessToken;
            refreshToken = tokenResult.refreshToken;
            expiresIn = tokenResult.expiresIn;
            infoLog('✅ [Hono] Apple authorization code exchanged for tokens');
          }
        } catch (appleTokenError) {
          console.warn('⚠️ [Hono] Failed to exchange Apple authorization code:', appleTokenError);
          // Continue without refresh token - identity token is still valid
        }
      }

      infoLog('✅ [Hono] Apple Sign In verified', {
        email: userEmail,
        hasRefreshToken: !!refreshToken,
      });
    } else if (requestBody.provider === 'google') {
      // ==================== Google Sign In Flow ====================
      provider = 'google';
      const { authorizationCode, redirectUri } = requestBody;
      const normalizedRedirectUri = redirectUri?.trim() || null;

      if (normalizedRedirectUri && !isAllowedOauthRedirectUri(normalizedRedirectUri)) {
        console.warn(
          '⚠️ [Hono] Ignoring OAuth callback with unexpected redirect:',
          normalizedRedirectUri
        );
        return c.json(
          {
            error: 'Unauthorized',
            message: 'Invalid redirect origin',
          },
          401
        );
      }

      if (!authorizationCode) {
        return c.json(
          {
            error: 'Bad Request',
            message: 'authorizationCode is required for Google Sign In',
          },
          400
        );
      }

      // Debug: Check environment variables
      infoLog('🔍 [Debug] Environment check:', {
        hasClientId: !!c.env.GOOGLE_CLIENT_ID,
        hasClientSecret: !!c.env.GOOGLE_CLIENT_SECRET,
        clientIdLength: c.env.GOOGLE_CLIENT_ID?.length,
        availableEnvKeys: Object.keys(c.env).filter(key => key.startsWith('GOOGLE')),
      });

      // Secure flow: Exchange authorization code for access token (server-side with client secret)
      const tokenResult = await authService.exchangeCodeForToken(
        authorizationCode,
        c.env.GOOGLE_CLIENT_ID,
        c.env.GOOGLE_CLIENT_SECRET,
        normalizedRedirectUri ?? undefined
      );

      if (!tokenResult) {
        return c.json(
          {
            error: 'Unauthorized',
            message: 'Invalid authorization code or redirect URI',
          },
          401
        );
      }

      const googleUserInfo = tokenResult.userInfo;
      userEmail = googleUserInfo.email;
      userId = googleUserInfo.id;
      firstName = googleUserInfo.given_name;
      lastName = googleUserInfo.family_name;
      accessToken = tokenResult.accessToken;
      refreshToken = tokenResult.refreshToken;
      expiresIn = tokenResult.expiresIn;
      scopes = tokenResult.scopes;

      infoLog('✅ [Hono] Using secure OAuth flow with authorization code', {
        hasAccessToken: !!tokenResult.accessToken,
        hasRefreshToken: !!tokenResult.refreshToken,
        expiresIn: expiresIn,
        googleUserId: userId, // Log the Google ID to trace double-prefix issue
      });
    } else if (requestBody.provider === 'facebook') {
      // ==================== Facebook Login Flow ====================
      provider = 'facebook';
      const { authorizationCode, redirectUri } = requestBody;
      const normalizedRedirectUri = redirectUri?.trim() || null;

      if (!authorizationCode) {
        return c.json(
          {
            error: 'Bad Request',
            message: 'authorizationCode is required for Facebook Sign In',
          },
          400
        );
      }

      if (!normalizedRedirectUri) {
        return c.json(
          {
            error: 'Bad Request',
            message: 'redirectUri is required for Facebook Sign In',
          },
          400
        );
      }

      if (!isAllowedOauthRedirectUri(normalizedRedirectUri)) {
        return c.json(
          {
            error: 'Unauthorized',
            message: 'Invalid redirect origin',
          },
          401
        );
      }

      const loginCredentials = resolveFacebookLoginOauthCredentials(c.env);
      if (!loginCredentials) {
        return c.json(
          {
            error: 'Service Unavailable',
            message: 'Facebook Sign In is not configured',
            reason: 'public_api_facebook_oauth_not_configured',
            requiredEnv: [
              'FACEBOOK_LOGIN_APP_ID',
              'FACEBOOK_LOGIN_APP_SECRET',
              'FACEBOOK_APP_ID',
              'FACEBOOK_APP_SECRET',
            ],
          },
          503
        );
      }

      infoLog('Facebook login OAuth credential source selected', {
        source: loginCredentials.source,
      });

      const tokenResult = await authService.exchangeFacebookAuthorizationCode(
        authorizationCode,
        loginCredentials.appId,
        loginCredentials.appSecret,
        normalizedRedirectUri
      );

      if (!tokenResult?.accessToken) {
        return c.json(
          {
            error: 'Unauthorized',
            message: 'Invalid Facebook authorization code or redirect URI',
          },
          401
        );
      }

      const facebookUserInfo = tokenResult.userInfo;
      const facebookEmail = facebookUserInfo?.email?.trim();
      const facebookId = facebookUserInfo?.id?.trim();

      if (!facebookEmail || !facebookId) {
        return c.json(
          {
            error: 'Bad Request',
            message:
              'Facebook account did not provide required id/email. Ensure email scope is granted on the app and user account.',
          },
          400
        );
      }

      userEmail = facebookEmail;
      userId = facebookId;
      firstName =
        facebookUserInfo?.first_name || facebookUserInfo?.name?.trim().split(/\s+/)[0] || undefined;
      lastName = facebookUserInfo?.last_name;
      accessToken = tokenResult.accessToken;
      expiresIn = tokenResult.expiresIn;
      scopes = tokenResult.scopes;
    } else if (requestBody.provider === 'microsoft') {
      provider = 'microsoft';
      const { authorizationCode, redirectUri, codeVerifier } = requestBody;
      const normalizedRedirectUri = redirectUri?.trim() || null;

      if (!authorizationCode) {
        return c.json(
          {
            error: 'Bad Request',
            message: 'authorizationCode is required for Microsoft Sign In',
          },
          400
        );
      }

      if (!normalizedRedirectUri) {
        return c.json(
          {
            error: 'Bad Request',
            message: 'redirectUri is required for Microsoft Sign In',
          },
          400
        );
      }

      if (!isAllowedOauthRedirectUri(normalizedRedirectUri)) {
        return c.json(
          {
            error: 'Unauthorized',
            message: 'Invalid redirect origin',
          },
          401
        );
      }

      const microsoftCredentials = resolveMicrosoftLoginOauthCredentials(c.env);
      if (!microsoftCredentials) {
        return c.json(
          {
            error: 'Service Unavailable',
            message: 'Microsoft Sign In is not configured',
            reason: 'public_api_microsoft_oauth_not_configured',
            requiredEnv: ['MICROSOFT_LOGIN_CLIENT_ID', 'MICROSOFT_CLIENT_ID', 'AZURE_CLIENT_ID'],
          },
          503
        );
      }

      const tokenResult = await authService.exchangeMicrosoftAuthorizationCode(
        authorizationCode,
        microsoftCredentials.clientId,
        normalizedRedirectUri,
        {
          clientSecret: microsoftCredentials.clientSecret,
          codeVerifier: codeVerifier?.trim() || undefined,
          tenantId: microsoftCredentials.tenantId,
        }
      );

      if (!tokenResult?.accessToken || !tokenResult.userInfo?.id || !tokenResult.userInfo.email) {
        return c.json(
          {
            error: 'Unauthorized',
            message: 'Invalid Microsoft authorization code or redirect URI',
          },
          401
        );
      }

      userEmail = tokenResult.userInfo.email;
      userId = tokenResult.userInfo.id;
      firstName = tokenResult.userInfo.firstName || undefined;
      lastName = tokenResult.userInfo.lastName || undefined;
      accessToken = tokenResult.accessToken;
      refreshToken = tokenResult.refreshToken;
      expiresIn = tokenResult.expiresIn;
      scopes = tokenResult.scopes;
    } else if (requestBody.provider === 'x') {
      provider = 'x';
      let tokenResult:
        | {
            accessToken: string;
            refreshToken?: string;
            expiresIn?: number;
            scopes?: string[];
            userInfo?: {
              id: string;
              name?: string;
              username?: string;
              confirmed_email?: string;
              profile_image_url?: string;
            };
          }
        | {
            accessToken: string;
            accessTokenSecret: string;
            userInfo?: {
              id: string;
              name?: string;
              username?: string;
              confirmed_email?: string;
              profile_image_url?: string;
            };
          }
        | null = null;

      if (
        'oauthToken' in requestBody &&
        'oauthVerifier' in requestBody &&
        'oauthTokenSecret' in requestBody
      ) {
        const oauthToken = requestBody.oauthToken?.trim();
        const oauthVerifier = requestBody.oauthVerifier?.trim();
        const oauthTokenSecret = requestBody.oauthTokenSecret?.trim();

        if (!oauthToken || !oauthVerifier || !oauthTokenSecret) {
          return c.json(
            {
              error: 'Bad Request',
              message: 'oauthToken, oauthVerifier, and oauthTokenSecret are required for X Sign In',
            },
            400
          );
        }

        const consumerKey = c.env.X_CONSUMER_KEY?.trim();
        const consumerSecret = c.env.X_CONSUMER_SECRET?.trim();
        if (!consumerKey || !consumerSecret) {
          return c.json(
            {
              error: 'Service Unavailable',
              message: 'X Sign In is not configured',
              reason: 'public_api_x_oauth1_not_configured',
              requiredEnv: ['X_CONSUMER_KEY', 'X_CONSUMER_SECRET'],
            },
            503
          );
        }

        tokenResult = await authService.exchangeXOAuth1RequestToken(
          oauthToken,
          oauthVerifier,
          oauthTokenSecret,
          consumerKey,
          consumerSecret
        );
      } else {
        const { authorizationCode, redirectUri, codeVerifier } = requestBody;
        const normalizedRedirectUri = redirectUri?.trim() || null;
        const normalizedCodeVerifier = codeVerifier?.trim() || null;

        if (!authorizationCode) {
          return c.json(
            {
              error: 'Bad Request',
              message: 'authorizationCode is required for X Sign In',
            },
            400
          );
        }

        if (!normalizedRedirectUri) {
          return c.json(
            {
              error: 'Bad Request',
              message: 'redirectUri is required for X Sign In',
            },
            400
          );
        }

        if (!normalizedCodeVerifier) {
          return c.json(
            {
              error: 'Bad Request',
              message: 'codeVerifier is required for X Sign In',
            },
            400
          );
        }

        if (!isAllowedOauthRedirectUri(normalizedRedirectUri)) {
          return c.json(
            {
              error: 'Unauthorized',
              message: 'Invalid redirect origin',
            },
            401
          );
        }

        const clientId = c.env.X_CLIENT_ID?.trim();
        const clientSecret = c.env.X_CLIENT_SECRET?.trim();
        if (!clientId) {
          return c.json(
            {
              error: 'Service Unavailable',
              message: 'X Sign In is not configured',
              reason: 'public_api_x_oauth_not_configured',
              requiredEnv: ['X_CLIENT_ID'],
            },
            503
          );
        }

        tokenResult = await authService.exchangeXAuthorizationCode(
          authorizationCode,
          clientId,
          normalizedRedirectUri,
          normalizedCodeVerifier,
          clientSecret || undefined
        );
      }

      if (!tokenResult?.accessToken) {
        return c.json(
          {
            error: 'Unauthorized',
            message: 'Invalid X authorization code, redirect URI, or PKCE verifier',
          },
          401
        );
      }

      const xUserInfo = tokenResult.userInfo;
      const xEmail = xUserInfo?.confirmed_email?.trim();
      const xId = xUserInfo?.id?.trim();

      if (!xId) {
        return c.json(
          {
            error: 'Bad Request',
            message: 'X account did not provide a stable user id.',
          },
          400
        );
      }

      userEmail = xEmail || buildSyntheticXEmail(xId);
      userId = xId;
      xUsername = xUserInfo?.username?.trim() || undefined;
      const xDisplayName = xUserInfo?.name?.trim() || '';
      const xNameParts = xDisplayName ? xDisplayName.split(/\s+/).filter(Boolean) : [];
      firstName = xNameParts[0] || xUsername;
      lastName = xNameParts.length > 1 ? xNameParts.slice(1).join(' ') : undefined;
      accessToken = tokenResult.accessToken;
      refreshToken = 'refreshToken' in tokenResult ? tokenResult.refreshToken : undefined;
      expiresIn = 'expiresIn' in tokenResult ? tokenResult.expiresIn : undefined;
      scopes = 'scopes' in tokenResult ? tokenResult.scopes : undefined;
    } else {
      return c.json(
        {
          error: 'Bad Request',
          message: 'provider must be "google", "apple", "facebook", "microsoft", or "x"',
        },
        400
      );
    }

    // ==================== Common User Creation/Update Logic ====================
    const normalizedUserEmail = normalizeEmailAddress(userEmail);
    if (!normalizedUserEmail) {
      return c.json(
        {
          error: 'Bad Request',
          message: 'OAuth provider did not return a valid email.',
        },
        400
      );
    }
    userEmail = normalizedUserEmail;

    // Check if user already exists
    let user = await userService.getUserByEmail(userEmail);
    const userAlreadyExists = !!user;

    if (!user) {
      // Create new user
      infoLog(`🔍 [Hono] Creating new user with externalId=${userId}, provider=${provider}`);
      const createResult = await userService.createUser(
        {
          email: userEmail,
          firstName: firstName || '',
          lastName: lastName || '',
          provider,
        },
        provider,
        userId
      );
      user = createResult.user;
      infoLog(`✅ [Hono] Created new user via ${provider} OAuth:`, {
        email: user.email,
        id: user.id,
        userId: user.userId,
      });
    } else {
      infoLog(`✅ [Hono] Authenticating existing user via ${provider} OAuth:`, {
        email: user.email,
        id: user.id,
        userId: user.userId,
      });
    }

    if (!user) {
      throw new Error('Failed to resolve user after OAuth flow');
    }

    const expiresInSeconds = typeof expiresIn === 'number' ? expiresIn : undefined;
    const accessTokenExpiresAt = expiresInSeconds
      ? new Date(Date.now() + expiresInSeconds * 1000).toISOString()
      : undefined;

    // Build update payload based on provider
    const userUpdatePayload: UpdateUserRequest = {};

    if (provider === 'google') {
      // Preserve existing stored refresh/access tokens when OAuth does not return replacements.
      if (refreshToken !== undefined) {
        userUpdatePayload.googleRefreshToken = refreshToken;
      }
      if (accessToken !== undefined) {
        userUpdatePayload.googleAccessToken = accessToken;
      }
      if (accessTokenExpiresAt !== undefined) {
        userUpdatePayload.googleAccessTokenExpiresAt = accessTokenExpiresAt;
      }
    } else if (provider === 'apple') {
      // Preserve existing stored refresh/access tokens when OAuth does not return replacements.
      if (refreshToken !== undefined) {
        userUpdatePayload.appleRefreshToken = refreshToken;
      }
      if (accessToken !== undefined) {
        userUpdatePayload.appleAccessToken = accessToken;
      }
      if (accessTokenExpiresAt !== undefined) {
        userUpdatePayload.appleAccessTokenExpiresAt = accessTokenExpiresAt;
      }
      if (appleSignInClientId !== undefined) {
        userUpdatePayload.appleSignInClientId = appleSignInClientId;
      }
    } else if (provider === 'facebook') {
      if (accessToken !== undefined) {
        userUpdatePayload.facebookAccessToken = accessToken;
      }
      if (accessTokenExpiresAt !== undefined) {
        userUpdatePayload.facebookAccessTokenExpiresAt = accessTokenExpiresAt;
      }
    } else if (provider === 'microsoft') {
      if (refreshToken !== undefined) {
        userUpdatePayload.microsoftRefreshToken = refreshToken;
      }
      if (accessToken !== undefined) {
        userUpdatePayload.microsoftAccessToken = accessToken;
      }
      if (accessTokenExpiresAt !== undefined) {
        userUpdatePayload.microsoftAccessTokenExpiresAt = accessTokenExpiresAt;
      }
    } else if (provider === 'x') {
      if (refreshToken !== undefined) {
        userUpdatePayload.xRefreshToken = refreshToken;
      }
      if (accessToken !== undefined) {
        userUpdatePayload.xAccessToken = accessToken;
      }
      if (accessTokenExpiresAt !== undefined) {
        userUpdatePayload.xAccessTokenExpiresAt = accessTokenExpiresAt;
      }
      if (xUsername !== undefined) {
        userUpdatePayload.xUsername = xUsername;
      }
    }

    // Update name if changed (Apple provides name only on first sign-in)
    if (userAlreadyExists && firstName && firstName !== user.firstName) {
      userUpdatePayload.firstName = firstName;
    }
    if (userAlreadyExists && lastName && lastName !== user.lastName) {
      userUpdatePayload.lastName = lastName;
    }

    const applyUserUpdates = () => {
      let mutated = false;

      if (userUpdatePayload.firstName) {
        user.firstName = userUpdatePayload.firstName;
        mutated = true;
      }
      if (userUpdatePayload.lastName) {
        user.lastName = userUpdatePayload.lastName;
        mutated = true;
      }

      // Google token updates
      if (userUpdatePayload.googleRefreshToken !== undefined) {
        if (userUpdatePayload.googleRefreshToken) {
          user.googleRefreshToken = userUpdatePayload.googleRefreshToken;
        } else {
          delete user.googleRefreshToken;
        }
        mutated = true;
      }

      if (userUpdatePayload.googleAccessToken !== undefined) {
        if (userUpdatePayload.googleAccessToken) {
          user.googleAccessToken = userUpdatePayload.googleAccessToken;
        } else {
          delete user.googleAccessToken;
        }
        mutated = true;
      }

      if (userUpdatePayload.googleAccessTokenExpiresAt !== undefined) {
        if (userUpdatePayload.googleAccessTokenExpiresAt) {
          user.googleAccessTokenExpiresAt = userUpdatePayload.googleAccessTokenExpiresAt;
        } else {
          delete user.googleAccessTokenExpiresAt;
        }
        mutated = true;
      }

      // Apple token updates
      if (userUpdatePayload.appleRefreshToken !== undefined) {
        if (userUpdatePayload.appleRefreshToken) {
          user.appleRefreshToken = userUpdatePayload.appleRefreshToken;
        } else {
          delete user.appleRefreshToken;
        }
        mutated = true;
      }

      if (userUpdatePayload.appleAccessToken !== undefined) {
        if (userUpdatePayload.appleAccessToken) {
          user.appleAccessToken = userUpdatePayload.appleAccessToken;
        } else {
          delete user.appleAccessToken;
        }
        mutated = true;
      }

      if (userUpdatePayload.appleAccessTokenExpiresAt !== undefined) {
        if (userUpdatePayload.appleAccessTokenExpiresAt) {
          user.appleAccessTokenExpiresAt = userUpdatePayload.appleAccessTokenExpiresAt;
        } else {
          delete user.appleAccessTokenExpiresAt;
        }
        mutated = true;
      }

      if (userUpdatePayload.appleSignInClientId !== undefined) {
        if (userUpdatePayload.appleSignInClientId) {
          user.appleSignInClientId = userUpdatePayload.appleSignInClientId;
        } else {
          delete user.appleSignInClientId;
        }
        mutated = true;
      }

      // Facebook token updates
      if (userUpdatePayload.facebookAccessToken !== undefined) {
        if (userUpdatePayload.facebookAccessToken) {
          user.facebookAccessToken = userUpdatePayload.facebookAccessToken;
        } else {
          delete user.facebookAccessToken;
        }
        mutated = true;
      }

      if (userUpdatePayload.facebookAccessTokenExpiresAt !== undefined) {
        if (userUpdatePayload.facebookAccessTokenExpiresAt) {
          user.facebookAccessTokenExpiresAt = userUpdatePayload.facebookAccessTokenExpiresAt;
        } else {
          delete user.facebookAccessTokenExpiresAt;
        }
        mutated = true;
      }

      if (userUpdatePayload.microsoftRefreshToken !== undefined) {
        if (userUpdatePayload.microsoftRefreshToken) {
          user.microsoftRefreshToken = userUpdatePayload.microsoftRefreshToken;
        } else {
          delete user.microsoftRefreshToken;
        }
        mutated = true;
      }

      if (userUpdatePayload.microsoftAccessToken !== undefined) {
        if (userUpdatePayload.microsoftAccessToken) {
          user.microsoftAccessToken = userUpdatePayload.microsoftAccessToken;
        } else {
          delete user.microsoftAccessToken;
        }
        mutated = true;
      }

      if (userUpdatePayload.microsoftAccessTokenExpiresAt !== undefined) {
        if (userUpdatePayload.microsoftAccessTokenExpiresAt) {
          user.microsoftAccessTokenExpiresAt = userUpdatePayload.microsoftAccessTokenExpiresAt;
        } else {
          delete user.microsoftAccessTokenExpiresAt;
        }
        mutated = true;
      }

      if (userUpdatePayload.xRefreshToken !== undefined) {
        if (userUpdatePayload.xRefreshToken) {
          user.xRefreshToken = userUpdatePayload.xRefreshToken;
        } else {
          delete user.xRefreshToken;
        }
        mutated = true;
      }

      if (userUpdatePayload.xAccessToken !== undefined) {
        if (userUpdatePayload.xAccessToken) {
          user.xAccessToken = userUpdatePayload.xAccessToken;
        } else {
          delete user.xAccessToken;
        }
        mutated = true;
      }

      if (userUpdatePayload.xAccessTokenExpiresAt !== undefined) {
        if (userUpdatePayload.xAccessTokenExpiresAt) {
          user.xAccessTokenExpiresAt = userUpdatePayload.xAccessTokenExpiresAt;
        } else {
          delete user.xAccessTokenExpiresAt;
        }
        mutated = true;
      }

      if (userUpdatePayload.xUsername !== undefined) {
        if (userUpdatePayload.xUsername) {
          user.xUsername = userUpdatePayload.xUsername;
        } else {
          delete user.xUsername;
        }
        mutated = true;
      }

      if (mutated) {
        user.updatedAt = new Date().toISOString();
      }

      return mutated;
    };

    applyUserUpdates();

    // Use persisted user tokens as fallback when the OAuth provider omits refreshed values.
    const effectiveAccessToken =
      provider === 'google'
        ? accessToken || user.googleAccessToken
        : provider === 'apple'
          ? accessToken || user.appleAccessToken
          : provider === 'facebook'
            ? accessToken || user.facebookAccessToken
            : provider === 'microsoft'
              ? accessToken || user.microsoftAccessToken
              : accessToken || user.xAccessToken;
    const effectiveRefreshToken =
      provider === 'google'
        ? refreshToken || user.googleRefreshToken
        : provider === 'apple'
          ? refreshToken || user.appleRefreshToken
          : provider === 'x'
            ? refreshToken || user.xRefreshToken
            : provider === 'microsoft'
              ? refreshToken || user.microsoftRefreshToken
              : undefined;
    const effectiveAccessTokenExpiresAt =
      provider === 'google'
        ? accessTokenExpiresAt || user.googleAccessTokenExpiresAt
        : provider === 'apple'
          ? accessTokenExpiresAt || user.appleAccessTokenExpiresAt
          : provider === 'facebook'
            ? accessTokenExpiresAt || user.facebookAccessTokenExpiresAt
            : provider === 'microsoft'
              ? accessTokenExpiresAt || user.microsoftAccessTokenExpiresAt
              : accessTokenExpiresAt || user.xAccessTokenExpiresAt;
    const effectiveExpiresInSeconds = effectiveAccessTokenExpiresAt
      ? Math.max(
          1,
          Math.floor((new Date(effectiveAccessTokenExpiresAt).getTime() - Date.now()) / 1000)
        )
      : expiresInSeconds;

    if (!userAlreadyExists && user.email && c.env.ENTERPRISE_SEATS) {
      const domain = user.email.split('@')[1]?.toLowerCase() ?? null;

      if (domain) {
        const seatKey = `enterprise_seats:${domain}`;
        try {
          let record: EnterpriseSeatRecord | null = null;
          const existing = await c.env.ENTERPRISE_SEATS.get(seatKey);
          if (existing) {
            try {
              record = JSON.parse(existing) as EnterpriseSeatRecord;
            } catch (parseError) {
              console.warn(
                `[EnterpriseSeats] Failed to parse existing record for domain ${domain}:`,
                parseError
              );
            }
          }

          const nowIso = new Date().toISOString();
          if (!record) {
            record = {
              domain,
              totalSeats: 0,
              usedSeats: 0,
              updatedAt: nowIso,
            };
          }

          record.usedSeats = Math.max(0, (record.usedSeats ?? 0) + 1);
          record.updatedAt = nowIso;
          record.lastSeatChangeAt = nowIso;

          const totalSeats = typeof record.totalSeats === 'number' ? record.totalSeats : 0;
          const remainingSeats = totalSeats - record.usedSeats;

          if (totalSeats <= 0 || remainingSeats < 0) {
            enterpriseSeatWarning =
              'Your organization has reached its allocated Enterprise seats. Our team will contact you to extend your seat capacity.';
            console.error(
              `[EnterpriseSeats] Seat allocation exceeded for domain ${domain}. totalSeats=${totalSeats}, usedSeats=${record.usedSeats}`
            );
          }

          await c.env.ENTERPRISE_SEATS.put(seatKey, JSON.stringify(record));
        } catch (seatError) {
          console.error(
            `[EnterpriseSeats] Failed to update enterprise seat allocation for domain ${domain}:`,
            seatError
          );
        }
      }
    }

    const shouldPersistUserUpdate =
      userUpdatePayload.firstName !== undefined ||
      userUpdatePayload.lastName !== undefined ||
      userUpdatePayload.googleRefreshToken !== undefined ||
      userUpdatePayload.googleAccessToken !== undefined ||
      userUpdatePayload.googleAccessTokenExpiresAt !== undefined ||
      userUpdatePayload.appleRefreshToken !== undefined ||
      userUpdatePayload.appleAccessToken !== undefined ||
      userUpdatePayload.appleAccessTokenExpiresAt !== undefined ||
      userUpdatePayload.appleSignInClientId !== undefined ||
      userUpdatePayload.facebookAccessToken !== undefined ||
      userUpdatePayload.facebookAccessTokenExpiresAt !== undefined ||
      userUpdatePayload.microsoftRefreshToken !== undefined ||
      userUpdatePayload.microsoftAccessToken !== undefined ||
      userUpdatePayload.microsoftAccessTokenExpiresAt !== undefined ||
      userUpdatePayload.xRefreshToken !== undefined ||
      userUpdatePayload.xAccessToken !== undefined ||
      userUpdatePayload.xAccessTokenExpiresAt !== undefined ||
      userUpdatePayload.xUsername !== undefined;

    const resolveExecutionCtx = (): { waitUntil?: (promise: Promise<unknown>) => void } | null => {
      try {
        return (c.executionCtx as { waitUntil?: (promise: Promise<unknown>) => void }) || null;
      } catch {
        return null;
      }
    };
    const executionCtx = resolveExecutionCtx();

    if (shouldPersistUserUpdate) {
      const persistUserMutation = userService
        .updateUser(user.id, userUpdatePayload)
        .then(() => {
          if (userAlreadyExists) {
            infoLog(`✅ [Hono] Updated existing user profile from ${provider} OAuth:`, user.email);
          }
        })
        .catch(error => {
          console.warn('[Hono] Failed to persist OAuth profile for user', user.email, error);
        });

      if (executionCtx && typeof executionCtx.waitUntil === 'function') {
        executionCtx.waitUntil(persistUserMutation);
      } else {
        await persistUserMutation;
      }
    }

    const session = await authService.createSession(user);

    const persistSessionTokens = authService
      .storeSessionTokens(session.sessionId, {
        accessToken: effectiveAccessToken,
        refreshToken: effectiveRefreshToken,
        expiresInSeconds: effectiveExpiresInSeconds,
        expiresAt: effectiveAccessTokenExpiresAt,
      })
      .catch(error => {
        console.warn('[Hono] Failed to persist session tokens for user', user.email, error);
      });

    if (executionCtx && typeof executionCtx.waitUntil === 'function') {
      executionCtx.waitUntil(persistSessionTokens);
    } else {
      await persistSessionTokens;
    }
    // Use SameSite=Lax to allow cookies to be sent on OAuth redirects
    // Strict would block cookies from being sent when redirecting from OAuth providers
    // Secure flag depends on request protocol (same code path for dev/prod)
    const isSecure = isSecureRequest(c.req.url);
    const hostSessionOptions = authService.getSecureCookieOptions({
      secure: isSecure,
      sameSite: 'Lax',
    });
    const hostCsrfOptions = authService.getCsrfCookieOptions({
      secure: isSecure,
      sameSite: 'Lax',
    });
    const sessionCookie = `${authService.getSessionCookieName()}=${session.sessionId}; ${hostSessionOptions}`;
    const csrfCookie = `${authService.getCsrfCookieName()}=${encodeURIComponent(session.csrfToken)}; ${hostCsrfOptions}`;

    infoLog('🍪 [OAuth] Setting session cookie:', sessionCookie);
    infoLog('🍪 [OAuth] Setting CSRF cookie:', csrfCookie);

    c.header('Set-Cookie', sessionCookie);
    c.header('Set-Cookie', csrfCookie, { append: true });

    if (effectiveAccessToken) {
      // httpOnly: false allows JavaScript to read the cookie for WebSocket auth
      // WebSocket connections can't use cookies directly in some environments,
      // so the client reads this cookie and passes it as a 'token' query param
      const accessTokenOptions = authService.getSecureCookieOptions({
        secure: isSecure,
        sameSite: 'Lax',
        maxAgeSeconds: effectiveExpiresInSeconds ?? 3600,
        httpOnly: false,
      });
      c.header(
        'Set-Cookie',
        `aglit_access_token=${encodeURIComponent(effectiveAccessToken)}; ${accessTokenOptions}`,
        { append: true }
      );
    }

    if (effectiveRefreshToken) {
      const refreshTokenOptions = authService.getSecureCookieOptions({
        secure: isSecure,
        sameSite: 'Lax',
        maxAgeSeconds: 60 * 60 * 24 * 30,
      });
      c.header(
        'Set-Cookie',
        `aglit_refresh_token=${encodeURIComponent(effectiveRefreshToken)}; ${refreshTokenOptions}`,
        { append: true }
      );
    }

    if (effectiveAccessTokenExpiresAt) {
      const expiresCookieOptions = authService.getSecureCookieOptions({
        secure: isSecure,
        sameSite: 'Lax',
        maxAgeSeconds: effectiveExpiresInSeconds ?? 3600,
      });
      c.header(
        'Set-Cookie',
        `aglit_access_token_expires_at=${encodeURIComponent(effectiveAccessTokenExpiresAt)}; ${expiresCookieOptions}`,
        { append: true }
      );
    }

    const response: CreateUserWithOAuthResponse = {
      user,
      sessionId: session.sessionId,
      message: 'User authenticated successfully',
      accessToken: effectiveAccessToken, // Include access token for desktop app
      refreshToken: effectiveRefreshToken, // Include refresh token for automatic refresh
      expiresIn: effectiveExpiresInSeconds, // Include token expiry for accurate session management
      accessTokenExpiresAt: effectiveAccessTokenExpiresAt,
      scopes,
      csrfToken: session.csrfToken,
      seatWarning: enterpriseSeatWarning,
    };

    return c.json(response, 201);
  } catch (error) {
    console.error('OAuth create user error:', error);
    return c.json(
      {
        error: 'Internal Server Error',
        message: error instanceof Error ? error.message : 'Unknown error',
      },
      500
    );
  }
});

// POST /refresh-token - Refresh access token using refresh token (Google, Apple, Microsoft, or X)
app.post('/refresh-token', async c => {
  try {
    const { refreshToken, provider, userEmail } = (await c.req.json()) as {
      refreshToken?: string;
      provider?: 'google' | 'apple' | 'facebook' | 'x' | 'microsoft';
      userEmail?: string;
    };

    if (!refreshToken) {
      return c.json(
        {
          error: 'Bad Request',
          message: 'refreshToken is required',
        },
        400
      );
    }

    // Default to google for backwards compatibility
    const authProvider = provider || 'google';
    infoLog('🔄 [Hono] Token refresh request received', { provider: authProvider });

    if (authProvider === 'facebook') {
      return c.json(
        {
          error: 'Bad Request',
          message:
            'Facebook token refresh is not supported in /refresh-token. Re-run OAuth to obtain a fresh token.',
        },
        400
      );
    }

    const authService = c.get('authService');
    const userService = c.get('userService');

    let result: {
      accessToken: string;
      refreshToken?: string;
      expiresIn?: number;
      scopes?: string[];
    } | null = null;

    if (authProvider === 'apple') {
      // Apple token refresh requires client secret JWT
      if (!c.env.APPLE_PRIVATE_KEY) {
        console.error('❌ [Hono] Apple private key not configured for token refresh');
        return c.json(
          {
            error: 'Service Unavailable',
            message: 'Apple Sign In refresh not configured',
          },
          503
        );
      }

      let resolvedAppleClientId: string | undefined;
      let appleUser: User | null = null;

      if (userEmail) {
        try {
          appleUser = await userService.getUserByEmail(userEmail);
          if (appleUser?.appleSignInClientId) {
            resolvedAppleClientId = appleUser.appleSignInClientId;
          }
        } catch (lookupError) {
          console.warn('⚠️ [Hono] Failed to lookup Apple user by email for refresh', {
            userEmail,
            error: lookupError instanceof Error ? lookupError.message : String(lookupError),
          });
        }
      }

      const appleClientIdCandidates = Array.from(
        new Set(
          [
            resolvedAppleClientId,
            c.env.APPLE_CLIENT_ID,
            c.env.APPLE_BUNDLE_ID,
            getAppleMobileBundleId(c.env),
          ].filter((id): id is string => Boolean(id && id.trim()))
        )
      );

      if (appleClientIdCandidates.length === 0) {
        console.error('❌ [Hono] No Apple client IDs configured for token refresh');
        return c.json(
          {
            error: 'Service Unavailable',
            message: 'Apple Sign In refresh not configured',
          },
          503
        );
      }

      if (resolvedAppleClientId) {
        infoLog('🍎 [Hono] Using stored Apple client ID for refresh', {
          userEmail,
          appleClientIdForRefresh: resolvedAppleClientId,
        });
      }

      let successfulAppleClientId: string | undefined;
      for (const appleClientIdForRefresh of appleClientIdCandidates) {
        try {
          // Generate Apple client secret
          const clientSecret = await authService.generateAppleClientSecret(
            c.env.APPLE_TEAM_ID,
            appleClientIdForRefresh,
            c.env.APPLE_KEY_ID,
            c.env.APPLE_PRIVATE_KEY
          );

          // Refresh Apple token
          const appleResult = await authService.refreshAppleToken(
            refreshToken,
            appleClientIdForRefresh,
            clientSecret
          );

          if (!appleResult) {
            continue;
          }

          successfulAppleClientId = appleClientIdForRefresh;
          result = {
            accessToken: appleResult.accessToken,
            expiresIn: appleResult.expiresIn,
            // Apple doesn't return a new refresh token on refresh
          };
          break;
        } catch (refreshAttemptError) {
          console.warn('⚠️ [Hono] Apple refresh attempt failed unexpectedly', {
            appleClientIdForRefresh,
            error:
              refreshAttemptError instanceof Error
                ? refreshAttemptError.message
                : String(refreshAttemptError),
          });
        }
      }

      if (
        result &&
        appleUser &&
        successfulAppleClientId &&
        appleUser.appleSignInClientId !== successfulAppleClientId &&
        appleUser.provider === 'apple' &&
        typeof appleUser.appleRefreshToken === 'string' &&
        appleUser.appleRefreshToken === refreshToken
      ) {
        try {
          await userService.updateUser(appleUser.id, {
            appleSignInClientId: successfulAppleClientId,
          });
          infoLog('✅ [Hono] Updated stored Apple client ID after successful refresh', {
            userEmail: appleUser.email,
            appleSignInClientId: successfulAppleClientId,
          });
        } catch (persistClientIdError) {
          console.warn('⚠️ [Hono] Failed to persist Apple client ID after refresh', {
            userEmail: appleUser.email,
            error:
              persistClientIdError instanceof Error
                ? persistClientIdError.message
                : String(persistClientIdError),
          });
        }
      } else if (result && appleUser && successfulAppleClientId) {
        console.warn(
          '⚠️ [Hono] Skipping Apple client ID persistence because refresh token could not be bound to user',
          {
            userEmail: appleUser.email,
          }
        );
      }
    } else if (authProvider === 'microsoft') {
      const microsoftCredentials = resolveMicrosoftLoginOauthCredentials(c.env);
      if (!microsoftCredentials) {
        return c.json(
          {
            error: 'Service Unavailable',
            message: 'Microsoft Sign In refresh not configured',
          },
          503
        );
      }

      result = await authService.refreshMicrosoftToken(
        refreshToken,
        microsoftCredentials.clientId,
        {
          clientSecret: microsoftCredentials.clientSecret,
          tenantId: microsoftCredentials.tenantId,
        }
      );
    } else if (authProvider === 'x') {
      const clientId = c.env.X_CLIENT_ID?.trim();
      const clientSecret = c.env.X_CLIENT_SECRET?.trim();
      if (!clientId) {
        return c.json(
          {
            error: 'Service Unavailable',
            message: 'X Sign In refresh not configured',
          },
          503
        );
      }

      result = await authService.refreshXToken(refreshToken, clientId, clientSecret || undefined);
    } else {
      // Google token refresh (default)
      result = await authService.refreshAccessToken(
        refreshToken,
        c.env.GOOGLE_CLIENT_ID,
        c.env.GOOGLE_CLIENT_SECRET
      );
    }

    if (!result) {
      return c.json(
        {
          error: 'Unauthorized',
          message: 'Invalid or expired refresh token',
        },
        401
      );
    }

    infoLog('✅ [Hono] Token refresh successful', { provider: authProvider });

    // Also return user info (with userId) if we can look it up
    // This helps migrate existing sessions to have the public userId
    let user: User | null = null;
    if (userEmail) {
      try {
        user = await userService.getUserByEmail(userEmail);
        // getUserByEmail now auto-migrates users without userId
      } catch (userLookupError) {
        console.warn('⚠️ [Hono] Failed to fetch user info during refresh:', userLookupError);
      }
    }

    return c.json({
      accessToken: result.accessToken,
      refreshToken: result.refreshToken, // Return new refresh token if provided
      expiresIn: result.expiresIn,
      scopes: result.scopes,
      success: true,
      user, // Include user info to enable userId migration in existing sessions
    });
  } catch (error) {
    console.error('Token refresh error:', error);
    return c.json(
      {
        error: 'Internal Server Error',
        message: error instanceof Error ? error.message : 'Unknown error',
      },
      500
    );
  }
});

// GET /me - Get current user's data
app.get('/me', requireAuth, async c => {
  const authenticatedUser = c.get('authenticatedUser');
  if (!authenticatedUser) {
    return c.json(
      {
        error: 'Unauthorized',
        message: 'User context missing after authentication',
      },
      401
    );
  }

  const associatedCompany = await resolveAssociatedCompanyForUser(c.env, authenticatedUser);
  return c.json({
    user: {
      ...authenticatedUser,
      ...(associatedCompany ? { company: associatedCompany } : {}),
    },
  });
});

// GET /me/session-transfer - Return active session details for cross-origin workspace sync
app.get('/me/session-transfer', requireAuth, async c => {
  const sessionId = c.get('sessionId');
  const csrfToken = c.get('sessionCsrfToken');
  const authService = c.get('authService') as AuthorizationService;

  if (typeof sessionId !== 'string' || sessionId.trim().length === 0) {
    return c.json(
      {
        success: false,
        error: 'Active session unavailable',
      },
      400
    );
  }

  const normalizedSessionId = sessionId.trim();
  const sessionTokens = await authService.getSessionTokens(normalizedSessionId);

  return c.json({
    success: true,
    sessionId: normalizedSessionId,
    csrfToken: typeof csrfToken === 'string' && csrfToken.trim().length > 0 ? csrfToken : null,
    accessToken:
      typeof sessionTokens?.accessToken === 'string' && sessionTokens.accessToken.trim().length > 0
        ? sessionTokens.accessToken.trim()
        : null,
    refreshToken:
      typeof sessionTokens?.refreshToken === 'string' &&
      sessionTokens.refreshToken.trim().length > 0
        ? sessionTokens.refreshToken.trim()
        : null,
    accessTokenExpiresAt:
      typeof sessionTokens?.expiresAt === 'string' && sessionTokens.expiresAt.trim().length > 0
        ? sessionTokens.expiresAt.trim()
        : null,
  });
});

// GET /me/demo-eligibility - Check whether current user is eligible for instant demo access
app.get('/me/demo-eligibility', requireAuth, async c => {
  const authenticatedUser = c.get('authenticatedUser') as AuthenticatedContextUser | undefined;
  if (!authenticatedUser?.email) {
    return c.json(
      {
        success: false,
        error: 'User context missing after authentication',
      },
      401
    );
  }

  const companyDomain = normalizeCompanyDomain(getEmailDomain(authenticatedUser.email));
  if (!companyDomain) {
    return c.json({
      success: true,
      eligible: false,
      companyDomain: null,
    });
  }

  const registeredCompany = await resolveRegisteredCompany(c.env, companyDomain);
  if (!registeredCompany) {
    return c.json({
      success: true,
      eligible: false,
      companyDomain,
    });
  }

  return c.json({
    success: true,
    eligible: true,
    companyDomain,
    companyId: registeredCompany.companyId,
    companyName: registeredCompany.companyName,
  });
});

// PUT /me - Update current user's data
app.put('/me', requireAuth, async c => {
  try {
    const authenticatedUser = c.get('authenticatedUser');
    if (!authenticatedUser) {
      return c.json(
        {
          error: 'Unauthorized',
          message: 'User context missing after authentication',
        },
        401
      );
    }
    const userService = c.get('userService');
    const updateRequest: UpdateUserRequest = await c.req.json();

    const result = await userService.updateUser(authenticatedUser.id, updateRequest);
    return c.json(result);
  } catch (error) {
    console.error('Update user error:', error);

    if (error instanceof Error && error.message.includes('not found')) {
      return c.json(
        {
          error: 'Not Found',
          message: error.message,
        },
        404
      );
    }

    return c.json(
      {
        error: 'Internal Server Error',
        message: error instanceof Error ? error.message : 'Unknown error',
      },
      500
    );
  }
});

// POST /telemetry - Ingest telemetry (metrics + selected logs)
app.post('/telemetry', async c => {
  try {
    const body = (await c.req.json()) as {
      source?: string;
      metrics?: unknown[];
      logs?: unknown[];
    };

    const source =
      typeof body?.source === 'string' ? body.source.trim() || 'desktop-api' : 'desktop-api';
    const metrics = Array.isArray(body?.metrics)
      ? body.metrics.slice(0, MAX_TELEMETRY_METRICS).map(sanitizeTelemetryMetric).filter(Boolean)
      : [];
    const logs = Array.isArray(body?.logs)
      ? body.logs.slice(0, MAX_TELEMETRY_LOGS).map(sanitizeTelemetryLog).filter(Boolean)
      : [];
    const acceptedLogs = (logs as TelemetryLogInput[]).filter(
      log =>
        (log.level ?? 'info') === 'error' ||
        isTelemetryUserMessageLog(log) ||
        isTelemetryRespondToUserLog(log)
    );
    const errorLogs = acceptedLogs.filter(log => (log.level ?? 'info') === 'error');
    const telemetryMessageLogs = acceptedLogs.filter(
      log => isTelemetryUserMessageLog(log) || isTelemetryRespondToUserLog(log)
    );

    if (metrics.length > 0) {
      await sendDatadogMetrics(c.env, metrics as DatadogMetricInput[]);
    }

    if (acceptedLogs.length > 0) {
      const datadogLogs = acceptedLogs.map(log => ({
        message: log.message,
        level: log.level ?? 'info',
        tags: (log.tags ?? []).concat([`source:${source}`]),
        attributes: {
          ...log.attributes,
          telemetry_source: source,
        },
      }));
      await sendDatadogLogs(c.env, datadogLogs);
    }

    for (const log of errorLogs) {
      const summary = {
        source: redactDatadogText(source),
        level: 'error',
        tags: log.tags ?? [],
        ...(log.attributes ? { attributes: log.attributes } : {}),
      };
      console.error(`[Telemetry] ${log.message}`, summary);
    }

    for (const log of telemetryMessageLogs) {
      const kind = isTelemetryRespondToUserLog(log) ? 'respond_to_user_message' : 'user_message';
      const summary = {
        source: redactDatadogText(source),
        level: log.level ?? 'info',
        kind,
        tags: log.tags ?? [],
      };
      infoLog(`[Telemetry][${kind}] ${log.message}`, summary);
    }

    return c.json({
      success: true,
      metricsAccepted: metrics.length,
      logsAccepted: acceptedLogs.length,
    });
  } catch (error) {
    console.error('[Telemetry] Failed to process telemetry payload:', error);
    return c.json(
      {
        error: 'Bad Request',
        message: 'Invalid telemetry payload',
      },
      400
    );
  }
});

const handleAccountDeletion = async (c: WorkerContext) => {
  try {
    const authenticatedUser = c.get('authenticatedUser');
    if (!authenticatedUser) {
      return c.json(
        {
          error: 'Unauthorized',
          message: 'User context missing after authentication',
        },
        401
      );
    }

    const userService = c.get('userService') as UserInformationService;
    const authService = c.get('authService') as AuthorizationService;
    const subscriptionService = c.get('subscriptionService') as SubscriptionService | undefined;
    const sessionId = c.get('sessionId') as string | null;

    let userRecord: User | null = null;
    try {
      const response = await userService.getUser(authenticatedUser.id);
      userRecord = response.user;
    } catch (error) {
      if (error instanceof Error && error.message.includes('not found')) {
        return c.json(
          {
            error: 'Not Found',
            message: error.message,
          },
          404
        );
      }
      throw error;
    }

    let subscriptionCancellationScheduled = false;
    let subscriptionCancellationError: string | undefined;
    if (userRecord?.subscriptionID) {
      if (subscriptionService) {
        try {
          await subscriptionService.cancelMembershipAtEndOfPeriodForUser(authenticatedUser.id);
          subscriptionCancellationScheduled = true;
        } catch (error) {
          console.error('Account deletion subscription cancellation error:', error);
          subscriptionCancellationError =
            error instanceof Error ? error.message : 'Unknown subscription cancellation error';
        }
      } else {
        subscriptionCancellationError = 'Subscription service unavailable';
        console.error('[UserManagement] Subscription service is unavailable during deletion flow.');
      }
    }

    const deletedAgentCount = await deleteAllAgentArchivesForUser(c, authenticatedUser.id);

    let remoteAccessRevoked = false;
    try {
      const existingTunnel = await c.env.USER_TUNNELS.get(authenticatedUser.id);
      await c.env.USER_TUNNELS.delete(authenticatedUser.id);
      await syncDemoSubdomainRegistration(c.env, authenticatedUser, null);
      remoteAccessRevoked = !!existingTunnel;
    } catch (error) {
      console.error('Account deletion remote access cleanup error:', error);
    }

    const deletionResult = await userService.deleteUser(authenticatedUser.id);

    if (sessionId) {
      await authService.invalidateSession(sessionId);
    }

    return c.json({
      success: true,
      message:
        'Your account and published agent configs have been deleted. If you had an active subscription, it has been cancelled and will remain active until the end of the current billing period (end of month).',
      deletedUserId: deletionResult.deletedUserId,
      deletedAgentCount,
      subscriptionCancellationScheduled,
      subscriptionCancellationError,
      remoteAccessRevoked,
    });
  } catch (error) {
    console.error('Delete user error:', error);

    if (error instanceof Error && error.message.includes('not found')) {
      return c.json(
        {
          error: 'Not Found',
          message: error.message,
        },
        404
      );
    }

    return c.json(
      {
        error: 'Internal Server Error',
        message: error instanceof Error ? error.message : 'Unknown error',
      },
      500
    );
  }
};

// DELETE /me - Delete current user
app.delete('/me', requireAuth, handleAccountDeletion);

// POST /me/delete-account - Explicit account deletion entrypoint
app.post('/me/delete-account', requireAuth, handleAccountDeletion);

// POST /me/logout - Invalidate current session and clear cookie
app.post('/me/logout', requireAuth, async c => {
  try {
    const authService = c.get('authService') as AuthorizationService;
    const sessionId = c.get('sessionId') as string | null;

    if (sessionId) {
      await authService.invalidateSession(sessionId);
    }

    // Secure flag depends on request protocol (same code path for dev/prod)
    const isSecure = isSecureRequest(c.req.url);
    const cookieName = authService.getSessionCookieName();
    const baseCookieOptions = authService.getSecureCookieOptions({
      secure: isSecure,
      sameSite: 'Strict',
      maxAgeSeconds: 0,
    });
    c.header('Set-Cookie', `${cookieName}=; ${baseCookieOptions}`);

    const csrfCookieName = authService.getCsrfCookieName();
    const baseCsrfOptions = authService.getCsrfCookieOptions({
      secure: isSecure,
      sameSite: 'Strict',
      maxAgeSeconds: 0,
    });
    c.header('Set-Cookie', `${csrfCookieName}=; ${baseCsrfOptions}`, { append: true });

    const tokenExpireOptions = authService.getSecureCookieOptions({
      secure: isSecure,
      sameSite: 'Strict',
      maxAgeSeconds: 0,
    });
    c.header('Set-Cookie', `aglit_access_token=; ${tokenExpireOptions}`, { append: true });
    c.header('Set-Cookie', `aglit_refresh_token=; ${tokenExpireOptions}`, { append: true });
    c.header('Set-Cookie', `aglit_access_token_expires_at=; ${tokenExpireOptions}`, {
      append: true,
    });

    return c.json({ success: true });
  } catch (error) {
    console.error('Logout error:', error);
    return c.json(
      {
        error: 'Internal Server Error',
        message: error instanceof Error ? error.message : 'Unknown error',
      },
      500
    );
  }
});

// =============================================================================
// AGENT ARCHIVE ROUTES (PUBLISH / DELETE / DOWNLOAD)
// =============================================================================

app.put('/:userId/agents/:agentId', requireAuth, async c => {
  try {
    const routeUserId = c.req.param('userId');
    const routeAgentId = c.req.param('agentId');
    const authenticatedUser = c.get('authenticatedUser') as AuthenticatedContextUser | undefined;

    // Debug logging for authorization
    infoLog('📤 [AgentArchive PUT] Authorization check', {
      routeUserId,
      routeAgentId,
      authenticatedUser: authenticatedUser
        ? {
            id: authenticatedUser.id,
            userId: authenticatedUser.userId,
            email: authenticatedUser.email,
          }
        : null,
    });

    const resolvedUser = resolveRequestedUserId(routeUserId, authenticatedUser);
    if (!resolvedUser) {
      console.warn('❌ [AgentArchive PUT] Authorization failed - userId mismatch', {
        routeUserId,
        authenticatedUserId: authenticatedUser?.id,
        authenticatedUserPublicId: authenticatedUser?.userId,
      });
      return c.json(
        {
          error: 'Forbidden',
          message: 'You are not authorized to modify resources for this user.',
        },
        403
      );
    }

    const agentId = routeAgentId?.trim();
    if (!agentId) {
      return c.json(
        {
          error: 'Bad Request',
          message: 'Agent identifier is required.',
        },
        400
      );
    }

    const declaredLengthHeader = c.req.header('content-length');
    if (declaredLengthHeader) {
      const declaredBytes = Number.parseInt(declaredLengthHeader, 10);
      if (!Number.isNaN(declaredBytes) && declaredBytes > AGENT_ARCHIVE_MAX_BYTES) {
        return c.json(
          {
            error: 'Payload Too Large',
            message: `Agent archive exceeds the ${AGENT_ARCHIVE_MAX_BYTES / (1024 * 1024)}MB limit.`,
          },
          413
        );
      }
    }

    const archiveBuffer = await c.req.arrayBuffer();
    if (!archiveBuffer || archiveBuffer.byteLength === 0) {
      return c.json(
        {
          error: 'Bad Request',
          message: 'A non-empty agent archive is required.',
        },
        400
      );
    }

    if (archiveBuffer.byteLength > AGENT_ARCHIVE_MAX_BYTES) {
      return c.json(
        {
          error: 'Payload Too Large',
          message: `Agent archive exceeds the ${AGENT_ARCHIVE_MAX_BYTES / (1024 * 1024)}MB limit.`,
        },
        413
      );
    }

    // Validate custom tools in the archive (tool IDs and names must follow Go-like naming rules)
    const toolValidationErrors = validateArchiveCustomTools(archiveBuffer);
    if (toolValidationErrors) {
      infoLog('❌ [AgentArchive] Custom tool validation failed:', {
        agentId,
        errors: toolValidationErrors,
      });
      return c.json(
        {
          error: 'Validation Failed',
          message: 'Archive contains custom tools with invalid names.',
          errors: toolValidationErrors,
        },
        400
      );
    }

    // The agentId from the route is the local agent ID from the desktop app.
    // We generate a public UUID for the store URL to prevent guessing.
    const localAgentId = agentId;
    const publicAgentId = crypto.randomUUID();

    const filenameHeader =
      c.req.header(AGENT_FILENAME_HEADER) ?? c.req.header(AGENT_FILENAME_HEADER.toUpperCase());
    const resolvedFilename = sanitizeFilename(
      filenameHeader,
      `${localAgentId}${localAgentId.endsWith('.zip') ? '' : '.zip'}`
    );

    const metadata: AgentArchiveMetadata = {
      contentType: c.req.header('content-type') || DEFAULT_AGENT_ARCHIVE_CONTENT_TYPE,
      uploadedAt: new Date().toISOString(),
      size: archiveBuffer.byteLength,
      filename: resolvedFilename,
      localAgentId,
    };

    // Store using the public UUID as the key (not the local agent ID)
    await c.env.AGENT_STORE.put(
      buildAgentArchiveKey(resolvedUser.userId, publicAgentId),
      archiveBuffer,
      { metadata }
    );

    // Create agent index entry for store lookups (publicAgentId -> userId mapping)
    await c.env.AGENT_STORE.put(
      buildAgentIndexKey(publicAgentId),
      JSON.stringify({
        userId: resolvedUser.userId,
        localAgentId,
        publishedAt: metadata.uploadedAt,
      })
    );

    // Store scenarios (manifest + zip) if present
    const scenarios = extractScenarioArtifacts(archiveBuffer);
    if (scenarios) {
      try {
        await Promise.all([
          c.env.AGENT_STORE.put(
            buildAgentScenariosKey(resolvedUser.userId, publicAgentId),
            JSON.stringify(scenarios.manifest)
          ),
          c.env.AGENT_STORE.put(
            buildAgentScenariosZipKey(resolvedUser.userId, publicAgentId),
            scenarios.zipBuffer,
            {
              metadata: { uploadedAt: metadata.uploadedAt },
            }
          ),
        ]);
      } catch (error) {
        console.warn('⚠️ [AgentArchive] Failed to persist scenarios:', error);
      }
    }

    const shareUrl = `https://store.aglit.ai/agents/${publicAgentId}`;
    const pageUrl = `https://store.aglit.ai/agents/${publicAgentId}`;

    return c.json({
      success: true,
      message: 'Agent archive uploaded successfully.',
      userId: resolvedUser.publicUserId,
      localAgentId,
      publicAgentId,
      shareUrl,
      pageUrl,
      bytesStored: archiveBuffer.byteLength,
      uploadedAt: metadata.uploadedAt,
    });
  } catch (error) {
    console.error('Publish agent archive error:', error);
    return c.json(
      {
        error: 'Internal Server Error',
        message: error instanceof Error ? error.message : 'Unknown error',
      },
      500
    );
  }
});

app.get('/:userId/agents/:agentId', optionalAuth, async c => {
  try {
    const routeUserId = c.req.param('userId');
    const routeAgentId = c.req.param('agentId');
    const authenticatedUser = c.get('authenticatedUser') as AuthenticatedContextUser | undefined;

    // The agentId here is the publicAgentId (UUID) - not the local agent ID
    const publicAgentId = routeAgentId?.trim();
    if (!publicAgentId) {
      return c.json(
        {
          error: 'Bad Request',
          message: 'Public agent identifier (UUID) is required.',
        },
        400
      );
    }

    // Determine which user's archive to fetch
    let lookupUserId: string;

    if (routeUserId === SYSTEM_OWNER_ID) {
      // System-owned agents are publicly accessible (pre-published agents)
      lookupUserId = SYSTEM_OWNER_ID;
    } else {
      // For user-owned agents, require authentication and ownership
      const resolvedUser = resolveRequestedUserId(routeUserId, authenticatedUser);
      if (!resolvedUser) {
        return c.json(
          {
            error: 'Forbidden',
            message: 'You are not authorized to access resources for this user.',
          },
          403
        );
      }
      lookupUserId = resolvedUser.userId;
    }

    const stored = await c.env.AGENT_STORE.getWithMetadata<AgentArchiveMetadata>(
      buildAgentArchiveKey(lookupUserId, publicAgentId),
      'arrayBuffer'
    );

    if (!stored || !stored.value) {
      return c.json(
        {
          error: 'Not Found',
          message: 'No published agent archive is available for this identifier.',
        },
        404
      );
    }

    const metadata = stored.metadata ?? null;
    const headers = new Headers();
    headers.set('Content-Type', metadata?.contentType || DEFAULT_AGENT_ARCHIVE_CONTENT_TYPE);
    headers.set('Content-Length', `${stored.value.byteLength}`);
    headers.set(
      'Content-Disposition',
      `attachment; filename="${sanitizeFilename(metadata?.filename, `${publicAgentId}.zip`)}"`
    );
    headers.set('Cache-Control', 'private, max-age=0, must-revalidate');

    Object.entries(SECURITY_HEADERS).forEach(([key, value]) => headers.set(key, value));

    return new Response(stored.value, {
      status: 200,
      headers,
    });
  } catch (error) {
    console.error('Download agent archive error:', error);
    return c.json(
      {
        error: 'Internal Server Error',
        message: error instanceof Error ? error.message : 'Unknown error',
      },
      500
    );
  }
});

app.delete('/:userId/agents/:agentId', requireAuth, async c => {
  try {
    const routeUserId = c.req.param('userId');
    const routeAgentId = c.req.param('agentId');
    const authenticatedUser = c.get('authenticatedUser') as AuthenticatedContextUser | undefined;
    const resolvedUser = resolveRequestedUserId(routeUserId, authenticatedUser);

    if (!resolvedUser) {
      return c.json(
        {
          error: 'Forbidden',
          message: 'You are not authorized to modify resources for this user.',
        },
        403
      );
    }

    // The agentId here is the publicAgentId (UUID) - not the local agent ID
    const publicAgentId = routeAgentId?.trim();
    if (!publicAgentId) {
      return c.json(
        {
          error: 'Bad Request',
          message: 'Public agent identifier (UUID) is required.',
        },
        400
      );
    }

    // Delete agent archive, info, picture, and index entry
    await Promise.all([
      c.env.AGENT_STORE.delete(buildAgentArchiveKey(resolvedUser.userId, publicAgentId)),
      c.env.AGENT_STORE.delete(buildAgentInfoKey(resolvedUser.userId, publicAgentId)),
      c.env.AGENT_STORE.delete(buildAgentPictureKey(resolvedUser.userId, publicAgentId)),
      c.env.AGENT_STORE.delete(buildAgentScenariosKey(resolvedUser.userId, publicAgentId)),
      c.env.AGENT_STORE.delete(buildAgentScenariosZipKey(resolvedUser.userId, publicAgentId)),
      c.env.AGENT_STORE.delete(buildAgentIndexKey(publicAgentId)),
    ]);

    return c.json({
      success: true,
      message: 'Agent archive deleted (if it existed).',
      userId: resolvedUser.publicUserId,
      publicAgentId,
    });
  } catch (error) {
    console.error('Delete agent archive error:', error);
    return c.json(
      {
        error: 'Internal Server Error',
        message: error instanceof Error ? error.message : 'Unknown error',
      },
      500
    );
  }
});

// =============================================================================
// AGENT INFO ROUTES (PUBLIC METADATA FOR WEB DISPLAY)
// =============================================================================

/**
 * PUT /:userId/agents/:agentId/info
 * Upload validated agent metadata JSON for public display
 *
 * Requires authentication - only the owner can upload info
 */
app.put('/:userId/agents/:agentId/info', requireAuth, async c => {
  try {
    const routeUserId = c.req.param('userId');
    const routeAgentId = c.req.param('agentId');
    const authenticatedUser = c.get('authenticatedUser') as AuthenticatedContextUser | undefined;

    const resolvedUser = resolveRequestedUserId(routeUserId, authenticatedUser);
    if (!resolvedUser) {
      return c.json(
        {
          error: 'Forbidden',
          message: 'You are not authorized to modify resources for this user.',
        },
        403
      );
    }

    // The agentId here is the publicAgentId (UUID) - not the local agent ID
    const publicAgentId = routeAgentId?.trim();
    if (!publicAgentId) {
      return c.json(
        {
          error: 'Bad Request',
          message: 'Public agent identifier (UUID) is required.',
        },
        400
      );
    }

    // Check content length
    const declaredLengthHeader = c.req.header('content-length');
    if (declaredLengthHeader) {
      const declaredBytes = Number.parseInt(declaredLengthHeader, 10);
      if (!Number.isNaN(declaredBytes) && declaredBytes > AGENT_INFO_MAX_BYTES) {
        return c.json(
          {
            error: 'Payload Too Large',
            message: `Agent info exceeds the ${AGENT_INFO_MAX_BYTES / 1024}KB limit.`,
          },
          413
        );
      }
    }

    // Parse JSON body
    let agentInfo: Partial<PublishableAgentInfo>;
    try {
      agentInfo = await c.req.json();
    } catch (parseError) {
      return c.json(
        {
          error: 'Bad Request',
          message: 'Invalid JSON body.',
        },
        400
      );
    }

    // Ensure required fields are set (agentId in PublishableAgentInfo is the public UUID)
    agentInfo.agentId = publicAgentId;
    agentInfo.ownerId = resolvedUser.publicUserId;
    agentInfo.uploadedAt = new Date().toISOString();

    // Validate and sanitize
    const validationResult = validateAgentInfo(agentInfo);

    if (!validationResult.valid) {
      return c.json(
        {
          error: 'Validation Failed',
          message: 'Agent info contains invalid or potentially dangerous content.',
          errors: validationResult.errors,
        },
        400
      );
    }

    // Store the sanitized info
    const sanitizedInfo = validationResult.sanitized!;
    await c.env.AGENT_STORE.put(
      buildAgentInfoKey(resolvedUser.userId, publicAgentId),
      JSON.stringify(sanitizedInfo),
      {
        metadata: {
          uploadedAt: sanitizedInfo.uploadedAt,
          agentName: sanitizedInfo.name,
        },
      }
    );

    infoLog(
      `✅ [AgentInfo] Stored agent info for ${resolvedUser.publicUserId}/${publicAgentId}: ${sanitizedInfo.name}`
    );

    return c.json({
      success: true,
      message: 'Agent info uploaded successfully.',
      userId: resolvedUser.publicUserId,
      publicAgentId,
      uploadedAt: sanitizedInfo.uploadedAt,
    });
  } catch (error) {
    console.error('Upload agent info error:', error);
    return c.json(
      {
        error: 'Internal Server Error',
        message: error instanceof Error ? error.message : 'Unknown error',
      },
      500
    );
  }
});

/**
 * PUT /:userId/agents/:agentId/picture
 * Upload a 100x100 agent picture (PNG or JPEG, max 1MB).
 */
app.put('/:userId/agents/:agentId/picture', requireAuth, async c => {
  try {
    const routeUserId = c.req.param('userId');
    const routeAgentId = c.req.param('agentId');
    const authenticatedUser = c.get('authenticatedUser') as AuthenticatedContextUser | undefined;

    const resolvedUser = resolveRequestedUserId(routeUserId, authenticatedUser);
    if (!resolvedUser) {
      return c.json(
        {
          error: 'Forbidden',
          message: 'You are not authorized to modify resources for this user.',
        },
        403
      );
    }

    const publicAgentId = routeAgentId?.trim();
    if (!publicAgentId) {
      return c.json(
        {
          error: 'Bad Request',
          message: 'Agent identifier is required.',
        },
        400
      );
    }

    const formData = await c.req.formData();
    const image = formData.get('image');
    if (
      !image ||
      typeof image === 'string' ||
      typeof (image as unknown as Blob).arrayBuffer !== 'function'
    ) {
      return c.json(
        {
          error: 'Bad Request',
          message: 'Image file is required.',
        },
        400
      );
    }

    const imageBlob = image as unknown as Blob;
    if (imageBlob.size <= 0 || imageBlob.size > MAX_AGENT_PICTURE_BYTES) {
      return c.json(
        {
          error: 'Payload Too Large',
          message: `Agent picture exceeds the ${MAX_AGENT_PICTURE_BYTES / (1024 * 1024)}MB limit.`,
        },
        413
      );
    }

    const buffer = new Uint8Array(await imageBlob.arrayBuffer());
    if (!buffer.length || buffer.length > MAX_AGENT_PICTURE_BYTES) {
      return c.json(
        {
          error: 'Payload Too Large',
          message: `Agent picture exceeds the ${MAX_AGENT_PICTURE_BYTES / (1024 * 1024)}MB limit.`,
        },
        413
      );
    }

    const metadata = detectImageMetadata(buffer);
    if (!metadata) {
      return c.json(
        {
          error: 'Unsupported Media Type',
          message: 'Agent picture must be a valid PNG or JPEG image.',
        },
        415
      );
    }

    if (
      metadata.width !== EXPECTED_AGENT_PICTURE_SIZE ||
      metadata.height !== EXPECTED_AGENT_PICTURE_SIZE
    ) {
      return c.json(
        {
          error: 'Bad Request',
          message: `Agent picture must be ${EXPECTED_AGENT_PICTURE_SIZE}x${EXPECTED_AGENT_PICTURE_SIZE}.`,
        },
        400
      );
    }

    const pictureMetadata: AgentPictureMetadata = {
      contentType: metadata.mimeType,
      uploadedAt: new Date().toISOString(),
      size: buffer.byteLength,
    };

    await c.env.AGENT_STORE.put(buildAgentPictureKey(resolvedUser.userId, publicAgentId), buffer, {
      metadata: pictureMetadata,
    });

    const domainRoot = c.env.DOMAIN_NAME || 'aglit.ai';
    const pictureUrl = `https://store.${domainRoot}/agents/${publicAgentId}/picture`;

    return c.json({
      success: true,
      message: 'Agent picture uploaded successfully.',
      publicAgentId,
      pictureUrl,
      uploadedAt: pictureMetadata.uploadedAt,
    });
  } catch (error) {
    console.error('Upload agent picture error:', error);
    return c.json(
      {
        error: 'Internal Server Error',
        message: error instanceof Error ? error.message : 'Unknown error',
      },
      500
    );
  }
});

/**
 * GET /:userId/agents/:agentId/picture
 * Public endpoint to retrieve the published picture URL for an agent.
 */
app.get('/:userId/agents/:agentId/picture', async c => {
  try {
    const routeUserId = c.req.param('userId');
    const routeAgentId = c.req.param('agentId');

    const userId = routeUserId?.trim();
    const publicAgentId = routeAgentId?.trim();

    if (!userId || !publicAgentId) {
      return c.json(
        {
          error: 'Bad Request',
          message: 'User ID and public agent ID (UUID) are required.',
        },
        400
      );
    }

    const pictureBuffer = await c.env.AGENT_STORE.get(
      buildAgentPictureKey(userId, publicAgentId),
      'arrayBuffer'
    );

    if (!pictureBuffer || pictureBuffer.byteLength === 0) {
      return c.json(
        {
          error: 'Not Found',
          message: 'No published agent picture found for this identifier.',
        },
        404
      );
    }

    const domainRoot = c.env.DOMAIN_NAME || 'aglit.ai';
    const pictureUrl = `https://store.${domainRoot}/agents/${publicAgentId}/picture`;

    return c.json({
      success: true,
      pictureUrl,
    });
  } catch (error) {
    console.error('Get agent picture error:', error);
    return c.json(
      {
        error: 'Internal Server Error',
        message: error instanceof Error ? error.message : 'Unknown error',
      },
      500
    );
  }
});

/**
 * GET /:userId/agents/:agentId/info
 * Public endpoint to retrieve agent metadata for display
 *
 * No authentication required - this is the public shareable endpoint
 */
app.get('/:userId/agents/:agentId/info', async c => {
  try {
    const routeUserId = c.req.param('userId');
    const routeAgentId = c.req.param('agentId');

    const userId = routeUserId?.trim();
    // The agentId here is the publicAgentId (UUID) - not the local agent ID
    const publicAgentId = routeAgentId?.trim();

    if (!userId || !publicAgentId) {
      return c.json(
        {
          error: 'Bad Request',
          message: 'User ID and public agent ID (UUID) are required.',
        },
        400
      );
    }

    // Try to fetch the agent info
    const infoJson = await c.env.AGENT_STORE.get(buildAgentInfoKey(userId, publicAgentId), 'text');

    if (!infoJson) {
      return c.json(
        {
          error: 'Not Found',
          message: 'No published agent info found for this identifier.',
        },
        404
      );
    }

    let agentInfo: PublishableAgentInfo;
    try {
      agentInfo = JSON.parse(infoJson);
    } catch (parseError) {
      console.error(
        `Failed to parse stored agent info for ${userId}/${publicAgentId}:`,
        parseError
      );
      return c.json(
        {
          error: 'Internal Server Error',
          message: 'Failed to parse stored agent info.',
        },
        500
      );
    }

    // Return the agent info with CORS headers for web access
    return c.json(agentInfo, 200, {
      'Cache-Control': 'public, max-age=60, stale-while-revalidate=300',
    });
  } catch (error) {
    console.error('Get agent info error:', error);
    return c.json(
      {
        error: 'Internal Server Error',
        message: error instanceof Error ? error.message : 'Unknown error',
      },
      500
    );
  }
});

/**
 * DELETE /:userId/agents/:agentId/info
 * Delete agent metadata
 *
 * Requires authentication - only the owner can delete
 */
app.delete('/:userId/agents/:agentId/info', requireAuth, async c => {
  try {
    const routeUserId = c.req.param('userId');
    const routeAgentId = c.req.param('agentId');
    const authenticatedUser = c.get('authenticatedUser') as AuthenticatedContextUser | undefined;

    const resolvedUser = resolveRequestedUserId(routeUserId, authenticatedUser);
    if (!resolvedUser) {
      return c.json(
        {
          error: 'Forbidden',
          message: 'You are not authorized to modify resources for this user.',
        },
        403
      );
    }

    // The agentId here is the publicAgentId (UUID) - not the local agent ID
    const publicAgentId = routeAgentId?.trim();
    if (!publicAgentId) {
      return c.json(
        {
          error: 'Bad Request',
          message: 'Public agent identifier (UUID) is required.',
        },
        400
      );
    }

    await c.env.AGENT_STORE.delete(buildAgentInfoKey(resolvedUser.userId, publicAgentId));

    return c.json({
      success: true,
      message: 'Agent info deleted (if it existed).',
      userId: resolvedUser.publicUserId,
      publicAgentId,
    });
  } catch (error) {
    console.error('Delete agent info error:', error);
    return c.json(
      {
        error: 'Internal Server Error',
        message: error instanceof Error ? error.message : 'Unknown error',
      },
      500
    );
  }
});

// =============================================================================
// REMOTE ACCESS TUNNEL MANAGEMENT
// =============================================================================

const registerRemoteAccess = async (c: any) => {
  const authenticatedUser = c.get('authenticatedUser');

  infoLog('🔑 [RemoteAccess] registerRemoteAccess called:', {
    hasAuthUser: !!authenticatedUser,
    authUserId: authenticatedUser?.id,
    authUserEmail: authenticatedUser?.email,
  });

  if (!authenticatedUser?.id) {
    return c.json(
      {
        error: 'Unauthorized',
        message: 'Authentication required',
      },
      401
    );
  }

  const { tunnelUrl, enabled } = await c.req.json();

  if (!tunnelUrl) {
    return c.json(
      {
        error: 'Bad Request',
        message: 'tunnelUrl is required',
      },
      400
    );
  }

  const normalizedTunnel = normalizeTunnelOrigin(tunnelUrl, c.env);
  if (!normalizedTunnel.origin) {
    return c.json(
      {
        error: 'Bad Request',
        message: `Invalid tunnelUrl: ${normalizedTunnel.reason ?? 'invalid'}`,
      },
      400
    );
  }

  // Stable legacy ID for the single-device record format.
  // Keep this value stable for migrations and test expectations.
  const legacyDeviceId = 'legacy';
  const deviceName = 'Desktop';
  const now = new Date().toISOString();

  const existingStr = await c.env.USER_TUNNELS.get(authenticatedUser.id, {
    type: 'text',
    cacheTtlBypass: true,
  } as any);

  const record: UserTunnelRecord = existingStr
    ? JSON.parse(existingStr)
    : { userId: authenticatedUser.id, devices: [] };

  // Preserve legacy single-device fields for backwards compatibility.
  record.tunnelUrl = normalizedTunnel.origin;
  record.enabled = enabled ?? true;
  record.registeredAt = record.registeredAt || now;

  if (!record.devices) {
    record.devices = [];
  }

  const existingIndex = record.devices.findIndex(d => d.deviceId === legacyDeviceId);
  const newDevice: DeviceRegistration = {
    deviceId: legacyDeviceId,
    deviceName,
    tunnelUrl: normalizedTunnel.origin,
    enabled: enabled ?? true,
    registeredAt: existingIndex >= 0 ? record.devices[existingIndex].registeredAt : now,
    lastUpdated: now,
    lastSeen: now,
  };

  if (existingIndex >= 0) {
    record.devices[existingIndex] = newDevice;
    infoLog(
      `📱 [UserManagement] Updated legacy device ${legacyDeviceId} for user ${authenticatedUser.id}`
    );
  } else {
    record.devices.push(newDevice);
    infoLog(
      `📱 [UserManagement] Registered legacy device ${legacyDeviceId} for user ${authenticatedUser.id}`
    );
  }

  await c.env.USER_TUNNELS.put(authenticatedUser.id, JSON.stringify(record));
  await syncDemoSubdomainRegistration(c.env, authenticatedUser, record);

  return c.json({
    success: true,
    message: 'Tunnel URL registered successfully',
    userId: authenticatedUser.id,
    deviceId: legacyDeviceId,
  });
};

// RESTful path for remote-access registration (mounted at /api/users)
app.post('/me/remote-access', requireAuth, async c => {
  try {
    return await registerRemoteAccess(c);
  } catch (error) {
    console.error('Register tunnel error:', error);
    return c.json(
      {
        error: 'Internal Server Error',
        message: error instanceof Error ? error.message : 'Unknown error',
      },
      500
    );
  }
});

/**
 * DELETE /me/remote-access
 * Deregister user's tunnel URL
 *
 * Called by desktop app when disabling remote access
 */
const deregisterRemoteAccess = async (c: any) => {
  const authenticatedUser = c.get('authenticatedUser');

  if (!authenticatedUser?.id) {
    return c.json(
      {
        error: 'Unauthorized',
        message: 'Authentication required',
      },
      401
    );
  }

  let existingRecord: UserTunnelRecord | null = null;
  const existingStr = await c.env.USER_TUNNELS.get(authenticatedUser.id, {
    type: 'text',
    cacheTtlBypass: true,
  } as any);
  if (existingStr) {
    try {
      existingRecord = JSON.parse(existingStr) as UserTunnelRecord;
    } catch {
      existingRecord = null;
    }
  }

  await c.env.USER_TUNNELS.delete(authenticatedUser.id);
  await Promise.all(
    getStoredDevices(existingRecord ?? { userId: authenticatedUser.id })
      .map(device => device.deviceId?.trim())
      .filter((value): value is string => Boolean(value))
      .map(deviceHash => deleteDemoSubdomainRegistrationByHash(c.env, deviceHash))
  );
  await syncDemoSubdomainRegistration(c.env, authenticatedUser, null);
  await deleteScopedRemoteDevicesForUserRecord(c.env, authenticatedUser, existingRecord);

  infoLog(`✅ [UserManagement] Deregistered tunnel for user ${authenticatedUser.id}`);

  return c.json({
    success: true,
    message: 'Tunnel URL deregistered successfully',
    userId: authenticatedUser.id,
  });
};

app.delete('/me/remote-access', requireAuth, async c => {
  try {
    return await deregisterRemoteAccess(c);
  } catch (error) {
    console.error('Deregister tunnel error:', error);
    return c.json(
      {
        error: 'Internal Server Error',
        message: error instanceof Error ? error.message : 'Unknown error',
      },
      500
    );
  }
});

/**
 * GET /me/remote-access
 * Get user's tunnel registration (for debugging)
 */
app.get('/me/remote-access', requireAuth, async c => {
  const authenticatedUser = c.get('authenticatedUser');

  if (!authenticatedUser?.id) {
    return c.json(
      {
        error: 'Unauthorized',
        message: 'Authentication required',
      },
      401
    );
  }

  const tunnelDataStr = await c.env.USER_TUNNELS.get(authenticatedUser.id, {
    type: 'text',
    cacheTtlBypass: true,
  } as any);

  infoLog('[RemoteAccess] GET /me/remote-access:', {
    userId: authenticatedUser.id,
    email: authenticatedUser.email,
    hasTunnelData: !!tunnelDataStr,
  });

  if (!tunnelDataStr) {
    return c.json({
      success: true,
      userId: authenticatedUser.id,
      tunnelRegistration: null,
      message: 'No tunnel registered for this user',
    });
  }

  try {
    const tunnelData = JSON.parse(tunnelDataStr);
    return c.json({
      success: true,
      userId: authenticatedUser.id,
      tunnelRegistration: tunnelData,
    });
  } catch (error) {
    return c.json({
      success: false,
      userId: authenticatedUser.id,
      error: 'Failed to parse tunnel data',
    });
  }
});

// =============================================================================
// MULTI-DEVICE REMOTE ACCESS ENDPOINTS
// =============================================================================

/**
 * POST /me/devices
 * Register or update a device for remote access.
 * A user can have multiple devices registered.
 *
 * Request body:
 *   - deviceId: string - Stable hash of machine identifiers
 *   - deviceName: string - Human-readable name (e.g., "Allens-MacBook-Pro")
 *   - tunnelUrl: string - The device's tunnel URL
 *   - enabled: boolean - Whether the device is enabled
 */
app.post('/me/devices', requireAuth, async c => {
  try {
    const authenticatedUser = c.get('authenticatedUser') as AuthenticatedContextUser | undefined;

    if (!authenticatedUser?.id) {
      return c.json(
        {
          error: 'Unauthorized',
          message: 'Authentication required',
        },
        401
      );
    }

    const {
      deviceId,
      deviceName,
      agentEmailBoxes,
      appVersion,
      platform,
      specs,
      tunnelUrl,
      enabled,
    } = await c.req.json();

    if (!deviceId || typeof deviceId !== 'string') {
      return c.json(
        {
          error: 'Bad Request',
          message: 'deviceId is required and must be a string',
        },
        400
      );
    }

    if (!deviceName || typeof deviceName !== 'string') {
      return c.json(
        {
          error: 'Bad Request',
          message: 'deviceName is required and must be a string',
        },
        400
      );
    }

    if (!tunnelUrl || typeof tunnelUrl !== 'string') {
      return c.json(
        {
          error: 'Bad Request',
          message: 'tunnelUrl is required and must be a string',
        },
        400
      );
    }

    const normalizedTunnel = normalizeTunnelOrigin(tunnelUrl, c.env);
    if (!normalizedTunnel.origin) {
      return c.json(
        {
          error: 'Bad Request',
          message: `Invalid tunnelUrl: ${normalizedTunnel.reason ?? 'invalid'}`,
        },
        400
      );
    }

    // Load existing record
    const existingStr = await c.env.USER_TUNNELS.get(authenticatedUser.id, {
      type: 'text',
      cacheTtlBypass: true,
    } as any);

    const record: UserTunnelRecord = existingStr
      ? JSON.parse(existingStr)
      : { userId: authenticatedUser.id };

    // Ensure devices array exists
    if (!record.devices) {
      record.devices = [];
    }

    // Migrate legacy single-device record (top-level tunnelUrl/enabled) into multi-device format.
    // Keep a synthetic "legacy" device so older registrations continue to work alongside new devices.
    if (
      record.devices.length === 0 &&
      typeof record.tunnelUrl === 'string' &&
      record.tunnelUrl.length > 0 &&
      (record.enabled ?? true)
    ) {
      const now = new Date().toISOString();
      record.devices.push({
        deviceId: 'legacy',
        deviceName: 'Desktop',
        tunnelUrl: record.tunnelUrl,
        enabled: true,
        registeredAt: typeof record.registeredAt === 'string' ? record.registeredAt : now,
        lastUpdated: now,
        lastSeen: now,
      });
    }

    // Find existing device or create new one
    const existingIndex = record.devices.findIndex(d => d.deviceId === deviceId);
    const now = new Date().toISOString();
    const normalizedAgentEmailBoxes = normalizeAgentEmailBoxes(agentEmailBoxes);
    const normalizedPlatform = normalizeRegisteredDevicePlatform(platform);
    const normalizedSpecs = normalizeRegisteredDeviceSpecs(specs);

    const newDevice: DeviceRegistration = {
      deviceId,
      deviceName,
      ...(normalizedAgentEmailBoxes
        ? { agentEmailBoxes: normalizedAgentEmailBoxes }
        : existingIndex >= 0 &&
            normalizeAgentEmailBoxes(record.devices[existingIndex].agentEmailBoxes)
          ? {
              agentEmailBoxes: normalizeAgentEmailBoxes(
                record.devices[existingIndex].agentEmailBoxes
              ),
            }
          : {}),
      ...(normalizeDeviceAppVersion(appVersion)
        ? { appVersion: normalizeDeviceAppVersion(appVersion) }
        : existingIndex >= 0 && normalizeDeviceAppVersion(record.devices[existingIndex].appVersion)
          ? { appVersion: normalizeDeviceAppVersion(record.devices[existingIndex].appVersion) }
          : {}),
      ...(normalizedPlatform
        ? { platform: normalizedPlatform }
        : existingIndex >= 0 &&
            normalizeRegisteredDevicePlatform(record.devices[existingIndex].platform)
          ? { platform: normalizeRegisteredDevicePlatform(record.devices[existingIndex].platform) }
          : {}),
      ...(normalizedSpecs
        ? { specs: normalizedSpecs }
        : existingIndex >= 0 && normalizeRegisteredDeviceSpecs(record.devices[existingIndex].specs)
          ? { specs: normalizeRegisteredDeviceSpecs(record.devices[existingIndex].specs) }
          : {}),
      tunnelUrl: normalizedTunnel.origin,
      enabled: enabled ?? true,
      registeredAt: existingIndex >= 0 ? record.devices[existingIndex].registeredAt : now,
      lastUpdated: now,
      lastSeen: now,
    };

    if (existingIndex >= 0) {
      record.devices[existingIndex] = newDevice;
      infoLog(
        `📱 [UserManagement] Updated device ${deviceId} for user ${authenticatedUser.id}: ${deviceName}`
      );
    } else {
      record.devices.push(newDevice);
      infoLog(
        `📱 [UserManagement] Registered new device ${deviceId} for user ${authenticatedUser.id}: ${deviceName}`
      );
    }

    await c.env.USER_TUNNELS.put(authenticatedUser.id, JSON.stringify(record));
    await upsertGlobalRemoteDevice(c.env, authenticatedUser, newDevice);
    await syncDemoSubdomainRegistration(c.env, authenticatedUser, record);

    return c.json({
      success: true,
      deviceId,
      deviceName,
      message:
        existingIndex >= 0 ? 'Device updated successfully' : 'Device registered successfully',
      totalDevices: record.devices.length,
    });
  } catch (error) {
    console.error('Register device error:', error);
    return c.json(
      {
        error: 'Internal Server Error',
        message: error instanceof Error ? error.message : 'Unknown error',
      },
      500
    );
  }
});

const handleRegisterScopedRemoteDevice = async (c: WorkerContext) => {
  try {
    const authenticatedUser = c.get('authenticatedUser') as AuthenticatedContextUser | undefined;

    if (!authenticatedUser?.id) {
      return c.json(
        {
          error: 'Unauthorized',
          message: 'Authentication required',
        },
        401
      );
    }

    const body = await c.req.json<{
      deviceId?: string;
      deviceName?: string;
      agentEmailBoxes?: AgentEmailBox[];
      appVersion?: string;
      platform?: RegisteredDevicePlatform;
      specs?: RegisteredDeviceSpecs;
      tunnelUrl?: string;
      enabled?: boolean;
      scopeType?: 'company' | 'organization' | 'team';
      scopeId?: string;
      companyId?: string;
      organizationId?: string;
      teamId?: string;
    }>();

    const management = await resolveScopedDeviceManagementContext(c, authenticatedUser, {
      scopeType: body.scopeType,
      scopeId: body.scopeId,
      companyId: body.companyId,
      organizationId: body.organizationId,
      teamId: body.teamId,
    });
    if (!management.ok) {
      return c.json(
        {
          error: management.error,
          message: management.message,
        },
        management.status
      );
    }

    if (!body.deviceId || typeof body.deviceId !== 'string') {
      return c.json(
        {
          error: 'Bad Request',
          message: 'deviceId is required and must be a string',
        },
        400
      );
    }

    if (!body.deviceName || typeof body.deviceName !== 'string') {
      return c.json(
        {
          error: 'Bad Request',
          message: 'deviceName is required and must be a string',
        },
        400
      );
    }

    if (!body.tunnelUrl || typeof body.tunnelUrl !== 'string') {
      return c.json(
        {
          error: 'Bad Request',
          message: 'tunnelUrl is required and must be a string',
        },
        400
      );
    }

    const normalizedTunnel = normalizeTunnelOrigin(body.tunnelUrl, c.env);
    if (!normalizedTunnel.origin) {
      return c.json(
        {
          error: 'Bad Request',
          message: `Invalid tunnelUrl: ${normalizedTunnel.reason ?? 'invalid'}`,
        },
        400
      );
    }

    const now = new Date().toISOString();
    await upsertScopedRemoteDevice(c.env, {
      actor: management.acting.actor,
      subject: management.acting.subject,
      scope: management.scope,
      device: {
        deviceId: body.deviceId.trim(),
        deviceName: body.deviceName.trim(),
        ...(normalizeAgentEmailBoxes(body.agentEmailBoxes)
          ? { agentEmailBoxes: normalizeAgentEmailBoxes(body.agentEmailBoxes) }
          : {}),
        ...(normalizeDeviceAppVersion(body.appVersion)
          ? { appVersion: normalizeDeviceAppVersion(body.appVersion) }
          : {}),
        ...(normalizeRegisteredDevicePlatform(body.platform)
          ? { platform: normalizeRegisteredDevicePlatform(body.platform) }
          : {}),
        ...(normalizeRegisteredDeviceSpecs(body.specs)
          ? { specs: normalizeRegisteredDeviceSpecs(body.specs) }
          : {}),
        tunnelUrl: normalizedTunnel.origin,
        enabled: body.enabled ?? true,
        registeredAt: now,
        lastUpdated: now,
        lastSeen: now,
      },
      roleUsed: management.roleUsed,
    });

    return c.json({
      success: true,
      deviceId: body.deviceId.trim(),
      deviceName: body.deviceName.trim(),
      scopeType: management.scope.scopeType,
      scopeId: management.scope.scopeId,
      message: 'Scoped device registered successfully',
    });
  } catch (error) {
    console.error('Register scoped device error:', error);
    return c.json(
      {
        error: 'Internal Server Error',
        message: error instanceof Error ? error.message : 'Unknown error',
      },
      500
    );
  }
};

/**
 * POST /me/devices/scoped
 * Register the current device into a company / organization / team scoped device registry.
 */
app.post('/me/devices/scoped', requireAuth, handleRegisterScopedRemoteDevice);

/**
 * GET /me/devices/scoped/scope
 * List the devices explicitly shared into an exact company / organization / team scope.
 */
app.get('/me/devices/scoped/scope', requireAuth, async c => {
  try {
    const authenticatedUser = c.get('authenticatedUser') as AuthenticatedContextUser | undefined;

    if (!authenticatedUser?.id) {
      return c.json(
        {
          error: 'Unauthorized',
          message: 'Authentication required',
        },
        401
      );
    }

    const scopeTypeQuery = c.req.query('scopeType');
    const scopeType =
      scopeTypeQuery === 'company' || scopeTypeQuery === 'organization' || scopeTypeQuery === 'team'
        ? scopeTypeQuery
        : undefined;

    const management = await resolveScopedDeviceManagementContext(c, authenticatedUser, {
      scopeType,
      scopeId: c.req.query('scopeId') || undefined,
      companyId: c.req.query('companyId') || undefined,
      organizationId: c.req.query('organizationId') || undefined,
      teamId: c.req.query('teamId') || undefined,
    });
    if (!management.ok) {
      return c.json(
        {
          error: management.error,
          message: management.message,
        },
        management.status
      );
    }

    const devices = await listScopedRemoteDevicesForScope(c.env, management.scope, {
      includeDisabled: true,
    });

    return c.json({
      success: true,
      scope: management.scope,
      devices: devices.map(device => ({
        deviceId: device.deviceId,
        deviceName: device.deviceName,
        platform: device.platform,
        specs: device.specs,
        enabled: device.enabled !== false,
        registeredAt: device.registeredAt,
        lastUpdated: device.lastUpdated,
        lastSeen: device.lastSeen,
        scopeType: device.scopeType,
        scopeId: device.scopeId,
        companyId: device.companyId,
        organizationId: device.organizationId,
        teamId: device.teamId,
        ownerUserId: device.ownerUserId,
        ownerEmail: device.ownerEmail,
        registeredByUserId: device.registeredByUserId,
        registeredByEmail: device.registeredByEmail,
        registeredByRole: device.registeredByRole,
      })),
      totalDevices: devices.length,
    });
  } catch (error) {
    console.error('List scoped devices for scope error:', error);
    return c.json(
      {
        error: 'Internal Server Error',
        message: error instanceof Error ? error.message : 'Unknown error',
      },
      500
    );
  }
});

app.get('/me/devices/scoped/company-config', requireAuth, async c => {
  try {
    const authenticatedUser = c.get('authenticatedUser') as AuthenticatedContextUser | undefined;
    if (!authenticatedUser?.id) {
      return c.json({ error: 'Unauthorized', message: 'Authentication required' }, 401);
    }

    const companyId = normalizeCompanyDomain(c.req.query('companyId'));
    if (!companyId) {
      return c.json({ error: 'Bad Request', message: 'companyId is required' }, 400);
    }

    if (!(await assertCanReadAglitScope(c.env, authenticatedUser, 'company', companyId))) {
      return c.json(
        { error: 'Forbidden', message: `You are not authorized to access company ${companyId}.` },
        403
      );
    }

    const config = await getCompanyDynamicWorkspaceDeviceConfig(c.env, companyId);
    return c.json({
      success: true,
      companyId,
      config,
    });
  } catch (error) {
    console.error('Get scoped company device config error:', error);
    return c.json(
      {
        error: 'Internal Server Error',
        message: error instanceof Error ? error.message : 'Unknown error',
      },
      500
    );
  }
});

app.post('/me/devices/scoped/company-config', requireAuth, async c => {
  try {
    const authenticatedUser = c.get('authenticatedUser') as AuthenticatedContextUser | undefined;
    if (!authenticatedUser?.id) {
      return c.json({ error: 'Unauthorized', message: 'Authentication required' }, 401);
    }

    const body = await c.req.json<{
      companyId?: string;
      enabled?: boolean;
      deviceMode?: 'static_device' | 'dynamic_vm';
      hostId?: string;
      guestImage?: WorkspaceGuestImage;
      defaultResources?: Partial<WorkspaceResourceSpec>;
      autoCreateOnFirstAccess?: boolean;
      tunnelBaseUrl?: string;
    }>();

    const companyId = normalizeCompanyDomain(body.companyId);
    if (!companyId) {
      return c.json({ error: 'Bad Request', message: 'companyId is required' }, 400);
    }

    const management = await resolveScopedDeviceManagementContext(c, authenticatedUser, {
      scopeType: 'company',
      companyId,
      scopeId: companyId,
    });
    if (!management.ok) {
      return c.json({ error: management.error, message: management.message }, management.status);
    }

    const existing = await getCompanyDynamicWorkspaceDeviceConfig(c.env, companyId);
    const nowIso = new Date().toISOString();
    const config: CompanyDynamicWorkspaceDeviceConfig = {
      companyId,
      enabled: body.enabled ?? existing?.enabled ?? true,
      deviceMode: body.deviceMode ?? existing?.deviceMode ?? 'dynamic_vm',
      ...(typeof body.hostId === 'string' && body.hostId.trim().length > 0
        ? { hostId: body.hostId.trim() }
        : existing?.hostId
          ? { hostId: existing.hostId }
          : {}),
      ...(body.guestImage === 'ubuntu-desktop-stable'
        ? { guestImage: body.guestImage }
        : existing?.guestImage
          ? { guestImage: existing.guestImage }
          : {}),
      ...(body.defaultResources && typeof body.defaultResources === 'object'
        ? { defaultResources: body.defaultResources }
        : existing?.defaultResources
          ? { defaultResources: existing.defaultResources }
          : {}),
      ...(body.autoCreateOnFirstAccess === true || body.autoCreateOnFirstAccess === false
        ? { autoCreateOnFirstAccess: body.autoCreateOnFirstAccess }
        : existing?.autoCreateOnFirstAccess === true || existing?.autoCreateOnFirstAccess === false
          ? { autoCreateOnFirstAccess: existing.autoCreateOnFirstAccess }
          : {}),
      ...(typeof body.tunnelBaseUrl === 'string' && body.tunnelBaseUrl.trim().length > 0
        ? { tunnelBaseUrl: body.tunnelBaseUrl.trim() }
        : existing?.tunnelBaseUrl
          ? { tunnelBaseUrl: existing.tunnelBaseUrl }
          : {}),
      createdAt: existing?.createdAt ?? nowIso,
      updatedAt: nowIso,
    };

    if (!c.env.SCOPED_REMOTE_DEVICES) {
      return c.json({
        success: true,
        companyId,
        config,
      });
    }

    await c.env.SCOPED_REMOTE_DEVICES.put(
      companyDynamicWorkspaceDeviceConfigKey(companyId),
      JSON.stringify(config)
    );

    return c.json({
      success: true,
      companyId,
      config,
    });
  } catch (error) {
    console.error('Upsert scoped company device config error:', error);
    return c.json(
      {
        error: 'Internal Server Error',
        message: error instanceof Error ? error.message : 'Unknown error',
      },
      500
    );
  }
});

/**
 * GET /me/devices/scoped/scope/registrations
 * List all device registrations visible within an exact company / organization / team scope.
 * This includes personal device registrations for members in that scope plus explicit scoped overrides.
 */
app.get('/me/devices/scoped/scope/registrations', requireAuth, async c => {
  try {
    const authenticatedUser = c.get('authenticatedUser') as AuthenticatedContextUser | undefined;

    if (!authenticatedUser?.id) {
      return c.json(
        {
          error: 'Unauthorized',
          message: 'Authentication required',
        },
        401
      );
    }

    const scopeTypeQuery = c.req.query('scopeType');
    const scopeType =
      scopeTypeQuery === 'company' || scopeTypeQuery === 'organization' || scopeTypeQuery === 'team'
        ? scopeTypeQuery
        : undefined;

    const management = await resolveScopedDeviceManagementContext(c, authenticatedUser, {
      scopeType,
      scopeId: c.req.query('scopeId') || undefined,
      companyId: c.req.query('companyId') || undefined,
      organizationId: c.req.query('organizationId') || undefined,
      teamId: c.req.query('teamId') || undefined,
    });
    if (!management.ok) {
      return c.json(
        {
          error: management.error,
          message: management.message,
        },
        management.status
      );
    }

    const registrations = await listRemoteDeviceRegistrationsForScope(c.env, management.scope, {
      includeDisabled: true,
    });

    return c.json({
      success: true,
      scope: management.scope,
      registrations: registrations.map(registration => ({
        registrationType: registration.registrationType,
        deviceId: registration.deviceId,
        deviceName: registration.deviceName,
        enabled: registration.enabled,
        shared: registration.shared,
        registeredAt: registration.registeredAt,
        lastUpdated: registration.lastUpdated,
        lastSeen: registration.lastSeen,
        scopeType: registration.scopeType,
        scopeId: registration.scopeId,
        companyId: registration.companyId,
        organizationId: registration.organizationId,
        teamId: registration.teamId,
        ownerUserId: registration.ownerUserId,
        ownerEmail: registration.ownerEmail,
        registeredByUserId: registration.registeredByUserId,
        registeredByEmail: registration.registeredByEmail,
        registeredByRole: registration.registeredByRole,
      })),
      totalRegistrations: registrations.length,
    });
  } catch (error) {
    console.error('List scope device registrations error:', error);
    return c.json(
      {
        error: 'Internal Server Error',
        message: error instanceof Error ? error.message : 'Unknown error',
      },
      500
    );
  }
});

/**
 * POST /me/devices/scoped/scope
 * Register an arbitrary device into an exact company / organization / team scope.
 */
app.post('/me/devices/scoped/scope', requireAuth, handleRegisterScopedRemoteDevice);

/**
 * DELETE /me/devices/scoped
 * Revoke a specific scoped device registration without removing the personal device.
 */
const handleDeleteScopedRemoteDevice = async (c: WorkerContext) => {
  try {
    const authenticatedUser = c.get('authenticatedUser') as AuthenticatedContextUser | undefined;

    if (!authenticatedUser?.id) {
      return c.json(
        {
          error: 'Unauthorized',
          message: 'Authentication required',
        },
        401
      );
    }

    const deviceId = c.req.query('deviceId')?.trim() || '';
    const scopeType = c.req.query('scopeType')?.trim() || '';
    const scopeId = c.req.query('scopeId')?.trim() || '';
    const acting = await resolveCurrentDeviceActingContext(c, authenticatedUser);

    if (!deviceId) {
      return c.json(
        {
          error: 'Bad Request',
          message: 'deviceId is required',
        },
        400
      );
    }

    if (scopeType !== 'company' && scopeType !== 'organization' && scopeType !== 'team') {
      return c.json(
        {
          error: 'Bad Request',
          message: 'scopeType must be one of company, organization, or team',
        },
        400
      );
    }

    if (!scopeId) {
      return c.json(
        {
          error: 'Bad Request',
          message: 'scopeId is required',
        },
        400
      );
    }

    if (!c.env.SCOPED_REMOTE_DEVICES) {
      return c.json({
        success: true,
        deviceId,
        scopeType,
        scopeId,
        message: 'Scoped device registration removed successfully',
      });
    }

    const key = scopedRemoteDeviceKey(scopeType, scopeId, deviceId);
    const raw = await c.env.SCOPED_REMOTE_DEVICES.get(key);
    if (!raw) {
      return c.json(
        {
          error: 'Not Found',
          message: 'Scoped device registration not found',
        },
        404
      );
    }

    let existingRow: ScopedRemoteDeviceListRow | null = null;
    try {
      existingRow = normalizeScopedRemoteDeviceListRow(JSON.parse(raw), key);
    } catch {
      existingRow = null;
    }

    if (!existingRow) {
      return c.json(
        {
          error: 'Not Found',
          message: 'Scoped device registration not found',
        },
        404
      );
    }

    const normalizedScope = normalizeCompanyScopeDescriptor({
      scopeType,
      scopeId,
      companyId: existingRow.companyId,
      organizationId: existingRow.organizationId,
      teamId: existingRow.teamId,
    });
    if (!normalizedScope) {
      return c.json(
        {
          error: 'Bad Request',
          message: 'Invalid scoped device registration',
        },
        400
      );
    }

    const roleUsed = hasAglitInternalAdminAccess(acting.actor.email)
      ? 'aglit_employee'
      : resolveApprovalRoleForScope(
          acting.memberships,
          normalizedScope,
          resolveRequiredApprovalRole(normalizedScope.scopeType)
        );
    if (!roleUsed) {
      return c.json(
        {
          error: 'Forbidden',
          message: `Admin access is required to revoke devices for ${normalizedScope.scopeType} scope ${normalizedScope.scopeId}.`,
        },
        403
      );
    }

    await c.env.SCOPED_REMOTE_DEVICES.delete(key);
    infoLog(
      `🧹 [UserManagement] Removed scoped ${normalizedScope.scopeType} device ${deviceId} from ${normalizedScope.scopeId}`
    );

    return c.json({
      success: true,
      deviceId,
      scopeType: normalizedScope.scopeType,
      scopeId: normalizedScope.scopeId,
      message: 'Scoped device registration removed successfully',
    });
  } catch (error) {
    console.error('Delete scoped device error:', error);
    return c.json(
      {
        error: 'Internal Server Error',
        message: error instanceof Error ? error.message : 'Unknown error',
      },
      500
    );
  }
};

app.delete('/me/devices/scoped', requireAuth, handleDeleteScopedRemoteDevice);

/**
 * DELETE /me/devices/scoped/scope
 * Revoke a specific scoped device registration from an exact company / organization / team scope.
 */
app.delete('/me/devices/scoped/scope', requireAuth, handleDeleteScopedRemoteDevice);

/**
 * DELETE /me/devices/:deviceId
 * Unregister a specific device.
 */
app.delete('/me/devices/:deviceId', requireAuth, async c => {
  try {
    const authenticatedUser = c.get('authenticatedUser') as AuthenticatedContextUser | undefined;

    if (!authenticatedUser?.id) {
      return c.json(
        {
          error: 'Unauthorized',
          message: 'Authentication required',
        },
        401
      );
    }

    const { deviceId } = c.req.param();

    if (!deviceId) {
      return c.json(
        {
          error: 'Bad Request',
          message: 'deviceId is required',
        },
        400
      );
    }

    const acting = await resolveCurrentDeviceActingContext(c, authenticatedUser);

    // Load existing record
    const existingStr = await c.env.USER_TUNNELS.get(acting.subject.id, {
      type: 'text',
      cacheTtlBypass: true,
    } as any);

    if (!existingStr) {
      return c.json(
        {
          error: 'Not Found',
          message: 'No remote access configuration found',
        },
        404
      );
    }

    const record: UserTunnelRecord = JSON.parse(existingStr);

    if (!record.devices || record.devices.length === 0) {
      return c.json(
        {
          error: 'Not Found',
          message: 'No devices registered',
        },
        404
      );
    }

    const initialLength = record.devices.length;
    const removedDevice = record.devices.find(d => d.deviceId === deviceId) ?? null;
    record.devices = record.devices.filter(d => d.deviceId !== deviceId);

    if (record.devices.length === initialLength) {
      return c.json(
        {
          error: 'Not Found',
          message: `Device ${deviceId} not found`,
        },
        404
      );
    }

    await c.env.USER_TUNNELS.put(acting.subject.id, JSON.stringify(record));
    await deleteDemoSubdomainRegistrationByHash(c.env, removedDevice?.deviceId);
    await syncDemoSubdomainRegistration(c.env, acting.subject, record);
    await deleteGlobalRemoteDevice(c.env, deviceId);
    await deleteScopedRemoteDeviceForUser(c.env, acting.subject, deviceId);

    infoLog(`📱 [UserManagement] Removed device ${deviceId} for user ${acting.subject.id}`);

    return c.json({
      success: true,
      deviceId,
      message: 'Device removed successfully',
      remainingDevices: record.devices.length,
    });
  } catch (error) {
    console.error('Delete device error:', error);
    return c.json(
      {
        error: 'Internal Server Error',
        message: error instanceof Error ? error.message : 'Unknown error',
      },
      500
    );
  }
});

/**
 * GET /me/devices
 * List all registered devices for the user.
 */
app.get('/me/devices', requireAuth, async c => {
  try {
    const authenticatedUser = c.get('authenticatedUser') as AuthenticatedContextUser | undefined;

    if (!authenticatedUser?.id) {
      return c.json(
        {
          error: 'Unauthorized',
          message: 'Authentication required',
        },
        401
      );
    }

    const acting = await resolveCurrentDeviceActingContext(c, authenticatedUser);

    const existingStr = await c.env.USER_TUNNELS.get(acting.subject.id, {
      type: 'text',
      cacheTtlBypass: true,
    } as any);

    const personalRecord: UserTunnelRecord | null = existingStr ? JSON.parse(existingStr) : null;
    const personalRegistrations = personalRecord
      ? getStoredDevices(personalRecord).map(device =>
          toPersonalDeviceRegistrationRow(acting.subject, device)
        )
      : [];
    const personalDevices = personalRecord ? getEnabledDevices(personalRecord) : [];
    const scopedRegistrations = (
      await listScopedRemoteDeviceRegistrationsForUser(c.env, acting.subject.id, {
        includeDisabled: true,
      })
    ).map(toScopedDeviceRegistrationRow);
    const sharedDevices = await listScopedRemoteDevicesForUser(c.env, acting.subject.id);
    const registrations = [...personalRegistrations, ...scopedRegistrations].sort(
      (left, right) => getDeviceSortTimestamp(right) - getDeviceSortTimestamp(left)
    );

    const devicesById = new Map<
      string,
      {
        deviceId: string;
        deviceName: string;
        agentEmailBoxes?: AgentEmailBox[];
        platform?: RegisteredDevicePlatform;
        specs?: RegisteredDeviceSpecs;
        enabled: boolean;
        shared: boolean;
        registeredAt?: string;
        lastUpdated?: string;
        lastSeen?: string;
      }
    >();

    for (const device of personalDevices) {
      devicesById.set(device.deviceId, {
        deviceId: device.deviceId,
        deviceName: device.deviceName,
        agentEmailBoxes: normalizeAgentEmailBoxes(device.agentEmailBoxes),
        platform: normalizeRegisteredDevicePlatform(device.platform),
        specs: normalizeRegisteredDeviceSpecs(device.specs),
        enabled: device.enabled,
        shared: false,
        registeredAt: device.registeredAt,
        lastUpdated: device.lastUpdated,
        lastSeen: device.lastSeen,
      });
    }

    for (const device of sharedDevices) {
      const existing = devicesById.get(device.deviceId);
      if (existing) {
        devicesById.set(device.deviceId, {
          ...existing,
          deviceName: device.deviceName || existing.deviceName,
          agentEmailBoxes:
            normalizeAgentEmailBoxes(device.agentEmailBoxes) ?? existing.agentEmailBoxes,
          platform: normalizeRegisteredDevicePlatform(device.platform) ?? existing.platform,
          specs: normalizeRegisteredDeviceSpecs(device.specs) ?? existing.specs,
          enabled: existing.enabled || device.enabled !== false,
          shared: true,
          registeredAt: existing.registeredAt || device.registeredAt,
          lastUpdated:
            getDeviceSortTimestamp(device) > getDeviceSortTimestamp(existing)
              ? device.lastUpdated
              : existing.lastUpdated,
          lastSeen:
            getDeviceSortTimestamp(device) > getDeviceSortTimestamp(existing)
              ? device.lastSeen
              : existing.lastSeen,
        });
        continue;
      }
      devicesById.set(device.deviceId, {
        deviceId: device.deviceId,
        deviceName: device.deviceName,
        agentEmailBoxes: normalizeAgentEmailBoxes(device.agentEmailBoxes),
        platform: normalizeRegisteredDevicePlatform(device.platform),
        specs: normalizeRegisteredDeviceSpecs(device.specs),
        enabled: device.enabled !== false,
        shared: true,
        registeredAt: device.registeredAt,
        lastUpdated: device.lastUpdated,
        lastSeen: device.lastSeen,
      });
    }

    const devices = Array.from(devicesById.values()).sort(
      (left, right) => getDeviceSortTimestamp(right) - getDeviceSortTimestamp(left)
    );

    return c.json({
      success: true,
      devices: devices.map(d => ({
        deviceId: d.deviceId,
        deviceName: d.deviceName,
        agentEmailBoxes: d.agentEmailBoxes,
        platform: d.platform,
        specs: d.specs,
        enabled: d.enabled,
        shared: d.shared,
        registeredAt: d.registeredAt,
        lastUpdated: d.lastUpdated,
        lastSeen: d.lastSeen,
        // Don't expose tunnelUrl for security
      })),
      registrations: registrations.map(registration => ({
        registrationType: registration.registrationType,
        deviceId: registration.deviceId,
        deviceName: registration.deviceName,
        agentEmailBoxes: registration.agentEmailBoxes,
        platform: registration.platform,
        specs: registration.specs,
        enabled: registration.enabled,
        shared: registration.shared,
        registeredAt: registration.registeredAt,
        lastUpdated: registration.lastUpdated,
        lastSeen: registration.lastSeen,
        scopeType: registration.scopeType,
        scopeId: registration.scopeId,
        companyId: registration.companyId,
        organizationId: registration.organizationId,
        teamId: registration.teamId,
        ownerUserId: registration.ownerUserId,
        ownerEmail: registration.ownerEmail,
        registeredByUserId: registration.registeredByUserId,
        registeredByEmail: registration.registeredByEmail,
        registeredByRole: registration.registeredByRole,
      })),
      totalDevices: (personalRecord?.devices?.length ?? 0) + sharedDevices.length,
      totalRegistrations: registrations.length,
    });
  } catch (error) {
    console.error('List devices error:', error);
    return c.json(
      {
        error: 'Internal Server Error',
        message: error instanceof Error ? error.message : 'Unknown error',
      },
      500
    );
  }
});

/**
 * GET /me/default-workspace
 * List all published agents for the authenticated user
 *
 * Returns metadata about all agent archives the user has published to the store.
 */
app.get('/me/default-workspace', requireAuth, async c => {
  try {
    const authenticatedUser = c.get('authenticatedUser') as AuthenticatedContextUser | undefined;
    if (!authenticatedUser?.id) {
      return c.json(
        {
          error: 'Unauthorized',
          message: 'Authentication required.',
        },
        401
      );
    }

    const userId = authenticatedUser.id;

    // List all agent archives for this user
    const archivePrefix = `${AGENT_ARCHIVE_PREFIX}${userId}:`;
    const agents: Array<{
      publicAgentId: string;
      localAgentId?: string;
      shareUrl: string;
      pageUrl: string;
      uploadedAt?: string;
      size?: number;
      filename?: string;
    }> = [];

    let cursor: string | undefined;
    do {
      const list = await c.env.AGENT_STORE.list({ prefix: archivePrefix, cursor });
      for (const key of list.keys) {
        // Extract public agent ID from key (format: agent-archive:{userId}:{publicAgentId})
        const publicAgentId = key.name.replace(archivePrefix, '');
        const metadata = key.metadata as AgentArchiveMetadata | undefined;

        agents.push({
          publicAgentId,
          localAgentId: metadata?.localAgentId,
          shareUrl: `https://store.aglit.ai/agents/${publicAgentId}`,
          pageUrl: `https://store.aglit.ai/agents/${publicAgentId}`,
          uploadedAt: metadata?.uploadedAt,
          size: metadata?.size,
          filename: metadata?.filename,
        });
      }
      cursor = list.list_complete ? undefined : list.cursor;
    } while (cursor);

    return c.json({
      success: true,
      agents,
      count: agents.length,
    });
  } catch (error) {
    console.error('List published agents error:', error);
    return c.json(
      {
        error: 'Internal Server Error',
        message: error instanceof Error ? error.message : 'Unknown error',
      },
      500
    );
  }
});

export const createRemoteComputerWorkerDependencies = (): RemoteComputerWorkerDependencies => ({
  requireAuth,
  loadUserTunnelRecord,
  findDeviceById,
  getEnabledDevices,
  createSignedTunnelAuthHeaders,
  forwardRemoteSessionHeaders,
  proxyDesktopWithRetriesRaw: (c, userId, tunnelRecord, requestFactory) =>
    proxyDesktopWithRetriesRaw(
      c as WorkerContext,
      userId,
      tunnelRecord,
      tunnelUrl => requestFactory(tunnelUrl) as ReturnType<ProxyRequestFactory>
    ),
  proxyDesktopWithDeviceFallback: (
    c,
    userId,
    tunnelRecord,
    enabledDevices,
    requestFactory,
    debugLabel
  ) =>
    proxyDesktopWithDeviceFallback(
      c as WorkerContext,
      userId,
      tunnelRecord,
      enabledDevices,
      tunnelUrl => requestFactory(tunnelUrl) as ReturnType<ProxyRequestFactory>,
      debugLabel
    ),
  proxyDesktopWithRetries: (c, userId, tunnelRecord, requestFactory) =>
    proxyDesktopWithRetries(
      c as WorkerContext,
      userId,
      tunnelRecord,
      tunnelUrl => requestFactory(tunnelUrl) as ReturnType<ProxyRequestFactory>
    ),
  appendRemoteChatDeviceCookie,
  clearRemoteSessionCookies,
  storeDeviceSessionTokenMapping: (env, userId, deviceId, remoteSession) =>
    storeDeviceSessionTokenMapping(env as Env, userId, deviceId, remoteSession),
  buildTunnelPath: (tunnelUrl, path, env) => buildTunnelPath(tunnelUrl, path, env as Env),
  logProxyAuthFailure,
  resolveRemoteComputerContext: (c, input) =>
    resolveRemoteComputerContext(c as WorkerContext, input),
  toStatusCode,
});

// =============================================================================
// PUSH NOTIFICATION DEVICE REGISTRATION (KV STORAGE)
// =============================================================================

/**
 * POST /me/push/diagnostic
 * Receive diagnostic info from mobile app when push notification registration fails
 * This helps debug why real devices aren't getting push tokens
 * NOTE: No auth required - this is purely for debugging and just logs to console
 */
/**
 * Helper to get existing createdAt timestamp for updates
 */
async function getExistingCreatedAt(
  c: WorkerContext,
  userId: string,
  deviceId: string
): Promise<string | null> {
  try {
    const deviceKey = `${PUSH_DEVICE_PREFIX}${userId}:${deviceId}`;
    const existing = await c.env.PUSH_DEVICES.get(deviceKey);
    if (existing) {
      const device = JSON.parse(existing) as RegisteredPushDevice;
      return device.createdAt;
    }
  } catch {
    // Ignore errors
  }
  return null;
}

/**
 * DELETE /me/push/devices/:deviceId
 * Unregister a device from push notifications
 */
/**
 * GET /me/workspaces/company-allowlist
 * List registered company domains allowed for company-scoped workspaces.
 */
workspaceManagementInternalApp.get('/me/workspaces/company-allowlist', requireAuth, async c => {
  try {
    const authenticatedUser = c.get('authenticatedUser') as AuthenticatedContextUser | undefined;
    if (!hasAglitInternalAdminAccess(authenticatedUser?.email)) {
      return c.json(
        {
          success: false,
          error: 'Company allow-list is restricted to allen@aglit.ai.',
        },
        403
      );
    }

    const listed = await c.env.USER_REGISTRY.list({
      prefix: AGLIT_COMPANY_DIRECTORY_PREFIX,
      limit: 1000,
    });
    const entries = await Promise.all(
      listed.keys.map(async key => {
        const raw = await c.env.USER_REGISTRY.get(key.name);
        if (!raw) {
          return null;
        }
        try {
          return JSON.parse(raw) as RegisteredCompanyDomain;
        } catch {
          return null;
        }
      })
    );

    const kvCompanies = entries
      .filter((entry): entry is RegisteredCompanyDomain => !!entry && !!entry.domain)
      .map(entry => ({
        domain: entry.domain,
        companyId: normalizeCompanyDomain(entry.companyId) || entry.domain,
        companyName: normalizeCompanyName(entry.companyName) || entry.domain,
        firstSeenAt: entry.firstSeenAt,
        lastSeenAt: entry.lastSeenAt,
      }));

    const builtinCompanies = Array.from(BUILTIN_COMPANY_ALLOWLIST.entries()).map(
      ([domain, metadata]) => ({
        domain,
        companyId: metadata.companyId,
        companyName: metadata.companyName,
        firstSeenAt: null,
        lastSeenAt: null,
      })
    );

    const mergedByDomain = new Map<
      string,
      {
        domain: string;
        companyId: string;
        companyName: string;
        firstSeenAt: string | null;
        lastSeenAt: string | null;
      }
    >();
    for (const company of kvCompanies) {
      mergedByDomain.set(company.domain, company);
    }
    for (const company of builtinCompanies) {
      if (!mergedByDomain.has(company.domain)) {
        mergedByDomain.set(company.domain, company);
      }
    }

    const companies = Array.from(mergedByDomain.values()).sort((a, b) =>
      a.domain.localeCompare(b.domain)
    );

    return c.json({
      success: true,
      companies,
    });
  } catch (error) {
    return c.json(
      {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to list company allow-list',
      },
      500
    );
  }
});

/**
 * POST /me/workspaces/company-allowlist
 * Register an allow-listed company domain from a provided email.
 */
workspaceManagementInternalApp.post('/me/workspaces/company-allowlist', requireAuth, async c => {
  try {
    const authenticatedUser = c.get('authenticatedUser') as AuthenticatedContextUser | undefined;
    if (!hasAglitInternalAdminAccess(authenticatedUser?.email)) {
      return c.json(
        {
          success: false,
          error: 'Company allow-list is restricted to allen@aglit.ai.',
        },
        403
      );
    }

    const body = await c.req.json<{ email?: string; companyName?: string }>();
    const candidateEmail = (body.email || '').trim();
    if (!candidateEmail) {
      return c.json({ success: false, error: 'email is required' }, 400);
    }
    const companyName = normalizeCompanyName(body.companyName);

    const companyDomain = await registerCompanyDomainFromEmail(
      c.env,
      candidateEmail,
      {
        userId: authenticatedUser?.id,
        email: authenticatedUser?.email,
      },
      {
        ...(companyName ? { companyName } : {}),
      }
    );
    const registeredCompany = await resolveRegisteredCompany(c.env, companyDomain);
    return c.json({
      success: true,
      companyDomain,
      companyId: registeredCompany?.companyId || companyDomain,
      companyName: registeredCompany?.companyName || companyName || companyDomain,
    });
  } catch (error) {
    return c.json(
      {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to register company allow-list',
      },
      500
    );
  }
});

/**
 * GET /me/workspaces
 * List scoped workspace references.
 * Query either:
 *  - scopeType + scopeId
 *  - any of teamId, organizationId, companyId
 */
workspaceManagementInternalApp.get('/me/workspaces', requireAuth, async c => {
  try {
    const authenticatedUser = c.get('authenticatedUser') as AuthenticatedContextUser | undefined;
    if (!authenticatedUser?.email) {
      return c.json({ success: false, error: 'Missing authentication data' }, 403);
    }

    const scopeTypeQuery = (c.req.query('scopeType') || '').trim();
    const scopeIdQuery = (c.req.query('scopeId') || '').trim();

    if (scopeTypeQuery && scopeIdQuery) {
      if (!isScopeType(scopeTypeQuery)) {
        return c.json(
          { success: false, error: 'scopeType must be team, organization, or company' },
          400
        );
      }
      if (
        !(await assertCanReadAglitScope(c.env, authenticatedUser, scopeTypeQuery, scopeIdQuery))
      ) {
        return c.json(
          {
            success: false,
            error: `You are not authorized to access ${scopeTypeQuery} scoped aglit references for ${scopeIdQuery}.`,
          },
          403
        );
      }
      const references = await listAglitReferencesForScope(c.env, scopeTypeQuery, scopeIdQuery);
      return c.json({ success: true, references });
    }

    const teamId = (c.req.query('teamId') || '').trim();
    const organizationId = (c.req.query('organizationId') || '').trim();
    const companyId = (c.req.query('companyId') || '').trim();

    if (!teamId && !organizationId && !companyId) {
      return c.json(
        {
          success: false,
          error: 'Provide scopeType+scopeId or at least one of teamId, organizationId, companyId.',
        },
        400
      );
    }

    if (
      companyId &&
      !(await assertCanReadAglitScope(c.env, authenticatedUser, 'company', companyId))
    ) {
      return c.json(
        {
          success: false,
          error: `You are not authorized to access company scoped aglit references for ${companyId}.`,
        },
        403
      );
    }
    if (
      organizationId &&
      !(await assertCanReadAglitScope(c.env, authenticatedUser, 'organization', organizationId))
    ) {
      return c.json(
        {
          success: false,
          error: `You are not authorized to access organization scoped aglit references for ${organizationId}.`,
        },
        403
      );
    }

    if (teamId && !(await assertCanReadAglitScope(c.env, authenticatedUser, 'team', teamId))) {
      return c.json(
        {
          success: false,
          error: `You are not authorized to access team scoped aglit references for ${teamId}.`,
        },
        403
      );
    }

    const [teamReferences, organizationReferences, companyReferences] = await Promise.all([
      teamId ? listAglitReferencesForScope(c.env, 'team', teamId) : Promise.resolve([]),
      organizationId
        ? listAglitReferencesForScope(c.env, 'organization', organizationId)
        : Promise.resolve([]),
      companyId ? listAglitReferencesForScope(c.env, 'company', companyId) : Promise.resolve([]),
    ]);
    const requestedCriteria = { companyId, organizationId, teamId };
    const filteredTeamReferences = teamReferences.filter(reference =>
      matchesRequestedAglitCriteria(reference, requestedCriteria)
    );
    const filteredOrganizationReferences = organizationReferences.filter(reference =>
      matchesRequestedAglitCriteria(reference, requestedCriteria)
    );
    const filteredCompanyReferences = companyReferences.filter(reference =>
      matchesRequestedAglitCriteria(reference, requestedCriteria)
    );

    return c.json({
      success: true,
      references: {
        team: filteredTeamReferences,
        organization: filteredOrganizationReferences,
        company: filteredCompanyReferences,
      },
    });
  } catch (error) {
    return c.json(
      {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to list aglit references',
      },
      500
    );
  }
});

workspaceManagementInternalApp.get('/me/workspaces/persistent-device', requireAuth, async c => {
  try {
    const authenticatedUser = c.get('authenticatedUser') as AuthenticatedContextUser | undefined;
    const userId = authenticatedUser?.id;
    if (!userId) {
      return c.json({ success: false, error: 'Missing authentication data' }, 403);
    }

    const scope = await resolveExperimentalPersistentWorkspaceScope(c.env, authenticatedUser, {
      scopeType: c.req.query('scopeType'),
      scopeId: c.req.query('scopeId'),
      companyId: c.req.query('companyId'),
      workspaceId: c.req.query('workspaceId'),
    });
    if (!scope.ok) {
      return c.json({ success: false, error: scope.error }, scope.status as ContentfulStatusCode);
    }

    const wiring = await createExperimentalWorkspaceOrchestrator(c.env);
    if (!wiring) {
      return c.json(
        {
          success: false,
          error:
            'Experimental persistent workspace host is not configured. Set AGLIT_EXPERIMENTAL_PERSISTENT_WORKSPACE_HOST_URL.',
        },
        503
      );
    }

    const workspace = await wiring.store.getWorkspaceByAssignment(
      userId,
      'company',
      scope.companyId
    );
    return c.json({
      success: true,
      companyId: scope.companyId,
      workspace,
      routingTarget: buildPersistentVmRoutingTarget(scope.companyId, userId, workspace),
    });
  } catch (error) {
    return c.json(
      {
        success: false,
        error:
          error instanceof Error
            ? error.message
            : 'Failed to retrieve experimental workspace state',
      },
      500
    );
  }
});

workspaceManagementInternalApp.post(
  '/me/workspaces/persistent-device/ensure',
  requireAuth,
  async c => {
    try {
      const authenticatedUser = c.get('authenticatedUser') as AuthenticatedContextUser | undefined;
      const userId = authenticatedUser?.id;
      if (!userId) {
        return c.json({ success: false, error: 'Missing authentication data' }, 403);
      }

      const scope = await resolveExperimentalPersistentWorkspaceScope(c.env, authenticatedUser, {
        scopeType: c.req.query('scopeType'),
        scopeId: c.req.query('scopeId'),
        companyId: c.req.query('companyId'),
        workspaceId: c.req.query('workspaceId'),
      });
      if (!scope.ok) {
        return c.json({ success: false, error: scope.error }, scope.status as ContentfulStatusCode);
      }

      const result = await ensurePersistentWorkspaceForUser({
        env: c.env,
        authenticatedUser,
        userId,
        companyId: scope.companyId,
      });

      return c.json({
        success: true,
        companyId: scope.companyId,
        allocated: result.allocated,
        started: result.started,
        workspace: result.workspace,
        routingTarget: buildPersistentVmRoutingTarget(scope.companyId, userId, result.workspace),
      });
    } catch (error) {
      return c.json(
        {
          success: false,
          error:
            error instanceof Error
              ? error.message
              : 'Failed to ensure experimental persistent workspace',
        },
        500
      );
    }
  }
);

workspaceManagementInternalApp.get(
  '/me/workspaces/persistent-device/connection',
  requireAuth,
  async c => {
    try {
      const authenticatedUser = c.get('authenticatedUser') as AuthenticatedContextUser | undefined;
      const userId = authenticatedUser?.id;
      if (!userId) {
        return c.json({ success: false, error: 'Missing authentication data' }, 403);
      }

      const scope = await resolveExperimentalPersistentWorkspaceScope(c.env, authenticatedUser, {
        scopeType: c.req.query('scopeType'),
        scopeId: c.req.query('scopeId'),
        companyId: c.req.query('companyId'),
        workspaceId: c.req.query('workspaceId'),
      });
      if (!scope.ok) {
        return c.json({ success: false, error: scope.error }, scope.status as ContentfulStatusCode);
      }

      const result = await ensurePersistentWorkspaceForUser({
        env: c.env,
        authenticatedUser,
        userId,
        companyId: scope.companyId,
      });

      return c.json({
        success: true,
        companyId: scope.companyId,
        workspaceId: result.workspace.workspaceId,
        connectionInfo: result.workspace.connectionInfo,
        routingTarget: buildPersistentVmRoutingTarget(scope.companyId, userId, result.workspace),
      });
    } catch (error) {
      return c.json(
        {
          success: false,
          error:
            error instanceof Error
              ? error.message
              : 'Failed to fetch experimental persistent workspace connection info',
        },
        500
      );
    }
  }
);

/**
 * POST /me/workspaces
 * Create or update a scoped workspace reference.
 */
workspaceManagementInternalApp.post('/me/workspaces', requireAuth, async c => {
  try {
    const authenticatedUser = c.get('authenticatedUser') as AuthenticatedContextUser | undefined;
    const userId = authenticatedUser?.id;
    const userEmail = authenticatedUser?.email;
    if (!userId || !userEmail) {
      return c.json({ success: false, error: 'Missing authentication data' }, 403);
    }

    const body = await c.req.json<{
      id?: string;
      scopeType?: string;
      scopeId?: string;
      sourceType?: string;
      source?: string;
      slug?: string;
      displayName?: string;
      version?: string;
      checksum?: string;
      idPrefix?: string;
      enabled?: boolean;
      lastIndexedAt?: string;
      lastError?: string;
      metadata?: Record<string, unknown>;
    }>();

    const scopeTypeRaw = (body.scopeType || '').trim();
    const scopeId = (body.scopeId || '').trim();
    const sourceTypeRaw = (body.sourceType || '').trim();
    const source = (body.source || '').trim();
    const metadataRecord = toMetadataRecord(body.metadata);

    if (!isScopeType(scopeTypeRaw)) {
      return c.json(
        { success: false, error: 'scopeType must be team, organization, or company' },
        400
      );
    }
    if (!scopeId) {
      return c.json({ success: false, error: 'scopeId is required' }, 400);
    }
    if (scopeTypeRaw === 'company') {
      try {
        await assertCompanyDomainAllowed(c.env, scopeId);
      } catch (error) {
        return c.json(
          {
            success: false,
            error: error instanceof Error ? error.message : 'Company domain is not allow-listed.',
          },
          403
        );
      }
    }
    const metadataCompanyId =
      typeof metadataRecord?.companyId === 'string' ? String(metadataRecord.companyId).trim() : '';
    if (metadataCompanyId) {
      try {
        await assertCompanyDomainAllowed(c.env, metadataCompanyId);
      } catch (error) {
        return c.json(
          {
            success: false,
            error: error instanceof Error ? error.message : 'Company domain is not allow-listed.',
          },
          403
        );
      }
    }
    if (!isSourceType(sourceTypeRaw)) {
      return c.json(
        { success: false, error: 'sourceType must be local_path, zip_url, or package' },
        400
      );
    }
    if (!source) {
      return c.json({ success: false, error: 'source is required' }, 400);
    }
    const normalizedScope = normalizeAglitScopeDescriptor({
      scopeType: scopeTypeRaw,
      scopeId,
      metadata: metadataRecord,
    });
    if (!normalizedScope) {
      return c.json(
        {
          success: false,
          error:
            scopeTypeRaw === 'company'
              ? 'A valid company scope is required.'
              : scopeTypeRaw === 'organization'
                ? 'organization scoped references require metadata.companyId.'
                : 'team scoped references require metadata.companyId and metadata.organizationId.',
        },
        400
      );
    }
    if (!(await assertCanAdminAglitScope(c.env, authenticatedUser, normalizedScope))) {
      return c.json(
        {
          success: false,
          error: `You must be a ${resolveRequiredAglitAdminRole(scopeTypeRaw)} for ${scopeTypeRaw} scope ${scopeId}.`,
        },
        403
      );
    }
    const slug =
      typeof body.slug === 'string' && body.slug.trim().length > 0 ? body.slug.trim() : undefined;
    const stableSeed = `${scopeTypeRaw}:${scopeId}:${slug || ''}:${sourceTypeRaw}:${source}`;
    const workspaceId =
      typeof body.id === 'string' && body.id.trim().length > 0
        ? body.id.trim()
        : await createAglitReferenceId(stableSeed);

    const key = buildAglitReferenceKey(scopeTypeRaw, scopeId, workspaceId);
    const existingRaw = await c.env.USER_REGISTRY.get(key);
    const logicalExisting =
      existingRaw || !workspaceId
        ? null
        : await findExistingAglitReferenceForLogicalWorkspace(c.env, {
            scopeType: scopeTypeRaw,
            scopeId,
            workspaceId,
            slug,
            sourceType: sourceTypeRaw,
            source,
          });
    const existing = existingRaw
      ? (JSON.parse(existingRaw) as AglitScopedReference)
      : logicalExisting;
    const previousWorkspaceId =
      existing?.id && existing.id.trim() !== workspaceId ? existing.id.trim() : null;
    const nowIso = new Date().toISOString();

    const baseRecord: AglitScopedReference = {
      id: workspaceId,
      scopeType: scopeTypeRaw,
      scopeId,
      sourceType: sourceTypeRaw,
      source,
      slug,
      displayName:
        typeof body.displayName === 'string' && body.displayName.trim().length > 0
          ? body.displayName.trim()
          : existing?.displayName,
      version:
        typeof body.version === 'string' && body.version.trim().length > 0
          ? body.version.trim()
          : existing?.version,
      checksum:
        typeof body.checksum === 'string' && body.checksum.trim().length > 0
          ? body.checksum.trim()
          : existing?.checksum,
      idPrefix:
        typeof body.idPrefix === 'string' && body.idPrefix.trim().length > 0
          ? body.idPrefix.trim()
          : existing?.idPrefix,
      enabled: typeof body.enabled === 'boolean' ? body.enabled : (existing?.enabled ?? true),
      ownerUserId: userId,
      ownerUserEmail: existing?.ownerUserEmail || userEmail,
      lastUpdatedByUserId: userId,
      lastUpdatedByEmail: userEmail,
      createdAt: existing?.createdAt ?? nowIso,
      updatedAt: nowIso,
      lastIndexedAt:
        typeof body.lastIndexedAt === 'string' && body.lastIndexedAt.trim().length > 0
          ? body.lastIndexedAt.trim()
          : existing?.lastIndexedAt,
      lastError:
        typeof body.lastError === 'string' && body.lastError.trim().length > 0
          ? body.lastError.trim()
          : undefined,
      metadata: metadataRecord ?? existing?.metadata,
      auditLog: existing?.auditLog,
    };

    const record: AglitScopedReference = {
      ...baseRecord,
      auditLog: appendAglitReferenceAuditEntry(
        existing?.auditLog,
        createAglitReferenceAuditEntry({
          authenticatedUser,
          action: existing ? 'updated' : 'created',
          summary: existing ? 'Updated scoped aglit reference.' : 'Created scoped aglit reference.',
          changedFields: extractAglitReferenceChangedFields(existing, baseRecord),
        })
      ),
    };

    await c.env.USER_REGISTRY.put(key, JSON.stringify(record));
    await syncAglitReferenceByIdIndex(c.env, key, workspaceId);
    if (previousWorkspaceId) {
      await Promise.all([
        c.env.USER_REGISTRY.delete(
          buildAglitReferenceKey(scopeTypeRaw, scopeId, previousWorkspaceId)
        ),
        removeAglitReferenceByIdIndex(c.env, previousWorkspaceId),
      ]);
    }

    return c.json(
      {
        success: true,
        created: !existing,
        updated: !!existing,
        reference: record,
      },
      existing ? 200 : 201
    );
  } catch (error) {
    return c.json(
      {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to save aglit reference',
      },
      500
    );
  }
});

/**
 * PUT /me/workspaces/:workspaceId
 * Update metadata for a scoped workspace reference.
 */
workspaceManagementInternalApp.put('/me/workspaces/:workspaceId', requireAuth, async c => {
  try {
    const authenticatedUser = c.get('authenticatedUser') as AuthenticatedContextUser | undefined;
    const userId = authenticatedUser?.id;
    const userEmail = authenticatedUser?.email;
    if (!userId || !userEmail) {
      return c.json({ success: false, error: 'Missing authentication data' }, 403);
    }

    const workspaceId = (c.req.param('workspaceId') || '').trim();
    if (!workspaceId) {
      return c.json({ success: false, error: 'workspaceId is required' }, 400);
    }

    const body = await c.req.json<{
      scopeType?: string;
      scopeId?: string;
      displayName?: string;
      version?: string;
      checksum?: string;
      idPrefix?: string;
      enabled?: boolean;
      lastIndexedAt?: string;
      lastError?: string;
      metadata?: Record<string, unknown>;
    }>();
    const metadataRecord = toMetadataRecord(body.metadata);

    const scopeTypeRaw = (body.scopeType || c.req.query('scopeType') || '').trim();
    const scopeId = (body.scopeId || c.req.query('scopeId') || '').trim();
    if (!isScopeType(scopeTypeRaw) || !scopeId) {
      return c.json({ success: false, error: 'scopeType and scopeId are required' }, 400);
    }
    if (scopeTypeRaw === 'company') {
      try {
        await assertCompanyDomainAllowed(c.env, scopeId);
      } catch (error) {
        return c.json(
          {
            success: false,
            error: error instanceof Error ? error.message : 'Company domain is not allow-listed.',
          },
          403
        );
      }
    }

    const key = buildAglitReferenceKey(scopeTypeRaw, scopeId, workspaceId);
    const existingRaw = await c.env.USER_REGISTRY.get(key);
    if (!existingRaw) {
      return c.json({ success: false, error: 'Reference not found' }, 404);
    }

    const existing = JSON.parse(existingRaw) as AglitScopedReference;
    const normalizedScope = normalizeAglitScopeDescriptor({
      scopeType: scopeTypeRaw,
      scopeId,
      metadata: metadataRecord ?? existing.metadata,
    });
    if (!normalizedScope) {
      return c.json(
        {
          success: false,
          error:
            scopeTypeRaw === 'company'
              ? 'A valid company scope is required.'
              : scopeTypeRaw === 'organization'
                ? 'organization scoped references require metadata.companyId.'
                : 'team scoped references require metadata.companyId and metadata.organizationId.',
        },
        400
      );
    }
    if (!(await assertCanAdminAglitScope(c.env, authenticatedUser, normalizedScope))) {
      return c.json(
        {
          success: false,
          error: `You must be a ${resolveRequiredAglitAdminRole(scopeTypeRaw)} for ${scopeTypeRaw} scope ${scopeId}.`,
        },
        403
      );
    }
    const updatedBase: AglitScopedReference = {
      ...existing,
      displayName:
        typeof body.displayName === 'string' && body.displayName.trim().length > 0
          ? body.displayName.trim()
          : existing.displayName,
      version:
        typeof body.version === 'string' && body.version.trim().length > 0
          ? body.version.trim()
          : existing.version,
      checksum:
        typeof body.checksum === 'string' && body.checksum.trim().length > 0
          ? body.checksum.trim()
          : existing.checksum,
      idPrefix:
        typeof body.idPrefix === 'string' && body.idPrefix.trim().length > 0
          ? body.idPrefix.trim()
          : existing.idPrefix,
      enabled: typeof body.enabled === 'boolean' ? body.enabled : existing.enabled,
      lastIndexedAt:
        typeof body.lastIndexedAt === 'string' && body.lastIndexedAt.trim().length > 0
          ? body.lastIndexedAt.trim()
          : existing.lastIndexedAt,
      lastError:
        typeof body.lastError === 'string'
          ? body.lastError.trim() || undefined
          : existing.lastError,
      metadata: metadataRecord ?? existing.metadata,
      lastUpdatedByUserId: userId,
      lastUpdatedByEmail: userEmail,
      updatedAt: new Date().toISOString(),
    };

    const updated: AglitScopedReference = {
      ...updatedBase,
      auditLog: appendAglitReferenceAuditEntry(
        existing.auditLog,
        createAglitReferenceAuditEntry({
          authenticatedUser,
          action: 'updated',
          summary: 'Updated scoped aglit reference metadata.',
          changedFields: extractAglitReferenceChangedFields(existing, updatedBase),
        })
      ),
    };

    await c.env.USER_REGISTRY.put(key, JSON.stringify(updated));
    await syncAglitReferenceByIdIndex(c.env, key, workspaceId);
    return c.json({ success: true, reference: updated });
  } catch (error) {
    return c.json(
      {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to update aglit reference',
      },
      500
    );
  }
});

/**
 * POST /me/workspaces/:workspaceId/refresh
 * Update latest version/checksum/index status for an existing scoped reference.
 */
workspaceManagementInternalApp.post('/me/workspaces/:workspaceId/refresh', requireAuth, async c => {
  try {
    const authenticatedUser = c.get('authenticatedUser') as AuthenticatedContextUser | undefined;
    const userId = authenticatedUser?.id;
    const userEmail = authenticatedUser?.email;
    if (!userId || !userEmail) {
      return c.json({ success: false, error: 'Missing authentication data' }, 403);
    }

    const workspaceId = (c.req.param('workspaceId') || '').trim();
    if (!workspaceId) {
      return c.json({ success: false, error: 'workspaceId is required' }, 400);
    }

    const body = await c.req.json<{
      scopeType?: string;
      scopeId?: string;
      version?: string;
      checksum?: string;
      lastIndexedAt?: string;
      lastError?: string;
      metadata?: Record<string, unknown>;
    }>();
    const metadataRecord = toMetadataRecord(body.metadata);

    const scopeTypeRaw = (body.scopeType || c.req.query('scopeType') || '').trim();
    const scopeId = (body.scopeId || c.req.query('scopeId') || '').trim();
    if (!isScopeType(scopeTypeRaw) || !scopeId) {
      return c.json({ success: false, error: 'scopeType and scopeId are required' }, 400);
    }
    if (scopeTypeRaw === 'company') {
      try {
        await assertCompanyDomainAllowed(c.env, scopeId);
      } catch (error) {
        return c.json(
          {
            success: false,
            error: error instanceof Error ? error.message : 'Company domain is not allow-listed.',
          },
          403
        );
      }
    }
    const metadataCompanyId =
      typeof metadataRecord?.companyId === 'string' ? String(metadataRecord.companyId).trim() : '';
    if (metadataCompanyId) {
      try {
        await assertCompanyDomainAllowed(c.env, metadataCompanyId);
      } catch (error) {
        return c.json(
          {
            success: false,
            error: error instanceof Error ? error.message : 'Company domain is not allow-listed.',
          },
          403
        );
      }
    }

    const key = buildAglitReferenceKey(scopeTypeRaw, scopeId, workspaceId);
    const existingRaw = await c.env.USER_REGISTRY.get(key);
    if (!existingRaw) {
      return c.json({ success: false, error: 'Reference not found' }, 404);
    }

    const existing = JSON.parse(existingRaw) as AglitScopedReference;
    const normalizedScope = normalizeAglitScopeDescriptor({
      scopeType: scopeTypeRaw,
      scopeId,
      metadata: metadataRecord ?? existing.metadata,
    });
    if (!normalizedScope) {
      return c.json(
        {
          success: false,
          error:
            scopeTypeRaw === 'company'
              ? 'A valid company scope is required.'
              : scopeTypeRaw === 'organization'
                ? 'organization scoped references require metadata.companyId.'
                : 'team scoped references require metadata.companyId and metadata.organizationId.',
        },
        400
      );
    }
    if (!(await assertCanAdminAglitScope(c.env, authenticatedUser, normalizedScope))) {
      return c.json(
        {
          success: false,
          error: `You must be a ${resolveRequiredAglitAdminRole(scopeTypeRaw)} for ${scopeTypeRaw} scope ${scopeId}.`,
        },
        403
      );
    }
    const nowIso = new Date().toISOString();
    const updatedBase: AglitScopedReference = {
      ...existing,
      version:
        typeof body.version === 'string' && body.version.trim().length > 0
          ? body.version.trim()
          : existing.version,
      checksum:
        typeof body.checksum === 'string' && body.checksum.trim().length > 0
          ? body.checksum.trim()
          : existing.checksum,
      lastIndexedAt:
        typeof body.lastIndexedAt === 'string' && body.lastIndexedAt.trim().length > 0
          ? body.lastIndexedAt.trim()
          : nowIso,
      lastError:
        typeof body.lastError === 'string'
          ? body.lastError.trim() || undefined
          : existing.lastError,
      metadata: metadataRecord ?? existing.metadata,
      lastUpdatedByUserId: userId,
      lastUpdatedByEmail: userEmail,
      updatedAt: nowIso,
    };

    const updated: AglitScopedReference = {
      ...updatedBase,
      auditLog: appendAglitReferenceAuditEntry(
        existing.auditLog,
        createAglitReferenceAuditEntry({
          authenticatedUser,
          action: 'refreshed',
          summary: 'Refreshed scoped aglit reference metadata.',
          changedFields: extractAglitReferenceChangedFields(existing, updatedBase),
        })
      ),
    };

    await c.env.USER_REGISTRY.put(key, JSON.stringify(updated));
    await syncAglitReferenceByIdIndex(c.env, key, workspaceId);
    return c.json({ success: true, reference: updated });
  } catch (error) {
    return c.json(
      {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to refresh aglit reference',
      },
      500
    );
  }
});

/**
 * PUT /me/workspaces/:workspaceId/artifact?scopeType=...&scopeId=...
 * Upload or replace the hosted ZIP artifact for a scoped workspace reference.
 */
workspaceManagementInternalApp.put('/me/workspaces/:workspaceId/artifact', requireAuth, async c => {
  try {
    const authenticatedUser = c.get('authenticatedUser') as AuthenticatedContextUser | undefined;
    const userService = c.get('userService') as UserInformationService;
    const userId = authenticatedUser?.id;
    const userEmail = authenticatedUser?.email;
    if (!userId || !userEmail) {
      return c.json({ success: false, error: 'Missing authentication data' }, 403);
    }
    if (!(await canUploadScopedAglitArtifact(userService, authenticatedUser))) {
      return c.json(
        {
          success: false,
          error:
            'Uploading scoped aglit artifacts requires a paid subscription or allen@aglit.ai access.',
        },
        403
      );
    }

    const workspaceId = (c.req.param('workspaceId') || '').trim();
    const scopeTypeRaw = (c.req.query('scopeType') || '').trim();
    const scopeId = (c.req.query('scopeId') || '').trim();
    if (!workspaceId || !isScopeType(scopeTypeRaw) || !scopeId) {
      return c.json(
        { success: false, error: 'workspaceId, scopeType, and scopeId are required' },
        400
      );
    }
    if (!c.env.AGLIT_ARTIFACTS) {
      return c.json({ success: false, error: 'Artifact storage is not configured.' }, 500);
    }

    const publishMetadata = decodeArtifactPublishMetadata(
      c.req.header(AGLIT_REFERENCE_METADATA_HEADER)
    );
    const nestedMetadata = toMetadataRecord(publishMetadata.metadata);
    const normalizedScope = normalizeAglitScopeDescriptor({
      scopeType: scopeTypeRaw,
      scopeId,
      metadata: nestedMetadata,
    });
    if (!normalizedScope) {
      return c.json(
        {
          success: false,
          error:
            scopeTypeRaw === 'company'
              ? 'A valid company scope is required.'
              : scopeTypeRaw === 'organization'
                ? 'organization scoped uploads require metadata.companyId.'
                : 'team scoped uploads require metadata.companyId and metadata.organizationId.',
        },
        400
      );
    }

    await assertCompanyDomainAllowed(c.env, normalizedScope.companyId);
    if (!(await assertCanAdminAglitScope(c.env, authenticatedUser, normalizedScope))) {
      return c.json(
        {
          success: false,
          error: `You must be a ${resolveRequiredAglitAdminRole(scopeTypeRaw)} for ${scopeTypeRaw} scope ${scopeId}.`,
        },
        403
      );
    }

    const artifactArrayBuffer = await c.req.arrayBuffer();
    if (artifactArrayBuffer.byteLength === 0) {
      return c.json({ success: false, error: 'Artifact upload body is empty.' }, 400);
    }

    const checksumHeader =
      typeof publishMetadata.checksum === 'string' ? publishMetadata.checksum.trim() : '';
    const checksum = checksumHeader || (await sha256Hex(artifactArrayBuffer));
    const artifactKey = buildAglitArtifactKey(scopeTypeRaw, scopeId, workspaceId, checksum);
    const artifactUrl = buildAglitArtifactDownloadUrl(
      c.req.url,
      workspaceId,
      scopeTypeRaw,
      scopeId
    );
    const nowIso = new Date().toISOString();
    const key = buildAglitReferenceKey(scopeTypeRaw, scopeId, workspaceId);
    const existingRaw = await c.env.USER_REGISTRY.get(key);
    const uploadSlug =
      typeof publishMetadata.slug === 'string' && publishMetadata.slug.trim().length > 0
        ? publishMetadata.slug.trim()
        : null;
    const logicalExisting =
      existingRaw || !workspaceId
        ? null
        : await findExistingAglitReferenceForLogicalWorkspace(c.env, {
            scopeType: scopeTypeRaw,
            scopeId,
            workspaceId,
            slug: uploadSlug,
            sourceType: 'zip_url',
            source: artifactUrl,
          });
    const existing = existingRaw
      ? (JSON.parse(existingRaw) as AglitScopedReference)
      : logicalExisting;
    const previousWorkspaceId =
      existing?.id && existing.id.trim() !== workspaceId ? existing.id.trim() : null;

    await c.env.AGLIT_ARTIFACTS.put(artifactKey, artifactArrayBuffer, {
      httpMetadata: {
        contentType: 'application/zip',
        contentDisposition: `attachment; filename="${(typeof publishMetadata.slug === 'string' &&
        publishMetadata.slug.trim().length > 0
          ? publishMetadata.slug.trim()
          : workspaceId
        ).replace(/"/g, '')}.zip"`,
      },
    });
    if (existing?.artifactKey && existing.artifactKey !== artifactKey) {
      await c.env.AGLIT_ARTIFACTS.delete(existing.artifactKey);
    }

    const baseRecord: AglitScopedReference = {
      id: workspaceId,
      scopeType: scopeTypeRaw,
      scopeId,
      sourceType: 'zip_url',
      source: artifactUrl,
      slug:
        typeof publishMetadata.slug === 'string' && publishMetadata.slug.trim().length > 0
          ? publishMetadata.slug.trim()
          : existing?.slug,
      displayName:
        typeof publishMetadata.displayName === 'string' &&
        publishMetadata.displayName.trim().length > 0
          ? publishMetadata.displayName.trim()
          : existing?.displayName,
      version:
        typeof publishMetadata.version === 'string' && publishMetadata.version.trim().length > 0
          ? publishMetadata.version.trim()
          : existing?.version,
      checksum,
      idPrefix:
        typeof publishMetadata.idPrefix === 'string' && publishMetadata.idPrefix.trim().length > 0
          ? publishMetadata.idPrefix.trim()
          : existing?.idPrefix,
      enabled:
        typeof publishMetadata.enabled === 'boolean'
          ? publishMetadata.enabled
          : (existing?.enabled ?? true),
      ownerUserId: existing?.ownerUserId || userId,
      ownerUserEmail: existing?.ownerUserEmail || userEmail,
      lastUpdatedByUserId: userId,
      lastUpdatedByEmail: userEmail,
      createdAt: existing?.createdAt ?? nowIso,
      updatedAt: nowIso,
      lastIndexedAt: nowIso,
      lastError: undefined,
      artifactKey,
      artifactSha256: checksum,
      artifactSizeBytes: artifactArrayBuffer.byteLength,
      metadata: nestedMetadata ?? existing?.metadata,
      auditLog: existing?.auditLog,
    };

    const record: AglitScopedReference = {
      ...baseRecord,
      auditLog: appendAglitReferenceAuditEntry(
        existing?.auditLog,
        createAglitReferenceAuditEntry({
          authenticatedUser,
          action: existing ? 'updated' : 'created',
          summary: existing
            ? 'Uploaded updated scoped aglit package artifact.'
            : 'Uploaded scoped aglit package artifact.',
          changedFields: extractAglitReferenceChangedFields(existing, baseRecord),
        })
      ),
    };

    await c.env.USER_REGISTRY.put(key, JSON.stringify(record));
    await syncAglitReferenceByIdIndex(c.env, key, workspaceId);
    if (previousWorkspaceId) {
      await Promise.all([
        c.env.USER_REGISTRY.delete(
          buildAglitReferenceKey(scopeTypeRaw, scopeId, previousWorkspaceId)
        ),
        removeAglitReferenceByIdIndex(c.env, previousWorkspaceId),
      ]);
    }
    return c.json(
      {
        success: true,
        created: !existing,
        updated: !!existing,
        reference: record,
      },
      existing ? 200 : 201
    );
  } catch (error) {
    return c.json(
      {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to upload aglit artifact',
      },
      500
    );
  }
});

/**
 * GET /me/workspaces/:workspaceId/artifact?scopeType=...&scopeId=...
 * Download the hosted ZIP artifact for a scoped workspace reference.
 */
workspaceManagementInternalApp.get('/me/workspaces/:workspaceId/artifact', requireAuth, async c => {
  try {
    const authenticatedUser = c.get('authenticatedUser') as AuthenticatedContextUser | undefined;
    if (!authenticatedUser?.email) {
      return c.json({ success: false, error: 'Missing authentication data' }, 403);
    }

    const workspaceId = (c.req.param('workspaceId') || '').trim();
    const scopeTypeRaw = (c.req.query('scopeType') || '').trim();
    const scopeId = (c.req.query('scopeId') || '').trim();
    if (!workspaceId || !isScopeType(scopeTypeRaw) || !scopeId) {
      return c.json(
        { success: false, error: 'workspaceId, scopeType, and scopeId are required' },
        400
      );
    }
    if (!c.env.AGLIT_ARTIFACTS) {
      return c.json({ success: false, error: 'Artifact storage is not configured.' }, 500);
    }

    if (!(await assertCanReadAglitScope(c.env, authenticatedUser, scopeTypeRaw, scopeId))) {
      return c.json(
        {
          success: false,
          error: `You are not authorized to access ${scopeTypeRaw} scoped aglit references for ${scopeId}.`,
        },
        403
      );
    }

    const key = buildAglitReferenceKey(scopeTypeRaw, scopeId, workspaceId);
    const existingRaw = await c.env.USER_REGISTRY.get(key);
    if (!existingRaw) {
      return c.json({ success: false, error: 'Reference not found' }, 404);
    }

    const existing = JSON.parse(existingRaw) as AglitScopedReference;
    if (!existing.artifactKey) {
      return c.json({ success: false, error: 'Reference does not have a hosted artifact.' }, 404);
    }

    const object = await c.env.AGLIT_ARTIFACTS.get(existing.artifactKey);
    if (!object) {
      return c.json({ success: false, error: 'Hosted artifact not found.' }, 404);
    }

    const filename = `${(existing.slug || workspaceId).replace(/[^a-zA-Z0-9._-]+/g, '_')}.zip`;
    const headers = new Headers();
    headers.set('Content-Type', object.httpMetadata?.contentType || 'application/zip');
    headers.set('Content-Length', String(object.size));
    headers.set('Content-Disposition', `attachment; filename="${filename}"`);
    headers.set('Cache-Control', 'private, no-store');
    headers.set('X-Content-Type-Options', 'nosniff');
    if (existing.artifactSha256) {
      headers.set('ETag', `"${existing.artifactSha256}"`);
    }

    return new Response(await object.arrayBuffer(), {
      status: 200,
      headers,
    });
  } catch (error) {
    return c.json(
      {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to download aglit artifact',
      },
      500
    );
  }
});

/**
 * GET /me/workspaces/:workspaceId/history?scopeType=...&scopeId=...
 * Returns the audit history for a scoped workspace reference.
 */
workspaceManagementInternalApp.get('/me/workspaces/:workspaceId/history', requireAuth, async c => {
  try {
    const authenticatedUser = c.get('authenticatedUser') as AuthenticatedContextUser | undefined;
    if (!authenticatedUser?.email) {
      return c.json({ success: false, error: 'Missing authentication data' }, 403);
    }

    const workspaceId = (c.req.param('workspaceId') || '').trim();
    const scopeTypeRaw = (c.req.query('scopeType') || '').trim();
    const scopeId = (c.req.query('scopeId') || '').trim();

    if (!workspaceId || !isScopeType(scopeTypeRaw) || !scopeId) {
      return c.json(
        {
          success: false,
          error: 'workspaceId, scopeType, and scopeId are required',
        },
        400
      );
    }
    if (scopeTypeRaw === 'company') {
      try {
        await assertCompanyDomainAllowed(c.env, scopeId);
      } catch (error) {
        return c.json(
          {
            success: false,
            error: error instanceof Error ? error.message : 'Company domain is not allow-listed.',
          },
          403
        );
      }
    }

    if (!(await assertCanReadAglitScope(c.env, authenticatedUser, scopeTypeRaw, scopeId))) {
      return c.json(
        {
          success: false,
          error: `You are not authorized to access ${scopeTypeRaw} scoped aglit references for ${scopeId}.`,
        },
        403
      );
    }

    const key = buildAglitReferenceKey(scopeTypeRaw, scopeId, workspaceId);
    const existingRaw = await c.env.USER_REGISTRY.get(key);
    if (!existingRaw) {
      return c.json({ success: false, error: 'Reference not found' }, 404);
    }

    const existing = JSON.parse(existingRaw) as AglitScopedReference;
    const history = Array.isArray(existing.auditLog) ? existing.auditLog : [];
    return c.json({
      success: true,
      workspaceId,
      history,
    });
  } catch (error) {
    return c.json(
      {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to load aglit reference history',
      },
      500
    );
  }
});

/**
 * DELETE /me/workspaces/:workspaceId?scopeType=...&scopeId=...
 */
workspaceManagementInternalApp.delete('/me/workspaces/:workspaceId', requireAuth, async c => {
  try {
    const authenticatedUser = c.get('authenticatedUser') as AuthenticatedContextUser | undefined;
    if (!authenticatedUser?.email) {
      return c.json({ success: false, error: 'Missing authentication data' }, 403);
    }

    const workspaceId = (c.req.param('workspaceId') || '').trim();
    const scopeTypeRaw = (c.req.query('scopeType') || '').trim();
    const scopeId = (c.req.query('scopeId') || '').trim();

    if (!workspaceId || !isScopeType(scopeTypeRaw) || !scopeId) {
      return c.json(
        { success: false, error: 'workspaceId, scopeType, and scopeId are required' },
        400
      );
    }
    if (scopeTypeRaw === 'company') {
      try {
        await assertCompanyDomainAllowed(c.env, scopeId);
      } catch (error) {
        return c.json(
          {
            success: false,
            error: error instanceof Error ? error.message : 'Company domain is not allow-listed.',
          },
          403
        );
      }
    }

    const key = buildAglitReferenceKey(scopeTypeRaw, scopeId, workspaceId);
    const existingRaw = await c.env.USER_REGISTRY.get(key);
    if (!existingRaw) {
      return c.json({ success: false, error: 'Reference not found' }, 404);
    }

    const existing = JSON.parse(existingRaw) as AglitScopedReference;
    const normalizedScope = normalizeAglitScopeDescriptor({
      scopeType: scopeTypeRaw,
      scopeId,
      metadata: existing.metadata,
    });
    if (!normalizedScope) {
      return c.json({ success: false, error: 'Reference scope metadata is invalid.' }, 400);
    }
    if (!(await assertCanAdminAglitScope(c.env, authenticatedUser, normalizedScope))) {
      return c.json(
        {
          success: false,
          error: `You must be a ${resolveRequiredAglitAdminRole(scopeTypeRaw)} for ${scopeTypeRaw} scope ${scopeId}.`,
        },
        403
      );
    }

    if (existing.artifactKey && c.env.AGLIT_ARTIFACTS) {
      await c.env.AGLIT_ARTIFACTS.delete(existing.artifactKey);
    }

    await c.env.USER_REGISTRY.delete(key);
    await removeAglitReferenceByIdIndex(c.env, workspaceId);
    return c.json({ success: true, removed: true, workspaceId });
  } catch (error) {
    return c.json(
      {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to delete aglit reference',
      },
      500
    );
  }
});

/**
 * GET /me/workspaces?teamId=...&organizationId=...&companyId=...&workspaceId=...
 * Resolution order: team > organization > company.
 */
const getEffectiveAglitsHandler = async (c: WorkerContext) => {
  try {
    const authenticatedUser = c.get('authenticatedUser') as AuthenticatedContextUser | undefined;
    if (!authenticatedUser?.email) {
      return c.json({ success: false, error: 'Missing authentication data' }, 403);
    }

    const teamId = (c.req.query('teamId') || '').trim();
    const organizationId = (c.req.query('organizationId') || '').trim();
    const companyId = (c.req.query('companyId') || '').trim();
    const requestedWorkspaceId = (c.req.query('workspaceId') || '').trim();
    const demoDeviceId = await resolveDemoRoutingDeviceId(c.env, authenticatedUser, {
      companyId,
      organizationId,
      teamId,
    });

    if (!teamId && !organizationId && !companyId) {
      return c.json({
        success: true,
        effectiveReferences: [],
        deviceId: demoDeviceId,
        routingTarget: buildPhysicalDeviceRoutingTarget({ deviceId: demoDeviceId }),
        sourceReferences: {
          team: [],
          organization: [],
          company: [],
        },
        precedence: ['team', 'organization', 'company'],
      });
    }

    if (
      companyId &&
      !(await assertCanReadAglitScope(c.env, authenticatedUser, 'company', companyId))
    ) {
      return c.json(
        {
          success: false,
          error: `You are not authorized to access company scoped aglit references for ${companyId}.`,
        },
        403
      );
    }
    if (
      organizationId &&
      !(await assertCanReadAglitScope(c.env, authenticatedUser, 'organization', organizationId))
    ) {
      return c.json(
        {
          success: false,
          error: `You are not authorized to access organization scoped aglit references for ${organizationId}.`,
        },
        403
      );
    }

    if (teamId && !(await assertCanReadAglitScope(c.env, authenticatedUser, 'team', teamId))) {
      return c.json(
        {
          success: false,
          error: `You are not authorized to access team scoped aglit references for ${teamId}.`,
        },
        403
      );
    }

    const [companyReferences, organizationReferences, teamReferences] = await Promise.all([
      companyId ? listAglitReferencesForScope(c.env, 'company', companyId) : Promise.resolve([]),
      organizationId
        ? listAglitReferencesForScope(c.env, 'organization', organizationId)
        : Promise.resolve([]),
      teamId ? listAglitReferencesForScope(c.env, 'team', teamId) : Promise.resolve([]),
    ]);
    const requestedCriteria = { companyId, organizationId, teamId };
    const filteredCompanyReferences = companyReferences.filter(reference =>
      matchesRequestedAglitCriteria(reference, requestedCriteria)
    );
    const filteredOrganizationReferences = organizationReferences.filter(reference =>
      matchesRequestedAglitCriteria(reference, requestedCriteria)
    );
    const filteredTeamReferences = teamReferences.filter(reference =>
      matchesRequestedAglitCriteria(reference, requestedCriteria)
    );

    const effectiveMap = new Map<string, AglitScopedReference>();
    const precedenceOrdered = [
      filteredCompanyReferences,
      filteredOrganizationReferences,
      filteredTeamReferences,
    ];

    for (const scopeRecords of precedenceOrdered) {
      for (const record of scopeRecords) {
        const key = record.slug?.trim().length
          ? `slug:${record.slug.trim().toLowerCase()}`
          : `source:${record.sourceType}:${record.source}`;
        effectiveMap.set(key, record);
      }
    }

    const normalizedCompanyId = normalizeCompanyDomain(companyId);
    const shouldUsePersistentVm =
      normalizedCompanyId &&
      (await shouldRouteToPersistentVm(c.env, {
        companyId: normalizedCompanyId,
        workspaceId: requestedWorkspaceId || null,
      }));
    const persistentVmWorkspace =
      shouldUsePersistentVm && normalizedCompanyId
        ? ((await (
            await createExperimentalWorkspaceOrchestrator(c.env)
          )?.store.getWorkspaceByAssignment(
            authenticatedUser.id,
            'company',
            normalizedCompanyId
          )) ?? null)
        : null;
    const routingTarget =
      shouldUsePersistentVm && normalizedCompanyId
        ? buildPersistentVmRoutingTarget(
            normalizedCompanyId,
            authenticatedUser.id,
            persistentVmWorkspace
          )
        : buildPhysicalDeviceRoutingTarget({
            deviceId: demoDeviceId,
            scopeType: teamId
              ? 'team'
              : organizationId
                ? 'organization'
                : companyId
                  ? 'company'
                  : undefined,
            scopeId: teamId || organizationId || companyId || undefined,
          });

    return c.json({
      success: true,
      effectiveReferences: Array.from(effectiveMap.values()),
      deviceId: demoDeviceId,
      routingTarget,
      sourceReferences: {
        team: filteredTeamReferences,
        organization: filteredOrganizationReferences,
        company: filteredCompanyReferences,
      },
      precedence: ['team', 'organization', 'company'],
    });
  } catch (error) {
    return c.json(
      {
        success: false,
        error:
          error instanceof Error ? error.message : 'Failed to resolve effective aglit references',
      },
      500
    );
  }
};

app.route('/', workspaceManagementInternalApp);

// 404 handler
app.notFound(c => {
  Object.entries(SECURITY_HEADERS).forEach(([key, value]) => c.header(key, value));
  return c.json({ error: 'Not Found' }, 404);
});

// Error handler
app.onError((err, c) => {
  console.error('User management error:', err);
  Object.entries(SECURITY_HEADERS).forEach(([key, value]) => c.header(key, value));
  return c.json(
    {
      error: 'Internal Server Error',
      message: err.message,
    },
    500
  );
});

export default app;

export const createPushNotificationManagementWorkerDependencies =
  (): PushNotificationManagementWorkerDependencies => ({
    requireAuth,
    hashToken,
    generateDeviceId,
    getExistingCreatedAt: (c, userId, deviceId) =>
      getExistingCreatedAt(c as WorkerContext, userId, deviceId),
    resolveFcmServiceAccount: env => resolveFcmServiceAccount(env as Env),
    buildAPNsPayload: payload => buildAPNsPayload(payload),
    sendAPNsNotification: (env, deviceToken, apnsPayload) =>
      sendAPNsNotification(env as Env, deviceToken, apnsPayload as APNsPayload),
    sendFcmNotification: (env, deviceToken, payload) =>
      sendFcmNotification(env as Env, deviceToken, payload),
    pushDevicePrefix: PUSH_DEVICE_PREFIX,
    pushUserDevicesPrefix: PUSH_USER_DEVICES_PREFIX,
    pushTokenToDevicePrefix: PUSH_TOKEN_TO_DEVICE_PREFIX,
  });

export const createWorkspaceManagementWorkerDependencies =
  (): WorkspaceManagementWorkerDependencies => ({
    requireAuth,
    getEffectiveAglitsHandler: c => getEffectiveAglitsHandler(c as WorkerContext),
    forwardWorkspaceRequest: async (c, workspacePath) => {
      const url = new URL(c.req.url);
      url.pathname = workspacePath;
      const forwardedRequest = new Request(url.toString(), c.req.raw);
      return app.fetch(
        forwardedRequest,
        (c as WorkerContext).env,
        (c as WorkerContext).executionCtx
      );
    },
  });
