import { remoteSignInDeviceLabelHeaders } from '../utils/remoteSignInDeviceLabel';
import { deviceFetch } from './device-channel';
import { isDelegatedChat, rememberDelegatedChat } from './delegated-chat';
import { desktopUpdateDelay, desktopUpdateError } from '../utils/desktopUpdate';
import { logRemoteAuthDiagnostic } from '@aglit-ai/public-api-client/browser-device-identity';
import { nativeWorkspaceRequestScope } from '../stores/nativeWorkspaceStore';
import { nativeWorkspaceResponse } from './native-workspace-transport';
import { getPublicAppOrigin } from '../config/service-endpoints';
import { shouldRevokeChatRead } from '../utils/restoredChatRead';
import { useWebChatDockStore } from '../stores/webChatDockStore';
import { rememberNativeWarmChatRead, nativeChatReadScope, rememberWarmChatRead, revokeWarmChatRead, warmChatReadInvalidation } from '../utils/warmChatRead';
import {isCustomerHostGuestView,customerHostResponse,customerHostChatReceipt} from './customer-host-transport';
import { mobileNativeRuntimeBridge, mobileNativeRuntimeDeviceId, mobileNativeRuntimeEmployeeId, isPrivateNativeRuntimeView, privateNativeRuntimeResponse } from './private-native-runtime';
import { notificationLocalDeviceId, localDeviceRequestTarget, localDeviceResponse } from './local-device-transport';
import { decodeRemoteHttpResponse } from '@aglit-ai/crypto/remote-http-channel';
import { canRepairRemoteChannelRead } from '../utils/remoteChannelReadRecovery';
import { verifyRemoteBootstrapIdentity, readVerifiedDeviceFingerprint } from './verified-device-identity';
import { getRemoteUserEmail } from '../config/api-auth-storage';
import { readHandoffRelay } from '../utils/handoffChatRelay';
import {
  chatReadGeneration,
  invalidateChatReadsForWrite,
  readCachedChat,
  rememberChatRead,
} from './chatReadCache';
import { extractRemoteDeviceRouteParams, isLocalDesktopRoute } from '../config/remote-route-paths';
import {
  commitNativeRemoteBootstrap, hasNativeNotificationAttention, hasNativeNotificationHistory, hasNativeNotificationReview, isNativeRemoteSessionContext,
  requestNativeNotificationDeviceAction,
} from '@aglit-ai/public-api-client/browser-native-bootstrap';
import { decodeVerifiedEstablishedBootstrapResponse } from '@aglit-ai/public-api-client/browser-remote-session-manager';
import type { RemoteRequestProofContext } from '@aglit-ai/crypto/request-signing';
/* eslint-disable max-lines */
/**
 * RuntimeAPI - Unified API for runtime operations across all contexts
 *
 * ============================================================================
 * IMPORTANT: ALL RUNTIME API CALLS MUST GO THROUGH THIS MODULE
 * ============================================================================
 *
 * This module provides the ONLY correct way to generate URLs and make API calls
 * for runtime functionality. It automatically handles the complexity of:
 *
 * - Different URL structures per context (desktop vs remote)
 * - Adding the injected remote API prefix when running on a remote device page
 * - Explicit agent-scoped runtime routes
 * - Session ID management
 * - Authentication headers (OAuth cookies, remote session tokens, request signing)
 *
 * USAGE:
 * ------
 * // For URL generation (SSE streams, etc.):
 * import { runtimeAPI } from '@/api/runtime-api';
 *
 * const url = runtimeAPI.getActiveSessionsStreamUrl();
 * const url = runtimeAPI.getSessionEventsStreamUrl(sessionId);
 * const url = runtimeAPI.getProviderStreamUrl(employeeId);
 *
 * // For API calls:
 * const api = getRuntimeAPI();
 * await api.initSession({ employeeId: 'my-agent' });
 * await api.getChat(sessionId);
 *
 * // For auth headers:
 * import { getRemoteUserAuthHeaders } from '@/api/runtime-api';
 *
 * DO NOT USE:
 * -----------
 * - Direct calls to getApiUrl() with manual path construction
 * - Direct calls to ensureRemoteAgentContext() in consuming code
 * - Hardcoded URL paths like '/chats/active'
 *
 * These patterns will BREAK in remote contexts where paths need prefixing.
 *
 * CONTEXTS:
 * ---------
 * - 'desktop': Running in Electron, uses IPC or localhost REST
 * - 'remote': Running against a remote device page, uses injected remote API base
 *
 * FILES THAT USE THIS API:
 * ------------------------
 * - hooks/internal/sseSubscriptionManager.ts - Active sessions SSE stream
 * - hooks/internal/sessionEventsManager.ts - Session events SSE stream
 * - hooks/useProviderInvocationStream.ts - Provider invocation streaming
 * - components/chat/dialog/useChatDialogController.ts - Chat operations
 *
 * ============================================================================
 */

import {
  privateAssetRequest,
  Chat,
  type SessionConversation,
  RuntimeApiEndpoint,
  buildRuntimeApiPath,
  createRuntimeApiClient,
  isBrowserHostedAppHostname,
  isCloudflareTunnelTransportText,
  type GetAgentOutput,
  type RuntimeApi,
  type ListAgentsOutput,
  type ProviderStreamPublicInput,
  type RuntimeApiEndpointType,
  type RuntimeApiInput,
  type RuntimeApiOutput,
  type RuntimeApiQueryParams,
  type ToolExecutionRequest,
  RUNTIME_API_ROUTE_DEFS,
  matchRoute as matchPrivateTerminalRoute,
} from '@aglit-ai/types';
import * as publicApiClient from '@aglit-ai/public-api-client';
import type { ApiAgent } from '../types/api';
import { isElectronDesktopContext } from '../config/app-execution-context';
import { useRemoteScopeStore } from '../stores/remoteScopeStore';
import {
  bindSessionRequestDevice,
  readSessionRequestBinding,
  type ApprovalOwnerScope,
} from './sessionRequestScope';
import { detectMobileEmbed, hasMobileRemoteAuthMaterial } from '../utils/mobileEmbed';
import { extractSessionIdFromSessionAssetPath } from '../utils/sessionAssetPath';

const { buildRemoteSessionHeaders } = publicApiClient;

const LIVE_STREAM_STATE_REQUEST_CACHE_MS = 3_000;
const liveStreamStateRequestCache = new Map<
  string,
  { expiresAt: number; request: Promise<Record<string, any> | null> }
>();

function getScopedAglitReferenceId(): string | null {
  // Team configuration is server-owned, never a browser request selector.
  return null;
}

function withRemoteDeviceContext(path: string, options?: { deviceId?: string | null }): string {
  const deviceId = options?.deviceId?.trim() || getRemoteDeviceId();
  if (!deviceId || typeof window === 'undefined') {
    return path;
  }
  try {
    const target = new URL(path, window.location.origin);
    if (deviceId && (options?.deviceId?.trim() || !target.searchParams.has('deviceId'))) {
      target.searchParams.set('deviceId', deviceId);
    }
    return `${target.pathname}${target.search}${target.hash}`;
  } catch {
    return path;
  }
}

const REMOTE_AGENT_SCOPED_SYSTEM_PATHS = new Set([
  '/chats/active',
  '/system/cli-auth-status',
  '/system/settings',
  '/system/user-settings',
]);

function withScopedRemoteAgentContext(path: string): string {
  if (typeof window === 'undefined') {
    return path;
  }
  try {
    const target = new URL(path, window.location.origin);
    const routePath = target.pathname.replace(/^\/remote-access\/api/, '');
    if (
      !REMOTE_AGENT_SCOPED_SYSTEM_PATHS.has(routePath) ||
      routePath === '/auth' ||
      routePath.endsWith('/auth') ||
      /^\/agents\/[^/]+(?:\/|$)/.test(routePath)
    ) {
      return path;
    }
    if (target.searchParams.has('employeeId')) {
      return path;
    }
    const context = useRemoteScopeStore.getState().activeContext;
    const resolvedEmployeeId =
      (context?.deviceId?.trim() === getRemoteDeviceId()?.trim() ? context?.resolvedEmployeeId?.trim() : null) ||
      getExplicitEmployeeIdFromLocation();
    if (!resolvedEmployeeId) {
      return path;
    }
    target.searchParams.set('employeeId', resolvedEmployeeId);
    return `${target.pathname}${target.search}${target.hash}`;
  } catch {
    return path;
  }
}

function hasRemoteAccessContext(): boolean {
  if (getScopedAglitReferenceId()) {
    return true;
  }
  if (typeof window === 'undefined') {
    return false;
  }
  return hasRemoteWorkspaceContext();
}

function isMobileRemoteEmbedContext(): boolean {
  return detectMobileEmbed() || hasMobileRemoteAuthMaterial();
}

function getCurrentRemoteDeviceId(): string | null {
  if (typeof window !== 'undefined') {
    const runtimeDeviceId = (window as Window & { __REMOTE_RUNTIME__?: { deviceId?: unknown } })
      .__REMOTE_RUNTIME__?.deviceId;
    if (typeof runtimeDeviceId === 'string' && runtimeDeviceId.trim().length > 0) {
      return runtimeDeviceId.trim();
    }
  }
  return useRemoteScopeStore.getState().deviceId?.trim() ||
    (typeof window !== 'undefined' ? extractRemoteDeviceRouteParams(window.location.pathname)?.deviceId : null) || null;
}

function dispatchRemoteSessionAuthRequired(source: string, reason: string): void {
  if (typeof window === 'undefined') {
    return;
  }
  window.dispatchEvent(
    new CustomEvent('remoteSessionAuthRequired', {
      detail: { source, reason },
    })
  );
}

function requestMobileRemoteSessionMaterial(
  expectedDeviceId = getCurrentRemoteDeviceId(),
  timeoutMs = 1200
): Promise<void> {
  if (!isMobileRemoteEmbedContext() || typeof window === 'undefined') {
    return Promise.resolve();
  }
  const rn = (window as Window & { ReactNativeWebView?: { postMessage?: (value: string) => void } })
    .ReactNativeWebView;
  if (typeof rn?.postMessage !== 'function') {
    return Promise.resolve();
  }
  return new Promise(resolve => {
    let settled = false;
    const finish = () => {
      if (settled) {
        return;
      }
      settled = true;
      window.removeEventListener('aglitMobileBridgeRuntimeUpdated', finish);
      window.clearTimeout(timeoutId);
      resolve();
    };
    const timeoutId = window.setTimeout(finish, timeoutMs);
    window.addEventListener('aglitMobileBridgeRuntimeUpdated', finish, { once: true });
    try {
      rn.postMessage?.(
        JSON.stringify({
          type: 'requestRemoteSessionMaterial',
          deviceId: expectedDeviceId,
        })
      );
    } catch {
      finish();
    }
  });
}

const getResolvedRemoteApiPrefix = (): string => {
  const runtime = getRemoteRuntime();
  const apiBasePath = runtime.apiBasePath?.trim().replace(/\/+$/, '');
  // Generated remote routes already use the canonical /remote-access/api prefix. Only replace
  // it with a runtime value that is itself an API namespace. A page base such as
  // /remote-access must never be allowed to turn an approval request into
  // /remote-access/tools/approval/... (which is a page route and returns 404).
  return apiBasePath && /\/api$/.test(apiBasePath) ? apiBasePath : REMOTE_API_PREFIX;
};

const rewriteRemotePathForRuntime = (path: string): string => {
  if (!path) {
    return path;
  }
  const normalized = path.startsWith('/') ? path : `/${path}`;
  if (normalized.startsWith(REMOTE_API_PREFIX)) {
    return `${getResolvedRemoteApiPrefix()}${normalized.slice(REMOTE_API_PREFIX.length)}`;
  }
  return normalized;
};

const normalizeRuntimeEmployeeId = (value: string | null | undefined): string | null => {
  const trimmed = typeof value === 'string' ? value.trim() : '';
  if (!trimmed) {
    return null;
  }
  return trimmed;
};

import {
  getApiBaseUrl,
  getDesktopLocalApiBaseUrl,
  clearPublicChatAuthSessionId,
  clearRemoteSessionId,
  clearRemoteSessionToken,
  getPublicChatSessionOwnerToken,
  getRemoteDeviceId,
  getRemoteSessionBinding,
  getRemoteSessionClientId,
  getRemoteSessionId,
  getRemoteSessionToken,
  getRemotePublicApiAuthHeaders,
  REMOTE_SESSION_CLIENT_ID_STORAGE_KEY,
  REMOTE_SESSION_BINDING_STORAGE_KEY,
  REMOTE_SESSION_CREDENTIALS_CHANGED_EVENT,
  REMOTE_SESSION_TOKEN_STORAGE_KEY,
  REMOTE_API_PREFIX,
  setPublicChatAuthSessionId,
  setPublicChatSessionOwnerToken,
  setRemoteSessionId,
  setRemoteSessionBinding,
  setRemoteSessionToken,
  setRemoteUserEmail,
} from '../config/api';
import { getRemoteRuntime, hasRemoteWorkspaceContext } from '../config/remote-runtime';
import { applyRemoteResolvedContextPayload } from '../stores/remoteResolvedContextStore';

import { browserAccountServerRequestCredentials } from '../config/browserAccountServer';
import { devFlipRetryableResponse, devFlipRetryDelay, isIdempotentRead, sleepForDevFlipRetry } from './dev-flip-retry';
type EncryptedPayloadEnvelope = publicApiClient.EncryptedPayloadEnvelope;
export type RuntimeEncryptedPayloadEnvelope = EncryptedPayloadEnvelope;

const runtimePublicApiClient = publicApiClient.createPublicApiClient({
  baseUrl:
    getPublicAppOrigin(),
  fetch: (input, init) => fetch(input, { ...init, credentials: browserAccountServerRequestCredentials() }),
  security: {
    verifyDeviceIdentity: verifyRemoteBootstrapIdentity,
    onAuthenticatedBootstrapCommitted: (bootstrap, clientEncryptionPublicKey) =>
      commitNativeRemoteBootstrap(bootstrap, clientEncryptionPublicKey, {
        deviceId: getRemoteDeviceId(), accountId: getRemoteUserEmail()?.trim().toLowerCase() ?? null,
      }),
    onAuthenticatedBootstrapPublished: (bootstrap, clientInstanceId) => {
      const deviceId = getRemoteDeviceId();
      // All verified bootstrap paths (including auth-gate checks) must advance
      // binding metadata with the credentials, not trigger another startup repair.
      if (
        deviceId && clientInstanceId && bootstrap.sessionId && bootstrap.sessionToken &&
        getRemoteSessionId() === bootstrap.sessionId &&
        getRemoteSessionToken() === bootstrap.sessionToken
      ) {
        setRemoteSessionBinding({
          version: 1, deviceId, clientInstanceId,
          sessionId: bootstrap.sessionId, sessionToken: bootstrap.sessionToken,
        });
        const clientEncryptionPublicKey = bootstrap.deviceIdentityProof?.transcript.clientEncryptionPublicKey;
        if (clientEncryptionPublicKey) {
          const account = getRemoteUserEmail()?.trim().toLowerCase() ?? null;
          const assertCurrent = captureRemoteScope();
          // Optional preview reuse must never hold the primary authentication lock.
          void import('./scoped-remote-connection-cache').then(({ rememberVerifiedBrowserConnection }) =>
            rememberVerifiedBrowserConnection(bootstrap, clientEncryptionPublicKey, {
              deviceId, account, clientInstanceId, assertCurrent,
            })
          ).catch(() => undefined);
        }
      }
    },
    setRemoteSessionToken,
    setRemoteSessionId,
    setRemoteUserEmail,
    setPublicChatAuthSessionId,
    setPublicChatSessionOwnerToken,
    clearRemoteSessionToken,
    clearRemoteSessionId,
    clearPublicChatAuthSessionId,
    applyRemoteResolvedContextPayload,
  },
});

const runtimePublicApiSecurity = runtimePublicApiClient.security;

const requireRuntimePublicApiSecurity = () => {
  if (!runtimePublicApiSecurity) {
    throw new Error('Runtime public API client security bindings are not initialized.');
  }
  return runtimePublicApiSecurity;
};

runtimePublicApiSecurity?.configureRuntimeSecurity({
  getAuthenticatedEmail: getRemoteUserEmail,
  getAuthenticationScopeKey: () =>
    JSON.stringify([
      getRemoteDeviceId()?.trim() ?? null,
      getRemoteUserEmail()?.trim().toLowerCase() ?? null,
      typeof window !== 'undefined'
        ? ((window as any).__AGLIT_NATIVE_SESSION_SCOPE__ ?? null)
        : null,
    ]),
  getEncryptionStorageKey: () => JSON.stringify([
    'verified-channel-v2', getRemoteUserEmail()?.trim().toLowerCase() ?? null,
    getRemoteDeviceId()?.trim() ?? getRemoteSessionClientId(),
  ]),
  getRemoteSessionClientId,
  getRemoteSessionToken,
  getDeviceId: getRemoteDeviceId,
  isRemoteUserChat: () => getRemoteRuntime().enabled === true,
});

const remoteSecurity = () => requireRuntimePublicApiSecurity();
const captureRemoteScope = (): (() => void) => {
  const scope = remoteSecurity().getAuthenticationScopeKey();
  return () => {
    if (remoteSecurity().getAuthenticationScopeKey() !== scope) {
      throw new DOMException('Remote request scope changed', 'AbortError');
    }
  };
};
const decryptInRemoteScope = async (assertCurrent: () => void, envelope: EncryptedPayloadEnvelope, key: string | null) => {
  assertCurrent();
  const payload = await remoteSecurity().decryptPayloadWithAesKeyBase64(envelope, key);
  assertCurrent();
  return payload;
};
const clearDerivedKeyCache = (): void => remoteSecurity().clearDerivedKeyCache();
const decryptPayloadWithAesKeyBase64 = (
  envelope: EncryptedPayloadEnvelope,
  aesKeyBase64?: string | null
) => remoteSecurity().decryptPayloadWithAesKeyBase64(envelope, aesKeyBase64);
const decryptPayload = (envelope: EncryptedPayloadEnvelope) =>
  remoteSecurity().decryptPayload(envelope);
const decryptBinary = (encryptedData: ArrayBuffer) => remoteSecurity().decryptBinary(encryptedData);
const encryptBinary = (data: ArrayBuffer) => remoteSecurity().encryptBinary(data);
const encryptPayload = (payload: unknown) => remoteSecurity().encryptPayload(payload);
// Below this size the phone's own encryption is quick and saves a round trip.
const SEALED_CONTENT_MIN_CHARS = 256 * 1024;
/** Ask the serving computer each time: it may have been updated since the last send. */
const computerOpensSealedContent = async (sessionId?: string, signal?: AbortSignal): Promise<boolean> => {
  const assertScope = captureRemoteScope();
  try {
    const session = await raceRequestAbort(makeRequest<publicApiClient.PublicApiSecurityBootstrapPayload>('remote', 'GET',
      appendQueryParamIfMissing('/auth/session', 'deviceId', getRemoteDeviceId() ?? ''), undefined,
      { remoteAuthProbe: true, cache: 'no-store', sessionId, signal: AbortSignal.timeout(8000) }), signal);
    return session?.sealedRequestContent === 1;
  } catch (error) {
    throwIfRequestAborted(signal);
    console.warn('[RuntimeAPI] Could not check large message support:', error);
    const { name, message, status } = error as { name?: string; message?: string; status?: number };
    // The caller repairs a rejected session, then asks again.
    if (status === 401) throw error;
    // Do not spend a minute encrypting for a computer that cannot be reached now.
    if (name === 'TimeoutError' || message?.startsWith('Fetch failed for ') ||
        (status !== undefined && (status >= 500 || status === 408 || status === 429))) {
      throw Object.assign(new Error(`The computer did not answer: ${message}`),
        { name: 'TimeoutError', code: 'large_message_check_failed' });
    }
    return false;
  } finally {
    assertScope();
  }
};
const encryptRequestPayload = async (payload: unknown, sessionId?: string | null, signal?: AbortSignal) => {
  if (!isNativeRemoteSessionContext()) return encryptPayload(payload);
  const json = JSON.stringify(payload ?? {});
  if (json.length < SEALED_CONTENT_MIN_CHARS ||
      !(await computerOpensSealedContent(sessionId ?? undefined, signal))) return encryptPayload(payload);
  return remoteSecurity().encryptPayloadWithSealedContent(json);
};
/** A slow phone or a silent computer is not a broken session, so do not repair it and start over.
 * A small message is never slow to encrypt: its request was lost, so let the caller send it again. */
const largeSendFailure = (error: unknown, payload: unknown): Error | null =>
  error instanceof Error && (error as { code?: unknown }).code === 'large_message_check_failed' ? error
  : error instanceof Error && error.message === 'Native encryption bridge timed out' &&
    JSON.stringify(payload ?? {}).length >= 64 * 1024
    ? Object.assign(new Error('This phone took too long to encrypt the message, so it was not sent. Try again, or send a smaller file.'),
        { code: 'native_encryption_timeout' })
    : null;
const getDerivedAesKeyBase64 = () => remoteSecurity().getDerivedAesKeyBase64();
const getEncryptionKeyInfo = () => remoteSecurity().getEncryptionKeyInfo();
const getSigningHeaders = (payload: unknown, proof: RemoteRequestProofContext) => remoteSecurity().getSigningHeaders(payload, proof);
const getStoredServerPublicKey = () => remoteSecurity().getStoredServerPublicKey();
const hasSigningKey = () => remoteSecurity().hasSigningKey();
const isE2EEncryptionReady = () => remoteSecurity().isE2EEncryptionReady();
const isEncryptedEnvelope = (payload: unknown) => remoteSecurity().isEncryptedEnvelope(payload);
const setServerEncryptionPublicKey = (serverPublicKeyBase64: string, verifiedIdentity = false) =>
  remoteSecurity().setServerEncryptionPublicKey(serverPublicKeyBase64, { verifiedIdentity });
const tryGetDerivedAesKeyBase64 = () => remoteSecurity().tryGetDerivedAesKeyBase64();
const importAndStoreSigningKeyPair = (
  userEmail: string,
  privateKeyBase64: string,
  publicKeyBase64: string,
  algorithm?: 'Ed25519' | 'RSA-SHA256'
) =>
  remoteSecurity().importAndStoreSigningKeyPair(
    userEmail,
    privateKeyBase64,
    publicKeyBase64,
    algorithm
  );
const signUrl = (url: string) => remoteSecurity().signUrl(url);
const urlNeedsSigning = (url: string) => remoteSecurity().urlNeedsSigning(url);

// ============================================================================
// Types
// ============================================================================

export type ChatContext = 'desktop' | 'remote';

export interface RuntimeAPIConfig {
  /** Explicit agent ID (overrides auto-detection) */
  employeeId?: string | null;
  /** Explicit session ID */
  sessionId?: string | null;
  /** Force a specific context (auto-detected if not provided) */
  context?: ChatContext;
}

interface InitSessionParamsBase {
  prepareVoice?: boolean;
  workingDirectory?: string;
  projectOncallId?: string;
  deviceOncall?: boolean;
  squadTeamId?: string;
  provider?: string;
  model?: string;
  forkSessionId?: string;
  context?: string;
  userInitiated?: boolean;
  remotelyInitiated?: boolean;
  focus?: boolean;
  autoApproveTools?: boolean;
  allowPublicAgentOverride?: boolean;
}

export type InitSessionParams = InitSessionParamsBase & {
  employeeId: string;
  deviceId?: string;
};

export interface InitSessionResponse {
  success: boolean;
  sessionId: string;
  employeeId?: string;
  workingDirectory?: string;
  created?: boolean;
  provider?: string;
  model?: string;
  agentVersion?: number;
  sessionOwnerToken?: string;
  error?: string;
}

export interface GetChatResponse {
  success?: boolean;
  chat?: Chat;
  conversation?: SessionConversation;
  messages?: any[];
  sessionId?: string;
  error?: string;
}

export interface GetChatOptions {
  compactHistory?: boolean;
  includeMessages?: boolean;
  includeToolExecutions?: boolean;
  includeFullToolData?: boolean;
  messageLimit?: number;
  messageOffset?: number;
  messageCursor?: string;
  historyHandoffId?: string;
  toolExecutionLimit?: number;
  toolExecutionOffset?: number;
  /** Team hand-off view: read this later hop through the reachable computer that held an earlier one. */
  handoffTarget?: { deviceId: string; employeeId: string; sessionId: string };
}

export interface StopChatResponse {
  success: boolean;
  error?: string;
}

export interface PendingToolApprovalResponse {
  success: boolean;
  error?: string;
  result?: {
    action?: 'approve' | 'reject';
    success?: boolean;
    alreadyResolved?: boolean;
    providerActive?: boolean;
    toolExecutionId?: string;
    toolName?: string;
    message?: string;
  };
}

export type RemoteSessionEncryptionStatus = {
  ready: boolean;
  e2eEnabled: boolean;
  aesKeyBase64: string | null;
  reason?: string;
};

export interface UpdateVoiceModeResponse {
  success: boolean;
  voiceMode?: boolean;
  error?: string;
}

export interface SendMessageAttachmentInput {
  name: string;
  mimeType: string;
  size: number;
  base64: string;
  appId?: string;
  appName?: string;
  windowId?: string;
  tabId?: string;
  tabName?: string;
  windowName?: string;
  appIcon?: string | null;
}

type RuntimeSendMessageRequestBody = Omit<ProviderStreamPublicInput, 'attachments'> & {
  query: string;
  message: string;
  attachments?: SendMessageAttachmentInput[];
};

export interface GetAgentChatConfigResponse {
  success?: boolean;
  employeeId?: string;
  chatConfig?: {
    activeSessionId?: string;
    welcomeMessage?: string;
    suggestedPrompts?: string[];
  };
}

export interface AuthCheckResponse {
  authenticated: boolean;
  requiresEmail?: boolean;
  authMode?: 'email';
  authenticatedEmail?: string;
  sessionId?: string;
  sessionOwnerSessionId?: string;
  sessionOwnerToken?: string;
  deviceId?: string;
  deviceName?: string;
  availableDevices?: Array<{
    deviceId: string;
    deviceName?: string;
  }>;
  error?: string;
}

export interface ChatSearchParams {
  query: string;
  employeeId: string;
  limit?: number;
  offset?: number;
}

export interface LiveStreamSnapshotQueryOptions {
  tail?: number;
  since?: number;
  includeSnapshots?: boolean;
}

const DEFAULT_LIVE_STREAM_EVENT_TAIL = 80;

type RuntimeRequestOptions = {
  remoteAuthProbe?: boolean;
  operationsFamily?: 'tasks';
  transport?: 'auto' | 'http';
  keepalive?: boolean;
  sessionId?: string;
  headers?: Record<string, string>;
  cache?: RequestCache;
  signal?: AbortSignal;
  skipRemoteContext?: boolean;
  skipRemoteEncryption?: boolean;
  remoteTunnelRetryLimit?: number;
  confirmUserWrite?: boolean;
  protectedChatRead?: { deviceId: string; sessionId: string; employeeId: string | null;
    /** A team hand-off read: the response is this chat on this computer, not the requested one. */
    handoffTarget?: { deviceId: string; employeeId: string; sessionId: string } };
};

type RuntimeBuildHeadersOptions = RuntimeRequestOptions & {
  remoteSessionTokenOverride?: string | null;
  waitForCredentials?: boolean;
};

type RuntimeRequestRetryState = {
  publicAuthRecoveryAttempted?: boolean;
  publicOwnerRecoveryAttempted?: boolean;
  remoteDecryptRecoveryAttempted?: boolean;
  remoteCredentialDriftRecoveryAttempted?: boolean;
  remoteTunnelRetryAttempt?: number;
  /** Dev only: re-sends during a dev backend flip (see api/dev-flip-retry.ts). */
  devFlipRetryAttempt?: number;
};

const DEFAULT_REMOTE_TUNNEL_RETRY_LIMIT = 2;
const REMOTE_TUNNEL_RETRY_DELAYS_MS = [1500, 4000, 8000, 12000];
const REMOTE_TUNNEL_DEVICE_COOLDOWN_MS = 4500;
const REMOTE_TUNNEL_DEVICE_COOLDOWN_MAX_MS = 15000;
const REMOTE_TRANSIENT_TUNNEL_STATUS_CODES = new Set([
  502, 503, 504, 520, 521, 522, 523, 524, 525, 526, 530,
]);
const remoteTunnelCooldownByDevice = new Map<string, { until: number; failures: number }>();
let publicCsrfRepairInflight: Promise<boolean> | null = null;

const repairPublicCsrfCookie = (): Promise<boolean> => {
  if (typeof window === 'undefined') {
    return Promise.resolve(false);
  }
  if (!publicCsrfRepairInflight) {
    publicCsrfRepairInflight = fetch(new URL('/api/users/me', getPublicAppOrigin()), {
      method: 'GET',
      credentials: browserAccountServerRequestCredentials(),
      cache: 'no-store',
      headers: { Accept: 'application/json', ...getRemotePublicApiAuthHeaders() },
    })
      .then(response => response.ok)
      .catch(() => false)
      .finally(() => {
        publicCsrfRepairInflight = null;
      });
  }
  return publicCsrfRepairInflight;
};

const withoutStaleCsrfHeader = (
  options: RuntimeRequestOptions | undefined
): RuntimeRequestOptions | undefined => {
  if (!options?.headers) {
    return options;
  }
  const headers = Object.fromEntries(
    Object.entries(options.headers).filter(([key]) => key.toLowerCase() !== 'x-aglit-csrf')
  );
  return { ...options, headers };
};

const getRemoteTunnelRetryLimit = (options?: RuntimeRequestOptions): number => {
  if (typeof options?.remoteTunnelRetryLimit !== 'number') {
    return DEFAULT_REMOTE_TUNNEL_RETRY_LIMIT;
  }
  if (!Number.isFinite(options.remoteTunnelRetryLimit)) {
    return DEFAULT_REMOTE_TUNNEL_RETRY_LIMIT;
  }
  return Math.max(
    0,
    Math.min(REMOTE_TUNNEL_RETRY_DELAYS_MS.length, options.remoteTunnelRetryLimit)
  );
};

const throwIfRequestAborted = (signal?: AbortSignal): void => {
  if (signal?.aborted) {
    if (signal.reason instanceof Error) {
      throw signal.reason;
    }
    throw new DOMException('The operation was aborted.', 'AbortError');
  }
};

/** Stop waiting when this caller aborts, without cancelling work other callers share. */
const raceRequestAbort = <T,>(promise: Promise<T>, signal?: AbortSignal): Promise<T> => {
  if (!signal) return promise;
  throwIfRequestAborted(signal);
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      try { throwIfRequestAborted(signal); } catch (error) { reject(error); }
    };
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      value => { signal.removeEventListener('abort', onAbort); resolve(value); },
      error => { signal.removeEventListener('abort', onAbort); reject(error); }
    );
  });
};

const sleepForRemoteTunnelRetry = async (delayMs: number, signal?: AbortSignal): Promise<void> => {
  throwIfRequestAborted(signal);
  await new Promise<void>((resolve, reject) => {
    const timeoutId = window.setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, delayMs);
    const onAbort = () => {
      window.clearTimeout(timeoutId);
      try {
        throwIfRequestAborted(signal);
      } catch (error) {
        reject(error);
      }
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
};

const getRemoteTunnelDeviceCooldownKey = (path: string, body?: unknown): string | null => {
  const values: string[] = [];
  try {
    const url = new URL(path, typeof window !== 'undefined' ? window.location.origin : undefined);
    const queryDeviceId = url.searchParams.get('deviceId');
    if (queryDeviceId) {
      values.push(queryDeviceId);
    }
  } catch {
    const query = path.split('?', 2)[1];
    if (query) {
      const params = new URLSearchParams(query);
      const queryDeviceId = params.get('deviceId');
      if (queryDeviceId) {
        values.push(queryDeviceId);
      }
    }
  }
  if (body && typeof body === 'object') {
    const bodyDeviceId = (body as Record<string, unknown>).deviceId;
    if (typeof bodyDeviceId === 'string') {
      values.push(bodyDeviceId);
    }
  }
  const deviceId = values.find(value => value.trim().length > 0)?.trim();
  return deviceId ? `device:${deviceId}` : null;
};

const waitForSharedRemoteTunnelCooldown = async (
  method: string,
  path: string,
  body: unknown,
  signal?: AbortSignal
): Promise<void> => {
  if (method === 'POST') {
    const route = getRetryRoutePath(path);
    if (route === '/chats/init' || route === '/chats/stream' ||
        /^\/chats\/[^/]+\/pending-message$/.test(route) ||
        /^\/tools\/approval\/[^/]+\/approve$/.test(route)) return;
  }
  const cooldownKey = getRemoteTunnelDeviceCooldownKey(path, body);
  if (!cooldownKey) {
    return;
  }
  const cooldown = remoteTunnelCooldownByDevice.get(cooldownKey);
  const now = Date.now();
  if (!cooldown || cooldown.until <= now) {
    return;
  }
  await sleepForRemoteTunnelRetry(cooldown.until - now, signal);
};

const noteRemoteTunnelFailureCooldown = (path: string, body: unknown): void => {
  const cooldownKey = getRemoteTunnelDeviceCooldownKey(path, body);
  if (!cooldownKey) {
    return;
  }
  const now = Date.now();
  const previous = remoteTunnelCooldownByDevice.get(cooldownKey);
  const failures = previous && previous.until > now ? previous.failures + 1 : 1;
  const delayMs = Math.min(
    REMOTE_TUNNEL_DEVICE_COOLDOWN_MAX_MS,
    REMOTE_TUNNEL_DEVICE_COOLDOWN_MS * failures
  );
  remoteTunnelCooldownByDevice.set(cooldownKey, { failures, until: now + delayMs });
};

const clearRemoteTunnelFailureCooldown = (path: string, body: unknown): void => {
  const cooldownKey = getRemoteTunnelDeviceCooldownKey(path, body);
  if (cooldownKey) {
    remoteTunnelCooldownByDevice.delete(cooldownKey);
  }
};

const getRemoteTunnelFailureText = (value: unknown): string => {
  if (typeof value === 'string') {
    return value;
  }
  if (!value || typeof value !== 'object') {
    return '';
  }
  const record = value as Record<string, unknown>;
  return [
    record.reason,
    record.code,
    record.error,
    record.message,
    record.title,
    record.hint,
    typeof record.error === 'object' && record.error
      ? (record.error as Record<string, unknown>).code
      : null,
    typeof record.error === 'object' && record.error
      ? (record.error as Record<string, unknown>).message
      : null,
  ]
    .filter(part => typeof part === 'string')
    .join(' ')
    .toLowerCase();
};

const getRetryRoutePath = (path: string): string => {
  const rawPath = typeof path === 'string' && path.trim() ? path.trim() : '/';
  let normalized = rawPath;
  try {
    const baseOrigin =
      typeof window !== 'undefined' && window.location?.origin
        ? window.location.origin
        : 'http://localhost';
    normalized = new URL(rawPath, baseOrigin).pathname || '/';
  } catch {
    normalized = rawPath.split('?')[0]?.split('#')[0] || '/';
  }
  if (!normalized.startsWith('/')) {
    normalized = `/${normalized}`;
  }
  return normalized.startsWith(REMOTE_API_PREFIX)
    ? normalized.slice(REMOTE_API_PREFIX.length) || '/'
    : normalized;
};

const isRetryableRemoteTunnelPath = (method: string, path: string): boolean => {
  const routePath = getRetryRoutePath(path);
  if (method === 'HEAD' || method === 'OPTIONS') {
    return false;
  }
  if (method === 'GET') {
    return true;
  }
  if (
    method === 'POST' &&
    (routePath === '/assets/read' ||
      routePath === '/chats/remote-desktop/webrtc/connect' ||
      routePath.endsWith('/remote-desktop/webrtc/sessions') ||
      routePath.endsWith('/remote-desktop/webrtc/ice') ||
      routePath === '/auth' ||
      routePath.endsWith('/auth'))
  ) {
    return true;
  }
  return routePath === '/chats/stream';
};

const isRemoteTunnelFailureText = (value: unknown): boolean => {
  const failureText = getRemoteTunnelFailureText(value);
  return (
    failureText.includes('tunnel_unreachable') ||
    failureText.includes('remote tunnel') ||
    failureText.includes('desktop agent') ||
    failureText.includes('selected desktop device') ||
    failureText.includes('offline or unreachable') ||
    failureText.includes('bad gateway') ||
    failureText.includes('gateway timeout') ||
    isCloudflareTunnelTransportText(failureText)
  );
};

const shouldRetryRemoteTunnelFailure = (
  context: ChatContext,
  method: string,
  path: string,
  response: Response,
  parsedBody: unknown,
  retryAttempt: number,
  retryLimit: number = REMOTE_TUNNEL_RETRY_DELAYS_MS.length
): boolean => {
  if (context !== 'remote') {
    return false;
  }
  if (!isRetryableRemoteTunnelPath(method, path)) {
    return false;
  }
  if (retryAttempt >= retryLimit) {
    return false;
  }
  if (REMOTE_TRANSIENT_TUNNEL_STATUS_CODES.has(response.status)) {
    return isRemoteTunnelFailureText(parsedBody);
  }
  return response.status === 403 && isRemoteTunnelFailureText(parsedBody);
};

const isTransientRemoteTunnelErrorValue = (error: unknown): boolean => {
  if (!error) {
    return false;
  }
  const record = typeof error === 'object' ? (error as Record<string, unknown>) : null;
  const status = typeof record?.status === 'number' ? record.status : null;
  const body = record?.body ?? record;
  if (isRemoteTunnelFailureText(body) || isRemoteTunnelFailureText(error)) {
    if (status === null || REMOTE_TRANSIENT_TUNNEL_STATUS_CODES.has(status) || status === 403) {
      return true;
    }
  }
  return false;
};

// ============================================================================
// Context Detection
// ============================================================================

const detectContext = (locationOverride?: {
  hostname?: string;
  pathname?: string;
}): ChatContext => {
  if (typeof window === 'undefined') {
    return 'desktop';
  }
  if(mobileNativeRuntimeBridge() || isPrivateNativeRuntimeView())return 'desktop';

  const runtimeLocation = locationOverride ?? window.location;
  const pathname = typeof runtimeLocation?.pathname === 'string' ? runtimeLocation.pathname : '';
  if (isLocalDesktopRoute(pathname)) return 'desktop';

  const runtime = getRemoteRuntime();
  if (runtime.enabled) {
    return 'remote';
  }

  // Canonical route scope can hydrate before the runtime/bootstrap flags.
  // Treat a fully scoped device route as remote during that window so typed runtime
  // endpoints never fall through to the browser's public `/api` namespace.
  const remoteScope = useRemoteScopeStore.getState();
  if (remoteScope.deviceId?.trim()) {
    return 'remote';
  }

  // In Electron, prefer desktop context unless we're explicitly on a remote-access route.
  // This prevents leaked remote globals from forcing desktop pages into remote mode.
  if (
    (window as any).electronAPI &&
    typeof (window as any).electronAPI === 'object' &&
    !pathname.startsWith('/remote-access/') &&
    !extractRemoteDeviceRouteParams(pathname)
  ) {
    return 'desktop';
  }

  if (extractRemoteDeviceRouteParams(pathname)) {
    return 'remote';
  }
  if (pathname === '/remote-access' || pathname.startsWith('/remote-access/')) {
    return 'remote';
  }

  // console.aglit.ai (and its console.aglit.app development equivalent) always serves
  // browser traffic through the protected remote-access proxy. The hosted home
  // route can render before a device/workspace scope hydrates, so hostname is
  // the only stable signal preventing chat mutations from falling through to
  // the public `/api` namespace (where POST /api/chats/init is not supported).
  const hostname = runtimeLocation?.hostname?.trim().toLowerCase() || '';
  if (isBrowserHostedAppHostname(hostname)) {
    return 'remote';
  }

  // Check for Electron IPC after remote path checks so embedded remote pages
  // in Electron are still treated as remote contexts.
  if ((window as any).electronAPI && typeof (window as any).electronAPI === 'object') {
    return 'desktop';
  }

  // Default to desktop for local development (Vite dev server without Electron)
  // Remote contexts must explicitly set window globals to enable remote API prefixing
  return 'desktop';
};

const shouldUseBrowserPublicApiNamespace = (): boolean => {
  if (typeof window === 'undefined') {
    return false;
  }

  if ((window as any).electronAPI && typeof (window as any).electronAPI === 'object') {
    return false;
  }

  if (window.location.origin.startsWith('file://')) {
    return false;
  }

  return true;
};

const shouldUseDesktopLocalApiBaseForBrowserRuntime = (context: ChatContext): boolean => {
  if (context !== 'desktop' || typeof window === 'undefined') {
    return false;
  }
  const desktopDirectUrl = (window as any).__AGLIT_DESKTOP_DIRECT_URL__;
  const hasExplicitDesktopDirectUrl =
    typeof desktopDirectUrl === 'string' && desktopDirectUrl.trim().length > 0;
  if (
    (window as any).electronAPI &&
    typeof (window as any).electronAPI === 'object' &&
    !hasExplicitDesktopDirectUrl
  ) {
    return false;
  }
  const hostname = window.location?.hostname?.trim().toLowerCase() || '';
  return (
    hasExplicitDesktopDirectUrl ||
    hostname === 'localhost' ||
    hostname === '127.0.0.1' ||
    hostname.endsWith('.localhost') ||
    hostname === 'aglit.test' ||
    hostname.endsWith('.aglit.test') ||
    hostname === 'aglit.app' ||
    hostname.endsWith('.aglit.app')
  );
};

const isDesktopBrowserToolExecutionPath = (path: string): boolean => {
  const rawPath = typeof path === 'string' && path.trim() ? path.trim() : '/';
  let normalizedPath = rawPath;
  try {
    const baseOrigin =
      typeof window !== 'undefined' && window.location?.origin
        ? window.location.origin
        : 'http://localhost';
    normalizedPath = new URL(rawPath, baseOrigin).pathname || '/';
  } catch {
    normalizedPath = rawPath.split('?')[0]?.split('#')[0] || '/';
  }
  if (!normalizedPath.startsWith('/')) {
    normalizedPath = `/${normalizedPath}`;
  }
  const routePath = normalizedPath.startsWith('/api/')
    ? normalizedPath.slice('/api'.length)
    : normalizedPath;
  return /^\/agents\/[^/]+(?:\/(?:v[^/]+|latest))?\/tools\/execute$/.test(routePath);
};

const getBaseUrlForContext = (context: ChatContext, path: string): string => {
  if (
    shouldUseDesktopLocalApiBaseForBrowserRuntime(context) &&
    !isDesktopBrowserToolExecutionPath(path)
  ) {
    return getDesktopLocalApiBaseUrl();
  }
  return getApiBaseUrl();
};

export const getExplicitEmployeeIdFromLocation = (): string | null => {
  if (typeof window === 'undefined') {
    return null;
  }
  const embeddedTarget = (window as any).__AGLIT_EMBEDDED_CHAT_TARGET__;
  const embeddedTargetEmployeeId =
    embeddedTarget && typeof embeddedTarget === 'object' && !Array.isArray(embeddedTarget)
      ? embeddedTarget.employeeId
      : null;
  if (typeof embeddedTargetEmployeeId === 'string' && embeddedTargetEmployeeId.trim().length > 0) {
    return normalizeRuntimeEmployeeId(embeddedTargetEmployeeId.trim());
  }

  const embeddedEmployeeId = (window as any).__AGLIT_EMBEDDED_EMPLOYEE_ID__;
  if (typeof embeddedEmployeeId === 'string' && embeddedEmployeeId.trim().length > 0) {
    return normalizeRuntimeEmployeeId(embeddedEmployeeId.trim());
  }

  const queryEmployeeId = new URLSearchParams(window.location.search).get('employeeId');
  if (typeof queryEmployeeId === 'string' && queryEmployeeId.trim().length > 0) {
    return normalizeRuntimeEmployeeId(queryEmployeeId.trim());
  }

  const meta = document.querySelector<HTMLMetaElement>('meta[name="aglit-remote-employee-id"]');
  const metaEmployeeId =
    typeof meta?.content === 'string' && meta.content.trim().length > 0
      ? meta.content.trim()
      : null;

  if (metaEmployeeId) {
    return normalizeRuntimeEmployeeId(metaEmployeeId);
  }

  return null;
};

// ============================================================================
// Request Helpers
// ============================================================================

/**
 * Prefix a path with the appropriate remote access API prefix based on context.
 * This handles URL construction internally without relying on window globals.
 */
const prefixPathForContext = (context: ChatContext, path: string): string => {
  if (context === 'desktop') {
    if (
      shouldUseDesktopLocalApiBaseForBrowserRuntime(context) &&
      !isDesktopBrowserToolExecutionPath(path)
    ) {
      return path;
    }
    if (shouldUseBrowserPublicApiNamespace()) {
      const normalizedPath = path.startsWith('/') ? path : `/${path}`;
      if (normalizedPath.startsWith('/api/')) {
        return normalizedPath;
      }
      return `/api${normalizedPath}`;
    }
    return path;
  }

  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  if (normalizedPath.startsWith('/remote-access/')) {
    return normalizedPath;
  }

  const prefix = getRemoteRuntime().apiBasePath ?? REMOTE_API_PREFIX;

  return `${prefix}${normalizedPath}`;
};

/**
 * Build a full URL for an API path based on context.
 * Uses the context to determine the correct prefix instead of relying on window globals.
 */
const buildUrlForContext = (
  context: ChatContext,
  path: string,
  options?: Pick<RuntimeRequestOptions, 'skipRemoteContext'>
): string => {
  const sessionScopedPath =
    context === 'remote' ? bindSessionRequestDevice(path, extractSessionIdFromPath(path)) : path;
  const runtimeAdjustedPath =
    context === 'remote' ? rewriteRemotePathForRuntime(sessionScopedPath) : sessionScopedPath;
  const agentScopedPath =
    context === 'remote' && !options?.skipRemoteContext
      ? withScopedRemoteAgentContext(runtimeAdjustedPath)
      : runtimeAdjustedPath;
  const scopedPath =
    context === 'remote' && !options?.skipRemoteContext
      ? withRemoteDeviceContext(agentScopedPath)
      : agentScopedPath;

  // Get base URL
  const baseUrl = getBaseUrlForContext(context, scopedPath).replace(/\/$/, '');

  if (scopedPath.startsWith('/remote-access/')) {
    if (context === 'remote' && /^https?:\/\//i.test(baseUrl)) {
      try {
        return `${new URL(baseUrl).origin}${scopedPath}`;
      } catch {
        // Fall through to the current page origin when the injected base is malformed.
      }
    }
    if (
      context === 'remote' &&
      typeof window !== 'undefined' &&
      typeof window.location?.origin === 'string' &&
      !window.location.origin.startsWith('file://')
    ) {
      return `${window.location.origin}${scopedPath}`;
    }
    return `${baseUrl}${scopedPath}`;
  }

  // Check if baseUrl already contains a remote access prefix
  // This happens when __API_BASE_URL__ is set with the full path (e.g., from proxy worker)
  const baseUrlHasRemotePrefix = baseUrl.includes(REMOTE_API_PREFIX);

  // If base URL already has the prefix, don't add it again
  if (baseUrlHasRemotePrefix) {
    const normalizedPath = scopedPath.startsWith('/') ? scopedPath : `/${scopedPath}`;
    return `${baseUrl}${normalizedPath}`;
  }

  const prefixedPath = prefixPathForContext(context, scopedPath);
  return `${baseUrl}${prefixedPath}`;
};

const parseResponsePayload = async (
  response: Response,
  remoteSessionAesKeyBase64?: string | null
): Promise<any> => {
  // The response belongs to the credential snapshot captured for this request.
  // A concurrent session repair must not make another session's key acceptable.
  const decryptRemoteEnvelope = (envelope: EncryptedPayloadEnvelope): Promise<any> =>
    decryptPayloadWithAesKeyBase64(envelope, remoteSessionAesKeyBase64);

  const contentType = response.headers.get('content-type') ?? '';
  const rawText = await response.text();
  const trimmedText = rawText.trim();
  const shouldParseJson =
    contentType.includes('application/json') ||
    trimmedText.startsWith('{') ||
    trimmedText.startsWith('[');

  if (!shouldParseJson) {
    return rawText;
  }

  if (!rawText || trimmedText.length === 0) {
    return null;
  }

  let parsed: any;
  try {
    parsed = JSON.parse(rawText);
  } catch (error) {
    if (contentType.includes('application/json')) {
      console.error('[RuntimeAPI] Failed to parse JSON response:', error, rawText);
      throw new Error('Invalid JSON response received from server');
    }
    return rawText;
  }

  if (isEncryptedEnvelope(parsed)) {
    try {
      const decrypted = await decryptRemoteEnvelope(parsed as EncryptedPayloadEnvelope);
      return decrypted;
    } catch (decryptError) {
      // Avoid scary decrypt warnings for auth error responses (401/403) — these are
      // expected during remote session repair when the server returns a plain or
      // differently-keyed error body for 'invalid_session' / 'no_encryption_key' etc.
      // The status + reason in the response will drive the repair/retry at the call site.
      if (response.status >= 400) {
        // Return the parsed (or raw) error body so callers see the 401 + requiresTwoFactor/reason
        // and can decide on repair without throwing a decrypt error.
        return parsed;
      }
      if (!remoteSessionRepairInflight) {
        console.warn('[RuntimeAPI] Failed to decrypt response:', decryptError);
      }
      const error = new Error('Failed to decrypt encrypted response');
      (error as any).code = 'encrypted_response_decrypt_failed';
      throw error;
    }
  }

  return parsed;
};

const normalizeRequestPath = (path: string): string => {
  if (!path) {
    return '';
  }
  try {
    if (path.startsWith('http://') || path.startsWith('https://')) {
      return new URL(path).pathname;
    }
  } catch {
    // Fall through to string split normalization.
  }
  return path.split('?')[0] ?? path;
};

const isEstablishedRemoteAuthPath = (path: string): boolean => {
  const pathname = normalizeRequestPath(path);
  return pathname === '/auth/session' ||
    /^\/remote-access\/(?:user\/|public\/)?api\/auth\/session$/.test(pathname);
};

const verifiedEstablishedAuthPayloadByResponse = new WeakMap<Response, publicApiClient.PublicApiSecurityBootstrapPayload>();

const extractSessionIdFromPath = (path: string): string | null => {
  if (!path) {
    return null;
  }
  try {
    const query =
      path.startsWith('http://') || path.startsWith('https://')
        ? new URL(path).searchParams
        : new URLSearchParams(path.includes('?') ? path.slice(path.indexOf('?') + 1) : '');
    const raw = query.get('sessionId');
    if (typeof raw === 'string') {
      const trimmed = raw.trim();
      if (trimmed.length > 0) {
        return trimmed;
      }
    }

    const normalizedPath = normalizeRequestPath(path);
    const pathMatches = [normalizedPath.match(/\/chats\/([^/?#]+)(?:\/|$)/)];
    for (const pathMatch of pathMatches) {
      if (!pathMatch?.[1]) {
        continue;
      }
      const decoded = decodeURIComponent(pathMatch[1]).trim();
      if (decoded.length > 0) {
        return decoded;
      }
    }
    return extractSessionIdFromSessionAssetPath(normalizedPath);
  } catch {
    return null;
  }
};

const isPublicAuthPath = (path: string): boolean => {
  const normalizedPath = normalizeRequestPath(path);
  return (
    normalizedPath === '/auth' ||
    normalizedPath === `${REMOTE_API_PREFIX}/auth`
  );
};

const appendQueryParamIfMissing = (path: string, key: string, value: string): string => {
  try {
    const parsed = new URL(
      path,
      typeof window !== 'undefined' ? window.location.origin : undefined
    );
    if (!parsed.searchParams.has(key)) {
      parsed.searchParams.set(key, value);
    }
    if (/^https?:\/\//i.test(path)) {
      return parsed.toString();
    }
    return `${parsed.pathname}${parsed.search}`;
  } catch {
    const [pathname = path, rawSearch = ''] = path.split('?');
    const params = new URLSearchParams(rawSearch);
    if (!params.has(key)) {
      params.set(key, value);
    }
    const search = params.toString();
    return search ? `${pathname}?${search}` : pathname;
  }
};

const appendDeviceIdIfProvided = (path: string, deviceId: string | null | undefined): string => {
  const trimmed = typeof deviceId === 'string' ? deviceId.trim() : '';
  return trimmed ? withRemoteDeviceContext(path, { deviceId: trimmed }) : path;
};

const PUBLIC_AUTH_CACHE_TTL_MS = 10_000;
// An established remote session is proven again by every request it signs; callers that
// only need to know it is live share one check instead of each paying a device round trip.
const ESTABLISHED_AUTH_CACHE_TTL_MS = 30_000;

const publicAuthCheckCache = new Map<string, { expiresAt: number; response: AuthCheckResponse }>();
const publicAuthCheckInflight = new Map<string, Promise<AuthCheckResponse>>();

const getPublicAuthCacheKey = (path: string): string => {
  try {
    const parsed = new URL(
      path,
      typeof window !== 'undefined' ? window.location.origin : undefined
    );
    return `${parsed.pathname}?${parsed.searchParams.toString()}`;
  } catch {
    return path;
  }
};

const extractSessionIdFromRequestBody = (body: unknown): string | null => {
  if (!body || typeof body !== 'object') {
    return null;
  }
  const record = body as Record<string, unknown>;
  const directCandidates = [
    record.sessionId,
    (record.context as Record<string, unknown> | undefined)?.sessionId,
    (record.params as Record<string, unknown> | undefined)?.sessionId,
    (
      (record.params as Record<string, unknown> | undefined)?.context as
        | Record<string, unknown>
        | undefined
    )?.sessionId,
    (
      (record.params as Record<string, unknown> | undefined)?.arguments as
        | Record<string, unknown>
        | undefined
    )?.sessionId,
    (
      (
        (record.params as Record<string, unknown> | undefined)?.arguments as
          | Record<string, unknown>
          | undefined
      )?.executionContext as Record<string, unknown> | undefined
    )?.sessionId,
  ];
  for (const candidate of directCandidates) {
    if (typeof candidate === 'string' && candidate.trim().length > 0) {
      return candidate.trim();
    }
  }
  return null;
};

const extractEmployeeIdFromRequestBody = (body: unknown): string | null => {
  if (!body || typeof body !== 'object') {
    return null;
  }
  const record = body as Record<string, unknown>;
  return (
    normalizeRuntimeEmployeeId(record.employeeId as string | null | undefined) ??
    normalizeRuntimeEmployeeId(
      (record.context as { employeeId?: string | null | undefined } | undefined)?.employeeId
    ) ??
    normalizeRuntimeEmployeeId(
      (
        (record.params as { context?: { employeeId?: string | null | undefined } } | undefined)
          ?.context as { employeeId?: string | null | undefined } | undefined
      )?.employeeId
    )
  );
};

const ensurePublicSessionOwnerToken = async (sessionId: string | null): Promise<boolean> => {
  const normalizedSessionId =
    typeof sessionId === 'string' && sessionId.trim().length > 0 ? sessionId.trim() : null;
  if (!normalizedSessionId) {
    return false;
  }

  const existingOwnerToken = getPublicChatSessionOwnerToken(normalizedSessionId);
  if (existingOwnerToken) {
    return true;
  }

  try {
    const runtimeApi = getRuntimeAPI();
    const authResponse = await runtimeApi.checkAuth(normalizedSessionId);
    const recoveredOwnerToken = getPublicChatSessionOwnerToken(normalizedSessionId);
    return Boolean(
      authResponse.sessionOwnerSessionId === normalizedSessionId &&
      authResponse.sessionOwnerToken &&
      recoveredOwnerToken
    );
  } catch (error) {
    console.warn('[RuntimeAPI] Failed to recover public session owner token:', {
      sessionId: normalizedSessionId,
      error,
    });
    return false;
  }
};

const isRuntimeRemoteSessionSetupRequiredReason = (reason: string | null): boolean => {
  return (
    reason === 'missing_session' ||
    (typeof reason === 'string' && publicApiClient.isRemoteSessionSetupRequiredReason(reason))
  );
};

let remoteSessionRepairInflight: Promise<boolean> | null = null;
let remoteSessionRepairInflightBindingKey: string | null = null;
let remoteSessionFreshBindingInflight: Promise<boolean> | null = null;
// One cooldown per device binding. A single shared slot let each device's failure
// overwrite the others' cooldowns, so a Console with several unreachable devices
// re-requested /auth for them continuously.
const remoteSessionRepairFailures = new Map<string, {
  reason?: string | null;
  retryAfter: number;
}>();

const getRepairBindingKey = () =>
  JSON.stringify([
    getRemoteUserEmail()?.trim().toLowerCase(),
    getRemoteDeviceId(),
    getRemoteSessionClientId(),
    (window as any).__AGLIT_NATIVE_SESSION_SCOPE__ ?? null,
  ]);

const REMOTE_SESSION_REPAIR_FAILURE_COOLDOWN_MS = 15_000;
const REMOTE_SESSION_CHALLENGE_REPAIR_COOLDOWN_MS = 5 * 60_000;
// An unpaired computer refuses every bootstrap until someone pairs it; pairing commits new
// credentials, which clears this cooldown at once.
const REMOTE_SESSION_PAIRING_REPAIR_COOLDOWN_MS = 10 * 60_000;

/** The selected computer must be paired first: say so instead of reporting an encryption failure. */
function pairingRequiredRepairError(): Error | null {
  const failure = remoteSessionRepairFailures.get(getRepairBindingKey());
  if (failure?.reason !== 'enrollment_pairing_required' || failure.retryAfter <= Date.now()) return null;
  return Object.assign(new Error('Pair this computer using its local code.'), {
    status: 401,
    code: 'device_pairing_required',
    body: { reason: 'enrollment_pairing_required' },
  });
}

if (typeof window !== 'undefined') {
  const onRemoteCredentialsChanged = (event: Event) => {
    const changedKey = event instanceof CustomEvent ? event.detail?.key : null;
    // New credentials end the cooldown for the binding they belong to only.
    if (changedKey === REMOTE_SESSION_TOKEN_STORAGE_KEY) {
      clearDerivedKeyCache();
      remoteSessionRepairFailures.delete(getRepairBindingKey());
    }
    if (
      changedKey === REMOTE_SESSION_CLIENT_ID_STORAGE_KEY ||
      changedKey === REMOTE_SESSION_BINDING_STORAGE_KEY
    ) {
      remoteSessionRepairFailures.delete(getRepairBindingKey());
    }
  };
  window.addEventListener(REMOTE_SESSION_CREDENTIALS_CHANGED_EVENT, onRemoteCredentialsChanged);
  import.meta.hot?.dispose(() => {
    window.removeEventListener(REMOTE_SESSION_CREDENTIALS_CHANGED_EVENT, onRemoteCredentialsChanged);
  });
}

const fingerprintStringForLog = async (value: unknown): Promise<string | null> => {
  const normalized = typeof value === 'string' ? value.trim() : '';
  if (!normalized || typeof crypto === 'undefined' || !crypto.subtle) {
    return null;
  }
  try {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(normalized));
    return Array.from(new Uint8Array(digest))
      .slice(0, 6)
      .map(byte => byte.toString(16).padStart(2, '0'))
      .join('');
  } catch {
    return null;
  }
};

const collectRemoteCryptoLogContext = async (): Promise<Record<string, unknown>> => {
  const [keyInfo, serverPublicKey, aesKeyBase64] = await Promise.all([
    getEncryptionKeyInfo().catch(() => null),
    getStoredServerPublicKey().catch(() => null),
    tryGetDerivedAesKeyBase64().catch(() => null),
  ]);
  return {
    remoteSessionId: getRemoteSessionId() ?? null,
    hasRemoteSessionToken: Boolean(getRemoteSessionToken()),
    clientInstanceId: getRemoteSessionClientId(),
    deviceId: getRemoteDeviceId(),
    hasEncryptionKeyInfo: Boolean(keyInfo),
    hasServerKey: keyInfo?.hasServerKey === true,
    clientEncryptionKeyFingerprint: await fingerprintStringForLog(keyInfo?.publicKeyBase64),
    serverEncryptionKeyFingerprint: await fingerprintStringForLog(serverPublicKey),
    derivedAesKeyFingerprint: await fingerprintStringForLog(aesKeyBase64),
  };
};

const readRemoteAuthPayload = async (response: Response): Promise<Record<string, any> | null> => {
  const rawText = await response.text().catch(() => '');
  if (!rawText.trim()) {
    return null;
  }
  try {
    const parsed = JSON.parse(rawText);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch (error) {
    console.warn('[RuntimeAPI] Failed to parse remote auth repair response:', error);
    return null;
  }
};

interface RemoteSessionBindingContext {
  deviceId: string;
  clientInstanceId: string;
}

const getRemoteSessionBindingContext = (): RemoteSessionBindingContext | null => {
  const deviceId = getRemoteDeviceId();
  const clientInstanceId = getRemoteSessionClientId();
  return deviceId && clientInstanceId ? { deviceId, clientInstanceId } : null;
};

const hasCurrentRemoteSessionBinding = (): boolean => {
  const context = getRemoteSessionBindingContext();
  const binding = getRemoteSessionBinding();
  return Boolean(
    context &&
    binding &&
    binding.deviceId === context.deviceId &&
    binding.clientInstanceId === context.clientInstanceId &&
    binding.sessionId === getRemoteSessionId() &&
    binding.sessionToken === getRemoteSessionToken()
  );
};

const runWithRemoteSessionRepairLock = async <T>(
  bindingKey: string,
  operation: () => Promise<T>
): Promise<T> => {
  const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined;
  if (!locks) {
    return operation();
  }
  return locks.request(
    `aglit:remote-session-repair:${bindingKey}`,
    { mode: 'exclusive' },
    operation
  );
};

const repairRemoteSessionAuth = async (
  context: ChatContext,
  reason: string,
  sourcePath: string,
  fromNative = false
): Promise<boolean> => {
  if (context !== 'remote' || typeof window === 'undefined') {
    return false;
  }

  const account = getRemoteUserEmail()?.trim().toLowerCase();
  if (isMobileRemoteEmbedContext() && !fromNative) {
    const deviceId = getRemoteDeviceId();
    const clientId = getRemoteSessionClientId();
    const rejectedToken = getRemoteSessionToken();
    await requestMobileRemoteSessionMaterial(deviceId);
    if (account !== getRemoteUserEmail()?.trim().toLowerCase() ||
        deviceId !== getRemoteDeviceId() || clientId !== getRemoteSessionClientId()) {
      return false;
    }
    clearDerivedKeyCache();
    const restoredToken = getRemoteSessionToken();
    const requiresKeyRepair =
      reason === 'client_key_mismatch' ||
      reason === 'e2e_decrypt_failed' ||
      reason === 'no_encryption_key';
    const requiresNewSession =
      reason === 'missing_session' ||
      reason === 'invalid_session' ||
      reason === 'expired' ||
      reason === 'revoked';
    // Native may reinject the same cached token while handling the material
    // request. Only a replacement can recover a rejected session; otherwise
    // continue through the scoped, signed bootstrap below.
    if (!requiresKeyRepair &&
      (!requiresNewSession || (restoredToken && restoredToken !== rejectedToken))) {
      return Boolean(restoredToken);
    }
  }

  const deviceId = getRemoteDeviceId();
  if (!deviceId) {
    // The bootstrap is bound to one computer and cannot be committed without it. Sent
    // unnamed, the account server picks the last computer used, which may not be the one
    // this page shows. Wait until the page has resolved its computer.
    console.debug('[RuntimeAPI] Remote session auth repair skipped: no computer selected', {
      reason,
      path: sourcePath,
    });
    return false;
  }
  const clientInstanceId = getRemoteSessionClientId();
  const repairBindingKey = getRepairBindingKey();
  const credentialSnapshot = `${getRemoteSessionId() ?? ''}\u0000${getRemoteSessionToken() ?? ''}`;
  const repairFailure = remoteSessionRepairFailures.get(repairBindingKey);
  if (repairFailure && repairFailure.retryAfter > Date.now()) {
    return false;
  }
  if (repairFailure) remoteSessionRepairFailures.delete(repairBindingKey);

  if (remoteSessionRepairInflight && remoteSessionRepairInflightBindingKey === repairBindingKey) {
    return remoteSessionRepairInflight;
  }

  const inflight = runWithRemoteSessionRepairLock(repairBindingKey, async () => {
    if (getRepairBindingKey() !== repairBindingKey) return false;
    // A verified bootstrap may finish while this request waits for the lock.
    // Startup only needs a current binding; a server-rejected session still repairs.
    if (reason === 'startup_fresh_binding' && hasCurrentRemoteSessionBinding()) return true;
    const currentCredentialSnapshot = `${getRemoteSessionId() ?? ''}\u0000${getRemoteSessionToken() ?? ''}`;
    if (currentCredentialSnapshot !== credentialSnapshot && hasCurrentRemoteSessionBinding()) {
      clearDerivedKeyCache();
      await tryGetDerivedAesKeyBase64().catch(() => null);
      return true;
    }

    const runtimeSessionId = extractSessionIdFromPath(sourcePath);
    let authFailureReason: string | null = null;

    console.debug('[RuntimeAPI] Repairing remote session auth binding', {
      reason,
      path: sourcePath,
      hasDeviceId: Boolean(deviceId),
      before: await collectRemoteCryptoLogContext(),
    });

    let authPath = `${getResolvedRemoteApiPrefix()}/auth`;
    if (deviceId) {
      authPath = appendQueryParamIfMissing(authPath, 'deviceId', deviceId);
      // Session repair consumes the selected device's credentials, not its picker.
      authPath = appendQueryParamIfMissing(authPath, 'lightweight', '1');
    }

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      ...getRemotePublicApiAuthHeaders(),
      'X-Aglit-Client-Instance': clientInstanceId,
      'X-Aglit-Remote-Session': '',
      'X-Requested-With': 'XMLHttpRequest',
    };
    if (runtimeSessionId) {
      // Keep auth repair on the same supervisor generation as the protected
      // request so a retry during the swap grace uses credentials the serving
      // runtime can validate.
      headers['X-Aglit-Runtime-Session-Id'] = runtimeSessionId;
    }
    if (deviceId) {
      headers['X-Aglit-Device-Label'] = remoteSignInDeviceLabelHeaders()['X-Aglit-Device-Label'] ?? `remote-device:${deviceId}`;
    }

    const result = await requireRuntimePublicApiSecurity().authenticateAndCommitBootstrap({
      clientInstanceId,
      logPrefix: '[RuntimeAPI]',
      externalSigningPublicKey: isMobileRemoteEmbedContext()
        ? (window as any).__AGLIT_RESTORED_SIGNING_KEYS__?.publicKeyBase64
        : null,
      externalSigningKeyAlgorithm: isMobileRemoteEmbedContext()
        ? (window as any).__AGLIT_RESTORED_SIGNING_KEYS__?.algorithm
        : null,
      request: async (authBody, { requestNonce }) => {
        const response = await fetch(buildUrlForContext(context, authPath), {
          method: 'POST',
          credentials: browserAccountServerRequestCredentials(),
          // Repair is shared across callers, but its network read must not outlive
          // the bounded outer auth check or hold the cross-tab repair lock forever.
          signal: AbortSignal.timeout(15_000),
          headers: {
            ...headers,
            'X-Aglit-Bootstrap-Version': '2',
            'X-Aglit-Bootstrap-Nonce': requestNonce,
          },
          body: JSON.stringify({
            ...authBody,
            ...(deviceId ? { deviceId } : {}),
          }),
        });
        const payload = await readRemoteAuthPayload(response);
        if (!response.ok || payload?.requiresTwoFactor === true || authBody.enrollment) {
          logRemoteAuthDiagnostic('grant_restore_result', {
            reason: payload?.authenticated === true ? 'authenticated' : payload?.reason,
            status: response.status, hadGrant: Boolean(authBody.enrollment),
            hadSession: Boolean(getRemoteSessionToken()), hasChallenge: Boolean(payload?.challenge),
            native: isMobileRemoteEmbedContext(),
          });
        }
        if (payload?.requiresTwoFactor === true && payload?.reason === 'challenge_required') {
          authFailureReason = 'challenge_required';
          return null;
        }
        if (!response.ok) {
          authFailureReason =
            payload?.reason ?? payload?.error ?? payload?.message ?? `http_${response.status}`;
          console.warn('[RuntimeAPI] Remote session auth repair failed', {
            status: response.status,
            authenticated: payload?.authenticated,
            reason: payload?.reason ?? payload?.error ?? payload?.message ?? null,
          });
          return null;
        }
        return payload;
      },
    });

    if (getRepairBindingKey() !== repairBindingKey) return false;
    const repaired = Boolean(result?.bootstrap?.sessionId && result?.bootstrap?.sessionToken);
    const liveCredentialSnapshot = `${getRemoteSessionId() ?? ''}\u0000${getRemoteSessionToken() ?? ''}`;
    // An ordinary verification may have completed while this older request was
    // awaiting a challenge. Keep the verified replacement instead of reopening 2FA.
    if (!repaired && liveCredentialSnapshot !== credentialSnapshot && hasCurrentRemoteSessionBinding()) {
      return true;
    }
    if (repaired) {
      const committedSessionId = result?.bootstrap?.sessionId ?? null;
      const committedSessionToken = result?.bootstrap?.sessionToken ?? null;
      if (deviceId && committedSessionId && committedSessionToken) {
        setRemoteSessionBinding({
          version: 1,
          deviceId,
          clientInstanceId,
          sessionId: committedSessionId,
          sessionToken: committedSessionToken,
        });
      }
      remoteSessionRepairFailures.delete(repairBindingKey);
      clearDerivedKeyCache();
      // Pre-warm the derived AES key under the (possibly new) storage key so the
      // immediate retry picks up the freshly stored client+server key material
      // without an extra async derivation window that could race with headers.
      try {
        await tryGetDerivedAesKeyBase64();
      } catch {
        // Non-fatal; the retry path will derive on demand.
      }
      console.debug('[RuntimeAPI] Remote session auth repair committed', {
        reason,
        path: sourcePath,
        repaired: true,
        bootstrapSessionId: result?.bootstrap?.sessionId ?? null,
        hasBootstrapToken: true,
        afterCommit: await collectRemoteCryptoLogContext(),
      });
    } else {
      remoteSessionRepairFailures.set(repairBindingKey, {
        reason: authFailureReason,
        retryAfter:
          Date.now() +
          (authFailureReason === 'challenge_required'
            ? REMOTE_SESSION_CHALLENGE_REPAIR_COOLDOWN_MS
            : authFailureReason === 'enrollment_pairing_required'
              ? REMOTE_SESSION_PAIRING_REPAIR_COOLDOWN_MS
              : REMOTE_SESSION_REPAIR_FAILURE_COOLDOWN_MS),
      });
      if (authFailureReason === 'challenge_required' && deviceId) {
        window.dispatchEvent(new CustomEvent('remoteSessionChallengeRequired', { detail: { deviceId } }));
      } else if (authFailureReason === 'public_session_expired' || authFailureReason === 'csrf_invalid' ||
                 authFailureReason === 'remote_session_forbidden') {
        dispatchRemoteSessionAuthRequired('runtime-api', authFailureReason);
      }
    }
    return repaired;
  })
    .catch(error => {
      remoteSessionRepairFailures.set(repairBindingKey, {
        retryAfter: Date.now() + REMOTE_SESSION_REPAIR_FAILURE_COOLDOWN_MS,
      });
      throw error;
    })
    .finally(() => {
      if (remoteSessionRepairInflight === inflight) {
        remoteSessionRepairInflight = null;
        remoteSessionRepairInflightBindingKey = null;
      }
    });
  remoteSessionRepairInflight = inflight;
  remoteSessionRepairInflightBindingKey = repairBindingKey;
  return inflight;
};

// Native audio uses the same coordinator as web requests. The shell only
// falls back to native authentication when this shared runtime is unavailable.
if (typeof window !== 'undefined' && isMobileRemoteEmbedContext()) {
  (window as any).__aglitRepairRemoteSession = async (deviceId: string, reason: string) => {
    if (!deviceId || deviceId !== getRemoteDeviceId()) return false;
    return repairRemoteSessionAuth('remote', reason, '/remote-access/api', true);
  };
}

const waitForStableRemoteSessionCredentials = async (
  context: ChatContext,
  path: string,
  phase: string
): Promise<void> => {
  if (context !== 'remote') {
    return;
  }

  const activeRepair = remoteSessionRepairInflight;
  if (activeRepair) {
    console.debug('[RuntimeAPI] Waiting for remote session repair before request', {
      phase,
      path,
      before: await collectRemoteCryptoLogContext(),
    });
    await activeRepair.catch(error => {
      console.warn('[RuntimeAPI] Remote session repair wait failed before request:', {
        phase,
        path,
        error,
      });
    });
  }

  await requireRuntimePublicApiSecurity().waitForCredentialUpdate();
};

const getRemoteSessionFreshBindingKey = (): string | null => {
  if (typeof window === 'undefined' || !hasRemoteAccessContext() || isMobileRemoteEmbedContext()) {
    return null;
  }
  const deviceId = getRemoteDeviceId();
  const clientInstanceId = getRemoteSessionClientId();
  if (!deviceId || !clientInstanceId) {
    return null;
  }
  return `${deviceId}:${clientInstanceId}`;
};

const ensureFreshRemoteSessionBindingForRequest = async (
  context: ChatContext,
  path: string
): Promise<void> => {
  if (context !== 'remote' || isPublicAuthPath(path)) {
    return;
  }

  // Bootstrap publishes credentials and binding together after verification.
  // Do not race that publication with a second startup authentication request.
  await requireRuntimePublicApiSecurity().waitForCredentialUpdate();
  const bindingKey = getRemoteSessionFreshBindingKey();
  if (!bindingKey || hasCurrentRemoteSessionBinding()) {
    return;
  }

  // Migrate credentials created before binding metadata existed without rotating the shared
  // token. A stale or wrong-scope credential is still rejected by the protected endpoint and
  // repaired through the normal 401 path.
  const bindingContext = getRemoteSessionBindingContext();
  const existingSessionId = getRemoteSessionId();
  const existingSessionToken = getRemoteSessionToken();
  if (bindingContext && !getRemoteSessionBinding() && existingSessionId && existingSessionToken) {
    setRemoteSessionBinding({
      version: 1,
      ...bindingContext,
      sessionId: existingSessionId,
      sessionToken: existingSessionToken,
    });
    return;
  }

  if (!remoteSessionFreshBindingInflight) {
    remoteSessionFreshBindingInflight = repairRemoteSessionAuth(
      context,
      'startup_fresh_binding',
      path
    )
      .then(repaired => {
        return repaired;
      })
      .catch(error => {
        console.warn('[RuntimeAPI] Fresh remote session binding failed before request:', {
          path,
          error,
        });
        return false;
      })
      .finally(() => {
        remoteSessionFreshBindingInflight = null;
      });
  }

  await remoteSessionFreshBindingInflight;
};

const ensureRemoteSigningKeyForSession = async (
  context: ChatContext,
  path: string
): Promise<void> => {
  if (context !== 'remote' || isPublicAuthPath(path) || !getRemoteSessionToken()) {
    return;
  }

  await requireRuntimePublicApiSecurity().waitForCredentialUpdate();
  if (isMobileRemoteEmbedContext()) {
    const expectedDeviceId = getCurrentRemoteDeviceId();
    // Document-start injection already supplies signing material on restored sessions.
    // Avoid a native round trip before every request when that device is ready.
    if (hasMobileRemoteAuthMaterial(expectedDeviceId)) {
      return;
    }
    await requestMobileRemoteSessionMaterial(expectedDeviceId);
    if (hasMobileRemoteAuthMaterial(expectedDeviceId)) {
      return;
    }
  }

  let signingKeyPresent = false;
  try {
    signingKeyPresent = await hasSigningKey();
  } catch (error) {
    console.warn('[RuntimeAPI] Failed to inspect remote signing key:', {
      path,
      error,
    });
    const inspectionError = new Error('Signing key inspection failed');
    (inspectionError as any).status = 503;
    (inspectionError as any).body = { reason: 'signing_key_inspection_failed' };
    throw inspectionError;
  }
  if (signingKeyPresent) {
    return;
  }

  // A credential commit may still be publishing the replacement binding.
  // Reject this request without discarding the current session or identity.
  console.warn('[RuntimeAPI] Remote request signing key unavailable', { path });
  const error = new Error('Signing key missing - please re-authenticate');
  (error as any).status = 401;
  (error as any).body = { reason: 'missing_signing_key' };
  throw error;
};

const buildHeaders = async (
  context: ChatContext,
  _path: string,
  _method: string, // Reserved for method-specific header logic
  body?: any,
  options?: RuntimeBuildHeadersOptions
): Promise<Record<string, string>> => {
  let headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  const isRemoteSessionContext = context === 'remote';
  if (isRemoteSessionContext && options?.waitForCredentials !== false) {
    await requireRuntimePublicApiSecurity().waitForCredentialUpdate();
  }

  if (isRemoteSessionContext) {
    const remoteAuthHeaders = getRemotePublicApiAuthHeaders();
    Object.assign(headers, remoteAuthHeaders);
  }

  if (context === 'remote') {
    const clientInstanceId = getRemoteSessionClientId();
    if (clientInstanceId) {
      headers['X-Aglit-Client-Instance'] = clientInstanceId;
    }
    const runtimeSessionId = options?.sessionId?.trim();
    if (runtimeSessionId) {
      headers['X-Aglit-Runtime-Session-Id'] = runtimeSessionId;
    }
  }

  let signingHeaders: Record<string, string> | null = null;

  if (isRemoteSessionContext && !isPublicAuthPath(_path)) {
    const sessionToken = options?.remoteSessionTokenOverride ?? getRemoteSessionToken();
    if (!sessionToken) {
      const pairingError = pairingRequiredRepairError();
      if (pairingError) throw pairingError;
      if (!options?.remoteAuthProbe) dispatchRemoteSessionAuthRequired('runtime-api', 'missing_session');
      const error = new Error('Remote session required - please re-authenticate');
      (error as any).status = 401;
      (error as any).body = { reason: 'missing_session' };
      throw error;
    }
    signingHeaders = await getSigningHeaders(body ?? {}, {
      method: _method, path: buildUrlForContext(context, _path, options),
      sessionToken,
    });
    if (!signingHeaders) throw new Error('Verified remote signing identity unavailable');
  }

  headers = buildRemoteSessionHeaders({
    headers,
    remoteSessionToken: isRemoteSessionContext
      ? (options?.remoteSessionTokenOverride ?? getRemoteSessionToken())
      : null,
    signingHeaders,
    payload: body,
  });

  if (options?.headers) {
    headers = {
      ...headers,
      ...options.headers,
    };
  }

  return headers;
};

const privateTerminalControlOperations = new Set([
  'createSetupTerminal', 'createSetupTerminalSystem',
  'bootstrapSetupDependencies', 'bootstrapSetupDependenciesSystem',
  'launchSetupProviderLogin', 'launchSetupProviderLoginSystem',
  'readSetupTerminalHistory', 'readSetupTerminalHistorySystem',
  'inputSetupTerminal', 'inputSetupTerminalSystem',
  'resizeSetupTerminal', 'resizeSetupTerminalSystem',
  'sendTerminalInputPublic', 'resizeTerminalSessionPublic',
]);

export const isPrivateTerminalControlRequest = (method: string, path: string): boolean => {
  if (!path.startsWith('/')) return false;
  const target = new URL(path, 'http://aglit.invalid');
  if (target.origin !== 'http://aglit.invalid' || target.hash) return false;
  const matched = matchPrivateTerminalRoute(method, target.pathname);
  return Boolean(matched && privateTerminalControlOperations.has(matched.operationId) &&
    RUNTIME_API_ROUTE_DEFS[matched.operationId].security.includes('localSdk'));
};

export const requestPrivateTerminalControl = async <T = unknown>(method: string, path: string, body?: unknown): Promise<T> => {
  const bridge = typeof window !== 'undefined' ? (window as any).electronAPI?.terminalControls : null;
  if (!bridge?.request) throw new Error('Authenticated terminal control bridge is unavailable');
  const result = await bridge.request({ method, path, ...(body === undefined ? {} : { body }) });
  if (result?.outcomeUnconfirmed === true) {
    const error = new Error('Terminal control completion is unconfirmed. Inspect the original resource before retrying.');
    Object.assign(error, { outcomeUnconfirmed: true, status: result.status });
    throw error;
  }
  if (!Number.isInteger(result?.status) || result.status < 200 || result.status > 599) throw new Error('Terminal control response unavailable');
  if (result.status < 200 || result.status >= 300) {
    const error = new Error(`Terminal control failed (HTTP ${result.status}): ${typeof result.data?.error === 'string' ? result.data.error : 'request denied'}`);
    Object.assign(error, { status: result.status });
    throw error;
  }
  return result.data as T;
};

async function readModelAdmissionFailure(response: Response): Promise<Error | undefined> {
  const payload = await response.json().catch(() => null);
  if (payload?.code !== 'MODEL_UNAVAILABLE' || typeof payload.error !== 'string' || !payload.error.trim()) return;
  return Object.assign(new Error(payload.error), {
    status: response.status, code: payload.code, reason: payload.reason, availableModels: payload.availableModels,
  });
}

// Installed phone runtimes report a disconnected account while their initial
// provider check is pending. Only retry a definitive pre-receipt rejection,
// once, with the same durable message ID. Never replay an ambiguous failure.
let phoneStopEpoch = 0;
const phoneRequest = async (method: string, path: string, body: any, signal?: AbortSignal) => {
  const request = () => privateNativeRuntimeResponse(method, path, body, { signal });
  if (method !== 'POST' || !body?.sessionId || !body?.queuedMessageId ||
      new URL(path, 'https://native-runtime.invalid').pathname.replace(/^\/(?:remote-access\/)?api\//, '/') !== buildRuntimeApiPath('providerStreamPublic', {})) {
    return request();
  }
  const device = mobileNativeRuntimeDeviceId();
  if (!device || body.employeeId !== mobileNativeRuntimeEmployeeId()) return request();
  const stop = phoneStopEpoch;
  const epoch = useRemoteScopeStore.getState().cacheEpoch;
  const bridge = mobileNativeRuntimeBridge();
  const account = useWebChatDockStore.getState().accountScopeKey;
  const current = () => stop === phoneStopEpoch && epoch === useRemoteScopeStore.getState().cacheEpoch &&
    account === useWebChatDockStore.getState().accountScopeKey && bridge === mobileNativeRuntimeBridge() &&
    device === mobileNativeRuntimeDeviceId() && body.employeeId === mobileNativeRuntimeEmployeeId() &&
    !nativeWorkspaceRequestScope() && !document.hidden;
  const response = await request();
  if (response.status !== 400 || !current()) return response;
  const failure = await response.clone().json().catch(() => null);
  if (failure?.error !== 'Connect your ChatGPT account first') return response;
  const deadline = Date.now() + 15000;
  for (const delay of [0, 400, 900, 1800, 3000, 4000, 4000]) {
    if (delay) await sleepForRemoteTunnelRetry(delay, signal);
    if (!current() || Date.now() >= deadline) break;
    const status = await privateNativeRuntimeResponse('GET', buildRuntimeApiPath('getOnDeviceComputer', {}), undefined, { signal });
    if (!status.ok) break;
    const computer = await status.json();
    if (!current() || Date.now() >= deadline || computer?.configured !== true) break;
    if (computer.provider_connected === true) return request();
  }
  return response;
};

const makeRequest = async <T>(
  context: ChatContext,
  method: string,
  path: string,
  body?: any,
  options?: RuntimeRequestOptions,
  retryState?: RuntimeRequestRetryState
): Promise<T> => {
  throwIfRequestAborted(options?.signal);
  invalidateChatReadsForWrite(method, path);
  const nativeScope = !isPublicAuthPath(path) ? nativeWorkspaceRequestScope(options?.signal) : null;
  if (nativeScope || (context === 'remote' && !isPublicAuthPath(path))) {
    path = bindSessionRequestDevice(path, options?.sessionId?.trim() ||
      extractSessionIdFromPath(path) || extractSessionIdFromRequestBody(body));
  }
  if (nativeScope) {
    // Recent chats reads stars across devices; retain the explicit owning device.
    const targetDeviceId = new URL(path, "http://native-workspace.invalid").searchParams.get("deviceId")
      || nativeScope.peer.deviceId;
    const response = await nativeWorkspaceResponse(targetDeviceId, method, path, body, { signal: nativeScope.signal });
    if (!response.ok) {
      const failure = await readModelAdmissionFailure(response);
      throw failure ?? Object.assign(Error('Selected native peer request failed (' + response.status + ')'),
        { status: response.status });
    }
    return response.status === 204 ? undefined as T : response.json() as Promise<T>;
  }
  const localDevice = context === 'remote' && !isPublicAuthPath(path)
    ? localDeviceRequestTarget(path, useRemoteScopeStore.getState().deviceId) : null;
  if (localDevice) {
    // This phone's own employee: same canonical request, answered on the device.
    const response = await localDeviceResponse(localDevice, method, path, body, { signal: options?.signal });
    if (!response.ok) {
      const failure = await response.json().catch(() => null);
      if (failure?.code === 'MODEL_UNAVAILABLE' && typeof failure.error === 'string' && failure.error.trim())
        throw Object.assign(new Error(failure.error), { status: response.status, code: failure.code, reason: failure.reason, availableModels: failure.availableModels });
      const detail = typeof failure?.error === 'string' && failure.error.length <= 1000 ? failure.error.trim() : '';
      throw Object.assign(new Error('Phone employee request failed (' + response.status + ')' + (detail ? ': ' + detail : '')), { status: response.status });
    }
    return response.status === 204 ? undefined as T : response.json() as Promise<T>;
  }
  if (mobileNativeRuntimeBridge()) {
    const response = await phoneRequest(method, path, body, options?.signal);
    if (!response.ok) {
      const failure = await response.json().catch(() => null);
      const detail = typeof failure?.error === 'string' && failure.error.length <= 1000 ? failure.error.trim() : '';
      // Identify the refused operation without exposing a path, session or payload.
      const route = new URL(path, 'https://native-runtime.invalid').pathname.replace(/^\/(?:remote-access\/)?api\//, '/');
      const operation = matchPrivateTerminalRoute(method.toUpperCase(), route)?.operationId;
      const label = operation ? 'Mini Computer · ' + operation : 'Mini Computer request';
      throw Object.assign(new Error(label + ' failed (' + response.status + ')' + (detail ? ': ' + detail : '')), { status: response.status });
    }
    return response.status === 204 ? undefined as T : response.json() as Promise<T>;
  }
  if(context==='desktop'&&isCustomerHostGuestView()){
    const account=useWebChatDockStore.getState().accountScopeKey,read=options?.protectedChatRead;
    const invalidation=read?warmChatReadInvalidation(account,read.deviceId,read.sessionId):null;
    try{
      const response=await customerHostResponse(method,path,body,{signal:options?.signal,protectedChatRead:Boolean(read)});
      if (!response.ok) {
        const failure = await readModelAdmissionFailure(response);
        throw failure ?? Object.assign(new Error('Mini computer request failed ('+response.status+')'),{status:response.status});
      }
      const data=response.status===204?undefined:await response.json();throwIfRequestAborted(options?.signal);
      if(read){const receipt=customerHostChatReceipt(response),conversation=data?.conversation as SessionConversation|undefined;
        if(receipt&&conversation)rememberNativeWarmChatRead(account,read.deviceId,conversation,receipt,()=>
          useWebChatDockStore.getState().accountScopeKey===account&&warmChatReadInvalidation(account,read.deviceId,read.sessionId)===invalidation);
        else revokeWarmChatRead(account,read.deviceId,read.sessionId);
      }
      return data as T;
    }catch(error){if(read&&shouldRevokeChatRead(error))revokeWarmChatRead(account,read.deviceId,read.sessionId);throw error;}
  }
  const assertRequestScope = context === 'remote' ? captureRemoteScope() : () => {};
  ({ method, path, body } = privateAssetRequest(method, path, body));
  if (path.split('?')[0].endsWith('/assets/read') && options?.skipRemoteEncryption) {
    throw new Error('Asset requests require encryption');
  }
  // In desktop context, use IPC if available
  if (
    context === 'desktop' &&
    options?.transport !== 'http' &&
    typeof window !== 'undefined' &&
    !shouldUseDesktopLocalApiBaseForBrowserRuntime(context)
  ) {
    const electronAPI = (window as any).electronAPI;
    if (isPrivateTerminalControlRequest(method, path)) {
      const result = await requestPrivateTerminalControl<T>(method, path, body);
      assertRequestScope();
      return result;
    }
    if (electronAPI?.invoke) {
      const account = useWebChatDockStore.getState().accountScopeKey;
      try {
        if (method === 'GET' && options?.protectedChatRead && electronAPI.nativeChatRead && nativeChatReadScope()) {
          const read = options.protectedChatRead;
          const generation = warmChatReadInvalidation(account, read.deviceId, read.sessionId);
          const envelope = await electronAPI.nativeChatRead.read({ path });
          throwIfRequestAborted(options.signal);
          const conversation = envelope?.data?.conversation as SessionConversation | undefined;
          if (conversation && envelope.receipt) {
            rememberNativeWarmChatRead(account, read.deviceId, conversation, envelope.receipt, () =>
              useWebChatDockStore.getState().accountScopeKey === account &&
              warmChatReadInvalidation(account, read.deviceId, read.sessionId) === generation
            );
          } else revokeWarmChatRead(account, read.deviceId, read.sessionId);
          return envelope.data as T;
        }
        return await electronAPI.invoke('api', {
          method,
          path,
          body,
        });
      } catch (ipcError) {
        if (options?.protectedChatRead) {
          const read = options.protectedChatRead;
          revokeWarmChatRead(account, read.deviceId, read.sessionId);
        }
        console.error(`[RuntimeAPI] IPC failed for ${method} ${path}:`, ipcError);
        throw ipcError;
      }
    }
  }

  if (context === 'remote' && !isPublicAuthPath(path) && typeof window !== 'undefined') {
    const target = new URL(path, window.location.origin);
    const deviceId = target.searchParams.get('deviceId');
    if (deviceId && deviceId !== getRemoteDeviceId() && globalThis.crypto?.subtle) {
      const { requestScopedRemoteJson } = await import('./scoped-remote-request');
      return requestScopedRemoteJson<T>({ deviceId }, path, method, body, {
        ...options,
        sessionId:
          options?.sessionId ||
          extractSessionIdFromPath(path) ||
          extractSessionIdFromRequestBody(body) ||
          undefined,
      });
    }
  }

  const isRemoteSessionContext = context === 'remote';
  // Bootstrap already owns recovery and will retry with the correct device binding.
  // The encrypted established-session probe must only inspect the saved credential.
  const remoteAuthProbe = options?.remoteAuthProbe === true && isRemoteSessionContext &&
    method === 'GET' && isEstablishedRemoteAuthPath(path);
  const publicAuthRecoveryAttempted = retryState?.publicAuthRecoveryAttempted === true;
  const publicOwnerRecoveryAttempted = retryState?.publicOwnerRecoveryAttempted === true;
  const remoteDecryptRecoveryAttempted = retryState?.remoteDecryptRecoveryAttempted === true;
  const remoteCredentialDriftRecoveryAttempted =
    retryState?.remoteCredentialDriftRecoveryAttempted === true;
  const remoteTunnelRetryAttempt = retryState?.remoteTunnelRetryAttempt ?? 0;
  const remoteTunnelRetryLimit = remoteAuthProbe ? 0 : getRemoteTunnelRetryLimit(options);
  const requestSessionId =
    options?.sessionId?.trim() ||
    extractSessionIdFromPath(path) ||
    extractSessionIdFromRequestBody(body);
  // Asset references keep their owner inside the encrypted body. The signed
  // envelope still needs the selected agent for the remote router to admit it.
  const requestEmployeeId = extractEmployeeIdFromRequestBody(body) ??
    (context === 'remote' && path.split('?')[0].endsWith('/assets/read')
      ? useRemoteScopeStore.getState().activeContext?.resolvedEmployeeId?.trim() || null
      : null);
  const shouldEncryptRemote =
    isRemoteSessionContext && !isPublicAuthPath(path) && options?.skipRemoteEncryption !== true;
  const isMutatingRequest = method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS';

  let payload: any = body;
  if (payload === null || payload === undefined) {
    // A bodiless DELETE stays bodiless: the tunnel can drop a DELETE body in transit,
    // which failed every stream close (encryption_required and a worker body-hash
    // mismatch). Its session signature still covers the method and path.
    payload = shouldEncryptRemote && isMutatingRequest && method.toUpperCase() !== 'DELETE' ? {} : undefined;
  }

  const originalPayload = payload;

  const willEncryptRemotePayload = shouldEncryptRemote && payload !== undefined;

  if (shouldEncryptRemote && !remoteAuthProbe) {
    await ensureFreshRemoteSessionBindingForRequest(context, path);
    await waitForStableRemoteSessionCredentials(context, path, 'before-protected-request');
  }

  if (willEncryptRemotePayload) {
    await waitForStableRemoteSessionCredentials(context, path, 'before-encrypt');
  }

  let remoteSessionTokenForEncryptedPayload: string | null = null;
  let remoteSessionAesKeyForEncryptedPayload: string | null = null;
  if (willEncryptRemotePayload) {
    try {
      let encryptionAttempt = 0;
      while (true) {
        encryptionAttempt += 1;
        await waitForStableRemoteSessionCredentials(
          context,
          path,
          `encrypt-attempt-${encryptionAttempt}`
        );
        const tokenBeforeEncrypt = getRemoteSessionToken();
        const encryptedPayload = await encryptRequestPayload(originalPayload, requestSessionId, options?.signal);
        const tokenAfterEncrypt = getRemoteSessionToken();
        if (
          encryptionAttempt < 3 &&
          (remoteSessionRepairInflight || tokenBeforeEncrypt !== tokenAfterEncrypt)
        ) {
          console.warn('[RuntimeAPI] Remote session changed during request encryption; retrying', {
            method,
            path,
            encryptionAttempt,
            hadTokenBefore: Boolean(tokenBeforeEncrypt),
            hadTokenAfter: Boolean(tokenAfterEncrypt),
            tokenChanged: tokenBeforeEncrypt !== tokenAfterEncrypt,
            repairInflight: Boolean(remoteSessionRepairInflight),
          });
          continue;
        }
        payload = encryptedPayload;
        remoteSessionTokenForEncryptedPayload = tokenAfterEncrypt;
        remoteSessionAesKeyForEncryptedPayload = await tryGetDerivedAesKeyBase64();
        break;
      }
      if (requestEmployeeId && payload && typeof payload === 'object' && !Array.isArray(payload)) {
        (payload as { employeeId?: string }).employeeId = requestEmployeeId;
      }
    } catch (encryptError) {
      assertRequestScope();
      throwIfRequestAborted(options?.signal);
      console.warn('[RuntimeAPI] Failed to encrypt request payload:', encryptError);
      const sendFailure = largeSendFailure(encryptError, originalPayload);
      if (sendFailure) throw sendFailure;
      if (!remoteDecryptRecoveryAttempted) {
        const repaired = await repairRemoteSessionAuth(context, 'no_encryption_key', path).catch(
          error => {
            console.warn(
              '[RuntimeAPI] Remote session repair after encryption failure failed:',
              error
            );
            return false;
          }
        );
        if (repaired) {
          assertRequestScope();
          return makeRequest<T>(context, method, path, body, options, {
            publicAuthRecoveryAttempted,
            publicOwnerRecoveryAttempted,
            remoteDecryptRecoveryAttempted: true,
            remoteCredentialDriftRecoveryAttempted,
          });
        }
      }
      // The scoped bootstrap owns any explicit device challenge.
      assertRequestScope();
      const pairingError = pairingRequiredRepairError();
      if (pairingError) throw pairingError;
      const error = new Error('Could not establish encryption with this computer. Try again.');
      (error as any).status = 401;
      (error as any).body = { reason: 'no_encryption_key' };
      throw error;
    }
  }

  await ensureRemoteSigningKeyForSession(context, path);

  const headers = await buildHeaders(context, path, method, payload, {
    ...options,
    sessionId: options?.sessionId?.trim() || requestSessionId || undefined,
    ...(remoteSessionTokenForEncryptedPayload
      ? { remoteSessionTokenOverride: remoteSessionTokenForEncryptedPayload }
      : {}),
    waitForCredentials: willEncryptRemotePayload ? false : undefined,
  });
  const requestRemoteSessionToken = isRemoteSessionContext
    ? (headers['X-Aglit-Remote-Session'] ?? headers['x-aglit-remote-session'] ?? null)
    : null;
  if (willEncryptRemotePayload) {
    await waitForStableRemoteSessionCredentials(context, path, 'before-fetch');
    const tokenBeforeFetch = getRemoteSessionToken();
    const aesKeyBeforeFetch = await tryGetDerivedAesKeyBase64();
    const credentialsDrifted =
      (remoteSessionTokenForEncryptedPayload &&
        tokenBeforeFetch &&
        remoteSessionTokenForEncryptedPayload !== tokenBeforeFetch) ||
      (remoteSessionAesKeyForEncryptedPayload &&
        aesKeyBeforeFetch &&
        remoteSessionAesKeyForEncryptedPayload !== aesKeyBeforeFetch);
    if (credentialsDrifted && !remoteCredentialDriftRecoveryAttempted) {
      console.warn('[RuntimeAPI] Remote session credentials changed before fetch; re-encrypting', {
        method,
        path,
        tokenChanged:
          Boolean(remoteSessionTokenForEncryptedPayload && tokenBeforeFetch) &&
          remoteSessionTokenForEncryptedPayload !== tokenBeforeFetch,
        aesKeyChanged:
          Boolean(remoteSessionAesKeyForEncryptedPayload && aesKeyBeforeFetch) &&
          remoteSessionAesKeyForEncryptedPayload !== aesKeyBeforeFetch,
      });
      assertRequestScope();
      return makeRequest<T>(context, method, path, body, options, {
        publicAuthRecoveryAttempted,
        publicOwnerRecoveryAttempted,
        remoteDecryptRecoveryAttempted,
        remoteCredentialDriftRecoveryAttempted: true,
      });
    }
  }
  const url = buildUrlForContext(context, path, options);
  // Public pairing/bootstrap creates the session and cannot depend on its AES key.
  const remoteSessionAesKeyBase64 = isRemoteSessionContext && !isPublicAuthPath(path)
    ? (remoteSessionAesKeyForEncryptedPayload ?? (await tryGetDerivedAesKeyBase64()))
    : null;

  if (isRemoteSessionContext && !remoteAuthProbe && !options?.confirmUserWrite) {
    await waitForSharedRemoteTunnelCooldown(method, path, body, options?.signal);
  }

  // The selected native/WebView transport owns its own authenticated channel.
  // A completed protected read may retain presentation history only while that
  // exact security scope, account, device and renderer generation remain current.
  const chatRead = context === 'remote' ? options?.protectedChatRead : undefined;
  const readAccount = chatRead ? getRemoteUserEmail()?.trim().toLowerCase() : null;
  const readScope = chatRead ? remoteSecurity().getAuthenticationScopeKey() : null;
  const readEpoch = useRemoteScopeStore.getState().cacheEpoch;
  const readGeneration = chatRead && readAccount
    ? warmChatReadInvalidation(`email:${readAccount}`, chatRead.deviceId, chatRead.sessionId)
    : null;
  let response: Response;
  assertRequestScope();
  try {
    response = await deviceFetch(url, {
      method,
      headers,
      body: payload !== undefined ? JSON.stringify(payload) : undefined,
      credentials: browserAccountServerRequestCredentials(),
      ...(options?.cache ? { cache: options.cache } : {}),
      ...(options?.keepalive ? { keepalive: true } : {}),
      ...(options?.signal ? { signal: options.signal } : {}),
    }, options?.operationsFamily);
  } catch (fetchError) {
    throwIfRequestAborted(options?.signal);
    // Dev only: a backend flip drops reads in flight. Re-run the request (re-signed).
    const devFlipAttempt = retryState?.devFlipRetryAttempt ?? 0;
    const devFlipDelay = isIdempotentRead(method) ? devFlipRetryDelay(devFlipAttempt) : null;
    if (devFlipDelay !== null) {
      await sleepForDevFlipRetry(devFlipDelay, options?.signal);
      assertRequestScope();
      return makeRequest<T>(context, method, path, body, options, { ...retryState, devFlipRetryAttempt: devFlipAttempt + 1 });
    }
    if (isRemoteSessionContext && method === 'POST' && getRetryRoutePath(path) === '/chats/init') {
      throw Object.defineProperty(
        new Error('Could not confirm whether the chat was created. Check Recent Chats before sending again.'),
        'cause',
        { value: fetchError, writable: true, configurable: true }
      );
    }
    const message = fetchError instanceof Error ? fetchError.message : String(fetchError);
    throw new Error(`Fetch failed for ${method} ${url}: ${message}`);
  }

  assertRequestScope();
  const desktopRetryDelay = desktopUpdateDelay(response);
  if (desktopRetryDelay !== null) {
    void response.body?.cancel().catch(() => undefined);
    throw desktopUpdateError(desktopRetryDelay);
  }
  if (devFlipRetryableResponse(method, response)) {
    const devFlipAttempt = retryState?.devFlipRetryAttempt ?? 0;
    const devFlipDelay = devFlipRetryDelay(devFlipAttempt);
    if (devFlipDelay !== null) {
      await response.body?.cancel().catch(() => undefined);
      await sleepForDevFlipRetry(devFlipDelay, options?.signal);
      assertRequestScope();
      return makeRequest<T>(context, method, path, body, options, { ...retryState, devFlipRetryAttempt: devFlipAttempt + 1 });
    }
  }
  const revokeRejectedChatRead = () => {
    if (chatRead && readAccount && [401, 403, 404, 410].includes(response.status)) {
      // A refused hand-off relay concerns the later hop, never the relaying chat.
      revokeWarmChatRead(`email:${readAccount}`, chatRead.handoffTarget?.deviceId ?? chatRead.deviceId,
        chatRead.handoffTarget?.sessionId ?? chatRead.sessionId);
    }
  };
  if (
    isRemoteSessionContext &&
    response.ok &&
    path.split('?')[0].endsWith('/assets/read') &&
    response.headers.get('x-aglit-encrypted') !== '1'
  ) {
    throw Object.assign(new Error('Unencrypted remote response refused'), { code: 'unencrypted_remote_response' });
  }

  if (
    response.status === 401 &&
    isRemoteSessionContext &&
    !remoteAuthProbe &&
    !remoteCredentialDriftRecoveryAttempted
  ) {
    const currentRemoteSessionToken = getRemoteSessionToken();
    if (
      requestRemoteSessionToken &&
      currentRemoteSessionToken &&
      requestRemoteSessionToken !== currentRemoteSessionToken
    ) {
      console.warn('[RuntimeAPI] Retrying stale request with current remote session credentials', {
        method,
        path,
      });
      await waitForStableRemoteSessionCredentials(context, path, 'stale-response-retry');
      assertRequestScope();
      return makeRequest<T>(context, method, path, body, options, {
        publicAuthRecoveryAttempted,
        publicOwnerRecoveryAttempted,
        remoteDecryptRecoveryAttempted,
        remoteCredentialDriftRecoveryAttempted: true,
        remoteTunnelRetryAttempt,
      });
    }
  }

  let parsedBody: any;
  try {
    parsedBody = isRemoteSessionContext && response.ok && method === 'GET' && isEstablishedRemoteAuthPath(path)
      ? (await decodeVerifiedEstablishedBootstrapResponse(response,
          headers['x-aglit-request-nonce'] ?? headers['X-Aglit-Request-Nonce'] ?? '',
          remoteSessionAesKeyBase64 ?? '')).payload
      : isRemoteSessionContext && !isPublicAuthPath(path)
      ? await (await decodeRemoteHttpResponse(response, {
          requestNonce: headers['x-aglit-request-nonce'] ?? headers['X-Aglit-Request-Nonce'] ?? '',
          binaryRepresentation: 'json',
          isEnvelope: isEncryptedEnvelope,
          decrypt: envelope => decryptInRemoteScope(assertRequestScope, envelope, remoteSessionAesKeyBase64),
        })).json()
      : await parseResponsePayload(response, remoteSessionAesKeyBase64);
    assertRequestScope();
  } catch (parseError) {
    const parseErrorCode =
      parseError && typeof parseError === 'object' && 'code' in parseError
        ? (parseError as any).code
        : null;
    void publicAuthRecoveryAttempted;
    // Chat creation may have succeeded before we received an unreadable response.
    if (isRemoteSessionContext && method === 'POST' && getRetryRoutePath(path) === '/chats/init') {
      throw Object.defineProperty(
        new Error('Could not confirm whether the chat was created. Check Recent Chats before sending again.'),
        'cause',
        { value: parseError, writable: true, configurable: true }
      );
    }
    if (
      isRemoteSessionContext && !remoteAuthProbe &&
      (parseErrorCode === 'encrypted_response_decrypt_failed' ||
        canRepairRemoteChannelRead(method, parseError, remoteDecryptRecoveryAttempted)) &&
      typeof window !== 'undefined'
    ) {
      assertRequestScope();
      throwIfRequestAborted(options?.signal);
      if (!remoteDecryptRecoveryAttempted) {
        const repaired = await repairRemoteSessionAuth(context, 'e2e_decrypt_failed', path).catch(
          error => {
            console.warn('[RuntimeAPI] Remote session repair after decrypt failure failed:', error);
            return false;
          }
        );
        if (repaired) {
          console.warn('[RuntimeAPI] Retrying remote request after session auth repair', {
            method,
            path,
            sessionId: requestSessionId,
          });
          // Ensure the just-committed credentials (new derived AES from the repair bootstrap)
          // are stable in the security layer before the recursive retry attempts response decrypt.
          // This helps when the original call had no request payload (GETs like /agents /session-assets)
          // so the normal willEncryptRemotePayload waits were skipped, avoiding a race where the
          // retry uses a stale derived key and immediately hits ghash mismatch again.
          await waitForStableRemoteSessionCredentials(context, path, 'post-repair-retry');
          assertRequestScope();
          return makeRequest<T>(context, method, path, body, options, {
            publicAuthRecoveryAttempted,
            publicOwnerRecoveryAttempted,
            remoteDecryptRecoveryAttempted: true,
            remoteCredentialDriftRecoveryAttempted,
          });
        }
      }
      assertRequestScope();
      revokeRejectedChatRead();
      const pairingError = pairingRequiredRepairError();
      if (pairingError) throw pairingError;
      const authError = new Error('Could not read the encrypted response from this computer. Try again.');
      (authError as any).status = 401;
      (authError as any).body = { reason: 'e2e_decrypt_failed' };
      throw authError;
    }
    assertRequestScope();
    revokeRejectedChatRead();
    throw parseError;
  }

  if (response.ok) {
    if (isRemoteSessionContext) {
      clearRemoteTunnelFailureCooldown(path, body);
    }
  } else {
    const topLevelMessage = typeof parsedBody?.message === 'string' ? parsedBody.message : null;
    const topLevelError =
      typeof parsedBody?.error === 'string' && parsedBody.error.trim().length > 0
        ? parsedBody.error
        : null;
    let errorMessage =
      parsedBody?.error?.message ||
      topLevelMessage ||
      topLevelError ||
      (typeof parsedBody === 'string' ? parsedBody : null) ||
      `HTTP ${response.status} ${response.statusText}`;
    const reason =
      (typeof parsedBody?.reason === 'string' ? parsedBody.reason : null) ||
      (typeof parsedBody?.code === 'string' ? parsedBody.code : null) ||
      (typeof parsedBody?.error?.code === 'string' ? parsedBody.error.code : null);
    // Bootstrap owns its challenge and enrollment responses. Treating one
    // as a stale data-session error starts a second bootstrap and can
    // invalidate the route that needs to display the original challenge.
    const remoteSessionSetupReason = remoteAuthProbe || isPublicAuthPath(path)
      ? null
      : isRemoteSessionContext && response.status === 401 && (!reason || reason === 'not_authorized')
        ? 'invalid_session'
        : reason;
    const messageToCheck = typeof errorMessage === 'string' ? errorMessage : '';
    const isInvalidPublicCsrf =
      response.status === 403 &&
      (reason === 'csrf_invalid' || messageToCheck.toLowerCase().includes('invalid csrf'));
    if (isInvalidPublicCsrf && !publicAuthRecoveryAttempted) {
      const repaired = await repairPublicCsrfCookie();
      if (repaired) {
        assertRequestScope();
        return makeRequest<T>(context, method, path, body, withoutStaleCsrfHeader(options), {
          publicAuthRecoveryAttempted: true,
          publicOwnerRecoveryAttempted,
          remoteDecryptRecoveryAttempted,
          remoteCredentialDriftRecoveryAttempted,
          remoteTunnelRetryAttempt,
        });
      }
    }
    if (
      isRemoteSessionContext &&
      !publicOwnerRecoveryAttempted &&
      requestSessionId &&
      (reason === 'session_owner_required' || reason === 'session_owner_invalid')
    ) {
      const recovered = await ensurePublicSessionOwnerToken(requestSessionId);
      if (recovered) {
        assertRequestScope();
        return makeRequest<T>(context, method, path, body, options, {
          publicAuthRecoveryAttempted,
          publicOwnerRecoveryAttempted: true,
          remoteDecryptRecoveryAttempted,
          remoteCredentialDriftRecoveryAttempted,
        });
      }
    }

    const isRemoteDecryptFailure =
      isRemoteSessionContext &&
      (response.status === 400 || response.status === 401) &&
      (reason === 'client_key_mismatch' ||
        reason === 'e2e_decrypt_failed' ||
        (typeof errorMessage === 'string' &&
          errorMessage.toLowerCase().includes('encrypted payload could not be decrypted')));
    const isRemoteEncryptionBootstrapRepair =
      isRemoteSessionContext &&
      response.status === 401 &&
      (reason === 'no_encryption_key' || reason === 'encryption_required');
    const hasEncryptedErrorMessage = response.status === 401 &&
      (messageToCheck.includes('_aglitEncrypted') || messageToCheck.includes('"algorithm":"AES-256-GCM"'));
    if (isRemoteEncryptionBootstrapRepair && !remoteDecryptRecoveryAttempted) {
      const repaired = await repairRemoteSessionAuth(context, 'no_encryption_key', path).catch(
        error => {
          console.warn('[RuntimeAPI] Remote session repair after missing key failed:', error);
          return false;
        }
      );
      if (repaired) {
        console.warn('[RuntimeAPI] Retrying remote request after server encryption key repair', {
          method,
          path,
          sessionId: requestSessionId,
        });
        assertRequestScope();
        return makeRequest<T>(context, method, path, body, options, {
          publicAuthRecoveryAttempted,
          publicOwnerRecoveryAttempted,
          remoteDecryptRecoveryAttempted: true,
          remoteCredentialDriftRecoveryAttempted,
        });
      }
    }
    if (isRemoteDecryptFailure && !remoteDecryptRecoveryAttempted) {
      const repaired = await repairRemoteSessionAuth(
        context,
        reason ?? 'e2e_decrypt_failed',
        path
      ).catch(error => {
        console.warn('[RuntimeAPI] Remote session repair after decrypt failure failed:', error);
        return false;
      });
      if (repaired) {
        console.warn('[RuntimeAPI] Retrying remote request after decrypt failure repair', {
          method,
          path,
          sessionId: requestSessionId,
        });
        assertRequestScope();
        return makeRequest<T>(context, method, path, body, options, {
          publicAuthRecoveryAttempted,
          publicOwnerRecoveryAttempted,
          remoteDecryptRecoveryAttempted: true,
          remoteCredentialDriftRecoveryAttempted,
        });
      }
    }
    if (
      shouldRetryRemoteTunnelFailure(
        context,
        method,
        path,
        response,
        parsedBody,
        remoteTunnelRetryAttempt,
        remoteTunnelRetryLimit
      )
    ) {
      const delayMs = REMOTE_TUNNEL_RETRY_DELAYS_MS[remoteTunnelRetryAttempt] ?? 0;
      noteRemoteTunnelFailureCooldown(path, body);
      console.warn('[RuntimeAPI] Retrying remote request after transient tunnel failure', {
        method,
        path,
        status: response.status,
        reason,
        retryAttempt: remoteTunnelRetryAttempt + 1,
        delayMs,
      });
      await sleepForRemoteTunnelRetry(delayMs, options?.signal);
      assertRequestScope();
      return makeRequest<T>(context, method, path, body, options, {
        publicAuthRecoveryAttempted,
        publicOwnerRecoveryAttempted,
        remoteDecryptRecoveryAttempted,
        remoteCredentialDriftRecoveryAttempted,
        remoteTunnelRetryAttempt: remoteTunnelRetryAttempt + 1,
      });
    }

    // Check if the error message contains an encrypted payload (key mismatch)
    if (hasEncryptedErrorMessage) {
      console.warn('[RuntimeAPI] Error contains encrypted payload - encryption keys out of sync');
      errorMessage = 'Could not read the encrypted response from this computer. Try again.';
    }

    if (
      isRemoteSessionContext &&
      response.status === 401 &&
      remoteSessionSetupReason &&
      isRuntimeRemoteSessionSetupRequiredReason(remoteSessionSetupReason) &&
      !isRemoteDecryptFailure && !isRemoteEncryptionBootstrapRepair && !hasEncryptedErrorMessage &&
      !remoteCredentialDriftRecoveryAttempted
    ) {
      const repaired = await repairRemoteSessionAuth(context, remoteSessionSetupReason, path).catch(
        error => {
          console.warn('[RuntimeAPI] Remote session material refresh failed:', error);
          return false;
        }
      );
      if (repaired) {
        console.warn('[RuntimeAPI] Retrying remote request after session material refresh', {
          method,
          path,
          reason: remoteSessionSetupReason,
          sessionId: getRemoteSessionId() ?? null,
          hasSessionToken: Boolean(getRemoteSessionToken()),
        });
        assertRequestScope();
        return makeRequest<T>(context, method, path, body, options, {
          publicAuthRecoveryAttempted,
          publicOwnerRecoveryAttempted,
          remoteDecryptRecoveryAttempted,
          remoteCredentialDriftRecoveryAttempted: true,
          remoteTunnelRetryAttempt,
        });
      }
    }

    if (
      isRemoteSessionContext &&
      response.status === 401 &&
      remoteSessionSetupReason &&
      isRuntimeRemoteSessionSetupRequiredReason(remoteSessionSetupReason) &&
      !isRemoteDecryptFailure && !isRemoteEncryptionBootstrapRepair && !hasEncryptedErrorMessage
    ) {
      assertRequestScope();
      dispatchRemoteSessionAuthRequired('runtime-api', remoteSessionSetupReason);
    }

    if (
      typeof window !== 'undefined' &&
      hasRemoteAccessContext() &&
      (path.includes(`${REMOTE_API_PREFIX}/auth`) ||
        path.includes(`${REMOTE_API_PREFIX}/tools/execute`) ||
        new RegExp(`${REMOTE_API_PREFIX.replace(/\//g, '\\/')}/chats/[^/?#]+`).test(path)) &&
      !isRuntimeRemoteSessionSetupRequiredReason(remoteSessionSetupReason)
    ) {
      console.warn('[RuntimeAPI] Workspace-scoped remote request failed', JSON.stringify({
        method,
        path,
        status: response.status,
        reason,
        errorMessage,
      }));
    }

    if (
      isRemoteSessionContext && method === 'POST' && getRetryRoutePath(path) === '/chats/init' &&
      REMOTE_TRANSIENT_TUNNEL_STATUS_CODES.has(response.status)
    ) {
      errorMessage = 'Could not confirm whether the chat was created. Check Recent Chats before sending again.';
    }
    // A recoverable response cannot revoke a chat while a replacement credential
    // or transport is still being tried. A final denied read still revokes it.
    assertRequestScope();
    revokeRejectedChatRead();
    const error = new Error(errorMessage);
    (error as any).status = response.status;
    (error as any).body = parsedBody;
    throw error;
  }

  if (isRemoteSessionContext && method === 'POST' && getRetryRoutePath(path) === '/chats/init' &&
      parsedBody?.success !== false) {
    assertRequestScope();
    rememberDelegatedChat(response.headers, new URL(url, window.location.origin).searchParams.get('deviceId'), parsedBody?.sessionId);
  }
  if (chatRead && readAccount) {
    const conversation = (parsedBody?.conversation ?? parsedBody?.chat) as SessionConversation | undefined;
    const relayed = chatRead.handoffTarget;
    if (parsedBody?.success !== false && conversation?.id === (relayed?.sessionId ?? chatRead.sessionId) &&
        (relayed ? conversation.employeeId === relayed.employeeId
          : !chatRead.employeeId || conversation.employeeId === chatRead.employeeId)) {
      rememberWarmChatRead(readAccount, relayed?.deviceId ?? chatRead.deviceId, conversation, () =>
        getRemoteUserEmail()?.trim().toLowerCase() === readAccount &&
        getRemoteDeviceId() === chatRead.deviceId &&
        remoteSecurity().getAuthenticationScopeKey() === readScope &&
        useRemoteScopeStore.getState().cacheEpoch === readEpoch &&
        warmChatReadInvalidation(`email:${readAccount}`, chatRead.deviceId, chatRead.sessionId) === readGeneration
      );
    } else revokeWarmChatRead(`email:${readAccount}`, relayed?.deviceId ?? chatRead.deviceId,
      relayed?.sessionId ?? chatRead.sessionId);
  }
  return parsedBody as T;
};

/** Private local SSE transport. Credentials stay in Electron's main process. */
const fetchLocalRuntimeStream = async (path: string, signal?: AbortSignal): Promise<Response> => {
  const bridge = typeof window !== 'undefined' ? (window as any).electronAPI?.runtimeStreams : null;
  if (!bridge?.start || !bridge?.onData || !bridge?.cancel || !bridge?.pull) throw new Error('Authenticated local terminal stream bridge is unavailable');
  const target = new URL(path, 'http://aglit.invalid');
  const standard = /^\/terminal\/sessions\/([^/]+)\/stream$/.exec(target.pathname);
  const setup = /^\/(system\/)?setup\/terminal\/([^/]+)\/stream$/.exec(target.pathname);
  const tasks = target.pathname === '/chats/active' && target.search === '?tasksOnly=true';
  const routeKind = tasks ? 'task_changes' : standard ? 'terminal' : setup?.[1] ? 'system_setup' : 'setup';
  const match = standard ?? setup;
  if ((!tasks && (!match || [...target.searchParams.keys()].some(key => !['employeeId', 'sessionId', 'deviceId'].includes(key)))) || target.hash) throw new Error('Invalid local terminal stream route');
  for (const key of ['employeeId', 'sessionId', 'deviceId']) if (target.searchParams.getAll(key).length > 1) throw new Error('Duplicate terminal stream selector');
  const terminalId = tasks ? undefined : decodeURIComponent(standard ? match![1] : match![2]);
  const employeeId = target.searchParams.get('employeeId') || undefined;
  const sessionId = target.searchParams.get('sessionId') || undefined;
  if (routeKind === 'terminal' && (!employeeId || !sessionId)) throw new Error('Local terminal stream requires agent and chat scope');
  const deviceId = target.searchParams.get('deviceId') || undefined;
  return fetchNativeRuntimeStream({ ...(terminalId ? { terminalId } : {}), ...(employeeId ? { employeeId } : {}), ...(sessionId ? { sessionId } : {}), ...(deviceId ? { deviceId } : {}), routeKind }, signal);
};

/** Fixed native stream kinds only; original main validates ownership and target. */
export const fetchNativeRuntimeStream = async (startArgs: Record<string, unknown>, signal?: AbortSignal): Promise<Response> => {
  const bridge = typeof window !== 'undefined' ? (window as any).electronAPI?.runtimeStreams : null;
  if (!bridge?.start || !bridge?.onData || !bridge?.cancel || !bridge?.pull) throw new Error('Authenticated native stream bridge is unavailable');
  const streamId = globalThis.crypto.randomUUID();
  let markStarted!: () => void;
  const started = new Promise<void>(resolve => { markStarted = resolve; });
  let streamController: ReadableStreamDefaultController<Uint8Array>;
  let unsubscribe: (() => void) | undefined;
  let ended = false;
  let releasePull: (() => void) | undefined;
  const cleanup = (): void => { releasePull?.(); releasePull = undefined; unsubscribe?.(); unsubscribe = undefined; signal?.removeEventListener('abort', abort); };
  const stop = (): void => { void bridge.cancel(streamId).catch(() => {}); };
  const abort = (): void => {
    if (ended) return;
    ended = true; markStarted(); stop(); cleanup();
    streamController.error(new DOMException('Terminal stream aborted', 'AbortError'));
  };
  const readable = new ReadableStream<Uint8Array>({
    start(controller) { streamController = controller; },
    async pull() {
      await started;
      if (ended) return;
      await new Promise<void>((resolve, reject) => {
        releasePull = resolve;
        void bridge.pull(streamId).then((receipt: { active?: boolean } | undefined) => {
          if (receipt?.active === false && !ended) { ended = true; cleanup(); streamController.close(); }
        }).catch((error: unknown) => {
          releasePull = undefined; ended = true; stop(); cleanup();
          streamController.error(error); reject(error);
        });
      });
    },
    cancel() { ended = true; markStarted(); stop(); cleanup(); },
  }, { highWaterMark: 65536, size: chunk => chunk.byteLength });
  unsubscribe = bridge.onData(streamId, (value: unknown) => {
    if (ended || !value || typeof value !== 'object') return;
    const payload = value as { type?: unknown; bytes?: unknown };
    if (payload.type === 'chunk' && payload.bytes instanceof Uint8Array && payload.bytes.byteLength <= 65536) {
      streamController.enqueue(payload.bytes);
      const consumedCredit = releasePull; releasePull = undefined; consumedCredit?.();
    } else if (payload.type === 'end') { ended = true; cleanup(); streamController.close(); }
    else if (payload.type === 'error') { ended = true; stop(); cleanup(); streamController.error(new Error('Local terminal stream disconnected')); }
    else { ended = true; stop(); cleanup(); streamController.error(new Error('Invalid local terminal stream payload')); }
  });
  signal?.addEventListener('abort', abort, { once: true });
  if (signal?.aborted) { abort(); throw new DOMException('Terminal stream aborted', 'AbortError'); }
  try {
    const result = await bridge.start({ ...startArgs, streamId });
    markStarted();
    if (signal?.aborted) throw new DOMException('Terminal stream aborted', 'AbortError');
    if (!Number.isInteger(result?.status) || result.status < 200 || result.status > 599) throw new Error('Invalid local terminal stream response');
    if (result.status < 200 || result.status >= 300) { ended = true; stop(); cleanup(); return new Response(null, { status: result.status }); }
    return new Response(readable, { status: result.status, headers: startArgs.routeKind === 'native_workspace' ? result.headers : { 'Content-Type': 'text/event-stream' } });
  } catch (error) { markStarted(); if (!ended) { ended = true; stop(); cleanup(); } throw error; }
};

const makeRawRequest = async (
  context: ChatContext,
  method: string,
  path: string,
  body?: any,
  options?: RuntimeRequestOptions,
  retryState?: RuntimeRequestRetryState
): Promise<Response> => {
  throwIfRequestAborted(options?.signal);
  const nativeScope = !isPublicAuthPath(path) ? nativeWorkspaceRequestScope(options?.signal) : null;
  if (nativeScope || (context === 'remote' && !isPublicAuthPath(path))) {
    path = bindSessionRequestDevice(path, options?.sessionId?.trim() ||
      extractSessionIdFromPath(path) || extractSessionIdFromRequestBody(body));
  }
  if (nativeScope) {
    const target = new URL(path, 'http://native-workspace.invalid');
    const operation = matchPrivateTerminalRoute(method.toUpperCase(), target.pathname)?.operationId;
    return nativeWorkspaceResponse(target.searchParams.get('deviceId') || nativeScope.peer.deviceId, method, path, body, {
      signal: nativeScope.signal,
      stream: operation === 'getRegisteredDeviceWebRtcVideo' || operation === 'streamTerminalSessionPublicPost' || Object.entries(options?.headers ?? {}).some(([key, value]) => key.toLowerCase() === 'accept' && String(value).includes('text/event-stream')),
    });
  }
  const localDevice = context === 'remote' && !isPublicAuthPath(path)
    ? localDeviceRequestTarget(path, useRemoteScopeStore.getState().deviceId) : null;
  if (localDevice) {
    return localDeviceResponse(localDevice, method, path, body, {
      signal: options?.signal,
      stream: Object.entries(options?.headers ?? {}).some(([key, value]) => key.toLowerCase() === 'accept' && String(value).includes('text/event-stream')),
    });
  }
  if (mobileNativeRuntimeBridge()) {
    return privateNativeRuntimeResponse(method, path, body, {
      signal: options?.signal,
      stream: Object.entries(options?.headers ?? {}).some(([key, value]) => key.toLowerCase() === 'accept' && String(value).includes('text/event-stream')),
    });
  }
  if(context==='desktop'&&isCustomerHostGuestView()) {
    const terminalPost=method.toUpperCase()==='POST' && matchPrivateTerminalRoute('POST',new URL(path,'http://native-guest.invalid').pathname)?.operationId==='streamTerminalSessionPublicPost';
    const nativeVideo=matchPrivateTerminalRoute(method.toUpperCase(),new URL(path,'http://native-guest.invalid').pathname)?.operationId==='getRegisteredDeviceWebRtcVideo';
    if(terminalPost && body!==undefined && body!==null)throw Error('Empty terminal stream body required');
    return customerHostResponse(method,path,terminalPost?undefined:body,{signal:options?.signal,stream:nativeVideo||terminalPost||Object.entries(options?.headers??{}).some(([key,value])=>key.toLowerCase()==='accept'&&String(value).includes('text/event-stream'))});
  }
  if (context === 'desktop' && ((method === 'POST' && /^\/terminal\/sessions\/[^/]+\/stream(?:\?|$)/.test(path)) || (method === 'GET' && /^\/(?:system\/)?setup\/terminal\/[^/]+\/stream(?:\?|$)/.test(path)))) {
    if (body !== undefined && body !== null && (typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length !== 0)) throw new Error('Terminal stream body must be empty');
    return fetchLocalRuntimeStream(path, options?.signal);
  }
  if (context === 'desktop' && method === 'GET' && path === '/chats/active?tasksOnly=true' && typeof window.electronAPI?.invoke === 'function') {
    return fetchLocalRuntimeStream(path, options?.signal);
  }
  const assertRequestScope = context === 'remote' ? captureRemoteScope() : () => {};
  ({ method, path, body } = privateAssetRequest(method, path, body));
  if (path.split('?')[0].endsWith('/assets/read') && options?.skipRemoteEncryption) {
    throw new Error('Asset requests require encryption');
  }
  const isLocalAssetRenderer = context === 'desktop' ||
    (isElectronDesktopContext() && window.location.pathname === '/remote-access/' && !getRemoteRuntime().enabled);
  if (isLocalAssetRenderer && method === 'POST' && path.split('?')[0] === '/assets/read' &&
      typeof window.electronAPI?.invoke === 'function') {
    const asset = await window.electronAPI.invoke('api', { method, path, body }) as {
      _file?: boolean;
      content?: string;
      headers?: Record<string, string>;
    } | null;
    throwIfRequestAborted(options?.signal);
    if (asset?._file !== true || typeof asset.content !== 'string') {
      return Response.json(asset ?? null);
    }
    return new Response(Uint8Array.from(atob(asset.content), byte => byte.charCodeAt(0)), {
      headers: asset.headers,
    });
  }
  if (context === 'remote' && !isPublicAuthPath(path)) {
    const target = new URL(path, 'https://aglit.invalid');
    const deviceId = target.searchParams.get('deviceId');
    if (deviceId && deviceId !== getRemoteDeviceId() && globalThis.crypto?.subtle) {
      const { requestScopedRemoteRaw } = await import('./scoped-remote-request');
      return requestScopedRemoteRaw({ deviceId }, path, { ...options, method, body });
    }
  }
  let payload: any = body === null || body === undefined ? undefined : body;
  const isRemoteSessionContext = context === 'remote';
  const isMutatingRequest = method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS';
  const remoteDecryptRecoveryAttempted = retryState?.remoteDecryptRecoveryAttempted === true;
  const remoteCredentialDriftRecoveryAttempted =
    retryState?.remoteCredentialDriftRecoveryAttempted === true;
  const remoteTunnelRetryAttempt = retryState?.remoteTunnelRetryAttempt ?? 0;
  const selfRevocation = isRemoteSessionContext && method === 'DELETE' && isEstablishedRemoteAuthPath(path);
  const remoteTunnelRetryLimit = selfRevocation ? 0 : getRemoteTunnelRetryLimit(options);

  if (
    payload === undefined &&
    isRemoteSessionContext &&
    !isPublicAuthPath(path) &&
    isMutatingRequest
  ) {
    payload = {};
  }
  const requestSessionId =
    options?.sessionId?.trim() ||
    extractSessionIdFromPath(path) ||
    extractSessionIdFromRequestBody(body);
  // Asset references keep their owner inside the encrypted body. The signed
  // envelope still needs the selected agent for the remote router to admit it.
  const requestEmployeeId = extractEmployeeIdFromRequestBody(body) ??
    (context === 'remote' && path.split('?')[0].endsWith('/assets/read')
      ? useRemoteScopeStore.getState().activeContext?.resolvedEmployeeId?.trim() || null
      : null);

  void requestSessionId;

  const originalPayload = payload;
  const shouldEncryptRemote =
    isRemoteSessionContext && !isPublicAuthPath(path) && options?.skipRemoteEncryption !== true;
  const willEncryptRemotePayload = shouldEncryptRemote && payload !== undefined;

  if (isRemoteSessionContext && !isPublicAuthPath(path)) {
    if (!selfRevocation) await ensureFreshRemoteSessionBindingForRequest(context, path);
    await waitForStableRemoteSessionCredentials(context, path, 'raw-before-protected-request');
  }

  if (willEncryptRemotePayload) {
    await waitForStableRemoteSessionCredentials(context, path, 'raw-before-encrypt');
  }

  let remoteSessionTokenForEncryptedPayload: string | null = null;
  let remoteSessionAesKeyForEncryptedPayload: string | null = null;

  if (willEncryptRemotePayload) {
    try {
      let encryptionAttempt = 0;
      while (true) {
        encryptionAttempt += 1;
        await waitForStableRemoteSessionCredentials(
          context,
          path,
          `raw-encrypt-attempt-${encryptionAttempt}`
        );
        const tokenBeforeEncrypt = getRemoteSessionToken();
        const encryptedPayload = await encryptRequestPayload(originalPayload, requestSessionId, options?.signal);
        const tokenAfterEncrypt = getRemoteSessionToken();
        if (
          encryptionAttempt < 3 &&
          (remoteSessionRepairInflight || tokenBeforeEncrypt !== tokenAfterEncrypt)
        ) {
          console.warn(
            '[RuntimeAPI] Remote session changed during raw request encryption; retrying',
            {
              method,
              path,
              encryptionAttempt,
              tokenChanged: tokenBeforeEncrypt !== tokenAfterEncrypt,
              repairInflight: Boolean(remoteSessionRepairInflight),
            }
          );
          continue;
        }
        payload = encryptedPayload;
        remoteSessionTokenForEncryptedPayload = tokenAfterEncrypt;
        remoteSessionAesKeyForEncryptedPayload = await tryGetDerivedAesKeyBase64();
        break;
      }
      if (requestEmployeeId && payload && typeof payload === 'object' && !Array.isArray(payload)) {
        (payload as { employeeId?: string }).employeeId = requestEmployeeId;
      }
    } catch (encryptError) {
      assertRequestScope();
      throwIfRequestAborted(options?.signal);
      console.warn('[RuntimeAPI] Failed to encrypt raw request payload:', encryptError);
      const sendFailure = largeSendFailure(encryptError, originalPayload);
      if (sendFailure) throw sendFailure;
      if (!selfRevocation && !remoteDecryptRecoveryAttempted) {
        const repaired = await repairRemoteSessionAuth(context, 'no_encryption_key', path).catch(
          error => {
            console.warn(
              '[RuntimeAPI] Remote session repair after raw encryption failure failed:',
              error
            );
            return false;
          }
        );
        if (repaired) {
          assertRequestScope();
          return makeRawRequest(context, method, path, body, options, {
            ...retryState,
            remoteDecryptRecoveryAttempted: true,
          });
        }
      }
      assertRequestScope();
      const pairingError = pairingRequiredRepairError();
      if (pairingError) throw pairingError;
      const error = new Error('Could not establish encryption with this computer. Try again.');
      (error as any).status = 401;
      (error as any).body = { reason: 'no_encryption_key' };
      throw error;
    }
  }

  await ensureRemoteSigningKeyForSession(context, path);

  const headers = await buildHeaders(context, path, method, payload, {
    ...options,
    sessionId: options?.sessionId?.trim() || requestSessionId || undefined,
    ...(remoteSessionTokenForEncryptedPayload
      ? { remoteSessionTokenOverride: remoteSessionTokenForEncryptedPayload }
      : {}),
    waitForCredentials: willEncryptRemotePayload ? false : undefined,
  });
  const requestRemoteSessionToken = isRemoteSessionContext
    ? (headers['X-Aglit-Remote-Session'] ?? headers['x-aglit-remote-session'] ?? null)
    : null;

  if (willEncryptRemotePayload) {
    await waitForStableRemoteSessionCredentials(context, path, 'raw-before-fetch');
    const tokenBeforeFetch = getRemoteSessionToken();
    const aesKeyBeforeFetch = await tryGetDerivedAesKeyBase64();
    const credentialsDrifted =
      (remoteSessionTokenForEncryptedPayload &&
        tokenBeforeFetch &&
        remoteSessionTokenForEncryptedPayload !== tokenBeforeFetch) ||
      (remoteSessionAesKeyForEncryptedPayload &&
        aesKeyBeforeFetch &&
        remoteSessionAesKeyForEncryptedPayload !== aesKeyBeforeFetch);
    if (credentialsDrifted && !remoteCredentialDriftRecoveryAttempted) {
      console.warn(
        '[RuntimeAPI] Remote session credentials changed before raw fetch; re-encrypting',
        { method, path }
      );
      assertRequestScope();
      return makeRawRequest(context, method, path, body, options, {
        ...retryState,
        remoteCredentialDriftRecoveryAttempted: true,
      });
    }
  }

  if (isRemoteSessionContext && !options?.confirmUserWrite) {
    await waitForSharedRemoteTunnelCooldown(method, path, body, options?.signal);
  }

  // Public pairing/bootstrap creates the session and cannot depend on its AES key.
  const responseKeySnapshot = isRemoteSessionContext && !isPublicAuthPath(path)
    ? remoteSessionAesKeyForEncryptedPayload ?? await tryGetDerivedAesKeyBase64() : null;
  assertRequestScope();
  const response = await deviceFetch(buildUrlForContext(context, path, options), {
    method,
    headers,
    body: payload !== undefined ? JSON.stringify(payload) : undefined,
    credentials: browserAccountServerRequestCredentials(),
    ...(options?.cache ? { cache: options.cache } : {}),
    ...(options?.signal ? { signal: options.signal } : {}),
  });

  assertRequestScope();
  // The device transport has reconstructed this fixed, metadata-free control response.
  if (desktopUpdateDelay(response) !== null) return response;
  if (isRemoteSessionContext && response.ok && path.split('?')[0].endsWith('/assets/read')) {
    const envelope = await response
      .clone()
      .json()
      .catch(() => null);
    if (response.headers.get('x-aglit-encrypted') !== '1' || !isEncryptedEnvelope(envelope)) {
      throw Object.assign(new Error('Unencrypted remote response refused'), { code: 'unencrypted_remote_response' });
    }
  }

  if (
    response.status === 401 &&
    isRemoteSessionContext &&
    !selfRevocation &&
    !remoteCredentialDriftRecoveryAttempted
  ) {
    const currentRemoteSessionToken = getRemoteSessionToken();
    if (
      requestRemoteSessionToken &&
      currentRemoteSessionToken &&
      requestRemoteSessionToken !== currentRemoteSessionToken
    ) {
      console.warn(
        '[RuntimeAPI] Retrying stale raw request with current remote session credentials',
        { method, path }
      );
      await waitForStableRemoteSessionCredentials(context, path, 'raw-stale-response-retry');
      assertRequestScope();
      return makeRawRequest(context, method, path, body, options, {
        ...retryState,
        remoteCredentialDriftRecoveryAttempted: true,
      });
    }
  }


  if (response.ok && isRemoteSessionContext) {
    clearRemoteTunnelFailureCooldown(path, body);
  }

  if (!response.ok && isRemoteSessionContext) {
    let parsedBody: any = null;
    try {
      parsedBody = await (await decodeRemoteHttpResponse(response.clone(), {
        requestNonce: headers['x-aglit-request-nonce'] ?? headers['X-Aglit-Request-Nonce'] ?? '',
        binaryRepresentation: 'json', isEnvelope: isEncryptedEnvelope,
        decrypt: envelope => decryptInRemoteScope(assertRequestScope, envelope, responseKeySnapshot),
      })).json();
    } catch {
      parsedBody = null;
    }
    const reason =
      (typeof parsedBody?.reason === 'string' ? parsedBody.reason : null) ||
      (typeof parsedBody?.code === 'string' ? parsedBody.code : null) ||
      (typeof parsedBody?.error?.code === 'string' ? parsedBody.error.code : null);
    const message =
      typeof parsedBody?.message === 'string'
        ? parsedBody.message
        : typeof parsedBody?.error === 'string'
          ? parsedBody.error
          : typeof parsedBody?.error?.message === 'string'
            ? parsedBody.error.message
            : '';

    if (!selfRevocation && !remoteDecryptRecoveryAttempted) {
      const shouldRepair =
        response.status === 401 ||
        reason === 'client_key_mismatch' ||
        reason === 'e2e_decrypt_failed' ||
        reason === 'no_encryption_key' ||
        message.toLowerCase().includes('encrypted payload could not be decrypted');
      if (shouldRepair) {
        const repaired = await repairRemoteSessionAuth(
          context,
          reason ?? 'e2e_decrypt_failed',
          path
        ).catch(error => {
          console.warn(
            '[RuntimeAPI] Remote session repair after raw request failure failed:',
            error
          );
          return false;
        });
        if (repaired) {
          assertRequestScope();
          return makeRawRequest(context, method, path, body, options, {
            ...retryState,
            remoteDecryptRecoveryAttempted: true,
          });
        }
      }
    }

    if (
      shouldRetryRemoteTunnelFailure(
        context,
        method,
        path,
        response,
        parsedBody,
        remoteTunnelRetryAttempt,
        remoteTunnelRetryLimit
      )
    ) {
      const delayMs = REMOTE_TUNNEL_RETRY_DELAYS_MS[remoteTunnelRetryAttempt] ?? 0;
      noteRemoteTunnelFailureCooldown(path, body);
      console.warn('[RuntimeAPI] Retrying remote raw request after transient tunnel failure', {
        method,
        path,
        status: response.status,
        reason,
        retryAttempt: remoteTunnelRetryAttempt + 1,
        delayMs,
      });
      await sleepForRemoteTunnelRetry(delayMs, options?.signal);
      assertRequestScope();
      return makeRawRequest(context, method, path, body, options, {
        ...retryState,
        remoteTunnelRetryAttempt: remoteTunnelRetryAttempt + 1,
      });
    }
  }

  assertRequestScope();
  const verifiedEstablished = isRemoteSessionContext && response.ok && method === 'GET' && isEstablishedRemoteAuthPath(path)
    ? await decodeVerifiedEstablishedBootstrapResponse(response,
        headers['x-aglit-request-nonce'] ?? headers['X-Aglit-Request-Nonce'] ?? '',
        responseKeySnapshot ?? '')
    : null;
  const decodedResponse = verifiedEstablished?.response ?? (isRemoteSessionContext && !isPublicAuthPath(path)
    ? await decodeRemoteHttpResponse(response, {
      requestNonce: headers['x-aglit-request-nonce'] ?? headers['X-Aglit-Request-Nonce'] ?? '',
      isEnvelope: isEncryptedEnvelope,
      decrypt: envelope => decryptInRemoteScope(assertRequestScope, envelope, responseKeySnapshot),
    }) : response);
  if (verifiedEstablished) verifiedEstablishedAuthPayloadByResponse.set(decodedResponse, verifiedEstablished.payload);
  assertRequestScope();
  return decodedResponse;
};

// ============================================================================
// RuntimeAPI Class
// ============================================================================

const desktopStreamStartRequests = new Map<
  string,
  { promise: Promise<unknown>; expiresAt: number }
>();
const chatReadRequests = new Map<string, { promise: Promise<unknown>; expiresAt: number }>();

export const resetDesktopStreamStartRequestCoalescingForTests = (): void => {
  desktopStreamStartRequests.clear();
  chatReadRequests.clear();
};

const coalesceChatRead = <T>(key: string, request: () => Promise<T>): Promise<T> => {
  const now = Date.now();
  const existing = chatReadRequests.get(key);
  if (existing && existing.expiresAt > now) {
    return existing.promise as Promise<T>;
  }
  if (existing) {
    chatReadRequests.delete(key);
  }

  const entry = {
    promise: Promise.resolve(undefined) as Promise<unknown>,
    expiresAt: Number.POSITIVE_INFINITY,
  };
  const promise = request();
  entry.promise = promise;
  chatReadRequests.set(key, entry);
  void promise.then(
    () => {
      if (chatReadRequests.get(key) !== entry) {
        return;
      }
      entry.expiresAt = Date.now() + 250;
      globalThis.setTimeout(() => {
        if (chatReadRequests.get(key) === entry && entry.expiresAt <= Date.now()) {
          chatReadRequests.delete(key);
        }
      }, 300);
    },
    () => {
      if (chatReadRequests.get(key) === entry) {
        chatReadRequests.delete(key);
      }
    }
  );
  return promise;
};

const INIT_SESSION_RETRY_DELAYS_MS = [1_000, 2_000, 4_000, 8_000];
function isUnconfirmedChatInit(error: unknown): boolean {
  return error instanceof Error && error.message.startsWith('Could not confirm whether the chat was created');
}
function createInitClientRequestId(): string {
  const randomUUID = (globalThis.crypto as Crypto | undefined)?.randomUUID;
  if (typeof randomUUID === 'function') return randomUUID.call(globalThis.crypto);
  const bytes = new Uint8Array(16);
  if (typeof globalThis.crypto?.getRandomValues === 'function') globalThis.crypto.getRandomValues(bytes);
  else for (let index = 0; index < bytes.length; index += 1) bytes[index] = Math.floor(Math.random() * 256);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, value => value.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

// Only create an empty chat here. The first actual message stays outside this
// loop. The device keys successful and in-flight creation by principal, employee,
// scope and request ID, so losing a response can reuse the original session.
export async function createRemoteChatWithReplay<T>(
  create: (clientRequestId: string) => Promise<T>,
  stillPending: () => boolean
): Promise<T> {
  const assertCurrent = captureRemoteScope();
  const clientRequestId = createInitClientRequestId();
  for (let attempt = 0; ; attempt++) {
    assertCurrent();
    if (!stillPending()) throw new DOMException('Chat changed', 'AbortError');
    try {
      const result = await create(clientRequestId);
      assertCurrent();
      if (!stillPending()) throw new DOMException('Chat changed', 'AbortError');
      return result;
    } catch (error) {
      // A generic server failure can also precede a session ID. Never retry a
      // specific rejection (permissions, model selection, project, etc.).
      const bareServerFailure = error instanceof Error &&
        (error as Error & { status?: number }).status === 500 &&
        /^HTTP 500(?: Internal Server Error)?$/i.test(error.message.trim());
      if (!bareServerFailure && !isUnconfirmedChatInit(error)) throw error;
      if (attempt >= INIT_SESSION_RETRY_DELAYS_MS.length) {
        throw new Error('Could not confirm chat creation. Your message was not submitted. Please try again.');
      }
      await new Promise(resolve => setTimeout(resolve, INIT_SESSION_RETRY_DELAYS_MS[attempt]));
    }
  }
}

export class RuntimeAPI {
  private context: ChatContext;
  private employeeId: string | null;
  private sessionId: string | null;

  constructor(config: RuntimeAPIConfig = {}) {
    this.context = config.context ?? detectContext();
    this.employeeId = normalizeRuntimeEmployeeId(config.employeeId ?? getExplicitEmployeeIdFromLocation());
    this.sessionId = config.sessionId ?? null;
  }

  private coalesceDesktopStreamStart<T>(
    input: Record<string, unknown>,
    request: () => Promise<T>
  ): Promise<T> {
    const sessionId = typeof input.sessionId === 'string' ? input.sessionId.trim() : '';
    const displayId =
      typeof input.displayId === 'number' && Number.isFinite(input.displayId)
        ? Math.trunc(input.displayId)
        : 1;
    if (!sessionId) {
      return request();
    }

    const key = `${this.context}:${sessionId}:display-${displayId}`;
    const now = Date.now();
    const existing = desktopStreamStartRequests.get(key);
    if (existing && existing.expiresAt > now) {
      return existing.promise as Promise<T>;
    }
    if (existing) {
      desktopStreamStartRequests.delete(key);
    }

    const entry = {
      promise: Promise.resolve(undefined) as Promise<unknown>,
      expiresAt: Number.POSITIVE_INFINITY,
    };
    const promise = request();
    entry.promise = promise;
    desktopStreamStartRequests.set(key, entry);
    void promise.then(
      result => {
        if (desktopStreamStartRequests.get(key) !== entry) {
          return;
        }
        if (
          !result ||
          typeof result !== 'object' ||
          (result as { success?: unknown }).success !== true
        ) {
          desktopStreamStartRequests.delete(key);
          return;
        }
        entry.expiresAt = Date.now() + 10_000;
        globalThis.setTimeout(() => {
          if (desktopStreamStartRequests.get(key) === entry && entry.expiresAt <= Date.now()) {
            desktopStreamStartRequests.delete(key);
          }
        }, 10_050);
      },
      () => {
        if (desktopStreamStartRequests.get(key) === entry) {
          desktopStreamStartRequests.delete(key);
        }
      }
    );
    return promise;
  }

  // ---------------------------------------------------------------------------
  // Route Path Resolution (Exhaustive Endpoint Handling)
  // ---------------------------------------------------------------------------

  /**
   * Get the route pattern for an endpoint, substituting path parameters.
   *
   * IMPORTANT: This method uses exhaustive switch to ensure ALL endpoints
   * are explicitly handled. If a new endpoint is added to ChatEndpoint,
   * TypeScript will error until it's handled here.
   *
   * @param endpoint - The endpoint from ChatEndpoint enum
   * @param params - Path parameters to substitute (e.g., { sessionId: '123' })
   * @returns The route path with parameters substituted
   * @throws Error if endpoint is not available for this context
   */
  private getRoutePath(endpoint: RuntimeApiEndpointType, params?: Record<string, string>): string {
    const def = RUNTIME_API_ROUTE_DEFS[endpoint];
    if (!def) {
      throw new Error(`Unknown endpoint '${endpoint}'`);
    }
    if (this.context === 'remote' && !def.remotePath) {
      throw new Error(`Endpoint '${endpoint}' is not available for context '${this.context}'`);
    }

    const path = buildRuntimeApiPath(
      endpoint as any,
      (params ?? {}) as any,
      this.context === 'remote' ? 'remote' : undefined
    );
    return this.context === 'remote' ? rewriteRemotePathForRuntime(path) : path;
  }

  private withRemoteApprovalScope(
    path: string,
    sessionId: string | undefined,
    scope?: ApprovalOwnerScope,
    employeeId?: string | null
  ): string {
    if (this.context !== 'remote') return path;
    const targetSessionId = sessionId?.trim();
    if (scope) {
      if (!targetSessionId || !scope.deviceId.trim() || scope.employeeId !== employeeId) {
        throw new Error('The original approval chat could not be verified.');
      }
      return bindSessionRequestDevice(path, targetSessionId, () => scope);
    }
    const binding = targetSessionId ? readSessionRequestBinding(targetSessionId, scope) : null;
    if (!binding?.deviceId?.trim()) {
      throw new Error('A saved chat owner is required for a remote tool approval decision');
    }
    return bindSessionRequestDevice(path, targetSessionId, () => binding);
  }

  // ---------------------------------------------------------------------------
  // Configuration
  // ---------------------------------------------------------------------------

  /** Get the current context */
  getContext(): ChatContext {
    return this.context;
  }

  /** Get the resolved agent ID */
  getEmployeeId(): string | null {
    return this.employeeId;
  }

  /** Set the agent ID */
  setEmployeeId(employeeId: string | null): void {
    this.employeeId = normalizeRuntimeEmployeeId(employeeId);
  }

  /** Get the current session ID */
  getSessionId(): string | null {
    return this.sessionId;
  }

  /** Set the session ID */
  setSessionId(sessionId: string | null): void {
    this.sessionId = sessionId;
  }

  /** Check if we're in a remote context */
  isRemote(): boolean {
    return this.context !== 'desktop';
  }

  isUserRemoteContext(): boolean {
    if (this.context !== 'remote') {
      return false;
    }
    const runtime = getRemoteRuntime();
    return runtime.enabled && !hasRemoteWorkspaceContext(runtime) && runtime.authReady;
  }

  isSharedRemoteContext(): boolean {
    return false;
  }

  isTransientRemoteTunnelError(error: unknown): boolean {
    return isTransientRemoteTunnelErrorValue(error);
  }

  hasScopedRemoteContext(): boolean {
    return this.context === 'remote' && hasRemoteWorkspaceContext();
  }

  // ---------------------------------------------------------------------------
  // Session Initialization
  // ---------------------------------------------------------------------------

  /**
   * Initialize a new chat session.
   *
   * This is the unified entry point for starting a chat. It handles:
   * - Agent ID validation (prevents system agents like 'root-agent')
   * - Proper URL construction per context
   * - Session forking if forkSessionId is provided
   *
   * CONSOLIDATED: All contexts now use `/chats/init` with employeeId in the request body.
   * The server handles routing to the appropriate agent handler.
   */
  async initSession(params: InitSessionParams): Promise<InitSessionResponse> {
    const {
      employeeId,
      provider,
      model,
      forkSessionId,
      context,
      deviceId,
      userInitiated,
      remotelyInitiated,
      focus,
      autoApproveTools,
      workingDirectory,
      projectOncallId,
      deviceOncall,
      squadTeamId,
      prepareVoice,
    } = params;

    const isScopedRemoteAccessRoute = hasRemoteAccessContext();
    const normalizedEmployeeId = normalizeRuntimeEmployeeId(employeeId);

    // Validate agent ID
    if (!normalizedEmployeeId) {
      throw new Error('Agent ID is required for session initialization');
    }

    // Use consolidated route. Agent selection is explicit for every remote app surface.
    const initPath = this.getRoutePath(RuntimeApiEndpoint.INIT_SESSION);
    if (squadTeamId && (this.context !== 'remote' || !isScopedRemoteAccessRoute ||
        forkSessionId || projectOncallId || deviceOncall || isPrivateNativeRuntimeView())) {
      throw new Error('A team chat must start as a new chat in the remote Console.');
    }
    const separator = initPath.includes('?') ? '&' : '?';
    const automaticSquad = userInitiated === true && this.context === 'remote' && isScopedRemoteAccessRoute &&
      !this.isSharedRemoteContext() && !isPrivateNativeRuntimeView() && !forkSessionId && !projectOncallId && !deviceOncall;
    const basePath = squadTeamId ? `${initPath}${separator}squadTeamId=${encodeURIComponent(squadTeamId)}`
      : automaticSquad ? `${initPath}${separator}squadAuto=1` : initPath;

    const resolvedEmployeeId = normalizedEmployeeId;
    const body: Record<string, any> = { employeeId: resolvedEmployeeId };
    if (provider) body.provider = provider;
    if (model) body.model = model;
    if (forkSessionId) body.forkSessionId = forkSessionId;
    if (context) body.context = context;
    if (workingDirectory !== undefined) body.workingDirectory = workingDirectory;
    if (deviceOncall) body.deviceOncall = true;
    if (projectOncallId !== undefined) body.projectOncallId = projectOncallId;
    const path = (() => {
      if (isScopedRemoteAccessRoute) {
        const scopedBasePath = withRemoteDeviceContext(basePath, { deviceId });
        return scopedBasePath;
      }

      if (!this.isSharedRemoteContext()) {
        if (!resolvedEmployeeId) {
          throw new Error('Agent ID is required for session initialization');
        }
        return appendDeviceIdIfProvided(basePath, deviceId);
      }
      const scopedBasePath = withRemoteDeviceContext(basePath, { deviceId });
      return scopedBasePath;
    })();
    if (typeof userInitiated === 'boolean') body.userInitiated = userInitiated;
    if (typeof remotelyInitiated === 'boolean') body.remotelyInitiated = remotelyInitiated;
    if (typeof focus === 'boolean') body.focus = focus;
    if (typeof autoApproveTools === 'boolean') body.autoApproveTools = autoApproveTools;
    if (prepareVoice === true) body.prepareVoice = true;

    console.log('[RuntimeAPI] initSession:request', {
      context: this.context,
      routePath: path,
      resolvedUrl: buildUrlForContext(this.context, path),
      normalizedEmployeeId: resolvedEmployeeId ?? null,
      isUserRemoteContext: this.isUserRemoteContext(),
      isSharedRemoteContext: this.isSharedRemoteContext(),
    });

    // The device replays the created chat for a repeated clientRequestId, so a
    // restart between Console, relay and device is retried instead of surfacing
    // "Could not confirm whether the chat was created".
    body.clientRequestId = createInitClientRequestId();
    const response = await (async (): Promise<InitSessionResponse> => {
      for (let attempt = 0; ; attempt += 1) {
        try {
          return await makeRequest<InitSessionResponse>(this.context, 'POST', path, body);
        } catch (error) {
          if (attempt >= INIT_SESSION_RETRY_DELAYS_MS.length || !isUnconfirmedChatInit(error)) throw error;
          console.warn('[RuntimeAPI] initSession:retry-unconfirmed', { attempt: attempt + 1 });
          await new Promise(resolve => setTimeout(resolve, INIT_SESSION_RETRY_DELAYS_MS[attempt]));
        }
      }
    })();

    // Store the session ID
    if (response.success && response.sessionId) {
      this.sessionId = response.sessionId;
      this.employeeId = normalizeRuntimeEmployeeId(response.employeeId) ?? normalizedEmployeeId ?? this.employeeId;
      if (this.isSharedRemoteContext() && response.sessionOwnerToken) {
        setPublicChatSessionOwnerToken(response.sessionId, response.sessionOwnerToken);
      }
      if (this.isSharedRemoteContext() && !hasRemoteAccessContext() && !isPrivateNativeRuntimeView()) {
        try {
          await this.checkAuth(response.sessionId);
        } catch (error) {
          console.warn('[RuntimeAPI] Failed to prime public auth after initSession:', error);
        }
      }
    }

    return response;
  }

  // ---------------------------------------------------------------------------
  // Chat History
  // ---------------------------------------------------------------------------

  /**
   * Get chat/session details and history.
   *
   * @param sessionId - The session ID to fetch (uses stored sessionId if not provided)
   * @param employeeId - Explicit request scope for scoped remote access.
   */
  async getChat(
    sessionId?: string,
    employeeId?: string | null,
    options?: GetChatOptions,
    deviceId?: string | null,
    readPolicy?: {
      revalidateAuthorization?: boolean;
      silentReconnect?: boolean;
      timeoutMs?: number;
      signal?: AbortSignal;
      notificationRead?: boolean;
      /** Skip the short-lived read cache, e.g. to confirm a just-sent message. */
      fresh?: boolean;
    }
  ): Promise<GetChatResponse> {
    const targetSessionId = sessionId ?? this.sessionId;
    if (!targetSessionId) {
      throw new Error('Session ID is required');
    }
    const relay = options?.handoffTarget ? null : readHandoffRelay(deviceId, targetSessionId);
    if (relay) {
      // This browser reached an earlier holder of the task, not this one. That computer reads
      // the chat for us; both computers authorize the read again.
      return this.getChat(relay.via.sessionId, relay.via.employeeId, {
        ...options,
        handoffTarget: { deviceId: deviceId!, employeeId: relay.employeeId, sessionId: targetSessionId },
      }, relay.via.deviceId, { ...readPolicy, notificationRead: false });
    }

    // Use consolidated route with endpoint enum
    const routePath = this.getRoutePath(RuntimeApiEndpoint.GET_CHAT, {
      sessionId: targetSessionId,
    });
    const isScopedRemoteAccessRoute = this.context === 'remote' && hasRemoteAccessContext();
    const queryParams = new URLSearchParams();

    const appendBooleanParam = (key: string, value: boolean | undefined, defaultValue: boolean) => {
      if (typeof value !== 'boolean' || value === defaultValue) {
        return;
      }
      queryParams.set(key, value ? 'true' : 'false');
    };
    const appendNumberParam = (key: string, value: number | undefined) => {
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        return;
      }
      const normalized = Math.max(0, Math.trunc(value));
      queryParams.set(key, String(normalized));
    };

    appendBooleanParam('includeMessages', options?.includeMessages, true);
    appendBooleanParam('includeToolExecutions', options?.includeToolExecutions, true);
    appendBooleanParam('includeFullToolData', options?.includeFullToolData, false);
    appendBooleanParam('compactHistory', options?.compactHistory, false);
    appendNumberParam('messageLimit', options?.messageLimit);
    appendNumberParam('messageOffset', options?.messageOffset);
    if (options?.messageCursor) queryParams.set('messageCursor', options.messageCursor);
    if (options?.historyHandoffId) queryParams.set('historyHandoffId', options.historyHandoffId);
    if (options?.handoffTarget) {
      queryParams.set('handoffDeviceId', options.handoffTarget.deviceId);
      queryParams.set('handoffEmployeeId', options.handoffTarget.employeeId);
      queryParams.set('handoffSessionId', options.handoffTarget.sessionId);
    }
    appendNumberParam('toolExecutionLimit', options?.toolExecutionLimit);
    appendNumberParam('toolExecutionOffset', options?.toolExecutionOffset);
    // A device-scoped read resolves its employee on the server. An explicit
    // value is retained only for local configuration readers.
    const normalizedEmployeeId = normalizeRuntimeEmployeeId(
      employeeId === undefined ? this.employeeId : employeeId
    );
    if (normalizedEmployeeId) {
      queryParams.set('employeeId', normalizedEmployeeId);
    }

    const queryString = queryParams.toString();
    const path = queryString.length > 0 ? `${routePath}?${queryString}` : routePath;
    const scopedPath = appendDeviceIdIfProvided(path, deviceId);
    if (isScopedRemoteAccessRoute && typeof window !== 'undefined') {
      console.debug('[RuntimeAPI] getChat scoped request', {
        sessionId: targetSessionId,
        employeeId: normalizedEmployeeId,
        deviceId: deviceId ?? null,
        path: scopedPath,
      });
    }

    if (readPolicy?.notificationRead && hasNativeNotificationAttention() && normalizedEmployeeId &&
        (options?.historyHandoffId === undefined || hasNativeNotificationHistory()) &&
        deviceId && deviceId !== notificationLocalDeviceId()) {
      // The bridge bounds admission and response separately. A chat deadline
      // started here can expire before native receives the selected card.
      return requestNativeNotificationDeviceAction({ deviceId, signal: readPolicy.signal }, {
        operation: 'readChat', employeeId: normalizedEmployeeId, sessionId: targetSessionId,
        options: { ...(options?.historyHandoffId ? { historyHandoffId: options.historyHandoffId } : {}),
          includeMessages: options?.includeMessages, includeToolExecutions: options?.includeToolExecutions,
          messageLimit: options?.messageLimit, messageOffset: options?.messageOffset, messageCursor: options?.messageCursor },
      });
    }

    // Bound the entire read, including shared authentication repair. Otherwise
    // one stalled read retains its coalescing entry and every later opener joins it.
    const timeoutMs = readPolicy?.timeoutMs ?? 30_000;
    const request = () => {
      const timeout = AbortSignal.timeout(timeoutMs);
      const signal = readPolicy?.signal ? AbortSignal.any([readPolicy.signal, timeout]) : timeout;
      throwIfRequestAborted(signal);
      const pending = makeRequest<GetChatResponse>(isPrivateNativeRuntimeView() ? 'desktop' : this.context, 'GET', scopedPath, undefined, {
        sessionId: targetSessionId,
        // A route refresh must rehydrate from the persisted runtime timeline. Browser HTTP
        // caches can otherwise replay a successful but old transcript long after new messages
        // were committed, which makes the chat appear to jump back in time after refresh.
        cache: 'no-store',
        signal,
        confirmUserWrite: readPolicy?.fresh === true && readPolicy.revalidateAuthorization === true,
        ...(readPolicy?.revalidateAuthorization && deviceId
          ? { protectedChatRead: { deviceId, sessionId: targetSessionId, employeeId: normalizedEmployeeId,
              ...(options?.handoffTarget ? { handoffTarget: options.handoffTarget } : {}) } }
          : {}),
      });
      if (!signal) return pending;
      // Authentication repair may be shared with another reader and must keep
      // running, but this history read still has to release its queue slot.
      return new Promise<GetChatResponse>((resolve, reject) => {
        const cleanup = () => signal.removeEventListener('abort', onAbort);
        const onAbort = () => {
          cleanup();
          reject(signal.reason ?? new DOMException('Request timed out', 'TimeoutError'));
        };
        signal.addEventListener('abort', onAbort, { once: true });
        void pending.then(
          value => {
            cleanup();
            resolve(value);
          },
          error => {
            cleanup();
            reject(error);
          }
        );
      });
    };
    // Permission checks must neither join an older in-flight read nor replay its
    // short-lived result, even when credentials rotate without changing account.
    if (readPolicy?.revalidateAuthorization) {
      if (this.context === 'remote' && !isCustomerHostGuestView() && deviceId && globalThis.crypto?.subtle &&
          !(isNativeRemoteSessionContext() && deviceId === getRemoteDeviceId())) {
        const { requestScopedRemoteJson } = await import('./scoped-remote-request');
        // A route read is durable state. Do not wait for the selected page's mutable
        // native credential bootstrap or pin its handshake to a retained provider.
        return requestScopedRemoteJson<GetChatResponse>(
          { deviceId },
          scopedPath,
          'GET',
          undefined,
          { sessionId: targetSessionId, cache: 'no-store', timeoutMs, signal: readPolicy.signal,
            enrollmentOnly: readPolicy.silentReconnect,
            protectedChatRead: { sessionId: targetSessionId, employeeId: normalizedEmployeeId,
              ...(options?.handoffTarget ? { handoffTarget: options.handoffTarget } : {}) } }
        );
      }
      return request();
    }
    const cacheAccount = getRemoteUserEmail()?.trim().toLowerCase() ?? null;
    const cacheKey = `${this.context}:${scopedPath}`;
    if (!readPolicy?.fresh) {
      const cached = readCachedChat<GetChatResponse>(cacheAccount, cacheKey);
      if (cached) return cached;
    }
    const generation = chatReadGeneration(cacheAccount, targetSessionId);
    const remember = (result: GetChatResponse): GetChatResponse => {
      if (result && result.success !== false) {
        rememberChatRead(cacheAccount, cacheKey, targetSessionId, result, generation);
      }
      return result;
    };
    // A caller-owned cancellation must not abort a different coalesced reader
    // or let a still-running transfer survive that caller's cancellation.
    // A fresh read must not join one that started before the change it confirms.
    if (readPolicy?.signal || readPolicy?.fresh) return request().then(remember);
    // A bounded reader cannot join an older request with an unlimited lifetime.
    return coalesceChatRead(
      `${this.context}:${scopedPath}:${timeoutMs}`,
      request
    ).then(remember);
  }

  /**
   * List all chats.
   */
  async listChats(employeeId: string): Promise<{ chats: Chat[] }> {
    const targetEmployeeId = normalizeRuntimeEmployeeId(employeeId);
    if (!targetEmployeeId) {
      throw new Error('Agent ID is required');
    }
    const basePath = this.getRoutePath(RuntimeApiEndpoint.LIST_CHATS);
    return makeRequest<{ chats: Chat[] }>(this.context, 'GET', basePath);
  }
  /**
   * Search chats.
   */
  async searchChats(params: ChatSearchParams): Promise<{ chats: Chat[] }> {
    const { chats } = await this.listChats(params.employeeId);
    const query = params.query.trim().toLowerCase();
    const filtered =
      query.length === 0
        ? chats
        : chats.filter(chat => {
            const metadata = chat as Chat & {
              agentName?: string;
              lastMessage?: string;
              preview?: string;
            };
            const fields = [
              chat.id,
              chat.title,
              chat.employeeId,
              metadata.agentName,
              metadata.lastMessage,
              metadata.preview,
            ];
            return fields.some(value =>
              String(value ?? '')
                .toLowerCase()
                .includes(query)
            );
          });
    const offset = Math.max(0, params.offset ?? 0);
    const limit = params.limit && params.limit > 0 ? params.limit : filtered.length;
    return { chats: filtered.slice(offset, offset + limit) };
  }

  /** One file of a project's own page, read by its source computer. */
  async readProjectPage(
    scope: { page_id: string; deviceId: string; employeeId: string },
    request: RuntimeApi.ProjectPageRequest
  ) {
    return this.requestEndpoint(RuntimeApiEndpoint.READ_PROJECT_PAGE, {
      input: { ...scope, ...request },
      transport: 'http',
    });
  }

  async listDeviceChatStars(scope: { deviceId: string; employeeId: string; after?: string; chatId?: string }) {
    return this.requestEndpoint(RuntimeApiEndpoint.LIST_DEVICE_CHAT_STARS, {
      input: scope,
      transport: 'http',
    });
  }

  async setDeviceChatStar(scope: { deviceId: string; employeeId: string; chatId: string; starred: boolean; importViewerEmail?: string }) {
    return this.requestEndpoint(RuntimeApiEndpoint.SET_DEVICE_CHAT_STAR, {
      input: scope,
      transport: 'http',
    });
  }

  async getChatViewedUpdate(
    scope: RuntimeApiInput<typeof RuntimeApiEndpoint.GET_CHAT_VIEWED_UPDATE>
  ) {
    return this.requestEndpoint(RuntimeApiEndpoint.GET_CHAT_VIEWED_UPDATE, {
      input: scope,
      transport: 'http',
    });
  }

  async updateChatViewedUpdate(
    scope: RuntimeApiInput<typeof RuntimeApiEndpoint.GET_CHAT_VIEWED_UPDATE>,
    input: Pick<
      RuntimeApiInput<typeof RuntimeApiEndpoint.UPDATE_CHAT_VIEWED_UPDATE>,
      'action' | 'revision' | 'expectedParticipantKey'
    >
  ) {
    return this.requestEndpoint(RuntimeApiEndpoint.UPDATE_CHAT_VIEWED_UPDATE, {
      input: { ...scope, ...input },
      transport: 'http',
    });
  }

  /**
   * Delete a chat.
   */
  async deleteChat(sessionId?: string): Promise<{ success: boolean }> {
    const targetSessionId = sessionId ?? this.sessionId;
    if (!targetSessionId) {
      throw new Error('Session ID is required');
    }

    const path = this.getRoutePath(RuntimeApiEndpoint.DELETE_CHAT, { sessionId: targetSessionId });
    return makeRequest<{ success: boolean }>(this.context, 'DELETE', path, undefined, {
      sessionId: targetSessionId,
    });
  }

  /**
   * Update chat title.
   */
  async updateChatTitle(title: string, sessionId?: string): Promise<{ success: boolean }> {
    const targetSessionId = sessionId ?? this.sessionId;
    if (!targetSessionId) {
      throw new Error('Session ID is required');
    }

    const path = this.getRoutePath(RuntimeApiEndpoint.UPDATE_CHAT_TITLE, {
      sessionId: targetSessionId,
    });
    return makeRequest<{ success: boolean }>(
      this.context,
      'PUT',
      path,
      { title },
      {
        sessionId: targetSessionId,
      }
    );
  }

  // ---------------------------------------------------------------------------
  // Session Control
  // ---------------------------------------------------------------------------

  /**
   * Stop a running chat session.
   */
  async stopChat(
    sessionId: string | undefined,
    options: { source: 'stop_button' | 'voice_stop' }
  ): Promise<StopChatResponse> {
    const targetSessionId = sessionId ?? this.sessionId;
    if (!targetSessionId) {
      throw new Error('Session ID is required');
    }

    phoneStopEpoch++;
    const path = this.getRoutePath(RuntimeApiEndpoint.STOP_CHAT, { sessionId: targetSessionId });
    return makeRequest<StopChatResponse>(this.context, 'POST', path, options, {
      sessionId: targetSessionId,
    });
  }

  async acknowledgeFollowUpSuggestions(
    sessionId: string,
    employeeId: string,
    revision: string,
    deviceId?: string | null
  ): Promise<{ success: boolean }> {
    const chatPath = this.getRoutePath(RuntimeApiEndpoint.GET_CHAT, { sessionId });
    return makeRequest<{ success: boolean }>(
      isPrivateNativeRuntimeView() ? 'desktop' : this.context,
      'POST',
      appendDeviceIdIfProvided(`${chatPath}/follow-up-suggestions/displayed`, deviceId),
      { employeeId, revision },
      { sessionId }
    );
  }

  async updateVoiceMode(
    employeeId: string,
    sessionId: string,
    voiceMode: boolean
  ): Promise<UpdateVoiceModeResponse> {
    const targetEmployeeId = normalizeRuntimeEmployeeId(employeeId);
    const targetSessionId = sessionId.trim();
    if (!targetEmployeeId || !targetSessionId) {
      throw new Error('employeeId and sessionId are required');
    }

    const path = this.getRoutePath(RuntimeApiEndpoint.UPDATE_VOICE_MODE, {
      sessionId: targetSessionId,
    });
    return makeRequest<UpdateVoiceModeResponse>(
      this.context,
      'POST',
      path,
      { employeeId: targetEmployeeId, voiceMode },
      { sessionId: targetSessionId }
    );
  }

  async listAgents(): Promise<ListAgentsOutput> {
    const routePath = this.getRoutePath(RuntimeApiEndpoint.LIST_AGENTS);
    return makeRequest<ListAgentsOutput>(this.context, 'GET', routePath);
  }

  async getAgent(employeeId: string): Promise<ApiAgent | null> {
    const normalizedEmployeeId = normalizeRuntimeEmployeeId(employeeId);
    if (!normalizedEmployeeId) {
      throw new Error('Agent ID is required');
    }

    const routePath = this.getRoutePath(RuntimeApiEndpoint.GET_AGENT, {
      employeeId: normalizedEmployeeId,
    });
    const response = await makeRequest<GetAgentOutput>(this.context, 'GET', routePath);
    return (response?.agent as ApiAgent | undefined) ?? null;
  }

  async getAgentChatConfig(employeeId: string): Promise<GetAgentChatConfigResponse | null> {
    const normalizedEmployeeId = normalizeRuntimeEmployeeId(employeeId);
    if (!normalizedEmployeeId) {
      throw new Error('Agent ID is required');
    }

    const routePath = this.getRoutePath(RuntimeApiEndpoint.GET_AGENT_CHAT_CONFIG, {
      employeeId: normalizedEmployeeId,
    });
    return makeRequest<GetAgentChatConfigResponse>(this.context, 'GET', routePath);
  }

  // ---------------------------------------------------------------------------
  // Session Assets
  // ---------------------------------------------------------------------------

  /**
   * Get live stream state for a session.
   * Returns the persisted state.json with all live stream metadata.
   *
   * Remote surfaces use the single scoped session-assets route and pass employeeId
   * explicitly as request scope. Desktop-local runtime continues to use the
   * agent-scoped route.
   */
  async getLiveStreamState(
    sessionId: string,
    employeeId: string,
    deviceId?: string | null
  ): Promise<Record<string, any> | null> {
    const targetEmployeeId = normalizeRuntimeEmployeeId(employeeId ?? this.employeeId ?? null);
    const isScopedRemoteAccessRoute = this.context === 'remote' && hasRemoteAccessContext();
    if (!targetEmployeeId) {
      throw new Error('Agent ID is required');
    }
    const path = this.getRoutePath(RuntimeApiEndpoint.GET_LIVE_STREAM_STATE, {
      employeeId: targetEmployeeId,
      sessionId,
    });

    const fallbackPath = this.getRoutePath(RuntimeApiEndpoint.GET_SESSION_LIVE_STREAMS, {
      sessionId,
    });
    const cacheKey = [
      this.context,
      deviceId ?? getRemoteDeviceId() ?? '',
      targetEmployeeId,
      sessionId,
    ].join(':');
    const cachedRequest = liveStreamStateRequestCache.get(cacheKey);
    if (cachedRequest && cachedRequest.expiresAt > Date.now()) {
      return cachedRequest.request;
    }

    const request = (async (): Promise<Record<string, any> | null> => {
      try {
        const scopedStatePath = appendQueryParamIfMissing(path, 'employeeId', targetEmployeeId);
        return await makeRequest<Record<string, any>>(
          this.context,
          'GET',
          appendDeviceIdIfProvided(scopedStatePath, deviceId),
          undefined,
          {
            sessionId,
            transport: 'http',
          }
        );
      } catch {
        if (!isScopedRemoteAccessRoute && !this.isSharedRemoteContext()) {
          return null;
        }
        try {
          const params = new URLSearchParams();
          params.set('employeeId', targetEmployeeId);
          const fallbackRequestPath = `${fallbackPath}?${params.toString()}`;
          const fallbackResponse = await makeRequest<{
            snapshots?: Record<string, any>;
            events?: any[];
          }>(
            this.context,
            'GET',
            appendDeviceIdIfProvided(fallbackRequestPath, deviceId),
            undefined,
            {
              sessionId,
              transport: 'http',
            }
          );
          return fallbackResponse?.snapshots ?? null;
        } catch {
          return null;
        }
      }
    })();
    liveStreamStateRequestCache.set(cacheKey, {
      expiresAt: Date.now() + LIVE_STREAM_STATE_REQUEST_CACHE_MS,
      request,
    });
    window.setTimeout(() => {
      if (liveStreamStateRequestCache.get(cacheKey)?.request === request) {
        liveStreamStateRequestCache.delete(cacheKey);
      }
    }, LIVE_STREAM_STATE_REQUEST_CACHE_MS);
    return request;
  }

  /**
   * Get live stream snapshots/events for a session.
   * Used for hydrating live stream state when loading a session.
   *
   * Remote surfaces hydrate from the single scoped state.json route and pass
   * employeeId explicitly as request scope. Desktop-local runtime uses the
   * agent-scoped snapshot endpoint.
   *
   * @returns { events: LiveStream[], snapshots: Record<string, LiveStream> } or null
   */
  async getLiveStreamSnapshots(
    sessionId: string,
    employeeId: string,
    options?: LiveStreamSnapshotQueryOptions,
    deviceId?: string | null
  ): Promise<{ events?: any[]; snapshots?: Record<string, any> } | null> {
    const targetEmployeeId = normalizeRuntimeEmployeeId(employeeId ?? this.employeeId ?? null);
    const isScopedRemoteAccessRoute = this.context === 'remote' && hasRemoteAccessContext();
    if (!targetEmployeeId) {
      throw new Error('Agent ID is required');
    }
    if (this.isSharedRemoteContext() || isScopedRemoteAccessRoute) {
      const state = await this.getLiveStreamState(sessionId, targetEmployeeId, deviceId);
      return state ? { events: [], snapshots: state } : null;
    } else {
      // Desktop and agent-bound remote sessions: use full snapshots endpoint.
      if (!targetEmployeeId) {
        throw new Error('Agent ID is required');
      }

      const path = this.getRoutePath(RuntimeApiEndpoint.GET_SESSION_LIVE_STREAMS, {
        sessionId,
      });
      const params = new URLSearchParams();
      params.set('employeeId', targetEmployeeId);
      const eventTail =
        typeof options?.tail === 'number' && Number.isFinite(options.tail) && options.tail > 0
          ? Math.floor(options.tail)
          : DEFAULT_LIVE_STREAM_EVENT_TAIL;
      params.set('tail', String(eventTail));
      if (
        typeof options?.since === 'number' &&
        Number.isFinite(options.since) &&
        options.since > 0
      ) {
        params.set('since', String(Math.floor(options.since)));
      }
      if (typeof options?.includeSnapshots === 'boolean') {
        params.set('includeSnapshots', options.includeSnapshots ? 'true' : 'false');
      }
      const pathWithQuery = params.size > 0 ? `${path}?${params.toString()}` : path;

      try {
        return await makeRequest<{ events?: any[]; snapshots?: Record<string, any> }>(
          this.context,
          'GET',
          appendDeviceIdIfProvided(pathWithQuery, deviceId)
        );
      } catch {
        return null;
      }
    }
  }

  // ---------------------------------------------------------------------------
  // Authentication
  // ---------------------------------------------------------------------------

  /**
   * Check authentication status.
   */
  async checkAuth(
    _requestedSessionId?: string,
    options?: { signal?: AbortSignal }
  ): Promise<AuthCheckResponse> {
    throwIfRequestAborted(options?.signal);
    const forceScopedRemoteAuth = typeof window !== 'undefined' && hasRemoteAccessContext();
    const effectiveContext: ChatContext = forceScopedRemoteAuth ? 'remote' : this.context;
    if (effectiveContext !== 'remote' && isElectronDesktopContext()) {
      // The local Electron renderer is already inside the authenticated desktop
      // runtime. There is no local `/auth` surface, and retrying that remote-only
      // route creates an error/toast loop that can saturate the renderer.
      return { authenticated: true };
    }
    const routePath = effectiveContext === 'remote' && getRemoteSessionToken()
      ? this.getRoutePath(RuntimeApiEndpoint.CHECK_ESTABLISHED_REMOTE_AUTH)
      : this.getRoutePath(RuntimeApiEndpoint.CHECK_AUTH);
    const path = routePath;
    const pathWithSession = (() => {
      if (typeof window === 'undefined') {
        return path;
      }
      if (forceScopedRemoteAuth) {
        return path;
      }
      if (!this.isSharedRemoteContext()) {
        return path;
      }
      return path;
    })();
    let registeredAuthInflightKey: string | null = null;
    try {
      const shouldUseLightweightSharedAuth =
        this.isSharedRemoteContext() && !forceScopedRemoteAuth && !this.hasScopedRemoteContext();
      const authPath = shouldUseLightweightSharedAuth
        ? appendQueryParamIfMissing(pathWithSession, 'lightweight', '1')
        : pathWithSession;
      const scopedAuthPath = authPath;
      const establishedToken = effectiveContext === 'remote' && !shouldUseLightweightSharedAuth
        ? getRemoteSessionToken()
        : null;
      // Callers with an abort signal (the stream viewer primes auth this way) share the
      // same cached and in-flight check; their signal only ends their own wait.
      const authCacheKey = shouldUseLightweightSharedAuth
        ? getPublicAuthCacheKey(scopedAuthPath)
        : establishedToken
          ? ['established', getPublicAuthCacheKey(scopedAuthPath), establishedToken,
              getRemoteUserEmail()?.trim().toLowerCase() ?? ''].join('\n')
          : null;
      if (authCacheKey) {
        const cached = publicAuthCheckCache.get(authCacheKey);
        if (cached && cached.expiresAt > Date.now()) {
          return cached.response;
        }
        if (cached) {
          publicAuthCheckCache.delete(authCacheKey);
        }
        const inflight = publicAuthCheckInflight.get(authCacheKey);
        if (inflight) {
          return await raceRequestAbort(inflight, options?.signal);
        }
      }

      const requestPromise = makeRequest<AuthCheckResponse>(
        effectiveContext,
        'GET',
        scopedAuthPath,
        undefined,
        authCacheKey ? undefined : options
      );
      if (authCacheKey) {
        publicAuthCheckInflight.set(authCacheKey, requestPromise);
        registeredAuthInflightKey = authCacheKey;
        // An aborted first caller leaves the shared check running for the others.
        requestPromise.catch(() => undefined);
      }

      const response = await raceRequestAbort(requestPromise, options?.signal);
      throwIfRequestAborted(options?.signal);
      if (authCacheKey && (establishedToken ? response.authenticated === true : response.authenticated !== false)) {
        publicAuthCheckCache.set(authCacheKey, {
          expiresAt: Date.now() + (establishedToken ? ESTABLISHED_AUTH_CACHE_TTL_MS : PUBLIC_AUTH_CACHE_TTL_MS),
          response,
        });
      }
      if (this.isSharedRemoteContext() && response.sessionId) {
        setPublicChatAuthSessionId(response.sessionId);
        if (response.sessionOwnerSessionId && response.sessionOwnerToken) {
          setPublicChatSessionOwnerToken(
            response.sessionOwnerSessionId,
            response.sessionOwnerToken
          );
        }
      }
      return response;
    } catch (err: any) {
      if (err.status === 401 && this.isSharedRemoteContext()) {
        const authMode = err?.body?.authMode === 'email' ? err.body.authMode : null;
        const requiresEmail = err?.body?.requiresEmail === true;
        const allowedEmailPatterns = Array.isArray(err?.body?.allowedEmailPatterns)
          ? err.body.allowedEmailPatterns.filter(
              (value: unknown): value is string =>
                typeof value === 'string' && value.trim().length > 0
            )
          : undefined;

        if (authMode === 'email' || requiresEmail) {
          return {
            authenticated: false,
            ...(authMode ? { authMode } : {}),
            ...(requiresEmail ? { requiresEmail: true } : {}),
            ...(allowedEmailPatterns && allowedEmailPatterns.length > 0
              ? { allowedEmailPatterns }
              : {}),
          };
        }

        return { authenticated: false };
      }
      throw err;
    } finally {
      if (registeredAuthInflightKey) {
        publicAuthCheckInflight.delete(registeredAuthInflightKey);
      }
    }
  }

  // ---------------------------------------------------------------------------
  // SSE Stream URLs
  // ---------------------------------------------------------------------------

  /**
   * Get the URL for the active sessions SSE stream.
   * Used by sseSubscriptionManager to subscribe to session updates.
   */
  getActiveSessionsStreamUrl(_employeeId?: string | null, scope?: { deviceId: string }): string {
    const basePath = this.getRoutePath(RuntimeApiEndpoint.ACTIVE_CHATS_STREAM);
    const path = scope ? withRemoteDeviceContext(basePath, scope) : basePath;
    return buildUrlForContext(this.context, path, { skipRemoteContext: Boolean(scope) });
  }

  getTaskChangesStreamUrl(scope?: { deviceId: string }): string {
    let path = appendQueryParamIfMissing(
      this.getRoutePath(RuntimeApiEndpoint.ACTIVE_CHATS_STREAM),
      'tasksOnly',
      'true'
    );
    if (scope) {
      path = withRemoteDeviceContext(path, scope);
    }
    return buildUrlForContext(this.context, path, { skipRemoteContext: Boolean(scope) });
  }

  /**
   * Get the URL for session events SSE stream.
   * Used by sessionEventsManager to subscribe to individual session events.
   */
  getSessionEventsStreamUrl(
    sessionId: string,
    employeeId?: string | null,
    scope?: { deviceId: string }
  ): string {
    const targetEmployeeId = normalizeRuntimeEmployeeId(employeeId ?? this.employeeId ?? null);
    const basePath = this.getRoutePath(RuntimeApiEndpoint.SESSION_EVENTS_STREAM, { sessionId });
    const scopedBasePath = targetEmployeeId
      ? appendQueryParamIfMissing(basePath, 'employeeId', targetEmployeeId)
      : basePath;
    const path = scope ? withRemoteDeviceContext(scopedBasePath, scope) : scopedBasePath;
    return buildUrlForContext(this.context, path, { skipRemoteContext: Boolean(scope) });
  }

  /**
   * Get the URL for provider invocation streaming.
   * Used by useProviderInvocationStream for chat responses.
   *
   * @param employeeId - Deprecated. Provider stream agent scope is sent in the request body.
   */
  getProviderStreamUrl(_employeeId?: string | null): string {
    const endpoint = RuntimeApiEndpoint.PROVIDER_STREAM_PUBLIC;
    const path = this.getRoutePath(endpoint);
    // The session is supplied by the POST body; do not bake the selector into this URL.
    return buildUrlForContext(this.context, path, { skipRemoteContext: true });
  }

  /**
   * Get a stream URL for any path.
   * Used for voice WebSocket and other dynamic endpoints.
   *
   * @param path - The path (e.g., '/voice/ws')
   */
  getStreamUrl(path: string): string {
    return buildUrlForContext(this.context, path);
  }

  async ensureRemoteSessionEncryptionReady(options?: {
    source?: string;
    requireSessionToken?: boolean;
  }): Promise<RemoteSessionEncryptionStatus> {
    if (!this.isRemote()) {
      return { ready: true, e2eEnabled: false, aesKeyBase64: null };
    }

    const source = options?.source ?? 'runtime-api';
    const assertRequestScope = captureRemoteScope();
    const repairEncryption = async (reason: string) => {
      assertRequestScope();
      const repaired = await repairRemoteSessionAuth(this.context, reason, '/auth/session').catch(() => false);
      assertRequestScope();
      return repaired;
    };
    // Every remote device route uses the verified endpoint session, including
    // device-scoped mobile/workspace surfaces. Route classification is not crypto readiness.
    let sessionToken = getRemoteSessionToken();
    if (!sessionToken && isMobileRemoteEmbedContext()) {
      await requestMobileRemoteSessionMaterial();
      sessionToken = getRemoteSessionToken();
    }
    if (options?.requireSessionToken !== false && !sessionToken) {
      if (await repairEncryption('missing_session')) sessionToken = getRemoteSessionToken();
    }
    if (options?.requireSessionToken !== false && !sessionToken) {
      return {
        ready: false,
        e2eEnabled: false,
        aesKeyBase64: null,
        reason: 'no_encryption_key',
      };
    }

    {
      const identityAccount = getRemoteUserEmail()?.trim().toLowerCase();
      const identityDeviceId = getRemoteDeviceId();
      if (!identityAccount || !identityDeviceId) {
        throw new Error('Account-scoped device identity is required');
      }
      const assertIdentityScope = () => {
        if (getRemoteUserEmail()?.trim().toLowerCase() !== identityAccount ||
            getRemoteDeviceId() !== identityDeviceId) {
          throw new Error('Remote account or device changed during identity verification');
        }
      };
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 5000);
      let payload: any = null;
      try {
        const response = await this.fetchRaw('GET', '/auth/session', undefined, {
          cache: 'no-store',
          signal: controller.signal,
        });
        if (!response.ok) {
          console.warn('[RuntimeAPI] Failed to fetch remote auth for encryption readiness:', {
            status: response.status,
            source,
          });
          return {
            ready: false,
            e2eEnabled: false,
            aesKeyBase64: null,
            reason: 'no_encryption_key',
          };
        }
        payload = await response.json().catch(() => null);
      } catch (error) {
        console.warn('[RuntimeAPI] Failed to sync remote encryption readiness:', error);
        return {
          ready: false,
          e2eEnabled: false,
          aesKeyBase64: null,
          reason: 'no_encryption_key',
        };
      } finally {
        clearTimeout(timeoutId);
      }

      if (!payload?.authenticated || typeof payload.serverEncryptionPublicKey !== 'string') {
        console.warn('[RuntimeAPI] Remote auth response missing encryption readiness fields', {
          authenticated: payload?.authenticated,
          hasServerKey: typeof payload?.serverEncryptionPublicKey === 'string',
          source,
        });
        return {
          ready: false,
          e2eEnabled: false,
          aesKeyBase64: null,
          reason: 'no_encryption_key',
        };
      }

      const serverKey = payload.serverEncryptionPublicKey.trim();
      const localEncryption = await getEncryptionKeyInfo();
      const localSigning = await remoteSecurity().getSigningKeyInfo();
      assertIdentityScope();
      if (typeof payload.authenticatedEmail !== 'string' ||
          payload.authenticatedEmail.trim().toLowerCase() !== identityAccount) {
        throw new Error('Remote authentication account mismatch');
      }
      await verifyRemoteBootstrapIdentity(payload, {
        identityScope: JSON.stringify([identityAccount, identityDeviceId]),
        authenticatedEmail: identityAccount,
        deviceId: identityDeviceId, sessionId: payload.remoteSessionId || payload.sessionId || '',
        sessionToken: payload.sessionToken || getRemoteSessionToken() || '',
        clientEncryptionPublicKey: localEncryption?.publicKeyBase64 || '',
        clientSigningPublicKey: localSigning?.publicKeyBase64 || '', serverEncryptionPublicKey: serverKey,
      });
      assertIdentityScope();
      if (serverKey.length > 0) {
        const storedKey = await getStoredServerPublicKey().catch(() => null);
        assertIdentityScope();
        if (storedKey !== serverKey) {
          await setServerEncryptionPublicKey(serverKey, true);
          clearDerivedKeyCache();
        }
      }

      const serverStoredClientKey =
        typeof payload.clientEncryptionPublicKey === 'string'
          ? payload.clientEncryptionPublicKey.trim()
          : '';
      if (serverStoredClientKey && !isMobileRemoteEmbedContext()) {
        const clientKeyInfo = await getEncryptionKeyInfo().catch(() => null);
        if (clientKeyInfo && clientKeyInfo.publicKeyBase64 !== serverStoredClientKey) {
          console.warn('[RuntimeAPI] Client encryption key mismatch', {
            source,
            clientKeyPrefix: clientKeyInfo.publicKeyBase64.slice(0, 20),
            serverKeyPrefix: serverStoredClientKey.slice(0, 20),
          });
          if (!await repairEncryption('client_key_mismatch')) {
            return {
              ready: false,
              e2eEnabled: false,
              aesKeyBase64: null,
              reason: 'client_key_mismatch',
            };
          }
        }
      }
    }

    let e2eEnabled = await isE2EEncryptionReady();
    if (!e2eEnabled && isMobileRemoteEmbedContext()) {
      await requestMobileRemoteSessionMaterial();
      e2eEnabled = await isE2EEncryptionReady();
    }
    if (!e2eEnabled && await repairEncryption('no_encryption_key')) {
      e2eEnabled = await isE2EEncryptionReady();
    }
    if (!e2eEnabled) {
      return {
        ready: false,
        e2eEnabled: false,
        aesKeyBase64: null,
        reason: 'no_encryption_key',
      };
    }

    const aesKeyBase64 = await getDerivedAesKeyBase64().catch((error: unknown) => {
      console.warn('[RuntimeAPI] Failed to export remote AES key for native voice:', error);
      return null;
    });
    return {
      ready: true,
      e2eEnabled,
      aesKeyBase64,
    };
  }

  // ---------------------------------------------------------------------------
  // Request Headers
  // ---------------------------------------------------------------------------

  /**
   * Build request headers for API calls.
   *
   * This is the single source of truth for building headers that include:
   * - OAuth authorization (Authorization)
   * - 2FA session token (X-Aglit-Remote-Session)
   * - Request signing for mutations (x-aglit-request-nonce, x-aglit-request-signature)
   *
   * Use this instead of manually building headers to ensure consistency.
   *
   * @param method - HTTP method (GET, POST, etc.)
   * @param body - Request body (used for signing mutations)
   * @param options - Additional options
   */
  async getRequestHeaders(
    method: string,
    body?: any,
    options?: { employeeId?: string; contentType?: string; sessionId?: string; path?: string }
  ): Promise<Record<string, string>> {
    if (this.context === 'remote' && options?.path && !isPublicAuthPath(options.path)) {
      await ensureFreshRemoteSessionBindingForRequest(this.context, options.path);
      await waitForStableRemoteSessionCredentials(
        this.context,
        options.path,
        'headers-before-protected-request'
      );
    }
    const headers = await buildHeaders(this.context, options?.path ?? '', method, body, {
      sessionId: options?.sessionId,
    });

    // Override Content-Type if specified
    if (options?.contentType) {
      headers['Content-Type'] = options.contentType;
    }

    // Agent identity for request bodies is carried in the typed payload. Encrypted
    // remote payloads also expose it as top-level body metadata so middleware can
    // resolve the agent before decrypting the protected payload.

    return headers;
  }

  // ---------------------------------------------------------------------------
  // Messaging
  // ---------------------------------------------------------------------------

  /**
   * Send a message to the chat.
   *
   * Note: This returns a streaming response. For full streaming support,
   * use the dedicated streaming methods in useChatDialogController.
   */
  async sendMessage(
    message: string,
    employeeId: string,
    sessionId?: string,
    options?: {
      attachments?: SendMessageAttachmentInput[] | null;
      deviceId?: string | null;
      clientMessageId?: string | null;
      signal?: AbortSignal;
    }
  ): Promise<{ success: boolean; sessionId?: string }> {
    const targetEmployeeId = normalizeRuntimeEmployeeId(employeeId ?? this.employeeId);
    const targetSessionId = sessionId ?? this.sessionId;
    if (!targetEmployeeId) {
      throw new Error('Agent ID is required for sending messages');
    }

    const requestBody: RuntimeSendMessageRequestBody = {
      employeeId: targetEmployeeId,
      query: message,
      message,
    };
    if (targetSessionId) {
      requestBody.sessionId = targetSessionId;
    }
    const clientMessageId = options?.clientMessageId?.trim();
    if (clientMessageId) {
      (
        requestBody as RuntimeSendMessageRequestBody & { queuedMessageId?: string }
      ).queuedMessageId = clientMessageId;
    }
    if (Array.isArray(options?.attachments) && options.attachments.length > 0) {
      requestBody.attachments = options.attachments.map(attachment => ({
        name: attachment.name,
        mimeType: attachment.mimeType,
        size: attachment.size,
        base64: attachment.base64,
        ...(attachment.appId ? { appId: attachment.appId } : {}),
        ...(attachment.appName ? { appName: attachment.appName } : {}),
        ...(attachment.windowId ? { windowId: attachment.windowId } : {}),
        ...(attachment.tabId ? { tabId: attachment.tabId } : {}),
        ...(attachment.tabName ? { tabName: attachment.tabName } : {}),
        ...(attachment.windowName ? { windowName: attachment.windowName } : {}),
        ...(attachment.appIcon ? { appIcon: attachment.appIcon } : {}),
      }));
    }

    if (this.isSharedRemoteContext()) {
      this.employeeId = targetEmployeeId;
      // Desktop and scoped remote chat both use the provider stream route for sends.
      // The server decides between SSE mode and JSON ack mode based on Accept.
      const basePath = this.getRoutePath(RuntimeApiEndpoint.PROVIDER_STREAM_PUBLIC);
      const path = bindSessionRequestDevice(basePath, targetSessionId, sessionIdForBinding =>
        options?.deviceId?.trim()
          ? { deviceId: options.deviceId, employeeId: targetEmployeeId }
          : readSessionRequestBinding(sessionIdForBinding)
      );
      const response = await makeRequest<{ success?: boolean; sessionId?: string }>(
        this.context,
        'POST',
        path,
        requestBody,
        {
          sessionId: targetSessionId ?? undefined,
          signal: options?.signal,
        }
      );
      const resolvedSessionId =
        typeof response?.sessionId === 'string' && response.sessionId.trim().length > 0
          ? response.sessionId
          : targetSessionId;
      if (resolvedSessionId) {
        this.sessionId = resolvedSessionId;
      }
      return {
        success: response?.success !== false,
        ...(resolvedSessionId ? { sessionId: resolvedSessionId } : {}),
      };
    }

    const basePath = this.getRoutePath(RuntimeApiEndpoint.PROVIDER_STREAM_PUBLIC);
    const path = bindSessionRequestDevice(basePath, targetSessionId, sessionIdForBinding =>
        options?.deviceId?.trim()
          ? { deviceId: options.deviceId, employeeId: targetEmployeeId }
          : readSessionRequestBinding(sessionIdForBinding)
      );
    const response = await makeRequest<{ success?: boolean; sessionId?: string }>(
      this.context,
      'POST',
      path,
      requestBody,
      {
        sessionId: targetSessionId ?? undefined,
        signal: options?.signal,
      }
    );
    const resolvedSessionId =
      typeof response?.sessionId === 'string' && response.sessionId.trim().length > 0
        ? response.sessionId
        : targetSessionId;
    if (resolvedSessionId) {
      this.sessionId = resolvedSessionId;
    }
    return {
      success: response?.success !== false,
      ...(resolvedSessionId ? { sessionId: resolvedSessionId } : {}),
    };
  }

  // ---------------------------------------------------------------------------
  // Queue (User Remote Only)
  // ---------------------------------------------------------------------------

  /**
   * Get queue position for a session (user remote only).
   */
  async getQueuePosition(sessionId?: string): Promise<{ position: number; total: number }> {
    if (!this.isUserRemoteContext()) {
      throw new Error('Queue position is only available in user remote mode');
    }

    const targetSessionId = sessionId ?? this.sessionId;
    if (!targetSessionId) {
      throw new Error('Session ID is required');
    }

    const path = this.getRoutePath(RuntimeApiEndpoint.GET_SESSION_QUEUE, {
      sessionId: targetSessionId,
    });
    return makeRequest<{ position: number; total: number }>(this.context, 'GET', path, undefined, {
      sessionId: targetSessionId,
    });
  }

  async queuePendingMessage(
    sessionId: string,
    message: string,
    options?: { employeeId?: string | null; clientMessageId?: string; deviceId?: string | null; signal?: AbortSignal }
  ): Promise<{ success: boolean; sessionId?: string; queued?: boolean; resumed?: boolean }> {
    const targetSessionId = sessionId.trim();
    const trimmedMessage = message.trim();
    if (!targetSessionId) {
      throw new Error('Session ID is required');
    }
    if (!trimmedMessage) {
      throw new Error('Message is required');
    }

    // Delegators can submit only the idempotent opening text on the stream
    // route. The ordinary pending-message queue requires operator access.
    const delegated = this.context === 'remote' && isDelegatedChat(options?.deviceId, targetSessionId);
    if (mobileNativeRuntimeBridge() || delegated) {
      if (delegated && !options?.clientMessageId) throw new Error('The opening message needs a delivery ID.');
      const deviceId = options?.deviceId?.trim();
      const path = deviceId ? `/chats/stream?deviceId=${encodeURIComponent(deviceId)}` : '/chats/stream';
      return makeRequest<{ success: boolean; sessionId?: string }>(this.context, 'POST', path, {
        sessionId: targetSessionId,
        query: trimmedMessage,
        ...(options?.employeeId ? { employeeId: options.employeeId } : {}),
        ...(options?.clientMessageId ? { queuedMessageId: options.clientMessageId } : {}),
      }, { sessionId: targetSessionId, signal: options?.signal, remoteTunnelRetryLimit: 0 });
    }

    const basePath = this.getRoutePath(RuntimeApiEndpoint.QUEUE_PENDING_MESSAGE, {
      sessionId: targetSessionId,
    });
    const path = withRemoteDeviceContext(basePath, { deviceId: options?.deviceId });
    return makeRequest<{
      success: boolean;
      sessionId?: string;
      queued?: boolean;
      resumed?: boolean;
    }>(
      this.context,
      'POST',
      path,
      {
        message: trimmedMessage,
        ...(options?.employeeId ? { employeeId: options.employeeId } : {}),
        ...(options?.clientMessageId ? { clientMessageId: options.clientMessageId } : {}),
      },
      {
        sessionId: targetSessionId,
        signal: options?.signal,
        remoteTunnelRetryLimit: 0,
      }
    );
  }

  // ---------------------------------------------------------------------------
  // Generic Fetch
  // ---------------------------------------------------------------------------

  /**
   * Execute a tool via MCP format.
   *
   * Remote surfaces use the generated scoped `/tools/execute` route. The
   * remote-access server resolves the agent from signed request context,
   * workspace metadata, or request body instead of exposing routing decisions
   * to page code.
   */
  async executeTool<T = any>(
    request: ToolExecutionRequest,
    employeeId?: string,
    deviceId?: string | null,
    options?: RuntimeRequestOptions
  ): Promise<T> {
    const runtime = getRemoteRuntime();
    const isWorkspaceScopedRemote = this.context === 'remote' && hasRemoteWorkspaceContext(runtime);
    const requestedEmployeeId = normalizeRuntimeEmployeeId(employeeId);
    const resolvedEmployeeId = requestedEmployeeId ??
      (this.context !== 'remote' ? normalizeRuntimeEmployeeId((await this.listAgents()).installedEmployeeId) : null);
    if (this.context !== 'remote' && !resolvedEmployeeId)
      throw new Error('Installed employee identity unavailable');
    const resolvedContextEmployeeId = normalizeRuntimeEmployeeId(request.context?.employeeId);
    const effectiveContextEmployeeId =
      requestedEmployeeId ??
      resolvedContextEmployeeId ??
      (!isWorkspaceScopedRemote ? resolvedEmployeeId : null);
    const requestContext: ToolExecutionRequest['context'] = {
      ...request.context,
    };
    if (effectiveContextEmployeeId) {
      requestContext.employeeId = effectiveContextEmployeeId;
    }
    const requestWithAgentContext: ToolExecutionRequest = {
      ...request,
      context: requestContext,
    };

    if (this.context === 'remote') {
      const toolPath = this.getRoutePath(RuntimeApiEndpoint.EXECUTE_TOOL_PUBLIC);
      const targetDeviceId = deviceId?.trim();
      const basePath = targetDeviceId
        ? withRemoteDeviceContext(toolPath, { deviceId: targetDeviceId })
        : bindSessionRequestDevice(toolPath, options?.sessionId || request.context?.sessionId);
      const args = request.params.arguments as {
        action?: string; complete_session_id?: string; status?: string; resolution?: string;
        taskId?: string; __userInitiated?: boolean;
      } | undefined;
      const sessionId = requestContext.sessionId;
      // The generated transport schema only declares stream and session keys.
      // Require the UI executor's explicit read policy at runtime.
      const policy = request._meta as { source?: unknown; persistExecution?: unknown } | undefined;
      if (targetDeviceId && targetDeviceId !== notificationLocalDeviceId() && hasNativeNotificationReview() &&
          requestedEmployeeId && sessionId && policy?.source === 'user' &&
          policy.persistExecution === false && args?.__userInitiated === true) {
        const allowed = ['action', '__userInitiated', 'x_aglit_ai_tool_reason'];
        const scope = { deviceId: targetDeviceId, signal: options?.signal };
        if (request.params.name === 'p1_task' && args.action === 'get' && args.taskId &&
            Object.keys(args).every(key => key === 'taskId' || allowed.includes(key))) {
          return requestNativeNotificationDeviceAction<T>(scope, {
            operation: 'readReviewTask', employeeId: requestedEmployeeId, sessionId, taskId: args.taskId,
          });
        }
        if (request.params.name === 'p1_todo' && args.action === 'view' &&
            Object.keys(args).every(key => allowed.includes(key))) {
          return requestNativeNotificationDeviceAction<T>(scope, {
            operation: 'readReviewTodos', employeeId: requestedEmployeeId, sessionId,
          });
        }
      }
      if (targetDeviceId && request.params.name === 'p1_task') {
        const cancelling = args?.action === 'cancel' && Boolean(args.complete_session_id);
        const completing = args?.action === 'update' && args.status === 'completed' && args.resolution === 'completed';
        if (cancelling || completing) {
          const { hasNativeDeviceTaskCancel, hasNativeNotificationDeviceActions } =
            await import('@aglit-ai/public-api-client/browser-native-bootstrap');
          if (cancelling ? hasNativeDeviceTaskCancel() : hasNativeNotificationDeviceActions()) {
            const { requestScopedRemoteJson } = await import('./scoped-remote-request');
            return requestScopedRemoteJson<T>({ deviceId: targetDeviceId }, basePath, 'POST', requestWithAgentContext, options);
          }
        }
      }
      return this.fetchJson<T>('POST', basePath, requestWithAgentContext,
        request.params.name === 'p1_task' && args?.action === 'list'
          ? { ...options, operationsFamily: 'tasks' } : options);
    }

    const path = this.getRoutePath(RuntimeApiEndpoint.EXECUTE_AGENT_TOOL, {
      employeeId: resolvedEmployeeId!,
    });

    // On the phone, another employee's computer is selected by device; the
    // native runtime forwards it through the verified device route.
    const scopedPath = mobileNativeRuntimeBridge() && deviceId?.trim()
      ? withRemoteDeviceContext(path, { deviceId })
      : path;
    return this.fetchJson<T>('POST', scopedPath, requestWithAgentContext, options);
  }

  async listApprovalOversight(
    sessionId: string,
    employeeId: string,
    scope: { deviceId: string; signal?: AbortSignal }
  ): Promise<RuntimeApi.ListApprovalOversightOutput> {
    if (hasNativeNotificationAttention() && scope.deviceId !== notificationLocalDeviceId()) {
      return requestNativeNotificationDeviceAction(scope, { operation: 'listApprovals', employeeId, sessionId });
    }
    const path = this.getRoutePath(RuntimeApiEndpoint.LIST_APPROVAL_OVERSIGHT, { sessionId });
    const url = new URL(path, 'https://aglit.invalid');
    url.searchParams.set('employeeId', employeeId);
    url.searchParams.set('deviceId', scope.deviceId);
    return makeRequest(this.context, 'GET', url.pathname + url.search, undefined, { sessionId, signal: scope.signal });
  }

  async decideApprovalOversight(
    row: RuntimeApi.ApprovalOversightApproval,
    action: 'approve' | 'reject',
    reason?: string
  ): Promise<RuntimeApi.ApprovalOversightDecisionResult> {
    if (this.context !== 'remote') {
      return {
        id: row.id,
        status: 'denied',
        message: 'Reopen the original chat on its owning device.',
      };
    }
    if (hasNativeNotificationAttention() && row.deviceId !== notificationLocalDeviceId()) {
      return requestNativeNotificationDeviceAction({ deviceId: row.deviceId }, {
        operation: 'decideApproval', employeeId: row.employeeId, sessionId: row.sessionId,
        approvalId: row.id, action, ...(action === 'reject' && reason ? { reason } : {}),
      });
    }
    const path = this.getRoutePath(RuntimeApiEndpoint.DECIDE_APPROVAL_OVERSIGHT, {
      sessionId: row.sessionId,
    });
    const url = new URL(path, 'https://aglit.invalid');
    url.searchParams.set('employeeId', row.employeeId);
    url.searchParams.set('deviceId', row.deviceId);
    // The explicit device takes the same scoped transport as the inventory read.
    return makeRequest(
      this.context,
      'POST',
      url.pathname + url.search,
      { id: row.id, action, ...(action === 'reject' && reason ? { reason } : {}) },
      { sessionId: row.sessionId }
    );
  }

  async approvePendingTool(
    toolExecutionId: string,
    options?: {
      employeeId?: string;
      sessionId?: string;
      reason?: string;
      manualActionId?: string;
      userInputAnswers?: import('@aglit-ai/types').NativeUserInputAnswers;
      ownerScope?: ApprovalOwnerScope;
    }
  ): Promise<PendingToolApprovalResponse> {
    const normalizedToolExecutionId = toolExecutionId.trim();
    if (!normalizedToolExecutionId) {
      throw new Error('Tool execution ID is required');
    }

    const targetEmployeeId = normalizeRuntimeEmployeeId(
      options?.employeeId ?? (this.context === 'remote' ? undefined : this.employeeId)
    );
    if (this.context === 'remote' && !targetEmployeeId) {
      throw new Error('Agent ID is required to approve a remote tool');
    }

    const deviceId = options?.ownerScope?.deviceId;
    if (hasNativeNotificationAttention() && deviceId && deviceId !== notificationLocalDeviceId() &&
        options?.userInputAnswers && options.sessionId && targetEmployeeId) {
      return requestNativeNotificationDeviceAction({ deviceId }, {
        operation: 'answerQuestion', approvalId: normalizedToolExecutionId, employeeId: targetEmployeeId,
        sessionId: options.sessionId, answers: options.userInputAnswers,
      });
    }

    const path = this.withRemoteApprovalScope(
      this.getRoutePath(RuntimeApiEndpoint.APPROVE_TOOL_PUBLIC, {
        toolExecutionId: normalizedToolExecutionId,
      }),
      options?.sessionId,
      options?.ownerScope,
      targetEmployeeId
    );
    return makeRequest<PendingToolApprovalResponse>(
      this.context,
      'POST',
      path,
      {
        ...(targetEmployeeId ? { employeeId: targetEmployeeId } : {}),
        ...(options?.sessionId ? { targetSessionId: options.sessionId } : {}),
        ...(options?.reason ? { reason: options.reason } : {}),
        ...(options?.manualActionId ? { manualActionId: options.manualActionId } : {}),
        ...(options?.userInputAnswers ? { userInputAnswers: options.userInputAnswers } : {}),
      },
      {
        sessionId: options?.sessionId,
      }
    );
  }

  async rejectPendingTool(
    toolExecutionId: string,
    options: {
      employeeId?: string;
      sessionId?: string;
      reason: string;
      ownerScope?: ApprovalOwnerScope;
    }
  ): Promise<{ success: boolean }> {
    const normalizedToolExecutionId = toolExecutionId.trim();
    if (!normalizedToolExecutionId) {
      throw new Error('Tool execution ID is required');
    }

    const targetEmployeeId = normalizeRuntimeEmployeeId(
      options.employeeId ?? (this.context === 'remote' ? undefined : this.employeeId)
    );
    if (this.context === 'remote' && !targetEmployeeId) {
      throw new Error('Agent ID is required to reject a remote tool');
    }

    const path = this.withRemoteApprovalScope(
      this.getRoutePath(RuntimeApiEndpoint.REJECT_TOOL_PUBLIC, {
        toolExecutionId: normalizedToolExecutionId,
      }),
      options.sessionId,
      options.ownerScope,
      targetEmployeeId
    );
    return makeRequest<{ success: boolean }>(
      this.context,
      'POST',
      path,
      {
        ...(targetEmployeeId ? { employeeId: targetEmployeeId } : {}),
        ...(options.sessionId ? { targetSessionId: options.sessionId } : {}),
        reason: options.reason,
      },
      {
        sessionId: options.sessionId,
      }
    );
  }

  async approveAllPendingTools(
    sessionId: string,
    options?: { employeeId?: string; reason?: string; skipTouchId?: boolean }
  ): Promise<{ success: boolean }> {
    const normalizedSessionId = sessionId.trim();
    if (!normalizedSessionId) {
      throw new Error('Session ID is required');
    }

    const targetEmployeeId = normalizeRuntimeEmployeeId(
      options?.employeeId ?? (this.context === 'remote' ? undefined : this.employeeId)
    );
    if (this.context === 'remote' && !targetEmployeeId) {
      throw new Error('Agent ID is required to approve remote tools');
    }

    const path = this.withRemoteApprovalScope(
      this.getRoutePath(RuntimeApiEndpoint.APPROVE_ALL_TOOLS_PUBLIC),
      normalizedSessionId
    );
    return makeRequest<{ success: boolean }>(
      this.context,
      'POST',
      path,
      {
        ...(targetEmployeeId ? { employeeId: targetEmployeeId } : {}),
        sessionId: normalizedSessionId,
        ...(options?.reason ? { reason: options.reason } : {}),
        ...(options?.skipTouchId ? { skipTouchId: true } : {}),
      },
      {
        sessionId: normalizedSessionId,
      }
    );
  }

  /**
   * Make a request using a typed chat API endpoint and route params.
   */
  async requestEndpoint<K extends RuntimeApiEndpointType>(
    endpoint: K,
    options: {
      input: RuntimeApiInput<K>;
      query?: RuntimeApiQueryParams;
      sessionId?: string;
      headers?: Record<string, string>;
      cache?: RequestCache;
      signal?: AbortSignal;
      transport?: 'auto' | 'http';
      keepalive?: boolean;
    }
  ): Promise<RuntimeApiOutput<K>>;
  async requestEndpoint<T = any>(
    endpoint: RuntimeApiEndpointType,
    options: {
      input?: RuntimeApiInput<RuntimeApiEndpointType>;
      method?: string;
      remoteAuthProbe?: boolean;
      params?: Record<string, string>;
      body?: unknown;
      sessionId?: string;
      query?: Record<string, string | number | boolean | null | undefined>;
      headers?: Record<string, string>;
      cache?: RequestCache;
      signal?: AbortSignal;
      transport?: 'auto' | 'http';
      keepalive?: boolean;
    } = {}
  ): Promise<T> {
    if ('input' in options) {
      const { input, query, sessionId, headers, cache, signal, transport, keepalive } = options as {
        input: RuntimeApiInput<typeof endpoint>;
        query?: RuntimeApiQueryParams;
        sessionId?: string;
        headers?: Record<string, string>;
        cache?: RequestCache;
        signal?: AbortSignal;
        transport?: 'auto' | 'http';
        keepalive?: boolean;
      };
      const client = createRuntimeApiClient({
        context: this.context === 'remote' ? 'remote' : undefined,
      });
      const prepared = client.prepare(endpoint, input, { query });
      const inputRecord = (input ?? {}) as Record<string, unknown>;
      const resolvedSessionId =
        sessionId ??
        (typeof inputRecord.sessionId === 'string' ? inputRecord.sessionId : undefined) ??
        extractSessionIdFromPath(prepared.path) ??
        extractSessionIdFromRequestBody(prepared.body);

      const dispatch = () =>
        makeRequest<RuntimeApiOutput<typeof endpoint>>(
          this.context,
          prepared.method,
          prepared.path,
          prepared.body,
          {
            sessionId: resolvedSessionId ?? undefined,
            headers,
            cache,
            signal,
            transport,
            keepalive,
          }
        );
      if (endpoint === RuntimeApiEndpoint.START_DESKTOP_LIVE_STREAM) {
        return this.coalesceDesktopStreamStart(inputRecord, dispatch) as Promise<T>;
      }
      return dispatch() as Promise<T>;
    }

    const { method, params, body, sessionId, query, headers, cache, signal, transport, remoteAuthProbe } = options;
    let path = this.getRoutePath(endpoint, params);

    if (query && Object.keys(query).length > 0) {
      const queryParams = new URLSearchParams();
      Object.entries(query).forEach(([key, value]) => {
        if (value === undefined || value === null) return;
        queryParams.set(key, String(value));
      });
      path = `${path}?${queryParams.toString()}`;
    }

    const resolvedSessionId =
      sessionId ??
      (params?.sessionId && typeof params.sessionId === 'string' ? params.sessionId : undefined);

    return makeRequest<T>(this.context, method ?? 'GET', path, body, {
      remoteAuthProbe,
      sessionId: resolvedSessionId,
      headers,
      cache,
      signal,
      transport,
    });
  }

  /**
   * Make a signed HTTP request to any path.
   *
   * This is the unified way to make API requests that require authentication
   * and signing. Use this instead of raw fetch() to ensure requests are properly
   * signed when 2FA is enabled.
   *
   * @param method - HTTP method (GET, POST, etc.)
   * @param path - API path (e.g., '/session-assets/sessions/session/...')
   * @param body - Optional request body
   * @returns Parsed JSON response
   */
  async fetchJson<T = any>(
    method: string,
    path: string,
    body?: any,
    options?: RuntimeRequestOptions
  ): Promise<T> {
    return makeRequest<T>(this.context, method, path, body, options);
  }

  async fetchRaw(
    method: string,
    path: string,
    body?: any,
    options?: RuntimeRequestOptions
  ): Promise<Response> {
    return makeRawRequest(this.context, method, path, body, options);
  }
}

// ============================================================================
// Factory Functions
// ============================================================================

/**
 * Create a RuntimeAPI instance with automatic context detection.
 */
export const createRuntimeAPI = (config: RuntimeAPIConfig = {}): RuntimeAPI => {
  return new RuntimeAPI(config);
};

/**
 * Create a RuntimeAPI instance for desktop context.
 */
export const createDesktopRuntimeAPI = (employeeId?: string): RuntimeAPI => {
  return new RuntimeAPI({ context: 'desktop', employeeId });
};

/**
 * Create a RuntimeAPI instance for remote device context.
 */
export const createUserRemoteRuntimeAPI = (employeeId: string): RuntimeAPI => {
  return new RuntimeAPI({ context: 'remote', employeeId });
};

/**
 * Create a RuntimeAPI instance for remote device context.
 */
export const createPublicRemoteRuntimeAPI = (employeeId?: string): RuntimeAPI => {
  return new RuntimeAPI({ context: 'remote', employeeId });
};

// ============================================================================
// Singleton Instance
// ============================================================================

/**
 * Global RuntimeAPI instance with automatic context detection.
 *
 * IMPORTANT: All runtime API calls should go through this singleton or
 * use the factory functions above. This ensures consistent URL generation
 * across desktop and remote contexts.
 *
 * Usage:
 * - For URL generation: runtimeAPI.getActiveSessionsStreamUrl(), runtimeAPI.getSessionEventsStreamUrl(sessionId)
 * - For API calls: runtimeAPI.initSession(), runtimeAPI.getChat(), etc.
 * - For auth headers: getRemoteUserAuthHeaders() (re-exported below)
 */
let _runtimeAPIInstance: RuntimeAPI | null = null;

export const getRuntimeAPI = (): RuntimeAPI => {
  const detectedContext = detectContext();
  const detectedEmployeeId = getExplicitEmployeeIdFromLocation();

  if (!_runtimeAPIInstance) {
    _runtimeAPIInstance = new RuntimeAPI({
      context: detectedContext,
      employeeId: detectedEmployeeId,
    });
    return _runtimeAPIInstance;
  }

  if (_runtimeAPIInstance.getContext() !== detectedContext) {
    _runtimeAPIInstance = new RuntimeAPI({
      context: detectedContext,
      employeeId: detectedEmployeeId,
      sessionId: _runtimeAPIInstance.getSessionId(),
    });
    return _runtimeAPIInstance;
  }

  if (detectedEmployeeId && _runtimeAPIInstance.getEmployeeId() !== detectedEmployeeId) {
    _runtimeAPIInstance.setEmployeeId(detectedEmployeeId);
  }

  return _runtimeAPIInstance;
};

/**
 * Shorthand for getRuntimeAPI() - use this in most cases.
 */
export const runtimeAPI = {
  get instance(): RuntimeAPI {
    return getRuntimeAPI();
  },

  // Convenience methods that delegate to the singleton

  getActiveSessionsStreamUrl(employeeId?: string | null, scope?: { deviceId: string }): string {
    return getRuntimeAPI().getActiveSessionsStreamUrl(employeeId ?? null, scope);
  },

  getTaskChangesStreamUrl(scope?: { deviceId: string }): string {
    return getRuntimeAPI().getTaskChangesStreamUrl(scope);
  },

  getSessionEventsStreamUrl(
    sessionId: string,
    employeeId?: string | null,
    scope?: { deviceId: string }
  ): string {
    return getRuntimeAPI().getSessionEventsStreamUrl(sessionId, employeeId, scope);
  },

  getProviderStreamUrl(employeeId?: string | null): string {
    return getRuntimeAPI().getProviderStreamUrl(employeeId);
  },

  /**
   * Get a stream URL for any path.
   * Used for voice session SSE streams and other dynamic endpoints.
   */
  getStreamUrl(path: string): string {
    return getRuntimeAPI().getStreamUrl(path);
  },

  isRemote(): boolean {
    return getRuntimeAPI().isRemote();
  },

  isUserRemoteContext(): boolean {
    return getRuntimeAPI().isUserRemoteContext();
  },

  isSharedRemoteContext(): boolean {
    return getRuntimeAPI().isSharedRemoteContext();
  },

  isTransientRemoteTunnelError(error: unknown): boolean {
    return getRuntimeAPI().isTransientRemoteTunnelError(error);
  },

  hasScopedRemoteContext(): boolean {
    return getRuntimeAPI().hasScopedRemoteContext();
  },

  getContext(): ChatContext {
    return getRuntimeAPI().getContext();
  },

  getRequestHeaders(
    method: string,
    body?: any,
    options?: { employeeId?: string; contentType?: string; sessionId?: string; path?: string }
  ): Promise<Record<string, string>> {
    return getRuntimeAPI().getRequestHeaders(method, body, options);
  },

  // Session asset methods
  getLiveStreamState(
    sessionId: string,
    employeeId: string,
    deviceId?: string | null
  ): Promise<Record<string, any> | null> {
    return getRuntimeAPI().getLiveStreamState(sessionId, employeeId, deviceId);
  },

  getLiveStreamSnapshots(
    sessionId: string,
    employeeId: string,
    options?: LiveStreamSnapshotQueryOptions,
    deviceId?: string | null
  ): Promise<{ events?: any[]; snapshots?: Record<string, any> } | null> {
    return getRuntimeAPI().getLiveStreamSnapshots(sessionId, employeeId, options, deviceId);
  },

  // Generic fetch method
  requestEndpoint(endpoint: RuntimeApiEndpointType, options?: any): Promise<any> {
    return getRuntimeAPI().requestEndpoint(endpoint as any, options as any);
  },

  ensureRemoteSessionEncryptionReady(options?: {
    source?: string;
    requireSessionToken?: boolean;
  }): Promise<RemoteSessionEncryptionStatus> {
    return getRuntimeAPI().ensureRemoteSessionEncryptionReady(options);
  },

  applySecurityBootstrapPayload(
    payload: publicApiClient.PublicApiSecurityBootstrapPayload | null | undefined,
    options: publicApiClient.ApplyPublicApiSecurityBootstrapOptions
  ): Promise<publicApiClient.PublicApiSecurityBootstrapResult> {
    return requireRuntimePublicApiSecurity().applyBootstrapPayload(payload, options);
  },

  commitAuthenticatedSecurityBootstrap(
    payload: publicApiClient.PublicApiSecurityBootstrapPayload,
    options: publicApiClient.CommitPublicApiSecurityBootstrapOptions
  ): Promise<publicApiClient.PublicApiSecurityBootstrapResult> {
    return requireRuntimePublicApiSecurity().commitAuthenticatedBootstrap(payload, options);
  },

  readVerifiedEstablishedAuthPayload(response: Response): publicApiClient.PublicApiSecurityBootstrapPayload {
    const payload = verifiedEstablishedAuthPayloadByResponse.get(response);
    if (!payload) throw new Error('Verified established remote auth response required.');
    return payload;
  },

  authenticateAndCommitSecurityBootstrap(
    options: publicApiClient.PublicApiSecurityAuthenticateAndCommitOptions
  ): Promise<publicApiClient.PublicApiSecurityAuthenticationResult | null> {
    return requireRuntimePublicApiSecurity().authenticateAndCommitBootstrap(options);
  },

  requestMobileRemoteSessionMaterial(options?: { timeoutMs?: number }): Promise<void> {
    return requestMobileRemoteSessionMaterial(getCurrentRemoteDeviceId(), options?.timeoutMs);
  },

  hasSecuritySigningKey(): Promise<boolean> {
    return hasSigningKey();
  },

  hasSecurityEncryptionKey(): Promise<boolean> {
    return requireRuntimePublicApiSecurity().hasEncryptionKey();
  },

  waitForSecurityCredentialUpdate(): Promise<void> {
    const sec = requireRuntimePublicApiSecurity();
    const waiter = (sec as any)?.waitForCredentialUpdate;
    if (typeof waiter === 'function') {
      return waiter.call(sec).catch(() => {});
    }
    return Promise.resolve();
  },

  getSecurityEncryptionKeyInfo(): ReturnType<typeof getEncryptionKeyInfo> {
    return getEncryptionKeyInfo();
  },

  async revokeSecurityEnrollment(deviceId: string): Promise<{ teamDeliveryPending: boolean }> {
    const assertScope = captureRemoteScope();
    if (!getRemoteSessionToken() || getRemoteDeviceId() !== deviceId) {
      throw new Error('Verified session required to revoke this browser enrollment.');
    }
    const response = await makeRawRequest('remote', 'DELETE',
      appendQueryParamIfMissing('/auth/session', 'deviceId', deviceId), undefined, {
        signal: AbortSignal.timeout(8000),
        cache: 'no-store',
      });
    const receipt = response.ok ? await response.json() : null;
    assertScope();
    if (receipt?.revoked !== true || typeof receipt.teamDeliveryPending !== 'boolean') {
      throw new Error('Remote enrollment revocation could not be confirmed.');
    }
    return { teamDeliveryPending: receipt.teamDeliveryPending };
  },

  beginSecuritySignOut(): () => void {
    return remoteSecurity().beginSignOut();
  },

  clearSignedOutSecurityCredentials(): Promise<void> {
    return remoteSecurity().clearCredentialState();
  },

  repairSecurityBinding(reason: string): Promise<boolean> {
    return repairRemoteSessionAuth('remote', reason, '/auth/session');
  },

  async getSharedSecurityRepairFailureReason(): Promise<string | null> {
    if (typeof window === 'undefined') return null;
    const bindingKey = getRepairBindingKey();
    if (remoteSessionRepairInflightBindingKey === bindingKey) {
      await remoteSessionRepairInflight?.catch(() => false);
    }
    const failure = remoteSessionRepairFailures.get(bindingKey);
    return failure !== undefined &&
      getRepairBindingKey() === bindingKey &&
      failure.retryAfter > Date.now() ? failure.reason ?? null : null;
  },

  captureSecurityScope(): () => void { return captureRemoteScope(); },

  async captureRemoteChannelCrypto() {
    const security = remoteSecurity();
    const scope = security.getAuthenticationScopeKey();
    const deviceId = getRemoteDeviceId();
    if (!deviceId) throw new Error('Remote channel device is unavailable');
    const verifiedIdentityFingerprint = readVerifiedDeviceFingerprint(deviceId, JSON.stringify([getRemoteUserEmail()?.trim().toLowerCase(), deviceId]));
    if (!verifiedIdentityFingerprint) throw new Error('Remote channel device identity is unverified');
    const snapshot = await security.captureRemoteSessionCrypto();
    if (security.getAuthenticationScopeKey() !== scope || getRemoteDeviceId() !== deviceId) {
      throw new Error('Remote channel scope changed');
    }
    const assertCurrent = () => {
      if (security.getAuthenticationScopeKey() !== scope) throw new Error('Remote channel scope changed');
    };
    return { verifiedIdentityFingerprint,
      encrypt: async (payload: unknown) => { assertCurrent(); const value = await snapshot.encrypt(payload); assertCurrent(); return value; },
      decrypt: async (envelope: EncryptedPayloadEnvelope) => { assertCurrent(); const value = await snapshot.decrypt(envelope); assertCurrent(); return value; },
    };
  },

  encryptSecurityPayload(payload: unknown): ReturnType<typeof encryptPayload> {
    return encryptPayload(payload);
  },

  decryptSecurityPayloadWithAesKeyBase64(
    envelope: RuntimeEncryptedPayloadEnvelope,
    aesKeyBase64?: string | null
  ): ReturnType<typeof decryptPayloadWithAesKeyBase64> {
    return decryptPayloadWithAesKeyBase64(envelope, aesKeyBase64);
  },

  decryptSecurityPayload(
    envelope: RuntimeEncryptedPayloadEnvelope
  ): ReturnType<typeof decryptPayload> {
    return decryptPayload(envelope);
  },

  decryptSecurityBinary(encryptedData: ArrayBuffer): ReturnType<typeof decryptBinary> {
    return decryptBinary(encryptedData);
  },

  encryptSecurityBinary(data: ArrayBuffer): ReturnType<typeof encryptBinary> {
    return encryptBinary(data);
  },

  isSecurityEncryptedEnvelope(payload: unknown): ReturnType<typeof isEncryptedEnvelope> {
    return isEncryptedEnvelope(payload);
  },

  tryGetSecurityDerivedAesKeyBase64(): ReturnType<typeof tryGetDerivedAesKeyBase64> {
    return tryGetDerivedAesKeyBase64();
  },

  getSecuritySigningHeaders(payload: unknown, proof: RemoteRequestProofContext): ReturnType<typeof getSigningHeaders> {
    return getSigningHeaders(payload, proof);
  },

  importAndStoreSecuritySigningKeyPair(
    userEmail: string,
    privateKeyBase64: string,
    publicKeyBase64: string,
    algorithm?: 'Ed25519' | 'RSA-SHA256'
  ): ReturnType<typeof importAndStoreSigningKeyPair> {
    return importAndStoreSigningKeyPair(userEmail, privateKeyBase64, publicKeyBase64, algorithm);
  },

  signSecurityUrl(url: string): ReturnType<typeof signUrl> {
    if (url.includes('/session-assets/')) {
      return Promise.reject(new Error('Asset URLs are retired; use encrypted asset reads'));
    }
    return signUrl(url);
  },

  securityUrlNeedsSigning(url: string): ReturnType<typeof urlNeedsSigning> {
    return urlNeedsSigning(url);
  },

  setSecurityServerEncryptionPublicKey(
    serverPublicKeyBase64: string
  ): ReturnType<typeof setServerEncryptionPublicKey> {
    return setServerEncryptionPublicKey(serverPublicKeyBase64);
  },

  fetchJson<T = any>(
    method: string,
    path: string,
    body?: any,
    options?: RuntimeRequestOptions
  ): Promise<T> {
    return getRuntimeAPI().fetchJson<T>(method, path, body, options);
  },

  fetchRaw(
    method: string,
    path: string,
    body?: any,
    options?: RuntimeRequestOptions
  ): Promise<Response> {
    return getRuntimeAPI().fetchRaw(method, path, body, options);
  },

  // Session management methods
  listApprovalOversight(sessionId: string, employeeId: string, scope: { deviceId: string; signal?: AbortSignal }) {
    return getRuntimeAPI().listApprovalOversight(sessionId, employeeId, scope);
  },

  decideApprovalOversight(row: RuntimeApi.ApprovalOversightApproval, action: 'approve' | 'reject', reason?: string) {
    return getRuntimeAPI().decideApprovalOversight(row, action, reason);
  },

  initSession(params: InitSessionParams): Promise<InitSessionResponse> {
    return getRuntimeAPI().initSession(params);
  },

  checkAuth(requestedSessionId?: string, options?: { signal?: AbortSignal }): Promise<AuthCheckResponse> {
    return getRuntimeAPI().checkAuth(requestedSessionId, options);
  },

  sendMessage(
    message: string,
    employeeId: string,
    sessionId?: string,
    options?: {
      attachments?: SendMessageAttachmentInput[] | null;
      deviceId?: string | null;
      clientMessageId?: string | null;
      signal?: AbortSignal;
    }
  ): Promise<{ success: boolean; sessionId?: string; error?: string }> {
    return getRuntimeAPI().sendMessage(message, employeeId, sessionId, options);
  },

  stopChat(
    sessionId: string | undefined,
    options: { source: 'stop_button' | 'voice_stop' }
  ): Promise<StopChatResponse> {
    return getRuntimeAPI().stopChat(sessionId, options);
  },

  updateVoiceMode(
    employeeId: string,
    sessionId: string,
    voiceMode: boolean
  ): Promise<UpdateVoiceModeResponse> {
    return getRuntimeAPI().updateVoiceMode(employeeId, sessionId, voiceMode);
  },

  listAgents(): Promise<ListAgentsOutput> {
    return getRuntimeAPI().listAgents();
  },

  getAgent(employeeId: string): Promise<ApiAgent | null> {
    return getRuntimeAPI().getAgent(employeeId);
  },

  getAgentChatConfig(employeeId: string): Promise<GetAgentChatConfigResponse | null> {
    return getRuntimeAPI().getAgentChatConfig(employeeId);
  },

  // Tool execution
  executeTool<T = any>(
    request: any,
    employeeId?: string,
    deviceId?: string | null,
    options?: RuntimeRequestOptions
  ): Promise<T> {
    return getRuntimeAPI().executeTool<T>(request, employeeId, deviceId, options);
  },

  approvePendingTool(
    toolExecutionId: string,
    options?: {
      employeeId?: string;
      sessionId?: string;
      reason?: string;
      manualActionId?: string;
      userInputAnswers?: import('@aglit-ai/types').NativeUserInputAnswers;
    }
  ): Promise<PendingToolApprovalResponse> {
    return getRuntimeAPI().approvePendingTool(toolExecutionId, options);
  },

  rejectPendingTool(
    toolExecutionId: string,
    options: { employeeId?: string; sessionId?: string; reason: string }
  ): Promise<{ success: boolean }> {
    return getRuntimeAPI().rejectPendingTool(toolExecutionId, options);
  },

  approveAllPendingTools(
    sessionId: string,
    options?: { employeeId?: string; reason?: string; skipTouchId?: boolean }
  ): Promise<{ success: boolean }> {
    return getRuntimeAPI().approveAllPendingTools(sessionId, options);
  },
};

// ============================================================================
// Re-exports for Convenience
// ============================================================================

// Re-export auth helpers so consumers don't need to import from config/api
export { getRemoteUserAuthHeaders } from '../config/api';

// Re-export context detection utilities
export { detectContext };
