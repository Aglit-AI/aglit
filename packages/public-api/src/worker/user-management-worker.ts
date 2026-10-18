import { extractBearerCredential } from './bearer-credential';
/**
 * Public API - Cloudflare Worker for User Management Service
 *
 * This worker handles CRUD operations for user data using Cloudflare KV storage.
 * Built with Hono for optimal Cloudflare Workers performance.
 */

import { handleUpdateUserProfile } from './user-profile-update-handler';
import { acceptedTeamNotificationRecipient } from './team-notification-recipient-policy';
import { buildFcmData } from './fcm-notification-data';
import { getCachedAPNsProviderToken } from './apns-provider-token-cache';
import { buildDeterministicDeviceApiOrigin } from './remote-access/device-registry';
import { mergeDeviceTelemetry } from './device-telemetry';
import { loadCurrentDeviceTelemetries } from './device-telemetry-store';
import { authorizedManagedDeviceIds } from './remote-access/managed-device-viewer-access';
import {
  isFixedReviewLoginCode,
  isFixedReviewLoginEmail,
  isInviteQaLoginEmail,
  NO_DEVICE_REVIEW_LOGIN_EMAIL,
} from './review-login-accounts';

import {
  type APNsEnvironment,
  CreateUserWithOAuthRequest,
  CreateUserWithOAuthResponse,
  EnterpriseSeatRecord,
  PushNotificationPayload,
  RegisteredPushDevice,
  UpdateUserRequest,
  User,
  getAllowedLocalAppOrigins,
  getAllowedLocalDesktopOrigins,
  getAllowedLocalMicrosoftOAuthRedirectUris,
  getAllowedLocalPublicApiOrigins,
  buildAglitEmailLoginCodeContent,
} from '@aglit-ai/types';
import type { Context, MiddlewareHandler } from 'hono';
import { Hono } from 'hono';
import type { DatadogLogsEnv } from '../core/datadog-logs';
import { sendDatadogLogs } from '../core/datadog-logs';
import type { DatadogMetricInput, DatadogMetricsEnv } from '../core/datadog-metrics';
import { sendDatadogMetrics } from '../core/datadog-metrics';
import {
  redactDatadogAttributes,
  redactDatadogTag,
  redactDatadogText,
} from '../core/datadog-redaction';
import { infoLog, initializeInfoLogging } from '../core/info-logging';
import { SubscriptionService } from '../core/services/subscription-service';
import { UserInformationService } from '../core/services/user-information-service';
import {
  loadOptionalAuthUserProfile,
  shouldLoadOptionalAuthUserProfile,
} from '../services/auth-profile-enrichment';
import {
  AuthorizationService,
  createAuthorizationService,
} from '../services/authorization-service';
import {
  getEmailDomain,
  normalizeCompanyDomain,
  type AuthenticatedScopeUser,
  type MemberRole,
  type ScopeMembershipRecord,
} from '../services/company-scope-access-service';
import { BUILTIN_COMPANY_ALLOWLIST } from './builtin-company-allowlist';
import generatedEnterpriseWorkspaces from '../../../pipeline-app/data/generated-enterprise-workspaces.json';
import { getEmployeeDesktopLabel } from '@aglit-ai/types/device-registration';
import {
  employeeTeamForDevice,
  vmRecoveryForDevice,
  employeeProfileForWorkspace,
  isRetiredEmployeeDevice,
} from './employee-team-presentation';
import managedDeviceRegistryRaw from '../../../pipeline-app/data/managed-device-registry.json';
import {
  getManagedDeviceAgentName,
  normalizeManagedDeviceRegistry as normalizeManagedDeviceRegistryEntries,
} from './managed-device-registry-types';
import { buildManagedDeviceAgentEmailBoxes } from './managed-device-email-boxes';
import {
  isModelProxyAuthRoute,
  resolveModelProxyAuthenticatedIdentity,
  verifyModelProxyAuthToken,
} from './model-proxy-auth-token';
import {
  buildRouteMatcher,
  createDefaultDenyAuthMiddleware,
  mountRouteMatchers,
} from './middleware/default-deny-auth-policy';
import {
  createPushNotificationManagementWorker,
  type PushNotificationManagementWorkerDependencies,
} from './push-notification-management-worker';
import {
  getGmailSendFromEmail,
  hasGmailSendCredentials,
  sendGmailRawMessage,
} from './gmail-send-service';
import {
  type AgentEmailBox,
  type DeviceRegistration,
  type RegisteredDevicePlatform,
  type RegisteredDeviceSpecs,
  type UserTunnelRecord,
} from './remote-access-device-types';

// Import Cloudflare Workers types
import type { DurableObjectNamespace, KVNamespace } from '@cloudflare/workers-types';

const isLocalDevHost = (hostname: string): boolean =>
  hostname === 'localhost' ||
  hostname.endsWith('.localhost') ||
  hostname === '127.0.0.1' ||
  hostname === '10.0.2.2' ||
  hostname === 'aglit.test' ||
  hostname.endsWith('.aglit.test') ||
  hostname === 'aglit.app' ||
  hostname.endsWith('.aglit.app');

const isSecureRequest = (requestUrl: string): boolean => {
  const url = new URL(requestUrl);
  if (url.protocol === 'https:') {
    return true;
  }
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
  source: 'session' | 'oauth-token' | 'spoof-token' | 'model-proxy-token';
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
  verifiedSessionCookieValue?: string | null;
};

interface Env extends DatadogMetricsEnv, DatadogLogsEnv {
  REALTIME_SESSION_STATE?: DurableObjectNamespace;
  USER_CHAT_STARS?: DurableObjectNamespace;
  USER_OPENED_CHATS?: KVNamespace;
  TEAM_ACCESS_STATE?: DurableObjectNamespace;
  USER_REGISTRY: KVNamespace;
  SCOPED_REMOTE_DEVICES?: KVNamespace;
  EMAIL_TO_USER_ID: KVNamespace;
  USER_TUNNELS: KVNamespace;
  USER_SESSIONS: KVNamespace;
  SUBDOMAIN_REGISTRY: KVNamespace;
  SUBSCRIPTION_REGISTRY: KVNamespace;
  MODEL_COMPANY_ALLOWLIST?: KVNamespace;
  PUSH_DEVICES: KVNamespace;
  ENTERPRISE_SEATS?: KVNamespace;
  ENVIRONMENT: string;
  GOOGLE_LOGIN_CLIENT_ID?: string;
  GOOGLE_LOGIN_CLIENT_SECRET?: string;
  GOOGLE_LOGIN_IOS_CLIENT_ID?: string;
  GOOGLE_LOGIN_ANDROID_CLIENT_ID?: string;
  GOOGLE_CLIENT_ID: string;
  GOOGLE_CLIENT_SECRET: string;
  GOOGLE_IOS_CLIENT_ID?: string;
  GOOGLE_ANDROID_CLIENT_ID?: string;
  GOOGLE_GMAIL_SEND_CLIENT_ID: string;
  GOOGLE_GMAIL_SEND_CLIENT_SECRET: string;
  GOOGLE_GMAIL_SEND_FROM_EMAIL?: string;
  GOOGLE_GMAIL_SEND_SERVICE_ACCOUNT_JSON?: string;
  GOOGLE_GMAIL_SEND_SERVICE_ACCOUNT_CLIENT_EMAIL?: string;
  GOOGLE_GMAIL_SEND_SERVICE_ACCOUNT_PRIVATE_KEY?: string;
  GOOGLE_GMAIL_SEND_DELEGATED_USER_EMAIL?: string;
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
  AGLIT_APP_REVIEW_LOGIN_EMAILS?: string;
  AGLIT_APP_REVIEW_LOGIN_CODE?: string;
  AGLIT_INVITE_QA_LOGIN_ACCOUNTS?: string;
  AGLIT_REMOTE_WORKER_IDENTITY_PRIVATE_KEY?: string;
  SESSION_HMAC_SECRET?: string;
  AGLIT_REMOTE_WORKER_IDENTITY_PUBLIC_KEY?: string;
  // FCM Push Notification configuration (Android)
  FCM_SERVICE_ACCOUNT_JSON?: string;
  FCM_PROJECT_ID?: string;
  FCM_CLIENT_EMAIL?: string;
  FCM_PRIVATE_KEY?: string;
  FCM_TOKEN_URI?: string;
  WEB_PUSH_VAPID_PUBLIC_KEY?: string;
  WEB_PUSH_VAPID_PRIVATE_KEY?: string;
  WEB_PUSH_VAPID_SUBJECT?: string;
  DEBUG?: string;
}

// Create Hono app with type safety
export type WorkerEnvironment = { Bindings: Env; Variables: Variables };
export type WorkerContext = Context<WorkerEnvironment>;

// Hono's non-strict router lets explicitly authorized routes serve both their
// canonical form and a trailing-slash variant. The deny-by-default middleware
// remains authoritative: public trailing-slash variants must still be listed
// explicitly in USER_WORKER_ROOT_PUBLIC_ROUTES before any handler can run.
const app = new Hono<{ Bindings: Env; Variables: Variables }>({ strict: false });
app.use('*', async (c, next) => {
  initializeInfoLogging(c.env as Env);
  await next();
});

const SAFE_HTTP_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const SECURITY_HEADERS: Record<string, string> = {
  'Strict-Transport-Security': 'max-age=31536000; includeSubDomains; preload',
  'Content-Security-Policy':
    "default-src 'self'; media-src 'self' blob: data:; script-src 'self' blob: https://accounts.google.com https://apis.google.com; connect-src 'self' blob: https://console.aglit.ai https://console.aglit.test https://*.aglit.test https://console.aglit.app:* https://*.aglit.app:* https://api.github.com https://accounts.google.com https://oauth2.googleapis.com https://www.googleapis.com https://*.aglit.ai https://*.aglit.app https://*.trycloudflare.com wss://*.aglit.ai wss://*.aglit.test wss://console.aglit.test wss://*.aglit.app wss://console.aglit.app:* wss://*.trycloudflare.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com data:; img-src 'self' data: blob: https://lh3.googleusercontent.com https://lh4.googleusercontent.com https://lh5.googleusercontent.com https://lh6.googleusercontent.com; frame-src 'self' https://accounts.google.com; frame-ancestors 'none'; base-uri 'self'; form-action 'self' https://accounts.google.com; object-src 'none'; upgrade-insecure-requests",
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

const normalizeBatteryPercentage = (value: unknown): number | undefined => {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return undefined;
  }
  return Math.max(0, Math.min(100, Math.round(value)));
};

const normalizeRegisteredDeviceSpecs = (value: unknown): RegisteredDeviceSpecs | undefined => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return undefined;
  }

  const record = value as Record<string, unknown>;
  const rawBattery =
    record.battery && typeof record.battery === 'object' && !Array.isArray(record.battery)
      ? (record.battery as Record<string, unknown>)
      : null;
  const batteryStatus =
    rawBattery?.status === 'unknown' || rawBattery?.status === 'not_supported'
      ? rawBattery.status
      : undefined;
  const batteryPercentage = normalizeBatteryPercentage(rawBattery?.percentage);
  const battery: RegisteredDeviceSpecs['battery'] =
    rawBattery && typeof rawBattery.available === 'boolean'
      ? {
          available: rawBattery.available,
          ...(batteryStatus ? { status: batteryStatus } : {}),
          ...(batteryPercentage !== undefined ? { percentage: batteryPercentage } : {}),
          ...(typeof rawBattery.charging === 'boolean' ? { charging: rawBattery.charging } : {}),
          ...(typeof rawBattery.powerSource === 'string' && rawBattery.powerSource.trim()
            ? { powerSource: rawBattery.powerSource.trim() }
            : {}),
        }
      : undefined;
  const specs: RegisteredDeviceSpecs = {
    ...(typeof record.modelName === 'string' && record.modelName.trim().length > 0
      ? { modelName: record.modelName.trim() }
      : {}),
    ...(typeof record.model === 'string' && record.model.trim().length > 0
      ? { model: record.model.trim() }
      : {}),
    ...(typeof record.hardwareModel === 'string' && record.hardwareModel.trim().length > 0
      ? { hardwareModel: record.hardwareModel.trim() }
      : {}),
    ...(typeof record.productName === 'string' && record.productName.trim().length > 0
      ? { productName: record.productName.trim() }
      : {}),
    ...(typeof record.marketingName === 'string' && record.marketingName.trim().length > 0
      ? { marketingName: record.marketingName.trim() }
      : {}),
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
    ...(typeof record.storageFreeGb === 'number' &&
    Number.isFinite(record.storageFreeGb) &&
    record.storageFreeGb >= 0
      ? { storageFreeGb: Math.round(record.storageFreeGb * 10) / 10 }
      : {}),
    ...(battery ? { battery } : {}),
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

const normalizeRemoteDeviceId = (deviceId: string): string => {
  return deviceId.trim();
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

const extractFirstManagedWorkspaceId = (managedWorkspaces: unknown): string | null => {
  if (!Array.isArray(managedWorkspaces)) {
    return null;
  }
  for (const workspace of managedWorkspaces) {
    if (!workspace || typeof workspace !== 'object') {
      continue;
    }
    const workspaceId = (workspace as { workspaceId?: unknown }).workspaceId;
    if (typeof workspaceId === 'string' && workspaceId.trim().length > 0) {
      return workspaceId.trim();
    }
  }
  return null;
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

  await Promise.all(
    (record ? getEnabledDevices(record) : [])
      .map(device => device.deviceId.trim())
      .filter(Boolean)
      .map(deviceHash => env.SUBDOMAIN_REGISTRY.delete(deviceHash))
  );
  infoLog(`🧹 [UserManagement] Removed legacy demo subdomain mappings for ${user.email}`);
};

type ScopedRemoteDeviceListRow = {
  deviceId: string;
  deviceName: string;
  agentEmailBoxes?: AgentEmailBox[];
  appVersion?: string;
  platform?: RegisteredDevicePlatform;
  specs?: RegisteredDeviceSpecs;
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
  managedWorkspaces?: Array<Record<string, unknown>>;
};

type ScopedRemoteDeviceByDeviceIndexRecord = {
  version?: number;
  deviceId?: string;
  scopedDevices?: ScopedRemoteDeviceListRow[];
  globalDevice?: ScopedRemoteDeviceListRow | null;
  updatedAt?: string;
};

type ScopedRemoteDeviceScopeIndexRecord = {
  version?: number;
  scopeType?: 'company' | 'organization' | 'team';
  scopeId?: string;
  devices?: ScopedRemoteDeviceListRow[];
  updatedAt?: string;
};

type GlobalRemoteDeviceIndexRecord = {
  version?: number;
  devices?: ScopedRemoteDeviceListRow[];
  updatedAt?: string;
};

/**
 * Get all stored devices from a UserTunnelRecord, including legacy single-device state.
 */
const getStoredDevices = (record: UserTunnelRecord): DeviceRegistration[] => {
  if (record.devices && record.devices.length > 0) {
    return record.devices;
  }
  return [];
};

const getEnabledDevices = (record: UserTunnelRecord): DeviceRegistration[] =>
  getStoredDevices(record).filter(d => d.enabled);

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
    ...(Array.isArray(record.managedWorkspaces)
      ? {
          managedWorkspaces: record.managedWorkspaces.filter(
            (workspace): workspace is Record<string, unknown> =>
              Boolean(workspace) && typeof workspace === 'object' && !Array.isArray(workspace)
          ),
        }
      : {}),
  };
};

const GLOBAL_REMOTE_DEVICE_KEY_PREFIX = 'workspace-device:global:device:';
const SCOPED_REMOTE_DEVICE_BY_DEVICE_INDEX_PREFIX = 'workspace-device:index:device:';
const SCOPED_REMOTE_DEVICE_SCOPE_INDEX_PREFIX = 'workspace-device:index:scope:';
const GLOBAL_REMOTE_DEVICE_LIST_INDEX_KEY = 'workspace-device:index:global:devices';
const MANAGED_DEVICE_REGISTRY = normalizeManagedDeviceRegistryEntries(managedDeviceRegistryRaw);
const MANAGED_DEVICE_IDS = new Set(
  MANAGED_DEVICE_REGISTRY.map(device => device.deviceId?.trim().toLowerCase()).filter(Boolean)
);
const REMOTE_DEVICE_HEALTHY_MAX_AGE_MS = 10 * 60 * 1000;
const MANAGED_REMOTE_DEVICE_HEALTHY_MAX_AGE_MS = 2 * 60 * 60 * 1000;

type GeneratedEnterpriseWorkspaceMetadata = {
  workspaceId?: string;
  slug?: string;
  displayName?: string;
  taskIdPrefix?: string;
  companyId?: string;
  companyName?: string;
  companyLogoUrl?: string;
  primaryAssistantAgentId?: string;
  primaryAssistantName?: string;
  primaryAssistantShortDescription?: string;
  primaryAssistantExamplePhrases?: string[];
  remoteAccessAllowedEmailPatterns?: string[];
  runtimeConfig?: Record<string, unknown>;
};

const toNonEmptyMetadataString = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;

const GENERATED_WORKSPACE_METADATA_BY_ID_OR_SLUG = (() => {
  const lookup = new Map<string, GeneratedEnterpriseWorkspaceMetadata>();
  const workspaces = Array.isArray(
    (generatedEnterpriseWorkspaces as { workspaces?: unknown }).workspaces
  )
    ? ((generatedEnterpriseWorkspaces as { workspaces: unknown[] }).workspaces as Array<
        Record<string, unknown>
      >)
    : [];
  for (const workspace of workspaces) {
    const workspaceId = toNonEmptyMetadataString(workspace.workspaceId);
    const slug = toNonEmptyMetadataString(workspace.slug);
    const metadata: GeneratedEnterpriseWorkspaceMetadata = {
      ...(workspaceId ? { workspaceId } : {}),
      ...(slug ? { slug } : {}),
      ...(toNonEmptyMetadataString(workspace.displayName)
        ? { displayName: toNonEmptyMetadataString(workspace.displayName) }
        : {}),
      ...(toNonEmptyMetadataString(workspace.taskIdPrefix)
        ? { taskIdPrefix: toNonEmptyMetadataString(workspace.taskIdPrefix) }
        : {}),
      ...(toNonEmptyMetadataString(workspace.companyId)
        ? { companyId: toNonEmptyMetadataString(workspace.companyId) }
        : {}),
      ...(toNonEmptyMetadataString(workspace.companyName)
        ? { companyName: toNonEmptyMetadataString(workspace.companyName) }
        : {}),
      ...(toNonEmptyMetadataString(workspace.companyLogoUrl)
        ? { companyLogoUrl: toNonEmptyMetadataString(workspace.companyLogoUrl) }
        : {}),
      ...(toNonEmptyMetadataString(workspace.primaryAssistantAgentId)
        ? { primaryAssistantAgentId: toNonEmptyMetadataString(workspace.primaryAssistantAgentId) }
        : {}),
      ...(toNonEmptyMetadataString(workspace.primaryAssistantName)
        ? { primaryAssistantName: toNonEmptyMetadataString(workspace.primaryAssistantName) }
        : {}),
      ...(toNonEmptyMetadataString(workspace.primaryAssistantShortDescription)
        ? {
            primaryAssistantShortDescription: toNonEmptyMetadataString(
              workspace.primaryAssistantShortDescription
            ),
          }
        : {}),
      ...(Array.isArray(workspace.primaryAssistantExamplePhrases)
        ? {
            primaryAssistantExamplePhrases: workspace.primaryAssistantExamplePhrases.filter(
              (phrase): phrase is string => typeof phrase === 'string' && phrase.trim().length > 0
            ),
          }
        : {}),
      ...(workspace.runtimeConfig &&
      typeof workspace.runtimeConfig === 'object' &&
      !Array.isArray(workspace.runtimeConfig)
        ? { runtimeConfig: workspace.runtimeConfig as Record<string, unknown> }
        : {}),
    };
    if (workspaceId) {
      lookup.set(workspaceId, metadata);
    }
    if (slug) {
      lookup.set(slug, metadata);
    }
  }
  return lookup;
})();

const globalRemoteDeviceKey = (deviceId: string): string =>
  `${GLOBAL_REMOTE_DEVICE_KEY_PREFIX}${encodeURIComponent(normalizeRemoteDeviceId(deviceId))}`;

const scopedRemoteDeviceByDeviceIndexKey = (deviceId: string): string =>
  `${SCOPED_REMOTE_DEVICE_BY_DEVICE_INDEX_PREFIX}${encodeURIComponent(
    normalizeRemoteDeviceId(deviceId)
  )}`;

const scopedRemoteDeviceScopeIndexKey = (
  scopeType: 'company' | 'organization' | 'team',
  scopeId: string
): string =>
  `${SCOPED_REMOTE_DEVICE_SCOPE_INDEX_PREFIX}${scopeType}:${encodeURIComponent(scopeId.trim())}:devices`;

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
    | 'managedWorkspaces'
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
  if (!normalizedDeviceId || !normalizedDeviceName) {
    return;
  }

  const row: ScopedRemoteDeviceListRow = {
    deviceId: normalizedDeviceId,
    deviceName: normalizedDeviceName,
    ...(agentEmailBoxes ? { agentEmailBoxes } : {}),
    ...(typeof device.appVersion === 'string' && device.appVersion.trim().length > 0
      ? { appVersion: device.appVersion.trim() }
      : {}),
    ...(platform ? { platform } : {}),
    ...(specs ? { specs } : {}),
    ...(Array.isArray(device.managedWorkspaces) && device.managedWorkspaces.length > 0
      ? { managedWorkspaces: device.managedWorkspaces }
      : {}),
    enabled: device.enabled ?? true,
    registeredAt: device.registeredAt,
    lastSeen: device.lastSeen,
    lastUpdated: device.lastUpdated,
    ownerUserId: authenticatedUser.id,
    ownerEmail: authenticatedUser.email.trim().toLowerCase(),
  };
  await env.SCOPED_REMOTE_DEVICES.put(
    globalRemoteDeviceKey(normalizedDeviceId),
    JSON.stringify(row)
  );
  await upsertGlobalRemoteDeviceIndexes(env, row);
};

const assertGlobalRemoteDeviceOwnershipAvailable = async (
  env: Env,
  authenticatedUser: AuthenticatedContextUser,
  deviceId: string
): Promise<{ ok: true } | { ok: false; status: 409; message: string }> => {
  if (!env.SCOPED_REMOTE_DEVICES) {
    return { ok: true };
  }

  const raw = await env.SCOPED_REMOTE_DEVICES.get(globalRemoteDeviceKey(deviceId), {
    type: 'text',
    cacheTtlBypass: true,
  } as any);
  if (!raw) {
    return { ok: true };
  }

  let existing: ScopedRemoteDeviceListRow | null = null;
  try {
    existing = JSON.parse(raw) as ScopedRemoteDeviceListRow;
  } catch {
    return { ok: true };
  }

  const existingOwnerUserId =
    typeof existing.ownerUserId === 'string' ? existing.ownerUserId.trim() : '';
  const existingOwnerEmail =
    typeof existing.ownerEmail === 'string' ? existing.ownerEmail.trim().toLowerCase() : '';
  const authenticatedEmail = authenticatedUser.email.trim().toLowerCase();
  const sameOwner =
    (existingOwnerUserId && existingOwnerUserId === authenticatedUser.id) ||
    (existingOwnerEmail && existingOwnerEmail === authenticatedEmail);

  if (sameOwner) {
    return { ok: true };
  }

  return {
    ok: false,
    status: 409,
    message: 'A remote access device with this deviceId is already registered to another user',
  };
};

const getDeviceSortTimestamp = (device: {
  lastSeen?: string;
  lastUpdated?: string;
  registeredAt?: string;
}): number => {
  const timestamp = Date.parse(device.lastSeen || device.lastUpdated || device.registeredAt || '');
  return Number.isFinite(timestamp) ? timestamp : 0;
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
  const timestamp = getDeviceSortTimestamp(device ?? {});
  const maxAgeMs =
    device?.managedByRegistry === true
      ? MANAGED_REMOTE_DEVICE_HEALTHY_MAX_AGE_MS
      : REMOTE_DEVICE_HEALTHY_MAX_AGE_MS;
  return timestamp > 0 && now - timestamp <= maxAgeMs;
};

// Apple mobile bundle ID - must match app.json and Info.plist
// Loaded from env (APPLE_BUNDLE_ID in worker env), falls back to production value
const getAppleMobileBundleId = (env: Env): string => env.APPLE_BUNDLE_ID || 'ai.aglit.mobile';

const requiresSandboxInDevelopment = (env: Env): boolean =>
  env.ENVIRONMENT === 'development' && env.APNS_USE_SANDBOX !== 'true';

// ======================================================================// PUSH NOTIFICATION HELPERS
// ======================================================================
// KV key prefixes for push device storage
const PUSH_DEVICE_PREFIX = 'push-device:'; // {userId}:{deviceId} -> RegisteredPushDevice
const PUSH_USER_DEVICES_PREFIX = 'push-user-devices:'; // {userId} -> string[] (device IDs)
const PUSH_TOKEN_TO_DEVICE_PREFIX = 'push-token:'; // {tokenHash} -> {userId}:{deviceId}
const AGLIT_COMPANY_DIRECTORY_PREFIX = 'aglit-company:';
const COMPANY_MEMBERSHIP_USER_INDEX_PREFIX = 'company-membership-index:user:';
const DEFAULT_COMPANY_SCOPE_ID = 'Default';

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

type ModelDemoAccountAllowlistRecord = {
  email: string;
  company?: {
    id?: string;
    name?: string;
  };
  tier?: 'demo' | 'business';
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

type CompanyMembershipUserIndexRecord = {
  version?: number;
  userId?: string;
  memberships?: CompanyMembershipScopeRecord[];
  updatedAt?: string;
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
    'interruption-level'?: 'active' | 'time-sensitive';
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
  // A private push may carry a blank outer body while its service extension
  // decrypts the real text. Keep the APNs fallback useful if that extension
  // cannot run; never substitute the sensitive text here.
  const fallbackBody = payload.body.trim() ? payload.body : 'Open Aglit to view this notification.';
  return {
    aps: {
      alert: {
        title: payload.title,
        body: fallbackBody,
      },
      sound: 'default',
      'mutable-content': 1,
      ...(payload.type === 'task_clarification_required'
        ? { 'interruption-level': 'time-sensitive' as const }
        : {}),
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
  apnsPayload: APNsPayload,
  apnsEnvironment?: APNsEnvironment | null
): Promise<{ success: boolean; apnsId?: string; error?: string; statusCode?: number }> {
  const useSandbox = apnsEnvironment
    ? apnsEnvironment === 'development'
    : env.APNS_USE_SANDBOX === 'true';
  if (requiresSandboxInDevelopment(env) && !useSandbox) {
    return {
      success: false,
      error: 'APNS sandbox must be enabled in development',
      statusCode: 503,
    };
  }

  const host = useSandbox ? 'api.sandbox.push.apple.com' : 'api.push.apple.com';
  const url = `https://${host}/3/device/${deviceToken}`;

  try {
    const jwt = await getCachedAPNsProviderToken(env, () => generateAPNsJWT(env));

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

const resolveWebPushPublicKey = (env: Env): string | null => {
  const publicKey = env.WEB_PUSH_VAPID_PUBLIC_KEY?.trim();
  const privateKey = env.WEB_PUSH_VAPID_PRIVATE_KEY?.trim();
  if (!publicKey || !privateKey) {
    return null;
  }
  return publicKey;
};

async function generateWebPushVapidJwt(env: Env, endpoint: string): Promise<string | null> {
  const privateKeyPem = env.WEB_PUSH_VAPID_PRIVATE_KEY?.trim();
  if (!privateKeyPem) {
    return null;
  }

  const aud = new URL(endpoint).origin;
  const subject = env.WEB_PUSH_VAPID_SUBJECT?.trim() || 'mailto:support@aglit.ai';
  const header = { typ: 'JWT', alg: 'ES256' };
  const payload = {
    aud,
    exp: Math.floor(Date.now() / 1000) + 12 * 60 * 60,
    sub: subject,
  };
  const signatureInput = `${base64urlEncode(JSON.stringify(header))}.${base64urlEncode(
    JSON.stringify(payload)
  )}`;
  const privateKey = await importAPNsKey(privateKeyPem);
  const signature = await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    privateKey,
    new TextEncoder().encode(signatureInput)
  );
  return `${signatureInput}.${base64urlEncode(new Uint8Array(signature))}`;
}

const base64UrlToBytes = (value: string): Uint8Array => {
  const normalized = value.replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, '=');
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
};

const concatBytes = (...parts: Uint8Array[]): Uint8Array => {
  const totalLength = parts.reduce((sum, part) => sum + part.byteLength, 0);
  const output = new Uint8Array(totalLength);
  let offset = 0;
  for (const part of parts) {
    output.set(part, offset);
    offset += part.byteLength;
  }
  return output;
};

const toArrayBuffer = (bytes: Uint8Array): ArrayBuffer =>
  bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;

const hmacSha256 = async (keyBytes: Uint8Array, data: Uint8Array): Promise<Uint8Array> => {
  const key = await crypto.subtle.importKey(
    'raw',
    toArrayBuffer(keyBytes),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  return new Uint8Array(await crypto.subtle.sign('HMAC', key, toArrayBuffer(data)));
};

const hkdfExpand = async (
  pseudoRandomKey: Uint8Array,
  info: string | Uint8Array,
  length: number
): Promise<Uint8Array> => {
  const infoBytes = typeof info === 'string' ? new TextEncoder().encode(info) : info;
  const block = await hmacSha256(pseudoRandomKey, concatBytes(infoBytes, new Uint8Array([1])));
  return block.slice(0, length);
};

async function encryptWebPushPayload(
  payload: PushNotificationPayload,
  webPushKeys: { p256dh: string; auth: string }
): Promise<Uint8Array> {
  const receiverPublicKeyBytes = base64UrlToBytes(webPushKeys.p256dh);
  const authSecret = base64UrlToBytes(webPushKeys.auth);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const senderKeys = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, [
    'deriveBits',
  ]);
  const senderPublicKeyBytes = new Uint8Array(
    await crypto.subtle.exportKey('raw', senderKeys.publicKey)
  );
  const receiverPublicKey = await crypto.subtle.importKey(
    'raw',
    toArrayBuffer(receiverPublicKeyBytes),
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    []
  );
  const sharedSecret = new Uint8Array(
    await crypto.subtle.deriveBits(
      { name: 'ECDH', public: receiverPublicKey },
      senderKeys.privateKey,
      256
    )
  );
  const authPrk = await hmacSha256(authSecret, sharedSecret);
  const keyInfo = concatBytes(
    new TextEncoder().encode('WebPush: info\0'),
    receiverPublicKeyBytes,
    senderPublicKeyBytes
  );
  const ikm = await hkdfExpand(authPrk, keyInfo, 32);
  const prk = await hmacSha256(salt, ikm);
  const contentEncryptionKey = await hkdfExpand(prk, 'Content-Encoding: aes128gcm\0', 16);
  const nonce = await hkdfExpand(prk, 'Content-Encoding: nonce\0', 12);
  const aesKey = await crypto.subtle.importKey(
    'raw',
    toArrayBuffer(contentEncryptionKey),
    'AES-GCM',
    false,
    ['encrypt']
  );
  const payloadBytes = new TextEncoder().encode(JSON.stringify(payload));
  const plaintext = concatBytes(payloadBytes, new Uint8Array([2]));
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv: toArrayBuffer(nonce) },
      aesKey,
      toArrayBuffer(plaintext)
    )
  );
  const recordSize = new Uint8Array([0, 0, 16, 0]);
  const keyIdLength = new Uint8Array([senderPublicKeyBytes.byteLength]);
  return concatBytes(salt, recordSize, keyIdLength, senderPublicKeyBytes, ciphertext);
}

async function sendWebPushNotification(
  env: Env,
  endpoint: string,
  payload?: PushNotificationPayload,
  webPushKeys?: { p256dh: string; auth: string } | null
): Promise<{ success: boolean; error?: string; statusCode?: number }> {
  const publicKey = resolveWebPushPublicKey(env);
  if (!publicKey) {
    return { success: false, error: 'Web Push not configured on server' };
  }

  let jwt: string | null = null;
  try {
    jwt = await generateWebPushVapidJwt(env, endpoint);
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to sign Web Push request',
    };
  }
  if (!jwt) {
    return { success: false, error: 'Web Push VAPID private key missing' };
  }

  let body: ArrayBuffer | undefined;
  const headers: Record<string, string> = {
    TTL: '2419200',
    Urgency: 'normal',
    Authorization: `vapid t=${jwt}, k=${publicKey}`,
  };
  if (payload && webPushKeys?.p256dh && webPushKeys.auth) {
    try {
      body = toArrayBuffer(await encryptWebPushPayload(payload, webPushKeys));
      headers['Content-Encoding'] = 'aes128gcm';
      headers['Content-Type'] = 'application/octet-stream';
    } catch (error) {
      console.warn('⚠️ [Push] Failed to encrypt Web Push payload, sending trigger only:', error);
    }
  }

  const response = await fetch(endpoint, {
    method: 'POST',
    headers,
    body,
  });

  if (response.ok || response.status === 201 || response.status === 202) {
    return { success: true, statusCode: response.status };
  }

  let errorMessage = `Web Push returned ${response.status}`;
  try {
    const errorText = await response.text();
    if (errorText.trim()) {
      errorMessage = `${errorMessage}: ${errorText.slice(0, 300)}`;
    }
  } catch {
    // Ignore body read errors.
  }
  return { success: false, error: errorMessage, statusCode: response.status };
}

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
const PUBLIC_API_REMOTE_AUTH_SESSION_HEADER = 'x-aglit-public-chat-session';

const normalizeCompanyName = (value: string | null | undefined): string | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const normalized = value.trim().replace(/\s+/g, ' ');
  return normalized.length > 0 ? normalized : null;
};

const getCompanyDirectoryKey = (companyDomain: string): string =>
  `${AGLIT_COMPANY_DIRECTORY_PREFIX}${companyDomain}`;

const resolveModelDemoAccountCompany = async (
  env: Env,
  email: string
): Promise<{ companyId: string; companyName: string } | null> => {
  const normalizedEmail = normalizeEmailAddress(email);
  if (!normalizedEmail || !env.MODEL_COMPANY_ALLOWLIST) {
    return null;
  }
  const record = await env.MODEL_COMPANY_ALLOWLIST.get<ModelDemoAccountAllowlistRecord>(
    `demo-account:${normalizedEmail}`,
    { type: 'json' }
  );
  const companyId = normalizeCompanyDomain(record?.company?.id);
  if (!companyId) {
    return null;
  }
  return {
    companyId,
    companyName: normalizeCompanyName(record?.company?.name) || companyId,
  };
};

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

const listCompanyMembershipsForUser = async (
  env: Env,
  userId: string
): Promise<CompanyMembershipScopeRecord[]> => {
  const normalizedUserId = typeof userId === 'string' ? userId.trim() : '';
  if (!normalizedUserId) {
    return [];
  }

  const indexedRaw = await env.USER_REGISTRY.get(
    `${COMPANY_MEMBERSHIP_USER_INDEX_PREFIX}${encodeURIComponent(normalizedUserId)}`
  );
  if (indexedRaw) {
    try {
      const parsed = JSON.parse(indexedRaw) as CompanyMembershipUserIndexRecord;
      if (Array.isArray(parsed.memberships)) {
        return parsed.memberships.filter(
          membership =>
            typeof membership.scopeType === 'string' &&
            typeof membership.scopeId === 'string' &&
            typeof membership.companyId === 'string'
        );
      }
    } catch {
      return [];
    }
  }
  return [];
};

const withImplicitCompanyMembership = async (
  env: Env,
  authenticatedUser: AuthenticatedContextUser,
  memberships: CompanyMembershipScopeRecord[]
): Promise<CompanyMembershipScopeRecord[]> => {
  // Keep the empty-account review identity out of domain-wide shared device access.
  if (authenticatedUser.email?.trim().toLowerCase() === NO_DEVICE_REVIEW_LOGIN_EMAIL) {
    return memberships;
  }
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

const parseIndexedScopedDeviceRows = (value: unknown): ScopedRemoteDeviceListRow[] | null => {
  if (!value || typeof value !== 'object') {
    return null;
  }
  const devices = (value as { devices?: unknown }).devices;
  if (!Array.isArray(devices)) {
    return null;
  }
  return devices
    .map(device => normalizeScopedRemoteDeviceListRow(device))
    .filter((device): device is ScopedRemoteDeviceListRow => Boolean(device));
};

const loadIndexedScopedDevicesByDeviceId = async (
  env: Env,
  deviceId: string
): Promise<ScopedRemoteDeviceListRow[] | null> => {
  if (!env.SCOPED_REMOTE_DEVICES) {
    return null;
  }
  const raw = await env.SCOPED_REMOTE_DEVICES.get(scopedRemoteDeviceByDeviceIndexKey(deviceId));
  if (!raw) {
    return null;
  }
  try {
    const parsed = JSON.parse(raw) as ScopedRemoteDeviceByDeviceIndexRecord;
    return Array.isArray(parsed.scopedDevices)
      ? parsed.scopedDevices
          .map(device => normalizeScopedRemoteDeviceListRow(device))
          .filter((device): device is ScopedRemoteDeviceListRow => Boolean(device))
      : [];
  } catch {
    return null;
  }
};

const loadIndexedScopeDevices = async (
  env: Env,
  scopeType: 'company' | 'organization' | 'team',
  scopeId: string
): Promise<ScopedRemoteDeviceListRow[] | null> => {
  if (!env.SCOPED_REMOTE_DEVICES) {
    return null;
  }
  const raw = await env.SCOPED_REMOTE_DEVICES.get(
    scopedRemoteDeviceScopeIndexKey(scopeType, scopeId)
  );
  if (!raw) {
    return null;
  }
  try {
    return parseIndexedScopedDeviceRows(JSON.parse(raw));
  } catch {
    return null;
  }
};

const loadGlobalRemoteDeviceByDeviceId = async (
  env: Env,
  deviceId: string
): Promise<ScopedRemoteDeviceListRow | null> => {
  if (!env.SCOPED_REMOTE_DEVICES) {
    return null;
  }
  const normalizedDeviceId = deviceId.trim();
  if (!normalizedDeviceId) {
    return null;
  }
  const raw = await env.SCOPED_REMOTE_DEVICES.get(globalRemoteDeviceKey(normalizedDeviceId), {
    type: 'text',
    cacheTtlBypass: true,
  } as any);
  if (!raw) {
    return null;
  }
  try {
    return normalizeScopedRemoteDeviceListRow(
      JSON.parse(raw),
      globalRemoteDeviceKey(normalizedDeviceId)
    );
  } catch {
    return null;
  }
};

const sameScopedDeviceIndexEntry = (
  device: ScopedRemoteDeviceListRow,
  scopeType: 'company' | 'organization' | 'team',
  scopeId: string,
  deviceId: string
): boolean =>
  device.deviceId === deviceId && device.scopeType === scopeType && device.scopeId === scopeId;

const upsertScopedRemoteDeviceIndexes = async (
  env: Env,
  row: ScopedRemoteDeviceListRow
): Promise<void> => {
  if (!env.SCOPED_REMOTE_DEVICES || !row.deviceId || !row.scopeType || !row.scopeId) {
    return;
  }
  const now = new Date().toISOString();
  const deviceIndexKey = scopedRemoteDeviceByDeviceIndexKey(row.deviceId);
  const rawDeviceIndex = await env.SCOPED_REMOTE_DEVICES.get(deviceIndexKey);
  let deviceIndex: ScopedRemoteDeviceByDeviceIndexRecord = {};
  if (rawDeviceIndex) {
    try {
      deviceIndex = JSON.parse(rawDeviceIndex) as ScopedRemoteDeviceByDeviceIndexRecord;
    } catch {
      deviceIndex = {};
    }
  }
  const scopeType = row.scopeType;
  const scopeId = row.scopeId;
  const scopedDevices = (deviceIndex.scopedDevices ?? []).filter(
    device => !sameScopedDeviceIndexEntry(device, scopeType, scopeId, row.deviceId)
  );
  scopedDevices.push(row);
  await env.SCOPED_REMOTE_DEVICES.put(
    deviceIndexKey,
    JSON.stringify({
      version: 1,
      deviceId: row.deviceId,
      scopedDevices,
      ...(deviceIndex.globalDevice ? { globalDevice: deviceIndex.globalDevice } : {}),
      updatedAt: now,
    })
  );

  const scopeIndexKey = scopedRemoteDeviceScopeIndexKey(scopeType, scopeId);
  const rawScopeIndex = await env.SCOPED_REMOTE_DEVICES.get(scopeIndexKey);
  let scopeIndex: ScopedRemoteDeviceScopeIndexRecord = {};
  if (rawScopeIndex) {
    try {
      scopeIndex = JSON.parse(rawScopeIndex) as ScopedRemoteDeviceScopeIndexRecord;
    } catch {
      scopeIndex = {};
    }
  }
  const scopeDevices = (scopeIndex.devices ?? []).filter(
    device => device.deviceId !== row.deviceId
  );
  scopeDevices.push(row);
  await env.SCOPED_REMOTE_DEVICES.put(
    scopeIndexKey,
    JSON.stringify({
      version: 1,
      scopeType,
      scopeId,
      devices: scopeDevices,
      updatedAt: now,
    })
  );
};

const deleteScopedRemoteDeviceIndexes = async (
  env: Env,
  scopeType: 'company' | 'organization' | 'team',
  scopeId: string,
  deviceId: string
): Promise<void> => {
  if (!env.SCOPED_REMOTE_DEVICES) {
    return;
  }
  const deviceIndexKey = scopedRemoteDeviceByDeviceIndexKey(deviceId);
  const rawDeviceIndex = await env.SCOPED_REMOTE_DEVICES.get(deviceIndexKey);
  if (rawDeviceIndex) {
    try {
      const deviceIndex = JSON.parse(rawDeviceIndex) as ScopedRemoteDeviceByDeviceIndexRecord;
      await env.SCOPED_REMOTE_DEVICES.put(
        deviceIndexKey,
        JSON.stringify({
          version: 1,
          deviceId,
          scopedDevices: (deviceIndex.scopedDevices ?? []).filter(
            device => !sameScopedDeviceIndexEntry(device, scopeType, scopeId, deviceId)
          ),
          ...(deviceIndex.globalDevice ? { globalDevice: deviceIndex.globalDevice } : {}),
          updatedAt: new Date().toISOString(),
        })
      );
    } catch {
      // Keep deletion best-effort; the direct record delete remains authoritative.
    }
  }

  const scopeIndexKey = scopedRemoteDeviceScopeIndexKey(scopeType, scopeId);
  const rawScopeIndex = await env.SCOPED_REMOTE_DEVICES.get(scopeIndexKey);
  if (rawScopeIndex) {
    try {
      const scopeIndex = JSON.parse(rawScopeIndex) as ScopedRemoteDeviceScopeIndexRecord;
      await env.SCOPED_REMOTE_DEVICES.put(
        scopeIndexKey,
        JSON.stringify({
          version: 1,
          scopeType,
          scopeId,
          devices: (scopeIndex.devices ?? []).filter(device => device.deviceId !== deviceId),
          updatedAt: new Date().toISOString(),
        })
      );
    } catch {
      // Keep deletion best-effort; the direct record delete remains authoritative.
    }
  }
};

const upsertGlobalRemoteDeviceIndexes = async (
  env: Env,
  row: ScopedRemoteDeviceListRow
): Promise<void> => {
  if (!env.SCOPED_REMOTE_DEVICES || !row.deviceId) {
    return;
  }
  const now = new Date().toISOString();
  const deviceIndexKey = scopedRemoteDeviceByDeviceIndexKey(row.deviceId);
  const rawDeviceIndex = await env.SCOPED_REMOTE_DEVICES.get(deviceIndexKey);
  let deviceIndex: ScopedRemoteDeviceByDeviceIndexRecord = {};
  if (rawDeviceIndex) {
    try {
      deviceIndex = JSON.parse(rawDeviceIndex) as ScopedRemoteDeviceByDeviceIndexRecord;
    } catch {
      deviceIndex = {};
    }
  }
  await env.SCOPED_REMOTE_DEVICES.put(
    deviceIndexKey,
    JSON.stringify({
      version: 1,
      deviceId: row.deviceId,
      scopedDevices: deviceIndex.scopedDevices ?? [],
      globalDevice: row,
      updatedAt: now,
    })
  );

  const rawGlobalIndex = await env.SCOPED_REMOTE_DEVICES.get(GLOBAL_REMOTE_DEVICE_LIST_INDEX_KEY);
  let globalIndex: GlobalRemoteDeviceIndexRecord = {};
  if (rawGlobalIndex) {
    try {
      globalIndex = JSON.parse(rawGlobalIndex) as GlobalRemoteDeviceIndexRecord;
    } catch {
      globalIndex = {};
    }
  }
  const devices = (globalIndex.devices ?? []).filter(device => device.deviceId !== row.deviceId);
  devices.push(row);
  await env.SCOPED_REMOTE_DEVICES.put(
    GLOBAL_REMOTE_DEVICE_LIST_INDEX_KEY,
    JSON.stringify({ version: 1, devices, updatedAt: now })
  );
};

const deleteGlobalRemoteDeviceIndexes = async (env: Env, deviceId: string): Promise<void> => {
  if (!env.SCOPED_REMOTE_DEVICES) {
    return;
  }
  const now = new Date().toISOString();
  const deviceIndexKey = scopedRemoteDeviceByDeviceIndexKey(deviceId);
  const rawDeviceIndex = await env.SCOPED_REMOTE_DEVICES.get(deviceIndexKey);
  if (rawDeviceIndex) {
    try {
      const deviceIndex = JSON.parse(rawDeviceIndex) as ScopedRemoteDeviceByDeviceIndexRecord;
      await env.SCOPED_REMOTE_DEVICES.put(
        deviceIndexKey,
        JSON.stringify({
          version: 1,
          deviceId,
          scopedDevices: deviceIndex.scopedDevices ?? [],
          updatedAt: now,
        })
      );
    } catch {
      // Keep deletion best-effort; the direct record delete remains authoritative.
    }
  }
  const rawGlobalIndex = await env.SCOPED_REMOTE_DEVICES.get(GLOBAL_REMOTE_DEVICE_LIST_INDEX_KEY);
  if (rawGlobalIndex) {
    try {
      const globalIndex = JSON.parse(rawGlobalIndex) as GlobalRemoteDeviceIndexRecord;
      await env.SCOPED_REMOTE_DEVICES.put(
        GLOBAL_REMOTE_DEVICE_LIST_INDEX_KEY,
        JSON.stringify({
          version: 1,
          devices: (globalIndex.devices ?? []).filter(device => device.deviceId !== deviceId),
          updatedAt: now,
        })
      );
    } catch {
      // Keep deletion best-effort; the direct record delete remains authoritative.
    }
  }
};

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

const listScopedSharedDevicesForMemberships = async (
  env: Env,
  memberships: CompanyMembershipScopeRecord[]
): Promise<ScopedRemoteDeviceListRow[]> => {
  if (!env.SCOPED_REMOTE_DEVICES) {
    return [];
  }

  const prefixes = buildScopedRemoteDeviceScopePrefixes(memberships);
  const seenDevices = new Set<string>();
  const rows: ScopedRemoteDeviceListRow[] = [];

  for (const prefix of prefixes) {
    const scopeMatch = /^workspace-device:scope:(company|organization|team):([^:]+):$/.exec(prefix);
    if (scopeMatch) {
      const indexedRows = await loadIndexedScopeDevices(
        env,
        scopeMatch[1] as 'company' | 'organization' | 'team',
        scopeMatch[2]
      );
      if (indexedRows) {
        for (const row of indexedRows) {
          if (row.enabled === false) {
            continue;
          }
          const dedupeKey = `${row.scopeType ?? ''}:${row.scopeId ?? ''}:${row.deviceId}`;
          if (seenDevices.has(dedupeKey)) {
            continue;
          }
          seenDevices.add(dedupeKey);
          rows.push(row);
        }
        continue;
      }
    }
  }

  return rows.sort((left, right) => getDeviceSortTimestamp(right) - getDeviceSortTimestamp(left));
};

const listManagedRegistryDevicesForUser = async (
  env: import('./team-access-state').TeamAccessEnv,
  authenticatedUser: AuthenticatedContextUser | undefined
): Promise<
  Array<{
    deviceId: string;
    deviceName: string;
    platform?: RegisteredDevicePlatform;
    specs?: RegisteredDeviceSpecs;
    enabled: boolean;
    shared: boolean;
    registrationType: 'personal' | 'shared' | 'managed';
    scopeType?: 'company' | 'organization' | 'team';
    scopeId?: string;
    companyId?: string;
    organizationId?: string;
    teamId?: string;
    tags?: string[];
    registeredAt?: string;
    lastUpdated?: string;
    lastSeen?: string;
    isHealthy?: boolean;
    managedWorkspaces?: Array<Record<string, unknown>>;
  }>
> => {
  const normalizedUserId = authenticatedUser?.id?.trim() || '';
  const normalizedEmail = authenticatedUser?.email?.trim().toLowerCase() || '';
  if (!normalizedUserId && !normalizedEmail) {
    return [];
  }

  const allowedIds = await authorizedManagedDeviceIds(
    env, MANAGED_DEVICE_REGISTRY.flatMap(device => device.deviceId ? [device.deviceId] : []), normalizedEmail
  );
  return MANAGED_DEVICE_REGISTRY.flatMap(device => {
    const deviceId = typeof device.deviceId === 'string' ? device.deviceId.trim() : '';
    if (!deviceId) {
      return [];
    }
    const registryTags = Array.isArray((device as { tags?: unknown }).tags)
      ? ((device as { tags?: unknown[] }).tags ?? [])
          .filter((tag): tag is string => typeof tag === 'string')
          .map(tag => tag.trim().toLowerCase())
      : [];
    if (!allowedIds.has(deviceId)) {
      return [];
    }

    const ownerUserId = device.remoteAccess?.ownerUserId?.trim() || '';
    const ownerEmail = device.remoteAccess?.ownerEmail?.trim().toLowerCase() || '';
    const registeredByUserId = device.remoteAccess?.registeredByUserId?.trim() || '';
    const registeredByEmail = device.remoteAccess?.registeredByEmail?.trim().toLowerCase() || '';
    const matchesUser =
      (normalizedUserId &&
        (ownerUserId === normalizedUserId || registeredByUserId === normalizedUserId)) ||
      (normalizedEmail &&
        (ownerEmail === normalizedEmail || registeredByEmail === normalizedEmail));
    const agentEmailBoxes = buildManagedDeviceAgentEmailBoxes(device);

    return [
      {
        deviceId,
        deviceName: device.deviceName,
        ...(agentEmailBoxes ? { agentEmailBoxes } : {}),
        ...(device.platform ? { platform: device.platform } : {}),
        ...(device.remoteAccess?.scopeType ? { scopeType: device.remoteAccess.scopeType } : {}),
        ...(device.remoteAccess?.scopeId ? { scopeId: device.remoteAccess.scopeId } : {}),
        ...(device.remoteAccess?.companyId ? { companyId: device.remoteAccess.companyId } : {}),
        ...(device.remoteAccess?.organizationId
          ? { organizationId: device.remoteAccess.organizationId }
          : {}),
        ...(device.remoteAccess?.teamId ? { teamId: device.remoteAccess.teamId } : {}),
        ...(normalizeRegisteredDeviceSpecs(device.specs)
          ? { specs: normalizeRegisteredDeviceSpecs(device.specs) }
          : {}),
        tags: [
          'device:managed',
          ...(device.remoteAccess?.scopeType ? [`scope:${device.remoteAccess.scopeType}`] : []),
          ...(device.remoteAccess?.scopeId ? [`scope-id:${device.remoteAccess.scopeId}`] : []),
          ...registryTags,
        ],
        enabled: true,
        shared: !matchesUser,
        registrationType: 'managed',
        ...(Array.isArray(device.workspaces) && device.workspaces.length > 0
          ? {
              managedWorkspaces: device.workspaces.map(workspace => {
                const workspaceRecord = workspace as Record<string, unknown>;
                const generatedWorkspace =
                  (typeof workspaceRecord.workspaceId === 'string'
                    ? GENERATED_WORKSPACE_METADATA_BY_ID_OR_SLUG.get(workspaceRecord.workspaceId)
                    : undefined) ??
                  (typeof workspaceRecord.slug === 'string'
                    ? GENERATED_WORKSPACE_METADATA_BY_ID_OR_SLUG.get(workspaceRecord.slug)
                    : undefined);
                const mergedWorkspaceRecord = {
                  ...(generatedWorkspace ?? {}),
                  ...workspaceRecord,
                };
                return {
                  ...(typeof mergedWorkspaceRecord.slug === 'string'
                    ? { slug: mergedWorkspaceRecord.slug }
                    : {}),
                  ...(typeof mergedWorkspaceRecord.workspaceId === 'string'
                    ? { workspaceId: mergedWorkspaceRecord.workspaceId }
                    : {}),
                  ...(typeof mergedWorkspaceRecord.taskIdPrefix === 'string'
                    ? { taskIdPrefix: mergedWorkspaceRecord.taskIdPrefix }
                    : {}),
                  ...(typeof mergedWorkspaceRecord.companyId === 'string'
                    ? { companyId: mergedWorkspaceRecord.companyId }
                    : {}),
                  ...(typeof mergedWorkspaceRecord.companyName === 'string'
                    ? { companyName: mergedWorkspaceRecord.companyName }
                    : {}),
                  ...(typeof mergedWorkspaceRecord.companyLogoUrl === 'string'
                    ? { companyLogoUrl: mergedWorkspaceRecord.companyLogoUrl }
                    : {}),
                  ...(mergedWorkspaceRecord.runtimeConfig &&
                  typeof mergedWorkspaceRecord.runtimeConfig === 'object' &&
                  !Array.isArray(mergedWorkspaceRecord.runtimeConfig)
                    ? { runtimeConfig: mergedWorkspaceRecord.runtimeConfig }
                    : {}),
                  ...(typeof mergedWorkspaceRecord.primaryAssistantAgentId === 'string'
                    ? { primaryAssistantAgentId: mergedWorkspaceRecord.primaryAssistantAgentId }
                    : {}),
                  primaryAssistantName: getManagedDeviceAgentName(device),
                  ...(typeof mergedWorkspaceRecord.primaryAssistantShortDescription === 'string'
                    ? {
                        primaryAssistantShortDescription:
                          mergedWorkspaceRecord.primaryAssistantShortDescription,
                      }
                    : {}),
                  ...(Array.isArray(mergedWorkspaceRecord.primaryAssistantExamplePhrases)
                    ? {
                        primaryAssistantExamplePhrases:
                          mergedWorkspaceRecord.primaryAssistantExamplePhrases,
                      }
                    : {}),
                  ...employeeProfileForWorkspace(
                    deviceId,
                    String(mergedWorkspaceRecord.workspaceId ?? '')
                  ),
                  ...(Array.isArray(mergedWorkspaceRecord.remoteAccessAllowedEmailPatterns)
                    ? {
                        remoteAccessAllowedEmailPatterns:
                          mergedWorkspaceRecord.remoteAccessAllowedEmailPatterns,
                      }
                    : {}),
                };
              }),
            }
          : {}),
      },
    ];
  });
};

const HIDDEN_HOST_TRANSPORT_DEVICE_IDS = new Set(
  MANAGED_DEVICE_REGISTRY.flatMap(device => {
    const deviceId = typeof device.deviceId === 'string' ? device.deviceId.trim() : '';
    const tags = Array.isArray((device as { tags?: unknown }).tags)
      ? ((device as { tags?: unknown[] }).tags ?? [])
          .filter((tag): tag is string => typeof tag === 'string')
          .map(tag => tag.trim().toLowerCase())
      : [];
    return deviceId &&
      (device as { runtimeTarget?: unknown }).runtimeTarget === 'host' &&
      tags.includes('lucas-host')
      ? [deviceId]
      : [];
  })
);

const isHiddenHostTransportDeviceId = (deviceId: string | null | undefined): boolean =>
  typeof deviceId === 'string' && HIDDEN_HOST_TRANSPORT_DEVICE_IDS.has(deviceId.trim());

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
    return null;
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
    return null;
  }

  return null;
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
    return null;
  }

  const indexedRows = await loadIndexedScopedDevicesByDeviceId(env, normalizedDeviceId);
  if (indexedRows) {
    return (
      indexedRows
        .filter(row => row.enabled !== false)
        .sort((left, right) => getDeviceSortTimestamp(right) - getDeviceSortTimestamp(left))[0] ??
      null
    );
  }
  return null;
};

void loadScopedSharedDeviceForUser;
void loadCompanyScopedSharedDeviceForEmailDomain;
void loadScopedSharedDeviceByDeviceId;

const scopedRemoteDeviceKey = (
  scopeType: 'company' | 'organization' | 'team',
  scopeId: string,
  deviceId: string
): string => `${scopedRemoteDeviceScopePrefix(scopeType, scopeId)}device:${deviceId}`;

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
    await deleteScopedRemoteDeviceIndexes(
      env,
      params.scope.scopeType,
      params.scope.scopeId,
      normalizedDeviceId
    );
    infoLog(
      `🧹 [UserManagement] Removed scoped ${params.scope.scopeType} device ${normalizedDeviceId} from ${params.scope.scopeId}`
    );
    return;
  }

  const row: ScopedRemoteDeviceListRow = {
    deviceId: normalizedDeviceId,
    deviceName: params.device.deviceName,
    ...(agentEmailBoxes ? { agentEmailBoxes } : {}),
    ...(typeof params.device.appVersion === 'string' && params.device.appVersion.trim().length > 0
      ? { appVersion: params.device.appVersion.trim() }
      : {}),
    ...(platform ? { platform } : {}),
    ...(specs ? { specs } : {}),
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
  };
  await env.SCOPED_REMOTE_DEVICES.put(key, JSON.stringify(row));
  await upsertScopedRemoteDeviceIndexes(env, row);
  infoLog(
    `🛰️ [UserManagement] Synced scoped ${params.scope.scopeType} device ${normalizedDeviceId} into ${params.scope.scopeId}`
  );
};

void upsertScopedRemoteDevice;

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
  await deleteScopedRemoteDeviceIndexes(env, scope.scopeType, scope.scopeId, normalizedDeviceId);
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

  await Promise.all(
    Array.from(deviceIds.values()).map(deviceId =>
      deleteScopedRemoteDeviceForUser(env, authenticatedUser, deviceId)
    )
  );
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

// Note: CORS is handled by the main public-api-worker.ts
// No need to add CORS middleware here as it will be inherited

// Minimal auth-only services reused by the parent pre-dispatch boundary.
export const ensureUserManagementAuthServices = (c: WorkerContext): void => {
  if (c.get('userService') && c.get('authService')) {
    return;
  }
  const userService = new UserInformationService(c.env.USER_REGISTRY, c.env.EMAIL_TO_USER_ID);
  const authService = createAuthorizationService(c.env);
  c.set('userService', userService);
  c.set('authService', authService);
};

const initializeUserManagementAuthServices: MiddlewareHandler<{
  Bindings: Env;
  Variables: Variables;
}> = async (c, next) => {
  ensureUserManagementAuthServices(c);
  await next();
};

// Route services remain mounted-worker scoped. In particular, the parent auth
// gate never constructs SubscriptionService for protected or public exceptions.
export const initializeUserManagementServices: MiddlewareHandler<{
  Bindings: Env;
  Variables: Variables;
}> = async (c, next) => {
  await initializeUserManagementAuthServices(c, async () => {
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

    if (subscriptionService) {
      c.set('subscriptionService', subscriptionService);
    }
    await next();
  });
};

app.use('*', initializeUserManagementServices);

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

const extractBearerToken = (c: WorkerContext): string | null => extractBearerCredential(c.req.raw.headers);

const setAuthenticatedContext = (
  c: WorkerContext,
  authContext: AuthContext,
  session: {
    sessionId?: string | null;
    csrfToken?: string | null;
    cookieValue?: string | null;
  } = {}
) => {
  c.set('authenticatedActor', authContext.actor);
  c.set('authenticatedUser', authContext.subject);
  c.set('authContext', authContext);
  c.set('sessionId', session.sessionId ?? null);
  c.set('sessionCsrfToken', session.csrfToken ?? null);
  c.set('verifiedSessionCookieValue', session.cookieValue ?? null);
};

const resolveSpoofActorSession = async (
  authService: AuthorizationService,
  actorSessionId?: string | null
): Promise<{ sessionId?: string | null; csrfToken?: string | null }> => {
  if (typeof actorSessionId !== 'string' || actorSessionId.trim().length === 0) {
    return {};
  }
  if (await authService.sessionIsRevoked(actorSessionId.trim())) {
    return {};
  }
  return {
    sessionId: actorSessionId.trim(),
    csrfToken: null,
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
export const requireAuth = async (c: WorkerContext, next: () => Promise<void>) => {
  const bearerToken = extractBearerToken(c);
  if (
    (bearerToken?.startsWith('aglit_model_proxy_v1.') ||
      c.get('authContext')?.source === 'model-proxy-token') &&
    !isModelProxyAuthRoute(c.req.method, new URL(c.req.url).pathname)
  ) {
    return c.json(
      { error: 'Forbidden', message: 'Model proxy token is restricted to model APIs' },
      403
    );
  }

  if (c.get('authenticatedUser')) {
    await next();
    return;
  }

  const authService = c.get('authService') as AuthorizationService;
  const userService = c.get('userService') as UserInformationService;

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

  if (bearerToken?.startsWith('aglit_model_proxy_v1.')) {
    const modelProxyIdentity = await verifyModelProxyAuthToken(
      bearerToken,
      c.env.AGLIT_REMOTE_WORKER_IDENTITY_PRIVATE_KEY
    );
    if (!modelProxyIdentity?.email && !modelProxyIdentity?.deviceId) {
      return c.json(
        {
          error: 'Unauthorized',
          message: 'Invalid or expired model proxy token',
        },
        401
      );
    }

    const authenticatedIdentity = resolveModelProxyAuthenticatedIdentity(modelProxyIdentity);
    if (!authenticatedIdentity) {
      return c.json({ error: 'Unauthorized', message: 'Model proxy identity is empty' }, 401);
    }
    const modelProxySubject = authenticatedIdentity.email || '';
    const authenticatedUser = {
      id:
        modelProxyIdentity.userId ||
        (modelProxyIdentity.deviceId
          ? `model_proxy_device_${modelProxyIdentity.deviceId}`
          : `model_proxy_${modelProxySubject}`),
      userId:
        modelProxyIdentity.userId ||
        (modelProxyIdentity.deviceId
          ? `model_proxy_device_${modelProxyIdentity.deviceId}`
          : `model_proxy_${modelProxySubject}`),
      email: modelProxySubject,
      ...(authenticatedIdentity.deviceId ? { deviceId: authenticatedIdentity.deviceId } : {}),
      firstName: '',
      lastName: '',
    } satisfies AuthenticatedContextUser;
    setAuthenticatedContext(c, {
      actor: authenticatedUser,
      subject: authenticatedUser,
      isImpersonating: false,
      source: 'model-proxy-token',
    });
    await next();
    return;
  }

  // A validated consolidated session is authoritative for browser requests.
  // A stale optional Google bearer token must not bypass a valid session and
  // turn an otherwise authenticated request into a transient 401.
  const cookieHeader = c.req.header('Cookie') ?? c.req.header('cookie') ?? null;
  const spoofTokenFromCookie = parseCookieValue(cookieHeader, SPOOF_TOKEN_COOKIE_NAME)?.trim();
  if (spoofTokenFromCookie && !hasBearerToken) {
    const spoofRecord = await authService.validateSpoofToken(spoofTokenFromCookie);
    if (spoofRecord) {
      let actorSession: Awaited<ReturnType<typeof resolveSpoofActorSession>>;
      if (SAFE_HTTP_METHODS.has(c.req.method.toUpperCase())) {
        actorSession = await resolveSpoofActorSession(authService, spoofRecord.actorSessionId);
      } else {
        // An impersonation cookie is ambient authority. Mutations must prove
        // possession of the CSRF token for the token's still-valid actor session;
        // a different browser session must never authorize the impersonation.
        const boundActorSessionId = spoofRecord.actorSessionId?.trim();
        const actorSessionId = authService.extractSessionFromCookie(cookieHeader) ||
          c.req.header(PUBLIC_API_REMOTE_AUTH_SESSION_HEADER)?.trim();
        let session;
        try {
          session = boundActorSessionId && actorSessionId
            ? await authService.validateSession(actorSessionId, { throwOnUnavailable: true })
            : null;
        } catch {
          c.header('Retry-After', '1');
          return c.json(
            {
              error: 'Service Unavailable',
              code: 'auth_service_unavailable',
              message: 'Authentication is temporarily unavailable. Retry this request.',
            },
            503
          );
        }
        if (
          !session ||
          (boundActorSessionId !== session.sessionId && boundActorSessionId !== actorSessionId) ||
          session.userId !== spoofRecord.actorUserId ||
          session.email.trim().toLowerCase() !== spoofRecord.actorEmail.trim().toLowerCase() ||
          !authService.validateCsrfToken(session.csrfToken, c.req.header('X-AGLIT-CSRF'))
        ) {
          return c.json(
            {
              error: 'Forbidden',
              code: 'csrf_invalid',
              message: 'Impersonation cookie changes require a valid actor session and CSRF token.',
            },
            403
          );
        }
        actorSession = { sessionId: actorSessionId, csrfToken: session.csrfToken };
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
        actorSession
      );
      await next();
      return;
    }
  }
  const sessionId = authService.extractSessionFromCookie(cookieHeader);

  if (sessionId) {
    let session;
    try {
      session = await authService.validateSession(sessionId, { throwOnUnavailable: true });
    } catch (error) {
      console.error('🍪 [Auth] Session verification temporarily unavailable:', {
        error: error instanceof Error ? error.message : String(error),
      });
      c.header('Retry-After', '1');
      return c.json(
        {
          error: 'Service Unavailable',
          code: 'auth_service_unavailable',
          message: 'Authentication is temporarily unavailable. Retry this request.',
        },
        503
      );
    }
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

      const userProfile = shouldLoadOptionalAuthUserProfile(c.req.path)
        ? await loadOptionalAuthUserProfile(userService, session.userId, c.env.USER_REGISTRY)
        : null;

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
    const headerToken = c.req.header('X-AGLIT-CSRF') ?? c.req.header('x-aglit-csrf') ?? '';
    let session;
    try {
      session = await authService.validateSession(publicSessionId, { throwOnUnavailable: true });
    } catch (error) {
      console.error('🍪 [Auth] Public session verification temporarily unavailable:', {
        error: error instanceof Error ? error.message : String(error),
      });
      c.header('Retry-After', '1');
      return c.json(
        {
          error: 'Service Unavailable',
          code: 'auth_service_unavailable',
          message: 'Authentication is temporarily unavailable. Retry this request.',
        },
        503
      );
    }
    if (session) {
      if (!isSafeMethod && !authService.validateCsrfToken(session.csrfToken, headerToken)) {
        return c.json(
          {
            error: 'Forbidden',
            message: 'Invalid CSRF token',
          },
          403
        );
      }

      const userProfile = shouldLoadOptionalAuthUserProfile(c.req.path)
        ? await loadOptionalAuthUserProfile(userService, session.userId, c.env.USER_REGISTRY)
        : null;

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
        {
          sessionId: publicSessionId,
          csrfToken: session.csrfToken,
          cookieValue: authService.toSessionCookieValue(session),
        }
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
  const googleUserInfo = await authService.verifyGoogleApiAccessToken(accessToken);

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

// ======================================================================// USER MANAGEMENT ROUTES
// ======================================================================
const USER_WORKER_ROOT_PUBLIC_ROUTES = [
  buildRouteMatcher('GET', /^\/oauth\/microsoft\/client-config$/),
  buildRouteMatcher('GET', /^\/oauth\/x\/client-config$/),
  buildRouteMatcher('GET', /^\/oauth\/x\/request-token$/),
  buildRouteMatcher('OPTIONS', /^\/remote-access\/(?:public|user)\/api\/session\/sync$/),
  buildRouteMatcher('POST', /^\/remote-access\/(?:public|user)\/api\/session\/sync$/),
  buildRouteMatcher('GET', /^\/workspace-branding\/logo$/),
  buildRouteMatcher('HEAD', /^\/workspace-branding\/logo$/),
  buildRouteMatcher('GET', /^\/api\/workspace-branding\/logo$/),
  buildRouteMatcher('HEAD', /^\/api\/workspace-branding\/logo$/),
  buildRouteMatcher('OPTIONS', /^\/session\/sync$/),
  buildRouteMatcher('POST', /^\/session\/sync$/),
  buildRouteMatcher('POST', /^\/create-with-oauth\/?$/),
  buildRouteMatcher('POST', /^\/auth\/email\/demo-eligibility$/),
  buildRouteMatcher('POST', /^\/auth\/email\/request-code$/),
  buildRouteMatcher('POST', /^\/auth\/email\/verify-code$/),
  buildRouteMatcher('POST', /^\/oauth\/meta\/exchange$/),
  buildRouteMatcher('POST', /^\/refresh-token$/),
  buildRouteMatcher('POST', /^\/telemetry$/),
  buildRouteMatcher('POST', /^\/me\/push\/diagnostic$/),
  // Desktop release endpoints perform their own auth so managed devices can use
  // signed system-update requests without a browser session.
  buildRouteMatcher('GET', /^\/me\/desktop\/releases\/(?:mac|win|linux)(?:\/.*)?$/),
  buildRouteMatcher('HEAD', /^\/me\/desktop\/releases\/(?:mac|win|linux)(?:\/.*)?$/),
];
export const USER_WORKER_PUBLIC_ROUTES = [
  ...USER_WORKER_ROOT_PUBLIC_ROUTES,
  ...mountRouteMatchers('/api/users', USER_WORKER_ROOT_PUBLIC_ROUTES),
];

const ALLOWED_OAUTH_REDIRECT_ORIGINS = new Set([
  'https://console.aglit.ai',
  'http://localhost:49117',
  'http://127.0.0.1:49117',
  'http://localhost:49118',
  'http://127.0.0.1:49118',
  ...getAllowedLocalDesktopOrigins(),
  ...getAllowedLocalAppOrigins(),
  ...getAllowedLocalPublicApiOrigins(),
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
    const matchesAllowedOrigin = Array.from(ALLOWED_OAUTH_REDIRECT_ORIGINS).some(
      allowedOrigin => new URL(allowedOrigin).origin === parsed.origin
    );
    if (matchesAllowedOrigin) {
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
  source: 'api_explicit' | 'default_app';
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
      source: 'default_app',
    };
  }

  return null;
};

const resolveFacebookLoginOauthCredentials = (
  env: Env
): {
  appId: string;
  appSecret: string;
  source: 'login_explicit' | 'default_app';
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
      source: 'default_app',
    };
  }

  return null;
};

const resolveGoogleLoginOauthCredentials = (
  env: Env,
  requestedClientId?: string | null,
  requestedSource?: string | null
): {
  clientId: string;
  clientSecret: string;
  source: 'login_explicit' | 'workspace_full_access' | 'gmail_send';
} | null => {
  const candidates = [
    {
      clientId: (env.GOOGLE_LOGIN_CLIENT_ID || '').trim(),
      clientSecret: (env.GOOGLE_LOGIN_CLIENT_SECRET || '').trim(),
      source: 'login_explicit' as const,
    },
    {
      clientId: (env.GOOGLE_CLIENT_ID || '').trim(),
      clientSecret: (env.GOOGLE_CLIENT_SECRET || '').trim(),
      source: 'workspace_full_access' as const,
    },
    {
      clientId: (env.GOOGLE_GMAIL_SEND_CLIENT_ID || '').trim(),
      clientSecret: (env.GOOGLE_GMAIL_SEND_CLIENT_SECRET || '').trim(),
      source: 'gmail_send' as const,
    },
  ].filter(candidate => candidate.clientId && candidate.clientSecret);

  const normalizedRequestedClientId = requestedClientId?.trim();
  const normalizedRequestedSource = requestedSource?.trim();
  const sourceScopedCandidates =
    normalizedRequestedSource === 'login_explicit' ||
    normalizedRequestedSource === 'workspace_full_access' ||
    normalizedRequestedSource === 'gmail_send'
      ? candidates.filter(candidate => candidate.source === normalizedRequestedSource)
      : candidates;

  if (!normalizedRequestedClientId) {
    return null;
  }

  if (!normalizedRequestedSource) {
    const clientIdMatches = candidates.filter(
      candidate => candidate.clientId === normalizedRequestedClientId
    );
    if (clientIdMatches.length > 1) {
      return (
        clientIdMatches.find(candidate => candidate.source === 'gmail_send') ??
        clientIdMatches.find(candidate => candidate.source === 'workspace_full_access') ??
        clientIdMatches[0] ??
        null
      );
    }
  }

  return (
    sourceScopedCandidates.find(candidate => candidate.clientId === normalizedRequestedClientId) ??
    null
  );
};

const resolveGoogleLoginIdentityTokenAudiences = (env: Env): string[] =>
  Array.from(
    new Set(
      [
        env.GOOGLE_LOGIN_CLIENT_ID,
        env.GOOGLE_LOGIN_IOS_CLIENT_ID,
        env.GOOGLE_LOGIN_ANDROID_CLIENT_ID,
      ]
        .map(value => value?.trim())
        .filter((value): value is string => Boolean(value))
    )
  );

const resolveMicrosoftLoginOauthCredentials = (
  env: Env
): {
  clientId: string;
  clientSecret?: string;
  tenantId: string;
  source: 'login_explicit' | 'default_app';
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
      source: 'default_app',
    };
  }

  return null;
};

const buildSyntheticXEmail = (xId: string): string => `x_${xId}@users.x.aglit.local`;

const EMAIL_LOGIN_FROM = 'no-reply@aglit.ai';
const EMAIL_LOGIN_SUBJECT = 'Your Aglit AI sign in code';
const EMAIL_LOGIN_CODE_TTL_SECONDS = 5 * 60;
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
  code?: string;
  codeHash?: string;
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

const sendEmailLoginCode = async (
  env: Env,
  to: string,
  code: string,
  options: { refreshTokenOverride?: string | null } = {}
): Promise<{ delivery: 'gmail-service-account' | 'development-log' }> => {
  if (
    (env.ENVIRONMENT || '').trim().toLowerCase() !== 'production' &&
    !hasGmailSendCredentials(env)
  ) {
    console.info(`[email-login] development verification code for ${to} is ${code}`);
    return { delivery: 'development-log' };
  }
  const content = buildAglitEmailLoginCodeContent(code, {
    expiresInSeconds: EMAIL_LOGIN_CODE_TTL_SECONDS,
  });
  const raw = buildMimeMessage({
    from: getGmailSendFromEmail(env, EMAIL_LOGIN_FROM),
    to,
    subject: EMAIL_LOGIN_SUBJECT,
    text: content.text,
    html: content.html,
  });

  return sendGmailRawMessage(env, raw, options);
};

const shouldDelegateEmailLoginAuth = (_env: Env): boolean => false;

const resolveCanonicalPublicApiBaseUrl = (env: Env): string => {
  const domainName = (env.DOMAIN_NAME || 'aglit.ai').trim().replace(/^https?:\/\//, '');
  const rootDomain = domainName.endsWith('.aglit.ai')
    ? 'aglit.ai'
    : domainName.replace(/^app\./, '');
  return `https://console.${rootDomain}`;
};

const proxyCanonicalEmailLoginAuth = async (
  c: WorkerContext,
  path: '/auth/email/request-code' | '/auth/email/verify-code',
  payload: Record<string, unknown>
): Promise<Response> => {
  const response = await fetch(`${resolveCanonicalPublicApiBaseUrl(c.env)}${path}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
    },
    body: JSON.stringify(payload),
  });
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
      ...getAllowedLocalMicrosoftOAuthRedirectUris(),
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

    if (isFixedReviewLoginEmail(c.env, normalizedEmail)) {
      return c.json({
        success: true,
        codeSent: true,
        expiresInSeconds: 24 * 60 * 60,
        delivery: 'app-review-fixed-code',
      });
    }

    const code = generateEmailLoginCode();
    const now = Date.now();
    const expiresAt = now + EMAIL_LOGIN_CODE_TTL_SECONDS * 1000;
    const signingSecret = c.env.AGLIT_EMAIL_LOGIN_SIGNING_KEY?.trim();
    const challenge: EmailLoginChallengeRecord = {
      email: normalizedEmail,
      code,
      ...(signingSecret
        ? {
            codeHash: await hashEmailLoginCode(signingSecret, normalizedEmail, code),
          }
        : {}),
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
      const deliveryResult = await sendEmailLoginCode(c.env, normalizedEmail, code);

      return c.json({
        success: true,
        codeSent: true,
        expiresInSeconds: EMAIL_LOGIN_CODE_TTL_SECONDS,
        delivery: deliveryResult.delivery,
      });
    } catch (error) {
      console.error('Email login code delivery error:', error);
      await c.env.USER_SESSIONS.delete(challengeKeyForEmail(normalizedEmail));
      return c.json(
        {
          error: 'Service Unavailable',
          message: 'Email verification is temporarily unavailable. Please try again later.',
          reason: 'email_login_delivery_unavailable',
        },
        503
      );
    }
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

    // This preflight permits login only; team/device authorization still requires membership.
    if (isInviteQaLoginEmail(c.env, normalizedEmail)) {
      return c.json({ success: true, eligible: true, companyDomain: null });
    }

    const demoAccountCompany = await resolveModelDemoAccountCompany(c.env, normalizedEmail);
    if (demoAccountCompany) {
      return c.json({
        success: true,
        eligible: true,
        companyDomain: demoAccountCompany.companyId,
        companyId: demoAccountCompany.companyId,
        companyName: demoAccountCompany.companyName,
      });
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

    const appReviewCodeMatches = isFixedReviewLoginCode(c.env, normalizedEmail, normalizedCode);

    if (!appReviewCodeMatches) {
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

      const storedCode = typeof challenge.code === 'string' ? challenge.code.trim() : '';
      const signingSecret = c.env.AGLIT_EMAIL_LOGIN_SIGNING_KEY?.trim();
      const matches =
        storedCode.length > 0
          ? timingSafeEqualHex(storedCode, normalizedCode)
          : signingSecret && challenge.codeHash
            ? timingSafeEqualHex(
                await hashEmailLoginCode(signingSecret!, normalizedEmail, normalizedCode),
                challenge.codeHash!
              )
            : false;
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
    }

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
    const emailRefresh = await authService.createEmailSessionRefreshToken(user);
    await authService.storeSessionTokens(session.sessionId, {
      refreshToken: emailRefresh.refreshToken,
      expiresAt: emailRefresh.expiresAt,
    });
    const isSecure = isSecureRequest(c.req.url);
    const hostSessionOptions = authService.getSecureCookieOptions({
      secure: isSecure,
      sameSite: 'Lax',
    });
    const hostCsrfOptions = authService.getCsrfCookieOptions({
      secure: isSecure,
      sameSite: 'Lax',
    });
    const sessionCookie = `${authService.getSessionCookieName()}=${authService.toSessionCookieValue(session)}; ${hostSessionOptions}`;
    const csrfCookie = `${authService.getCsrfCookieName()}=${encodeURIComponent(session.csrfToken)}; ${hostCsrfOptions}`;
    c.header('Set-Cookie', sessionCookie);
    c.header('Set-Cookie', csrfCookie, { append: true });

    return c.json(
      {
        user,
        sessionId: authService.toSessionCookieValue(session),
        csrfToken: session.csrfToken,
        refreshToken: emailRefresh.refreshToken,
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
    const requestBody = (await c.req.json().catch(() => ({}))) as CreateUserWithOAuthRequest & {
      // Additional fields for code exchange flow
      authorizationCode?: string;
      accessToken?: string;
      redirectUri?: string;
      oauthClientId?: string;
      oauthCredentialSource?: string;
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
    let usedNativeGoogleLoginIdentityToken = false;

    if (requestBody.provider === 'apple') {
      // ==================== Apple Sign In Flow =============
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
            requestBody.redirectUri || 'https://console.aglit.ai/auth/apple/callback';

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
      // ==================== Google Sign In Flow =============
      provider = 'google';
      const {
        authorizationCode,
        accessToken: googleApiAccessToken,
        loginIdentityToken: googleLoginIdentityToken,
        redirectUri,
        oauthClientId,
        oauthCredentialSource,
      } = requestBody;
      const normalizedRedirectUri = redirectUri?.trim() || null;
      const normalizedOauthClientId = oauthClientId?.trim() || null;
      const normalizedOauthCredentialSource = oauthCredentialSource?.trim() || null;
      const normalizedGoogleApiAccessToken = googleApiAccessToken?.trim() || null;
      const normalizedGoogleLoginIdentityToken = googleLoginIdentityToken?.trim() || null;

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

      if (
        !authorizationCode &&
        !normalizedGoogleApiAccessToken &&
        !normalizedGoogleLoginIdentityToken
      ) {
        return c.json(
          {
            error: 'Bad Request',
            message:
              'authorizationCode, loginIdentityToken, or accessToken is required for Google Sign In',
          },
          400
        );
      }

      if (normalizedGoogleLoginIdentityToken) {
        usedNativeGoogleLoginIdentityToken = true;
        const googleUserInfo = await authService.verifyGoogleLoginIdentityToken(
          normalizedGoogleLoginIdentityToken,
          resolveGoogleLoginIdentityTokenAudiences(c.env)
        );
        if (!googleUserInfo) {
          return c.json(
            {
              error: 'Unauthorized',
              message: 'Invalid or expired Google identity token',
            },
            401
          );
        }

        userEmail = googleUserInfo.email;
        userId = googleUserInfo.id;
        firstName = googleUserInfo.given_name;
        lastName = googleUserInfo.family_name;
        accessToken = undefined;
        refreshToken = undefined;
        expiresIn = undefined;
        scopes = ['openid', 'email', 'profile'];
      } else if (normalizedGoogleApiAccessToken) {
        const googleUserInfo = await authService.verifyGoogleApiAccessToken(
          normalizedGoogleApiAccessToken
        );
        if (!googleUserInfo) {
          return c.json(
            {
              error: 'Unauthorized',
              message: 'Invalid or expired Google access token',
            },
            401
          );
        }

        userEmail = googleUserInfo.email;
        userId = googleUserInfo.id;
        firstName = googleUserInfo.given_name;
        lastName = googleUserInfo.family_name;
        accessToken = normalizedGoogleApiAccessToken;
        refreshToken = undefined;
        expiresIn = undefined;
        scopes = ['openid', 'email', 'profile'];
      } else {
        const googleLoginCredentials = resolveGoogleLoginOauthCredentials(
          c.env,
          normalizedOauthClientId,
          normalizedOauthCredentialSource
        );
        infoLog('🔍 [Debug] Environment check:', {
          hasClientId: !!googleLoginCredentials?.clientId,
          hasClientSecret: !!googleLoginCredentials?.clientSecret,
          clientIdLength: googleLoginCredentials?.clientId?.length,
          googleLoginCredentialSource: googleLoginCredentials?.source,
          requestedGoogleCredentialSource: normalizedOauthCredentialSource,
          requestedClientMatched: normalizedOauthClientId
            ? googleLoginCredentials?.clientId === normalizedOauthClientId
            : undefined,
          availableEnvKeys: Object.keys(c.env).filter(key => key.startsWith('GOOGLE')),
        });

        if (!googleLoginCredentials) {
          return c.json(
            {
              error: 'Service Unavailable',
              message: 'Google Sign In is not configured',
              reason: 'public_api_google_oauth_not_configured',
              requiredEnv: [
                'GOOGLE_LOGIN_CLIENT_ID',
                'GOOGLE_LOGIN_CLIENT_SECRET',
                'GOOGLE_CLIENT_ID',
                'GOOGLE_CLIENT_SECRET',
                'GOOGLE_GMAIL_SEND_CLIENT_ID',
                'GOOGLE_GMAIL_SEND_CLIENT_SECRET',
              ],
            },
            503
          );
        }

        const tokenResult = await authService.exchangeCodeForToken(
          authorizationCode!,
          googleLoginCredentials.clientId,
          googleLoginCredentials.clientSecret,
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
      }

      infoLog('✅ [Hono] Google Sign In verified', {
        usedNativeLoginIdentityToken: !!normalizedGoogleLoginIdentityToken,
        usedNativeApiAccessToken: !!normalizedGoogleApiAccessToken,
        hasAccessToken: !!accessToken,
        hasRefreshToken: !!refreshToken,
        expiresIn,
        googleUserId: userId,
      });
    } else if (requestBody.provider === 'facebook') {
      // ==================== Facebook Login Flow =============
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

    // ==================== Common User Creation/Update Logic =============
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

    const expiresInSeconds =
      typeof expiresIn === 'number' && Number.isFinite(expiresIn) && expiresIn > 0
        ? Math.floor(expiresIn)
        : undefined;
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
        ? usedNativeGoogleLoginIdentityToken
          ? accessToken
          : accessToken || user.googleAccessToken
        : provider === 'apple'
          ? accessToken || user.appleAccessToken
          : provider === 'facebook'
            ? accessToken || user.facebookAccessToken
            : provider === 'microsoft'
              ? accessToken || user.microsoftAccessToken
              : accessToken || user.xAccessToken;
    const nativeGoogleSessionRefresh = usedNativeGoogleLoginIdentityToken
      ? await authService.createEmailSessionRefreshToken(user)
      : null;
    const effectiveRefreshToken =
      provider === 'google'
        ? nativeGoogleSessionRefresh?.refreshToken || refreshToken || user.googleRefreshToken
        : provider === 'apple'
          ? refreshToken || user.appleRefreshToken
          : provider === 'x'
            ? refreshToken || user.xRefreshToken
            : provider === 'microsoft'
              ? refreshToken || user.microsoftRefreshToken
              : undefined;
    const storedAccessTokenExpiresAt =
      provider === 'google'
        ? usedNativeGoogleLoginIdentityToken
          ? undefined
          : user.googleAccessTokenExpiresAt
        : provider === 'apple'
          ? user.appleAccessTokenExpiresAt
          : provider === 'facebook'
            ? user.facebookAccessTokenExpiresAt
            : provider === 'microsoft'
              ? user.microsoftAccessTokenExpiresAt
              : user.xAccessTokenExpiresAt;
    const resolveFutureExpiry = (value: string | undefined): string | undefined => {
      if (!value) {
        return undefined;
      }
      const expiresAtMs = new Date(value).getTime();
      if (!Number.isFinite(expiresAtMs) || expiresAtMs - Date.now() < 60_000) {
        return undefined;
      }
      return value;
    };
    const effectiveAccessTokenExpiresAt =
      resolveFutureExpiry(accessTokenExpiresAt) ||
      (accessToken === undefined ? resolveFutureExpiry(storedAccessTokenExpiresAt) : undefined);
    const effectiveExpiresInSeconds = effectiveAccessTokenExpiresAt
      ? Math.max(
          60,
          Math.floor((new Date(effectiveAccessTokenExpiresAt).getTime() - Date.now()) / 1000)
        )
      : expiresInSeconds !== undefined
        ? Math.max(60, expiresInSeconds)
        : undefined;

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
        expiresAt: nativeGoogleSessionRefresh?.expiresAt || effectiveAccessTokenExpiresAt,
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
    const sessionCookie = `${authService.getSessionCookieName()}=${authService.toSessionCookieValue(session)}; ${hostSessionOptions}`;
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
      sessionId: authService.toSessionCookieValue(session),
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
    const { refreshToken, provider, userEmail, oauthClientId, oauthCredentialSource } =
      (await c.req.json()) as {
        refreshToken?: string;
        provider?: 'email' | 'google' | 'apple' | 'facebook' | 'x' | 'microsoft';
        userEmail?: string;
        oauthClientId?: string;
        oauthCredentialSource?: string;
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

    if (authProvider === 'email' || refreshToken.startsWith('aglit_email_refresh_')) {
      const rotated = await authService.rotateEmailSessionRefreshToken(refreshToken);
      if (!rotated) {
        return c.json({ error: 'Unauthorized', message: 'Invalid or expired refresh token' }, 401);
      }
      const user = await userService.getUserByEmail(rotated.record.email);
      if (!user || user.id !== rotated.record.userId) {
        await authService.invalidateEmailSessionRefreshToken(rotated.refreshToken);
        return c.json(
          { error: 'Unauthorized', message: 'Refresh token user no longer exists' },
          401
        );
      }
      const session = await authService.createSession(user);
      await authService.storeSessionTokens(session.sessionId, {
        refreshToken: rotated.refreshToken,
        expiresAt: rotated.expiresAt,
      });
      const isSecure = isSecureRequest(c.req.url);
      c.header(
        'Set-Cookie',
        `${authService.getSessionCookieName()}=${authService.toSessionCookieValue(session)}; ${authService.getSecureCookieOptions({ secure: isSecure, sameSite: 'Lax' })}`
      );
      c.header(
        'Set-Cookie',
        `${authService.getCsrfCookieName()}=${encodeURIComponent(session.csrfToken)}; ${authService.getCsrfCookieOptions({ secure: isSecure, sameSite: 'Lax' })}`,
        { append: true }
      );
      return c.json({
        success: true,
        sessionId: authService.toSessionCookieValue(session),
        csrfToken: session.csrfToken,
        refreshToken: rotated.refreshToken,
        expiresIn: 24 * 60 * 60,
        user,
      });
    }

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
      const googleLoginCredentials = resolveGoogleLoginOauthCredentials(
        c.env,
        oauthClientId,
        oauthCredentialSource
      );
      if (!googleLoginCredentials) {
        return c.json(
          {
            error: 'Service Unavailable',
            message: 'Google Sign In refresh not configured',
          },
          503
        );
      }
      result = await authService.refreshAccessToken(
        refreshToken,
        googleLoginCredentials.clientId,
        googleLoginCredentials.clientSecret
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

  // Browser WebSockets cannot attach the OAuth Authorization header used by fetch.
  // Establish the normal signed host session only after consolidated OAuth validation
  // and only for same-origin browser requests; never exchange spoof/model identities.
  const authContext = c.get('authContext');
  if (
    authContext?.source === 'oauth-token' &&
    !authContext.isImpersonating &&
    c.req.header('Sec-Fetch-Site') === 'same-origin' &&
    isSecureRequest(c.req.url)
  ) {
    const authService = c.get('authService') as AuthorizationService;
    const userService = c.get('userService');
    const user = await userService.getUserByEmail(authenticatedUser.email);
    if (user && user.id === authenticatedUser.id) {
      const session = await authService.createSession(user);
      c.header(
        'Set-Cookie',
        `${authService.getSessionCookieName()}=${authService.toSessionCookieValue(session)}; ${authService.getSecureCookieOptions({ secure: true, sameSite: 'Lax' })}`,
        { append: true }
      );
      c.set('sessionCsrfToken', session.csrfToken);
    }
  }

  // Restored browser sessions may authenticate through the public session header
  // while the host cookie is absent. Reuse that already-validated session for
  // WebSocket authentication; do not create another session or repeat a KV lookup.
  const verifiedSessionCookieValue = c.get('verifiedSessionCookieValue');
  if (
    authContext?.source === 'session' &&
    !authContext.isImpersonating &&
    verifiedSessionCookieValue &&
    c.req.header('Sec-Fetch-Site') === 'same-origin' &&
    isSecureRequest(c.req.url)
  ) {
    const authService = c.get('authService') as AuthorizationService;
    c.header(
      'Set-Cookie',
      `${authService.getSessionCookieName()}=${verifiedSessionCookieValue}; ${authService.getSecureCookieOptions({ secure: true, sameSite: 'Lax' })}`,
      { append: true }
    );
  }

  // A readable CSRF cookie can be evicted or left stale independently of the
  // HttpOnly host session cookie (for example after login/session transfer or
  // a browser restore). Re-issue the token proven by the consolidated session
  // boundary so clients can repair one failed mutation without weakening CSRF
  // validation or creating a second authentication path.
  const sessionCsrfToken = c.get('sessionCsrfToken');
  if (typeof sessionCsrfToken === 'string' && sessionCsrfToken.trim().length > 0) {
    const authService = c.get('authService') as AuthorizationService;
    c.header(
      'Set-Cookie',
      `${authService.getCsrfCookieName()}=${encodeURIComponent(sessionCsrfToken)}; ${authService.getCsrfCookieOptions(
        {
          secure: isSecureRequest(c.req.url),
          sameSite: 'Lax',
        }
      )}`,
      { append: true }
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

  const demoAccountCompany = await resolveModelDemoAccountCompany(c.env, authenticatedUser.email);
  if (demoAccountCompany) {
    return c.json({
      success: true,
      eligible: true,
      companyDomain: demoAccountCompany.companyId,
      companyId: demoAccountCompany.companyId,
      companyName: demoAccountCompany.companyName,
    });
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
app.put('/me', requireAuth, handleUpdateUserProfile);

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
        'Your account has been deleted. If you had an active subscription, it has been cancelled and will remain active until the end of the current billing period (end of month).',
      deletedUserId: deletionResult.deletedUserId,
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

// GET /me/session-transfer - Return the authenticated session transfer payload for trusted app-host handoff
app.get('/me/session-transfer', requireAuth, async c => {
  try {
    const authService = c.get('authService') as AuthorizationService;
    const sessionId = c.get('sessionId') as string | null;

    if (!sessionId) {
      return c.json(
        {
          error: 'Unauthorized',
          message: 'Session context missing after authentication',
        },
        401
      );
    }

    const session = await authService.validateSession(sessionId);
    if (!session) {
      return c.json(
        {
          error: 'Unauthorized',
          message: 'Session could not be validated',
        },
        401
      );
    }

    const tokens = await authService.getSessionTokens(session.sessionId);

    return c.json({
      sessionId: authService.toSessionCookieValue(session),
      csrfToken: session.csrfToken,
      accessToken: tokens?.accessToken ?? null,
      refreshToken: tokens?.refreshToken ?? null,
      accessTokenExpiresAt: tokens?.expiresAt ?? null,
    });
  } catch (error) {
    console.error('Session transfer payload error:', error);
    return c.json(
      {
        error: 'Internal Server Error',
        message: error instanceof Error ? error.message : 'Unknown error',
      },
      500
    );
  }
});

// POST /me/logout - Invalidate current session and clear cookie
app.post('/me/logout', requireAuth, async c => {
  try {
    const authService = c.get('authService') as AuthorizationService;
    const sessionId = c.get('sessionId') as string | null;

    if (sessionId) {
      const tokens = await authService.getSessionTokens(sessionId);
      if (tokens?.refreshToken?.startsWith('aglit_email_refresh_')) {
        await authService.invalidateEmailSessionRefreshToken(tokens.refreshToken);
      }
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

// ======================================================================// REMOTE ACCESS TUNNEL MANAGEMENT
// ======================================================================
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

  const body = (await c.req.json()) as Record<string, unknown>;
  const enabled = body.enabled === false ? false : true;

  // Stable legacy ID for the single-device record format.
  // Keep this value stable for migrations and test expectations.
  const legacyDeviceId =
    typeof body.deviceId === 'string' && body.deviceId.trim().length > 0
      ? body.deviceId.trim()
      : 'legacy';
  if (!buildDeterministicDeviceApiOrigin(legacyDeviceId, c.env)) {
    return c.json(
      {
        error: 'Bad Request',
        message: 'deviceId cannot be used as a managed device API hostname',
      },
      400
    );
  }
  const deviceName = 'Desktop';
  const now = new Date().toISOString();

  const existingStr = await c.env.USER_TUNNELS.get(authenticatedUser.id, {
    type: 'text',
    cacheTtlBypass: true,
  } as any);

  const record: UserTunnelRecord = existingStr
    ? JSON.parse(existingStr)
    : { userId: authenticatedUser.id, devices: [] };

  // Preserve legacy single-device flags for backwards compatibility.
  record.enabled = enabled;
  record.registeredAt = record.registeredAt || now;

  if (!record.devices) {
    record.devices = [];
  }

  const existingIndex = record.devices.findIndex(d => d.deviceId === legacyDeviceId);
  const newDevice: DeviceRegistration = {
    deviceId: legacyDeviceId,
    deviceName,
    enabled,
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
  try {
    await syncDemoSubdomainRegistration(c.env, authenticatedUser, record);
  } catch (error) {
    console.warn('[UserManagement] Failed to sync legacy demo subdomain registration:', {
      userId: authenticatedUser.id,
      deviceId: legacyDeviceId,
      error: error instanceof Error ? error.message : String(error),
    });
  }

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

// ======================================================================// MULTI-DEVICE REMOTE ACCESS ENDPOINTS
// ======================================================================
/**
 * POST /me/devices
 * Register or update a user-owned device for remote access.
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

    const body = (await c.req.json()) as Record<string, unknown>;
    const deviceId = typeof body.deviceId === 'string' ? body.deviceId.trim().toLowerCase() : '';
    const deviceName = typeof body.deviceName === 'string' ? body.deviceName.trim() : '';

    if (!deviceId || !deviceName) {
      return c.json(
        {
          error: 'Bad Request',
          message: 'deviceId and deviceName are required',
        },
        400
      );
    }

    if (!buildDeterministicDeviceApiOrigin(deviceId, c.env)) {
      return c.json(
        {
          error: 'Bad Request',
          message: 'deviceId cannot be used as a managed device API hostname',
        },
        400
      );
    }

    const ownershipCheck = await assertGlobalRemoteDeviceOwnershipAvailable(
      c.env,
      authenticatedUser,
      deviceId
    );
    if (!ownershipCheck.ok) {
      return c.json(
        {
          error: 'Conflict',
          message: ownershipCheck.message,
        },
        ownershipCheck.status
      );
    }

    const existingStr = await c.env.USER_TUNNELS.get(authenticatedUser.id, {
      type: 'text',
      cacheTtlBypass: true,
    } as any);
    const record: UserTunnelRecord = existingStr
      ? JSON.parse(existingStr)
      : { userId: authenticatedUser.id };
    if (!record.devices) {
      record.devices = [];
    }

    const existingIndex = record.devices.findIndex(device => device.deviceId === deviceId);
    const existingDevice = existingIndex >= 0 ? record.devices[existingIndex] : null;
    const now = new Date().toISOString();
    const normalizedAgentEmailBoxes = normalizeAgentEmailBoxes(body.agentEmailBoxes);
    const appVersion =
      normalizeDeviceAppVersion(body.appVersion) ||
      normalizeDeviceAppVersion(existingDevice?.appVersion);
    const normalizedPlatform =
      normalizeRegisteredDevicePlatform(body.platform) ||
      normalizeRegisteredDevicePlatform(existingDevice?.platform);
    const normalizedSpecs =
      normalizeRegisteredDeviceSpecs(body.specs) ||
      normalizeRegisteredDeviceSpecs(existingDevice?.specs);
    const managedRegistryDevice = (
      await listManagedRegistryDevicesForUser(c.env, authenticatedUser)
    ).find(device => device.deviceId === deviceId);
    const managedWorkspaces = Array.isArray(managedRegistryDevice?.managedWorkspaces)
      ? managedRegistryDevice.managedWorkspaces
      : existingDevice?.managedWorkspaces;

    const newDevice: DeviceRegistration = {
      ...(existingDevice ?? {}),
      deviceId,
      deviceName,
      ...(normalizedAgentEmailBoxes ? { agentEmailBoxes: normalizedAgentEmailBoxes } : {}),
      ...(appVersion ? { appVersion } : {}),
      ...(normalizedPlatform ? { platform: normalizedPlatform } : {}),
      ...(normalizedSpecs ? { specs: normalizedSpecs } : {}),
      ...(Array.isArray(managedWorkspaces) && managedWorkspaces.length > 0
        ? { managedWorkspaces }
        : {}),
      enabled: body.enabled === false ? false : true,
      registeredAt: existingDevice?.registeredAt || now,
      lastUpdated: now,
      lastSeen: now,
    };

    if (existingIndex >= 0) {
      record.devices[existingIndex] = newDevice;
    } else {
      record.devices.push(newDevice);
    }

    await c.env.USER_TUNNELS.put(authenticatedUser.id, JSON.stringify(record));

    try {
      await upsertGlobalRemoteDevice(c.env, authenticatedUser, newDevice);
    } catch (error) {
      console.warn('[UserManagement] Failed to mirror global remote device registration:', {
        userId: authenticatedUser.id,
        deviceId,
        error: error instanceof Error ? error.message : String(error),
      });
    }

    try {
      await syncDemoSubdomainRegistration(c.env, authenticatedUser, record);
    } catch (error) {
      console.warn('[UserManagement] Failed to sync demo subdomain registration:', {
        userId: authenticatedUser.id,
        deviceId,
        error: error instanceof Error ? error.message : String(error),
      });
    }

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

/**
 * DELETE /me/devices/:deviceId
 * Delete one authenticated user-owned remote access device.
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

    const rawDeviceId = c.req.param('deviceId');
    const deviceId = typeof rawDeviceId === 'string' ? rawDeviceId.trim() : '';
    if (!deviceId) {
      return c.json(
        {
          error: 'Bad Request',
          message: 'deviceId is required',
        },
        400
      );
    }

    const isManagedRegistryDevice = MANAGED_DEVICE_REGISTRY.some(device => {
      const managedDeviceId = typeof device.deviceId === 'string' ? device.deviceId.trim() : '';
      return managedDeviceId === deviceId;
    });
    if (isManagedRegistryDevice) {
      return c.json(
        {
          error: 'Forbidden',
          message: 'Managed demo devices cannot be deleted',
        },
        403
      );
    }

    const existingStr = await c.env.USER_TUNNELS.get(authenticatedUser.id, {
      type: 'text',
      cacheTtlBypass: true,
    } as any);
    const record: UserTunnelRecord | null = existingStr ? JSON.parse(existingStr) : null;
    const existingDevices = record?.devices ?? [];
    const nextDevices = existingDevices.filter(device => device.deviceId !== deviceId);

    if (!record || nextDevices.length === existingDevices.length) {
      return c.json({
        success: true,
        alreadyDeleted: true,
        remainingDevices: existingDevices.length,
      });
    }

    const nextRecord: UserTunnelRecord = {
      ...record,
      devices: nextDevices,
    };
    await c.env.USER_TUNNELS.put(authenticatedUser.id, JSON.stringify(nextRecord));

    await Promise.all([
      deleteDemoSubdomainRegistrationByHash(c.env, deviceId),
      deleteScopedRemoteDeviceForUser(c.env, authenticatedUser, deviceId),
      c.env.SCOPED_REMOTE_DEVICES?.delete(globalRemoteDeviceKey(deviceId)) ?? Promise.resolve(),
      deleteGlobalRemoteDeviceIndexes(c.env, deviceId),
      syncDemoSubdomainRegistration(c.env, authenticatedUser, nextRecord),
    ]);

    return c.json({
      success: true,
      remainingDevices: nextDevices.length,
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
    } as any).catch(error => {
      console.warn(
        '[UserManagement] Personal device KV unavailable; continuing with authorized sources',
        {
          subjectUserId: acting.subject.id,
          error: error instanceof Error ? error.message : String(error),
        }
      );
      return null;
    });

    let personalRecord: UserTunnelRecord | null = null;
    if (existingStr) {
      try {
        personalRecord = JSON.parse(existingStr) as UserTunnelRecord;
      } catch (error) {
        console.warn('[UserManagement] Ignoring malformed personal device KV record', {
          subjectUserId: acting.subject.id,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    const personalDevices = personalRecord ? getEnabledDevices(personalRecord) : [];
    const scopedDevices = await listScopedSharedDevicesForMemberships(
      c.env,
      acting.memberships
    ).catch(error => {
      console.warn(
        '[UserManagement] Scoped device KV unavailable; continuing without shared rows',
        {
          actorUserId: acting.actor.id,
          error: error instanceof Error ? error.message : String(error),
        }
      );
      return [];
    });
    const managedDevices = await listManagedRegistryDevicesForUser(c.env, acting.subject);
    const [telemetry, liveDevices] = await Promise.all([
      loadCurrentDeviceTelemetries(c.env, managedDevices.map(device => device.deviceId)).catch(error => {
        console.warn('[UserManagement] Managed-device telemetry unavailable', {
          error: error instanceof Error ? error.message : String(error),
        });
        return new Map();
      }),
      Promise.all(managedDevices.map(device =>
        loadGlobalRemoteDeviceByDeviceId(c.env, device.deviceId).catch(error => {
          console.warn('[UserManagement] Live managed-device KV lookup unavailable', {
            deviceId: device.deviceId,
            error: error instanceof Error ? error.message : String(error),
          });
          return null;
        })
      )),
    ]);
    const managedLiveRowsList = managedDevices.map((device, index) =>
      [device.deviceId, mergeDeviceTelemetry(device, [liveDevices[index], telemetry.get(device.deviceId)])] as const
    );
    const managedLiveRows = new Map(
      managedLiveRowsList.flatMap(([deviceId, live]) =>
        live ? ([[deviceId, live] as const] as const) : []
      )
    );
    const now = Date.now();
    infoLog('[RemoteAccess] GET /me/devices sources', {
      actorUserId: acting.actor.id,
      subjectUserId: acting.subject.id,
      subjectEmail: acting.subject.email,
      personalCount: personalDevices.length,
      scopedCount: scopedDevices.length,
      managedCount: managedDevices.length,
      managedLiveCount: managedLiveRows.size,
    });

    const visibleDevices = new Map<
      string,
      {
        deviceId: string;
        deviceName: string;
        agentEmailBoxes?: AgentEmailBox[];
        platform?: RegisteredDevicePlatform;
        specs?: RegisteredDeviceSpecs;
        enabled: boolean;
        shared: boolean;
        registrationType: 'personal' | 'shared' | 'managed';
        scopeType?: 'company' | 'organization' | 'team';
        scopeId?: string;
        companyId?: string;
        organizationId?: string;
        teamId?: string;
        tags?: string[];
        registeredAt?: string;
        lastUpdated?: string;
        lastSeen?: string;
        lastDesktopFrameUrl?: string;
        lastDesktopFrameUpdatedAt?: string;
        isHealthy?: boolean;
        managedWorkspaces?: unknown[];
      }
    >();

    for (const device of personalDevices) {
      if (isHiddenHostTransportDeviceId(device.deviceId)) {
        continue;
      }
      visibleDevices.set(device.deviceId, {
        deviceId: device.deviceId,
        deviceName: device.deviceName,
        agentEmailBoxes: device.agentEmailBoxes,
        platform: device.platform,
        specs: device.specs,
        enabled: device.enabled,
        shared: false,
        registrationType: 'personal',
        tags: ['device:personal'],
        registeredAt: device.registeredAt,
        lastUpdated: device.lastUpdated,
        lastSeen: device.lastSeen,
        lastDesktopFrameUrl: buildLatestDesktopFrameUrl(device.deviceId),
        lastDesktopFrameUpdatedAt: device.lastSeen ?? device.lastUpdated,
        isHealthy: isRemoteDeviceHealthy(device, now),
        ...(Array.isArray(device.managedWorkspaces) && device.managedWorkspaces.length > 0
          ? { managedWorkspaces: device.managedWorkspaces }
          : {}),
      });
    }

    const authorizedManagedDeviceIds = new Set(
      managedDevices.map(device => device.deviceId.toLowerCase())
    );
    for (const device of scopedDevices) {
      // Company membership can expose shared rows, but cannot override the
      // managed computer's effective team policy used by remote authentication.
      const normalizedDeviceId = device.deviceId.trim().toLowerCase();
      if (
        MANAGED_DEVICE_IDS.has(normalizedDeviceId) &&
        !authorizedManagedDeviceIds.has(normalizedDeviceId)
      ) {
        continue;
      }
      if (isHiddenHostTransportDeviceId(device.deviceId)) {
        continue;
      }
      if (visibleDevices.has(device.deviceId)) {
        continue;
      }
      visibleDevices.set(device.deviceId, {
        deviceId: device.deviceId,
        deviceName: device.deviceName,
        agentEmailBoxes: device.agentEmailBoxes,
        platform: device.platform,
        specs: device.specs,
        enabled: device.enabled !== false,
        shared: true,
        registrationType: 'shared',
        ...(device.scopeType ? { scopeType: device.scopeType } : {}),
        ...(device.scopeId ? { scopeId: device.scopeId } : {}),
        ...(device.companyId ? { companyId: device.companyId } : {}),
        ...(device.organizationId ? { organizationId: device.organizationId } : {}),
        ...(device.teamId ? { teamId: device.teamId } : {}),
        tags: [
          'device:shared',
          ...(device.scopeType ? [`scope:${device.scopeType}`] : []),
          ...(device.scopeId ? [`scope-id:${device.scopeId}`] : []),
        ],
        registeredAt: device.registeredAt,
        lastUpdated: device.lastUpdated,
        lastSeen: device.lastSeen,
        lastDesktopFrameUrl: buildLatestDesktopFrameUrl(device.deviceId),
        lastDesktopFrameUpdatedAt: device.lastSeen ?? device.lastUpdated,
        isHealthy: isRemoteDeviceHealthy(device, now),
      });
    }

    for (const device of managedDevices) {
      const existing = visibleDevices.get(device.deviceId);
      const live = managedLiveRows.get(device.deviceId);
      const managedWorkspaces = (device as { managedWorkspaces?: unknown[] }).managedWorkspaces;
      const managedWorkspaceId = extractFirstManagedWorkspaceId(managedWorkspaces);
      const agentEmailBoxes = (device as { agentEmailBoxes?: AgentEmailBox[] }).agentEmailBoxes;
      const runtime = mergeDeviceTelemetry(device, [existing, live]);
      const lastSeen = runtime.lastSeen;
      const lastUpdated = runtime.lastUpdated;
      const registeredAt = live?.registeredAt ?? device.registeredAt;
      const hasHealthTimestamp =
        getDeviceSortTimestamp({ registeredAt, lastUpdated, lastSeen }) > 0;
      if (existing) {
        visibleDevices.set(device.deviceId, {
          ...existing,
          deviceName: device.deviceName || existing.deviceName,
          agentEmailBoxes: agentEmailBoxes ?? existing.agentEmailBoxes,
          platform: runtime.platform,
          specs: runtime.specs,
          registrationType: 'managed',
          ...(Array.isArray(managedWorkspaces) && managedWorkspaces.length > 0
            ? { managedWorkspaces }
            : Array.isArray(existing.managedWorkspaces) && existing.managedWorkspaces.length > 0
              ? { managedWorkspaces: existing.managedWorkspaces }
              : {}),
          tags: Array.from(new Set([...(existing.tags ?? []), ...(device.tags ?? [])])),
          registeredAt: existing.registeredAt ?? registeredAt,
          lastUpdated: lastUpdated ?? existing.lastUpdated,
          lastSeen: lastSeen ?? existing.lastSeen,
          lastDesktopFrameUrl: buildLatestDesktopFrameUrl(device.deviceId, managedWorkspaceId),
          lastDesktopFrameUpdatedAt:
            lastSeen ?? lastUpdated ?? existing.lastSeen ?? existing.lastUpdated,
          isHealthy: hasHealthTimestamp
            ? isRemoteDeviceHealthy(
                {
                  registeredAt,
                  lastUpdated,
                  lastSeen,
                  managedByRegistry: true,
                },
                now
              ) || existing.isHealthy
            : existing.isHealthy,
        });
        continue;
      }
      visibleDevices.set(device.deviceId, {
        ...device,
        platform: runtime.platform,
        specs: runtime.specs,
        registeredAt,
        lastUpdated,
        lastSeen,
        lastDesktopFrameUrl: buildLatestDesktopFrameUrl(device.deviceId, managedWorkspaceId),
        lastDesktopFrameUpdatedAt: lastSeen ?? lastUpdated ?? registeredAt,
        ...(hasHealthTimestamp
          ? {
              isHealthy: isRemoteDeviceHealthy(
                {
                  registeredAt,
                  lastUpdated,
                  lastSeen,
                  managedByRegistry: true,
                },
                now
              ),
            }
          : {}),
      });
    }

    const devices = Array.from(visibleDevices.values())
      .filter(device => !isRetiredEmployeeDevice(device.deviceId))
      .sort((left, right) => getDeviceSortTimestamp(right) - getDeviceSortTimestamp(left));

    return c.json({
      success: true,
      devices: devices.map(d => ({
        deviceId: d.deviceId,
        employeeTeam: employeeTeamForDevice(d.deviceId),
        vmRecovery: vmRecoveryForDevice(d.deviceId),
        attachedDevices: MANAGED_DEVICE_REGISTRY.find(
          device => device.deviceId === d.deviceId
        )?.registeredDevices?.map(device => ({
          deviceId: device.deviceId,
          displayName: device.displayName,
          platform: device.platform,
        })),
        deviceName: d.deviceName,
        desktopLabel: employeeTeamForDevice(d.deviceId)
          ? getEmployeeDesktopLabel(d.deviceName, d.platform)
          : d.deviceName,
        isDemoComputer: (() => {
          const entry = MANAGED_DEVICE_REGISTRY.find(device => device.deviceId === d.deviceId);
          return entry?.sourceAccess === 'demo-only' || entry?.tags?.includes('demo') === true;
        })(),
        agentEmailBoxes: d.agentEmailBoxes,
        platform: d.platform,
        specs: d.specs,
        enabled: d.enabled,
        shared: d.shared,
        registrationType: d.registrationType,
        scopeType: d.scopeType,
        scopeId: d.scopeId,
        companyId: d.companyId,
        organizationId: d.organizationId,
        teamId: d.teamId,
        tags: d.tags,
        registeredAt: d.registeredAt,
        lastUpdated: d.lastUpdated,
        lastSeen: d.lastSeen,
        lastDesktopFrameUrl: d.lastDesktopFrameUrl ?? buildLatestDesktopFrameUrl(d.deviceId),
        lastDesktopFrameUpdatedAt: d.lastDesktopFrameUpdatedAt ?? d.lastSeen ?? d.lastUpdated,
        isHealthy: d.isHealthy,
        managedWorkspaces: d.managedWorkspaces,
      })),
      totalDevices: devices.length,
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

// ======================================================================// PUSH NOTIFICATION DEVICE REGISTRATION (KV STORAGE)
// ======================================================================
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

app.route(
  '/',
  createPushNotificationManagementWorker(createPushNotificationManagementWorkerDependencies())
);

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

const NOTIFICATION_RECIPIENT_EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/i;

function normalizeNotificationRecipientEmails(
  value: readonly string[] | null | undefined
): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const unique = new Set<string>();
  for (const entry of value) {
    if (typeof entry !== 'string') {
      continue;
    }
    const normalized = entry.trim().toLowerCase();
    if (!normalized || !NOTIFICATION_RECIPIENT_EMAIL_PATTERN.test(normalized)) {
      continue;
    }
    unique.add(normalized);
  }
  return Array.from(unique);
}

async function resolveAuthorizedNotificationRecipients(
  env: Env,
  authenticatedUser: AuthenticatedContextUser,
  recipientEmails?: readonly string[] | null,
  source?: { deviceId: string; agentId?: string }
): Promise<Array<{ userId: string; email: string }>> {
  const authenticatedUserId =
    typeof authenticatedUser.id === 'string' ? authenticatedUser.id.trim() : '';
  const authenticatedUserEmail =
    typeof authenticatedUser.email === 'string' ? authenticatedUser.email.trim().toLowerCase() : '';
  if (!authenticatedUserId) {
    return [];
  }

  const requestedRecipientEmails = normalizeNotificationRecipientEmails(recipientEmails);
  if (source) {
    const recipients: Array<{ userId: string; email: string }> = [];
    const emails = requestedRecipientEmails.length
      ? requestedRecipientEmails
      : [authenticatedUserEmail];
    for (const email of emails) {
      if (!email || !(await acceptedTeamNotificationRecipient(env, source, email))) continue;
      const userId = email === authenticatedUserEmail
        ? authenticatedUserId
        : (await env.EMAIL_TO_USER_ID.get(email))?.trim();
      if (userId) recipients.push({ userId, email });
    }
    return recipients;
  }
  if (requestedRecipientEmails.length === 0) {
    return authenticatedUserEmail
      ? [{ userId: authenticatedUserId, email: authenticatedUserEmail }]
      : [];
  }

  const actorMemberships = await withImplicitCompanyMembership(
    env,
    authenticatedUser,
    await listCompanyMembershipsForUser(env, authenticatedUserId)
  );
  const allowedCompanyIds = new Set(
    actorMemberships
      .map(membership => normalizeCompanyDomain(membership.companyId || ''))
      .filter((companyId): companyId is string => Boolean(companyId && companyId.length > 0))
  );

  const resolvedRecipients: Array<{ userId: string; email: string }> = [];
  const seenUserIds = new Set<string>();

  for (const recipientEmail of requestedRecipientEmails) {
    if (recipientEmail === authenticatedUserEmail) {
      if (!seenUserIds.has(authenticatedUserId)) {
        seenUserIds.add(authenticatedUserId);
        resolvedRecipients.push({ userId: authenticatedUserId, email: authenticatedUserEmail });
      }
      continue;
    }

    const recipientUserId = (await env.EMAIL_TO_USER_ID.get(recipientEmail))?.trim();
    if (!recipientUserId || seenUserIds.has(recipientUserId)) {
      continue;
    }

    const recipientMemberships = await withImplicitCompanyMembership(
      env,
      { id: recipientUserId, email: recipientEmail } as AuthenticatedContextUser,
      await listCompanyMembershipsForUser(env, recipientUserId)
    );
    const sharesAuthorizedCompany = recipientMemberships.some(membership => {
      const companyId = normalizeCompanyDomain(membership.companyId || '');
      return companyId !== null && allowedCompanyIds.has(companyId);
    });
    if (!sharesAuthorizedCompany) {
      continue;
    }

    seenUserIds.add(recipientUserId);
    resolvedRecipients.push({ userId: recipientUserId, email: recipientEmail });
  }

  return resolvedRecipients;
}

export function createPushNotificationManagementWorkerDependencies(): PushNotificationManagementWorkerDependencies {
  return {
    requireAuth,
    hashToken,
    generateDeviceId,
    getExistingCreatedAt: (c, userId, deviceId) =>
      getExistingCreatedAt(c as WorkerContext, userId, deviceId),
    resolveAuthorizedNotificationRecipients: (env, authenticatedUser, recipientEmails, source) =>
      resolveAuthorizedNotificationRecipients(
        env as Env,
        authenticatedUser as AuthenticatedContextUser,
        recipientEmails,
        source
      ),
    resolveFcmServiceAccount: env => resolveFcmServiceAccount(env as Env),
    resolveWebPushPublicKey: env => resolveWebPushPublicKey(env as Env),
    buildAPNsPayload: payload => buildAPNsPayload(payload),
    sendAPNsNotification: (env, deviceToken, apnsPayload, apnsEnvironment) =>
      sendAPNsNotification(env as Env, deviceToken, apnsPayload as APNsPayload, apnsEnvironment),
    sendFcmNotification: (env, deviceToken, payload) =>
      sendFcmNotification(env as Env, deviceToken, payload),
    sendWebPushNotification: (env, endpoint, payload, webPushKeys) =>
      sendWebPushNotification(env as Env, endpoint, payload, webPushKeys),
    pushDevicePrefix: PUSH_DEVICE_PREFIX,
    pushUserDevicesPrefix: PUSH_USER_DEVICES_PREFIX,
    pushTokenToDevicePrefix: PUSH_TOKEN_TO_DEVICE_PREFIX,
    pushLatestNotificationPrefix: 'push-latest-notification:',
  };
}

export const createAuthenticatedPublicApiWorkerDependencies = (): {
  requireAuth: MiddlewareHandler;
} => ({
  requireAuth,
});

/** Reuse the device-list's authenticated subject and membership boundary. */
export const authorizeChatStarScope = async (
  context: Context,
  choice: { deviceId: string }
): Promise<boolean> => {
  const c = context as WorkerContext;
  const user = c.get('authenticatedUser') as AuthenticatedContextUser | undefined;
  if (!user?.id) return false;
  const acting = await resolveCurrentDeviceActingContext(c, user);
  const managed = (await listManagedRegistryDevicesForUser(c.env, acting.subject)).find(
    device => device.deviceId === choice.deviceId
  );
  if (managed) return true;
  const personalRaw = await c.env.USER_TUNNELS.get(acting.subject.id, 'text');
  if (personalRaw) {
    let personal: UserTunnelRecord | null = null;
    try {
      personal = JSON.parse(personalRaw) as UserTunnelRecord;
    } catch {
      /* Fail closed for malformed registration. */
    }
    const device = personal
      ? getEnabledDevices(personal).find(entry => entry.deviceId === choice.deviceId)
      : undefined;
    if (device) return true;
  }
  const scoped = await listScopedSharedDevicesForMemberships(c.env, acting.memberships);
  return scoped.some(device => device.deviceId === choice.deviceId);
};
