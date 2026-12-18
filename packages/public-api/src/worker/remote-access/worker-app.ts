import { isSameHostedEnvironmentOrigin } from '../../auth/deployment';
import { proxyAccountFolderExchange } from './account-folder-sync-proxy';
import {
  isPrivateFolderSyncOperation, folderSyncExchangeTimeoutMs, isProjectTunnelRequest,
  permitsSignedPeerRequest, usesHostedProjectRelay,
} from './private-folder-sync-policy';
import { isPrivateSshStream, isPrivateSshOperation, mayOpenPrivateSsh } from './private-ssh-policy';
import { permitsPrivateSshTransport } from './private-device-transport';
import { enrolledComputerIdentity } from '../computer-identity';
import { desktopUpdatePending } from '../device-update-lease';
import { fetchDeviceRequest } from './private-device-transport';
import { recordWebRtcSignalingUpstreamStatus } from './webrtc-signaling-diagnostics';
import { mobileSubscriptionStatus, type MobileBillingEnv } from '../mobile-subscription-service';
import type { components } from '@aglit-ai/types/generated/public-api-types';
import { requestKvMiddleware } from '../request-kv';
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
  PUBLIC_API_REMOTE_AUTH_USER_EMAIL_HEADER,
} from '@aglit-ai/public-api-client';
import {
  isRestrictedTeamRole,
  type RestrictedTeamRole,
  REMOTE_ACCESS_CORS_ALLOWED_HEADERS_VALUE,
  REMOTE_ACCESS_ERRORS,
  REMOTE_BROWSER_ROUTE_DEFS,
  getLocalPublicApiOrigin,
  matchRemoteBrowserRoute,
  parseChatRoute,
} from '@aglit-ai/types';
import { UserInformationService } from '../../core/services/user-information-service';
import {
  AuthorizationService,
  createAuthorizationService,
  type SessionValidationTiming,
} from '../../services/authorization-service';
import { infoLog, initializeInfoLogging } from '../../core/info-logging';
import { isDeviceViewerAuthorizedByTeam, createRequestTeamAccess, resolveSquadCreationScope } from './team-device-access';
import { squadCreationProofPayload } from './squad-creation-proof';
import { createAuthorizedRemoteMiddleware, getAuthorizedRemoteContext, remoteHuman, authorizedRemoteDevice, remoteBoundaryTiming } from './authorized-context';
import { authenticateRemotePrincipal } from './principal-adapter';
import { allowsRestrictedTeamRoute } from './restricted-team-routes';
import { REMOTE_PIPELINE_DEVICE_CATALOG_PATH, resolveRemoteRouteInputs } from './request-scope';
import { isVoiceWebSocketPath, readVoiceWebSocketProtocol, VOICE_WEBSOCKET_PROTOCOL } from './voice-websocket-protocol';

export {
  isDeviceViewerAuthorizedByTeam,
} from './team-device-access';
import { createHash, createPrivateKey, createPublicKey } from 'node:crypto';
import { type DeviceAuthResult } from '../third-party-api/device-signature-auth';
import type { AuthenticatedEmployeeRequest } from './employee-task-delegation-auth';
import {
  REMOTE_ACCESS_REQUEST_HEADER,
  delay,
  remoteProxyFailureCode,
} from './proxy-transport';
import {
  buildDeterministicDeviceApiOrigin,
  getPublicRemoteDeviceId,
  getRemoteDeviceIdAliases,
  remoteDeviceIdsMatch,
  resolveDeviceTunnelOrigin,
} from './device-registry';
import {
  fetchStaticAsset,
  getLocalDevRemoteAccessOriginForDevice,
  resolveRegisteredDeviceTunnelOrigin,
  isLocalDevRemoteSurfaceRequest,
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
  normalizeRemoteSessionResponseCookies,
} from './auth-session';
import { registerRemoteDesktopRealtimeRoutes } from './realtime-handlers';
import { handleRemoteDesktopTurnCredentials, REMOTE_DESKTOP_TURN_CREDENTIALS_PATH } from './turn-credentials';
import { isLongLivedRemoteChatProxyRequest, isNativeVoiceOfferProxyRequest } from './long-lived-proxy-request';
import { createRemoteDesktopRealtimeHandlers } from './realtime-service';
import {
  buildClientLocationPayload,
  CLIENT_LOCATION_HEADER,
  CLIENT_LOCATION_SIGNATURE_HEADER,
  encodeClientEdgeLocation,
} from './client-edge-location';
import {
  emailDomainForLog,
  maskEmailForLog,
  trimOptionalString,
} from './email-access-policy';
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
  DeviceRegistration,
  ProxiedRequestOptions,
  PublicRemoteBootstrapDevice,
  PublicRemoteBootstrapPayload,
  RemoteChatEnv,
  ScopedRemoteDeviceRecord,
  TunnelRegistration,
} from './contracts';

type HonoRequestContext = Context;


const REMOTE_DEVICE_HEALTHY_MAX_AGE_MS = 10 * 60 * 1000;
const REMOTE_API_PREFIX = '/remote-access/api';
const REMOTE_ACCESS_PAGE_PREFIX = '/remote-access';
const REMOTE_ACCESS_AUTH_PATH = `${REMOTE_API_PREFIX}/auth`;

const isLightweightRemoteAuthRequest = (url: URL, header?: string): boolean =>
  url.pathname === REMOTE_ACCESS_AUTH_PATH &&
  (url.searchParams.get('lightweight') === '1' ||
    url.searchParams.get('lightweight') === 'true' || header === '1');
const REMOTE_ACCESS_PAGE_ENTRIES = Object.values(REMOTE_BROWSER_ROUTE_DEFS).map(
  route => route.expressPath
);
const REMOTE_ACCESS_PROXY_ROUTE_PATTERNS = [
  '/',
  '/remote-access',
  '/remote-access/*',
  '/devices/assets',
  '/devices/assets/*',
  '/devices/icons',
  '/devices/icons/*',
  ...REMOTE_ACCESS_PAGE_ENTRIES,
  ...REMOTE_ACCESS_PAGE_ENTRIES.map(route => `${route}/`),
] as const;
const isHiddenHostRuntimeTarget = (value: unknown): boolean =>
  Boolean(value && typeof value === 'object' && (value as { runtimeTarget?: string }).runtimeTarget === 'host');

const selectPrimaryDevice = (devices: DeviceRegistration[]): DeviceRegistration | null => {
  if (!devices.length) {
    return null;
  }
  return orderDevicesByHealthAndRecency(devices)[0] ?? null;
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
  return timestamp > 0 && now - timestamp <= REMOTE_DEVICE_HEALTHY_MAX_AGE_MS;
};

const GLOBAL_REMOTE_DEVICE_KEY_PREFIX = 'workspace-device:global:device:';

const globalRemoteDeviceKey = (deviceId: string): string =>
  `${GLOBAL_REMOTE_DEVICE_KEY_PREFIX}${encodeURIComponent(deviceId.trim())}`;

const isScopedRemoteDeviceRecord = (value: unknown): value is ScopedRemoteDeviceRecord => {
  return (
    Boolean(value) &&
    typeof value === 'object' &&
    typeof (value as { deviceId?: unknown }).deviceId === 'string' &&
    (value as { deviceId: string }).deviceId.trim().length > 0
  );
};

const scopedRemoteDeviceToDeviceRegistration = (
  device: ScopedRemoteDeviceRecord
): DeviceRegistration | null => {
  if (!isScopedRemoteDeviceRecord(device) || device.enabled === false) {
    return null;
  }
  if (isHiddenHostRuntimeTarget(device)) return null;
  return {
    deviceId: device.deviceId, deviceName: device.deviceName || device.deviceId, enabled: true,
    registeredAt: device.registeredAt || '', lastUpdated: device.lastUpdated || '',
    ...(device.lastSeen ? { lastSeen: device.lastSeen } : {}),
    ...(device.platform ? { platform: device.platform } : {}),
    ...(device.specs ? { specs: device.specs } : {}),
    ...(device.runtimeTarget ? { runtimeTarget: device.runtimeTarget } : {}),
  };
};

const loadGlobalDeviceRegistrationByDeviceId = async (env: RemoteChatEnv, deviceId: string): Promise<ScopedRemoteDeviceRecord | null> => {
  for (const id of getRemoteDeviceIdAliases(deviceId)) {
    // Live disabled/hidden registrations are a ceiling on stale ownership or
    // bundled transport metadata. Never silently replace them with an alias.
    if (env.SCOPED_REMOTE_DEVICES) {
      const raw = await env.SCOPED_REMOTE_DEVICES.get(globalRemoteDeviceKey(id), 'text');
      if (raw) {
        const record = JSON.parse(raw) as ScopedRemoteDeviceRecord;
        if (record && remoteDeviceIdsMatch(record.deviceId, deviceId)) return record;
      }
    }
  }
  return null;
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
  return {
    ...previous,
    ...next,
    ...(!next.platform && previous.platform ? { platform: previous.platform } : {}),
    ...(!next.specs && previous.specs ? { specs: previous.specs } : {}),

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

// Cloudflare returns 530 when the stable device alias temporarily resolves to an
// unavailable quick-tunnel origin. Treat it like the other transport failures:
// retry once through freshly resolved device registration before reporting the
// device unreachable. A single stale edge/origin response must not mark a
// healthy managed device offline.
/** Route shape for logs: identifier-like path segments become `:id`; query is dropped. */
const remoteRouteTemplate = (path: string): string =>
  (path.split('?')[0] ?? '').split('/').map(segment =>
    /^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(segment) || /\d/.test(segment) && segment.length >= 12 ||
      segment.length >= 24 ? ':id' : segment
  ).join('/').slice(0, 160);
const TRANSIENT_TUNNEL_STATUSES = new Set([502, 503, 504, 520, 521, 522, 523, 524, 525, 526, 530]);
const DESKTOP_UPDATING = 'desktop_updating';
const DEVICE_STATUS_HEADER = 'X-Aglit-Device-Status';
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

const WORKSPACE_BRANDING_LOGO_PATH = '/api/workspace-branding/logo';
const WORKSPACE_BRANDING_CACHE_CONTROL = 'public, max-age=86400, s-maxage=86400, stale-while-revalidate=604800';

const SAFE_COOKIE_NAMES = new Set([...REMOTE_SESSION_COOKIE_NAMES]);
const REMOTE_WORKER_IDENTITY_PRIVATE_KEY_ENV = 'AGLIT_REMOTE_WORKER_IDENTITY_PRIVATE_KEY';
const REMOTE_WORKER_IDENTITY_ALGORITHM = 'RSA-SHA256';
const REMOTE_WORKER_IDENTITY_VERSION = 'v1';
let remoteWorkerIdentityPrivateKeyPromise: Promise<CryptoKey> | null = null;
let remoteWorkerIdentityPublicKeyFingerprintPromise: Promise<string | null> | null = null;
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
  squadScope?: string;
  restrictedTeamRole?: RestrictedTeamRole;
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
    ...(input.squadScope ? [`squadScope=${input.squadScope}`] : []),
    ...(input.restrictedTeamRole ? [`teamRole=${input.restrictedTeamRole}`] : []),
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

const buildLatestDesktopFrameUrl = (deviceId: string, workspaceId?: string | null): string => {
  const params = new URLSearchParams({ deviceId });
  const normalizedWorkspaceId = workspaceId?.trim();
  if (normalizedWorkspaceId) {
    params.set('workspaceId', normalizedWorkspaceId);
  }
  return `/remote-access/api/session-assets/sessions/device-latest-frame/desktop/latest.png?${params.toString()}`;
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
  options?: { reachableDeviceId?: string | null; workspaceId?: string | null }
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
            ...(device.attachedDevices !== undefined ? {attachedDevices:device.attachedDevices} : {}),
            isHealthy:
              isReachableSelectedDevice ||
              isRemoteDeviceHealthy(device, now),
            ...(Array.isArray(device.agentEmailBoxes) && device.agentEmailBoxes.length > 0
              ? { agentEmailBoxes: device.agentEmailBoxes }
              : {}),
            ...(device.platform ? { platform: device.platform } : {}),
            ...(device.specs ? { specs: device.specs } : {}),
            ...(lastSeen ? { lastSeen } : {}),
            lastDesktopFrameUrl: buildLatestDesktopFrameUrl(
              deviceId,
              options?.workspaceId
            ),
            ...(lastSeen ? { lastDesktopFrameUpdatedAt: lastSeen } : {}),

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
  workspaceId?: string | null;
}): PublicRemoteBootstrapPayload => {
  const payload = attachAvailableDevicesToAuthPayload(
    attachDeviceInfoToAuthPayload({}, options.selectedDevice ?? null),
    options.devices ? mergeUniqueDevicesById(options.devices) : null,
    {
      reachableDeviceId: options.selectedDevice?.deviceId ?? options.requestedDeviceId ?? null,
      workspaceId: options.workspaceId,
    }
  );
  const availableDevices = Array.isArray(payload.availableDevices)
    ? (payload.availableDevices as PublicRemoteBootstrapDevice[])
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
    requiresApiKey: false,
    requiresEmail: true,
  };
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
app.use('*', requestKvMiddleware());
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
  return new Set([...(env.AGLIT_APP_ORIGIN ? [env.AGLIT_APP_ORIGIN] : []), ...PRODUCTION_SESSION_SYNC_ORIGINS, ...devOrigins].filter(origin => isSameHostedEnvironmentOrigin(origin, env)));
};

const SESSION_SYNC_CANONICAL_PATH = '/auth/session/sync';
export const RETIRED_SESSION_SYNC_PATHS = [
  `${REMOTE_API_PREFIX}/session/sync`,
  '/remote-access/user/api/session/sync',
  '/remote-access/public/api/session/sync',
] as const;

const ACCESS_TOKEN_COOKIE = 'aglit_access_token';
const REFRESH_TOKEN_COOKIE = 'aglit_refresh_token';
const ACCESS_TOKEN_EXPIRES_COOKIE = 'aglit_access_token_expires_at';
const EMPLOYEE_ID_COOKIE = 'aglit_chat_employee_id';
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

const getWorkspaceTunnelUnreachableMessage = (
  requestedDeviceId: string | null | undefined
): string =>
  requestedDeviceId
    ? 'The selected desktop device is offline or unreachable right now.'
    : 'No online desktop devices are available right now.';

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

const ensureRemoteAuthServices = (c: HonoRequestContext, sessionTiming?: SessionValidationTiming): void => {
  const env = getRemoteEnv(c);
  if (!c.get('userService')) c.set('userService', new UserInformationService(env.USER_REGISTRY, env.EMAIL_TO_USER_ID));
  if (!c.get('authService')) c.set('authService', createAuthorizationService(env, undefined, sessionTiming));
};

// Every device-scoped request (auth, chats, tools, model sync) passed through a
// full billing read with Durable Object writes and an expiry reschedule. A
// confirmed entitlement now holds for 30 s, never past its own expiry; denials
// and verification failures are never remembered.
const sessionAuthTiming = new WeakMap<Request, SessionValidationTiming & { startedAt: number; accountAuthMs: number }>();
// Staging/Dev: the same session-read breakdown for every other remote request, reported
// without moving worker_scope's start.
const sessionReadTiming = new WeakMap<Request, SessionValidationTiming>();
const lastBootstrapScopeWarning = { computer_scope: 0, device_access: 0, device_record: 0 };
const REMOTE_ENTITLEMENT_HOLD_MS = 30_000;
const remoteEntitlements = new Map<string, number>();
const rememberRemoteEntitlement = (userId: string, expiresAt: number | null | undefined) => {
  const now = Date.now();
  if (remoteEntitlements.size >= 1000) for (const [id, until] of remoteEntitlements) if (until <= now) remoteEntitlements.delete(id);
  if (remoteEntitlements.size >= 1000) remoteEntitlements.clear();
  remoteEntitlements.set(userId, Math.min(now + REMOTE_ENTITLEMENT_HOLD_MS, expiresAt ?? Number.POSITIVE_INFINITY));
};
/** The only remote identity/target boundary. Every consumer receives approved records. */
export const createRemoteRequestMiddleware = (): MiddlewareHandler => createAuthorizedRemoteMiddleware({
  authenticate: async (c, inputs) => {
    const environment = getRemoteEnv(c).ENVIRONMENT;
    const timing: SessionValidationTiming | undefined = c.req.method === 'GET' &&
      inputs.pathname === '/remote-access/api/auth/session' &&
      (environment === 'development' || environment === 'staging') ? {} : undefined;
    const startedAt = timing && Date.now();
    const folderExchange = await proxyAccountFolderExchange(c);
    if (folderExchange) return folderExchange;
    let decodedPath: string;
    try { decodedPath = decodeURIComponent(inputs.pathname).replace(/\/+$/, '').toLowerCase(); }
    catch { return c.json({ error: 'invalid_remote_path' }, 400); }
    if ((decodedPath === REMOTE_ACCESS_AUTH_PATH ||
         decodedPath.startsWith(`${REMOTE_ACCESS_AUTH_PATH}/`)) &&
        inputs.pathname !== REMOTE_ACCESS_AUTH_PATH &&
        inputs.pathname !== `${REMOTE_ACCESS_AUTH_PATH}/session`) {
      return c.json({ error: 'route_not_found' }, 404);
    }
    if (inputs.isAuth && c.req.method === 'POST' &&
        c.req.header('x-aglit-bootstrap-version') !== '2') {
      c.header('Cache-Control', 'no-store');
      return c.json({ authenticated: false, reason: 'encrypted_bootstrap_required' }, 426);
    }
    const readTiming: SessionValidationTiming | undefined = !timing &&
      (environment === 'development' || environment === 'staging') ? {} : undefined;
    if (readTiming) sessionReadTiming.set(c.req.raw, readTiming);
    ensureRemoteAuthServices(c, timing ?? readTiming);
    if (startedAt === undefined) return authenticateRemotePrincipal(c, inputs);
    const principal = await authenticateRemotePrincipal(c, inputs);
    sessionAuthTiming.set(c.req.raw, { ...timing, startedAt, accountAuthMs: Date.now() - startedAt });
    return principal;
  },
  authorize: async (c, inputs, principal) => {
    const empty = { deviceId: null, workspaceId: null, selectedDevice: null, selectedRecord: null, visibleDevices: [], allowedDeviceIds: [] };
    const env = getRemoteEnv(c);
    const ownerOnlySsh = isPrivateSshOperation(inputs.pathname) || isPrivateFolderSyncOperation(inputs.pathname);
    const projectRequest = ownerOnlySsh && isProjectTunnelRequest(new URL(c.req.url));
    let relayProject = false;
    if (ownerOnlySsh) {
      const targetId = inputs.target.deviceId;
      let privateTransport = false;
      try {
        privateTransport = permitsPrivateSshTransport(env, targetId || '');
        // An explicit target must pass authorizeDevice below, even for the computer's owner.
        relayProject = projectRequest && !!targetId && inputs.target.deviceSource === 'query' &&
          inputs.claims.deviceIds.length === 1 && inputs.claims.deviceIds[0] === targetId &&
          usesHostedProjectRelay(env, targetId);
      } catch { /* Invalid transport stays denied. */ }
      if ((!privateTransport && !relayProject) || principal.kind !== 'human' || principal.mechanism === 'impersonation')
        return c.json({ error: 'private_ssh_owner_required' }, 403);
    }
    if (principal.kind === 'public' || principal.kind === 'handler-capability') return empty;
    const pipelineCatalog = inputs.pathname === REMOTE_PIPELINE_DEVICE_CATALOG_PATH ||
      (inputs.pathname === '/remote-access/api/pipelines' && !inputs.target.explicitDevice);
    const suppliedDevices = [...inputs.claims.deviceIds];
    const workspaceIds = [...inputs.claims.workspaceIds];
    if (principal.kind !== 'human') {
      const deviceId = principal.kind === 'device' ? principal.proof.deviceId : principal.proof.targetDeviceId;
      if (suppliedDevices.some(id => !remoteDeviceIdsMatch(id, deviceId)) || new Set(workspaceIds).size > 1) {
        return c.json({ error: 'device_signature_mismatch' }, 403);
      }
      return { ...empty, deviceId, workspaceId: workspaceIds[0] || null, allowedDeviceIds: [deviceId] };
    }
    const { user: viewer, sessionComputerId } = principal;
    const userId = viewer.registeredUserId || viewer.id;
    if (!userId) return c.json({ error: 'auth_required' }, 401);
    try {
      let ownership: Promise<TunnelRegistration | null> | undefined;
      const loadOwned = () => ownership ??= env.USER_TUNNELS.get(userId, 'json') as Promise<TunnelRegistration | null>;
      const records = new Map<string, ScopedRemoteDeviceRecord>();
      const devices = new Map<string, DeviceRegistration>();
      const decisions = new Map<string, boolean>();
      let deniedScope: keyof typeof lastBootstrapScopeWarning = 'device_access';
      // Which signed peer check refused the computer. It goes back to that computer in the
      // 403 so its own log names the cause: the packaged Staging server keeps no worker
      // console, and a computer stayed refused for more than a day with nothing to read.
      let peerRefusal: string | undefined;
      const ownerDevices = new Set<string>();
      let signedProjectStreamDeviceId: string | undefined;
      let workspaceId = inputs.target.workspaceId || workspaceIds[0] || null;
      const teamAccess = createRequestTeamAccess(env, viewer.email ?? '');
      let catalogPolicy: Set<string> | undefined;
      const prepareCatalogPolicy = async (ids: string[]): Promise<void> => {
        catalogPolicy = await teamAccess.devices(ids);
      };
      // A runner must be able to verify its controller's enrolled public key.
      // Only the untargeted personal catalog is account-wide. Commands and
      // explicit device claims still require the normal computer scope.
      const ownerKeyLookup = inputs.pathname === REMOTE_PIPELINE_DEVICE_CATALOG_PATH &&
        c.req.method === 'GET' && !new URL(c.req.url).search && !inputs.target.explicitDevice &&
        !suppliedDevices.length && !workspaceIds.length && principal.mechanism === 'session' &&
        principal.transport === 'session-header';
      const authorizeDevice = async (
        deviceId: string, registeredDevice?: ScopedRemoteDeviceRecord
      ): Promise<boolean> => {
        let signedPeer = false;
        if (sessionComputerId && !ownerKeyLookup && !remoteDeviceIdsMatch(deviceId, sessionComputerId)) {
          if (principal.mechanism !== 'session' || principal.transport !== 'session-header' ||
              !await permitsSignedPeerRequest(env, c.req.raw, userId, sessionComputerId, deviceId,
                reason => { peerRefusal = reason; })) {
            deniedScope = 'computer_scope';
            return false;
          }
          signedPeer = true;
        }
        if (relayProject && !signedPeer) {
          deniedScope = 'computer_scope';
          return false;
        }
        if (decisions.has(deviceId)) return decisions.get(deviceId)!;
        // Every allowed computer needs its record. Read it alongside the ownership and team
        // checks instead of after them; it is used only once those checks allow the computer.
        const registration = registeredDevice ? undefined : loadGlobalDeviceRegistrationByDeviceId(env, deviceId);
        registration?.catch(() => undefined);
        const [owned, identity] = await Promise.all([
          loadOwned(), enrolledComputerIdentity(env, deviceId),
        ]);
        const ownedDevice = identity?.ownerUserId === userId ? owned?.devices?.find(device =>
          remoteDeviceIdsMatch(device.deviceId, deviceId) && device.enabled !== false) : undefined;
        // A computer session reaches a teammate's computer only through the signed peer policy above.
        const projectTunnel = signedPeer && projectRequest;
        const shared = (!sessionComputerId || signedPeer) && (!ownerOnlySsh || projectTunnel) && !ownedDevice && (catalogPolicy ? catalogPolicy.has(deviceId) :
          (await teamAccess.devices([deviceId])).has(deviceId));
        if (!ownedDevice && !shared) { decisions.set(deviceId, false); return false; }
        const record = registeredDevice ?? await registration ?? ownedDevice ?? null;
        const device = record ? scopedRemoteDeviceToDeviceRegistration(record) : null;
        const allowed = Boolean(device && device.enabled !== false && !isHiddenHostRuntimeTarget(device));
        if (!allowed) deniedScope = 'device_record';
        decisions.set(deviceId, allowed);
        if (allowed) {
          if (ownedDevice) ownerDevices.add(deviceId);
          if ((shared || relayProject) && projectTunnel && isPrivateSshStream(inputs.pathname))
            signedProjectStreamDeviceId = deviceId;
          devices.set(deviceId, device!);
          records.set(deviceId, record!);
        }
        return allowed;
      };
      const cookieDevice = sessionComputerId && inputs.target.deviceSource === 'cookie' ? inputs.target.deviceId : null;
      const requestedDevices = cookieDevice
        ? suppliedDevices.filter(id => id !== cookieDevice) : suppliedDevices;
      let deviceId = cookieDevice ? null : inputs.target.deviceId;
      const sealedAuthPost = inputs.isAuth && c.req.method === 'POST' &&
        c.req.header('x-aglit-bootstrap-version') === '2';
      for (const id of requestedDevices) {
        if (await authorizeDevice(id)) continue;
        if (sealedAuthPost) {
          const now = Date.now();
          if (now - lastBootstrapScopeWarning[deniedScope] >= 60_000) {
            lastBootstrapScopeWarning[deniedScope] = now;
            console.log(`[remote-auth] Device bootstrap denied ${deniedScope}`);
          }
        }
        // A check name only: an exception message never leaves the relay.
        const refusal = peerRefusal as string | undefined;
        // authorizeDevice assigns deniedScope inside a closure, which narrowing cannot see.
        const denied = deniedScope as keyof typeof lastBootstrapScopeWarning;
        const cause = denied !== 'computer_scope' ? denied : !refusal ? 'computer_scope'
          : 'peer_' + (refusal.startsWith('error: ') ? 'error' : refusal.replace(/[^a-z0-9]+/g, '_').slice(0, 64));
        return c.json({ error: 'device_forbidden', reason: 'device_forbidden_' + cause }, 403);
      }
      // All explicit aliases and headers are scope claims. Contradictions never choose a target.
      if (requestedDevices.some(id => deviceId && !remoteDeviceIdsMatch(id, deviceId))) return c.json({ error: 'invalid_device_scope' }, 400);
      if (principal.transport === 'cookie' && inputs.credentials.isWebSocket && inputs.credentials.origin !== inputs.origin) return c.json({ error: 'origin_not_allowed' }, 403);
      if (workspaceIds.some(id => id !== workspaceId)) return c.json({ error: 'invalid_workspace_scope' }, 400);
      // Only bootstrap/auth responses consume the full picker. Device-scoped
      // data requests still authorize their live target, but must not hydrate
      // and reauthorize every other device on each poll or stream connection.
      const lightweightAuth = inputs.isAuth &&
        isLightweightRemoteAuthRequest(new URL(c.req.url), c.req.header('x-aglit-auth-lightweight'));
      // Lightweight auth still authorizes the selected device above. It must not
      // discover and authorize unrelated devices merely to trim them later.
      // Sealed bootstrap cannot carry the Worker's device picker. Authorize its
      // selected target above without reading every other team device.
      const needsDeviceCatalog = inputs.isDocument ||
        (inputs.isAuth && !lightweightAuth && !sealedAuthPost &&
          !(c.req.method === 'GET' && deviceId)) || !deviceId;
      let visible: DeviceRegistration[] = [];
      if (needsDeviceCatalog) {
        const owned = await loadOwned();
        const ownedDevices = owned?.devices ?? [];
        const selectableOwned = sessionComputerId && !ownerKeyLookup
          ? ownedDevices.filter(device => remoteDeviceIdsMatch(device.deviceId, sessionComputerId))
          : ownedDevices;
        const teams = sessionComputerId ? [] : await teamAccess.teams();
        const teamIds = [...new Set(teams.flatMap(team => team.deviceIds))];
        const sharedRecords: ScopedRemoteDeviceRecord[] = [];
        for (let offset = 0; offset < teamIds.length; offset += 20) {
          const batch = await Promise.all(teamIds.slice(offset, offset + 20).map(id => loadGlobalDeviceRegistrationByDeviceId(env, id)));
          for (const record of batch) if (record) sharedRecords.push(record);
        }
        const candidates = mergeUniqueDevicesById([...selectableOwned,
          ...sharedRecords.map(scopedRemoteDeviceToDeviceRegistration)
            .filter((candidate): candidate is DeviceRegistration => Boolean(candidate))]);
        if (!sessionComputerId) await prepareCatalogPolicy(candidates.map(candidate => candidate.deviceId));
        const sharedById = new Map(sharedRecords.map(record => [record.deviceId, record]));
        // A page bootstrap checks the full roster. Overlap independent KV reads
        // within bounded batches while retaining the original candidate order.
        for (let offset = 0; offset < candidates.length; offset += 8) {
          const batch = candidates.slice(offset, offset + 8);
          const allowed = await Promise.all(batch.map(({ deviceId }) =>
            authorizeDevice(deviceId, sharedById.get(deviceId))
          ));
          for (const [index, { deviceId }] of batch.entries()) {
            if (allowed[index]) visible.push(devices.get(deviceId)!);
          }
        }
      }
      if (deviceId && !visible.some(device => remoteDeviceIdsMatch(device.deviceId, deviceId))) visible.unshift(devices.get(deviceId)!);
      visible = orderDevicesByHealthAndRecency(visible);
      const employeePage = inputs.isPage && Boolean(parseChatRoute(inputs.pathname, new URL(c.req.url).searchParams)?.employeeId);
      const selectedDevice = deviceId ? devices.get(deviceId) ?? null
        : employeePage ? null : selectPrimaryDevice(visible);
      deviceId = selectedDevice?.deviceId ?? null;
      if (!pipelineCatalog && deviceId && !((remoteEntitlements.get(userId) ?? 0) > Date.now())) {
        try {
          const billing = await mobileSubscriptionStatus(env as unknown as MobileBillingEnv, { id: userId, email: viewer.email ?? '' });
          if (!billing.entitled) { remoteEntitlements.delete(userId); return c.json({ error: 'subscription_required' }, 402); }
          rememberRemoteEntitlement(userId, billing.expiresAt);
        } catch { return c.json({ error: 'subscription_verification_unavailable' }, 503); }
      }
      const selectedRecord = deviceId ? [...records.entries()].find(([id]) => remoteDeviceIdsMatch(id, deviceId))?.[1] ?? null : null;
      const role = deviceId && !ownerDevices.has(deviceId) ? teamAccess.role(deviceId) : undefined;
      const restrictedTeamRole = isRestrictedTeamRole(role) ? role : undefined;
      if (restrictedTeamRole && !inputs.isDocument && !inputs.isAuth &&
          !allowsRestrictedTeamRoute(restrictedTeamRole, c.req.method, inputs.pathname))
        return c.json({ error: 'team_role_forbidden' }, 403);
      return { deviceId, workspaceId, selectedDevice, selectedRecord, visibleDevices: visible,
        allowedDeviceIds: visible.map(device => device.deviceId), restrictedTeamRole, signedProjectStreamDeviceId };
    } catch (error) {
      console.warn('[RemoteAccess] Device authorization unavailable', {
        method: c.req.method,
        route: remoteRouteTemplate(new URL(c.req.url).pathname),
        error: error instanceof Error ? error.name : typeof error,
      });
      return c.json({ error: 'authorization_unavailable' }, 503);
    }
  },
});
const createScopedServiceMiddleware = createRemoteRequestMiddleware;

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
  const allAllowedOrigins = new Set([...(env.AGLIT_APP_ORIGIN ? [env.AGLIT_APP_ORIGIN] : []), ...PRODUCTION_SESSION_SYNC_ORIGINS, ...devOrigins].filter(origin => isSameHostedEnvironmentOrigin(origin, env)));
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
  ensureRemoteAuthServices(c);
  const nonce = generateNonce();
  const env = getRemoteEnv(c);
  const sessionSyncOrigins = buildSessionSyncOrigins(env);
  try {
    const origin = c.req.header('Origin');
    // Management pages start on the shared marketing login. This exact-origin
    // handoff still validates the persisted session and CSRF; the receiving
    // page and API independently enforce human and team-admin permission.
    const managementHomepageHandoff = origin === 'https://aglit.ai' &&
      new URL(c.req.url).origin === 'https://pipelines.aglit.ai';
    if (
      !origin ||
      (!managementHomepageHandoff && !sessionSyncOrigins.has(origin))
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


const getRegisteredAuthenticatedUserId = (user: AuthenticatedUser): string | null => {
  const userId = user.registeredUserId?.trim();
  return userId || null;
};

const setAgentContextCookie = (
  headers: Headers,
  employeeId: string | null,
  isDev: boolean = false
) => {
  if (!employeeId) {
    return;
  }
  const encoded = encodeURIComponent(employeeId);
  // In dev mode (http://localhost), omit Secure flag so cookie is stored
  const secureFlag = isDev ? '' : ' Secure;';
  const cookieValue = `${EMPLOYEE_ID_COOKIE}=${encoded}; Path=/; HttpOnly;${secureFlag} SameSite=Strict; Max-Age=300`;
  headers.append('Set-Cookie', cookieValue);
  infoLog('[RemoteChatProxy] Setting agent context cookie', { employeeId, isDev });
};

const clearAgentContextCookie = (headers: Headers, isDev: boolean = false) => {
  const secureFlag = isDev ? '' : ' Secure;';
  const cookieValue = `${EMPLOYEE_ID_COOKIE}=; Path=/; HttpOnly;${secureFlag} SameSite=Strict; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Max-Age=0`;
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
const resolveApprovedDeviceOrigin = async (c: HonoRequestContext, device: DeviceRegistration): Promise<string | null> => {
  const env = getRemoteEnv(c);
  return getLocalDevRemoteAccessOriginForDevice(device.deviceId, env, c.req.raw) ||
    await resolveRegisteredDeviceTunnelOrigin(device.deviceId, env) || resolveDeviceTunnelOrigin(device, env).origin;
};
const resolveAuthorizedTunnelOrigin = async (c: HonoRequestContext, deviceId: string | null, nonce: string): Promise<string | Response> => {
  const device = authorizedRemoteDevice(c, deviceId);
  const origin = device ? await resolveApprovedDeviceOrigin(c, device) : null;
  return origin || respondWithError(c, buildOfflineDeviceErrorContent({ href: c.req.url, requestedDeviceSource: 'query', deviceId }), nonce);
};

const AGLIT_PROXY_TARGET_HOST_HEADER = 'x-aglit-proxy-target-host';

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
    if (!(await isDeviceViewerAuthorizedByTeam(env, scope.deviceId, actorEmail)))
      throw new TeamPolicyError('Invitation device denied');
  };
  const call = async (
    action: 'read' | 'prepare' | 'deliver',
    scope: Parameters<InvitationBootstrapRuntime['authorizeTarget']>[1],
    sessionId: string,
    deliveryAttempt?: string
  ) => {
    await authorizeTarget(actorEmail, scope);
    const record = await loadGlobalDeviceRegistrationByDeviceId(env, scope.deviceId);
    const approvedDevice = record ? scopedRemoteDeviceToDeviceRegistration(record) : null;
    const origin = approvedDevice ? await resolveApprovedDeviceOrigin(c, approvedDevice) : null;
    if (typeof origin !== 'string')
      throw new TeamPolicyError('Invitation runtime unavailable', 409);
    const target = new URL(REMOTE_API_PREFIX + '/invitation-conversations', origin);
    target.searchParams.set('employeeId', scope.employeeId);
    target.searchParams.set('deviceId', scope.deviceId);
    const body = JSON.stringify({
      ...scope,
      action,
      sessionId,
      invitationId: member.invitationId,
      team: { teamName: team.teamName, managerName: team.managerName, managerEmail: team.managerEmail,
        ...(team.managerMailboxEmail ? {managerMailboxEmail: team.managerMailboxEmail} : {}) },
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
      scope.employeeId,
      new TextEncoder().encode(body).buffer,
      { stripRemoteSessionHeader: true, invitationCapability }
    );
    let response: Response;
    try {
      response = await fetchDeviceRequest(env, scope.deviceId, request);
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
  _employeeId: string | null,
  bodyBuffer: ArrayBuffer | null = null,
  options?: ProxiedRequestOptions & {
    invitationCapability?: symbol;
    verifiedVoiceUserToken?: string | null;
    squadScope?: string;
    restrictedTeamRole?: RestrictedTeamRole;
  }
): Promise<Request> => {
  assertInvitationProxyTarget(targetUrl, options?.invitationCapability);
  const headers = new Headers(original.headers);
  const targetUrlObj = new URL(targetUrl);
  const originalUrl = new URL(original.url);
  const isVoiceUpgrade = original.headers.get('upgrade')?.toLowerCase() === 'websocket' &&
    isVoiceWebSocketPath(normalizeScopedPrefix(targetUrlObj.pathname));
  const voiceProtocol = isVoiceUpgrade
    ? readVoiceWebSocketProtocol(original.headers.get('sec-websocket-protocol'))
    : null;
  const voiceUserToken = isVoiceUpgrade ? options?.verifiedVoiceUserToken?.trim() || null : null;
  const isBootstrapAuthRequest =
    targetUrlObj.pathname === `${REMOTE_API_PREFIX}/auth` ||
    targetUrlObj.pathname === `${REMOTE_API_PREFIX}/auth/bootstrap` ||
    targetUrlObj.pathname.endsWith('/sessions/auth') ||
    targetUrlObj.pathname === `${REMOTE_API_PREFIX}/sessions`;
  const isSealedBootstrap = isBootstrapAuthRequest &&
    original.headers.get('x-aglit-bootstrap-version') === '2';
  const isPairingChallengeRequest = isBootstrapAuthRequest && original.method === 'GET' &&
    targetUrlObj.searchParams.get('pairDevice') === '1';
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
  let initialKeyEnrollment = false;
  if (isBootstrapAuthRequest && bodyBuffer) {
    try {
      const body = JSON.parse(new TextDecoder().decode(bodyBuffer));
      initialKeyEnrollment = isRecord(body) && Boolean(trimOptionalString(body.signingPublicKey)) &&
        Boolean(trimOptionalString(body.encryptionPublicKey)) &&
        typeof body.challengeId !== 'string' && typeof body.code !== 'string' && body.requestCode !== true;
    } catch { /* Opaque/encrypted request bodies are forwarded unchanged. */ }
  }
  const stripRemoteSessionHeader = options?.stripRemoteSessionHeader === true ||
    initialKeyEnrollment || isSealedBootstrap || isPairingChallengeRequest;

  // Remove sensitive headers so we never leak end-user credentials or cookies
  headers.delete('authorization');
  headers.delete('x-aglit-authorization');
  headers.delete('cookie');
  headers.delete('cf-access-authenticated-user-email');
  headers.delete('x-cloudflare-oauth-email');
  headers.delete(PUBLIC_API_REMOTE_AUTH_USER_EMAIL_HEADER);
  headers.delete('x-aglit-user-id');
  headers.delete('x-aglit-user-token');
  headers.delete(DEVICE_STATUS_HEADER);
  headers.delete('x-aglit-auth-mode');
  headers.delete(AGLIT_PROXY_TARGET_HOST_HEADER);
  // Worker-generated headers are assigned after authenticating this request.
  original.headers.forEach((_value, name) => {
    if (name.startsWith('x-aglit-worker-')) headers.delete(name);
  });
  headers.delete('x-aglit-remote-session');
  if (voiceProtocol?.hasCredentialProtocols) {
    // Never forward or echo the offered credential protocols at the endpoint.
    headers.set('sec-websocket-protocol', VOICE_WEBSOCKET_PROTOCOL);
  }
  // The desktop records these as session IP metadata. Do not let a viewer
  // supply them through the authenticated worker hop.
  headers.delete('x-aglit-remote-ip');
  headers.delete('true-client-ip');
  headers.delete('x-real-ip');
  headers.delete('x-forwarded-for');
  if (!isBootstrapAuthRequest) {
    headers.set(REMOTE_ACCESS_REQUEST_HEADER, '1');
    headers.set('x-aglit-remote-access-source', 'public-api');
  } else {
    headers.delete(REMOTE_ACCESS_REQUEST_HEADER);
    headers.delete('x-aglit-remote-access-source');
  }
  if (isBootstrapAuthRequest) {
    headers.delete('if-none-match');
    headers.delete('if-modified-since');
    headers.set('cache-control', 'no-store, no-cache, must-revalidate');
    headers.set('pragma', 'no-cache');
  }

  const safeCookies = filterSafeCookies(originalCookieHeader);
  let forwardedCookies =
    stripRemoteSessionHeader || remoteSessionHeaderExplicitlyBlank
      ? removeCookiesByName(safeCookies, REMOTE_SESSION_COOKIE_NAMES)
      : safeCookies;
  if (
    originalUrl.pathname.startsWith('/devices/') ||
    matchRemoteBrowserRoute(originalUrl.pathname) ||
    isRemoteRuntimeApiPath(originalUrl.pathname)
  ) {
    forwardedCookies = removeCookiesByName(forwardedCookies, new Set([EMPLOYEE_ID_COOKIE]));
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
  if (isVoiceUpgrade && !stripRemoteSessionHeader && voiceUserToken && user) {
    headers.set('x-aglit-user-token', voiceUserToken);
  }
  headers.delete('x-aglit-model-proxy-token');
  if (forwardedCookies) {
    headers.set('Cookie', forwardedCookies);
  }
  // Forward remote session token for user-authenticated remote chat (required for SSE/streams)
  // unless explicitly disabled by caller for device-scoped auth requests.
  const effectiveRemoteSession =
    voiceProtocol?.sessionToken ||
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
    headers.delete('x-aglit-request-signature');
    headers.delete('x-aglit-encrypted');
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
      squadScope: options?.squadScope,
      restrictedTeamRole: options?.restrictedTeamRole,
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
    if (options?.squadScope) headers.set('x-aglit-worker-squad-scope', options.squadScope);
    if (options?.restrictedTeamRole) headers.set('x-aglit-worker-team-role', options.restrictedTeamRole);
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
    // Sign-in approvals show where the request came from; only this signed copy is trusted.
    const clientLocation = encodeClientEdgeLocation(original);
    if (clientLocation) {
      const locationSignature = await crypto.subtle.sign(
        { name: 'RSASSA-PKCS1-v1_5' },
        privateKey,
        new TextEncoder().encode(buildClientLocationPayload({
          version: REMOTE_WORKER_IDENTITY_VERSION, location: clientLocation, timestamp, nonce,
        }))
      );
      headers.set(CLIENT_LOCATION_HEADER, clientLocation);
      headers.set(
        CLIENT_LOCATION_SIGNATURE_HEADER,
        btoa(String.fromCharCode(...new Uint8Array(locationSignature)))
      );
    }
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

/** Re-enter the existing consolidated remote boundary; site membership grants no device channel. */
export function dispatchPrivateSiteSdk(request: Request, env: RemoteChatEnv, execution: Context['executionCtx']) {
  return app.fetch(request, env, execution);
}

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
    DEVICE_STATUS_HEADER,
  ]) {
    headers.delete(header);
  }
  return headers;
};

const serveRemoteAccessPageEntry = async (
  c: HonoRequestContext,
  options: {
    isScopedAccessRoute: boolean;
    employeeId: string | null;
    deviceId: string | null;
    workspaceId?: string | null;
    authenticatedUser: AuthenticatedUser | null;
    nonce: string;
    url: URL;
  }
): Promise<Response> => {
  const {
    isScopedAccessRoute,
    employeeId,
    deviceId,
    workspaceId: _routeWorkspaceId,
    authenticatedUser,
    nonce,
    url,
  } = options;
  const context = getAuthorizedRemoteContext(c);
  const env = getRemoteEnv(c);
  const clientHint = url.searchParams.get('client')?.trim().toLowerCase() || null;
  const isMobileClientHint = clientHint === 'mobile';

  const devOrigins = parseAllowedOrigins(env);
  const isDev = hasDevOrigins(devOrigins);
  const isLocalDevRequest = isLocalDevRemoteSurfaceRequest(c.req.raw, env);
  // Local remote surfaces should use Vite so employee pages HMR like
  // the rest of the desktop UI. Mobile keeps same-origin proxied module URLs so
  // the WebView does not need to reach the raw Vite loopback host directly.
  const allowViteDev =
    isDev &&
    (isLocalDevHostname(url.hostname) ||
      isLocalDevRequest ||
      (env.ENVIRONMENT === 'development' && ['console.aglit.app', 'dev.aglit.ai'].includes(url.hostname)));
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
    useAbsoluteViteDevUrls: allowViteDev && shouldUseAbsoluteViteDevUrls(url.hostname, clientHint, isLocalDevRequest),
  });
  const basePath = REMOTE_ACCESS_PAGE_PREFIX;
  const apiPath = REMOTE_API_PREFIX;

  // In local dev, remote runtime API calls must target the public API worker
  // origin directly so signed worker identity/auth is preserved end-to-end.
  const normalizedRequestHostname = url.hostname.trim().toLowerCase();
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
  const workspaceId = context.workspaceId;
  const exposeScopedIds = Boolean(authenticatedUser);
  const publicLoginHint = null;
  let remoteBootstrap: PublicRemoteBootstrapPayload | null = null;
  if (isScopedAccessRoute && workspaceId && exposeScopedIds) {
    const requestedDeviceId = context.deviceId;
    const selectedDevice = context.selectedDevice;
    const orderedWorkspaceDevices = [...context.visibleDevices];
    const authModeHint = 'email';
    remoteBootstrap = buildPublicRemoteBootstrapPayload({
      requestedDeviceId,
      selectedDevice,
      devices: orderedWorkspaceDevices,
      authModeHint,
      workspaceId: context.workspaceId,
    });
  }

  // Don't prefetch agent metadata - let the frontend fetch with proper signing
  const activeSessionId = context.inputs.target.sessionId;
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
      (function() {
        var title = ${safeJson('Aglit AI')};
        var iconHref = '/favicon.png?v=2';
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
    </script>`;
  const unauthenticatedBootstrapScript = `
    <script nonce="${nonce}">
      window.__AGLIT_DISABLE_CLOUDFLARE_ANALYTICS__ = ${safeJson(analyticsDisabledForHtml)};
      window.__AGLIT_DISABLE_GOOGLE_ANALYTICS__ = ${safeJson(analyticsDisabledForHtml)};
      window.__AGLIT_PUBLIC_LOGIN_HINT__ = ${safeJson(publicLoginHint)};
    </script>`;
  const bootstrapScript = exposeScopedIds
    ? authenticatedBootstrapScript
    : unauthenticatedBootstrapScript;
  const surfaceMetaTag = `<meta name="aglit-app-surface" content="remote">`;
  const agentMetaTag =
    exposeScopedIds && employeeId
      ? `<meta name="aglit-remote-employee-id" content="${escapeHtml(employeeId)}">`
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
    title: 'Aglit AI',
    faviconHref: '/favicon.png?v=2',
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
    setAgentContextCookie(headers, employeeId, hasDevOrigins(allowedOrigins));
  }
  setDeviceContextCookie(headers, exposeScopedIds ? deviceId : null, hasDevOrigins(allowedOrigins));

  return new Response(html, { status: 200, headers });
};

const handleWorkspaceBrandingLogoRequest = async (c: HonoRequestContext): Promise<Response> => {
  const fallback = await fetchStaticAsset(getRemoteEnv(c), 'assets/company-assets/aglit/company-logo.png', c.req.method);
  const headers = new Headers(fallback?.headers);
  headers.set('Cache-Control', WORKSPACE_BRANDING_CACHE_CONTROL);
  headers.set('X-Robots-Tag', 'noindex');
  if (fallback?.ok) return new Response(c.req.method === 'HEAD' ? null : fallback.body, { status: fallback.status, headers });
  headers.set('Location', '/remote-access/assets/company-assets/aglit/company-logo.png');
  return new Response(null, { status: 302, headers });
};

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
    const result = await fetchDeviceRequest(env, request.targetDeviceId, upstreamRequest);
    transportStage = 'response';
    if (result.headers.get('x-aglit-encrypted') !== '1' ||
        !result.headers.get('content-type')?.includes('application/json')) {
      await result.body?.cancel();
      return c.json({ error: 'encrypted_channel_required' }, 502);
    }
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

const compactChatTimingStart = new WeakMap<Request, number>();
// Admission timing starts before the remote scope check and is reported only after device dispatch.

const handleChatRequest = async (c: HonoRequestContext) => {
  const sessionTiming = sessionAuthTiming.get(c.req.raw);
  const deviceTiming: { originLookupMs?: number } | undefined = sessionTiming ? {} : undefined;
  const admissionStartedAt = sessionTiming?.startedAt ?? compactChatTimingStart.get(c.req.raw);
  const admittedAt = admissionStartedAt === undefined ? undefined : Date.now();
  let deviceStartedAt: number | undefined;
  let deviceHeadersAt: number | undefined;
  const context = getAuthorizedRemoteContext(c);
  let requestNonce: string | null = null;
  const nonceForResponse = (): string => requestNonce ??= generateNonce();
  const authControlResponse = (body: Record<string, unknown>, status: number): Response => {
    const env = getRemoteEnv(c);
    const headers = new Headers({ 'content-type': 'application/json', 'cache-control': 'no-store' });
    applySecurityHeaders(headers, nonceForResponse(), parseAllowedOrigins(env));
    applyCorsHeaders(headers, context.inputs.credentials.origin ?? undefined, env);
    return new Response(JSON.stringify(body), { status, headers });
  };
  if (context.inputs.isAuth && c.req.method === 'POST' &&
      c.req.header('x-aglit-bootstrap-version') !== '2') {
    return authControlResponse({ authenticated: false, reason: 'encrypted_bootstrap_required' }, 426);
  }
  if (context.inputs.isAuth && c.req.method === 'GET') {
    const pairDevice = new URL(context.inputs.canonicalUrl).searchParams.get('pairDevice') === '1';
    if (context.principal.kind !== 'human') {
      return authControlResponse({ authenticated: false, requiresEmail: true, authMode: 'email' }, 401);
    }
    if (pairDevice && !context.inputs.target.explicitDevice) {
      return authControlResponse({ authenticated: false, reason: 'explicit_device_required' }, 400);
    }
    if (!pairDevice) {
      const selectedDeviceId = context.selectedDevice?.deviceId;
      return authControlResponse({
        authenticated: false,
        viewerAuthorized: Boolean(selectedDeviceId),
        requiresKeyEnrollment: Boolean(selectedDeviceId),
        requiresApiKey: false,
        requiresEmail: false,
        requiresTwoFactor: false,
        authMode: 'email',
        reason: selectedDeviceId ? 'key_enrollment_required' : 'device_not_found',
        ...(selectedDeviceId ? { selectedDeviceId } : {}),
      }, 200);
    }
  }
  if (context.principal.kind === 'employee') return proxyEmployeeRequest(c, context.principal.proof);
  if (context.principal.kind === 'handler-capability') return c.json({ error: 'capability_route_unavailable' }, 403);
  const nonce = nonceForResponse();
  const url = new URL(context.inputs.canonicalUrl);
  const env = getRemoteEnv(c);
  const earlyNormalizedPathname = context.inputs.pathname;
  const isEventStreamRequest = (c.req.header('accept') ?? '').toLowerCase().includes('text/event-stream');
  // A channel can cancel a single device read while the socket stays open.
  // Keep dispatched writes independent of the viewer's connection lifetime.
  const readCallerSignal = c.req.method === 'GET' || c.req.method === 'HEAD'
    ? c.req.raw.signal : undefined;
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
  const isAuthRequest = context.inputs.isAuth;
  const allowViteDev = isLocalDevHostname(url.hostname) || (env.ENVIRONMENT === 'development' && ['console.aglit.app', 'dev.aglit.ai'].includes(url.hostname));
  const compositeEmployeeId = context.inputs.target.employeeId;
  const requestedDeviceId = context.deviceId;
  const employeeId = compositeEmployeeId;
  const requestOrigin = context.inputs.credentials.origin ?? undefined;
  const canReportDesktopUpdate = context.principal.kind === 'human' && Boolean(context.selectedDevice) &&
    isRemoteRuntimeApiPath(url.pathname);
  const respondWithDesktopUpdate = (retryAfter: string): Response => {
    const result = authControlResponse({
      authenticated: false, reason: DESKTOP_UPDATING, error: DESKTOP_UPDATING,
    }, 503);
    result.headers.set(DEVICE_STATUS_HEADER, DESKTOP_UPDATING);
    result.headers.set('Retry-After', retryAfter);
    return result;
  };
  const desktopUpdateControlResponse = (response: Response): Response | null => {
    // This is transport metadata from the authorized device route. Construct
    // a fixed response and discard the unencrypted upstream body entirely.
    if (!canReportDesktopUpdate || response.status !== 503 ||
        response.headers.get(DEVICE_STATUS_HEADER) !== DESKTOP_UPDATING) return null;
    const retryAfter = response.headers.get('Retry-After');
    return retryAfter && /^(?:[1-9]|[1-5][0-9]|60)$/.test(retryAfter)
      ? respondWithDesktopUpdate(retryAfter) : null;
  };
  const announcedDesktopUpdateAfterFailure = async (response?: Response): Promise<Response | null> => {
    if (response && (!isTransientTunnelStatus(response.status) ||
        response.headers.get('x-aglit-encrypted') === '1')) return null;
    if (!canReportDesktopUpdate || !requestedDeviceId || !env.SCOPED_REMOTE_DEVICES ||
        c.req.raw.signal.aborted) return null;
    try {
      const identity = await enrolledComputerIdentity(env, requestedDeviceId, { requireEnabled: true });
      return identity && await desktopUpdatePending(env.SCOPED_REMOTE_DEVICES, identity)
        ? respondWithDesktopUpdate('2') : null;
    } catch {
      // Availability metadata is optional and must not hide the original error.
      return null;
    }
  };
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

  const isPageEntryRequest = context.inputs.isPage;
  const requestedWorkspaceId = context.workspaceId;
  const hasScopedAccessContext = Boolean(requestedWorkspaceId);
  const authenticatedUser = remoteHuman(c);
  if (isPageEntryRequest) {
    try {
      return await serveRemoteAccessPageEntry(c, {
        isScopedAccessRoute: hasScopedAccessContext,
        employeeId,
        deviceId: requestedDeviceId,
        workspaceId: requestedWorkspaceId,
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
  const buildWorkspaceTunnelFallbackResponse = async (
    forwardedPath: string
  ): Promise<Response | null> => {
    const normalizedForwardedPath = forwardedPath.split('?')[0] ?? forwardedPath;
    // Only the auth/bootstrap contract may describe an unavailable tunnel. Returning
    // fabricated 200 responses for agents, workspaces, chats, active sessions, or resources
    // turns a transport failure into authoritative empty product state. On a concrete chat URL
    // that can remount the home/new-chat shell even though routing never changed.
    if (!hasScopedAccessContext || normalizedForwardedPath !== REMOTE_ACCESS_AUTH_PATH) {
      return null;
    }

    return authControlResponse({
      authenticated: false,
      reason: 'tunnel_unreachable',
      error: 'tunnel_unreachable',
      message: getWorkspaceTunnelUnreachableMessage(requestedDeviceId),
    }, 502);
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

  const normalizeAuthProxyResponse = async (response: Response): Promise<Response> => {
    const allowedOrigins = parseAllowedOrigins(getRemoteEnv(c));
    const authHeaders = (encrypted: boolean): Headers => {
      const headers = new Headers({
        'content-type': 'application/json; charset=UTF-8',
        'cache-control': 'no-store',
      });
      if (encrypted) headers.set('x-aglit-encrypted', '1');
      applySecurityHeaders(headers, nonce, allowedOrigins);
      applyCorsHeaders(headers, requestOrigin, getRemoteEnv(c));
      return headers;
    };
    let responseShapeCategory = 'other';
    let errorCodeCategory = 'unknown';
    // Closed categories only (no upstream text, accounts or keys), logged in every
    // environment so a refused device answer can be diagnosed from the Worker tail.
    const logUpstreamRefusal = (outcome: 'rejected' | 'unavailable') => {
      const type = (response.headers.get('content-type') ?? '').toLowerCase();
      console.warn('[RemoteAccessAuth] private bootstrap upstream ' + outcome, {
        method: c.req.method,
        upstreamStatus: response.status,
        contentTypeCategory: !type ? 'empty' : type.includes('application/json') ? 'json' : type.includes('text/html') ? 'html' : 'other',
        sealedHeader: response.headers.get('x-aglit-encrypted') === '1',
        responseShapeCategory,
        errorCodeCategory,
      });
    };
    const reject = (): Response => {
      logUpstreamRefusal('rejected');
      return new Response(
        JSON.stringify({ authenticated: false, reason: 'encrypted_bootstrap_required' }),
        { status: 502, headers: authHeaders(false) }
      );
    };
    // A Desktop that is restarting or unreachable answers with a transport error page,
    // not an auth answer. Report it as retryable unavailability, not as a protocol refusal.
    const unavailable = (): Response => {
      logUpstreamRefusal('unavailable');
      return new Response(
        JSON.stringify({ authenticated: false, reason: 'device_unavailable' }),
        { status: 503, headers: authHeaders(false) }
      );
    };
    const contentType = response.headers.get('content-type') ?? '';
    if (!contentType.toLowerCase().includes('application/json') ||
        [204, 205, 304].includes(response.status)) {
      await response.body?.cancel().catch(() => undefined);
      return response.status >= 500 ? unavailable() : reject();
    }
    const bodyText = await response.text().catch(() => '');
    let parsed: unknown;
    try { parsed = JSON.parse(bodyText); } catch { return response.status >= 500 ? unavailable() : reject(); }
    if (isRecord(parsed)) {
      responseShapeCategory = parsed.bootstrapVersion === 2 || parsed._aglitEncrypted === true ? 'encrypted'
        : parsed.pairing !== undefined || parsed.challenge !== undefined ? 'pairing'
        : parsed.authenticated === false || typeof parsed.error === 'string' ? 'error' : 'other';
      const code = parsed.reason ?? parsed.error ?? parsed.code;
      // Only fixed generic identifiers; never upstream text, fields or account material.
      if (typeof code === 'string' && [
        'server_not_ready', 'authentication_required', 'unauthorized', 'device_not_found',
        'remote_access_disabled', 'not_authenticated', 'sign_in_required', 'invalid_request',
        'device_unavailable', 'encrypted_bootstrap_required',
        'remote_worker_identity_invalid', 'remote_worker_identity_required',
        'remote_worker_identity_unavailable', 'device_pairing_scope_denied', 'email_not_allowed',
      ].includes(code)) errorCodeCategory = code;
    }

    const v2AuthPost = c.req.method === 'POST' && response.ok &&
      c.req.header('x-aglit-bootstrap-version') === '2';
    if (v2AuthPost && response.headers.get('x-aglit-encrypted') === '1') {
      if (!isRecord(parsed) || Object.keys(parsed).length !== 3 ||
          parsed.bootstrapVersion !== 2 ||
          typeof parsed.serverEncryptionPublicKey !== 'string' || !parsed.serverEncryptionPublicKey ||
          !isRecord(parsed.envelope) || Object.keys(parsed.envelope).length !== 4 ||
          parsed.envelope._aglitEncrypted !== true ||
          parsed.envelope.algorithm !== 'AES-256-GCM' ||
          typeof parsed.envelope.nonce !== 'string' ||
          typeof parsed.envelope.ciphertext !== 'string') return reject();
      return new Response(bodyText, { status: response.status, headers: authHeaders(true) });
    }

    // GET is a preflight, and unsealed POSTs may carry only pairing metadata.
    // Never forward legacy session material, arbitrary nested fields, or cookies.
    if (!isRecord(parsed) || parsed.authenticated !== false ||
        !Object.keys(parsed).every(key => [
          'authenticated', 'viewerAuthorized', 'requiresKeyEnrollment', 'authMode',
          'requiresTwoFactor', 'requiresApiKey', 'requiresEmail',
          'challenge', 'pairing', 'reason', 'message', 'error', 'enrollmentRevoked', 'refusedKeyFingerprint',
        ].includes(key))) return reject();
    const challenge = parsed.challenge;
    const pairing = parsed.pairing;
    const metadataOnly =
      ['viewerAuthorized', 'requiresKeyEnrollment', 'requiresTwoFactor',
        'requiresApiKey', 'requiresEmail'].every(key =>
        parsed[key] === undefined || typeof parsed[key] === 'boolean') &&
      (parsed.authMode === undefined || parsed.authMode === 'email') &&
      (parsed.enrollmentRevoked === undefined || parsed.enrollmentRevoked === true) &&
      (parsed.refusedKeyFingerprint === undefined ||
        response.status === 401 && parsed.reason === 'enrollment_pairing_required' &&
        typeof parsed.refusedKeyFingerprint === 'string' && /^[0-9a-f]{16}$/.test(parsed.refusedKeyFingerprint)) &&
      ['reason', 'message', 'error'].every(key =>
        parsed[key] === undefined || typeof parsed[key] === 'string') &&
      (challenge === undefined || isRecord(challenge) &&
        Object.keys(challenge).length === (challenge.issuerDeviceId === undefined ? 5 : 6) &&
        Object.keys(challenge).every(key => [
          'challengeId', 'deviceLabel', 'userAgentSummary', 'createdAt', 'expiresAt', 'issuerDeviceId',
        ].includes(key)) &&
        ['challengeId', 'deviceLabel', 'createdAt', 'expiresAt'].every(key =>
          typeof challenge[key] === 'string') &&
        (challenge.userAgentSummary === null || typeof challenge.userAgentSummary === 'string') &&
        (challenge.issuerDeviceId === undefined ||
          typeof challenge.issuerDeviceId === 'string' && /^[A-Za-z0-9._:-]{1,128}$/.test(challenge.issuerDeviceId))) &&
      (pairing === undefined || isRecord(pairing) &&
        Object.keys(pairing).length === 3 && pairing.version === 1 &&
        typeof pairing.exchangeId === 'string' && typeof pairing.message === 'string');
    if (!metadataOnly) return reject();
    return new Response(bodyText, { status: response.status, headers: authHeaders(false) });
  };

  infoLog('[RemoteChatProxy] Resolving tunnel base URL:', {
    authenticatedUserEmail: proxiedAuthenticatedUser?.email ?? null,
    authenticatedUserId: authenticatedUser?.id ?? null,
    lookedUpUserId: user?.id ?? null,
    employeeId,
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
    agentBaseOrResponse = localDevRemoteProxyBaseUrl ||
      await resolveAuthorizedTunnelOrigin(c, requestedDeviceId, nonce);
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
    return await announcedDesktopUpdateAfterFailure(agentBaseOrResponse) ?? agentBaseOrResponse;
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

  const forwardedPath = canonicalizeRemoteAccessPath(url.pathname || '/');
  if (!localDevRemoteProxyBaseUrl)
    infoLog('[RemoteChatProxy] Prepared upstream route', {
      method: c.req.raw.method.toUpperCase(),
      path: url.pathname,
      forwardedPath,
      requestedWorkspaceId,
      requestedDeviceId,
      agentBaseUrl,
    });

  const scopedAssetResponse = await tryServeScopedAssetRequest(
    env,
    REMOTE_ACCESS_PAGE_PREFIX,
    forwardedPath,
    c.req.method,
    nonce,
    {
      allowViteDev,
      employeeIdForCookie: context.inputs.target.employeeId ? employeeId : null,
      setAgentCookie: setAgentContextCookie,
    }
  );
  if (scopedAssetResponse) {
    return scopedAssetResponse;
  }

  let currentAgentBaseUrl = agentBaseUrl;
  let tunnelRefreshAttempted = false;
  const resolveRetryAgentBaseUrl = (): Promise<string | Response> =>
    resolveAuthorizedTunnelOrigin(c, requestedDeviceId, nonce);
  // Handle WebSocket upgrade requests (e.g., /voice/ws)
  const upgradeHeader = c.req.header('Upgrade');
  if (upgradeHeader?.toLowerCase() === 'websocket') {
    if (isPrivateSshStream(forwardedPath) || isPrivateSshStream(url.pathname)) {
      // Never create public ingress or use the development public fallback for
      // SSH. A team viewer or employee grant is insufficient for a shell stream.
      const context = getAuthorizedRemoteContext(c);
      const identity = requestedDeviceId ? await enrolledComputerIdentity(env, requestedDeviceId) : null;
      const projectStream = requestedDeviceId && context.signedProjectStreamDeviceId === requestedDeviceId &&
        context.deviceId === requestedDeviceId && url.searchParams.get('projectOnly') === '1';
      if (!projectStream && !mayOpenPrivateSsh(env, context, identity, requestedDeviceId || ''))
        return c.json({ error: 'private_ssh_owner_required' }, 403);
    }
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
    infoLog('[RemoteChatProxy]   employeeId:', employeeId);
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
    const upstreamForwardedPath = isAuthRequest && c.req.method === 'POST'
      ? `${REMOTE_API_PREFIX}/auth/bootstrap`
      : resolveUpstreamForwardedPath(forwardedPath);
    const target = new URL(`${proxyAgentOrigin}${upstreamForwardedPath}${forwardedSearch}`);
    target.searchParams.delete('remoteSession');
    const targetUrl = target.toString();

    infoLog('[RemoteChatProxy]   Target URL for fetch:', urlForLog(targetUrl));

    let verifiedVoiceUserToken: string | null = null;
    if (isVoiceWebSocketPath(normalizeScopedPrefix(target.pathname))) {
      if (['session', 'remoteSession', 'token', 'email'].some(name => url.searchParams.has(name)))
        return c.json({ error: 'voice_url_credentials_retired' }, 401);
      const offered = readVoiceWebSocketProtocol(c.req.header('sec-websocket-protocol') ?? null);
      const tokens = [
        offered.userToken,
        c.req.header('x-aglit-user-token'),
      ].map(value => value?.trim()).filter((value): value is string => Boolean(value));
      if (new Set(tokens).size === 1 &&
          tokens[0] && tokens[0].length <= 4096 && !/[\x00-\x20\x7f]/.test(tokens[0])) {
        const authService = c.get('authService') as AuthorizationService;
        const tokenUser = await authService.verifyGoogleApiAccessToken(tokens[0]);
        if (authenticatedUser?.email &&
            tokenUser?.email?.trim().toLowerCase() === authenticatedUser.email.trim().toLowerCase())
          verifiedVoiceUserToken = tokens[0];
      }
    }

    // WebSocket upgrades use the same signed identity and registered-device transport as HTTP.
    // A model token alone cannot authenticate the desktop publisher presence channel.
    try {
      const proxyRequest = await createProxiedRequest(
        env,
        c.req.raw,
        targetUrl,
        proxiedAuthenticatedUser,
        employeeId,
        null,
        {
          workerIdentity: {
            email: proxiedAuthenticatedUser?.email ?? authenticatedUser?.email ?? null,
            userId: authenticatedUser?.id ?? null,
            deviceId: requestedDeviceId,
            authMode: 'email',
          },
          verifiedVoiceUserToken,
        }
      );
      infoLog(
        '[RemoteChatProxy] Attempting signed WebSocket proxy to:',
        urlForLog(proxyRequest.url)
      );
      const upstreamResponse = await fetchDeviceRequest(env, requestedDeviceId ?? '', proxyRequest);
      const updating = desktopUpdateControlResponse(upstreamResponse) ??
        await announcedDesktopUpdateAfterFailure(upstreamResponse);
      if (updating) {
        await upstreamResponse.body?.cancel();
        return updating;
      }

      infoLog('[RemoteChatProxy] WebSocket upstream response:', {
        status: upstreamResponse.status,
        statusText: upstreamResponse.statusText,
        hasWebSocket: !!upstreamResponse.webSocket,
      });

      // Check if we got a WebSocket upgrade response
      if (upstreamResponse.webSocket) {
        infoLog('[RemoteChatProxy] ✅ WebSocket upgrade successful, returning connection');
        // Return the response directly - Cloudflare handles the WebSocket proxying
        const headers=new Headers();
        const protocol=upstreamResponse.headers.get('sec-websocket-protocol');
        const offered=(proxyRequest.headers.get('sec-websocket-protocol')??'').split(',').map(value=>value.trim());
        if(protocol&&offered.includes(protocol))headers.set('sec-websocket-protocol',protocol);
        return new Response(null, {
          status: 101,
          webSocket: upstreamResponse.webSocket,
          headers,
        });
      }

      // If not a WebSocket response, check the status
      if (upstreamResponse.status === 101) {
        // Got 101 but no webSocket property - unexpected
        console.warn('[RemoteChatProxy] ⚠️ Got 101 but no webSocket property');
        return upstreamResponse;
      }

      // A failed upgrade can contain an entire error page or private data.
      // Release the stream without buffering or forwarding upstream text.
      await upstreamResponse.body?.cancel().catch(() => undefined);
      console.warn('[RemoteChatProxy] WebSocket upgrade failed', {
        status: upstreamResponse.status,
      });

      return respondWithError(
        c,
        {
          status: upstreamResponse.status >= 400 ? upstreamResponse.status : 502,
          code: 'websocket_upgrade_failed',
          title: 'WebSocket connection failed',
          message: 'Could not establish a WebSocket connection to your desktop.',
        },
        nonce
      );
    } catch (error) {
      const updating = await announcedDesktopUpdateAfterFailure();
      if (updating) return updating;
      console.error('[RemoteChatProxy] WebSocket proxy error', { code: remoteProxyFailureCode(error) });
      return respondWithError(
        c,
        {
          status: 502,
          code: 'websocket_proxy_error',
          title: 'WebSocket proxy error',
          message: 'Failed to connect to your desktop.',
        },
        nonce
      );
    }
  }

  const method = c.req.raw.method.toUpperCase();
  const hasSignedNonce = Boolean(c.req.header('x-aglit-request-nonce') || c.req.query('_nonce'));
  const isIdempotentMethod = method === 'GET' || method === 'HEAD' || method === 'OPTIONS';
  const canRetryRequest = isIdempotentMethod && !hasSignedNonce;
  const hasBody = !SAFE_HTTP_METHODS.has(method);
  let squadScope: string | undefined;
  const creationPath = resolveUpstreamForwardedPath(forwardedPath);
  if (!context.restrictedTeamRole && method === 'POST' &&
      (creationPath === `${REMOTE_API_PREFIX}/sessions/init` || creationPath === `${REMOTE_API_PREFIX}/chats/init`)) {
    const teamSelectors = url.searchParams.getAll('squadTeamId');
    const automatic = url.searchParams.getAll('squadAuto');
    if (teamSelectors.length || automatic.length) {
      if (automatic.length
          ? automatic.length !== 1 || automatic[0] !== '1' || teamSelectors.length !== 0
          : teamSelectors.length !== 1 || !teamSelectors[0] || teamSelectors[0].length > 128) {
        return authControlResponse({ error: 'invalid_squad_team' }, 400);
      }
      try {
        const scope = await resolveSquadCreationScope(c, env, teamSelectors[0]);
        if (scope) {
          if (scope.deviceId !== requestedDeviceId || scope.ownerEmail !== proxiedAuthenticatedUser?.email?.trim().toLowerCase())
            return authControlResponse({ error: 'squad_team_not_authorized' }, 403);
          const boundScope = { ...scope, sessionId: crypto.randomUUID() };
          const signature = await crypto.subtle.sign(
            'RSASSA-PKCS1-v1_5', await importRemoteWorkerIdentityPrivateKey(env), squadCreationProofPayload(boundScope),
          );
          squadScope = encodeURIComponent(JSON.stringify({ ...boundScope, proof: base64urlEncode(new Uint8Array(signature)) }));
        } else if (!automatic.length) {
          return authControlResponse({ error: 'squad_team_not_authorized' }, 403);
        }
      } catch {
        return authControlResponse({ error: 'squad_team_unavailable' }, 503);
      }
    }
  }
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

  proxyAttempt: while (true) {
    // Local desktop HMR briefly closes the loopback origin. Retrying every open mini-chat inside
    // Wrangler amplifies that normal gap into a CPU/log storm. Fail one request quickly and let
    // the browser's existing retry reconnect after the single desktop runtime is listening again.
    let allowTunnelRefreshRetry = canRetryRequest && !tunnelRefreshAttempted && !localDevRemoteProxyBaseUrl;
    const proxyAgentOrigin = currentAgentBaseUrl.replace(/\/$/, '');
    const upstreamForwardedPath = isAuthRequest && c.req.method === 'POST'
      ? `${REMOTE_API_PREFIX}/auth/bootstrap`
      : resolveUpstreamForwardedPath(forwardedPath);
    const target = new URL(`${proxyAgentOrigin}${upstreamForwardedPath}${forwardedSearch}`);
    const targetUrl = target.toString();
    let fetchFailure: { error: unknown; code: string; durationMs: number } | undefined;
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
          employeeId,
          bodyBuffer,
          {
            squadScope,
            restrictedTeamRole: context.restrictedTeamRole,
            workerIdentity: {
              email: proxiedAuthenticatedUser?.email ?? null,
              userId: authenticatedUser?.id ?? null,
              deviceId: requestedDeviceId,
              authMode: 'email',
            },
          }
        );

      // Set when this hop's own deadline aborted the device request. That is a
      // slow (overloaded) computer, not a transport blip: retrying doubles both
      // the caller's wait and the load on the computer that is already behind.
      let upstreamDeadlineExceeded = false;
      const executeFetch = async (overrideTargetUrl?: string): Promise<Response> => {
        fetchFailure = undefined;
        readCallerSignal?.throwIfAborted();
        const requestBuildStartedAt = Date.now();
        const request =
          overrideTargetUrl && overrideTargetUrl !== targetUrl
            ? await createProxiedRequest(
                env,
                c.req.raw,
                overrideTargetUrl,
                proxiedAuthenticatedUser,
                employeeId,
                bodyBuffer,
                {
                  squadScope,
                  restrictedTeamRole: context.restrictedTeamRole,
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
        const upstreamTimeoutMs = folderSyncExchangeTimeoutMs(method, forwardedPath, isEventStream
          ? REMOTE_CHAT_PROXY_EVENT_STREAM_CONNECT_TIMEOUT_MS
          : isNativeVoiceOfferProxyRequest(method, forwardedPath)
            ? 75_000
          : isLongLivedRemoteChatProxyRequest(forwardedPath, acceptHeader)
            ? REMOTE_CHAT_PROXY_LONG_POLL_TIMEOUT_MS
            : canUseWorkspaceTunnelFallback(forwardedPath)
              ? 2_500
              : hasScopedAccessContext
                ? 15_000
                : 30_000);
        readCallerSignal?.throwIfAborted();
        const abortController = new AbortController();
        const timeoutId = setTimeout(() => abortController.abort(), upstreamTimeoutMs);
        const signal = readCallerSignal
          ? AbortSignal.any([readCallerSignal, abortController.signal])
          : abortController.signal;
        const fetchOptions = isEventStream
          ? { cf: { cacheEverything: false }, signal }
          : { signal };
        const fetchStartedAt = Date.now();
        if (admittedAt !== undefined) deviceStartedAt = fetchStartedAt;
        try {
          const response = await fetchDeviceRequest(env, requestedDeviceId ?? '', request, fetchOptions, deviceTiming);
          recordWebRtcSignalingUpstreamStatus(c.req.raw, response.status);
          if (admittedAt !== undefined) deviceHeadersAt = Date.now();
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
          if (readCallerSignal?.aborted) throw error;
          if (abortController.signal.aborted) upstreamDeadlineExceeded = true;
          fetchFailure = {
            error,
            code: upstreamDeadlineExceeded ? 'worker_upstream_deadline' : remoteProxyFailureCode(error),
            durationMs: elapsedMs(fetchStartedAt),
          };
          if (localDevRemoteProxyBaseUrl) {
            const code = (error as { cause?: { code?: unknown }; code?: unknown } | null)?.cause?.code ?? (error as { code?: unknown } | null)?.code;
            console.warn('[RemoteChatProxy] Local upstream transport failure', {
              method, forwardedPath: forwardedPath.split('?')[0],
              elapsedMs: elapsedMs(fetchStartedAt),
              errorName: error instanceof Error ? error.name : 'UnknownError',
              code: typeof code === 'string' && /^[A-Z_]{1,48}$/.test(code) ? code : 'unknown',
              timedOut: abortController.signal.aborted,
            });
          }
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

      const retryDelays = localDevRemoteProxyBaseUrl || !canRetryRequest ? [] : [0];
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
            upstreamDeadlineExceeded ||
            c.req.raw.signal.aborted ||
            !isRetryableRemoteProxyFetchError(error)
          ) {
            throw error;
          }
          if (hasSignedNonce) {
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
            '[RemoteChatProxy] Upstream fetch failed, retrying',
            { attempt: attempt + 1, maxAttempts: retryDelays.length + 1, error }
          );
          continue;
        }

        const updating = desktopUpdateControlResponse(response) ??
          await announcedDesktopUpdateAfterFailure(response);
        if (updating) {
          await response.body?.cancel();
          return updating;
        }
        if (!isTransientTunnelStatus(response.status)) {
          break;
        }
        if (canUseWorkspaceTunnelFallback(forwardedPath)) {
          const workspaceTunnelFallback = await buildWorkspaceTunnelFallbackResponse(forwardedPath);
          if (workspaceTunnelFallback) {
            await response.body?.cancel();
            return workspaceTunnelFallback;
          }
        }
        if (hasSignedNonce) {
          console.warn(
            '[RemoteChatProxy] Upstream returned',
            response.status,
            'for signed request, not retrying'
          );
          break;
        }
        // Bound routing failures to one authorized origin refresh and one retry.
        // Replacement origins can be tried immediately; a stable managed alias
        // keeps one brief retry for a connector that recovers in place.
        if (response.status === 530 && isIdempotentMethod) {
          if (allowTunnelRefreshRetry) {
            tunnelRefreshAttempted = true;
            allowTunnelRefreshRetry = false;
            const refreshedAgentBaseOrResponse = await resolveRetryAgentBaseUrl();
            if (typeof refreshedAgentBaseOrResponse !== 'string') {
              await response.body?.cancel();
              return refreshedAgentBaseOrResponse;
            }
            const refreshedOrigin = normalizeLoopbackBaseUrl(refreshedAgentBaseOrResponse)
              .replace(/\/$/, '');
            if (refreshedOrigin !== proxyAgentOrigin) {
              await response.body?.cancel();
              currentAgentBaseUrl = refreshedOrigin;
              continue proxyAttempt;
            }
            if (attempt < retryDelays.length) {
              await response.body?.cancel();
              continue;
            }
          }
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
            '[RemoteChatProxy] Upstream returned retryable status, retrying',
            { status: response.status, attempt: attempt + 1, maxAttempts: retryDelays.length + 1 }
          );
          await response.body?.cancel();
        }
      }
      if (!response) {
        throw lastFetchError ?? new Error('Remote tunnel fetch failed before receiving a response');
      }

      const isRemoteApiResponse = isRemoteRuntimeApiPath(url.pathname) && !isAuthRequest;
      const isPublicHealthResponse = url.pathname === `${REMOTE_API_PREFIX}/health`;
      const isEncryptedNotificationAsset =
        /^\/remote-access\/api\/notification-assets\/[^/]+$/.test(url.pathname);
      if (isRemoteApiResponse && !isPublicHealthResponse) {
        const contentType = response.headers.get('content-type')?.toLowerCase() ?? '';
        const encryptedHeader = isEncryptedNotificationAsset
          ? response.headers.get('x-aglit-encrypted-blob') === '1'
          : response.headers.get('x-aglit-encrypted') === '1';
        if (!encryptedHeader || !contentType.includes('application/json') &&
            !(contentType.includes('text/event-stream') && !isEncryptedNotificationAsset) ||
            [204, 205, 304].includes(response.status)) {
          // Metadata only: method, route template, status and representation flags.
          // No identifiers, query, headers or body leave this hop.
          console.warn('[RemoteChatProxy] Upstream channel rejected', {
            method, route: remoteRouteTemplate(forwardedPath),
            status: response.status, encrypted: encryptedHeader,
            contentType: contentType.includes('text/event-stream') ? 'text/event-stream'
              : contentType.includes('application/json') ? 'application/json' : 'other',
          });
          await response.body?.cancel();
          const status = response.status === 401 || response.status === 403
            ? response.status : 502;
          return authControlResponse({ error: 'encrypted_channel_required' }, status);
        }
      }

      if (isAuthRequest) return normalizeAuthProxyResponse(response);

      // Handle 304 Not Modified - pass through directly without body
      // HTTP 304 responses must not have a body per the spec
      if (response.status === 304) {
        const headers = normalizeProxiedResponseHeaders(response.headers);
        if (currentAgentBaseUrl) {
          headers.set('x-aglit-proxied-origin', currentAgentBaseUrl);
        }
        setAgentContextCookie(headers, employeeId, hasDevOrigins(parseAllowedOrigins(env)));
        return new Response(null, { status: 304, headers });
      }

      const mutableHeaders = normalizeProxiedResponseHeaders(response.headers);
      if (currentAgentBaseUrl) {
        mutableHeaders.set('x-aglit-proxied-origin', currentAgentBaseUrl);
      }

      // Keep remote-session cookies scoped under /remote-access so they don't bleed into
      // /api/users/me/* device-management calls.
      normalizeRemoteSessionResponseCookies(mutableHeaders, c.req.url);

      infoLog('[RemoteChatProxy] Upstream response', {
        status: response.status,
        statusText: response.statusText,
        contentType: mutableHeaders.get('content-type') ?? null,
      });

      const contentType = mutableHeaders.get('content-type') || '';
      if (contentType.includes('text/html')) {
        const html = await response.text();
        const apiPrefix = REMOTE_API_PREFIX;
        // In dev mode, use relative URLs so Vite proxy can forward requests.
        // This avoids CORS issues when the page is served via Vite.
        const devOriginsForHtml = parseAllowedOrigins(env);
        const isDevForHtml = hasDevOrigins(devOriginsForHtml);
        // Use relative path in dev mode, absolute URL in production
        const proxiedApiBase = isDevForHtml ? apiPrefix : `${url.origin}${apiPrefix}`;
        const runtimeBootstrapHtml = `<script nonce="${escapeHtml(nonce)}">window.__API_BASE_URL__=${safeJson(proxiedApiBase)};window.__REMOTE_CHAT_API_BASE_PATH__=${safeJson(apiPrefix)};</script>`;
        const finalizedHtml = await transformRemoteHtml(html, {
          basePrefix: REMOTE_ACCESS_PAGE_PREFIX,
          headHtml:
            runtimeBootstrapHtml +
            buildRemoteUserBootstrapHtml(authenticatedUser, nonce),
          nonce,
        });
        mutableHeaders.delete('content-length');
        mutableHeaders.set('cache-control', 'no-store, no-cache, must-revalidate, max-age=0');
        mutableHeaders.set('pragma', 'no-cache');
        mutableHeaders.set('expires', '0');
        const allowedOriginsHtml = parseAllowedOrigins(env);
        applySecurityHeaders(mutableHeaders, nonce, allowedOriginsHtml);
        applyCorsHeaders(mutableHeaders, requestOrigin, env);
        if (context.inputs.target.employeeId) {
          setAgentContextCookie(mutableHeaders, employeeId, hasDevOrigins(allowedOriginsHtml));
        }
        if (context.inputs.isRoot && allowViteDev && !context.inputs.target.explicitDevice) {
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
          const caller = c.req.raw.signal;
          let finished = false;
          let onDisconnect: () => void;
          const finish = () => {
            finished = true;
            caller.removeEventListener('abort', onDisconnect);
          };
          const cancel = async (reason: unknown) => {
            if (finished) return;
            finish();
            try {
              await reader.cancel(reason);
            } catch {
              // The device fetch may already have aborted with the viewer.
            } finally {
              reader.releaseLock();
            }
          };
          responseBody = new ReadableStream<Uint8Array>({
            start(controller) {
              onDisconnect = () => {
                if (finished) return;
                void cancel(caller.reason);
                controller.close();
              };
              if (caller.aborted) onDisconnect();
              else caller.addEventListener('abort', onDisconnect, { once: true });
            },
            // Read only when the viewer has capacity. A stalled viewer must
            // never cause an unbounded queue of encrypted device events.
            async pull(controller) {
              try {
                const { value, done } = await reader.read();
                if (finished) return;
                if (!done) {
                  controller.enqueue(value);
                  return;
                }
              } catch (error) {
                if (finished) return;
                if ((error as { name?: unknown })?.name !== 'AbortError') {
                  console.warn('[RemoteChatProxy] SSE upstream closed unexpectedly', error);
                }
              }
              finish();
              reader.releaseLock();
              controller.close();
            },
            cancel,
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
      if (context.inputs.target.employeeId) {
        setAgentContextCookie(mutableHeaders, employeeId, hasDevOrigins(allowedOriginsForCookie));
      }
      if (requestedDeviceId) {
        setDeviceContextCookie(
          mutableHeaders,
          requestedDeviceId,
          hasDevOrigins(allowedOriginsForCookie)
        );
      }
      if (admissionStartedAt !== undefined && admittedAt !== undefined &&
          deviceStartedAt !== undefined && deviceHeadersAt !== undefined) {
        // The sign-in and device-access checks run before worker_scope starts.
        const boundary = remoteBoundaryTiming.get(c.req.raw);
        const reads = sessionReadTiming.get(c.req.raw);
        mutableHeaders.append('Server-Timing', [
          ...(boundary ? [
            `worker_authenticate;dur=${boundary.authenticateMs}`, `worker_authorize;dur=${boundary.authorizeMs}`,
          ] : []),
          ...(reads?.held ? ['worker_session_held;dur=0'] : []),
          ...(reads?.authority !== undefined ? [`worker_session_authority;dur=${reads.authority}`] : []),
          ...(reads?.revocation !== undefined ? [`worker_session_revocation;dur=${reads.revocation}`] : []),
          ...(reads?.passkeyPolicy !== undefined ? [`worker_passkey_policy;dur=${reads.passkeyPolicy}`] : []),
          `worker_scope;dur=${admittedAt - admissionStartedAt}`,
          ...(sessionTiming?.accountAuthMs !== undefined ? [
            `worker_account_auth;dur=${sessionTiming.accountAuthMs}`,
          ] : []),
          ...(sessionTiming?.authority !== undefined ? [`worker_session_authority;dur=${sessionTiming.authority}`] : []),
          ...(sessionTiming?.revocation !== undefined ? [`worker_session_revocation;dur=${sessionTiming.revocation}`] : []),
          ...(sessionTiming?.passkeyPolicy !== undefined ? [`worker_passkey_policy;dur=${sessionTiming.passkeyPolicy}`] : []),
          `worker_route;dur=${deviceStartedAt - admittedAt}`,
          `worker_device_headers;dur=${deviceHeadersAt - deviceStartedAt}`,
          ...(deviceTiming?.originLookupMs !== undefined ? [
            `worker_private_origin;dur=${deviceTiming.originLookupMs}`,
          ] : []),
          `worker_response;dur=${Date.now() - deviceHeadersAt}`,
        ].join(', '));
      }
      return new Response(responseBody, {
        status: response.status,
        statusText: response.statusText,
        headers: mutableHeaders,
      });
    } catch (error) {
      if (readCallerSignal?.aborted) return new Response(null, { status: 499 });
      if (isFetchNetworkError(error) || isRetryableRemoteProxyFetchError(error) || error instanceof TunnelRefreshRequiredError) {
        const updating = await announcedDesktopUpdateAfterFailure();
        if (updating) return updating;
      }
      if (error instanceof TunnelRefreshRequiredError) {
        tunnelRefreshAttempted = true;
        console.warn('[RemoteChatProxy] Tunnel became unreachable; refreshing registration', {
          employeeId,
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
        const workspaceTunnelFallback = await buildWorkspaceTunnelFallbackResponse(forwardedPath);
        if (workspaceTunnelFallback) {
          return workspaceTunnelFallback;
        }
      }

      // Log the failure code explicitly. Worker logs can retain an Error stack without its message.
      const failedFetch = fetchFailure && fetchFailure.error === error ? fetchFailure : undefined;
      console.error('[RemoteChatProxy] Proxy error:', {
        method,
        route: remoteRouteTemplate(forwardedPath),
        stage: failedFetch ? 'device_fetch' : 'proxy_handler',
        code: failedFetch?.code ?? remoteProxyFailureCode(error),
        ...(failedFetch ? { durationMs: failedFetch.durationMs } : {}),
      });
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
  generateNonce,
  getRemoteEnv,
  parseAllowedOrigins,
});

export function registerRemoteAccessWorkerApp<E extends Env>(
  targetApp: Hono<E>,
  options: { standalone?: boolean } = {}
) {
  const standalone = options.standalone ?? false;
  const scopedServiceMiddleware = createScopedServiceMiddleware();
  const scopedMiddlewareWithTiming: MiddlewareHandler = (c, next) => {
    const environment = getRemoteEnv(c).ENVIRONMENT;
    if ((environment === 'development' || environment === 'staging') &&
        c.req.path.startsWith('/remote-access/api/') && !compactChatTimingStart.has(c.req.raw)) {
      compactChatTimingStart.set(c.req.raw, Date.now());
    }
    return scopedServiceMiddleware(c, next);
  };
  // Hono's route-builder type is invariant in the parent app environment. The
  // registrar only uses the common routing surface; request bindings are read
  // by the handlers from their validated RemoteChatEnv contract.
  const routeApp = targetApp as unknown as Hono;

  const registerScopedMiddleware = (pattern: string) => {
    routeApp.use(pattern, scopedMiddlewareWithTiming);
  };

  const retireSessionSyncRoute = (c: HonoRequestContext) => {
    c.header('Cache-Control', 'no-store');
    return c.json({ error: 'session_sync_route_retired' }, 410);
  };
  for (const path of RETIRED_SESSION_SYNC_PATHS) {
    routeApp.all(path, retireSessionSyncRoute);
    routeApp.all(`${path}/*`, retireSessionSyncRoute);
  }

  if (standalone) {
    routeApp.use('*', scopedMiddlewareWithTiming);
  } else {
    const scopedPatterns = [...REMOTE_ACCESS_PROXY_ROUTE_PATTERNS];
    scopedPatterns.push(SESSION_SYNC_CANONICAL_PATH);
    scopedPatterns.push(REMOTE_PIPELINE_DEVICE_CATALOG_PATH);
    scopedPatterns.forEach(registerScopedMiddleware);
  }

  routeApp.options(SESSION_SYNC_CANONICAL_PATH, handleSessionSyncOptions);
  routeApp.post(SESSION_SYNC_CANONICAL_PATH, handleSessionSync);

  // CORS preflight handlers for remote-access API routes (must be registered before .all())
  for (const routePattern of REMOTE_ACCESS_PROXY_ROUTE_PATTERNS) {
    routeApp.options(routePattern, handleRemoteAccessOptions);
  }

  routeApp.get(WORKSPACE_BRANDING_LOGO_PATH, handleWorkspaceBrandingLogoRequest);
  // Account-level discovery stays outside the encrypted remote-access namespace.
  // Pipeline contents remain on each device's encrypted transport.
  routeApp.get(REMOTE_PIPELINE_DEVICE_CATALOG_PATH, async c => {
    const context = getAuthorizedRemoteContext(c);
    if (context.principal.kind !== 'human') return c.json({ error: 'Human authentication required' }, 403);
    if (new URL(c.req.url).search) return c.json({ error: 'Invalid pipeline catalog query' }, 400);
    c.header('Cache-Control', 'private, no-store');
    const catalog: components['schemas']['RemotePipelineCatalog'] = { authenticatedEmail: context.principal.user.email,
      transport: 'device-encrypted',
      devices: await Promise.all(context.visibleDevices.map(async device => {
        const identity = await enrolledComputerIdentity(getRemoteEnv(c), device.deviceId, { requireEnabled: true });
        return {
          deviceId: device.deviceId, name: device.deviceName, platform: device.platform,
          lastSeen: device.lastSeen, enabled: device.enabled,
          ...(identity ? { identityFingerprint: identity.publicKeyFingerprint, identityPublicKey: identity.publicKey } : {}),
          apiPath: '/remote-access/api/pipelines?deviceId=' + encodeURIComponent(device.deviceId),
        };
      })) };
    return c.json(catalog);
  });
  routeApp.get('/remote-access/api/pipelines', (c, next) => {
    if (getAuthorizedRemoteContext(c).inputs.target.explicitDevice) return next();
    c.header('Cache-Control', 'private, no-store');
    return c.json({ error: 'encrypted_device_route_required' }, 410);
  });
  routeApp.get(REMOTE_DESKTOP_TURN_CREDENTIALS_PATH, c => handleRemoteDesktopTurnCredentials(c, getRemoteEnv(c)));
  registerRemoteDesktopRealtimeRoutes(routeApp, remoteDesktopRealtimeHandlers);
  for (const routePattern of REMOTE_ACCESS_PROXY_ROUTE_PATTERNS) {
    routeApp.all(routePattern, handleChatRequest);
  }

  // In dev mode, proxy Vite dev server assets (/@vite/*, /src/*, /node_modules/*, etc.)
  // These are needed when remote-access HTML is served from the public-api worker but the
  // module graph still comes from the desktop Vite server.
  const createViteProxyHandler = () => async (c: HonoRequestContext) => {
    const env = getRemoteEnv(c);
    if (env.ENVIRONMENT !== 'development') return c.json({ error: 'Not found' }, 404);
    const viteServerUrl = env.DEV_VITE_SERVER_URL?.trim();
    if (!viteServerUrl) {
      return c.json({ error: 'Vite dev server not configured' }, 404);
    }
    ensureRemoteAuthServices(c);
    const principal = await authenticateRemotePrincipal(c, resolveRemoteRouteInputs(c.req.raw));
    if (principal instanceof Response) return principal;
    if (principal.kind !== 'human' || principal.mechanism === 'impersonation')
      return c.json({ error: 'Human authentication required' }, 403);
    const devDeviceId = env.DEV_REMOTE_ACCESS_DEVICE_ID?.trim();
    if (!devDeviceId) return c.json({ error: 'Vite dev device not configured' }, 404);
    if (principal.sessionComputerId && !remoteDeviceIdsMatch(devDeviceId, principal.sessionComputerId))
      return c.json({ error: 'Dev device access denied' }, 403);
    let identity;
    try {
      identity = await enrolledComputerIdentity(env, devDeviceId, { requireEnabled: true });
    } catch {
      return c.json({ error: 'Dev device authorization unavailable' }, 503);
    }
    if (!identity || identity.ownerUserId !== (principal.user.registeredUserId || principal.user.id))
      return c.json({ error: 'Dev device access denied' }, 403);
    try {
      const viteOrigin = new URL(viteServerUrl);
      // Filesystem URLs stay under the local Vite server's own strict FS allowlist.
      if (!['http:', 'https:'].includes(viteOrigin.protocol) ||
          !isLoopbackHostname(viteOrigin.hostname) || viteOrigin.username || viteOrigin.password ||
          viteOrigin.pathname !== '/' || viteOrigin.search || viteOrigin.hash)
        return c.json({ error: 'Vite dev server not configured' }, 404);
      const viteUrl = new URL(c.req.path, viteOrigin);
      if (viteUrl.origin !== viteOrigin.origin)
        return c.json({ error: 'Vite asset not found' }, 404);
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
        timestamp: new Date().toISOString(),
      });
    });

    routeApp.onError((err, c) => {
      if (err instanceof RemoteAuthenticationUnavailableError)
        return remoteAuthenticationUnavailableResponse();
      if (err instanceof HTTPException) {
        return c.json({ error: err.message, status: err.status }, err.status);
      }
      console.error('[RemoteChatProxy] Unhandled error', {
        operation: c.req.path === '/remote-access/api/auth' ? 'authentication' : 'remote_access',
        code: remoteProxyFailureCode(err),
        status: 500,
      });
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
