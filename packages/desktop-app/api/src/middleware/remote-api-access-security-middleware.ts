import { readInstalledDesktopFolderSyncOwner } from '../services/provider/installed-desktop-folder-sync-owner';
import { isNativeHistoryIpcRequest } from './native-history-routing';
import { customerPhoneScope } from '../services/devices/customer-phone-scope';
import { isAuthenticatedLocalSdkRequest } from '../services/sdk/local-sdk-authorization';
import { getAuthenticatedRemoteChannel } from './remote-channel-principal';
import { customerGuestConsoleReceipt } from '../services/sdk/customer-guest-console-principal';
import { admitRemoteTerminalOperation, getTerminalOperation } from './terminal-operation-admission';
import { authenticateManagedDeviceChannel, requireAuthenticatedRemoteChannel } from './remote-channel-admission';
import { assertCanonicalChatScope } from './canonical-chat-scope';
import type { Buffer } from 'node:buffer';
import { NextFunction, Response } from 'express';
import {
  PUBLIC_API_REMOTE_AUTH_SESSION_HEADER,
  PUBLIC_API_REMOTE_AUTH_SESSION_QUERY_PARAM,
  PUBLIC_API_REMOTE_AUTH_USER_EMAIL_HEADER,
} from '@aglit-ai/public-api-client';
import { EncryptionKeyAlgorithm, RemoteClientSession, matchRoute, parseSessionAssetReference, ParsedSessionAssetReference } from '@aglit-ai/types';
import { container } from 'tsyringe';
import { managedRuntimeCatalog as registeredDeviceCatalogSource } from '../services/core/managed-runtime-data';
import { normalizeRegisteredDeviceCatalog } from '@aglit-ai/types/device-registration';
import { resolveAssignedDeviceConnection } from '../services/devices/registered-device-service';
import { resolveKeyBoundEmployeeScope } from '../services/devices/employee-device-scope';
import { readComputerUseHistoryOwner } from '../services/provider/computer-use-history-owner';
import { listPackageReferences } from '../services/workspace/workspace-service';
import { EmployeeManagementService } from '../services/agent/employee-management-service';
import { ApiKeyService } from '../services/auth/api-key-service';
import { FileStorageManager } from '../services/core/file-storage-manager';
import { getLocalSessionDeviceId } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
import { resolveWorkspaceScope } from '../services/tool/first-party-providers/system/tools/workspace-scope';
import { SystemSettingsService } from '../services/system-settings-service';
import { RemoteSessionService } from '../services/remote/remote-session-service';
import {
  canReceiveSessionAttention,
  resolveLocalAttentionOwner,
} from '../services/remote/notification-session-scope';
import {
  PUBLIC_CHAT_SESSION_COOKIE,
  RemoteAccessService,
} from '../services/remote/remote-access-service';
import { validateAgentOrAglitApiKey } from '../services/package/aglit-reference-api-key-service';
import { resolveAglitReferenceAccessByApiKey } from '../services/package/aglit-reference-api-key-service';
import {
  getManagedResourcesSnapshot,
  getManagedWorkspaceDeviceAssignments,
  resolveManagedWorkspacePrimaryEmployeeId,
} from '../services/workspace/workspace-service';
import {
  verifyRemoteWorkerEmailIdentity,
} from '../utils/remote-worker-identity';
import { getResolvedEmployeeId, SubdomainRequest } from './subdomain-resolver-middleware';
import { loadChatResources } from '../routers/remote-access-assets-server';
import {
  isRemoteAccessAgentOptionalPath,
  isRemoteAccessAuthPath,
} from '../routers/remote-access-public-auth';

/**
 * Consolidated single auth middleware for all remote-access concerns.
 *
 * This is THE one middleware applied to remote paths (see remote-access-router.ts).
 * It covers:
 * - Context (agent, workspace, device, public chat session, user email)
 * - Remote session token validation + attachment
 * - E2E encryption (ECDH key derivation, req body decrypt, res encryption wrapping)
 * - Signing verification
 * - 2FA / device approval gating (delegated for full logic)
 *
 * Per the requirement: when 2FA is required (system setting, unless managed device bypass),
 * a valid 2FA code must be provided and verified *before* E2E key exchange (the
 * encryptionPublicKey <-> serverEncryptionPublicKey bootstrap) is allowed.
 * When 2FA is not required, key exchange is direct: keys are generated on server,
 * client pub registered, server pub returned, and both sides derive + sync the AES key.
 *
 * The bootstrap enforcement lives in the /auth handlers (public-auth.ts), which
 * now gate the mint/create paths. The runtime enforcement (for subsequent init/execute/
 * stream calls) is here + the delegated logic.
 *
 * This eliminates the previous split (security + separate two-factor + public-auth
 * concerns) that caused inconsistent bindings, post-repair decrypt failures (ghash tag),
 * and flakiness on scoped workspace desktop live streams / init / execute.
 */

/**
 * Canonical security modes for remote access endpoints.
 */
export type RemoteAccessSecurityMode = 'mcp' | 'remote';

/**
 * Extended request with agent information
 */
export interface RemoteAccessRequest extends SubdomainRequest {
  /** Native installation owner; never accepted from JSON or routing headers. */
  authorizedAgentSettingsScope?: Readonly<{
    employeeId: string; primaryLaptopDeviceId: string; assertCurrent(): Promise<void>;
  }>;
  /** Minted after owner authentication against the enrolled workspace and key. */
  authorizedDeviceSettingsScope?: Readonly<{
    workspaceId: string; employeeId: string; primaryLaptopDeviceId: string;
    assertCurrent(): Promise<void>;
  }>;
  /** Minted only after human authentication, canonical session and registered-device admission. */
  authorizedPipelineScope?: Readonly<{ deviceId: string; actorEmail: string; canManage: boolean }>;
  authorizedApprovalOversight?: {
    deviceId: string;
    workspaceId: string;
    employeeId: string;
    sessionId: string;
    actorEmail: string;
  };
  /** Set only after authentication, encrypted request validation and session authorization. */
  authorizedAssetRead?: ParsedSessionAssetReference;
  /** Minted only by this consolidated middleware for participant receipt routes. */
  authorizedViewedUpdate?: {
    deviceId: string;
    employeeId: string;
    sessionId: string;
    participantEmail: string;
  };

  /** Set only after consolidated remote authorization completes; never read routing input as proof. */
  authorizedSessionEventScope?: {
    deviceId: string;
    /** Installed by consolidated session authorization; absent means deny attention. */
    canAccessAttention?: (input: {
      employeeId: string;
      sessionId: string;
      recipientEmails: readonly string[];
    }) => boolean;
  };
  /** Private native binding produced only after consolidated authorization. */
  registeredDeviceTarget?: {
    deviceId: string;
    workspaceId: string;
    primaryLaptopDeviceId: string;
    connection: import('@aglit-ai/types/device-registration').RegisteredDeviceConnection;
  };
  employeeId?: string;
  agent?: any;
  remoteUser?: {
    email: string;
    id?: string;
  };
  remoteUserAccessToken?: string;
  remoteSession?: RemoteClientSession | null;
  /** Derived symmetric key for encrypting/decrypting API payloads */
  encryptionKey?: Buffer;
  encryptionKeyAlgorithm?: EncryptionKeyAlgorithm | null;
}

/**
 * Agent config cache to reduce database load
 * TTL: 30 seconds (balance between performance and security)
 */
interface CachedAgentConfig {
  agent: any;
  timestamp: number;
}

const agentConfigCache = new Map<string, CachedAgentConfig>();
const CACHE_TTL_MS = 30 * 1000; // 30 seconds

const getAgentManagementService = (): EmployeeManagementService | null => {
  if (container.isRegistered('EmployeeManagementService')) {
    return container.resolve<EmployeeManagementService>('EmployeeManagementService');
  }
  if (container.isRegistered(EmployeeManagementService)) {
    return container.resolve(EmployeeManagementService);
  }
  return null;
};

interface TokenVerificationCacheEntry {
  email: string;
  id?: string;
  expiresAt: number;
}

const tokenVerificationCache = new Map<string, TokenVerificationCacheEntry>();
const tokenVerificationInFlight = new Map<string, Promise<{ email: string; id?: string } | null>>();
const TOKEN_CACHE_TTL_MS = 60 * 1000; // 1 minute cache to limit Google tokeninfo usage

const timingMs = (startedAt: number): number => Date.now() - startedAt;

const MCP_COMPAT_TOKEN_HEADERS = ['x-aglit-authorization', 'authorization'];
const MCP_COMPAT_TOKEN_COOKIES = ['aglit_access_token'];
const DEFAULT_REMOTE_EMPLOYEE_ID =
  (process.env.REMOTE_DEMO_EMPLOYEE_ID || 'root-agent').trim() || 'root-agent';
const DEFAULT_REMOTE_WORKSPACE_ID = 'default';
const DEFAULT_DEMO_DOMAIN_ROOT =
  process.env.NODE_ENV === 'production' ? 'demo.aglit.ai' : 'localhost';
const DEMO_DOMAIN_ROOT =
  (process.env.REMOTE_DEMO_DOMAIN_ROOT || DEFAULT_DEMO_DOMAIN_ROOT).trim().toLowerCase() ||
  DEFAULT_DEMO_DOMAIN_ROOT;
const DEMO_ALLOWED_HOSTS = new Set([DEMO_DOMAIN_ROOT, 'localhost', '127.0.0.1', '::1']);
const BEARER_PREFIX = 'bearer ';
const HEADER_REQUEST_NONCE = 'x-aglit-request-nonce';
const HEADER_REQUEST_SIGNATURE = 'x-aglit-request-signature';
const WORKER_API_KEY_IDENTITY_EMAIL = 'api-key@aglit.ai';
const WORKSPACE_AGENT_TIMEOUT_MS = 1_500;
const INVALID_EMPLOYEE_ID_PREFIXES = ['vm-device:'];
const VERBOSE_REMOTE_AUTH_LOGS = process.env.AGLIT_REMOTE_AUTH_VERBOSE_LOGS === '1';
type SignatureSource = 'header' | 'query' | null;
interface SignatureInfo {
  nonce: string | null;
  signature: string | null;
  timestamp: string | null;
  source: SignatureSource;
}

function getTrustedWorkspaceEmailSessionIdentity(input: {
  mode: RemoteAccessSecurityMode;
  publicChatSession:
    | {
        authMode?: string | null;
        authenticatedEmail?: string | null;
        deviceId?: string | null;
        aglitAccess?: { workspaceId?: string | null } | null;
      }
    | null
    | undefined;
  requestedDeviceId: string | null;
  requestedWorkspaceId: string | null;
  requestedRemoteUserEmail: string | null;
}): string | null {
  const {
    mode,
    publicChatSession,
    requestedDeviceId,
    requestedWorkspaceId,
    requestedRemoteUserEmail,
  } = input;
  if (mode !== 'remote' || publicChatSession?.authMode !== 'email') {
    return null;
  }

  const sessionEmail =
    typeof publicChatSession.authenticatedEmail === 'string'
      ? publicChatSession.authenticatedEmail.trim().toLowerCase()
      : '';
  if (!sessionEmail) {
    return null;
  }

  const sessionDeviceId =
    typeof publicChatSession.deviceId === 'string' ? publicChatSession.deviceId.trim() : '';
  if (requestedDeviceId && sessionDeviceId && sessionDeviceId !== requestedDeviceId) {
    return null;
  }

  const sessionWorkspaceId =
    typeof publicChatSession.aglitAccess?.workspaceId === 'string'
      ? publicChatSession.aglitAccess.workspaceId.trim()
      : '';
  if (
    requestedWorkspaceId &&
    !workspaceReferenceIdMatches(
      getWorkspaceReferenceIdAliases(requestedWorkspaceId),
      sessionWorkspaceId
    )
  ) {
    return null;
  }

  if (requestedRemoteUserEmail && sessionEmail !== requestedRemoteUserEmail) {
    return null;
  }

  return sessionEmail;
}

function normalizeHeaderValue(value?: string | string[]): string | null {
  if (!value) {
    return null;
  }
  if (Array.isArray(value)) {
    return value.length > 0 ? normalizeHeaderValue(value[0]) : null;
  }
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function normalizeEmployeeId(value: string): string {
  const trimmed = value.trim();
  const atIndex = trimmed.lastIndexOf('@');
  if (atIndex <= 0 || atIndex === trimmed.length - 1) {
    return trimmed;
  }
  return trimmed.slice(0, atIndex);
}

const isInvalidEmployeeIdCandidate = (employeeId: string): boolean => {
  const trimmed = employeeId.trim();
  return INVALID_EMPLOYEE_ID_PREFIXES.some(prefix => trimmed.startsWith(prefix));
};

const PLACEHOLDER_REMOTE_EMPLOYEE_IDS = new Set(['root-agent', 'assistant']);

const isPlaceholderRemoteEmployeeId = (value: string | null | undefined): boolean => {
  if (typeof value !== 'string') {
    return true;
  }
  const normalized = value.trim().toLowerCase();
  if (!normalized) {
    return true;
  }
  return (
    PLACEHOLDER_REMOTE_EMPLOYEE_IDS.has(normalized) ||
    normalized === DEFAULT_REMOTE_EMPLOYEE_ID.toLowerCase()
  );
};

const sanitizeEmployeeIdCandidate = (value: unknown): string | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const normalized = normalizeEmployeeId(value);
  if (!normalized || isInvalidEmployeeIdCandidate(normalized)) {
    return null;
  }
  return normalized;
};

const extractEmployeeIdFromCanonicalRemotePath = (
  method: string,
  requestPath: string
): string | null => {
  const matchedRoute = matchRoute(method, requestPath, 'remote');
  return sanitizeEmployeeIdCandidate(matchedRoute?.params.deviceId);
};

const extractExplicitBodyEmployeeId = (req: RemoteAccessRequest): string | null => {
  const body = req.body;
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return null;
  }
  return sanitizeEmployeeIdCandidate((body as { employeeId?: unknown }).employeeId);
};

function extractRemoteUserEmail(req: SubdomainRequest): string | null {
  return (
    normalizeHeaderValue(req.headers?.[PUBLIC_API_REMOTE_AUTH_USER_EMAIL_HEADER])?.toLowerCase() ??
    null
  );
}

function getSignatureInfo(req: SubdomainRequest): SignatureInfo {
  const headerNonce = normalizeHeaderValue(req.headers?.[HEADER_REQUEST_NONCE]);
  const headerSig = normalizeHeaderValue(req.headers?.[HEADER_REQUEST_SIGNATURE]);

  if (headerNonce && headerSig) {
    return {
      nonce: headerNonce,
      signature: headerSig,
      timestamp: null,
      source: 'header',
    };
  }

  const rawNonce = req.query?._nonce;
  const rawSig = req.query?._sig;
  const rawTs = req.query?._ts;
  const queryNonce = Array.isArray(rawNonce) ? rawNonce[0] : rawNonce;
  const querySig = Array.isArray(rawSig) ? rawSig[0] : rawSig;
  const queryTs = Array.isArray(rawTs) ? rawTs[0] : rawTs;

  if (
    typeof queryNonce === 'string' &&
    typeof querySig === 'string' &&
    typeof queryTs === 'string'
  ) {
    return {
      nonce: queryNonce,
      signature: querySig,
      timestamp: queryTs,
      source: 'query',
    };
  }

  return {
    nonce: null,
    signature: null,
    timestamp: null,
    source: null,
  };
}

function extractBearerToken(value: string | null): string | null {
  if (!value) {
    return null;
  }
  if (value.toLowerCase().startsWith(BEARER_PREFIX)) {
    return value.slice(BEARER_PREFIX.length).trim();
  }
  return null;
}

function extractRemoteUserToken(
  req: SubdomainRequest,
  mode: RemoteAccessSecurityMode,
  isWorkerApiScope: boolean
): string | null {
  const workerToken = normalizeHeaderValue(req.headers?.['x-aglit-user-token']);
  if (workerToken || (mode === 'remote' && isWorkerApiScope)) return workerToken;

  // Published MCP and the separate remote chat shell retain their bearer compatibility path.
  for (const header of MCP_COMPAT_TOKEN_HEADERS) {
    const value = normalizeHeaderValue(req.headers?.[header]);
    if (!value) {
      continue;
    }
    const bearerToken = extractBearerToken(value);
    if (bearerToken) {
      return bearerToken;
    }
  }
  const cookies = (req as any).cookies as Record<string, string | undefined> | undefined;
  if (cookies) {
    for (const name of MCP_COMPAT_TOKEN_COOKIES) {
      const cookieValue = typeof cookies[name] === 'string' ? cookies[name]?.trim() : null;
      if (cookieValue) {
        return cookieValue;
      }
    }
  }
  return null;
}

function extractPublicChatSessionId(req: SubdomainRequest): string | null {
  const headerValue = normalizeHeaderValue(req.headers?.[PUBLIC_API_REMOTE_AUTH_SESSION_HEADER]);
  if (headerValue) {
    return headerValue;
  }

  const queryValue = extractOptionalQueryString(
    (req.query as Record<string, unknown> | undefined)?.[PUBLIC_API_REMOTE_AUTH_SESSION_QUERY_PARAM]
  );
  if (queryValue) {
    return queryValue;
  }

  const cookies = (req as any).cookies as Record<string, string | undefined> | undefined;
  const cookieValue =
    typeof cookies?.[PUBLIC_CHAT_SESSION_COOKIE] === 'string'
      ? cookies[PUBLIC_CHAT_SESSION_COOKIE]?.trim()
      : null;
  return cookieValue || null;
}

function extractOptionalQueryString(value: unknown): string | null {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
  if (Array.isArray(value)) {
    for (const entry of value) {
      if (typeof entry !== 'string') {
        continue;
      }
      const trimmed = entry.trim();
      if (trimmed.length > 0) {
        return trimmed;
      }
    }
  }
  return null;
}

function extractRequestedWorkspaceId(req: RemoteAccessRequest): string | null {
  const fromParams = extractOptionalQueryString(
    (req.params as Record<string, unknown> | undefined)?.workspaceId
  );
  if (fromParams) {
    return fromParams;
  }

  const originalUrl =
    typeof req.originalUrl === 'string'
      ? req.originalUrl
      : typeof req.url === 'string'
        ? req.url
        : '';
  if (originalUrl) {
    const remoteRoute = extractScopedRemoteBrowserRouteIds(originalUrl);
    if (remoteRoute.workspaceId) {
      return remoteRoute.workspaceId;
    }
    const match = originalUrl.match(/^\/workspaces\/([^/?#]+)/);
    if (match?.[1]) {
      try {
        const decoded = decodeURIComponent(match[1]).trim();
        if (decoded) {
          return decoded;
        }
      } catch {
        const trimmed = match[1].trim();
        if (trimmed) {
          return trimmed;
        }
      }
    }
  }

  return null;
}

function extractRequestedDeviceId(req: RemoteAccessRequest): string | null {
  const fromParams = extractOptionalQueryString(
    (req.params as Record<string, unknown> | undefined)?.deviceId
  );
  if (fromParams) {
    return fromParams;
  }

  const fromQuery = extractOptionalQueryString(req.query?.deviceId);
  if (fromQuery) {
    return fromQuery;
  }

  const body = req.body;
  if (body && typeof body === 'object' && !Array.isArray(body)) {
    const fromBody = extractOptionalQueryString((body as { deviceId?: unknown }).deviceId);
    if (fromBody) {
      return fromBody;
    }
  }

  const refererHeader = normalizeHeaderValue(req.headers?.referer);
  if (refererHeader) {
    try {
      const refererUrl = new URL(refererHeader);
      const fromReferer = refererUrl.searchParams.get('deviceId')?.trim();
      if (fromReferer) {
        return fromReferer;
      }
      const fromScopedRemoteRoute = extractScopedRemoteBrowserRouteIds(refererUrl.pathname);
      if (fromScopedRemoteRoute.deviceId) {
        return fromScopedRemoteRoute.deviceId;
      }
    } catch {
      // Ignore malformed referer.
    }
  }

  const originalUrl =
    typeof req.originalUrl === 'string'
      ? req.originalUrl
      : typeof req.url === 'string'
        ? req.url
        : '';
  if (originalUrl) {
    const remoteRoute = extractScopedRemoteBrowserRouteIds(originalUrl);
    if (remoteRoute.deviceId) {
      return remoteRoute.deviceId;
    }
  }

  return null;
}

function extractScopedRemoteBrowserRouteIds(value: string): {
  deviceId: string | null;
  workspaceId: string | null;
} {
  const [withoutQuery] = value.split('?');
  const [pathname] = (withoutQuery ?? value).split('#');
  const match = pathname.match(/^\/devices\/([^/?#]+)(?:\/|$)/);
  if (!match?.[1]) {
    return { deviceId: null, workspaceId: null };
  }

  const decodePathSegment = (segment: string | undefined): string | null => {
    if (typeof segment !== 'string') {
      return null;
    }
    try {
      return decodeURIComponent(segment).trim() || null;
    } catch {
      return segment.trim() || null;
    }
  };

  const normalizeWorkspaceId = (workspaceId: string | null): string | null => {
    if (!workspaceId) {
      return null;
    }
    const localReferenceMatch = /^aglref_(.+)$/i.exec(workspaceId);
    return localReferenceMatch?.[1]?.trim() || workspaceId;
  };

  return {
    deviceId: decodePathSegment(match[1]),
    workspaceId: null,
  };
}

function getWorkspaceReferenceIdAliases(value: string | null | undefined): Set<string> {
  const trimmed = typeof value === 'string' ? value.trim() : '';
  if (!trimmed) {
    return new Set();
  }
  const aliases = new Set<string>([trimmed]);
  const localReferenceMatch = /^aglref_(.+)$/i.exec(trimmed);
  if (localReferenceMatch?.[1]?.trim()) {
    aliases.add(localReferenceMatch[1].trim());
  } else {
    aliases.add(`aglref_${trimmed}`);
  }
  return aliases;
}

function workspaceReferenceIdMatches(requestedAliases: Set<string>, value: unknown): boolean {
  if (typeof value !== 'string') {
    return false;
  }
  return Array.from(getWorkspaceReferenceIdAliases(value)).some(alias =>
    requestedAliases.has(alias)
  );
}

async function resolveWorkspaceReferenceEmployeeId(workspaceId: string): Promise<string | null> {
  const trimmedWorkspaceId = workspaceId.trim();
  if (!trimmedWorkspaceId) {
    return null;
  }
  if (trimmedWorkspaceId.toLowerCase() === DEFAULT_REMOTE_WORKSPACE_ID) {
    return DEFAULT_REMOTE_EMPLOYEE_ID;
  }

  try {
    const storageManager = container.resolve<FileStorageManager>('StorageManager');
    return await Promise.race([
      resolveManagedWorkspacePrimaryEmployeeId(storageManager, trimmedWorkspaceId),
      new Promise<null>(resolve => {
        const timer = setTimeout(() => resolve(null), WORKSPACE_AGENT_TIMEOUT_MS);
        timer.unref?.();
      }),
    ]);
  } catch (error) {
    console.warn(
      `⚠️ [RemoteAccessSec] Failed to resolve primary assistant for workspace ${trimmedWorkspaceId}:`,
      error
    );
  }

  return null;
}

async function resolveManagedWorkspaceAgentConfig(
  employeeId: string,
  workspaceId: string
): Promise<any | null> {
  const trimmedEmployeeId = employeeId.trim();
  const trimmedWorkspaceId = workspaceId.trim();
  if (!trimmedEmployeeId || !trimmedWorkspaceId) {
    return null;
  }

  try {
    // Code-backed workspace resources are authoritative and are not guaranteed to be copied into
    // the mutable managed-resource snapshot. Use the same scoped resolver as the remote agents
    // route before consulting the legacy snapshot fallback.
    const agentService = getAgentManagementService();
    if (agentService?.getManagedAgentForWorkspace) {
      const managedAgent = await agentService.getManagedAgentForWorkspace(
        trimmedWorkspaceId,
        trimmedEmployeeId,
        { skipProviderHydration: true }
      );
      if (managedAgent) {
        return managedAgent;
      }
    }

    const storageManager = container.resolve<FileStorageManager>('StorageManager');
    const snapshot = await getManagedResourcesSnapshot(storageManager);
    const requestedWorkspaceAliases = getWorkspaceReferenceIdAliases(trimmedWorkspaceId);
    const entry = snapshot.agents.find(candidate => {
      if (!workspaceReferenceIdMatches(requestedWorkspaceAliases, candidate.source.workspaceId)) {
        return false;
      }
      const candidateId =
        typeof candidate.id === 'string' && candidate.id.trim().length > 0
          ? candidate.id.trim()
          : typeof candidate.agent?.id === 'string'
            ? candidate.agent.id.trim()
            : '';
      return candidateId === trimmedEmployeeId || candidate.agent?.id === trimmedEmployeeId;
    });
    return entry?.agent ?? null;
  } catch (error) {
    console.warn(
      `⚠️ [RemoteAccessSec] Failed to resolve managed workspace agent ${trimmedEmployeeId} for workspace ${trimmedWorkspaceId}:`,
      error
    );
    return null;
  }
}

async function resolveInstalledEmployeeId(employeeId: string): Promise<string | null> {
  const trimmedEmployeeId = employeeId.trim();
  if (!trimmedEmployeeId) {
    return null;
  }

  try {
    const agentService = getAgentManagementService();
    if (!agentService) {
      return null;
    }
    const directAgent = await agentService.getAgent(trimmedEmployeeId, {
      skipProviderHydration: true,
    });
    if (directAgent?.id) {
      return directAgent.id;
    }

    const allAgents = await agentService.getAllAgents(true);
    const importMatch = allAgents.find(candidate => {
      const importSourceEmployeeId =
        typeof (candidate as { importSource?: { employeeId?: unknown } }).importSource?.employeeId ===
          'string' &&
        (candidate as { importSource?: { employeeId?: string } }).importSource!.employeeId!.trim()
          .length > 0
          ? (candidate as { importSource?: { employeeId?: string } }).importSource!.employeeId!.trim()
          : null;
      return importSourceEmployeeId === trimmedEmployeeId;
    });
    if (importMatch?.id) {
      return importMatch.id;
    }

    const suffixMatch = allAgents.find(candidate => {
      if (typeof candidate?.id !== 'string') {
        return false;
      }
      const normalizedId = candidate.id.trim();
      return normalizedId.length > 0 && normalizedId.endsWith(`-${trimmedEmployeeId}`);
    });
    return suffixMatch?.id ?? null;
  } catch (error) {
    console.warn(
      `⚠️ [RemoteAccessSec] Failed to resolve installed agent alias for ${employeeId}:`,
      error
    );
    return null;
  }
}


async function resolveWorkspaceAgentFromApiKey(
  apiKey: string,
  expectedWorkspaceId: string | null
): Promise<{ employeeId: string; workspaceId: string; aglitAccess: unknown } | null> {
  const trimmedApiKey = apiKey.trim();
  if (!trimmedApiKey) {
    return null;
  }

  try {
    const apiKeyService = container.resolve<ApiKeyService>('ApiKeyService');
    const storageManager = container.resolve<FileStorageManager>('StorageManager');
    const aglitAccess = await resolveAglitReferenceAccessByApiKey(
      trimmedApiKey,
      apiKeyService,
      storageManager,
      {
        expectedReferenceId: expectedWorkspaceId ?? undefined,
      }
    );
    const workspaceId =
      typeof aglitAccess?.workspaceId === 'string' ? aglitAccess.workspaceId.trim() : '';
    if (!workspaceId) {
      return null;
    }

    const primaryAssistantEmployeeId =
      typeof (aglitAccess as { primaryAssistantEmployeeId?: unknown })?.primaryAssistantEmployeeId ===
        'string' &&
      (aglitAccess as { primaryAssistantEmployeeId?: string }).primaryAssistantEmployeeId!.trim().length >
        0
        ? (aglitAccess as { primaryAssistantEmployeeId: string }).primaryAssistantEmployeeId.trim()
        : null;
    const workspaceResolvedEmployeeId = await resolveWorkspaceReferenceEmployeeId(workspaceId);
    const installedPrimaryAssistantEmployeeId = primaryAssistantEmployeeId
      ? await resolveInstalledEmployeeId(primaryAssistantEmployeeId)
      : null;
    const employeeId =
      workspaceResolvedEmployeeId || installedPrimaryAssistantEmployeeId || primaryAssistantEmployeeId;
    if (!employeeId) {
      return null;
    }

    return { employeeId, workspaceId, aglitAccess };
  } catch (error) {
    console.warn('⚠️ [RemoteAccessSec] Failed to resolve workspace agent from API key:', error);
    return null;
  }
}



export async function verifyGoogleAccessToken(
  accessToken: string
): Promise<{ email: string; id?: string } | null> {
  const cached = tokenVerificationCache.get(accessToken);
  const now = Date.now();
  if (cached && cached.expiresAt > now) {
    return { email: cached.email, id: cached.id };
  }

  const pending = tokenVerificationInFlight.get(accessToken);
  if (pending) return pending;
  const verification = fetchVerifiedGoogleUser(accessToken);
  tokenVerificationInFlight.set(accessToken, verification);
  try {
    return await verification;
  } finally {
    tokenVerificationInFlight.delete(accessToken);
  }
}

async function fetchVerifiedGoogleUser(
  accessToken: string
): Promise<{ email: string; id?: string } | null> {
  try {
    const response = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
      signal: AbortSignal.timeout(5_000),
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
    });

    if (!response.ok) {
      console.warn(
        '🚫 [RemoteAccessSec] Failed Google token verification:',
        response.status,
        response.statusText
      );
      return null;
    }

    const data = (await response.json()) as { email?: string; sub?: string; id?: string };
    if (!data?.email) {
      return null;
    }

    const entry: TokenVerificationCacheEntry = {
      email: data.email.toLowerCase(),
      id: data.sub || data.id,
      expiresAt: Date.now() + TOKEN_CACHE_TTL_MS,
    };
    tokenVerificationCache.set(accessToken, entry);
    return { email: entry.email, id: entry.id };
  } catch (error) {
    console.error('❌ [RemoteAccessSec] Error verifying Google access token:', error);
    return null;
  }
}

/**
 * Get agent config with caching
 */
async function getCachedAgentConfig(employeeId: string): Promise<any> {
  const cached = agentConfigCache.get(employeeId);
  const now = Date.now();

  // Return cached if still valid
  if (cached && now - cached.timestamp < CACHE_TTL_MS) {
    return cached.agent;
  }

  // Fetch fresh config
  const agentService = getAgentManagementService();
  if (!agentService) {
    return null;
  }
  const timeoutMs = 2_000;
  const timeoutPromise = new Promise<null>(resolve => {
    const timer = setTimeout(() => resolve(null), timeoutMs);
    timer.unref?.();
  });
  const agent = await Promise.race([agentService.getAgent(employeeId), timeoutPromise]).catch(
    () => null
  );

  // Update cache
  if (agent) {
    agentConfigCache.set(employeeId, { agent, timestamp: now });
  } else {
    // Remove from cache if agent no longer exists
    agentConfigCache.delete(employeeId);
  }

  return agent;
}

/**
 * Clear cached agent config (call when agent is updated)
 */
export function clearAgentConfigCache(employeeId: string): void {
  agentConfigCache.delete(employeeId);
}

/**
 * Clear all cached agent configs
 */
export function clearAllAgentConfigCache(): void {
  agentConfigCache.clear();
}

/**
 * Unified security middleware for remote access endpoints (MCP + Chat)
 *
 * Enforces:
 * 1. Agent resolution from subdomain
 * 2. Agent existence validation
 * 3. Runtime flag validation (remoteMcpEnabled/remotePublicChatEnabled)
 * 4. API key authentication (if required)
 *
 * Security guarantees:
 * - Defense in depth: multiple validation layers
 * - Runtime enforcement: checks flags on every request (not just at setup)
 * - Consistent implementation: same logic for MCP and Chat
 * - Audit logging: all security events logged
 */
/** Assignment authorization shared by remote requests and the local publisher.
 * Authentication and transport restrictions remain in the enclosing runtime boundary.
 * This middleware must run after decryption and before any capture or input handler.
 */
export async function registeredDeviceScopeMiddleware(
  req: RemoteAccessRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  if (
    req.body?.registeredDeviceId === undefined &&
    req.query?.registeredDeviceId === undefined &&
    req.body?.target?.registeredDeviceId === undefined
  ) {
    next();
    return;
  }
  const requestedWorkspaceId = extractRequestedWorkspaceId(req);
  const requestedDeviceId = extractRequestedDeviceId(req) ?? customerGuestConsoleReceipt(req)?.deviceId;
  const employeeIds = [req.employeeId, req.body?.employeeId, req.query?.employeeId].filter(
    value => value !== undefined && value !== null
  );
  if (
    employeeIds.some(value => typeof value !== 'string' || !value.trim()) ||
    new Set(employeeIds).size > 1
  ) {
    res.status(400).json({ error: 'Conflicting or invalid employee agent scope' });
    return;
  }
  const employeeId = typeof employeeIds[0] === 'string' ? employeeIds[0] : null;
  const selectedDeviceIds = [
    req.body?.registeredDeviceId,
    req.query?.registeredDeviceId,
    req.body?.target?.registeredDeviceId,
  ].filter(value => value !== undefined);
  if (
    selectedDeviceIds.some(value => typeof value !== 'string' || !value.trim()) ||
    new Set(selectedDeviceIds).size > 1
  ) {
    res.status(400).json({ error: 'Conflicting or invalid registered device scope' });
    return;
  }
  const selectedDeviceId = selectedDeviceIds[0];
  if (selectedDeviceId !== undefined) {
    if (
      typeof selectedDeviceId !== 'string' ||
      !selectedDeviceId.trim() ||
      !requestedDeviceId ||
      !employeeId
    ) {
      res.status(400).json({
        error: 'Explicit registered device, laptop, and agent scope are required',
      });
      return;
    }
    try {
      const storage = container.resolve(FileStorageManager);
      const native = customerGuestConsoleReceipt(req);
      const local = await customerPhoneScope(storage, employeeId);
      const personal = local?.personalOwner;
      const personalCaller = personal && (isAuthenticatedLocalSdkRequest(req) || isNativeHistoryIpcRequest(req) ||
        getAuthenticatedRemoteChannel(req)?.kind === 'viewer' &&
        req.remoteUser?.email?.trim().toLowerCase() === personal.email.trim().toLowerCase());
      if (local && (native && !native.workspaceId || personalCaller)) {
        await native?.assertCurrent();
        await local.scope.assertCurrent();
        if (requestedDeviceId !== local.scope.primaryLaptopDeviceId ||
            requestedDeviceId !== getLocalSessionDeviceId() ||
            native && native.employeeId !== employeeId ||
            requestedWorkspaceId && requestedWorkspaceId !== local.scope.workspaceId)
          throw Error('Original native phone owner required');
        const connection = resolveAssignedDeviceConnection(local.registry, local.assignments, local.scope,
          selectedDeviceId, 'screen_view', local.scope.primaryLaptopDeviceId);
        req.employeeId = employeeId;
        req.registeredDeviceTarget = { deviceId: selectedDeviceId, workspaceId: local.scope.workspaceId,
          primaryLaptopDeviceId: local.scope.primaryLaptopDeviceId, connection };
        next(); return;
      }
      const scope = await resolveWorkspaceScope(storage, {});
      if (
        scope.workspaceIdSource !== 'device' ||
        !scope.workspaceId ||
        requestedDeviceId !== getLocalSessionDeviceId() ||
        (requestedWorkspaceId && requestedWorkspaceId !== scope.workspaceId)
      ) {
        throw new Error('Registered device runtime scope mismatch');
      }
      const assignments = await getManagedWorkspaceDeviceAssignments(storage, scope.workspaceId);
      const connection = resolveAssignedDeviceConnection(
        registeredDeviceCatalogSource,
        assignments,
        { workspaceId: scope.workspaceId, employeeId, primaryLaptopDeviceId: requestedDeviceId },
        selectedDeviceId,
        'screen_view',
        requestedDeviceId
      );
      req.employeeId = employeeId;
      req.registeredDeviceTarget = {
        deviceId: selectedDeviceId,
        workspaceId: scope.workspaceId,
        primaryLaptopDeviceId: requestedDeviceId,
        connection,
      };
    } catch {
      res.status(403).json({ error: 'Registered device access denied' });
      return;
    }
  }
  next();
}

export function createRemoteAccessSecurityMiddleware(mode: RemoteAccessSecurityMode) {
  return async (req: RemoteAccessRequest, res: Response, next: NextFunction) => {
    if (await authenticateManagedDeviceChannel(req, res)) {
      await requireAuthenticatedRemoteChannel(req, res, next);
      return;
    }
    const requestId = (req as any).requestId || Math.random().toString(36).substr(2, 9);
    const middlewareStartedAt = Date.now();
    const requireApiKey = false;
    const allowNoApiKey = true;
    const allowBearerToken = true;
    const allowRemoteUser = mode === 'remote';
    const requireRemoteUser = false;

    const requestPath = typeof req.path === 'string' ? req.path : req.originalUrl || '';
    const normalizedUserChatPath = requestPath.startsWith('/remote-access/api')
      ? requestPath.slice('/remote-access/api'.length) || '/'
      : requestPath;
    const normalizedSecurityPath = normalizedUserChatPath.trim() || '/';
    const isRemoteDeviceShellRequest =
      mode === 'remote' &&
      (/^\/(?:devices\/)?[^/]+\/(?:desktop|terminal)(?:\/.*)?$/.test(normalizedSecurityPath) ||
        /^\/devices\/[^/]+\/(?:desktop|terminal)(?:\/.*)?$/.test(
          typeof req.originalUrl === 'string' ? (req.originalUrl.split('?')[0]?.trim() ?? '') : ''
        ));
    const isRemoteAccessApiScope =
      mode === 'remote' &&
      (requestPath.startsWith('/remote-access/api') ||
        requestPath.startsWith('/api/') ||
        requestPath === '/api' ||
        (typeof req.baseUrl === 'string' &&
          (req.baseUrl === '/remote-access/api' ||
            req.baseUrl.startsWith('/remote-access/api/') ||
            req.baseUrl === '/api' ||
            req.baseUrl.startsWith('/api/'))));
    const isRemoteAuthBootstrapRoute =
      mode === 'remote' && isRemoteAccessAuthPath(normalizedSecurityPath);
    const isRemoteShellBootstrapRoute = mode === 'remote' && !isRemoteAccessApiScope;
    const allowRemoteBootstrapWithoutAuth =
      mode === 'remote' &&
      (isRemoteAuthBootstrapRoute || isRemoteDeviceShellRequest || isRemoteShellBootstrapRoute);
    const clearRequestApiKey = () => {
      delete req.headers['x-api-key'];
      delete req.headers['X-Api-Key'];
      const queryRecord = req.query as Record<string, unknown> | undefined;
      if (queryRecord) {
        delete queryRecord.apiKey;
        delete queryRecord.api_key;
      }
    };
    const allowRemoteWithoutAgent =
      mode === 'remote' &&
      (isRemoteAccessAgentOptionalPath(normalizedUserChatPath) ||
        /^\/[^/]+\/(desktop|terminal)(?:\/|$)/.test(normalizedUserChatPath));

    try {
      // Step 1: Resolve agent ID. Scoped remote surfaces must carry the selected
      // agent in the request body or path; middleware stores the result on the
      // request object and never rewrites URL query params.
      let employeeId: string | null = null;

      let requestedWorkspaceId = extractRequestedWorkspaceId(req);
      let requestedDeviceId = extractRequestedDeviceId(req);
      let resolvedWorkspaceEmployeeId: string | null = null;
      const publicChatSessionId = mode === 'remote' ? extractPublicChatSessionId(req) : null;
      const workspaceSessionContext =
        mode === 'remote' && publicChatSessionId
          ? container
              .resolve(RemoteAccessService)
              .resolveWorkspacePublicChatSession(publicChatSessionId)
          : null;

      if (!requestedWorkspaceId && workspaceSessionContext?.workspaceId) {
        requestedWorkspaceId = workspaceSessionContext.workspaceId;
        if ((req.query as Record<string, unknown> | undefined) && !req.query?.workspaceId) {
          (req.query as Record<string, unknown>).workspaceId = workspaceSessionContext.workspaceId;
        }
      }
      if (!resolvedWorkspaceEmployeeId && workspaceSessionContext?.employeeId) {
        resolvedWorkspaceEmployeeId = workspaceSessionContext.employeeId;
      }
      if (!requestedDeviceId && typeof workspaceSessionContext?.deviceId === 'string') {
        requestedDeviceId = workspaceSessionContext.deviceId.trim() || null;
        if (
          requestedDeviceId &&
          (req.query as Record<string, unknown> | undefined) &&
          !req.query?.deviceId
        ) {
          (req.query as Record<string, unknown>).deviceId = requestedDeviceId;
        }
      }

      const requiredType: 'mcp' | 'remote' = mode;
      const queryEmployeeIdRaw = req.query?.employeeId;
      const rawQueryEmployeeId = Array.isArray(queryEmployeeIdRaw) ? queryEmployeeIdRaw[0] : queryEmployeeIdRaw;
      const explicitQueryEmployeeId = sanitizeEmployeeIdCandidate(rawQueryEmployeeId);
      const explicitBodyEmployeeId = extractExplicitBodyEmployeeId(req);
      const explicitParamEmployeeId = sanitizeEmployeeIdCandidate(req.params?.employeeId);
      const explicitPathEmployeeId =
        mode === 'remote'
          ? extractEmployeeIdFromCanonicalRemotePath(req.method, normalizedSecurityPath)
          : null;
      if (
        mode === 'remote' &&
        requestedWorkspaceId &&
        !allowRemoteWithoutAgent &&
        !explicitBodyEmployeeId &&
        !explicitQueryEmployeeId &&
        !explicitParamEmployeeId
      ) {
        resolvedWorkspaceEmployeeId = await resolveWorkspaceReferenceEmployeeId(requestedWorkspaceId);
      }

      if (mode === 'remote') {
        // Remote: first try explicit request body, query, or route params, then workspace, then subdomain.
        // Note: employeeId can be an array if it appears multiple times in the URL (e.g., from worker adding it)
        const userQueryEmployeeId = sanitizeEmployeeIdCandidate(rawQueryEmployeeId);
        const userBodyEmployeeId = explicitBodyEmployeeId;
        const userParamEmployeeId = sanitizeEmployeeIdCandidate(req.params?.employeeId);
        // A registered device has one employee. Its installed identity selects
        // configuration; a caller-supplied agent ID is never another selector.
        // Authentication, signed-channel and device access checks still run below.
        let installedEmployeeId: string | null = null;
        if (requestedDeviceId === getLocalSessionDeviceId() &&
            !isRemoteAuthBootstrapRoute && !allowRemoteWithoutAgent) {
          const registeredEmployee = await resolveKeyBoundEmployeeScope(
            container.resolve(FileStorageManager), requestedDeviceId
          );
          const managedDevice = normalizeRegisteredDeviceCatalog(registeredDeviceCatalogSource).devices.some(
            device => device.descriptor.deviceId === requestedDeviceId
          );
          if (managedDevice && !registeredEmployee) {
            return res.status(403).json({error:'The device employee configuration is unavailable.'});
          }
          // The verified installation owns its current employee identity. Team
          // enrollment may retain an obsolete profile ID after native migration;
          // it must not select that deleted profile over the installation.
          // This does not translate old IDs or bypass the channel/account checks.
          installedEmployeeId = (await getAgentManagementService()?.getInstalledEmployeeScope(requestedDeviceId))?.employeeId ??
            registeredEmployee?.employeeId ?? null;
          if (!installedEmployeeId) {
            return res.status(403).json({error:'The device employee configuration is unavailable.'});
          }
        }
        const claimedEmployeeId = userBodyEmployeeId ?? userQueryEmployeeId ?? userParamEmployeeId ?? explicitPathEmployeeId;
        if (installedEmployeeId) {
          if (claimedEmployeeId && claimedEmployeeId !== installedEmployeeId) {
            return res.status(403).json({error:'The selected device has one employee.'});
          }
          employeeId = installedEmployeeId;
        } else if (userBodyEmployeeId) {
          employeeId = userBodyEmployeeId;
          if (
            req.body &&
            typeof req.body === 'object' &&
            !Array.isArray(req.body) &&
            (req.body as { employeeId?: unknown }).employeeId !== employeeId
          ) {
            (req.body as { employeeId?: string }).employeeId = employeeId;
          }
        } else if (userQueryEmployeeId) {
          employeeId = userQueryEmployeeId;
        } else if (userParamEmployeeId) {
          employeeId = userParamEmployeeId;
          if (
            (req.params as Record<string, unknown> | undefined) &&
            typeof req.params?.employeeId === 'string' &&
            employeeId !== req.params.employeeId.trim()
          ) {
            (req.params as Record<string, unknown>).employeeId = employeeId;
          }
        } else if (explicitPathEmployeeId) {
          employeeId = explicitPathEmployeeId;
        } else if (isRemoteAuthBootstrapRoute) {
          employeeId = null;
        } else if (allowRemoteWithoutAgent) {
          employeeId = null;
        } else if (requestedWorkspaceId) {
          const workspaceEmployeeId =
            resolvedWorkspaceEmployeeId ??
            (await resolveWorkspaceReferenceEmployeeId(requestedWorkspaceId));
          resolvedWorkspaceEmployeeId = workspaceEmployeeId;
          if (workspaceEmployeeId) {
            employeeId = workspaceEmployeeId;
            console.log(
              `✅ [RemoteAccessSec] [${requestId}] Using workspace fallback employeeId for remote route: ${workspaceEmployeeId}`
            );
          } else {
            return res.status(400).json({
              error: 'Bad Request',
              message: 'Could not determine agent. Ensure employeeId is provided.',
              code: 'AGENT_RESOLUTION_FAILED',
            });
          }
        } else {
          // Fall back to subdomain resolution (for direct tunnel access)
          try {
            employeeId = await getResolvedEmployeeId(req);
          } catch {
            console.warn(
              `🚫 [RemoteAccessSec] [${requestId}] Agent resolution failed for remote route`,
              {
                method: req.method,
                originalUrl: req.originalUrl,
                path: req.path,
                params: req.params,
                query: req.query,
              }
            );
            return res.status(400).json({
              error: 'Bad Request',
              message: 'Could not determine agent. Ensure employeeId is provided.',
              code: 'AGENT_RESOLUTION_FAILED',
            });
          }
        }
      } else {
        // MCP: try query param first, then subdomain resolution.
        const mcpQueryEmployeeId = sanitizeEmployeeIdCandidate(rawQueryEmployeeId);
        const mcpParamEmployeeId = sanitizeEmployeeIdCandidate(req.params?.employeeId);
        if (mcpQueryEmployeeId) {
          employeeId = mcpQueryEmployeeId;
          console.log(
            `✅ [RemoteAccessSec] [${requestId}] Using employeeId from query param: ${employeeId}`
          );
        } else if (mcpParamEmployeeId) {
          employeeId = mcpParamEmployeeId;
          if (
            (req.params as Record<string, unknown> | undefined) &&
            typeof req.params?.employeeId === 'string' &&
            employeeId !== req.params.employeeId.trim()
          ) {
            (req.params as Record<string, unknown>).employeeId = employeeId;
          }
          console.log(
            `✅ [RemoteAccessSec] [${requestId}] Using employeeId from route param: ${employeeId}`
          );
        }
        if (!employeeId) {
          const apiKeyForWorkspaceResolution = normalizeHeaderValue(req.headers?.['x-api-key']);
          if (apiKeyForWorkspaceResolution) {
            const resolvedFromApiKey = await resolveWorkspaceAgentFromApiKey(
              apiKeyForWorkspaceResolution,
              requestedWorkspaceId
            );
            if (resolvedFromApiKey) {
              employeeId = resolvedFromApiKey.employeeId;
              requestedWorkspaceId = resolvedFromApiKey.workspaceId;
              (req as any).aglitAccess = resolvedFromApiKey.aglitAccess;
              if ((req.query as Record<string, unknown> | undefined) && !req.query?.workspaceId) {
                (req.query as Record<string, unknown>).workspaceId = resolvedFromApiKey.workspaceId;
              }
              console.log(
                `✅ [RemoteAccessSec] [${requestId}] Resolved agent from API key scope: ${resolvedFromApiKey.employeeId}`
              );
            }
          }

          if (employeeId) {
            // Resolved from API key scope.
          } else {
            let subdomainResolveError: unknown = null;

            // Fall back to subdomain resolution
            try {
              employeeId = await getResolvedEmployeeId(req);
            } catch (resolveError) {
              subdomainResolveError = resolveError;
            }

            if (!employeeId && requestedWorkspaceId) {
              const workspaceEmployeeId =
                resolvedWorkspaceEmployeeId ??
                (await resolveWorkspaceReferenceEmployeeId(requestedWorkspaceId));
              resolvedWorkspaceEmployeeId = workspaceEmployeeId;
              if (workspaceEmployeeId) {
                employeeId = workspaceEmployeeId;
                console.log(
                  `✅ [RemoteAccessSec] [${requestId}] Using workspace fallback employeeId: ${workspaceEmployeeId}`
                );
              }
            }

            if (!employeeId) {
              console.error(
                `❌ [RemoteAccessSec] [${requestId}] Failed to resolve agent from subdomain:`,
                subdomainResolveError
              );
              return res.status(400).json({
                error: 'Bad Request',
                message: 'Could not determine agent from subdomain',
                code: 'SUBDOMAIN_RESOLUTION_FAILED',
              });
            }
          }
        }
      }

      if (
        mode === 'remote' &&
        requestedWorkspaceId &&
        requestedWorkspaceId !== DEFAULT_REMOTE_WORKSPACE_ID
      ) {
        const shouldPreferWorkspaceAgent =
          isPlaceholderRemoteEmployeeId(employeeId) ||
          (!explicitBodyEmployeeId && !explicitQueryEmployeeId && !explicitParamEmployeeId);
        if (shouldPreferWorkspaceAgent) {
          const workspaceEmployeeId =
            resolvedWorkspaceEmployeeId ??
            (await resolveWorkspaceReferenceEmployeeId(requestedWorkspaceId));
          resolvedWorkspaceEmployeeId = workspaceEmployeeId;
          if (workspaceEmployeeId && employeeId !== workspaceEmployeeId) {
            employeeId = workspaceEmployeeId;
            // Keep the signed encrypted body unchanged until channel verification.
            // The resolved agent is attached to the request context below.
            console.log(
              `✅ [RemoteAccessSec] [${requestId}] Preferring workspace-scoped employeeId: ${workspaceEmployeeId}`
            );
          }
        }
      }

      // Step 2: Get agent config (with caching)
      let agent = employeeId ? await getCachedAgentConfig(employeeId) : null;

      if (employeeId && !agent && mode === 'remote' && requestedWorkspaceId) {
        try {
          const managedWorkspaceAgent = await resolveManagedWorkspaceAgentConfig(
            employeeId,
            requestedWorkspaceId
          );
          if (managedWorkspaceAgent) {
            agent = managedWorkspaceAgent;
            agentConfigCache.set(employeeId, { agent, timestamp: Date.now() });
            console.log(
              `✅ [RemoteAccessSec] [${requestId}] Using managed workspace agent config for ${employeeId}`
            );
          }
        } catch (managedWorkspaceAgentError) {
          console.warn(
            `⚠️ [RemoteAccessSec] [${requestId}] Failed managed workspace agent lookup for ${employeeId}:`,
            managedWorkspaceAgentError
          );
        }
      }

      if (employeeId && !agent && mode === 'remote' && requestedWorkspaceId) {
        try {
          const workspaceResources = await loadChatResources(employeeId);
          if (workspaceResources?.fullAgentConfig) {
            agent = workspaceResources.fullAgentConfig;
            agentConfigCache.set(employeeId, { agent, timestamp: Date.now() });
            console.log(
              `✅ [RemoteAccessSec] [${requestId}] Using workspace-loaded agent config for ${employeeId}`
            );
          }
        } catch (workspaceAgentError) {
          console.warn(
            `⚠️ [RemoteAccessSec] [${requestId}] Failed workspace agent fallback for ${employeeId}:`,
            workspaceAgentError
          );
        }
      }

      if (employeeId && !agent) {
        console.warn(`⚠️ [RemoteAccessSec] [${requestId}] Agent not found: ${employeeId}`);
        return res.status(404).json({
          error: 'Not Found',
          message: 'Agent not found',
          code: 'AGENT_NOT_FOUND',
        });
      }

      const remoteSessionToken =
        (req.headers?.['x-aglit-remote-session'] as string | undefined)?.trim() ||
        ((req as any)?.cookies?.['aglit_remote_session'] as string | undefined)?.trim();
      const signatureInfo = getSignatureInfo(req);

      if (requiredType === 'mcp') {
        if (!agent) {
          return res.status(404).json({
            error: 'Not Found',
            message: 'Agent not found',
            code: 'AGENT_NOT_FOUND',
          });
        }
        if (agent.remoteMcpEnabled !== true) {
          console.warn(
            `🚫 [RemoteAccessSec] [${requestId}] Remote MCP not enabled for agent: ${employeeId}`
          );
          return res.status(403).json({
            error: 'Forbidden',
            message: 'Remote MCP access is not enabled for this agent',
            code: 'REMOTE_MCP_DISABLED',
          });
        }
      }

      const remoteUserToken = extractRemoteUserToken(req, mode, isRemoteAccessApiScope);
      const publicChatSessionEmployeeId =
        mode === 'remote'
          ? employeeId ||
            (requestedWorkspaceId && resolvedWorkspaceEmployeeId ? resolvedWorkspaceEmployeeId : null)
          : null;
      const publicChatSession =
        mode === 'remote' && publicChatSessionEmployeeId && publicChatSessionId
          ? (() => {
              const remoteAccessService = container.resolve(RemoteAccessService);
              const directSession = remoteAccessService.validatePublicChatSession(
                publicChatSessionEmployeeId,
                publicChatSessionId
              );
              if (directSession) {
                return directSession;
              }
              if (requestedDeviceId) {
                const deviceSession = remoteAccessService.validatePublicChatSessionByDeviceId(
                  requestedDeviceId,
                  publicChatSessionId
                );
                if (deviceSession?.employeeId) {
                  req.employeeId = deviceSession.employeeId;
                }
                if (deviceSession) {
                  return deviceSession;
                }
              }
              if (!requestedWorkspaceId) {
                return null;
              }
              const workspaceSession = remoteAccessService.validatePublicChatSessionByWorkspaceId(
                requestedWorkspaceId,
                publicChatSessionId
              );
              if (workspaceSession?.employeeId) {
                req.employeeId = workspaceSession.employeeId;
              }
              return workspaceSession;
            })()
          : null;
      const publicChatSessionOwnerToken = normalizeHeaderValue(
        req.headers?.['x-aglit-session-owner'] as string | string[] | undefined
      );
      let preverifiedRemoteUser: { email: string; id?: string } | null = null;
      let remoteUserEmail = extractRemoteUserEmail(req);

      if (
        !remoteUserEmail &&
        allowRemoteUser &&
        mode === 'remote' &&
        publicChatSession?.authMode === 'email' &&
        typeof publicChatSession.authenticatedEmail === 'string' &&
        publicChatSession.authenticatedEmail.trim().length > 0 &&
        (!requestedWorkspaceId ||
          publicChatSession.aglitAccess?.workspaceId === requestedWorkspaceId)
      ) {
        remoteUserEmail = publicChatSession.authenticatedEmail.trim().toLowerCase();
        req.remoteUser = {
          email: remoteUserEmail,
        };
        (req.headers as Record<string, unknown>)[PUBLIC_API_REMOTE_AUTH_USER_EMAIL_HEADER] =
          remoteUserEmail;
      }

      if (!remoteUserEmail && allowRemoteUser && remoteUserToken) {
        const verifiedUser = await verifyGoogleAccessToken(remoteUserToken);
        if (verifiedUser?.email) {
          remoteUserEmail = verifiedUser.email;
          preverifiedRemoteUser = verifiedUser;
          req.remoteUser = {
            email: verifiedUser.email,
            id: verifiedUser.id,
          };
          (req.headers as Record<string, unknown>)[PUBLIC_API_REMOTE_AUTH_USER_EMAIL_HEADER] =
            verifiedUser.email;
        }
      }

      if (remoteUserEmail) {
        const token = remoteUserToken;
        const hasRemoteUserAuthArtifacts = Boolean(
          token ||
          remoteSessionToken ||
          (signatureInfo.nonce && signatureInfo.signature && signatureInfo.source === 'header') ||
          (signatureInfo.nonce &&
            signatureInfo.signature &&
            signatureInfo.timestamp &&
            signatureInfo.source === 'query')
        );

        if (!allowRemoteUser) {
          if (hasRemoteUserAuthArtifacts) {
            console.warn(
              `🚫 [RemoteAccessSec] [${requestId}] Remote user access not permitted for this endpoint (agent: ${employeeId})`
            );
            return res.status(403).json({
              error: 'Forbidden',
              message: 'Remote user access is not permitted for this endpoint',
              code: 'REMOTE_USER_NOT_ALLOWED',
            });
          }
          console.log(
            `ℹ️ [RemoteAccessSec] [${requestId}] Ignoring passive remote user email header for non-user endpoint`
          );
        } else if (
          isRemoteShellBootstrapRoute &&
          !normalizeHeaderValue(req.headers?.['x-api-key'] as string | string[] | undefined)
        ) {
          req.remoteUser = { email: remoteUserEmail };
          (req.headers as Record<string, unknown>)['x-aglit-user-email'] = remoteUserEmail;
          console.log(
            `ℹ️ [RemoteAccessSec] [${requestId}] Allowing shell bootstrap without established auth for ${normalizedSecurityPath}`
          );
        } else if (
          allowRemoteBootstrapWithoutAuth &&
          !hasRemoteUserAuthArtifacts &&
          !normalizeHeaderValue(req.headers?.['x-api-key'] as string | string[] | undefined)
        ) {
          req.remoteUser = { email: remoteUserEmail };
          (req.headers as Record<string, unknown>)['x-aglit-user-email'] = remoteUserEmail;
          console.log(
            `ℹ️ [RemoteAccessSec] [${requestId}] Allowing remote bootstrap without established auth for ${normalizedSecurityPath}`
          );
        } else if (
          isRemoteAuthBootstrapRoute &&
          !normalizeHeaderValue(req.headers?.['x-api-key'] as string | string[] | undefined)
        ) {
          req.remoteUser = { email: remoteUserEmail };
          (req.headers as Record<string, unknown>)['x-aglit-user-email'] = remoteUserEmail;
          console.log(
            `ℹ️ [RemoteAccessSec] [${requestId}] Allowing remote auth bootstrap with passive remote identity for ${normalizedSecurityPath}`
          );
        } else {
          // Prefer bearer/OAuth token if present; otherwise require a valid remote session token
          // Fall back to remote session token if OAuth token is expired

          let authenticatedViaOAuth = false;
          let authenticatedViaDevice = false;
          let remoteAuthPath:
            | 'workspace-session'
            | 'public-session-owner'
            | 'worker-email-signature'
            | 'google-oauth'
            | 'google-oauth-fallback-remote-session'
            | 'device-signature'
            | 'remote-session'
            | null = null;
          const trustedWorkspaceEmail = getTrustedWorkspaceEmailSessionIdentity({
            mode,
            publicChatSession,
            requestedDeviceId,
            requestedWorkspaceId,
            requestedRemoteUserEmail: remoteUserEmail,
          });

          if (trustedWorkspaceEmail) {
            req.remoteUser = {
              email: trustedWorkspaceEmail,
            };
            (req.headers as Record<string, unknown>)[PUBLIC_API_REMOTE_AUTH_USER_EMAIL_HEADER] =
              trustedWorkspaceEmail;
            authenticatedViaOAuth = true;
            remoteAuthPath = 'workspace-session';
            console.log(
              `✅ [RemoteAccessSec] [${requestId}] Trusting workspace email session for ${trustedWorkspaceEmail}`
            );
          }

          if (
            !authenticatedViaOAuth &&
            publicChatSessionEmployeeId &&
            publicChatSessionId &&
            publicChatSessionOwnerToken &&
            remoteUserEmail
          ) {
            const ownerTokenValid = container
              .resolve(RemoteAccessService)
              .validatePublicChatSessionOwner(
                publicChatSessionEmployeeId,
                publicChatSessionId,
                publicChatSessionOwnerToken
              );
            if (ownerTokenValid) {
              req.remoteUser = {
                email: remoteUserEmail,
              };
              (req.headers as Record<string, unknown>)[PUBLIC_API_REMOTE_AUTH_USER_EMAIL_HEADER] =
                remoteUserEmail;
              authenticatedViaOAuth = true;
              remoteAuthPath = 'public-session-owner';
              console.log(
                `✅ [RemoteAccessSec] [${requestId}] Trusting public chat session owner token for ${remoteUserEmail}`
              );
            }
          }

          // Trust the signed public worker email assertion for device-bound requests
          // when we have not already authenticated the request via a trusted
          // workspace-scoped email session.
          if (!authenticatedViaOAuth && remoteUserEmail.length > 0) {
            const workerIdentityStartedAt = Date.now();
            const workerIdentityVerification = verifyRemoteWorkerEmailIdentity(
              req,
              remoteUserEmail
            );
            if (VERBOSE_REMOTE_AUTH_LOGS) {
              console.log(`⏱️ [RemoteAccessSec] [${requestId}] Worker email verification`, {
                ms: timingMs(workerIdentityStartedAt),
                ok: workerIdentityVerification.ok,
                code: workerIdentityVerification.ok ? null : workerIdentityVerification.code,
                method: req.method,
                path: normalizedSecurityPath,
              });
            }
            if (
              !workerIdentityVerification.ok &&
              workerIdentityVerification.code !== 'REMOTE_WORKER_IDENTITY_MISSING'
            ) {
              const status =
                workerIdentityVerification.code === 'REMOTE_WORKER_IDENTITY_CONFIG_MISSING'
                  ? 503
                  : workerIdentityVerification.code === 'REMOTE_WORKER_IDENTITY_EXPIRED' ||
                      workerIdentityVerification.code === 'REMOTE_WORKER_IDENTITY_REPLAYED'
                    ? 401
                    : 403;
              return res.status(status).json({
                error: status === 503 ? 'Service Unavailable' : 'Unauthorized',
                message: workerIdentityVerification.message,
                code: workerIdentityVerification.code,
              });
            }
            if (workerIdentityVerification.ok) {
              req.remoteUser = {
                email: remoteUserEmail,
              };
              (req.headers as Record<string, unknown>)['x-aglit-user-email'] = remoteUserEmail;
              authenticatedViaOAuth = true;
              remoteAuthPath = 'worker-email-signature';
              console.log(
                `✅ [RemoteAccessSec] [${requestId}] Trusting signed worker email auth for ${remoteUserEmail}`
              );
            }
          } else if (!authenticatedViaOAuth && token) {
            // Do not reverify a redundant token after a workspace/owner session has already
            // established identity. All requests continue through authorization below.
            const googleVerifyStartedAt = Date.now();
            const verifiedUser = preverifiedRemoteUser ?? (await verifyGoogleAccessToken(token));
            console.log(`⏱️ [RemoteAccessSec] [${requestId}] Google token verification`, {
              ms: timingMs(googleVerifyStartedAt),
              hitPreverifiedUser: Boolean(preverifiedRemoteUser),
              ok: Boolean(verifiedUser),
              method: req.method,
              path: normalizedSecurityPath,
            });
            if (!verifiedUser) {
              // OAuth token is invalid/expired - fall back to remote session token if available
              if (remoteSessionToken) {
                remoteAuthPath = 'google-oauth-fallback-remote-session';
                console.log(
                  `🔄 [RemoteAccessSec] [${requestId}] OAuth token expired, falling back to remote session token for agent: ${employeeId}`
                );
                // Fall through to remote session token validation
              } else {
                console.warn(
                  `🚫 [RemoteAccessSec] [${requestId}] Invalid Google OAuth token and no remote session for agent: ${employeeId}`
                );
                return res.status(401).json({
                  error: 'Unauthorized',
                  message: 'Invalid or expired Google OAuth token',
                  code: 'REMOTE_USER_TOKEN_INVALID',
                });
              }
            } else {
              if (verifiedUser.email !== remoteUserEmail) {
                console.warn(
                  `🚫 [RemoteAccessSec] [${requestId}] Token/email mismatch for remote user request. Token email: ${verifiedUser.email}, header email: ${remoteUserEmail}`
                );
                return res.status(403).json({
                  error: 'Forbidden',
                  message: 'Authenticated token does not match requested user',
                  code: 'REMOTE_USER_EMAIL_MISMATCH',
                });
              }

              req.remoteUser = {
                email: verifiedUser.email,
                id: verifiedUser.id,
              };
              req.remoteUserAccessToken = token;
              (req.headers as Record<string, unknown>)['x-aglit-user-email'] = verifiedUser.email;
              authenticatedViaOAuth = true;
              remoteAuthPath = 'google-oauth';

              // Remove sensitive token header before downstream handlers
              const mutableHeaders = req.headers as Record<string, unknown>;
              delete mutableHeaders['x-aglit-user-token'];
            }
          }

          if (!authenticatedViaOAuth && !remoteSessionToken) {
            const remoteSessionService = container.resolve(RemoteSessionService);
            const userAgent = normalizeHeaderValue(req.headers?.['user-agent']) ?? undefined;
            const ipAddress = req.ip;

            if (!signatureInfo.signature || !signatureInfo.nonce || !signatureInfo.source) {
              console.warn(
                `🚫 [RemoteAccessSec] [${requestId}] Device session requires signed request (agent: ${employeeId})`
              );
              return res.status(401).json({
                error: 'Unauthorized',
                message: 'Signed request required for device session',
                code: 'REMOTE_USER_SIGNATURE_REQUIRED',
              });
            }

            let signatureMatch;
            const deviceSignatureStartedAt = Date.now();
            if (signatureInfo.source === 'header') {
              signatureMatch = await remoteSessionService.findSessionBySignature({
                userEmail: remoteUserEmail,
                nonce: signatureInfo.nonce,
                signature: signatureInfo.signature,
                source: 'header',
                body: req.body ?? {},
                userAgent,
                ipAddress,
              });
            } else {
              if (!signatureInfo.timestamp) {
                return res.status(401).json({
                  error: 'Unauthorized',
                  message: 'Signed request missing timestamp',
                  code: 'REMOTE_USER_SIGNATURE_INVALID',
                });
              }
              const originalPath = req.originalUrl.split('?')[0];
              signatureMatch = await remoteSessionService.findSessionBySignature({
                userEmail: remoteUserEmail,
                nonce: signatureInfo.nonce,
                signature: signatureInfo.signature,
                source: 'query',
                path: originalPath,
                timestamp: signatureInfo.timestamp,
                userAgent,
                ipAddress,
              });
            }

            console.log(`🔐 [RemoteAccessSec] [${requestId}] Device signature auth`, {
              employeeId,
              userEmail: remoteUserEmail,
              source: signatureInfo.source,
              path: signatureInfo.source === 'query' ? req.originalUrl.split('?')[0] : req.path,
              matched: Boolean(signatureMatch.session),
              reason: signatureMatch.reason ?? null,
              ms: timingMs(deviceSignatureStartedAt),
            });

            if (!signatureMatch.session) {
              console.warn(
                `🚫 [RemoteAccessSec] [${requestId}] Invalid device signature (agent: ${employeeId}, reason=${signatureMatch.reason})`
              );
              return res.status(401).json({
                error: 'Unauthorized',
                message: 'Invalid request signature for device session',
                code: 'REMOTE_USER_SIGNATURE_INVALID',
              });
            }

            authenticatedViaDevice = true;
            remoteAuthPath = 'device-signature';
            req.remoteUser = { email: remoteUserEmail };
            req.remoteSession = signatureMatch.session;
          }

          if (!authenticatedViaOAuth && remoteSessionToken) {
            // Allow established remote session (issued by desktop) without Google verification
            req.remoteUser = { email: remoteUserEmail };
            remoteAuthPath = remoteAuthPath ?? 'remote-session';
          } else if (!authenticatedViaOAuth && !remoteSessionToken && !authenticatedViaDevice) {
            console.warn(
              `🚫 [RemoteAccessSec] [${requestId}] Missing remote session or OAuth token for remote user request on agent: ${employeeId}`,
              {
                path: req.originalUrl,
                remoteUserEmail,
                hasAuthorization: typeof remoteUserToken === 'string' && remoteUserToken.length > 0,
                hasRemoteSessionToken:
                  typeof remoteSessionToken === 'string' && remoteSessionToken.length > 0,
                hasSignedRequest: Boolean(signatureInfo.nonce && signatureInfo.signature),
              }
            );
            return res.status(401).json({
              error: 'Unauthorized',
              message: 'Remote user authentication is required for this endpoint',
              code: 'REMOTE_USER_REQUIRED',
            });
          }

          if (VERBOSE_REMOTE_AUTH_LOGS) {
            console.log(`⏱️ [RemoteAccessSec] [${requestId}] Remote user auth summary`, {
              method: req.method,
              path: normalizedSecurityPath,
              remoteAuthPath,
              authenticatedViaOAuth,
              authenticatedViaDevice,
              hasRemoteSessionToken: Boolean(remoteSessionToken),
              totalMiddlewareMs: timingMs(middlewareStartedAt),
            });
          }
        }
      } else if (requireRemoteUser) {
        console.warn(
          `🚫 [RemoteAccessSec] [${requestId}] Remote user authentication required but not provided for agent: ${employeeId}`,
          {
            path: req.originalUrl,
            hasUserEmailHeader:
              typeof extractRemoteUserEmail(req) === 'string' &&
              extractRemoteUserEmail(req)!.length > 0,
            hasAuthorization:
              typeof extractRemoteUserToken(req, mode, isRemoteAccessApiScope) === 'string' &&
              extractRemoteUserToken(req, mode, isRemoteAccessApiScope)!.length > 0,
            hasRemoteSessionToken:
              typeof remoteSessionToken === 'string' && remoteSessionToken.length > 0,
          }
        );
        return res.status(401).json({
          error: 'Unauthorized',
          message: 'Remote user authentication is required for this endpoint',
          code: 'REMOTE_USER_REQUIRED',
        });
      }

      // Step 4: API key authentication (if required)
      const apiKey = normalizeHeaderValue(
        req.headers?.['x-api-key'] as string | string[] | undefined
      );

      const authHeader = normalizeHeaderValue(
        req.headers?.authorization as string | string[] | undefined
      );
      const hasBearerToken =
        typeof authHeader === 'string' && authHeader.toLowerCase().startsWith(BEARER_PREFIX);
      const hasAllowedBearerToken = hasBearerToken && allowBearerToken;

      const validateApiKeyForRequest = async (
        resolvedEmployeeId: string,
        providedApiKey: string
      ): Promise<boolean> => {
        const apiKeyService = container.resolve<ApiKeyService>('ApiKeyService');
        if (mode !== 'remote') {
          return apiKeyService.validateApiKey(resolvedEmployeeId, providedApiKey);
        }

        const storageManager = container.resolve<FileStorageManager>('StorageManager');
        const validation = await validateAgentOrAglitApiKey({
          employeeId: resolvedEmployeeId,
          apiKey: providedApiKey,
          apiKeyService,
          storageManager,
          expectedReferenceId: requestedWorkspaceId ?? undefined,
        });
        return validation.valid;
      };

      if (requireApiKey) {
        if (!apiKey) {
          if (hasAllowedBearerToken) {
            console.log(
              `🔑 [RemoteAccessSec] [${requestId}] Bearer token accepted for agent: ${employeeId}`
            );
          } else if (allowNoApiKey) {
            console.log(
              `🔓 [RemoteAccessSec] [${requestId}] Proceeding without API key (allowNoApiKey=true)`
            );
          } else {
            console.warn(
              `🚫 [RemoteAccessSec] [${requestId}] Missing API key for agent: ${employeeId}`
            );
            return res.status(401).json({
              error: 'Unauthorized',
              message: 'API key is required. Please provide an x-api-key header.',
              code: 'API_KEY_REQUIRED',
            });
          }
        } else {
          if (!employeeId) {
            return res.status(400).json({
              error: 'Bad Request',
              message: 'Agent context is required for API key validation.',
              code: 'AGENT_RESOLUTION_FAILED',
            });
          }
          if (hasBearerToken && !allowBearerToken) {
            console.warn(
              `🚫 [RemoteAccessSec] [${requestId}] Bearer tokens are not permitted for agent: ${employeeId}`
            );
            return res.status(401).json({
              error: 'Unauthorized',
              message: 'Bearer tokens are not accepted for this endpoint.',
              code: 'BEARER_TOKEN_NOT_ALLOWED',
            });
          }

          const isValid = await validateApiKeyForRequest(employeeId, apiKey);

          if (!isValid) {
            console.warn(
              `🚫 [RemoteAccessSec] [${requestId}] Invalid API key for agent: ${employeeId}`
            );
            return res.status(401).json({
              error: 'Unauthorized',
              message: 'Invalid API key',
              code: 'INVALID_API_KEY',
            });
          }

          console.log(
            `✅ [RemoteAccessSec] [${requestId}] API key validated for agent: ${employeeId}`
          );
        }
      } else {
        if (!allowNoApiKey && !apiKey && !hasAllowedBearerToken) {
          console.warn(
            `🚫 [RemoteAccessSec] [${requestId}] Missing OAuth token for agent: ${employeeId}`
          );
          return res.status(401).json({
            error: 'Unauthorized',
            message: 'OAuth access token required. Complete the MCP OAuth flow for this agent.',
            code: 'MCP_OAUTH_TOKEN_REQUIRED',
          });
        }

        if (apiKey) {
          if (!employeeId) {
            console.warn(
              `⚠️ [RemoteAccessSec] [${requestId}] API key provided without agent context`
            );
          } else {
            const isValid = await validateApiKeyForRequest(employeeId, apiKey);

            if (!isValid) {
              console.warn(
                `🚫 [RemoteAccessSec] [${requestId}] Invalid API key for agent: ${employeeId}`
              );
              return res.status(401).json({
                error: 'Unauthorized',
                message: 'Invalid API key',
                code: 'INVALID_API_KEY',
              });
            }

            console.log(
              `✅ [RemoteAccessSec] [${requestId}] API key validated for agent: ${employeeId}`
            );
          }
        }
      }

      if (hasBearerToken && !allowBearerToken) {
        console.warn(
          `🚫 [RemoteAccessSec] [${requestId}] Bearer tokens are not permitted for agent: ${employeeId}`
        );
        return res.status(401).json({
          error: 'Unauthorized',
          message: 'Bearer tokens are not accepted for this endpoint.',
          code: 'BEARER_TOKEN_NOT_ALLOWED',
        });
      }

      // Step 5: Attach agent info to request and proceed
      if (employeeId && agent) {
        req.employeeId = employeeId;
        req.agent = agent;
        // Also set resolvedAgent for handlers that expect it (like session-live-streams)
        // Use employeeId as subdomainHash since we resolved via query param not subdomain
        req.resolvedAgent = { employeeId, subdomainHash: employeeId, isVerified: true };
      }

      // CONSOLIDATED AUTH: For 'remote' mode (the main remote-access API and desktop stream
      // paths), delegate to the (former) two-factor enforcement. This ensures that the
      // single `remoteAccessSecurity` middleware always performs the full remote session
      // + E2E key derivation/attachment + signing + 2FA requirement checks.
      //
      // There is now only one auth middleware the caller applies. The two-factor file
      // is an implementation detail under this consolidated entry point.
      const nextWithRegisteredDeviceScope: NextFunction = async error => {
        if (error) return next(error);
        const isActiveSessionStream = normalizedSecurityPath.replace(/\/$/, '') === '/chats/active';
        if (
          mode === 'remote' &&
          req.remoteUser?.email &&
          requestedDeviceId &&
          !requestedWorkspaceId
        ) {
          const employeeScope = await resolveKeyBoundEmployeeScope(
            container.resolve(FileStorageManager),
            requestedDeviceId
          );
          requestedWorkspaceId = employeeScope?.workspaceId ?? null;
        }
        const chatScopeMatch =
          req.method === 'GET' ? /^\/chats\/([^/]+)(?:\/|$)/.exec(normalizedSecurityPath) : null;
        if (mode === 'remote' && chatScopeMatch && employeeId) {
          try {
            assertCanonicalChatScope({
              userDataPath: container.resolve(FileStorageManager).userDataPath,
              sessionId: decodeURIComponent(chatScopeMatch[1]),
              authorizedEmployeeId: employeeId,
            });
          } catch {
            res.status(403).json({ error: 'Session workspace access denied' });
            return;
          }
        }
        if (
          mode === 'remote' &&
          isActiveSessionStream &&
          !requestedDeviceId
        ) {
          res.status(403).json({ error: 'Authorized device scope is required.' });
          return;
        }
        // Registered-device authorization must see the authenticated plaintext,
        // before a handler can inspect or route its selected target.
        const remoteSessions = container.resolve(RemoteSessionService);
        const assetReadRequest = normalizedSecurityPath.replace(/\/$/, '') === '/assets/read';
        const assetReadWasEncrypted = remoteSessions.isEncryptedEnvelope(req.body) ||
          (req as RemoteAccessRequest & { decryptedBody?: unknown }).decryptedBody !== undefined;
        if (assetReadRequest) {
          if (!assetReadWasEncrypted || !req.encryptionKey) {
            res.status(401).json({ error: 'Encrypted asset request required' });
            return;
          }
          try {
            const body = req.body;
            if (!body || typeof body !== 'object' || Array.isArray(body) ||
                Object.keys(body).some(key => !['reference', 'employeeId', 'sessionId'].includes(key))) {
              res.status(400).json({ error: 'Invalid asset request' });
              return;
            }
            const asset = parseSessionAssetReference(body.reference);
            const devicePreview = Boolean(requestedDeviceId) && asset.sessionId === 'device-latest-frame' &&
              asset.assetPath.join('/') === 'desktop/latest.png' &&
              asset.employeeId === undefined;
            if (!employeeId || (!devicePreview && asset.employeeId && asset.employeeId !== employeeId) ||
                (body.employeeId !== undefined && body.employeeId !== employeeId) ||
                (body.sessionId !== undefined && body.sessionId !== asset.sessionId)) {
              res.status(403).json({ error: 'Asset scope denied' });
              return;
            }
            // Device previews are device-scoped; every other reference retains canonical chat scope.
            if (!devicePreview) {
              assertCanonicalChatScope({
                userDataPath: container.resolve(FileStorageManager).userDataPath,
                sessionId: asset.sessionId,
                authorizedEmployeeId: employeeId,
                requirePersistedScope: true,
              });
            }
            req.authorizedAssetRead = asset;
          } catch {
            res.status(403).json({ error: 'Asset scope denied' });
            return;
          }
        }
        try {
          const registeredDevice = normalizeRegisteredDeviceCatalog(
            registeredDeviceCatalogSource
          ).devices.find(device => device.descriptor.deviceId === requestedDeviceId);
          const workspaceAliases = getWorkspaceReferenceIdAliases(requestedWorkspaceId);
          if (
            registeredDevice &&
            workspaceAliases.size > 0 &&
            !registeredDevice.workspaceIds.some(id => workspaceAliases.has(id))
          ) {
            res.status(403).json({
              error: 'Forbidden',
              code: 'REGISTERED_DEVICE_WORKSPACE_MISMATCH',
              message: 'The registered device is outside the requested workspace.',
            });
            return;
          }
        } catch {
          res.status(503).json({ error: 'Device registration is unavailable' });
          return;
        }
        // Resolve local ownership from authenticated OAuth or key-bound managed assignment.
        // A request's routing IDs or workspace membership never establish ownership.
        const attentionStorage = container.resolve(FileStorageManager);
        const viewedUpdateMatch = normalizedSecurityPath.match(
          /^\/chats\/([^/]+)\/viewed-update\/?$/
        );
        const isFolderSyncOwnerRequest = /^\/agents\/[^/]+\/folder-sync(?:\/(?:run|exchange))?\/?$/.test(normalizedSecurityPath) && ['GET', 'PUT', 'POST'].includes(req.method);
        const isAgentSettingsOwnerRequest = (req.method === 'POST' && /^\/(?:chats|sessions)\/init\/?$/.test(normalizedSecurityPath) && Object.prototype.hasOwnProperty.call(req.body ?? {}, 'workingDirectory')) || (/^\/agents\/[^/]+\/folder-sync(?:\/(?:run|exchange))?\/?$/.test(normalizedSecurityPath) && ['GET', 'PUT', 'POST'].includes(req.method)) || (req.method === 'PUT' && /^\/agents\/[^/]+\/(?:model-catalog|approval-settings|name|system-prompt|skills(?:\/[^/]+)?|codex-memories)\/?$/.test(normalizedSecurityPath)) ||
          (req.method === 'GET' && /^\/agents\/[^/]+\/model-catalog\/?$/.test(normalizedSecurityPath));
        let localOwnerEmail: string | undefined;
        try {
          if (
            mode === 'remote' &&
            (viewedUpdateMatch || normalizedSecurityPath.replace(/\/$/, '') === '/chats/active' || /^\/pipelines(?:\/|$)/.test(normalizedSecurityPath) || /^\/agents\/[^/]+\/devices\/?$/.test(normalizedSecurityPath) || isAgentSettingsOwnerRequest)
          ) {
            localOwnerEmail = await resolveLocalAttentionOwner(
              attentionStorage,
              requestedDeviceId ?? ''
            );
          }
        } catch {
          /* Missing owner identity is deny-by-default for legacy chats. */
        }
        if ((/^\/agents\/[^/]+\/devices\/?$/.test(normalizedSecurityPath) || isAgentSettingsOwnerRequest) && !customerGuestConsoleReceipt(req)) {
          const actorEmail = req.remoteUser?.email?.trim().toLowerCase();
          const originalDeviceId = getLocalSessionDeviceId();
          const employee = await resolveKeyBoundEmployeeScope(attentionStorage, originalDeviceId);
          const readPersonalOwner = async () => await readComputerUseHistoryOwner(attentionStorage.userDataPath, originalDeviceId, employeeId ?? '') ??
            (isFolderSyncOwnerRequest ? await readInstalledDesktopFolderSyncOwner(attentionStorage, originalDeviceId, employeeId ?? '') : null);
          const personalOwner = (isAgentSettingsOwnerRequest || /^\/agents\/[^/]+\/devices\/?$/.test(normalizedSecurityPath)) && !employee && !requestedWorkspaceId &&
            (await listPackageReferences(attentionStorage)).filter(reference => reference.enabled !== false).length === 0
            ? await readPersonalOwner()
            : null;
          if (personalOwner && mode === 'remote' && actorEmail && actorEmail !== WORKER_API_KEY_IDENTITY_EMAIL &&
              getAuthenticatedRemoteChannel(req)?.kind === 'viewer' && localOwnerEmail &&
              actorEmail === localOwnerEmail.trim().toLowerCase() &&
              actorEmail === personalOwner.email.trim().toLowerCase() && requestedDeviceId === originalDeviceId) {
            const binding = JSON.stringify(personalOwner);
            req.authorizedAgentSettingsScope = Object.freeze({ employeeId: personalOwner.employeeId,
              primaryLaptopDeviceId: originalDeviceId, assertCurrent: async () => {
                if (getLocalSessionDeviceId() !== originalDeviceId ||
                    (await listPackageReferences(attentionStorage)).some(reference => reference.enabled !== false) ||
                    JSON.stringify(await readPersonalOwner()) !== binding)
                  throw Error('Personal computer ownership changed.');
              },
            });
          } else {
            if (mode !== 'remote' || !actorEmail || actorEmail === WORKER_API_KEY_IDENTITY_EMAIL ||
                getAuthenticatedRemoteChannel(req)?.kind !== 'viewer' || !localOwnerEmail ||
                actorEmail !== localOwnerEmail.trim().toLowerCase() || !employee ||
                requestedDeviceId !== originalDeviceId || employeeId !== employee.employeeId ||
                !getWorkspaceReferenceIdAliases(employee.workspaceId).has(requestedWorkspaceId ?? '')) {
              res.status(403).json({ error: 'The original employee device owner is required.' });
              return;
            }
            const binding = JSON.stringify(employee);
            req.authorizedDeviceSettingsScope = Object.freeze({ workspaceId: employee.workspaceId,
              employeeId: employee.employeeId, primaryLaptopDeviceId: originalDeviceId,
              assertCurrent: async () => {
                if (getLocalSessionDeviceId() !== originalDeviceId ||
                    JSON.stringify(await resolveKeyBoundEmployeeScope(attentionStorage, originalDeviceId)) !== binding ||
                    (await resolveLocalAttentionOwner(attentionStorage, originalDeviceId))?.trim().toLowerCase() !== actorEmail)
                  throw Error('Employee device ownership changed.');
              },
            });
          }
        }
        if (viewedUpdateMatch) {
          const participantEmail = req.remoteUser?.email?.trim().toLowerCase();
          const employeeId = typeof req.query.employeeId === 'string' ? req.query.employeeId.trim() : '';
          const sessionId = decodeURIComponent(viewedUpdateMatch[1]);
          if (!participantEmail) {
            res.status(401).json({ error: 'Authenticated participant required' });
            return;
          }
          const safeIdentifier = /^[a-zA-Z0-9_.:-]+$/;
          if (
            !requestedDeviceId ||
            !employeeId ||
            ![requestedDeviceId, employeeId, sessionId].every(id =>
              safeIdentifier.test(id)
            )
          ) {
            res.status(403).json({ error: 'Explicit authorized chat scope required' });
            return;
          }
          const body = req.body;
          if (
            req.method === 'POST' &&
            (!body ||
              typeof body !== 'object' ||
              Array.isArray(body) ||
              Object.keys(body).some(
                key => !['action', 'revision', 'expectedParticipantKey'].includes(key)
              ) ||
              !['view', 'close'].includes(body.action) ||
              typeof body.revision !== 'string' ||
              typeof body.expectedParticipantKey !== 'string')
          ) {
            res
              .status(400)
              .json({ error: 'Explicit view or close interaction and revision required' });
            return;
          }
          if (
            !canReceiveSessionAttention(attentionStorage, {
              employeeId,
              sessionId,
              viewerEmail: participantEmail,
              localOwnerEmail,
              recipientEmails: [],
            })
          ) {
            res.status(403).json({ error: 'Session access denied' });
            return;
          }
          req.authorizedViewedUpdate = Object.freeze({
            deviceId: requestedDeviceId,
            employeeId,
            sessionId,
            participantEmail,
          });
        }
        await registeredDeviceScopeMiddleware(req, res, async scopeError => {
          if (scopeError) return next(scopeError);
          if (
            mode === 'remote' &&
            requestedDeviceId &&
            getAuthenticatedRemoteChannel(req)?.kind === 'viewer' &&
            !isRemoteAccessAuthPath(req.path || req.originalUrl || '')
          ) {
            req.authorizedSessionEventScope = {
              deviceId: requestedDeviceId,
              canAccessAttention: input => {
                try {
                  return canReceiveSessionAttention(attentionStorage, {
                    ...input,
                    viewerEmail: req.remoteUser?.email ?? '',
                    localOwnerEmail,
                  });
                } catch {
                  return false;
                }
              },
            };
          }
          if (/^\/pipelines(?:\/|$)/.test(normalizedSecurityPath)) {
            const actorEmail = req.remoteUser?.email?.trim().toLowerCase();
            if (mode !== 'remote' || !actorEmail || actorEmail === WORKER_API_KEY_IDENTITY_EMAIL ||
                !requestedDeviceId || requestedDeviceId !== getLocalSessionDeviceId() ||
                getAuthenticatedRemoteChannel(req)?.kind !== 'viewer') {
              res.status(403).json({ error: 'Authenticated pipeline device scope required' });
              return;
            }
            req.authorizedPipelineScope = Object.freeze({ deviceId: requestedDeviceId, actorEmail,
              canManage: Boolean(localOwnerEmail && actorEmail === localOwnerEmail.trim().toLowerCase()) });
            if (!['GET', 'HEAD'].includes(req.method) && !req.authorizedPipelineScope.canManage) {
              res.status(403).json({ error: 'Pipeline management permission required' });
              return;
            }
          }
          const oversightMatch = /^\/chats\/([^/]+)\/approval-oversight(?:\/decision)?$/.exec(
            normalizedSecurityPath
          );
          if (oversightMatch) {
            if (mode !== 'remote' || !req.remoteUser?.email ||
                req.remoteUser.email === WORKER_API_KEY_IDENTITY_EMAIL || !requestedDeviceId ||
                !requestedWorkspaceId || !employeeId || !req.authorizedSessionEventScope) {
              res.status(403).json({ error: 'Authenticated approval scope required' });
              return;
            }
            let sessionId: string;
            try {
              sessionId = decodeURIComponent(oversightMatch[1]);
              assertCanonicalChatScope({
                userDataPath: attentionStorage.userDataPath,
                sessionId,
                authorizedEmployeeId: employeeId,
                requirePersistedScope: true,
              });
              if (!req.authorizedSessionEventScope.canAccessAttention?.({
                employeeId, sessionId, recipientEmails: [],
              })) throw new Error('Denied');
            } catch {
              res.status(403).json({ error: 'Approval session access denied' });
              return;
            }
            req.authorizedApprovalOversight = Object.freeze({
              deviceId: requestedDeviceId, workspaceId: requestedWorkspaceId,
              employeeId, sessionId, actorEmail: req.remoteUser.email.toLowerCase(),
            });
          }
          const terminalOperation = getTerminalOperation(req.method, normalizedSecurityPath);
          if (terminalOperation) {
            try {
              const terminalWorkspace = await resolveWorkspaceScope(attentionStorage, {});
              if (terminalWorkspace.workspaceIdSource !== 'device' || !terminalWorkspace.workspaceId ||
                  !getWorkspaceReferenceIdAliases(requestedWorkspaceId).has(terminalWorkspace.workspaceId)) {
                throw new Error('Canonical terminal runtime workspace denied');
              }
              await admitRemoteTerminalOperation(req, terminalOperation, {
                deviceId: requestedDeviceId ?? '', workspaceId: terminalWorkspace.workspaceId,
                authorizedEmployeeId: req.employeeId ?? '', actorEmail: req.remoteUser?.email ?? '',
              });
            } catch {
              res.status(403).json({ error: 'terminal_scope_denied' });
              return;
            }
          }
          next();
        });
      };
      if (mode === 'remote' && !isRemoteAccessAuthPath(req.path || req.originalUrl || '')) {
        // Validate the full session/signing/2FA boundary before checking registry routing.
        return requireAuthenticatedRemoteChannel(req, res, nextWithRegisteredDeviceScope);
      }

      nextWithRegisteredDeviceScope();
    } catch (error) {
      console.error(`❌ [RemoteAccessSec] [${requestId}] Security middleware error:`, error);
      return res.status(500).json({
        error: 'Internal Server Error',
        message: 'Security validation failed',
        code: 'SECURITY_VALIDATION_ERROR',
      });
    }
  };
}

/**
 * Convenience middleware factories for common use cases
 */

/** Security middleware for MCP endpoints */
export const mcpSecurity = createRemoteAccessSecurityMiddleware('mcp');

export const __testOnly__ = {
  extractRequestedWorkspaceId,
  extractExplicitBodyEmployeeId,
  extractScopedRemoteBrowserRouteIds,
  getTrustedWorkspaceEmailSessionIdentity,
  isPlaceholderRemoteEmployeeId,
  resolveManagedWorkspaceAgentConfig,
};

/**
 * Unified remote-access security middleware.
 * Accepts either API key auth or email OAuth / signed-session auth on the same route surface.
 */
export const remoteSecurity = createRemoteAccessSecurityMiddleware('remote');

export const remoteAccessSecurity = remoteSecurity;
