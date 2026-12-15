import { isComputerId, type SessionPrincipal } from '../services/authorization-service';
import { validateWebHandoff, issueWebHandoff, redeemWebHandoff, cancelWebHandoff } from '../auth/desktop-web-handoff';
import { isDeviceDirectoryInventory } from '@aglit-ai/types/device-registration';
import type { NativeBuiltinContext } from '../auth/native-builtin-context';
import { accountAuthProviders, AuthProviderError, type AccountAuthIdentity } from '../auth/provider-spi';
import { deploymentPolicy, secureAuthUrl, selfHostedIdentityProvisioningAllowed, type DeploymentEnv } from '../auth/deployment';
import { confirmHumanSession, gatePasskeyLogin, handlePasskeyPublic, handlePasskeyAccount } from './passkey-routes';
import { accountPasskeyPolicy, accountSessionCutoff, listActiveAccountSessions, revokeOtherAccountSessions, truncateIpAddress, updateAccountOAuthRefreshBinding, type SessionActivity } from '../services/passkey-service';
import { summarizeClientEdgeLocation } from './remote-access/client-edge-location';
import { EmailLoginError, requestEmailLoginChallengeCode, verifyEmailLoginChallengeCode, normalizeEmailAddress, isValidEmailLoginCode } from './email-login-shared';
import { enrolledComputerIdentities, enrolledComputerIdentity, isProjectPhoneDeviceId } from './computer-identity';
import { getTeamManagementActor, hasHumanAccountSession } from './team-management-access';
import { isDeviceHeartbeat } from './device-telemetry';
import { accountLoginAllowed } from './account-login-access';
import { createPublicKey, createHash } from 'node:crypto';
import { accountTeamDirectory, accountTeams, computerTransferDirectory, defaultAccountTeam, type TeamDefinition } from './team-access-catalog';
import { hostedRelayDesktopConnected, updateHostedRelayEnrollment, type HostedRelayBindings } from './remote-access/hosted-relay-routing';
import { registeredTailscaleOrigin, type PrivateDeviceTransportEnv } from './remote-access/private-device-transport';
import { extractBearerCredential } from './bearer-credential';
/**
 * Public API - Cloudflare Worker for User Management Service
 *
 * This worker handles CRUD operations for user data using Cloudflare KV storage.
 * Built with Hono for optimal Cloudflare Workers performance.
 */

import { handleUserDeviceHeartbeat } from './user-device-heartbeat-handler';
import { handleUpdateUserProfile } from './user-profile-update-handler';
import { acceptedTeamNotificationRecipient } from './team-notification-recipient-policy';
import { buildFcmData } from './fcm-notification-data';
import { getCachedAPNsProviderToken } from './apns-provider-token-cache';
import { buildDeterministicDeviceApiOrigin } from './remote-access/device-registry';
import { loadAccountSignedOutAt, mergeDeviceTelemetry } from './device-telemetry';
import { loadCurrentDeviceTelemetries, writeCurrentDeviceTelemetry } from './device-telemetry-store';
import { authorizedDevicesInTeam } from './remote-access/team-device-access';
import { globalRemoteDeviceKey } from './global-device-registration-key';
import {
  isNoDeviceReviewLoginEmail,
} from './review-login-accounts';

import {
  type APNsEnvironment,
  CreateUserWithOAuthRequest,
  PushNotificationPayload,
  RegisteredPushDevice,
  UpdateUserRequest,
  User,
  getAllowedLocalAppOrigins,
  getAllowedLocalDesktopOrigins,
  getAllowedLocalMicrosoftOAuthRedirectUris,
  getAllowedLocalPublicApiOrigins,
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
import { pendingAccountStore, UserInformationService } from '../core/services/user-information-service';
import { withoutAccountTrialPolicy } from '../core/services/account-trial-policy';
import {
  isAccountIdentityView,
  loadOptionalAuthUserProfile,
  shouldLoadOptionalAuthUserProfile,
} from '../services/auth-profile-enrichment';
import {
  AuthorizationService,
  createAuthorizationService,
  PUBLIC_API_REMOTE_AUTH_SESSION_HEADER,
  type SessionRevocationReason,
} from '../services/authorization-service';
import {
  getEmailDomain,
  normalizeCompanyDomain,
  type AuthenticatedScopeUser,
  type MemberRole,
  type ScopeMembershipRecord,
} from '../services/company-scope-access-service';
import { getEmployeeDesktopLabel, remoteDeviceRegistrationSignature } from '@aglit-ai/types/device-registration';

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
  type AgentEmailBox,
  type DeviceRegistration,
  type RegisteredDevicePlatform,
  type RegisteredDeviceSpecs,
  type UserTunnelRecord,
} from './remote-access-device-types';

// Import Cloudflare Workers types
import type { D1Database, DurableObjectNamespace, KVNamespace } from '@cloudflare/workers-types';
import { notificationEventStub, publishAccountRevision, type NotificationEventEnv } from './notification-event-state';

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
  principal?: SessionPrincipal;
};

type Variables = {
  userService: UserInformationService;
  authService: AuthorizationService;
  authenticatedUser?: AuthenticatedContextUser;
  authenticatedActor?: AuthenticatedContextUser;
  authContext?: AuthContext;
  sessionId?: string | null;
  sessionCsrfToken?: string | null;
  verifiedSessionCookieValue?: string | null;
};

interface Env extends DatadogMetricsEnv, DatadogLogsEnv, DeploymentEnv, HostedRelayBindings,
  Pick<PrivateDeviceTransportEnv, 'AGLIT_DEVICE_TRANSPORT_PROVIDER' | 'AGLIT_TAILSCALE_DOMAIN'> {
  /** Server-owned unlicensed login ledger; absent for hosted or licensed runtimes. */
  __aglitReportLogin?: (email: string) => Promise<void>;
  PASSKEY_STATE?: DurableObjectNamespace;
  SESSION_AUTHORITY?: D1Database;
  REALTIME_SESSION_STATE?: DurableObjectNamespace;
  USER_CHAT_STARS?: DurableObjectNamespace;
  USER_OPENED_CHATS?: KVNamespace;
  TEAM_ACCESS_STATE?: DurableObjectNamespace;
  USER_REGISTRY: KVNamespace;
  SCOPED_REMOTE_DEVICES?: KVNamespace;
  EMAIL_TO_USER_ID: KVNamespace;
  USER_TUNNELS: KVNamespace;
  USER_SESSIONS: KVNamespace;
  AGLIT_ARTIFACTS?: import('@cloudflare/workers-types').R2Bucket;
  SUBDOMAIN_REGISTRY: KVNamespace;
  SUBSCRIPTION_REGISTRY: KVNamespace;
  PUSH_DEVICES: KVNamespace;
  ENVIRONMENT: string;
  AGLIT_DEV_WITH_PUBLIC_API?: string;
  GOOGLE_LOGIN_CLIENT_ID?: string;
  GOOGLE_LOGIN_CLIENT_SECRET?: string;
  GOOGLE_LOGIN_IOS_CLIENT_ID?: string;
  __aglitNativeBuiltin?: NativeBuiltinContext;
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
  // APNs Push Notification configuration
  APNS_KEY: string;
  APNS_KEY_ID: string;
  APNS_TEAM_ID: string;
  APNS_USE_SANDBOX?: string;
  AGLIT_DEV_APNS_URL?: string;
  AGLIT_DEV_APNS_TOKEN?: string;
  AGLIT_DEV_APNS_DISTRIBUTION_KEY?: string;
  AGLIT_DEV_APNS_DISTRIBUTION_KEY_ID?: string;
  AGLIT_APNS_TRANSPORT?: Fetcher;
  AGLIT_EMAIL_LOGIN_SIGNING_KEY?: string;
  AGLIT_APP_REVIEW_LOGIN_EMAILS?: string;
  AGLIT_APP_REVIEW_LOGIN_CODE?: string;
  AGLIT_APP_REVIEW_NO_DEVICE_LOGIN_EMAIL?: string;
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
// API-only routes have no undeclared legacy root alias.
export const userManagementApiOnlyApp = new Hono<WorkerEnvironment>({ strict: false });
app.use('*', async (c, next) => {
  initializeInfoLogging(c.env as Env);
  await next();
});

const SAFE_HTTP_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

function accountLoginProfile(user: User) {
  const {
    googleAccessToken: _googleAccess, googleRefreshToken: _googleRefresh,
    appleAccessToken: _appleAccess, appleRefreshToken: _appleRefresh,
    facebookAccessToken: _facebookAccess, xAccessToken: _xAccess, xRefreshToken: _xRefresh,
    microsoftAccessToken: _microsoftAccess, microsoftRefreshToken: _microsoftRefresh,
    ...profile
  } = withoutAccountTrialPolicy(user);
  return profile;
}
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

const normalizeEmployeeId = (value: unknown): string | undefined => {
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
          const employeeId = normalizeEmployeeId(record.employeeId);
          const actualEmail = normalizeDeviceMailboxEmail(record.actualEmail);
          const emailAlias = normalizeAliasGroupEmail(record.emailAlias);
          if (!employeeId && !actualEmail && !emailAlias) {
            return null;
          }
          return {
            ...(employeeId ? { employeeId } : {}),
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

const buildLatestDesktopFrameUrl = (deviceId: string): string => {
  const params = new URLSearchParams({ deviceId });
  return `/remote-access/api/session-assets/sessions/device-latest-frame/desktop/latest.png?${params.toString()}`;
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
  employeeId?: string;
  attachedDevices?: import('@aglit-ai/types/device-registration').DeviceDirectoryEntry[];
  publicKey?: string;
  publicKeyFingerprint?: string;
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
  getStoredDevices(record).filter(d => d.enabled && !isProjectPhoneDeviceId(d.deviceId));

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
    ...(typeof record.employeeId === 'string' && record.employeeId.trim()
      ? { employeeId: record.employeeId.trim() } : {}),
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
  };
};

const SCOPED_REMOTE_DEVICE_BY_DEVICE_INDEX_PREFIX = 'workspace-device:index:device:';
const SCOPED_REMOTE_DEVICE_SCOPE_INDEX_PREFIX = 'workspace-device:index:scope:';
const GLOBAL_REMOTE_DEVICE_LIST_INDEX_KEY = 'workspace-device:index:global:devices';
const REMOTE_DEVICE_HEALTHY_MAX_AGE_MS = 10 * 60 * 1000;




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
    | 'employeeId'
    | 'publicKey'
    | 'publicKeyFingerprint'
    | 'agentEmailBoxes'
    | 'attachedDevices'
    | 'appVersion'
    | 'platform'
    | 'specs'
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
    publicKey: device.publicKey, publicKeyFingerprint: device.publicKeyFingerprint,
    deviceId: normalizedDeviceId,
    deviceName: normalizedDeviceName,
    ...(device.employeeId ? { employeeId: device.employeeId } : {}),
    ...(device.attachedDevices !== undefined ? {attachedDevices:device.attachedDevices} : {}),
    ...(agentEmailBoxes ? { agentEmailBoxes } : {}),
    ...(typeof device.appVersion === 'string' && device.appVersion.trim().length > 0
      ? { appVersion: device.appVersion.trim() }
      : {}),
    ...(platform ? { platform } : {}),
    ...(specs ? { specs } : {}),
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
      }
    | null
    | undefined,
  now = Date.now()
): boolean => {
  const timestamp = getDeviceSortTimestamp(device ?? {});
  return timestamp > 0 && now - timestamp <= REMOTE_DEVICE_HEALTHY_MAX_AGE_MS;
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
async function generateAPNsJWT(env: Pick<Env, 'APNS_KEY' | 'APNS_KEY_ID' | 'APNS_TEAM_ID'>): Promise<string> {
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
  employeeId?: string;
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
    // Spread notification data (employeeId, sessionId, id, toolName, etc.)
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
    const devDistribution = env.ENVIRONMENT === 'development' &&
      getAppleMobileBundleId(env) === 'ai.aglit.mobile.dev' && apnsEnvironment === 'production';
    // Older APNs keys can serve both gateways. With environment-scoped keys,
    // keep distribution-signed Dev tokens separate from debug registrations.
    const key = devDistribution && env.AGLIT_DEV_APNS_DISTRIBUTION_KEY;
    const keyId = devDistribution && env.AGLIT_DEV_APNS_DISTRIBUTION_KEY_ID;
    if (!!key !== !!keyId) throw new Error('Incomplete Dev distribution push credentials');
    const credentials = key && keyId
      ? { APNS_KEY: key, APNS_KEY_ID: keyId, APNS_TEAM_ID: env.APNS_TEAM_ID }
      : env;
    const jwt = await getCachedAPNsProviderToken(credentials, () => generateAPNsJWT(credentials));

    let transportUrl = url;
    const transportHeaders: Record<string, string> = {};
    if ((env.ENVIRONMENT === 'development' || env.AGLIT_DEPLOYMENT_MODE === 'self-hosted') && env.AGLIT_DEV_APNS_URL) {
      const bridge = new URL(env.AGLIT_DEV_APNS_URL);
      if (bridge.protocol !== 'http:' || bridge.hostname !== '127.0.0.1' ||
          bridge.pathname !== '/' || bridge.search || bridge.hash || bridge.username ||
          bridge.password || !env.AGLIT_DEV_APNS_TOKEN) throw new Error('Invalid local APNs transport');
      transportUrl = `${bridge.origin}/3/device/${deviceToken}`;
      transportHeaders['x-aglit-apns-transport'] = env.AGLIT_DEV_APNS_TOKEN;
      if (devDistribution) {
        transportHeaders['x-aglit-dev-apns-environment'] = 'production';
      }
    }
    const send = env.AGLIT_APNS_TRANSPORT?.fetch.bind(env.AGLIT_APNS_TRANSPORT) ?? fetch;
    const response = await send(transportUrl, {
      method: 'POST',
      headers: {
        ...transportHeaders,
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

const normalizeCompanyName = (value: string | null | undefined): string | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const normalized = value.trim().replace(/\s+/g, ' ');
  return normalized.length > 0 ? normalized : null;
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
  if (isNoDeviceReviewLoginEmail(env, authenticatedUser.email?.trim().toLowerCase() || '')) {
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

const resolveCurrentDeviceSubject = (
  c: WorkerContext,
  authenticatedUser: AuthenticatedContextUser,
): AuthenticatedContextUser =>
  (c.get('authContext') as AuthContext | undefined)?.subject ?? authenticatedUser;

const scopedRemoteDeviceScopePrefix = (
  scopeType: 'company' | 'organization' | 'team',
  scopeId: string
): string => `workspace-device:scope:${scopeType}:${scopeId}:`;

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

/** Directory entries select candidates; fresh membership and persisted registration grant access. */
const getAccountTeamDeviceCatalog = async (
  env: Env, user: AuthenticatedContextUser | undefined, requestedDeviceIds?: ReadonlySet<string>
): Promise<{ devices: Array<ScopedRemoteDeviceListRow & { shared: boolean }>; teams: TeamDefinition[] }> => {
  if (!user?.id || !user.email) return { devices: [], teams: [] };
  const actor = { userId: user.id, email: user.email };
  // Persist a versioned migration once; do not keep merging a second catalog.
  const teamsBeforeMigration = await accountTeams(env, actor);
  const defaultTeam = await defaultAccountTeam(env, actor, teamsBeforeMigration);
  let catalog = teamsBeforeMigration;
  if (defaultTeam && defaultTeam.ownerRegistrationVersion !== 1) {
    const legacy = await env.USER_TUNNELS.get<UserTunnelRecord>(user.id, 'json');
    const candidates = legacy ? getEnabledDevices(legacy) : [];
    const devices: { deviceId: string; deviceName: string }[] = [];
    for (let offset = 0; offset < candidates.length; offset += 20) {
      const batch = candidates.slice(offset, offset + 20);
      const identities = await enrolledComputerIdentities(env, batch.map(device => device.deviceId));
      batch.forEach((device, index) => {
        if (identities[index]?.ownerUserId === user.id) devices.push({ deviceId: device.deviceId, deviceName: device.deviceName });
      });
    }
    await accountTeamDirectory(env, { action: 'migrate_personal', actor, devices });
    catalog = await accountTeams(env, actor);
  }
  const teams: TeamDefinition[] = [];
  const allowed = new Set<string>();
  // Each team's current policy and enrolled owner are independent. Bound the
  // parallel work so a large account cannot exhaust the device directory.
  for (let offset = 0; offset < catalog.length; offset += 4) {
    const batch = catalog.slice(offset, offset + 4);
    const authorized = await Promise.all(batch.map(team =>
      authorizedDevicesInTeam(env, team, requestedDeviceIds
        ? team.deviceIds.filter(id => requestedDeviceIds.has(id))
        : team.deviceIds, user.email)));
    batch.forEach((team, index) => {
      const ids = authorized[index];
      if (ids.size || team.ownerUserId === user.id) teams.push(team);
      for (const id of ids) allowed.add(id);
    });
  }
  const ids = [...allowed];
  const devices: Array<ScopedRemoteDeviceListRow & { shared: boolean }> = [];
  for (let offset = 0; offset < ids.length; offset += 20) {
    const batch = await Promise.all(ids.slice(offset, offset + 20).map(id => loadGlobalRemoteDeviceByDeviceId(env, id)));
    for (const row of batch) if (row && row.enabled !== false) devices.push({ ...row, shared: true });
  }
  return { devices, teams };
};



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
function accountSessionActivity(request: Request): SessionActivity {
  const agent = request.headers.get('User-Agent') ?? '';
  const platform = /iPhone|iPad|iPod/i.test(agent) ? 'iOS'
    : /Android/i.test(agent) ? 'Android'
      : /Windows/i.test(agent) ? 'Windows'
        : /Macintosh|Mac OS X/i.test(agent) ? 'macOS'
          : /CrOS/i.test(agent) ? 'ChromeOS'
            : /Linux/i.test(agent) ? 'Linux' : undefined;
  const deviceName = /Edg(?:e|A|iOS)?\//i.test(agent) ? 'Edge'
    : /Firefox\/|FxiOS\//i.test(agent) ? 'Firefox'
      : /Chrome\/|CriOS\//i.test(agent) ? 'Chrome'
        : /Safari\//i.test(agent) ? 'Safari' : undefined;
  const app = /\baglit(?:-ai)?-cli\b/i.test(agent) ? 'CLI'
    : /\baglit-mobile\b/i.test(agent) ? 'Mobile'
      : /\b(?:Electron|aglit-ai-desktop)\//i.test(agent) ? 'Desktop'
        : deviceName ? 'Console/web' : undefined;
  const ipAddress = request.headers.get('CF-Connecting-IP');
  return {
    app,
    platform,
    deviceName: app === 'Console/web' ? deviceName : undefined,
    approximateLocation: summarizeClientEdgeLocation(request),
    // Network prefix only; the full address is never stored with the session.
    ipAddress: truncateIpAddress(ipAddress),
  };
}

export const ensureUserManagementAuthServices = (c: WorkerContext): void => {
  if (c.get('userService') && c.get('authService')) {
    return;
  }
  const userService = new UserInformationService(c.env.USER_REGISTRY, c.env.EMAIL_TO_USER_ID, c.env.TEAM_ACCESS_STATE);
  const authService = createAuthorizationService(c.env, accountSessionActivity(c.req.raw));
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

// Billing is verified by the native stores; auth setup does not construct Stripe services.
export const initializeUserManagementServices = initializeUserManagementAuthServices;

app.use('*', initializeUserManagementServices);

app.use('*', async (c, next) => {
  await next();
  ensureMutableResponse(c);
  // The remote shell also serves /devices, /devices and /chats. Its HTML
  // handler pairs a fresh script nonce with these headers; replacing that policy
  // blocks the bootstrap and React refresh scripts on those route aliases.
  const nonceProtectedHtml = c.res.headers.get('content-type')?.includes('text/html') &&
    /(?:^|;)\s*script-src\s[^;]*'nonce-[A-Za-z0-9+/_=-]+'/.test(c.res.headers.get('content-security-policy') ?? '');
  const preserveExistingSecurityHeaders = c.req.path.startsWith('/remote-access/') || nonceProtectedHtml;
  Object.entries(SECURITY_HEADERS).forEach(([key, value]) => {
    if ((preserveExistingSecurityHeaders || c.req.path.endsWith('/auth/passkeys/page')) && c.res.headers.has(key)) {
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
  let rejectedSessionToken: string | null = null;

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

      const userProfile = shouldLoadOptionalAuthUserProfile(c.req.path, c.req.query('view'))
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
          principal: session.principal,
        },
        { sessionId, csrfToken: session.csrfToken }
      );

      await next();
      return;
    }
  }

  if (sessionId) rejectedSessionToken = sessionId;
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

      const userProfile = shouldLoadOptionalAuthUserProfile(c.req.path, c.req.query('view'))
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
          principal: session.principal,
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

  if (publicSessionId) rejectedSessionToken = publicSessionId;

  // Fall back to Google OAuth bearer token authentication
  // authHeader already defined above
  if (!bearerToken && rejectedSessionToken) {
    // Tell the signed-out device why, instead of a generic 401.
    const rejection = await authService.explainSessionRejection(rejectedSessionToken);
    console.warn('[Auth] Account session rejected', { reason: rejection.reason, path: c.req.path });
    return c.json({ error: 'Unauthorized', code: 'account_session_rejected', ...rejection }, 401);
  }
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
  if (!deploymentPolicy(c.env).builtinIds.includes('google')) return c.json({error:'auth_provider_not_enabled'},401);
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
    if (existing?.provider === 'oidc') return c.json({error:'explicit_account_link_required'},403);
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
  const accountPolicy = await accountPasskeyPolicy(c.env, authenticatedUser.email);
  const linkedGoogleAccount = googleUserInfo.verified_email && googleUserInfo.id && c.env.PASSKEY_STATE && !c.env.SESSION_AUTHORITY
    ? await userService.getUserByOAuthSubject('google', googleUserInfo.id)
    : null;
  if (accountPolicy.sessionAllowed === false ||
      (linkedGoogleAccount && linkedGoogleAccount.email.toLowerCase() !== authenticatedUser.email.toLowerCase() &&
       !(await accountSessionCutoff(c.env, linkedGoogleAccount.email)).allowed)) {
    return c.json({ error: 'Sign in again to establish an account session.', code: 'account_session_required' }, 401);
  }
  if (accountPolicy.enabled) {
    return c.json({ error: 'Passkey verification required. Sign in to Aglit again.', code: 'passkey_required' }, 401);
  }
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
  buildRouteMatcher('POST', /^\/auth\/web-handoff\/redeem$/),
  buildRouteMatcher('GET', /^\/oauth\/microsoft\/client-config$/),
  buildRouteMatcher('GET', /^\/oauth\/x\/client-config$/),
  buildRouteMatcher('GET', /^\/oauth\/x\/request-token$/),
  buildRouteMatcher('OPTIONS', /^\/auth\/session\/sync$/),
  buildRouteMatcher('POST', /^\/auth\/session\/sync$/),
  buildRouteMatcher('GET', /^\/workspace-branding\/logo$/),
  buildRouteMatcher('HEAD', /^\/workspace-branding\/logo$/),
  buildRouteMatcher('GET', /^\/api\/workspace-branding\/logo$/),
  buildRouteMatcher('HEAD', /^\/api\/workspace-branding\/logo$/),
  buildRouteMatcher('POST', /^\/auth\/passkeys\/(?:options|verify|complete)$/),
  buildRouteMatcher('GET', /^\/auth\/passkeys\/page$/),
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
  'aglit-ai-staging://oauth/google/callback',
  'aglit-ai-staging://oauth/facebook/callback',
  'aglit-ai-staging://oauth/microsoft/callback',
  'aglit-ai-staging://oauth/x/callback',
]);

const normalizeCustomOauthRedirectUri = (parsed: URL): string =>
  `${parsed.protocol}//${parsed.host}${parsed.pathname}`.replace(/\/+$/, '');

const isAllowedOauthRedirectUri = (redirectUri: string, env: Env): boolean => {
  try {
    const parsed = new URL(redirectUri);
    const configuredOrigin = env.AGLIT_APP_ORIGIN ? secureAuthUrl(env.AGLIT_APP_ORIGIN,deploymentPolicy(env).allowLoopback).origin : null;
    const matchesAllowedOrigin = [configuredOrigin, `https://console.${env.DOMAIN_NAME || 'aglit.ai'}`, ...ALLOWED_OAUTH_REDIRECT_ORIGINS].filter((value): value is string => Boolean(value)).some(
      allowedOrigin => new URL(allowedOrigin).origin === parsed.origin
    );
    if (matchesAllowedOrigin) {
      return true;
    }
    if (parsed.protocol === 'aglit-ai:' || parsed.protocol === 'aglit-ai-dev:' || parsed.protocol === 'aglit-ai-staging:') {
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
  // Desktop uses the tools client for monitored Gmail when there is no dedicated
  // Gmail app. Keep the same exact client ID check for exchange and refresh.
  const source = requestedSource?.trim();
  const normalizedRequestedSource =
    source === 'gmail_send' &&
    !env.GOOGLE_GMAIL_SEND_CLIENT_ID?.trim() &&
    !env.GOOGLE_GMAIL_SEND_CLIENT_SECRET?.trim()
      ? 'workspace_full_access'
      : source;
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
app.use('*', async (c,next) => {
  const policy = deploymentPolicy(c.env);
  if ((/^(?:\/api\/users)?\/auth\/email\//.test(c.req.path) && !policy.builtinIds.includes('email')) ||
      (policy.selfHosted && /^(?:\/api\/users)?\/refresh-token$/.test(c.req.path) && policy.builtinIds.length===0))
    return c.json({error:'use_configured_auth_provider'},403);
  return next();
});
// Outer response middleware observes the final canonical passkey outcome. Failed
// persistence and incomplete verification must never be reported as successful login.
app.use('*', async (c, next) => {
  await next();
  if (!c.env.__aglitReportLogin || c.req.method !== 'POST' ||
      c.req.path.replace(/^\/api\/users/, '') !== '/create-with-oauth' || c.res.status !== 201) return;
  const payload = await Promise.resolve().then(() => c.res.clone().json()).catch(() => null) as {
    user?: {email?: unknown}; sessionId?: unknown; csrfToken?: unknown;
  } | null;
  if (!payload || typeof payload.user?.email !== 'string' || !payload.user.email.trim() ||
      typeof payload.sessionId !== 'string' || !payload.sessionId ||
      typeof payload.csrfToken !== 'string' || !payload.csrfToken) return;
  const email = payload.user.email;
  const report = Promise.resolve().then(() => c.env.__aglitReportLogin!(email)).catch(() => {});
  try { c.executionCtx.waitUntil(report); } catch { await report; }
});
app.use('*', gatePasskeyLogin);
app.get('/auth/passkeys/page', handlePasskeyPublic);
app.post('/auth/passkeys/options', handlePasskeyPublic);
app.post('/auth/passkeys/verify', handlePasskeyPublic);
app.post('/auth/passkeys/complete', handlePasskeyPublic);
app.get('/me/passkeys', handlePasskeyAccount);
app.post('/me/passkeys/enroll', handlePasskeyAccount);
app.post('/me/passkeys/disable', handlePasskeyAccount);
app.post('/me/session/confirm', confirmHumanSession);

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

// A mailbox is a Google integration owned by the signed-in Aglit user.
// Never provision the mailbox as a user or issue an Aglit session for it.
userManagementApiOnlyApp.post('/me/oauth/google/mailbox', requireAuth, async c => {
  const context = c.get('authContext');
  if (context?.source !== 'session' || context.isImpersonating) {
    return c.json({ error: 'Account session required' }, 403);
  }
  c.header('Cache-Control', 'no-store');
  const body = await c.req.json<Record<string, unknown>>().catch(() => null);
  if (!body || typeof body !== 'object' || Array.isArray(body) ||
      Object.keys(body).some(key => !['oauthClientId', 'authorizationCode', 'redirectUri', 'refreshToken', 'email'].includes(key)) ||
      Object.values(body).some(value => typeof value !== 'string' || !value.trim()) ||
      typeof body.oauthClientId !== 'string') {
    return c.json({ error: 'Invalid mailbox request' }, 400);
  }
  const { authorizationCode, redirectUri, refreshToken, email } = body;
  const credentials = resolveGoogleLoginOauthCredentials(c.env, body.oauthClientId, 'gmail_send');
  if (!credentials) return c.json({ error: 'Gmail client unavailable' }, 503);
  const auth = c.get('authService');
  try {
    const exchange = typeof authorizationCode === 'string' && typeof redirectUri === 'string' &&
      isAllowedOauthRedirectUri(redirectUri, c.env) && refreshToken === undefined;
    const refresh = typeof refreshToken === 'string' && typeof email === 'string' &&
      authorizationCode === undefined && redirectUri === undefined;
    if (!exchange && !refresh) return c.json({ error: 'Invalid mailbox grant' }, 400);
    const grant = exchange
      ? await auth.exchangeCodeForToken(authorizationCode, credentials.clientId, credentials.clientSecret, redirectUri)
      : await auth.refreshAccessToken(refreshToken as string, credentials.clientId, credentials.clientSecret);
    if (!grant?.accessToken) return c.json({ error: 'Google authorization failed' }, 401);
    const identity = 'userInfo' in grant ? grant.userInfo : await auth.verifyGoogleApiAccessToken(grant.accessToken);
    const address = identity?.verified_email === true && normalizeEmailAddress(identity.email);
    if (!address || (typeof email === 'string' && normalizeEmailAddress(email) !== address)) {
      return c.json({ error: 'Mailbox identity mismatch' }, 403);
    }
    const scopes = grant.scopes ?? [];
    if (!scopes.includes('https://www.googleapis.com/auth/gmail.send')) {
      return c.json({ error: 'Gmail access was not granted' }, 403);
    }
    return c.json({ email: address, accessToken: grant.accessToken, refreshToken: grant.refreshToken,
      expiresIn: grant.expiresIn ?? 3600, scopes });
  } catch {
    return c.json({ error: 'Gmail authorization unavailable' }, 502);
  }
});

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

    if (!isAllowedOauthRedirectUri(redirectUri, c.env)) {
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
    redirectUris: ['aglit-ai://oauth/x/callback', 'aglit-ai-dev://oauth/x/callback', 'aglit-ai-staging://oauth/x/callback'],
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

    if (!isAllowedOauthRedirectUri(callbackUrl, c.env)) {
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


    try {
      return c.json(await requestEmailLoginChallengeCode(c.env, normalizedEmail, resolveClientIp(c.req)));
    } catch (error) {
      if (error instanceof EmailLoginError) return c.json(error.body, error.status as 400 | 401 | 429);
      return c.json({ error: 'Service Unavailable', message: 'Email verification is temporarily unavailable. Please try again later.', reason: 'email_login_delivery_unavailable' }, 503);
    }
  } catch (error) {
    console.error('Email login code request error:', error);
    return c.json(
      {
        error: 'Internal Server Error',
        message: 'Email verification is temporarily unavailable. Please try again later.',
      },
      500
    );
  }
});

// Legacy preflight: every valid email can request a sign-in code.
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

    return c.json({ success: true, eligible: true, companyDomain: null });
  } catch (error) {
    console.error('Email demo eligibility check error:', error);
    return c.json(
      {
        error: 'Internal Server Error',
        message: 'Email verification is temporarily unavailable. Please try again later.',
      },
      500
    );
  }
});

// POST /auth/email/verify-code - Verify one-time code and create a user session
app.post('/auth/email/verify-code', async c => {
  try {
    const requestBody = (await c.req.json().catch(() => ({}))) as { email?: string; code?: string; computerId?: string };
    if (requestBody.computerId !== undefined && !isComputerId(requestBody.computerId))
      return c.json({ error: 'Invalid computer identity' }, 400);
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

    if (!isValidEmailLoginCode(normalizedCode)) {
      return c.json(
        {
          error: 'Bad Request',
          message: 'A valid 6-digit code is required.',
        },
        400
      );
    }


    const emailAdapter = accountAuthProviders(c.env, async id => {
      if (id !== 'email') throw new AuthProviderError('auth_provider_mismatch');
    try {
      await verifyEmailLoginChallengeCode(c.env, normalizedEmail, normalizedCode, resolveClientIp(c.req));
    } catch (error) {
      if (error instanceof EmailLoginError) return c.json(error.body, error.status as 400 | 401 | 429);
      throw error;
    }

      return {provider:'email',userEmail:normalizedEmail,userId:normalizedEmail};
    }).get('email');
    const emailIdentity = await emailAdapter.authenticate({flow:'native',payload:{email:normalizedEmail,code:normalizedCode}});
    if (emailIdentity instanceof Response) return emailIdentity;

    const userService = c.get('userService');
    const authService = c.get('authService');
    let user = await userService.getUserByEmail(normalizedEmail);
    if (user?.provider === 'oidc') return c.json({error:'explicit_account_link_required'},409);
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
        `email_${crypto.randomUUID()}`,
        true
      );
      user = createResult.user;
    }

    const session = await authService.createSession(user, {
      principal: requestBody.computerId ? { computerId: requestBody.computerId } : 'human',
    });
    const emailRefresh = await authService.createEmailSessionRefreshToken(session);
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
        user: accountLoginProfile(user),
        sessionId: authService.toSessionCookieValue(session),
        csrfToken: session.csrfToken,
        refreshToken: emailRefresh.refreshToken,
        expiresAt: session.expiresAt,
        message: 'User authenticated successfully',
        authMethod: 'email_code',
      },
      201
    );
  } catch (error) {
    if (error instanceof AuthProviderError) return c.json({error:error.code},error.status);
    console.error('Email login code verification error:', error);
    // The one-time code may already have been consumed before session creation failed.
    return c.json(
      {
        error: 'Internal Server Error',
        message: 'Sign-in could not finish. Request a new code and try again.',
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
      computerId?: string;
      connectGoogleWorkspace?: boolean;
    };
    if (requestBody.computerId !== undefined && !isComputerId(requestBody.computerId))
      return c.json({ error: 'Invalid computer identity' }, 400);

    const authService = c.get('authService');
    const userService = c.get('userService');

    const verifyNative = async (): Promise<AccountAuthIdentity | Response> => {
    // Resolve user info based on provider
    let userEmail: string;
    let verifiedEmail = false;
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
        c.env.__aglitNativeBuiltin?.provider === 'apple' ? [c.env.APPLE_CLIENT_ID].filter((s): s is string => Boolean(s)) : validAudiences,
        c.env.__aglitNativeBuiltin?.provider === 'apple' ? c.env.__aglitNativeBuiltin.nonce : undefined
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
      verifiedEmail = appleUserInfo.emailVerified === true;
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

          // Native Apple authorization has no redirect URI. Use the verified
          // token audience so older mobile clients cannot supply a web callback.
          const appleRedirectUri =
            tokenExchangeClientId === getAppleMobileBundleId(c.env)
              ? undefined
              : requestBody.redirectUri || `${c.env.AGLIT_APP_ORIGIN || `https://console.${c.env.DOMAIN_NAME || 'aglit.ai'}`}/auth/apple/callback`;

          const tokenResult = await authService.exchangeAppleAuthorizationCode(
            authorizationCode,
            tokenExchangeClientId,
            clientSecret,
            appleRedirectUri
          );

          const grantIdentity = tokenResult?.idToken
            ? await authService.verifyAppleIdentityToken(tokenResult.idToken, tokenExchangeClientId)
            : null;
          if (tokenResult && grantIdentity?.id === appleUserInfo.id) {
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

      if (normalizedRedirectUri && !isAllowedOauthRedirectUri(normalizedRedirectUri, c.env)) {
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
        verifiedEmail = googleUserInfo.verified_email === true;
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
        const linkedGoogleAccount = googleUserInfo.verified_email && googleUserInfo.id && c.env.PASSKEY_STATE && !c.env.SESSION_AUTHORITY
          ? await userService.getUserByOAuthSubject('google', googleUserInfo.id)
          : null;
        if (!(await accountSessionCutoff(c.env, googleUserInfo.email)).allowed ||
            (linkedGoogleAccount && linkedGoogleAccount.email.toLowerCase() !== googleUserInfo.email.toLowerCase() &&
             !(await accountSessionCutoff(c.env, linkedGoogleAccount.email)).allowed)) {
          return c.json({ error: 'Sign in again to establish an account session.', code: 'account_session_required' }, 401);
        }

        userEmail = googleUserInfo.email;
        verifiedEmail = googleUserInfo.verified_email === true;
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
          normalizedRedirectUri ?? undefined,
          c.env.__aglitNativeBuiltin?.provider === 'google' ? c.env.__aglitNativeBuiltin.codeVerifier : undefined,
          c.env.__aglitNativeBuiltin?.provider === 'google' ? c.env.__aglitNativeBuiltin.nonce : undefined,
          c.env.__aglitNativeBuiltin?.provider === 'google' ? c.env.__aglitNativeBuiltin.reportGoogleFailure : undefined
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
        verifiedEmail = googleUserInfo.verified_email === true;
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

      if (!isAllowedOauthRedirectUri(normalizedRedirectUri, c.env)) {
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

      if (!facebookId) {
        return c.json(
          {
            error: 'Bad Request',
            message:
              'Facebook did not provide an account ID.',
          },
          400
        );
      }

      userEmail = facebookEmail ?? '';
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

      if (!isAllowedOauthRedirectUri(normalizedRedirectUri, c.env)) {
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

      if (!tokenResult?.accessToken || !tokenResult.userInfo?.id) {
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

        if (!isAllowedOauthRedirectUri(normalizedRedirectUri, c.env)) {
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
      verifiedEmail = Boolean(xEmail);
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

    return { provider, userEmail, emailVerified: verifiedEmail, userId, firstName, lastName, accessToken, refreshToken, expiresIn, scopes,
      appleSignInClientId, xUsername, usedNativeGoogleLoginIdentityToken };
    };
    const providerAdapter = accountAuthProviders(c.env, async () => verifyNative()).get(requestBody.provider);
    const authenticated = await providerAdapter.authenticate({flow:'native',payload:requestBody});
    if (authenticated instanceof Response) return authenticated;
    let { provider, userEmail, userId, firstName, lastName, accessToken, refreshToken, expiresIn, scopes,
      appleSignInClientId, xUsername, usedNativeGoogleLoginIdentityToken } = authenticated;

    // ==================== Common User Creation/Update Logic =============
    const normalizedUserEmail = normalizeEmailAddress(userEmail);
    const hosted = !deploymentPolicy(c.env).selfHosted;
    const profileOnly = provider === 'facebook' || provider === 'microsoft';
    if (!normalizedUserEmail && !(hosted && profileOnly)) {
      return c.json(
        {
          error: 'Bad Request',
          message: 'OAuth provider did not return a valid email.',
        },
        400
      );
    }
    userEmail = normalizedUserEmail ?? '';
    const subjectAccount = await userService.getUserByOAuthSubject(provider, userId);
    const subjectOnly = profileOnly ||
      (provider === 'x' && userEmail === buildSyntheticXEmail(userId));
    if (hosted && provider === 'x' && subjectAccount?.email === buildSyntheticXEmail(userId))
      userEmail = subjectAccount.email;
    if (subjectAccount && subjectAccount.email !== userEmail && authenticated.emailVerified === true)
      return c.json({ error: 'explicit_account_link_required', message: 'Sign in with your original account to link a different email.' }, 409);
    if (authenticated.emailVerified !== true) {
      if (subjectAccount) userEmail = subjectAccount.email;
      else if (hosted && subjectOnly) {
        if (profileOnly && normalizedUserEmail && (await userService.getUserByEmail(userEmail) ||
            (c.env.TEAM_ACCESS_STATE && await pendingAccountStore(c.env.TEAM_ACCESS_STATE, userEmail).pendingAccount(userEmail, 'lookup'))))
          return c.json({ error: 'email_verification_required', message: 'Choose email sign-in and verify the code to use the account for this address.' }, 403);
        if (profileOnly) userEmail = `${createHash('sha256').update(userId).digest('hex')}@users.${provider}.aglit.local`;
      } else return c.json({ error: 'email_verification_required', message: 'Choose email sign-in to verify this address.' }, 403);
    }
    const hostedSignup = hosted && (authenticated.emailVerified === true || subjectOnly || !!subjectAccount);
    if (!hostedSignup && !await accountLoginAllowed(c.env, userEmail) &&
        !selfHostedIdentityProvisioningAllowed(c.env, userEmail, authenticated.emailVerified === true))
      return c.json({ error: 'Invitation required', message: 'Ask a team administrator for an invitation.' }, 403);

    // Check if user already exists
    let user = subjectAccount ?? await userService.getUserByEmail(userEmail);
    if (user && authenticated.emailVerified !== true && !subjectAccount)
      return c.json({ error: 'explicit_account_link_required' }, 409);
    const userAlreadyExists = !!user;
    if (user?.provider === 'oidc') return c.json({error:'explicit_account_link_required'},409);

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
        userId,
        authenticated.emailVerified === true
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
    const googleAccessTokenExchange = provider === 'google' && !usedNativeGoogleLoginIdentityToken &&
      Boolean(requestBody.accessToken);
    // A person's own provider sign-in is a human session. Only a computer's own sign-in
    // (shared with the agents on it) and a native non-browser runtime are not.
    const computerId = c.env.__aglitNativeBuiltin?.computerId ?? requestBody.computerId;
    const principal: SessionPrincipal | undefined = computerId ? { computerId }
      : c.env.__aglitNativeBuiltin?.browserSession === false ? undefined : 'human';
    const session = await authService.createSession(user, { principal });
    const returnProviderTokens = !googleAccessTokenExchange && (!computerId ||
      (provider === 'google' && requestBody.connectGoogleWorkspace === true && Boolean(accessToken)));
    const nativeGoogleSessionRefresh = usedNativeGoogleLoginIdentityToken
      ? await authService.createEmailSessionRefreshToken(session)
      : null;
    const effectiveRefreshToken = googleAccessTokenExchange ? undefined :
      provider === 'google'
        ? nativeGoogleSessionRefresh?.refreshToken || refreshToken || user.googleRefreshToken
        : provider === 'apple'
          ? refreshToken || user.appleRefreshToken
          : provider === 'x'
            ? refreshToken || user.xRefreshToken
            : provider === 'microsoft'
              ? refreshToken || user.microsoftRefreshToken
              : undefined;
    if (refreshToken && effectiveRefreshToken === refreshToken && c.env.PASSKEY_STATE && !c.env.SESSION_AUTHORITY) {
      const binding = await updateAccountOAuthRefreshBinding(c.env, user.email, session, { provider, refreshToken }, 'issue');
      if (!binding.allowed) return c.json({ error: 'Sign-in session could not be established' }, 503);
    }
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

    const persistSessionTokens = authService
      .storeSessionTokens(session.sessionId, {
        accessToken: effectiveAccessToken,
        refreshToken: effectiveRefreshToken,
        expiresInSeconds: effectiveExpiresInSeconds,
        expiresAt: nativeGoogleSessionRefresh?.expiresAt || effectiveAccessTokenExpiresAt,
      })
      .catch(error => {
        if (c.env.__aglitNativeBuiltin) throw Error('native_session_persistence_failed');
        console.warn('[Hono] Failed to persist session tokens for user', user.email, error);
      });

    if (executionCtx && typeof executionCtx.waitUntil === 'function') {
      executionCtx.waitUntil(persistSessionTokens);
    } else {
      await persistSessionTokens;
    }
    if (c.env.__aglitNativeBuiltin) {
      // The browser callback enters through the ordinary verifier/admission/passkey
      // path above. Capture only; the outer callback must await the full passkey
      // response middleware before approving its native transaction.
      await persistSessionTokens;
      if (provider !== c.env.__aglitNativeBuiltin.provider) throw Error('native_provider_mismatch');
      await c.env.__aglitNativeBuiltin.capture({sessionId: authService.toSessionCookieValue(session),
        csrfToken: session.csrfToken, user: {id: user.id, email: user.email, firstName: user.firstName ?? '', lastName: user.lastName ?? '', provider}, expiresAt: session.expiresAt});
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

    infoLog('🍪 [OAuth] Setting host-scoped session cookie');
    infoLog('🍪 [OAuth] Setting CSRF cookie');

    c.header('Set-Cookie', sessionCookie);
    c.header('Set-Cookie', csrfCookie, { append: true });

    if (returnProviderTokens && effectiveAccessToken) {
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

    if (returnProviderTokens && effectiveRefreshToken) {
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

    if (returnProviderTokens && effectiveAccessTokenExpiresAt) {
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

    const response = {
      user: accountLoginProfile(user),
      sessionId: authService.toSessionCookieValue(session),
      message: 'User authenticated successfully',
      sessionExpiresAt: session.expiresAt,
      accessToken: returnProviderTokens ? effectiveAccessToken : undefined,
      refreshToken: returnProviderTokens ? effectiveRefreshToken : undefined,
      expiresIn: effectiveExpiresInSeconds, // Include token expiry for accurate session management
      accessTokenExpiresAt: effectiveAccessTokenExpiresAt,
      scopes,
      csrfToken: session.csrfToken,
    };

    return c.json(response, 201);
  } catch (error) {
    if (error instanceof AuthProviderError) return c.json({error:error.code},error.status);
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

    if (authProvider !== 'email' && authProvider !== 'google' && authProvider !== 'apple' &&
        authProvider !== 'microsoft' && authProvider !== 'x') {
      return c.json({ error: 'Bad Request', message: 'Unsupported refresh provider' }, 400);
    }

    const authService = c.get('authService');
    const userService = c.get('userService');
    const priorSessionToken = c.req.header(PUBLIC_API_REMOTE_AUTH_SESSION_HEADER) ||
      authService.extractSessionFromCookie(c.req.header('Cookie') ?? null) || undefined;

    if (authProvider === 'email' || refreshToken.startsWith('aglit_email_refresh_')) {
      const previous = await authService.consumeEmailSessionRefreshToken(refreshToken, priorSessionToken);
      if (!previous) {
        if (priorSessionToken && !await authService.validateSession(priorSessionToken, { throwOnUnavailable: true })) {
          return c.json({ error: 'Invalid or expired account session', code: 'account_session_required' }, 401);
        }
        return c.json({ error: 'Unauthorized', message: 'Invalid or expired refresh token' }, 401);
      }
      const user = await userService.getUserByEmail(previous.email);
      if (!user || user.id !== previous.userId) {
        return c.json(
          { error: 'Unauthorized', message: 'Refresh token user no longer exists' },
          401
        );
      }
      const session = await authService.createSession(user, { renewSession: previous });
      const rotated = await authService.createEmailSessionRefreshToken(session);
      await authService.storeSessionTokens(session.sessionId, {
        refreshToken: rotated.refreshToken,
        expiresAt: rotated.expiresAt,
      });
      const signedSession = authService.toSessionCookieValue(session);
      if (!await authService.validateSession(signedSession, { throwOnUnavailable: true })) {
        return c.json({ error: 'Invalid or expired account session', code: 'account_session_required' }, 401);
      }
      const isSecure = isSecureRequest(c.req.url);
      c.header(
        'Set-Cookie',
        `${authService.getSessionCookieName()}=${signedSession}; ${authService.getSecureCookieOptions({ secure: isSecure, sameSite: 'Lax' })}`
      );
      c.header(
        'Set-Cookie',
        `${authService.getCsrfCookieName()}=${encodeURIComponent(session.csrfToken)}; ${authService.getCsrfCookieOptions({ secure: isSecure, sameSite: 'Lax' })}`,
        { append: true }
      );
      return c.json({
        success: true,
        sessionId: signedSession,
        csrfToken: session.csrfToken,
        refreshToken: rotated.refreshToken,
        sessionExpiresAt: session.expiresAt,
        expiresIn: 24 * 60 * 60,
        user: accountLoginProfile(user),
      });
    }

    const prior = priorSessionToken ? await authService.validateSession(priorSessionToken, { throwOnUnavailable: true }) : null;
    if (priorSessionToken && !prior) {
      return c.json({ error: 'Invalid or expired account session', code: 'account_session_required' }, 401);
    }

    let result: {
      accessToken: string;
      refreshToken?: string;
      expiresIn?: number;
      scopes?: string[];
    } | null = null;
    let providerVerifiedEmail: string | undefined;
    let providerEmailHint: string | undefined;
    let googleIdentity: Awaited<ReturnType<AuthorizationService['verifyGoogleApiAccessToken']>> = null;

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
      let verifiedAppleSubject: string | undefined;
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
          verifiedAppleSubject = appleResult.identity?.id;
          if (appleResult.identity?.emailVerified) {
            providerVerifiedEmail = normalizeEmailAddress(appleResult.identity.email) ?? undefined;
          }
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

      if (verifiedAppleSubject && c.env.PASSKEY_STATE && !c.env.SESSION_AUTHORITY) {
        const account = await userService.getUserByOAuthSubject('apple', verifiedAppleSubject);
        providerVerifiedEmail = account?.email ?? providerVerifiedEmail;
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
      if (result && c.env.PASSKEY_STATE && !c.env.SESSION_AUTHORITY) {
        const identity = await authService.getMicrosoftRefreshIdentity(result.accessToken).catch(() => null);
        const account = identity ? await userService.getUserByOAuthSubject('microsoft', identity.id) : null;
        providerVerifiedEmail = account?.email;
        providerEmailHint = identity?.email ? normalizeEmailAddress(identity.email) ?? undefined : undefined;
      }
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

      const xResult = await authService.refreshXToken(refreshToken, clientId, clientSecret || undefined);
      const subject = xResult?.userInfo?.id?.trim();
      if (subject && c.env.PASSKEY_STATE && !c.env.SESSION_AUTHORITY) {
        const account = await userService.getUserByOAuthSubject('x', subject);
        const confirmedEmail = xResult?.userInfo?.confirmed_email?.trim();
        const syntheticEmail = buildSyntheticXEmail(subject);
        const email = account?.email || confirmedEmail ||
          (!prior || prior.email.toLowerCase() === syntheticEmail ? syntheticEmail : undefined);
        providerVerifiedEmail = email ? normalizeEmailAddress(email) ?? undefined : undefined;
      }
      result = xResult;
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
      const googleResult = await authService.refreshAccessToken(
        refreshToken,
        googleLoginCredentials.clientId,
        googleLoginCredentials.clientSecret
      );
      if (googleResult) {
        googleIdentity = await authService.verifyGoogleApiAccessToken(googleResult.accessToken);
        if (!googleIdentity?.verified_email && googleResult.idToken) {
          googleIdentity = await authService.verifyGoogleLoginIdentityToken(googleResult.idToken, [googleLoginCredentials.clientId]);
        }
      }
      result = googleResult;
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

    const googleAccount = googleIdentity?.verified_email && googleIdentity.id && c.env.PASSKEY_STATE && !c.env.SESSION_AUTHORITY
      ? await userService.getUserByOAuthSubject('google', googleIdentity.id)
      : null;
    const verifiedGoogleEmail = googleIdentity?.verified_email ? googleAccount?.email ?? googleIdentity.email : undefined;
    const providerEmail = verifiedGoogleEmail ?? providerVerifiedEmail;
    const useAccountRefreshState = c.env.PASSKEY_STATE && !c.env.SESSION_AUTHORITY;
    let storedCredentialEmail: string | undefined;
    if (!providerEmail && !prior && useAccountRefreshState) {
      const requestEmail = typeof userEmail === 'string' ? normalizeEmailAddress(userEmail) : undefined;
      const gmailIdentity = authProvider === 'google'
        ? await authService.verifyGoogleGmailAccessToken(result.accessToken)
        : null;
      const gmailEmailHint = gmailIdentity ? normalizeEmailAddress(gmailIdentity.email) : undefined;
      for (const candidateEmail of new Set([providerEmailHint, gmailEmailHint, requestEmail])) {
        if (!candidateEmail) continue;
        const candidate = await userService.getUserByEmail(candidateEmail);
        const storedRefreshToken = authProvider === 'apple' ? candidate?.appleRefreshToken
          : authProvider === 'microsoft' ? candidate?.microsoftRefreshToken
            : authProvider === 'x' ? candidate?.xRefreshToken : candidate?.googleRefreshToken;
        if (candidate && storedRefreshToken === refreshToken) {
          storedCredentialEmail = candidate.email;
          break;
        }
      }
    }
    const verifiedEmail = providerEmail ?? storedCredentialEmail ?? prior?.email;
    if (useAccountRefreshState && !verifiedEmail) {
      return c.json({ error: 'Invalid or expired account session', code: 'account_session_required' }, 401);
    }
    let oauthRefreshProof: { sessionId: string; sessionGeneration?: string } | undefined;
    if (verifiedEmail && useAccountRefreshState) {
      if (prior && prior.email.toLowerCase() !== verifiedEmail.toLowerCase()) {
        return c.json({ error: 'Invalid or expired account session', code: 'account_session_required' }, 401);
      }
      const binding = await updateAccountOAuthRefreshBinding(c.env, verifiedEmail, prior ?? undefined, {
        provider: authProvider, refreshToken, nextRefreshToken: result.refreshToken,
        verifiedIdentity: Boolean(providerEmail) || (prior !== null &&
          (await authService.getSessionTokens(prior.sessionId))?.refreshToken === refreshToken),
      }, 'refresh');
      if (!binding.allowed) {
        return c.json({ error: 'Invalid or expired account session', code: 'account_session_required' }, 401);
      }
      if (binding.sessionId) {
        oauthRefreshProof = { sessionId: binding.sessionId, sessionGeneration: binding.sessionGeneration };
      }
    }

    infoLog('✅ [Hono] Token refresh successful', { provider: authProvider });

    // Also return user info (with userId) if we can look it up
    // This helps migrate existing sessions to have the public userId
    let user: User | null = null;
    if (verifiedEmail) {
      try {
        user = await userService.getUserByEmail(verifiedEmail);
        // getUserByEmail now auto-migrates users without userId
      } catch (userLookupError) {
        console.warn('⚠️ [Hono] Failed to fetch user info during refresh:', userLookupError);
      }
    }

    if (user && (await accountPasskeyPolicy(c.env, user.email)).enabled) {
      const token = authService.extractSessionFromCookie(c.req.header('Cookie') ?? null) || c.req.header(PUBLIC_API_REMOTE_AUTH_SESSION_HEADER);
      const verified = token ? await authService.validateSession(token, { throwOnUnavailable: true }) : null;
      if (!verified || verified.email.toLowerCase() !== user.email.toLowerCase())
        return c.json({ error: 'Sign in again to verify your passkey.', code: 'passkey_required' }, 401);
    }
    // Sliding account-session renewal for native Google sign-ins. Hosted sessions are
    // 24h signed envelopes; a native client renews by presenting its still-valid
    // session together with a Google refresh that proves the same verified identity.
    // An expired, revoked or mismatched session is never renewed, and logout's Google
    // refresh-token revocation ends renewal. gatePasskeyLogin carries passkey state.
    let renewedSession: { sessionId: string; csrfToken: string; sessionExpiresAt: string } | null = null;
    if (authProvider === 'google' && user && prior && verifiedGoogleEmail) {
      try {
        const email = user.email.toLowerCase();
        if (prior.userId === user.id && prior.email.toLowerCase() === email && verifiedGoogleEmail.toLowerCase() === email) {
          const session = await authService.createSession(user, { renewSession: prior });
          await authService.storeSessionTokens(session.sessionId, {
            accessToken: result.accessToken,
            refreshToken: result.refreshToken || refreshToken,
            expiresInSeconds: result.expiresIn,
          });
          renewedSession = {
            sessionId: authService.toSessionCookieValue(session),
            csrfToken: session.csrfToken,
            sessionExpiresAt: session.expiresAt,
          };
        }
      } catch (renewalError) {
        console.warn('[Hono] Account session renewal skipped during token refresh:', renewalError);
      }
    }
    if ((priorSessionToken && !await authService.validateSession(priorSessionToken, { throwOnUnavailable: true })) ||
        (!priorSessionToken && oauthRefreshProof &&
          await authService.sessionIsRevoked(oauthRefreshProof.sessionId, { throwOnUnavailable: true })) ||
        (useAccountRefreshState && verifiedEmail &&
          !(await accountSessionCutoff(c.env, verifiedEmail, prior ?? oauthRefreshProof)).allowed)) {
      return c.json({ error: 'Invalid or expired account session', code: 'account_session_required' }, 401);
    }
    return c.json({
      accessToken: result.accessToken,
      refreshToken: result.refreshToken, // Return new refresh token if provided
      expiresIn: result.expiresIn,
      scopes: result.scopes,
      success: true,
      user: user ? accountLoginProfile(user) : user, // Retain public userId migration without internal trial policy.
      ...(renewedSession ?? {}),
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
      const session = await authService.createSession(user, { legacyOAuthExchange: true, principal: 'human' });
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

  // Startup only needs the verified account. The usual profile view still
  // includes optional directory data, and both views share the cookie handoff.
  if (isAccountIdentityView(c.req.path, c.req.query('view'))) {
    c.header('Cache-Control', 'private, no-store');
    return c.json({ user: { email: authenticatedUser.email } });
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

  // Compatibility for older clients. Eligibility does not grant access to any computer.
  return c.json({ success: true, eligible: true, companyDomain: null });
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
  if (!hasHumanAccountSession(c))
    return c.json({ error: 'Sign in on your own device to delete your account.' }, 403);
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
    const sessionId = c.get('sessionId') as string | null;

    try {
      await userService.getUser(authenticatedUser.id);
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
      await authService.invalidateSession(sessionId, 'account_deleted');
    }

    return c.json({
      success: true,
      message:
        'Your account has been deleted. Cancel any subscription separately in the App Store or Google Play to stop future billing.',
      deletedUserId: deletionResult.deletedUserId,
      subscriptionCancellationScheduled: false,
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


// Protected native-account bootstrap transport: never exposed as an agent credential tool.
app.post('/me/web-handoff', requireAuth, async c => {
  c.header('Cache-Control', 'no-store');
  try {
    if (!c.env.AGLIT_ARTIFACTS) return c.json({ error: 'web_handoff_unavailable' }, 503);
    if (Number(c.req.header('content-length') || 0) > 40000) return c.json({ error: 'invalid_request' }, 400);
    const raw = await c.req.text();
    if (raw.length > 40000) return c.json({ error: 'invalid_request' }, 400);
    const body = JSON.parse(raw), user = c.get('authenticatedUser');
    if (!user?.id) return c.json({ error: 'account_session_required' }, 401);
    const identity = await enrolledComputerIdentity(c.env, body.deviceId, { requireEnabled: true });
    if (!identity || identity.ownerUserId !== user.id) return c.json({ error: 'device_not_authorized' }, 403);
    const origin = new URL(c.req.url).origin;
    const value = validateWebHandoff(body, origin, identity.publicKey);
    const auth = c.get('authService') as AuthorizationService;
    const sourceId = c.get('sessionId');
    const source = sourceId ? await auth.validateSession(sourceId) : null;
    if (!source) return c.json({ error: 'account_session_required' }, 401);
    if (typeof source.principal === 'object' && source.principal.computerId !== body.deviceId)
      return c.json({ error: 'device_not_authorized' }, 403);
    const sourceSessionId = source.sessionId;
    const ticket = await issueWebHandoff(c.env.AGLIT_ARTIFACTS, value, {
      origin, ownerId: user.id, sourceSessionId, email: source.email,
      sourceExpiresAt: Date.parse(source.expiresAt), passkeyVersion: source.passkeyVersion,
      sessionGeneration: source.sessionGeneration,
      identityFingerprint: identity.publicKeyFingerprint,
    });
    return c.json({ ticket, expiresAt: value.expiresAt });
  } catch { return c.json({ error: 'web_handoff_denied' }, 400); }
});
app.post('/auth/web-handoff/redeem', async c => {
  c.header('Cache-Control', 'no-store'); c.header('Referrer-Policy', 'no-referrer');
  try {
    const origin = new URL(c.req.url).origin;
    if (c.req.header('Origin') !== origin) return c.json({ error: 'invalid_origin' }, 403);
    if (!c.env.AGLIT_ARTIFACTS) return c.json({ error: 'web_handoff_unavailable' }, 503);
    const raw = await c.req.text();
    if (raw.length > 128) return c.json({ error: 'invalid_request' }, 400);
    const body = JSON.parse(raw);
    if (!body || Object.keys(body).join(',') !== 'ticket') return c.json({ error: 'invalid_request' }, 400);
    const auth = c.get('authService') as AuthorizationService;
    const value = await redeemWebHandoff(c.env.AGLIT_ARTIFACTS, body.ticket, origin, async record => {
      if (await auth.sessionIsRevoked(record.sourceSessionId, { throwOnUnavailable: true })) return false;
      const policy = await accountPasskeyPolicy(c.env, record.email, {
        sessionId: record.sourceSessionId, passkeyVersion: record.passkeyVersion, sessionGeneration: record.sessionGeneration,
      });
      const identity = await enrolledComputerIdentity(c.env, record.deviceId, { requireEnabled: true });
      return policy.allowed && policy.sessionAllowed !== false && identity?.ownerUserId === record.ownerId &&
        identity.publicKeyFingerprint === record.identityFingerprint;
    });
    return c.json(value);
  } catch { return c.json({ error: 'web_handoff_expired_or_used' }, 401); }
});
app.delete('/me/web-handoff/:ticket', requireAuth, async c => {
  c.header('Cache-Control', 'no-store');
  try {
    if (!c.env.AGLIT_ARTIFACTS) return c.json({ error: 'web_handoff_unavailable' }, 503);
    const ticket = c.req.param('ticket'), user = c.get('authenticatedUser');
    if (!ticket || !user?.id) return c.json({ error: 'account_session_required' }, 401);
    await cancelWebHandoff(c.env.AGLIT_ARTIFACTS, ticket, user.id);
    return c.json({ canceled: true });
  } catch { return c.json({ error: 'web_handoff_denied' }, 403); }
});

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
    // The browser gets its own sign-in; signing out there must not sign out this app.
    const browserSession = await authService.createBrowserHandoffSession(session);

    return c.json({
      sessionId: authService.toBrowserTransferSessionCookieValue(browserSession),
      csrfToken: browserSession.csrfToken,
      accessToken: session.principal === 'human' ? tokens?.accessToken ?? null : null,
      refreshToken: session.principal === 'human' ? tokens?.refreshToken ?? null : null,
      accessTokenExpiresAt: session.principal === 'human' ? tokens?.expiresAt ?? null : null,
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

app.get('/me/sessions', requireAuth, async c => {
  const context = c.get('authContext');
  const sessionToken = c.get('sessionId');
  if (context?.source !== 'session' || context.isImpersonating || !sessionToken) {
    return c.json({ error: 'An account session is required' }, 403);
  }
  const authService = c.get('authService');
  c.header('Cache-Control', 'no-store');
  try {
    const session = await authService.validateSession(sessionToken, { throwOnUnavailable: true });
    if (!session) return c.json({ error: 'Session is no longer valid' }, 401);
    const observed = await listActiveAccountSessions(c.env, session.email, session);
    const sessions = (await Promise.all(observed.map(async entry =>
      await authService.sessionIsRevoked(entry.sessionId, { throwOnUnavailable: true }) ? null : entry
    ))).filter(entry => entry !== null);
    sessions.sort((left, right) => Number(right.current) - Number(left.current) || (right.lastActivityAt ?? '').localeCompare(left.lastActivityAt ?? ''));
    return c.json({ sessions, bulkSignOutAvailable: canRevokeOtherAccountSessions(c.env, session) });
  } catch {
    return c.json({ error: 'Account session inventory is unavailable' }, 503);
  }
});

function canRevokeOtherAccountSessions(env: Env, session: { sessionGeneration?: string }): boolean {
  return Boolean(env.PASSKEY_STATE && !env.SESSION_AUTHORITY && session.sessionGeneration);
}

async function revokeAccountSignIn(
  authService: AuthorizationService,
  sessionId: string,
  reason: SessionRevocationReason,
  by: string
): Promise<boolean> {
  const tokens = await authService.getSessionTokens(sessionId);
  if (tokens?.refreshToken?.startsWith('aglit_email_refresh_')) {
    await authService.invalidateEmailSessionRefreshToken(tokens.refreshToken);
  }
  return authService.invalidateSession(sessionId, reason, { by });
}

function revocationCaller(c: WorkerContext): string {
  const agent = c.req.header('User-Agent') ?? 'unknown client';
  const origin = c.req.header('Origin');
  return origin ? `${agent} via ${origin}` : agent;
}

app.post('/me/sessions/logout', requireAuth, async c => {
  const context = c.get('authContext');
  const sessionToken = c.get('sessionId');
  if (context?.source !== 'session' || context.principal !== 'human' || context.isImpersonating || !sessionToken) {
    return c.json({ error: 'An account session is required' }, 403);
  }
  const authService = c.get('authService');
  c.header('Cache-Control', 'no-store');
  try {
    const session = await authService.validateSession(sessionToken, { throwOnUnavailable: true });
    if (!session) return c.json({ error: 'Session is no longer valid' }, 401);
    const body = await c.req.json().catch(() => null) as { scope?: unknown; targetSessionId?: unknown } | null;
    if (body?.scope === 'others' && body.targetSessionId === undefined) {
      if (!canRevokeOtherAccountSessions(c.env, session)) return c.json({ error: 'Bulk session revocation unavailable for this sign-in' }, 503);
      if (!await revokeOtherAccountSessions(c.env, session.email, session)) return c.json({ error: 'Session is no longer valid' }, 401);
      return c.json({ success: true });
    }
    const targetSessionId = body?.targetSessionId;
    if (body?.scope !== undefined || typeof targetSessionId !== 'string' || !targetSessionId) {
      return c.json({ error: 'Specify a target session or the other-sessions scope' }, 400);
    }
    if (targetSessionId === session.sessionId) return c.json({ error: 'Use account sign-out for this device' }, 400);
    const observed = await listActiveAccountSessions(c.env, session.email, session);
    if (!observed.some(entry => entry.sessionId === targetSessionId)) return c.json({ error: 'Session not found' }, 404);
    if (!await revokeAccountSignIn(authService, targetSessionId, 'signed_out_from_another_session',
      `session ${session.sessionId.substring(0, 8)}... (${revocationCaller(c)})`))
      return c.json({ error: 'Session revocation unavailable' }, 503);
    return c.json({ success: true });
  } catch {
    return c.json({ error: 'Session revocation unavailable' }, 503);
  }
});

// POST /me/logout - Invalidate current session and clear cookie
app.post('/me/logout', requireAuth, async c => {
  try {
    const authService = c.get('authService') as AuthorizationService;
    const sessionId = c.get('sessionId') as string | null;

    if (sessionId && !await revokeAccountSignIn(authService, sessionId, 'signed_out', revocationCaller(c))) {
      return c.json({ error: 'Session revocation unavailable' }, 503);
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
  if (!hasHumanAccountSession(c))
    return c.json({ error: 'Use computer-scoped registration at /me/devices.' }, 403);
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

  await Promise.all(
    getStoredDevices(existingRecord ?? { userId: authenticatedUser.id })
      .map(device => updateHostedRelayEnrollment(c.env, device.deviceId, authenticatedUser.id, null))
  );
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
  if (!hasHumanAccountSession(c))
    return c.json({ error: 'Use computer-scoped deregistration at /me/devices/:deviceId.' }, 403);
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
userManagementApiOnlyApp.post('/me/devices/:deviceId/heartbeat', requireAuth, handleUserDeviceHeartbeat);

/** Tell this account's open streams (computers and Console tabs) to re-read the list.
 * Best effort: a missed notice only delays a change until that reader reconnects. */
async function publishDevicesChanged(env: WorkerContext['env'], userId: string): Promise<void> {
  try {
    const stub = notificationEventStub(env as NotificationEventEnv, userId);
    const response = await stub?.fetch('https://user.internal/devices-changed', { method: 'POST' });
    if (response && !response.ok) throw Error(`HTTP ${response.status}`);
  } catch (error) {
    console.warn('[UserManagement] Device list change notice failed', {
      userId, error: error instanceof Error ? error.message : String(error),
    });
  }
}

// Desktop runtimes re-read this roster for every private-device channel step
// (several per second across a team), and each read costs a team directory
// call plus per-device KV reads. Overlapping and back-to-back reads by the same
// account share one result for 30 s after it completes, so clients polling every
// few seconds cost one catalog read per window. A removed or disabled computer may
// therefore stay listed for up to 30 s (accepted by Allen, 2026-11-24, after
// pollers drained WORKSPACE_DEVICES reads). Registration writes handled by this
// isolate clear shared results before and after they run; failures are never shared.
const DEVICE_LIST_SHARE_MS = 30_000;
const DEVICE_LIST_SHARE_LIMIT = 500;
type AccountDeviceCatalog = Awaited<ReturnType<typeof getAccountTeamDeviceCatalog>>;
type SharedDeviceList = {
  expiresAt: number;
  catalog: Promise<{ value: AccountDeviceCatalog; elapsedMs: number }>;
  roster?: ReturnType<typeof listAccountDevices>;
  enrollment?: ReturnType<typeof listAccountDevices>;
  full?: ReturnType<typeof listAccountDevices>;
};
const sharedDeviceLists = new Map<string, SharedDeviceList>();
const clearSharedDeviceLists: MiddlewareHandler = async (_c, next) => {
  sharedDeviceLists.clear();
  try { await next(); } finally { sharedDeviceLists.clear(); }
};

/**
 * POST /me/devices
 * Register or update a user-owned device for remote access.
 */
app.post('/me/devices', requireAuth, clearSharedDeviceLists, async c => {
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

    if (!getTeamManagementActor(c) || c.get('authContext')?.source !== 'session')
      return c.json({ error: 'Verified account session required for computer registration' }, 403);
    if (!c.env.SCOPED_REMOTE_DEVICES) return c.json({ error: 'Device identity enrollment unavailable' }, 503);
    const body = (await c.req.json()) as Record<string, unknown>;
    if (!body || Array.isArray(body) || Object.keys(body).some(key =>
      !['deviceId', 'deviceName', 'employeeId', 'publicKey', 'appVersion', 'platform', 'specs', 'agentEmailBoxes', 'attachedDevices', 'enabled'].includes(key)))
      return c.json({ error: 'Invalid or unknown computer registration inputs' }, 400);
    const principal = c.get('authContext')?.principal;
    if (typeof principal === 'object' && principal.computerId !== body.deviceId)
      return c.json({ error: 'Computer session registration scope mismatch' }, 403);
    if ((body.employeeId !== undefined && (typeof body.employeeId !== 'string' || !body.employeeId.trim() || body.employeeId.length > 128)) ||
        (body.attachedDevices !== undefined && !isDeviceDirectoryInventory(body.attachedDevices)) ||
        (body.enabled !== undefined && typeof body.enabled !== 'boolean') ||
        (body.appVersion !== undefined && (typeof body.appVersion !== 'string' || body.appVersion.length > 128)) ||
        (body.platform !== undefined && !['mac', 'win', 'linux'].includes(String(body.platform))) ||
        (body.specs !== undefined && !isDeviceHeartbeat({ platform: body.platform ?? 'mac', specs: body.specs })) ||
        (body.agentEmailBoxes !== undefined && (!Array.isArray(body.agentEmailBoxes) || body.agentEmailBoxes.length > 50 || body.agentEmailBoxes.some(value =>
          !value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key =>
            !['employeeId', 'actualEmail', 'emailAlias'].includes(key) || typeof value[key] !== 'string' || value[key].length > 256)))))
      return c.json({ error: 'Invalid computer registration metadata' }, 400);
    let publicKey: string | undefined, publicKeyFingerprint: string | undefined;
    if (body.publicKey !== undefined) {
      if (typeof body.publicKey !== 'string' || body.publicKey.length > 8192) return c.json({ error: 'Invalid public key' }, 400);
      try {
        const key = createPublicKey(body.publicKey);
        if (key.asymmetricKeyType !== 'rsa' || (key.asymmetricKeyDetails?.modulusLength ?? 0) < 2048) throw Error('RSA key required');
        publicKey = key.export({ type: 'spki', format: 'pem' }).toString();
        publicKeyFingerprint = createHash('sha256').update(key.export({ type: 'spki', format: 'der' })).digest('hex');
      } catch { return c.json({ error: 'Invalid public key' }, 400); }
    }
    const deviceId = typeof body.deviceId === 'string' ? body.deviceId.trim().toLowerCase() : '';
    const deviceName = typeof body.deviceName === 'string' ? body.deviceName.trim() : '';

    if (!deviceId || !deviceName || deviceId.length > 128 || deviceName.length > 120) {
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

    if (!isProjectPhoneDeviceId(deviceId) && c.env.TEAM_ACCESS_STATE) {
      const result = await computerTransferDirectory(c.env, { action: 'register_transferred_computer',
        deviceId, ownerId: authenticatedUser.id, ...(publicKeyFingerprint ? { fingerprint: publicKeyFingerprint } : {}) });
      if (!('allowed' in result && result.allowed))
        return c.json({ error: 'The computer is assigned to another account or requires its original transfer key' }, 409);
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
    if (isProjectPhoneDeviceId(deviceId)) {
      if (!publicKey || !publicKeyFingerprint) return c.json({ error: 'Phone project key required' }, 400);
      if (existingDevice?.publicKeyFingerprint && existingDevice.publicKeyFingerprint !== publicKeyFingerprint)
        return c.json({ error: 'Phone project key differs; existing identity preserved' }, 409);
      const projectClient: DeviceRegistration = {
        deviceId, deviceName, publicKey, publicKeyFingerprint, enabled: body.enabled !== false,
        registeredAt: existingDevice?.registeredAt ?? now, lastUpdated: now, lastSeen: now,
      };
      if (existingIndex >= 0) record.devices[existingIndex] = projectClient;
      else record.devices.push(projectClient);
      await c.env.USER_TUNNELS.put(authenticatedUser.id, JSON.stringify(record));
      return c.json({ success: true, deviceId, deviceName, totalDevices: record.devices.length });
    }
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

    const enrolled = await enrolledComputerIdentity(c.env, deviceId);
    const pinned = await c.env.SUBDOMAIN_REGISTRY?.get<{ publicKeyFingerprint?: string }>(`device-tunnel-binding:${deviceId}`, 'json');
    if (publicKeyFingerprint && [existingDevice?.publicKeyFingerprint, pinned?.publicKeyFingerprint, enrolled?.publicKeyFingerprint].some(pin => pin && pin !== publicKeyFingerprint))
      return c.json({ error: 'Computer key differs; existing identity preserved' }, 409);
    const newDevice: DeviceRegistration = {
      ...(existingDevice ?? {}),
      ...(typeof body.employeeId === 'string' ? { employeeId: body.employeeId.trim() } : {}),
      ...(body.attachedDevices !== undefined ? {attachedDevices:body.attachedDevices as import('@aglit-ai/types/device-registration').DeviceDirectoryEntry[]} : {}),
      ...(publicKey ? { publicKey, publicKeyFingerprint } : {}),
      deviceId,
      deviceName,
      ...(normalizedAgentEmailBoxes ? { agentEmailBoxes: normalizedAgentEmailBoxes } : {}),
      ...(appVersion ? { appVersion } : {}),
      ...(normalizedPlatform ? { platform: normalizedPlatform } : {}),
      ...(normalizedSpecs ? { specs: normalizedSpecs } : {}),
      enabled: body.enabled === false ? false : true,
      registeredAt: existingDevice?.registeredAt || now,
      lastUpdated: now,
      lastSeen: now,
    };

    // Old clients and process restarts may repeat registration. Preserve live
    // presence without rewriting the owner list, device row or either index.
    if (enrolled?.publicKeyFingerprint === newDevice.publicKeyFingerprint && enrolled?.ownerUserId === authenticatedUser.id &&
        existingDevice?.publicKeyFingerprint === newDevice.publicKeyFingerprint && existingDevice?.enabled === true && newDevice.enabled && normalizedPlatform && normalizedSpecs &&
        remoteDeviceRegistrationSignature(existingDevice) === remoteDeviceRegistrationSignature(newDevice) &&
        await writeCurrentDeviceTelemetry(c.env, { deviceId, platform: normalizedPlatform,
          specs: normalizedSpecs, ...(newDevice.attachedDevices !== undefined ? {attachedDevices:newDevice.attachedDevices} : {}), lastSeen: now })) {
      await accountTeamDirectory(c.env, { action: 'register_personal', actor: { userId: authenticatedUser.id, email: authenticatedUser.email }, device: { deviceId, deviceName } });
      await updateHostedRelayEnrollment(c.env, deviceId, authenticatedUser.id, newDevice.publicKeyFingerprint ?? null);
      return c.json({ success: true, deviceId, deviceName, totalDevices: record.devices.length });
    }

    if (existingIndex >= 0) {
      record.devices[existingIndex] = newDevice;
    } else {
      record.devices.push(newDevice);
    }

    await c.env.USER_TUNNELS.put(authenticatedUser.id, JSON.stringify(record));

    try {
      if (!newDevice.enabled) await updateHostedRelayEnrollment(c.env, deviceId, authenticatedUser.id, null);
      await upsertGlobalRemoteDevice(c.env, authenticatedUser, newDevice);
      const identity = await enrolledComputerIdentity(c.env, deviceId);
      if (identity?.ownerUserId !== authenticatedUser.id) throw Error('Enrolled computer owner required');
      await accountTeamDirectory(c.env, { action: 'register_personal', actor: { userId: authenticatedUser.id, email: authenticatedUser.email }, device: { deviceId, deviceName } });
      if (newDevice.enabled) await updateHostedRelayEnrollment(c.env, deviceId, authenticatedUser.id, newDevice.publicKeyFingerprint ?? null);
    } catch (error) {
      console.warn('[UserManagement] Failed to mirror global remote device registration:', {
        userId: authenticatedUser.id,
        deviceId,
        error: error instanceof Error ? error.message : String(error),
      });
      return c.json({ error: 'Device identity enrollment unavailable. Retry registration.' }, 503);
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
    // Repeat registrations returned above; this write changed the list.
    await publishDevicesChanged(c.env, authenticatedUser.id);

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

/** Owner-only verification of an individual native phone's shared-project key. */
userManagementApiOnlyApp.get('/me/project-devices/:deviceId', requireAuth, async c => {
  c.header('Cache-Control', 'private, no-store');
  const owner = getTeamManagementActor(c);
  const user = c.get('authenticatedUser') as AuthenticatedContextUser | undefined;
  if (!owner || !user?.id) return c.json({ error: 'Verified owner account required' }, 403);
  const deviceId = c.req.param('deviceId');
  if (typeof deviceId !== 'string' || !isProjectPhoneDeviceId(deviceId)) {
    return c.json({ error: 'Invalid phone project identity' }, 400);
  }
  const record = await c.env.USER_TUNNELS.get<UserTunnelRecord>(user.id, { type: 'json', cacheTtlBypass: true } as any);
  const device = record?.devices?.find(item => item.deviceId === deviceId && item.enabled);
  if (!device?.publicKey || !device.publicKeyFingerprint) return c.json({ error: 'Phone project key unavailable' }, 404);
  const teams = await accountTeams(c.env, owner);
  const owned = teams.filter(team => team.ownerUserId === owner.userId);
  const team = owned.find(item => item.deviceIds.includes(deviceId)) ??
    await defaultAccountTeam(c.env, owner, teams);
  return c.json({ deviceId, publicKey: device.publicKey, publicKeyFingerprint: device.publicKeyFingerprint, teamId: team?.teamId ?? null });
});

/**
 * DELETE /me/devices/:deviceId
 * Delete one authenticated user-owned remote access device.
 */
app.delete('/me/devices/:deviceId', requireAuth, clearSharedDeviceLists, async c => {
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
    const principal = c.get('authContext')?.principal;
    if (typeof principal === 'object' && principal.computerId !== deviceId)
      return c.json({ error: 'Computer session registration scope mismatch' }, 403);
    if (!deviceId) {
      return c.json(
        {
          error: 'Bad Request',
          message: 'deviceId is required',
        },
        400
      );
    }

    if (!isProjectPhoneDeviceId(deviceId) && c.env.TEAM_ACCESS_STATE) {
      const result = await computerTransferDirectory(c.env, { action: 'use_transferred_computer', deviceId, ownerId: authenticatedUser.id });
      if (!('allowed' in result && result.allowed))
        return c.json({ error: 'This computer transfer has already been approved' }, 409);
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

    await updateHostedRelayEnrollment(c.env, deviceId, authenticatedUser.id, null);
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
    await publishDevicesChanged(c.env, authenticatedUser.id);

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

const listAccountDevices = async (
  c: WorkerContext,
  subject: AuthenticatedContextUser,
  entry: SharedDeviceList,
  view: 'roster' | 'enrollment' | 'full',
  includePeerRoutes: boolean,
) => {
  const catalogCached = Number.isFinite(entry.expiresAt);
  const { value: { devices: registrations, teams }, elapsedMs } = await entry.catalog;
  const catalogMs = catalogCached ? 0 : elapsedMs;
  const detailsStartedAt = performance.now();

  const teamByDevice = new Map<string, TeamDefinition | null>();
  const teamNameCounts = new Map<string, number>();
  const managerEmployeeByDevice = new Map<string, string | undefined>();
  for (const team of teams) {
    if (!team.teamId?.trim()) throw Error('Team ID is required');
    const name = team.teamName?.trim().toLowerCase();
    if (!name) throw Error('Persisted team name is required');
    teamNameCounts.set(name, (teamNameCounts.get(name) ?? 0) + 1);
    for (const deviceId of team.deviceIds) {
      const previous = teamByDevice.get(deviceId);
      // Remaining duplicates within the same definition count as one team.
      teamByDevice.set(deviceId, previous === undefined || previous === team ? team : null);
    }
    if (team.managerDeviceId && !managerEmployeeByDevice.has(team.managerDeviceId)) {
      managerEmployeeByDevice.set(team.managerDeviceId, team.managerEmployeeId);
    }
  }
  const projectEmployee = (device: ScopedRemoteDeviceListRow) => {
    const team = teamByDevice.get(device.deviceId);
    if (!team) throw Error('Computer must have exactly one team');
    const owned = team.ownerUserId === subject.id;
    return {
      deviceId: device.deviceId,
      employeeTeam: {
        id: team.teamId, name: team.teamName, kind: team.kind ?? 'managed',
        role: team.managerDeviceId === device.deviceId ? 'Manager' as const : 'IC' as const,
      },
      employeeId: team.deviceEmployeeIds?.[device.deviceId] ??
        managerEmployeeByDevice.get(device.deviceId) ?? device.employeeId,
      deviceName: device.deviceName,
      desktopLabel: getEmployeeDesktopLabel(device.deviceName, device.platform),
      platform: device.platform,
      enabled: device.enabled !== false,
      shared: !owned,
      registrationType: owned ? 'personal' as const : 'shared' as const,
    };
  };

  if (view === 'roster') {
    // Route an explicit employee link with the authorized registration.
    // The normal inventory will fill presence and trusted enrollment metadata.
    return {
      body: { success: true, devices: registrations.map(projectEmployee), totalDevices: registrations.length },
      timing: `employee_catalog;dur=${catalogMs}`,
    };
  }

  const deviceIds = registrations.map(({ deviceId }) => deviceId);
  const loadIdentities = () => enrolledComputerIdentities(c.env, deviceIds, { requireEnabled: true });
  const enrollmentFields = (identity: Awaited<ReturnType<typeof enrolledComputerIdentity>>) => ({
    ...(identity ? { publicKey: identity.publicKey, publicKeyFingerprint: identity.publicKeyFingerprint } : {}),
    owned: identity?.ownerUserId === subject.id,
  });
  if (view === 'enrollment') {
    const identities = await loadIdentities();
    const peerOrigins = new Map<string, string>();
    if (includePeerRoutes) {
      for (let offset = 0; offset < identities.length; offset += 20) {
        await Promise.all(identities.slice(offset, offset + 20).map(async identity => {
          if (!identity) return;
          const origin = await registeredTailscaleOrigin(c.env, identity.deviceId, identity);
          if (origin) peerOrigins.set(identity.deviceId, origin);
        }));
      }
    }
    const devices = registrations.map((device, index) => {
      const privateTailscaleOrigin = peerOrigins.get(device.deviceId);
      return {
        ...projectEmployee(device),
        ...enrollmentFields(identities[index]),
        ...(privateTailscaleOrigin ? { privateTailscaleOrigin } : {}),
      };
    });
    return {
      body: {
        success: true, devices, totalDevices: devices.length,
        ...(includePeerRoutes ? { privatePeerRoutes: true as const } : {}),
      },
      timing: `employee_catalog;dur=${catalogMs}, employee_enrollment;dur=${Math.round(performance.now() - detailsStartedAt)}`,
    };
  }

  const duplicateOwnerIds = [...new Set(teams
    .filter(team => (teamNameCounts.get(team.teamName.trim().toLowerCase()) ?? 0) > 1)
    .map(team => team.ownerUserId))];
  const users = c.get('userService') as UserInformationService;
  const readOwnerEmails = async () => {
    const emails = new Map<string, string>();
    for (let offset = 0; offset < duplicateOwnerIds.length; offset += 8) {
      await Promise.all(duplicateOwnerIds.slice(offset, offset + 8).map(async ownerId => {
        if (!ownerId) throw new Error('Team owner is required');
        const { user: owner } = await users.getUser(ownerId);
        if (!owner?.email) throw new Error('Team owner email unavailable');
        emails.set(ownerId, owner.email);
      }));
    }
    return emails;
  };

  // These reads share the authorized catalog and do not depend on one another.
  const [telemetry, identities, ownerEmails] = await Promise.all([
    loadCurrentDeviceTelemetries(c.env, deviceIds).catch(error => {
      console.warn('[UserManagement] Device telemetry unavailable', { error: error instanceof Error ? error.message : String(error) });
      return new Map();
    }),
    loadIdentities(),
    readOwnerEmails(),
  ]);
  const now = Date.now();
  // Only an offline enrolled computer can have reported that its account session ended.
  // Both lookups depend on the same presence snapshot. A slow offline peer
  // should not delay starting the relay check for every computer at login.
  const signOutChecks = Promise.all(registrations.map((registration, index) => {
    const identity = identities[index];
    const device = mergeDeviceTelemetry(registration, [telemetry.get(registration.deviceId)]);
    if (!identity || isRemoteDeviceHealthy(device, now)) return undefined;
    return loadAccountSignedOutAt(c.env.SCOPED_REMOTE_DEVICES, { ...identity, deviceId: registration.deviceId }, device.lastSeen)
      .catch(() => undefined);
  }));
  // A computer on the shared relay is reachable while its Desktop holds the relay
  // socket, even when its last presence write is old (Desktops before the relay
  // heartbeat wrote presence only when their relay started).
  const relayChecks = Promise.all(registrations.map((registration, index) => {
    const device = mergeDeviceTelemetry(registration, [telemetry.get(registration.deviceId)]);
    if (!identities[index] || isRemoteDeviceHealthy(device, now)) return false;
    return hostedRelayDesktopConnected(c.env as HostedRelayBindings, registration.deviceId).catch(() => false);
  }));
  const [accountSignedOut, relayLive] = await Promise.all([signOutChecks, relayChecks]);
  const devices = registrations.map((registration, index) => {
    const device = mergeDeviceTelemetry(registration, [telemetry.get(registration.deviceId)]);
    const employee = projectEmployee(device);
    const team = teamByDevice.get(device.deviceId)!;
    const identity = identities[index];
    const ownerId = team.ownerUserId;
    const ownerEmail = ownerId && (teamNameCounts.get(team.teamName.trim().toLowerCase()) ?? 0) > 1
      ? ownerEmails.get(ownerId) : undefined;
    return {
      ...employee,
      employeeTeam: { ...employee.employeeTeam, ...(ownerEmail ? { ownerEmail } : {}) },
      ...enrollmentFields(identity),
      agentEmailBoxes: device.agentEmailBoxes,
      ...(device.attachedDevices !== undefined ? { attachedDevices: device.attachedDevices } : {}),
      specs: device.specs,
      tags: [employee.shared ? 'device:shared' : 'device:personal'],
      registeredAt: device.registeredAt,
      lastUpdated: device.lastUpdated,
      lastSeen: relayLive[index] ? new Date(now).toISOString() : device.lastSeen,
      ...(accountSignedOut[index] && !relayLive[index] ? { accountSignedOutAt: accountSignedOut[index] } : {}),
      lastDesktopFrameUrl: buildLatestDesktopFrameUrl(device.deviceId),
      lastDesktopFrameUpdatedAt: device.lastSeen ?? device.lastUpdated,
      isHealthy: relayLive[index] || isRemoteDeviceHealthy(device, now),
    };
  }).sort((left, right) => getDeviceSortTimestamp(right) - getDeviceSortTimestamp(left));
  return {
    body: { success: true, devices, totalDevices: devices.length },
    timing: `employee_catalog;dur=${catalogMs}, employee_details;dur=${Math.round(performance.now() - detailsStartedAt)}`,
  };
};

/**
 * GET /me/devices
 * List all registered devices for the user.
 */
// Account project definitions live only on the enrolled computers and travel between
// them inside the encrypted private device channel. This notice carries no project
// data and stores nothing: it only wakes the account's computers to re-read peers.
app.post('/me/folder-sync/changed', requireAuth, async c => {
  const user=c.get('authenticatedUser') as AuthenticatedContextUser|undefined;
  const auth=c.get('authContext') as AuthContext|undefined;
  if(!user?.id||(!extractBearerCredential(c.req.raw.headers)&&auth?.source!=='session'))return c.json({error:'auth_required'},401);
  if(auth?.actor&&auth?.subject&&auth.actor.id!==auth.subject.id)return c.json({error:'account_owner_required'},403);
  await publishAccountRevision(c.env as NotificationEventEnv,user.id,'folders');
  return c.body(null,204);
});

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

    const subject = resolveCurrentDeviceSubject(c, authenticatedUser);
    const requestedView = c.req.query('view');
    const view = requestedView === 'roster' || requestedView === 'enrollment' ? requestedView : 'full';
    const includePeerRoutes = view === 'enrollment' && c.req.query('includePeerRoutes') === 'true' &&
      c.env.AGLIT_DEVICE_TRANSPORT_PROVIDER === 'tailscale' && !!c.env.AGLIT_TAILSCALE_DOMAIN &&
      !!getTeamManagementActor(c);
    const shareKey = JSON.stringify([authenticatedUser.id, subject.id, subject.email ?? null]);
    const now = Date.now();
    let shared = includePeerRoutes ? undefined : sharedDeviceLists.get(shareKey);
    if (!shared || shared.expiresAt <= now) {
      if (!includePeerRoutes && sharedDeviceLists.size >= DEVICE_LIST_SHARE_LIMIT) {
        for (const [key, entry] of sharedDeviceLists) if (entry.expiresAt <= now) sharedDeviceLists.delete(key);
        if (sharedDeviceLists.size >= DEVICE_LIST_SHARE_LIMIT) sharedDeviceLists.clear();
      }
      const catalogStartedAt = performance.now();
      const entry: SharedDeviceList = {
        expiresAt: Number.POSITIVE_INFINITY,
        catalog: getAccountTeamDeviceCatalog(c.env, subject).then(value => ({
          value, elapsedMs: Math.round(performance.now() - catalogStartedAt),
        })),
      };
      shared = entry;
      // Peer discovery takes a fresh authorization snapshot on reconnect.
      if (!includePeerRoutes) {
        sharedDeviceLists.set(shareKey, entry);
        entry.catalog.then(() => { entry.expiresAt = Date.now() + DEVICE_LIST_SHARE_MS; },
          () => { if (sharedDeviceLists.get(shareKey) === entry) sharedDeviceLists.delete(shareKey); });
      }
    }
    const entry = shared;
    if (!entry[view]) {
      const projection = listAccountDevices(c, subject, entry, view, includePeerRoutes);
      entry[view] = projection;
      void projection.catch(() => { if (entry[view] === projection) delete entry[view]; });
    }
    const waitStartedAt = performance.now();
    const { body, timing } = await entry[view];
    // Never cacheable: Chrome's HTTP cache lock otherwise stalls a repeat of this URL
    // for 20 s behind any still-open request for it, and the Console waits on this list.
    c.header('Cache-Control', 'no-store');
    c.header('Server-Timing', `${timing}, employee_wait;dur=${Math.round(performance.now() - waitStartedAt)}`);
    return c.json(body);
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
  source?: { deviceId: string; employeeId?: string }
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
export const authorizeChatStarDevices = async (
  context: Context,
  deviceIds: readonly string[]
): Promise<Set<string>> => {
  const c = context as WorkerContext;
  const user = c.get('authenticatedUser') as AuthenticatedContextUser | undefined;
  const authorized = new Set<string>();
  if (!user?.id || !deviceIds.length) return authorized;
  const subject = resolveCurrentDeviceSubject(c, user);
  const pending = new Set(deviceIds);
  const shared = (await getAccountTeamDeviceCatalog(c.env, subject, pending)).devices;
  for (const device of shared) {
    if (pending.delete(device.deviceId)) authorized.add(device.deviceId);
  }
  if (!pending.size) return authorized;
  const personalRaw = await c.env.USER_TUNNELS.get(subject.id, 'text');
  if (personalRaw) {
    let personal: UserTunnelRecord | null = null;
    try {
      personal = JSON.parse(personalRaw) as UserTunnelRecord;
    } catch {
      /* Fail closed for malformed registration. */
    }
    const personalDeviceIds = (personal ? getEnabledDevices(personal) : [])
      .map(device => device.deviceId)
      .filter(deviceId => pending.delete(deviceId));
    for (const identity of await enrolledComputerIdentities(c.env, personalDeviceIds)) {
      if (identity?.ownerUserId === subject.id) authorized.add(identity.deviceId);
    }
  }
  return authorized;
};
