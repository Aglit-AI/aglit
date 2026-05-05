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
 * - Agent ID resolution (explicit, from subdomain, from query params)
 * - Session ID management
 * - Authentication headers (OAuth, API keys, request signing)
 *
 * USAGE:
 * ------
 * // For URL generation (SSE streams, etc.):
 * import { runtimeAPI } from '@/api/runtime-api';
 *
 * const url = runtimeAPI.getActiveSessionsStreamUrl();
 * const url = runtimeAPI.getSessionEventsStreamUrl(sessionId);
 * const url = runtimeAPI.getProviderStreamUrl(agentId);
 *
 * // For API calls:
 * const api = getRuntimeAPI();
 * await api.initSession({ agentId: 'my-agent' });
 * await api.getChat(sessionId);
 *
 * // For auth headers:
 * import { getRemoteUserAuthHeaders, getPublicRuntimeApiKey } from '@/api/runtime-api';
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
  Chat,
  RuntimeApiEndpoint,
  type GetAgentOutput,
  type RuntimeApiEndpointType,
  RUNTIME_API_ROUTE_DEFS,
} from '@aglit-ai/types';
import type { HomePersonalization } from '@aglit-ai/types';
import type { ApiAgent } from '../types/api';

// Helper to get route pattern (without prefix) for an endpoint and context
function getChatRoutePattern(
  endpoint: RuntimeApiEndpointType,
  context: 'desktop' | 'remote'
): string | null {
  const def = RUNTIME_API_ROUTE_DEFS[endpoint];
  if (!def) return null;

  if (context === 'desktop') {
    return def.expressPath;
  }
  return def.remotePath ? def.expressPath : null;
}

function getScopedAglitReferenceId(): string | null {
  return getRemoteWorkspaceIdFromLocation();
}

function withScopedRemoteWorkspaceContext(path: string): string {
  const workspaceId = getScopedAglitReferenceId();
  const deviceId = getRemoteDeviceId();
  if ((!workspaceId && !deviceId) || typeof window === 'undefined') {
    return path;
  }
  try {
    const target = new URL(path, window.location.origin);
    if (!target.searchParams.has('workspaceId')) {
      if (workspaceId) {
        target.searchParams.set('workspaceId', workspaceId);
      }
    }
    if (!target.searchParams.has('deviceId')) {
      if (deviceId) {
        target.searchParams.set('deviceId', deviceId);
      }
    }
    return `${target.pathname}${target.search}${target.hash}`;
  } catch {
    return path;
  }
}

function isWorkspaceScopedPublicRemote(): boolean {
  if (getScopedAglitReferenceId()) {
    return true;
  }
  if (typeof window === 'undefined') {
    return false;
  }
  if (hasRemoteWorkspaceContext()) {
    return true;
  }
  const pathname = typeof window.location?.pathname === 'string' ? window.location.pathname : '';
  return pathname.startsWith('/devices/');
}

const shouldUseWorkspaceScopedRouterAuth = (): boolean => isWorkspaceScopedPublicRemote();

const shouldUseLocalDesktopApiForRemoteRuntime = (): boolean => {
  if (typeof window === 'undefined') {
    return false;
  }
  const runtime = getRemoteRuntime();
  if (!runtime.enabled) {
    return false;
  }
  const hostname = (window.location.hostname || '').trim().toLowerCase();
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname.endsWith('.localhost');
};

const normalizeRuntimeAgentId = (value: string | null | undefined): string | null => {
  const trimmed = typeof value === 'string' ? value.trim() : '';
  if (!trimmed) {
    return null;
  }
  if (trimmed === 'root-agent') {
    return trimmed;
  }
  const scopedMatch = /^ws_[a-z0-9_]+-(.+)$/i.exec(trimmed);
  if (scopedMatch?.[1]) {
    const normalizedScoped = scopedMatch[1].trim();
    return normalizedScoped || null;
  }
  return trimmed;
};

import {
  clearPublicChatAuthSessionId,
  clearPublicChatSessionOwnerToken,
  getApiBaseUrl,
  getDesktopLocalApiBaseUrl,
  getDesktopDirectUrl,
  getPublicRuntimeApiKey,
  getPublicChatAuthSessionId,
  getPublicChatSessionOwnerToken,
  getRemoteDeviceId,
  getRemoteSessionClientId,
  getRemoteSessionToken,
  REMOTE_WORKSPACE_RUNTIME_API_PREFIX,
  getRemoteWorkspaceIdFromLocation,
  getRemoteUserAuthHeaders,
  setDesktopDirectUrl,
  setPublicChatAuthSessionId,
  setPublicChatSessionOwnerToken,
} from '../config/api';
import {
  getRemoteRuntime,
  hasRemoteWorkspaceContext,
  isUserRemoteRuntime,
} from '../config/remote-runtime';
import { getSigningHeaders } from '../utils/requestSigning';
import {
  deleteApiKey,
  decryptBody as decryptSymmetricBody,
  encryptBody as encryptSymmetricBody,
  getSigningHeaders as getSymmetricSigningHeaders,
  hasCryptoKey,
  isEncryptedPayload as isSymmetricEncryptedPayload,
  storeApiKey,
} from '../utils/symmetricCrypto';
import {
  decryptPayload,
  encryptPayload,
  isEncryptedEnvelope,
  type EncryptedPayloadEnvelope,
} from '../utils/requestEncryption';

// ============================================================================
// Types
// ============================================================================

export type ChatContext = 'desktop' | 'remote';

export interface RuntimeAPIConfig {
  /** Explicit agent ID (overrides auto-detection) */
  agentId?: string | null;
  /** Explicit session ID */
  sessionId?: string | null;
  /** Force a specific context (auto-detected if not provided) */
  context?: ChatContext;
}

export interface InitSessionParams {
  agentId: string;
  provider?: string;
  model?: string;
  forkSessionId?: string;
  context?: string;
  workspaceId?: string;
  userInitiated?: boolean;
  focus?: boolean;
  autoApproveTools?: boolean;
  allowPublicAgentOverride?: boolean;
}

const PUBLIC_REMOTE_AGENT_OVERRIDE_ID = 'root-agent';
const PUBLIC_REMOTE_ROOT_AGENT_BOOTSTRAP_PATHS = new Set(['/chats/init', '/chats/stream']);

export interface InitSessionResponse {
  success: boolean;
  sessionId: string;
  provider?: string;
  model?: string;
  agentVersion?: number;
  sessionOwnerToken?: string;
  error?: string;
}

export interface GetChatResponse {
  chat?: Chat;
  messages?: any[];
  sessionId?: string;
  error?: string;
}

export interface GetChatOptions {
  includeMessages?: boolean;
  includeToolExecutions?: boolean;
  includeFullToolData?: boolean;
  messageLimit?: number;
  messageOffset?: number;
  toolExecutionLimit?: number;
  toolExecutionOffset?: number;
}

export interface StopChatResponse {
  success: boolean;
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

export interface ProactiveExamplePhrasesResponse {
  success: boolean;
  sessionId: string;
  agentId: string;
  phrases: string[];
  generatedAt?: string;
  contextSummary?: {
    applications: number;
    windows: number;
    tabs: number;
    historyEntries: number;
  };
  error?: string;
}

export interface HomePersonalizationResponse {
  success: boolean;
  scopeId?: string;
  workspaceId?: string;
  personalization: HomePersonalization | null;
  error?: string;
}

export interface GetAgentChatConfigResponse {
  success?: boolean;
  agentId?: string;
  chatConfig?: {
    activeSessionId?: string;
    welcomeMessage?: string;
    suggestedPrompts?: string[];
  };
}

export interface AuthCheckResponse {
  authenticated: boolean;
  requiresApiKey?: boolean;
  requiresEmail?: boolean;
  authMode?: 'api_key' | 'email';
  authenticatedEmail?: string;
  sessionId?: string;
  cryptoEnabled?: boolean;
  keyHint?: string;
  sessionOwnerSessionId?: string;
  sessionOwnerToken?: string;
  deviceId?: string;
  deviceName?: string;
  availableDevices?: Array<{
    deviceId: string;
    deviceName?: string;
  }>;
  aglitAccess?: Record<string, unknown> | null;
  error?: string;
}

export interface ChatSearchParams {
  query: string;
  limit?: number;
  offset?: number;
}

export interface LiveStreamSnapshotQueryOptions {
  tail?: number;
  since?: number;
  includeSnapshots?: boolean;
}

const REMOTE_SESSION_SETUP_REASONS = new Set([
  'challenge_required',
  'signing_key_missing',
  'signature_required',
  'invalid_signature',
  'invalid_session',
  'missing_session',
  'no_encryption_key',
  'encryption_required',
  'client_key_mismatch',
  'e2e_decrypt_failed',
  'no_signing_key',
]);

// ============================================================================
// Context Detection
// ============================================================================

const detectContext = (): ChatContext => {
  if (typeof window === 'undefined') {
    return 'desktop';
  }

  const runtime = getRemoteRuntime();
  if (runtime.enabled) {
    return 'remote';
  }

  const pathname = typeof window.location?.pathname === 'string' ? window.location.pathname : '';
  // In Electron, prefer desktop context unless we're explicitly on a remote-access route.
  // This prevents leaked remote globals from forcing desktop pages into remote mode.
  if (
    (window as any).electronAPI &&
    typeof (window as any).electronAPI === 'object' &&
    !pathname.startsWith('/remote-access/') &&
    !pathname.startsWith('/chats') &&
    !pathname.startsWith('/devices/')
  ) {
    return 'desktop';
  }

  // Check for explicit remote chat indicators (set by mobile WebView)
  const hasRemoteBase =
    (window as any).__REMOTE_RUNTIME_API_BASE_PATH__ || (window as any).__REMOTE_CHAT_BASE_PATH__;

  if (hasRemoteBase) {
    return 'remote';
  }

  if (pathname.startsWith('/chats') || pathname.startsWith('/devices/')) {
    return 'remote';
  }
  if (pathname === '/remote-access' || pathname.startsWith('/remote-access/')) {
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

const getAgentIdFromWindow = (): string | null => {
  if (typeof window === 'undefined') {
    return null;
  }

  const injected = (window as any).__AGENT_ID__;
  const meta = document.querySelector<HTMLMetaElement>('meta[name="aglit-remote-agent-id"]');
  const injectedAgentId =
    typeof injected === 'string' && injected.trim().length > 0 ? injected.trim() : null;
  const metaAgentId =
    typeof meta?.content === 'string' && meta.content.trim().length > 0
      ? meta.content.trim()
      : null;

  // Workspace/public routes can transition from an injected root-agent shell into a
  // concrete workspace agent after session launch. In that case prefer the explicit
  // URL agentId so follow-up runtime calls (desktop stream start, stream state, etc.)
  // stay scoped to the real chat agent.
  if (isWorkspaceScopedPublicRemote()) {
    try {
      const params = new URLSearchParams(window.location.search);
      const queryAgentId = normalizeRuntimeAgentId(
        params.get('agentId')?.trim() || params.get('agent')?.trim() || null
      );
      if (
        queryAgentId &&
        queryAgentId !== PUBLIC_REMOTE_AGENT_OVERRIDE_ID &&
        (injectedAgentId === PUBLIC_REMOTE_AGENT_OVERRIDE_ID ||
          metaAgentId === PUBLIC_REMOTE_AGENT_OVERRIDE_ID)
      ) {
        return queryAgentId;
      }
    } catch {
      // Fall back to injected or meta agent identifiers below.
    }
  }

  if (injectedAgentId) {
    return normalizeRuntimeAgentId(injectedAgentId);
  }

  if (metaAgentId) {
    return normalizeRuntimeAgentId(metaAgentId);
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
    return path;
  }

  if (shouldUseLocalDesktopApiForRemoteRuntime()) {
    return path.startsWith('/') ? path : `/${path}`;
  }

  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  if (normalizedPath.startsWith('/remote-access/')) {
    return normalizedPath;
  }

  const prefix = getRemoteRuntime().apiBasePath ?? REMOTE_WORKSPACE_RUNTIME_API_PREFIX;

  return `${prefix}${normalizedPath}`;
};

/**
 * Build a full URL for an API path based on context.
 * Uses the context to determine the correct prefix instead of relying on window globals.
 */
const buildUrlForContext = (context: ChatContext, path: string): string => {
  const scopedPath = context === 'remote' ? withScopedRemoteWorkspaceContext(path) : path;

  if (context === 'remote' && shouldUseLocalDesktopApiForRemoteRuntime()) {
    const normalizedPath = scopedPath.startsWith('/') ? scopedPath : `/${scopedPath}`;
    const baseUrl = getApiBaseUrl().replace(/\/$/, '');
    if (normalizedPath.startsWith('/remote-access/')) {
      try {
        const base = new URL(
          baseUrl,
          typeof window !== 'undefined' ? window.location.origin : undefined
        );
        return `${base.origin}${normalizedPath}`;
      } catch {
        return `${baseUrl}${normalizedPath}`;
      }
    }
    if (baseUrl.includes('/remote-access/')) {
      return `${baseUrl}${normalizedPath}`;
    }
    if (typeof window !== 'undefined' && !window.location.origin.startsWith('file://')) {
      return `${window.location.origin.replace(/\/$/, '')}${normalizedPath}`;
    }
    const desktopDirectUrl = getDesktopDirectUrl();
    if (desktopDirectUrl) {
      try {
        const directOrigin = new URL(desktopDirectUrl).origin.replace(/\/$/, '');
        return `${directOrigin}${normalizedPath}`;
      } catch {
        // Fall through to proxy/current local resolution below.
      }
    }

    const localBaseUrl = getDesktopLocalApiBaseUrl().replace(/\/$/, '');
    return `${localBaseUrl}${normalizedPath}`;
  }

  // Get base URL
  const baseUrl = getApiBaseUrl().replace(/\/$/, '');

  if (scopedPath.startsWith('/remote-access/')) {
    try {
      const base = new URL(
        baseUrl,
        typeof window !== 'undefined' ? window.location.origin : undefined
      );
      return `${base.origin}${scopedPath}`;
    } catch {
      return `${baseUrl}${scopedPath}`;
    }
  }

  // Check if baseUrl already contains a remote access prefix
  // This happens when __API_BASE_URL__ is set with the full path (e.g., from proxy worker)
  const baseUrlHasRemotePrefix = baseUrl.includes(REMOTE_WORKSPACE_RUNTIME_API_PREFIX);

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
  shouldDecryptRemote: boolean,
  publicAuthSessionId: string | null
): Promise<any> => {
  const contentType = response.headers.get('content-type') ?? '';
  const rawText = await response.text();

  if (!contentType.includes('application/json')) {
    return rawText;
  }

  if (!rawText || rawText.trim().length === 0) {
    return null;
  }

  let parsed: any;
  try {
    parsed = JSON.parse(rawText);
  } catch (error) {
    console.error('[RuntimeAPI] Failed to parse JSON response:', error, rawText);
    throw new Error('Invalid JSON response received from server');
  }

  if (shouldDecryptRemote && isEncryptedEnvelope(parsed)) {
    try {
      return await decryptPayload(parsed as EncryptedPayloadEnvelope);
    } catch (decryptError) {
      console.warn('[RuntimeAPI] Failed to decrypt response:', decryptError);
      const error = new Error('Failed to decrypt encrypted response');
      (error as any).code = 'encrypted_response_decrypt_failed';
      throw error;
    }
  }

  if (publicAuthSessionId && isSymmetricEncryptedPayload(parsed)) {
    try {
      return await decryptSymmetricBody(publicAuthSessionId, parsed);
    } catch (decryptError) {
      console.warn('[RuntimeAPI] Failed to decrypt public chat response:', decryptError);
      const error = new Error('Failed to decrypt public chat response');
      (error as any).code = 'public_encrypted_response_decrypt_failed';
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
    if (typeof raw !== 'string') {
      return null;
    }
    const trimmed = raw.trim();
    return trimmed.length > 0 ? trimmed : null;
  } catch {
    return null;
  }
};

const extractSessionIdFromPathname = (pathname: string): string | null => {
  if (!pathname) {
    return null;
  }
  const segments = pathname.split('/').filter(Boolean);
  if (segments.length >= 6 && segments[0] === 'devices' && segments[2] === 'workspaces') {
    if (segments[4] === 'chats' && segments[5]) {
      try {
        const decoded = decodeURIComponent(segments[5]).trim();
        return decoded.length > 0 ? decoded : null;
      } catch {
        const trimmed = segments[5].trim();
        return trimmed.length > 0 ? trimmed : null;
      }
    }
    return null;
  }
  if (segments.length >= 2 && segments[0] === 'chats' && segments[1]) {
    try {
      const decoded = decodeURIComponent(segments[1]).trim();
      return decoded.length > 0 ? decoded : null;
    } catch {
      const trimmed = segments[1].trim();
      return trimmed.length > 0 ? trimmed : null;
    }
  }
  return null;
};

const isPublicAuthPath = (path: string): boolean => {
  const normalizedPath = normalizeRequestPath(path);
  return (
    normalizedPath === '/chats/auth' ||
    normalizedPath.endsWith('/chats/auth') ||
    normalizedPath === `${REMOTE_WORKSPACE_RUNTIME_API_PREFIX}/chats/auth`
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

const PUBLIC_AUTH_CACHE_TTL_MS = 10_000;

const publicAuthCheckCache = new Map<string, { expiresAt: number; response: AuthCheckResponse }>();
const publicAuthCheckInflight = new Map<string, Promise<AuthCheckResponse>>();
const publicAuthRefreshInflight = new Map<string, Promise<boolean>>();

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

const PUBLIC_REMOTE_AUTH_RECOVERY_REASONS = new Set([
  'signature_required',
  'invalid_signature',
  'no_encryption_key',
  'encryption_required',
  'client_key_mismatch',
  'nonce_reused',
]);

const clearPublicAuthStateForRecovery = async (
  authSessionId: string | null,
  sessionId: string | null
): Promise<void> => {
  clearPublicChatAuthSessionId();
  if (sessionId) {
    clearPublicChatSessionOwnerToken(sessionId);
  }
  if (!authSessionId) {
    return;
  }
  try {
    await deleteApiKey(authSessionId);
  } catch (error) {
    console.warn('[RuntimeAPI] Failed to clear stale public chat key during recovery:', error);
  }
};

const buildScopedPublicAuthUrl = (requestPath?: string, sessionId?: string | null): string => {
  const requestedSessionId =
    typeof sessionId === 'string' && sessionId.trim().length > 0 ? sessionId.trim() : null;
  const workspaceId = getRemoteWorkspaceIdFromLocation();
  const deviceId =
    typeof window !== 'undefined'
      ? (() => {
          try {
            const params = new URLSearchParams(window.location.search);
            const value = params.get('deviceId');
            return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
          } catch {
            return null;
          }
        })()
      : null;

  let isWorkspaceScoped = isWorkspaceScopedPublicRemote();
  let scopedWorkspaceId = workspaceId;
  let scopedDeviceId = deviceId;
  try {
    if (requestPath && typeof window !== 'undefined') {
      const parsed = new URL(requestPath, window.location.origin);
      if (parsed.pathname.startsWith('/devices/') || parsed.searchParams.has('workspaceId')) {
        isWorkspaceScoped = true;
      }
      scopedWorkspaceId = parsed.searchParams.get('workspaceId')?.trim() || scopedWorkspaceId;
      scopedDeviceId = parsed.searchParams.get('deviceId')?.trim() || scopedDeviceId;
    }
  } catch {
    // Use current page scope when the request path is not URL-like.
  }

  if (!isWorkspaceScoped && (scopedWorkspaceId || scopedDeviceId)) {
    isWorkspaceScoped = true;
  }

  const authUrlBase = isWorkspaceScoped
    ? buildUrlForContext('remote', `${getScopedRemoteApiPrefix()}/chats/auth`)
    : buildUrlForContext('remote', '/chats/auth');
  try {
    const parsed = new URL(
      authUrlBase,
      typeof window !== 'undefined' ? window.location.origin : undefined
    );
    if (scopedWorkspaceId && !parsed.searchParams.has('workspaceId')) {
      parsed.searchParams.set('workspaceId', scopedWorkspaceId);
    }
    if (scopedDeviceId && !parsed.searchParams.has('deviceId')) {
      parsed.searchParams.set('deviceId', scopedDeviceId);
    }
    if (!isWorkspaceScoped && requestedSessionId && !parsed.searchParams.has('sessionId')) {
      parsed.searchParams.set('sessionId', requestedSessionId);
    }
    return parsed.toString();
  } catch {
    const searchParams = new URLSearchParams();
    if (scopedWorkspaceId) {
      searchParams.set('workspaceId', scopedWorkspaceId);
    }
    if (scopedDeviceId) {
      searchParams.set('deviceId', scopedDeviceId);
    }
    if (!isWorkspaceScoped && requestedSessionId) {
      searchParams.set('sessionId', requestedSessionId);
    }
    const separator = authUrlBase.includes('?') ? '&' : '?';
    const search = searchParams.toString();
    return search ? `${authUrlBase}${separator}${search}` : authUrlBase;
  }
};

const isWorkspaceScopedAgentOverrideTarget = (path?: string | null): boolean => {
  const currentWorkspaceScoped = isWorkspaceScopedPublicRemote();
  if (!path || typeof window === 'undefined') {
    return currentWorkspaceScoped;
  }

  try {
    const parsed = new URL(path, window.location.origin);
    return (
      parsed.pathname.startsWith('/devices/') ||
      parsed.searchParams.has('workspaceId') ||
      currentWorkspaceScoped
    );
  } catch {
    return currentWorkspaceScoped;
  }
};

const isPublicAgentOverrideAllowedPath = (path?: string | null): boolean => {
  if (!path) {
    return false;
  }

  try {
    const parsed = new URL(path, 'http://localhost');
    return (
      PUBLIC_REMOTE_ROOT_AGENT_BOOTSTRAP_PATHS.has(parsed.pathname) ||
      Array.from(PUBLIC_REMOTE_ROOT_AGENT_BOOTSTRAP_PATHS).some(suffix =>
        parsed.pathname.endsWith(suffix)
      )
    );
  } catch {
    return Array.from(PUBLIC_REMOTE_ROOT_AGENT_BOOTSTRAP_PATHS).some(
      candidate => path === candidate || path.endsWith(candidate)
    );
  }
};

const refreshPublicAuthSession = async (
  requestedOwnerSessionId?: string | null
): Promise<boolean> => {
  if (typeof window === 'undefined') {
    return false;
  }

  if (isWorkspaceScopedPublicRemote()) {
    return false;
  }

  const apiKey = getPublicRuntimeApiKey();
  if (!apiKey) {
    return false;
  }

  const requestedSessionId =
    typeof requestedOwnerSessionId === 'string' && requestedOwnerSessionId.trim().length > 0
      ? requestedOwnerSessionId.trim()
      : null;
  const authUrl = appendQueryParamIfMissing(
    buildScopedPublicAuthUrl(undefined, requestedSessionId),
    'lightweight',
    '1'
  );
  const cacheKey = getPublicAuthCacheKey(authUrl);
  const existingRefresh = publicAuthRefreshInflight.get(cacheKey);
  if (existingRefresh) {
    return existingRefresh;
  }

  const refreshPromise = (async () => {
    const authHeaders: Record<string, string> = {
      'Content-Type': 'application/json',
      'x-api-key': apiKey,
      ...getRemoteUserAuthHeaders(),
    };

    let response: Response;
    try {
      response = await fetch(authUrl, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ apiKey, cryptoEnabled: false }),
        credentials: 'include',
      });
    } catch (error) {
      console.warn('[RuntimeAPI] Failed to refresh public chat auth session:', error);
      return false;
    }

    let payload: any = null;
    try {
      payload = await response.json();
    } catch {
      payload = null;
    }

    if (!response.ok) {
      return false;
    }

    const sessionId =
      payload && typeof payload.sessionId === 'string' && payload.sessionId.trim().length > 0
        ? payload.sessionId.trim()
        : null;
    if (!sessionId) {
      return false;
    }

    setPublicChatAuthSessionId(sessionId);
    if (payload?.cryptoEnabled === true) {
      try {
        await storeApiKey(sessionId, apiKey);
      } catch (error) {
        console.warn('[RuntimeAPI] Failed to store refreshed public chat API key:', error);
      }
    }

    if (
      payload &&
      typeof payload.sessionOwnerSessionId === 'string' &&
      payload.sessionOwnerSessionId.trim().length > 0 &&
      typeof payload.sessionOwnerToken === 'string' &&
      payload.sessionOwnerToken.trim().length > 0
    ) {
      setPublicChatSessionOwnerToken(payload.sessionOwnerSessionId, payload.sessionOwnerToken);
    }

    return true;
  })();

  publicAuthRefreshInflight.set(cacheKey, refreshPromise);
  try {
    return await refreshPromise;
  } finally {
    publicAuthRefreshInflight.delete(cacheKey);
  }
};

const attemptPublicAuthRecovery = async (
  authSessionId: string | null,
  sessionId: string | null
): Promise<boolean> => {
  await clearPublicAuthStateForRecovery(authSessionId, sessionId);
  return refreshPublicAuthSession(sessionId);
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

const ensurePublicSessionOwnerToken = async (sessionId: string | null): Promise<boolean> => {
  const normalizedSessionId = typeof sessionId === 'string' ? sessionId.trim() : '';
  if (!normalizedSessionId) {
    return false;
  }
  if (getPublicChatSessionOwnerToken(normalizedSessionId)) {
    return true;
  }
  if (typeof window === 'undefined') {
    return false;
  }

  const requestOwnerToken = async (): Promise<boolean> => {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      ...getRemoteUserAuthHeaders(),
    };
    const apiKey = getPublicRuntimeApiKey();
    if (apiKey && !getPublicChatAuthSessionId()) {
      headers['x-api-key'] = apiKey;
    }

    const authUrl = buildScopedPublicAuthUrl(undefined, normalizedSessionId);

    let response: Response;
    try {
      response = await fetch(authUrl, {
        method: 'GET',
        headers,
        credentials: 'include',
      });
    } catch {
      return false;
    }
    if (!response.ok) {
      return false;
    }

    let payload: any = null;
    try {
      payload = await response.json();
    } catch {
      payload = null;
    }

    const authSessionId =
      payload && typeof payload.sessionId === 'string' && payload.sessionId.trim().length > 0
        ? payload.sessionId.trim()
        : null;
    if (authSessionId) {
      setPublicChatAuthSessionId(authSessionId);
      if (payload?.cryptoEnabled === true && apiKey) {
        try {
          await storeApiKey(authSessionId, apiKey);
        } catch (error) {
          console.warn(
            '[RuntimeAPI] Failed to store public chat API key during owner token fetch:',
            error
          );
        }
      }
    }
    if (
      payload &&
      typeof payload.sessionOwnerSessionId === 'string' &&
      payload.sessionOwnerSessionId.trim().length > 0 &&
      typeof payload.sessionOwnerToken === 'string' &&
      payload.sessionOwnerToken.trim().length > 0
    ) {
      setPublicChatSessionOwnerToken(
        payload.sessionOwnerSessionId.trim(),
        payload.sessionOwnerToken.trim()
      );
    }

    return Boolean(getPublicChatSessionOwnerToken(normalizedSessionId));
  };

  if (await requestOwnerToken()) {
    return true;
  }
  const refreshed = await refreshPublicAuthSession();
  if (!refreshed) {
    return false;
  }
  return requestOwnerToken();
};

const buildHeaders = async (
  context: ChatContext,
  _path: string,
  _method: string, // Reserved for method-specific header logic
  body?: any,
  options?: { sessionId?: string }
): Promise<Record<string, string>> => {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  const runtime = getRemoteRuntime();
  const useLocalDesktopRemote = context === 'remote' && shouldUseLocalDesktopApiForRemoteRuntime();
  const isRemoteUser =
    context === 'remote' && !useLocalDesktopRemote && isUserRemoteRuntime(runtime);
  const isRemoteShared = context === 'remote' && !useLocalDesktopRemote && !isRemoteUser;

  if (isRemoteUser) {
    const remoteAuthHeaders = getRemoteUserAuthHeaders();
    Object.assign(headers, remoteAuthHeaders);
  }

  if (isRemoteUser) {
    const sessionToken = getRemoteSessionToken();
    if (sessionToken) {
      headers['X-Aglit-Remote-Session'] = sessionToken;
    }
  }

  if (isRemoteUser) {
    const clientInstanceId = getRemoteSessionClientId();
    if (clientInstanceId) {
      headers['X-Aglit-Client-Instance'] = clientInstanceId;
    }
  }

  if (isRemoteShared) {
    const isWorkspaceScopedRequest = shouldUseWorkspaceScopedRouterAuth();
    if (isWorkspaceScopedRequest) {
      const remoteAuthHeaders = getRemoteUserAuthHeaders();
      if (Object.keys(remoteAuthHeaders).length > 0) {
        Object.assign(headers, remoteAuthHeaders);
      }
      return headers;
    }
    const isAuthPath = isPublicAuthPath(_path);
    const sessionIdFromPath = extractSessionIdFromPath(_path);
    const sessionId = options?.sessionId?.trim() || sessionIdFromPath || null;
    const ownerToken = sessionId ? getPublicChatSessionOwnerToken(sessionId) : null;
    const authSessionId = getPublicChatAuthSessionId();
    const hasSymmetricKey = authSessionId ? await hasCryptoKey(authSessionId) : false;
    const shouldAttachApiKey = !authSessionId && (!hasSymmetricKey || isAuthPath);
    if (shouldAttachApiKey) {
      const apiKey = getPublicRuntimeApiKey();
      if (apiKey) {
        headers['x-api-key'] = apiKey;
      }
    }
    if (ownerToken) {
      headers['x-aglit-session-owner'] = ownerToken;
    }
    if (authSessionId) {
      headers['x-aglit-public-chat-session'] = authSessionId;
    }

    if (authSessionId && hasSymmetricKey) {
      const needsSignature = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(_method.toUpperCase());
      if (needsSignature) {
        try {
          const signingHeaders = await getSymmetricSigningHeaders(authSessionId, body ?? {});
          if (signingHeaders) {
            headers['x-aglit-request-nonce'] = signingHeaders['x-aglit-request-nonce'];
            headers['x-aglit-request-signature'] = signingHeaders['x-aglit-request-signature'];
          }
        } catch (err) {
          console.warn('[RuntimeAPI] Failed to sign public chat request:', err);
        }
      }
    }
  }

  if (isRemoteUser) {
    try {
      const signingHeaders = await getSigningHeaders(body ?? {});
      if (signingHeaders) {
        headers['x-aglit-request-nonce'] = signingHeaders['x-aglit-request-nonce'];
        headers['x-aglit-request-signature'] = signingHeaders['x-aglit-request-signature'];
      } else {
        console.warn('[RuntimeAPI] No signing key found for device (remote request)', {
          path: _path,
        });
      }
    } catch (err) {
      console.warn('[RuntimeAPI] Failed to sign request:', err);
    }
  }

  if (body && (body as Partial<EncryptedPayloadEnvelope>)._aglitEncrypted === true) {
    headers['X-Aglit-Encrypted'] = '1';
  }

  return headers;
};

const makeRequest = async <T>(
  context: ChatContext,
  method: string,
  path: string,
  body?: any,
  options?: { sessionId?: string },
  retryState?: { publicAuthRecoveryAttempted?: boolean; publicOwnerRecoveryAttempted?: boolean }
): Promise<T> => {
  // In desktop context, use IPC if available
  if (context === 'desktop' && typeof window !== 'undefined') {
    const electronAPI = (window as any).electronAPI;
    if (electronAPI?.invoke) {
      try {
        return await electronAPI.invoke('api', {
          method,
          path,
          body,
        });
      } catch (ipcError) {
        console.error(`[RuntimeAPI] IPC failed for ${method} ${path}:`, ipcError);
        throw ipcError;
      }
    }
  }

  const runtime = getRemoteRuntime();
  const useLocalDesktopRemote = context === 'remote' && shouldUseLocalDesktopApiForRemoteRuntime();
  const isRemoteUser =
    context === 'remote' && !useLocalDesktopRemote && isUserRemoteRuntime(runtime);
  const isRemoteShared = context === 'remote' && !useLocalDesktopRemote && !isRemoteUser;
  let publicAuthSessionId = isRemoteShared ? getPublicChatAuthSessionId() : null;
  const publicAuthRecoveryAttempted = retryState?.publicAuthRecoveryAttempted === true;
  const publicOwnerRecoveryAttempted = retryState?.publicOwnerRecoveryAttempted === true;
  const requestSessionId =
    options?.sessionId?.trim() ||
    extractSessionIdFromPath(path) ||
    extractSessionIdFromRequestBody(body);
  const useWorkspaceScopedRouterAuth = isRemoteShared && shouldUseWorkspaceScopedRouterAuth();
  const shouldEncryptRemote = isRemoteUser;

  if (
    isRemoteShared &&
    requestSessionId &&
    !useWorkspaceScopedRouterAuth &&
    !isPublicAuthPath(path) &&
    !getPublicChatSessionOwnerToken(requestSessionId)
  ) {
    await ensurePublicSessionOwnerToken(requestSessionId);
    publicAuthSessionId = getPublicChatAuthSessionId();
  }

  let payload: any = body;
  if (payload === null || payload === undefined) {
    payload = undefined;
  }

  if (
    isRemoteShared &&
    publicAuthSessionId &&
    payload !== undefined &&
    !useWorkspaceScopedRouterAuth
  ) {
    try {
      if (await hasCryptoKey(publicAuthSessionId)) {
        payload = await encryptSymmetricBody(publicAuthSessionId, payload);
      }
    } catch (encryptError) {
      console.warn('[RuntimeAPI] Failed to encrypt public chat payload:', encryptError);
    }
  } else if (shouldEncryptRemote && payload !== undefined) {
    try {
      payload = await encryptPayload(payload);
    } catch (encryptError) {
      console.warn('[RuntimeAPI] Failed to encrypt request payload:', encryptError);
      // Dispatch event to trigger re-auth flow
      if (typeof window !== 'undefined') {
        window.dispatchEvent(
          new CustomEvent('remoteSessionAuthRequired', {
            detail: { source: 'runtime-api', reason: 'no_encryption_key' },
          })
        );
      }
      // Throw an error that triggers re-auth
      const error = new Error('Encryption key missing or invalid - please re-authenticate');
      (error as any).status = 401;
      (error as any).body = { reason: 'no_encryption_key' };
      throw error;
    }
  }

  const headers = await buildHeaders(context, path, method, payload, options);
  const requestPublicAuthSessionId = isRemoteShared
    ? (() => {
        const value = headers['x-aglit-public-chat-session'];
        return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
      })()
    : null;
  const url = buildUrlForContext(context, path);

  const response = await fetch(url, {
    method,
    headers,
    body: payload !== undefined ? JSON.stringify(payload) : undefined,
    credentials: 'include',
  });

  // Capture the desktop's direct URL from the proxy origin header (for WebSocket connections)
  const proxiedOrigin = response.headers.get('x-aglit-proxied-origin');
  if (proxiedOrigin) {
    setDesktopDirectUrl(proxiedOrigin);
  }

  let parsedBody: any;
  try {
    parsedBody = await parseResponsePayload(response, isRemoteUser, requestPublicAuthSessionId);
  } catch (parseError) {
    const parseErrorCode =
      parseError && typeof parseError === 'object' && 'code' in parseError
        ? (parseError as any).code
        : null;
    if (
      isRemoteShared &&
      !publicAuthRecoveryAttempted &&
      parseErrorCode === 'public_encrypted_response_decrypt_failed'
    ) {
      const recovered = await attemptPublicAuthRecovery(publicAuthSessionId, requestSessionId);
      if (recovered) {
        return makeRequest<T>(context, method, path, body, options, {
          publicAuthRecoveryAttempted: true,
        });
      }
    }
    if (
      isRemoteUser &&
      response.status === 401 &&
      parseErrorCode === 'encrypted_response_decrypt_failed' &&
      typeof window !== 'undefined'
    ) {
      window.dispatchEvent(
        new CustomEvent('remoteSessionAuthRequired', {
          detail: { source: 'runtime-api', reason: 'no_encryption_key' },
        })
      );
      const authError = new Error('Encryption key missing or invalid - please re-authenticate');
      (authError as any).status = 401;
      (authError as any).body = { reason: 'no_encryption_key' };
      throw authError;
    }
    throw parseError;
  }

  if (!response.ok) {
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
    const messageToCheck = typeof errorMessage === 'string' ? errorMessage : '';
    if (
      isRemoteShared &&
      !publicAuthRecoveryAttempted &&
      response.status === 401 &&
      ((reason && PUBLIC_REMOTE_AUTH_RECOVERY_REASONS.has(reason)) ||
        messageToCheck.includes('Encryption key missing') ||
        messageToCheck.includes('invalid signature'))
    ) {
      const recovered = await attemptPublicAuthRecovery(publicAuthSessionId, requestSessionId);
      if (recovered) {
        return makeRequest<T>(context, method, path, body, options, {
          publicAuthRecoveryAttempted: true,
          publicOwnerRecoveryAttempted,
        });
      }
    }

    if (
      isRemoteShared &&
      !publicOwnerRecoveryAttempted &&
      requestSessionId &&
      (reason === 'session_owner_required' || reason === 'session_owner_invalid')
    ) {
      const recovered = await ensurePublicSessionOwnerToken(requestSessionId);
      if (recovered) {
        return makeRequest<T>(context, method, path, body, options, {
          publicAuthRecoveryAttempted,
          publicOwnerRecoveryAttempted: true,
        });
      }
    }

    // Check if the error message contains an encrypted payload (key mismatch)
    if (
      response.status === 401 &&
      (messageToCheck.includes('_aglitEncrypted') ||
        messageToCheck.includes('"algorithm":"AES-256-GCM"'))
    ) {
      console.warn('[RuntimeAPI] Error contains encrypted payload - encryption keys out of sync');
      // Dispatch event to trigger re-auth flow
      if (typeof window !== 'undefined') {
        window.dispatchEvent(
          new CustomEvent('remoteSessionAuthRequired', {
            detail: { source: 'runtime-api', reason: 'no_encryption_key' },
          })
        );
      }
      errorMessage = 'Encryption keys out of sync - please re-authenticate';
    }

    if (
      isRemoteUser &&
      response.status === 401 &&
      reason &&
      REMOTE_SESSION_SETUP_REASONS.has(reason) &&
      typeof window !== 'undefined'
    ) {
      window.dispatchEvent(
        new CustomEvent('remoteSessionAuthRequired', {
          detail: { source: 'runtime-api', reason },
        })
      );
    }

    if (
      typeof window !== 'undefined' &&
      isWorkspaceScopedPublicRemote() &&
      (path.includes(`${REMOTE_WORKSPACE_RUNTIME_API_PREFIX}/chats/auth`) ||
        new RegExp(
          `${REMOTE_WORKSPACE_RUNTIME_API_PREFIX.replace(/\//g, '\\/')}/chats/[^/?#]+`
        ).test(path))
    ) {
      console.warn('[RuntimeAPI] Workspace-scoped remote request failed', {
        method,
        path,
        status: response.status,
        reason,
        errorMessage,
        body: parsedBody,
      });
    }

    const error = new Error(errorMessage);
    (error as any).status = response.status;
    (error as any).body = parsedBody;
    throw error;
  }

  return parsedBody as T;
};

// ============================================================================
// RuntimeAPI Class
// ============================================================================

export class RuntimeAPI {
  private context: ChatContext;
  private agentId: string | null;
  private sessionId: string | null;

  constructor(config: RuntimeAPIConfig = {}) {
    this.context = config.context ?? detectContext();
    this.agentId = normalizeRuntimeAgentId(config.agentId ?? getAgentIdFromWindow() ?? null);
    this.sessionId = config.sessionId ?? null;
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
    const routeContext = this.context === 'remote' ? 'remote' : 'desktop';

    const pattern = getChatRoutePattern(endpoint, routeContext);
    if (!pattern) {
      throw new Error(`Endpoint '${endpoint}' is not available for context '${this.context}'`);
    }

    // Substitute path parameters
    let path = pattern;
    if (params) {
      for (const [key, value] of Object.entries(params)) {
        path = path.replace(`:${key}`, encodeURIComponent(value));
      }
    }

    return path;
  }

  // ---------------------------------------------------------------------------
  // Configuration
  // ---------------------------------------------------------------------------

  /** Get the current context */
  getContext(): ChatContext {
    return this.context;
  }

  /** Get the resolved agent ID */
  getAgentId(): string | null {
    return this.agentId;
  }

  /** Set the agent ID */
  setAgentId(agentId: string | null): void {
    this.agentId = normalizeRuntimeAgentId(agentId);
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
    return this.context === 'remote' && isUserRemoteRuntime();
  }

  isSharedRemoteContext(): boolean {
    return this.context === 'remote' && !this.isUserRemoteContext();
  }

  hasWorkspaceContext(): boolean {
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
   * CONSOLIDATED: All contexts now use `/chats/init` with agentId as query param.
   * The server handles routing to the appropriate agent handler.
   */
  async initSession(params: InitSessionParams): Promise<InitSessionResponse> {
    const {
      agentId,
      provider,
      model,
      forkSessionId,
      context,
      workspaceId,
      userInitiated,
      focus,
      autoApproveTools,
      allowPublicAgentOverride,
    } = params;

    // Validate agent ID
    if (!agentId || agentId.trim().length === 0) {
      throw new Error('Agent ID is required for session initialization');
    }

    const normalizedAgentId = normalizeRuntimeAgentId(agentId);

    // Use consolidated route.
    // Public remote chat resolves agent from subdomain/session context, so do not pass agentId.
    const basePath = this.getRoutePath(RuntimeApiEndpoint.INIT_SESSION);

    const body: Record<string, any> = {};
    if (provider) body.provider = provider;
    if (model) body.model = model;
    if (forkSessionId) body.forkSessionId = forkSessionId;
    if (context) body.context = context;
    const fallbackReferenceId = (() => {
      if (!this.isSharedRemoteContext()) {
        return null;
      }
      try {
        if (typeof window === 'undefined' || !window.location?.href) {
          return null;
        }
        const parsed = new URL(window.location.href);
        const candidate = parsed.searchParams.get('workspaceId');
        if (!candidate) {
          return null;
        }
        const trimmed = candidate.trim();
        return trimmed.length > 0 ? trimmed : null;
      } catch {
        return null;
      }
    })();
    const normalizedAglitReferenceId =
      typeof workspaceId === 'string' && workspaceId.trim().length > 0
        ? workspaceId.trim()
        : fallbackReferenceId;
    const resolvedAgentId = normalizedAgentId as string;
    const path = (() => {
      if (!this.isSharedRemoteContext()) {
        return `${basePath}?agentId=${encodeURIComponent(resolvedAgentId)}`;
      }
      const shouldAttachExplicitWorkspaceAgentId =
        isWorkspaceScopedPublicRemote() &&
        resolvedAgentId !== PUBLIC_REMOTE_AGENT_OVERRIDE_ID &&
        resolvedAgentId.length > 0;
      const scopedBasePath =
        shouldAttachExplicitWorkspaceAgentId ||
        ((allowPublicAgentOverride ||
          (isWorkspaceScopedPublicRemote() &&
            resolvedAgentId === PUBLIC_REMOTE_AGENT_OVERRIDE_ID)) &&
          resolvedAgentId === PUBLIC_REMOTE_AGENT_OVERRIDE_ID)
          ? this.appendAgentIdParam(basePath, resolvedAgentId)
          : this.appendAgentIdParam(basePath, null);
      if (!normalizedAglitReferenceId) {
        return scopedBasePath;
      }
      const separator = scopedBasePath.includes('?') ? '&' : '?';
      return `${scopedBasePath}${separator}workspaceId=${encodeURIComponent(normalizedAglitReferenceId)}`;
    })();
    if (normalizedAglitReferenceId) body.workspaceId = normalizedAglitReferenceId;
    if (typeof userInitiated === 'boolean') body.userInitiated = userInitiated;
    if (typeof focus === 'boolean') body.focus = focus;
    if (typeof autoApproveTools === 'boolean') body.autoApproveTools = autoApproveTools;

    const response = await makeRequest<InitSessionResponse>(this.context, 'POST', path, body);

    // Store the session ID
    if (response.success && response.sessionId) {
      this.sessionId = response.sessionId;
      this.agentId = normalizedAgentId;
      if (
        this.isSharedRemoteContext() &&
        !isWorkspaceScopedPublicRemote() &&
        response.sessionOwnerToken
      ) {
        setPublicChatSessionOwnerToken(response.sessionId, response.sessionOwnerToken);
      }
      if (this.isSharedRemoteContext() && !isWorkspaceScopedPublicRemote()) {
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
   * @param agentId - Optional agent ID for query param (uses stored agentId if not provided)
   */
  async getChat(
    sessionId?: string,
    agentId?: string,
    options?: GetChatOptions
  ): Promise<GetChatResponse> {
    const targetSessionId = sessionId ?? this.sessionId;
    if (!targetSessionId) {
      throw new Error('Session ID is required');
    }

    const targetAgentId = normalizeRuntimeAgentId(agentId ?? this.agentId ?? null);

    // Use consolidated route with endpoint enum
    const routePath = this.getRoutePath(RuntimeApiEndpoint.GET_CHAT, {
      sessionId: targetSessionId,
    });
    const shouldUseScopedRemoteRouter =
      this.context === 'remote' &&
      (this.isSharedRemoteContext() ||
        (shouldUseLocalDesktopApiForRemoteRuntime() && isWorkspaceScopedPublicRemote()));
    const isWorkspaceScopedRemoteRoute =
      this.context === 'remote' && isWorkspaceScopedPublicRemote();
    const basePath = shouldUseScopedRemoteRouter
      ? `${getScopedRemoteApiPrefix()}${routePath}`
      : routePath;
    const queryParams = new URLSearchParams();

    if (!this.isSharedRemoteContext() && !isWorkspaceScopedRemoteRoute && targetAgentId) {
      queryParams.set('agentId', targetAgentId);
    }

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
    appendBooleanParam('includeFullToolData', options?.includeFullToolData, true);
    appendNumberParam('messageLimit', options?.messageLimit);
    appendNumberParam('messageOffset', options?.messageOffset);
    appendNumberParam('toolExecutionLimit', options?.toolExecutionLimit);
    appendNumberParam('toolExecutionOffset', options?.toolExecutionOffset);

    const queryString = queryParams.toString();
    const path = queryString.length > 0 ? `${basePath}?${queryString}` : basePath;
    const scopedPath = isWorkspaceScopedRemoteRoute
      ? path
      : this.appendAgentIdParam(path, targetAgentId ?? null);

    return makeRequest<GetChatResponse>(this.context, 'GET', scopedPath, undefined, {
      sessionId: targetSessionId,
    });
  }

  /**
   * List all chats.
   */
  async listChats(): Promise<{ chats: Chat[] }> {
    const basePath = this.getRoutePath(RuntimeApiEndpoint.LIST_CHATS);
    const path = this.appendAgentIdParam(basePath);
    return makeRequest<{ chats: Chat[] }>(this.context, 'GET', path);
  }

  /**
   * Search chats.
   */
  async searchChats(params: ChatSearchParams): Promise<{ chats: Chat[] }> {
    const basePath = this.getRoutePath(RuntimeApiEndpoint.SEARCH_CHATS);
    const queryParams = new URLSearchParams();
    queryParams.set('q', params.query);
    if (params.limit) queryParams.set('limit', params.limit.toString());
    if (params.offset) queryParams.set('offset', params.offset.toString());

    const path = this.appendAgentIdParam(`${basePath}?${queryParams.toString()}`);
    return makeRequest<{ chats: Chat[] }>(this.context, 'GET', path);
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
  async stopChat(sessionId?: string): Promise<StopChatResponse> {
    const targetSessionId = sessionId ?? this.sessionId;
    if (!targetSessionId) {
      throw new Error('Session ID is required');
    }

    const path = this.getRoutePath(RuntimeApiEndpoint.STOP_CHAT, { sessionId: targetSessionId });
    const scopedPath = this.appendAgentIdParam(path);
    return makeRequest<StopChatResponse>(this.context, 'POST', scopedPath, undefined, {
      sessionId: targetSessionId,
    });
  }

  /**
   * Generate proactive example phrases for a session or pre-session context.
   * Desktop-only endpoint used to personalize the first-run phrase carousel.
   */
  async getProactiveExamplePhrases(
    sessionId?: string | null,
    options?: { agentId?: string; limit?: number }
  ): Promise<ProactiveExamplePhrasesResponse> {
    const normalizedSessionId =
      typeof sessionId === 'string' && sessionId.trim().length > 0 ? sessionId.trim() : null;

    const queryParams = new URLSearchParams();
    const targetAgentId = options?.agentId ?? this.agentId;
    if (targetAgentId && targetAgentId.trim().length > 0 && !this.isSharedRemoteContext()) {
      queryParams.set('agentId', targetAgentId.trim());
    }
    if (typeof options?.limit === 'number' && Number.isFinite(options.limit) && options.limit > 0) {
      queryParams.set('limit', String(Math.floor(options.limit)));
    }

    const basePath = normalizedSessionId
      ? `/chats/${encodeURIComponent(normalizedSessionId)}/proactive-example-phrases`
      : '/chats/proactive-example-phrases';
    const path = queryParams.size > 0 ? `${basePath}?${queryParams.toString()}` : basePath;

    return makeRequest<ProactiveExamplePhrasesResponse>(
      this.context,
      'POST',
      path,
      undefined,
      normalizedSessionId ? { sessionId: normalizedSessionId } : undefined
    );
  }

  async getHomePersonalization(
    workspaceId?: string | null,
    options?: { scopeId?: string | null }
  ): Promise<HomePersonalizationResponse> {
    const query = new URLSearchParams();
    const normalizedReferenceId = (workspaceId ?? '').trim();
    if (normalizedReferenceId) {
      query.set('workspaceId', normalizedReferenceId);
    }
    const normalizedScopeId = (options?.scopeId ?? '').trim();
    if (normalizedScopeId) {
      query.set('scopeId', normalizedScopeId);
    }
    const queryString = query.toString();
    const path = queryString
      ? `/chats/home-personalization?${queryString}`
      : '/chats/home-personalization';
    return makeRequest<HomePersonalizationResponse>(this.context, 'GET', path);
  }

  async getAgent(agentId: string): Promise<ApiAgent | null> {
    const normalizedAgentId = normalizeRuntimeAgentId(agentId);
    if (!normalizedAgentId) {
      throw new Error('Agent ID is required');
    }

    const routePath = this.getRoutePath(RuntimeApiEndpoint.GET_AGENT, {
      agentId: normalizedAgentId,
    });
    const shouldUseScopedRemoteRouter =
      this.context === 'remote' &&
      (this.isSharedRemoteContext() ||
        (shouldUseLocalDesktopApiForRemoteRuntime() && isWorkspaceScopedPublicRemote()));
    const path = shouldUseScopedRemoteRouter
      ? `${getScopedRemoteApiPrefix()}${routePath}`
      : routePath;
    const response = await makeRequest<GetAgentOutput>(this.context, 'GET', path);
    return (response?.agent as ApiAgent | undefined) ?? null;
  }

  async getAgentChatConfig(agentId: string): Promise<GetAgentChatConfigResponse | null> {
    const normalizedAgentId = normalizeRuntimeAgentId(agentId);
    if (!normalizedAgentId) {
      throw new Error('Agent ID is required');
    }

    const routePath = this.getRoutePath(RuntimeApiEndpoint.GET_AGENT_CHAT_CONFIG, {
      agentId: normalizedAgentId,
    });
    const shouldUseScopedRemoteRouter =
      this.context === 'remote' &&
      (this.isSharedRemoteContext() ||
        (shouldUseLocalDesktopApiForRemoteRuntime() && isWorkspaceScopedPublicRemote()));
    const path = shouldUseScopedRemoteRouter
      ? `${getScopedRemoteApiPrefix()}${routePath}`
      : routePath;
    return makeRequest<GetAgentChatConfigResponse>(this.context, 'GET', path);
  }

  // ---------------------------------------------------------------------------
  // Session Assets
  // ---------------------------------------------------------------------------

  /**
   * Get live stream state for a session.
   * Returns the persisted state.json with all live stream metadata.
   *
   * Context-aware routing:
   * - Public chat: uses GET_LIVE_STREAM_STATE_PUBLIC (no agentId in path)
   * - Desktop/User: uses GET_LIVE_STREAM_STATE (agentId in path)
   */
  async getLiveStreamState(
    sessionId: string,
    agentId?: string
  ): Promise<Record<string, any> | null> {
    let path: string;
    const isWorkspaceScopedRemoteRoute =
      this.context === 'remote' && isWorkspaceScopedPublicRemote();

    if (this.isSharedRemoteContext() || isWorkspaceScopedRemoteRoute) {
      path = this.getRoutePath(RuntimeApiEndpoint.GET_LIVE_STREAM_STATE_PUBLIC, {
        sessionId,
      });
    } else {
      const targetAgentId = normalizeRuntimeAgentId(agentId ?? this.agentId ?? null);
      if (!targetAgentId) {
        throw new Error('Agent ID is required');
      }
      path = this.getRoutePath(RuntimeApiEndpoint.GET_LIVE_STREAM_STATE, {
        agentId: targetAgentId,
        sessionId,
      });
    }

    try {
      return await makeRequest<Record<string, any>>(this.context, 'GET', path, undefined, {
        sessionId,
      });
    } catch {
      return null;
    }
  }

  /**
   * Get live stream snapshots/events for a session.
   * Used for hydrating live stream state when loading a session.
   *
   * Context-aware routing:
   * - Public/workspace chat: hydrate from the scoped state.json snapshot route
   *   because it is API-key scoped and maps cleanly through the remote workspace proxy.
   * - Desktop/User: uses GET_SESSION_LIVE_STREAMS (agentId in path, returns events/snapshots)
   *
   * @returns { events: LiveStream[], snapshots: Record<string, LiveStream> } or null
   */
  async getLiveStreamSnapshots(
    sessionId: string,
    agentId?: string,
    options?: LiveStreamSnapshotQueryOptions
  ): Promise<{ events?: any[]; snapshots?: Record<string, any> } | null> {
    const isWorkspaceScopedRemoteRoute =
      this.context === 'remote' && isWorkspaceScopedPublicRemote();
    if (this.isSharedRemoteContext() || isWorkspaceScopedRemoteRoute) {
      const statePath = this.getRoutePath(RuntimeApiEndpoint.GET_LIVE_STREAM_STATE_PUBLIC, {
        sessionId,
      });

      try {
        const state = await makeRequest<Record<string, any>>(
          this.context,
          'GET',
          statePath,
          undefined,
          {
            sessionId,
          }
        );
        return { events: [], snapshots: state };
      } catch {
        return null;
      }
    } else {
      // Desktop/User: use full snapshots endpoint (agentId in path)
      const targetAgentId = normalizeRuntimeAgentId(agentId ?? this.agentId ?? null);
      if (!targetAgentId) {
        throw new Error('Agent ID is required');
      }

      const path = this.getRoutePath(RuntimeApiEndpoint.GET_SESSION_LIVE_STREAMS, {
        agentId: targetAgentId,
        sessionId,
      });
      const params = new URLSearchParams();
      if (typeof options?.tail === 'number' && Number.isFinite(options.tail) && options.tail > 0) {
        params.set('tail', String(Math.floor(options.tail)));
      }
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
          pathWithQuery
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
  async checkAuth(requestedSessionId?: string): Promise<AuthCheckResponse> {
    const forceWorkspaceScopedRemoteAuth =
      typeof window !== 'undefined' && isWorkspaceScopedPublicRemote();
    const effectiveContext: ChatContext = forceWorkspaceScopedRemoteAuth ? 'remote' : this.context;
    const routePath = this.getRoutePath(RuntimeApiEndpoint.CHECK_AUTH);
    const shouldUseScopedRemoteRouter =
      effectiveContext === 'remote' &&
      (forceWorkspaceScopedRemoteAuth ||
        this.isSharedRemoteContext() ||
        (shouldUseLocalDesktopApiForRemoteRuntime() && isWorkspaceScopedPublicRemote()));
    const basePath = shouldUseScopedRemoteRouter
      ? `${getScopedRemoteApiPrefix()}${routePath}`
      : routePath;
    const path = forceWorkspaceScopedRemoteAuth ? basePath : this.appendAgentIdParam(basePath);
    const pathWithSession = (() => {
      if (typeof window === 'undefined') {
        return path;
      }
      const sessionIdFromArg =
        typeof requestedSessionId === 'string' ? requestedSessionId.trim() : '';
      const currentPathSessionId = extractSessionIdFromPathname(window.location.pathname) || '';
      const sessionId =
        sessionIdFromArg ||
        currentPathSessionId ||
        new URLSearchParams(window.location.search).get('sessionId')?.trim();
      if (forceWorkspaceScopedRemoteAuth) {
        if (!sessionId) {
          return path;
        }
        const params = new URLSearchParams(path.includes('?') ? path.split('?')[1] : '');
        if (!params.has('sessionId')) {
          params.set('sessionId', sessionId);
        }
        const [pathname] = path.split('?');
        const query = params.toString();
        return query ? `${pathname}?${query}` : pathname;
      }
      if (!this.isSharedRemoteContext()) {
        return path;
      }
      if (!sessionId) {
        return path;
      }
      const params = new URLSearchParams(path.includes('?') ? path.split('?')[1] : '');
      if (sessionId && !params.has('sessionId')) {
        params.set('sessionId', sessionId);
      }
      const [pathname] = path.split('?');
      const query = params.toString();
      return query ? `${pathname}?${query}` : pathname;
    })();
    if (forceWorkspaceScopedRemoteAuth && typeof window !== 'undefined') {
      const requestedSessionIdFromPath =
        extractSessionIdFromPathname(window.location.pathname) || null;
      const requestedSessionIdFromQuery =
        new URLSearchParams(window.location.search).get('sessionId')?.trim() || null;
      const effectiveSessionId =
        (typeof requestedSessionId === 'string' && requestedSessionId.trim().length > 0
          ? requestedSessionId.trim()
          : null) ||
        requestedSessionIdFromPath ||
        requestedSessionIdFromQuery;
      if (!effectiveSessionId) {
        const runtime = getRemoteRuntime();
        console.info('[RuntimeAPI] Skipping bare workspace-scoped checkAuth()', {
          workspaceId: runtime.workspaceId,
          authReady: runtime.authReady,
        });
        return { authenticated: runtime.authReady !== false };
      }
    }
    let registeredAuthInflightKey: string | null = null;
    try {
      const shouldUseLightweightSharedAuth =
        this.isSharedRemoteContext() &&
        !forceWorkspaceScopedRemoteAuth &&
        !this.hasWorkspaceContext();
      const authPath = shouldUseLightweightSharedAuth
        ? appendQueryParamIfMissing(pathWithSession, 'lightweight', '1')
        : pathWithSession;
      const authCacheKey = shouldUseLightweightSharedAuth ? getPublicAuthCacheKey(authPath) : null;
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
          return await inflight;
        }
      }

      const requestPromise = makeRequest<AuthCheckResponse>(effectiveContext, 'GET', authPath);
      if (authCacheKey) {
        publicAuthCheckInflight.set(authCacheKey, requestPromise);
        registeredAuthInflightKey = authCacheKey;
      }

      const response = await requestPromise;
      if (authCacheKey && response.authenticated !== false) {
        publicAuthCheckCache.set(authCacheKey, {
          expiresAt: Date.now() + PUBLIC_AUTH_CACHE_TTL_MS,
          response,
        });
      }
      if (this.isSharedRemoteContext() && response.sessionId) {
        setPublicChatAuthSessionId(response.sessionId);
        if (response.cryptoEnabled) {
          const apiKey = getPublicRuntimeApiKey();
          if (apiKey) {
            try {
              await storeApiKey(response.sessionId, apiKey);
            } catch (error) {
              console.warn('[RuntimeAPI] Failed to refresh public chat API key:', error);
            }
          }
        }
        if (
          !isWorkspaceScopedPublicRemote() &&
          response.sessionOwnerSessionId &&
          response.sessionOwnerToken
        ) {
          setPublicChatSessionOwnerToken(
            response.sessionOwnerSessionId,
            response.sessionOwnerToken
          );
        }
      }
      return response;
    } catch (err: any) {
      if (err.status === 401 && this.isSharedRemoteContext()) {
        const authMode =
          err?.body?.authMode === 'email' || err?.body?.authMode === 'api_key'
            ? err.body.authMode
            : null;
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

        if (isWorkspaceScopedPublicRemote()) {
          return { authenticated: false };
        }

        // Pure public remote chat uses 401 to indicate the API key is missing/invalid
        // when the server did not provide a more specific auth mode payload.
        return { authenticated: false, requiresApiKey: true };
      }
      throw err;
    } finally {
      if (registeredAuthInflightKey) {
        publicAuthCheckInflight.delete(registeredAuthInflightKey);
      }
    }
  }

  /**
   * Authenticate with API key (public chat only).
   */
  async authenticateWithApiKey(apiKey: string): Promise<AuthCheckResponse> {
    if (!this.isSharedRemoteContext()) {
      throw new Error('API key authentication is only available in public chat mode');
    }

    const basePath = this.getRoutePath(RuntimeApiEndpoint.AUTHENTICATE);
    const path = this.appendAgentIdParam(basePath);
    const response = await makeRequest<AuthCheckResponse>(this.context, 'POST', path, {
      apiKey,
      cryptoEnabled: false,
    });
    if (response.sessionId) {
      setPublicChatAuthSessionId(response.sessionId);
      if (response.cryptoEnabled) {
        try {
          await storeApiKey(response.sessionId, apiKey);
        } catch (error) {
          console.warn('[RuntimeAPI] Failed to persist public chat API key:', error);
        }
      }
    }
    return response;
  }

  // ---------------------------------------------------------------------------
  // SSE Stream URLs
  // ---------------------------------------------------------------------------

  /**
   * Append agentId query parameter to path when needed.
   *
   * Public remote routes resolve agent from the authenticated API key / workspace scope.
   * Adding a query agentId on workspace-scoped public routes disables the server-side
   * workspace auth bypass and causes stream requests to be rejected.
   */
  private appendAgentIdParam(path: string, explicitAgentId?: string | null): string {
    const candidate = (explicitAgentId ?? this.agentId ?? getAgentIdFromWindow() ?? '').trim();
    if (!candidate) {
      return path;
    }

    if (this.isSharedRemoteContext()) {
      const normalizedExplicitAgentId =
        typeof explicitAgentId === 'string' && explicitAgentId.trim().length > 0
          ? explicitAgentId.trim()
          : null;
      const workspaceBootstrapAgentId =
        normalizedExplicitAgentId &&
        isWorkspaceScopedAgentOverrideTarget(path) &&
        isPublicAgentOverrideAllowedPath(path)
          ? normalizedExplicitAgentId
          : null;
      const overrideAgentId =
        normalizedExplicitAgentId === PUBLIC_REMOTE_AGENT_OVERRIDE_ID
          ? PUBLIC_REMOTE_AGENT_OVERRIDE_ID
          : workspaceBootstrapAgentId;
      if (
        !overrideAgentId ||
        !isWorkspaceScopedAgentOverrideTarget(path) ||
        !isPublicAgentOverrideAllowedPath(path)
      ) {
        return path;
      }

      try {
        const parsed = new URL(path, 'http://localhost');
        if (parsed.searchParams.has('agentId')) {
          return `${parsed.pathname}${parsed.search}${parsed.hash}`;
        }
        parsed.searchParams.set('agentId', overrideAgentId);
        return `${parsed.pathname}${parsed.search}${parsed.hash}`;
      } catch {
        const separator = path.includes('?') ? '&' : '?';
        return `${path}${separator}agentId=${encodeURIComponent(overrideAgentId)}`;
      }
    }

    try {
      const parsed = new URL(path, 'http://localhost');
      if (parsed.searchParams.has('agentId')) {
        return `${parsed.pathname}${parsed.search}${parsed.hash}`;
      }
      parsed.searchParams.set('agentId', candidate);
      return `${parsed.pathname}${parsed.search}${parsed.hash}`;
    } catch {
      const separator = path.includes('?') ? '&' : '?';
      return `${path}${separator}agentId=${encodeURIComponent(candidate)}`;
    }
  }

  /**
   * Get the URL for the active sessions SSE stream.
   * Used by sseSubscriptionManager to subscribe to session updates.
   */
  getActiveSessionsStreamUrl(): string {
    const basePath = this.getRoutePath(RuntimeApiEndpoint.ACTIVE_CHATS_STREAM);
    const path = this.appendAgentIdParam(basePath);
    return buildUrlForContext(this.context, path);
  }

  /**
   * Get the URL for session events SSE stream.
   * Used by sessionEventsManager to subscribe to individual session events.
   */
  getSessionEventsStreamUrl(sessionId: string, agentId?: string | null): string {
    const basePath = this.getRoutePath(RuntimeApiEndpoint.SESSION_EVENTS_STREAM, { sessionId });
    const path = this.appendAgentIdParam(basePath, agentId ?? null);
    return buildUrlForContext(this.context, path);
  }

  /**
   * Get the URL for provider invocation streaming.
   * Used by useProviderInvocationStream for chat responses.
   *
   * @param agentId - The agent ID for desktop and remote chat requests
   */
  getProviderStreamUrl(agentId?: string | null): string {
    const endpoint = RuntimeApiEndpoint.PROVIDER_STREAM_PUBLIC;
    const basePath = this.getRoutePath(endpoint);
    let path = basePath;

    const targetAgentId = agentId ?? this.agentId;
    if (!this.isSharedRemoteContext()) {
      if (targetAgentId) {
        path = `${basePath}?agentId=${encodeURIComponent(targetAgentId)}`;
      }
    } else {
      path = this.appendAgentIdParam(basePath, targetAgentId ?? null);
    }

    return buildUrlForContext(this.context, path);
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

  // ---------------------------------------------------------------------------
  // Request Headers
  // ---------------------------------------------------------------------------

  /**
   * Build request headers for API calls.
   *
   * This is the single source of truth for building headers that include:
   * - OAuth authorization (Authorization, X-Aglit-Authorization)
   * - 2FA session token (X-Aglit-Remote-Session)
   * - Public chat API key (x-api-key) for remote chat requests when required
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
    options?: { agentId?: string; contentType?: string; sessionId?: string; path?: string }
  ): Promise<Record<string, string>> {
    const headers = await buildHeaders(this.context, options?.path ?? '', method, body, {
      sessionId: options?.sessionId,
    });

    // Override Content-Type if specified
    if (options?.contentType) {
      headers['Content-Type'] = options.contentType;
    }

    // Agent ID is passed via query parameter, not header
    // This is for security - headers can be spoofed on published subdomains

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
    agentId?: string,
    sessionId?: string,
    options?: { attachments?: SendMessageAttachmentInput[] | null }
  ): Promise<{ success: boolean; sessionId?: string }> {
    const targetAgentId = agentId ?? this.agentId;
    const targetSessionId = sessionId ?? this.sessionId;
    if (!targetAgentId && !this.isSharedRemoteContext()) {
      throw new Error('Agent ID is required for sending messages in non-public context');
    }

    const requestBody: Record<string, any> = {
      query: message,
      message,
    };
    if (targetSessionId) {
      requestBody.sessionId = targetSessionId;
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
      if (targetAgentId && targetAgentId.trim().length > 0) {
        this.agentId = targetAgentId.trim();
      }
      // Desktop and scoped remote chat both use the provider stream route for sends.
      // The server decides between SSE mode and JSON ack mode based on Accept.
      const basePath = this.getRoutePath(RuntimeApiEndpoint.PROVIDER_STREAM_PUBLIC);
      const path = this.appendAgentIdParam(basePath, targetAgentId ?? null);
      const response = await makeRequest<{ success?: boolean; sessionId?: string }>(
        this.context,
        'POST',
        path,
        requestBody,
        {
          sessionId: targetSessionId ?? undefined,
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
    const path = this.appendAgentIdParam(basePath, targetAgentId ?? null);
    const response = await makeRequest<{ success?: boolean; sessionId?: string }>(
      this.context,
      'POST',
      path,
      requestBody,
      {
        sessionId: targetSessionId ?? undefined,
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

  // ---------------------------------------------------------------------------
  // Generic Fetch
  // ---------------------------------------------------------------------------

  /**
   * Execute a tool via MCP format.
   *
   * This handles the context-specific routing:
   * - Public chat: POST /tools/execute (agent determined by API key)
   * - User remote / Desktop: POST /agents/{agentId}/tools/execute
   *
   * @param request - MCP tool execution request
   * @param agentId - Agent ID (used for non-public contexts)
   * @returns Tool execution response
   */
  async executeTool<T = any>(request: any, agentId?: string): Promise<T> {
    const resolvedAgentId =
      normalizeRuntimeAgentId(agentId ?? this.agentId ?? null) || 'root-agent';
    const shouldUseScopedRemoteRouter =
      this.context === 'remote' &&
      (this.isSharedRemoteContext() ||
        (shouldUseLocalDesktopApiForRemoteRuntime() && isWorkspaceScopedPublicRemote()));

    const path = withScopedRemoteWorkspaceContext(
      shouldUseScopedRemoteRouter
        ? this.appendAgentIdParam(
            `${getScopedRemoteApiPrefix()}/tools/execute`,
            isWorkspaceScopedPublicRemote() ? PUBLIC_REMOTE_AGENT_OVERRIDE_ID : resolvedAgentId
          )
        : `/agents/${encodeURIComponent(resolvedAgentId)}/tools/execute`
    );

    return this.fetchJson<T>('POST', path, request);
  }

  async approvePendingTool(
    toolExecutionId: string,
    options?: { sessionId?: string; reason?: string; manualActionId?: string }
  ): Promise<{ success: boolean }> {
    const normalizedToolExecutionId = toolExecutionId.trim();
    if (!normalizedToolExecutionId) {
      throw new Error('Tool execution ID is required');
    }

    const path = withScopedRemoteWorkspaceContext(
      `/tools/approval/${encodeURIComponent(normalizedToolExecutionId)}/approve`
    );
    return makeRequest<{ success: boolean }>(
      this.context,
      'POST',
      path,
      {
        ...(options?.sessionId ? { targetSessionId: options.sessionId } : {}),
        ...(options?.reason ? { reason: options.reason } : {}),
        ...(options?.manualActionId ? { manualActionId: options.manualActionId } : {}),
      },
      {
        sessionId: options?.sessionId,
      }
    );
  }

  async rejectPendingTool(
    toolExecutionId: string,
    options: { sessionId?: string; reason: string }
  ): Promise<{ success: boolean }> {
    const normalizedToolExecutionId = toolExecutionId.trim();
    if (!normalizedToolExecutionId) {
      throw new Error('Tool execution ID is required');
    }

    const path = withScopedRemoteWorkspaceContext(
      `/tools/approval/${encodeURIComponent(normalizedToolExecutionId)}/reject`
    );
    return makeRequest<{ success: boolean }>(
      this.context,
      'POST',
      path,
      {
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
    options?: { reason?: string; skipTouchId?: boolean }
  ): Promise<{ success: boolean }> {
    const normalizedSessionId = sessionId.trim();
    if (!normalizedSessionId) {
      throw new Error('Session ID is required');
    }

    const path = withScopedRemoteWorkspaceContext('/tools/approval/approve-all');
    return makeRequest<{ success: boolean }>(
      this.context,
      'POST',
      path,
      {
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
  async requestEndpoint<T = any>(
    endpoint: RuntimeApiEndpointType,
    options: {
      method?: string;
      params?: Record<string, string>;
      body?: unknown;
      sessionId?: string;
      query?: Record<string, string | number | boolean | null | undefined>;
    } = {}
  ): Promise<T> {
    const { method, params, body, sessionId, query } = options;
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
      sessionId: resolvedSessionId,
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
   * @param path - API path (e.g., '/session-assets/agent/session/...')
   * @param body - Optional request body
   * @returns Parsed JSON response
   */
  async fetchJson<T = any>(method: string, path: string, body?: any): Promise<T> {
    return makeRequest<T>(this.context, method, path, body);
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
export const createDesktopRuntimeAPI = (agentId?: string): RuntimeAPI => {
  return new RuntimeAPI({ context: 'desktop', agentId });
};

/**
 * Create a RuntimeAPI instance for remote device context.
 */
export const createUserRemoteRuntimeAPI = (agentId: string): RuntimeAPI => {
  return new RuntimeAPI({ context: 'remote', agentId });
};

/**
 * Create a RuntimeAPI instance for remote device context.
 */
export const createPublicRemoteRuntimeAPI = (agentId?: string): RuntimeAPI => {
  return new RuntimeAPI({ context: 'remote', agentId });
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
  const detectedAgentId = getAgentIdFromWindow();

  if (!_runtimeAPIInstance) {
    _runtimeAPIInstance = new RuntimeAPI({
      context: detectedContext,
      agentId: detectedAgentId,
    });
    return _runtimeAPIInstance;
  }

  if (_runtimeAPIInstance.getContext() !== detectedContext) {
    _runtimeAPIInstance = new RuntimeAPI({
      context: detectedContext,
      agentId: detectedAgentId,
      sessionId: _runtimeAPIInstance.getSessionId(),
    });
    return _runtimeAPIInstance;
  }

  if (detectedAgentId && _runtimeAPIInstance.getAgentId() !== detectedAgentId) {
    _runtimeAPIInstance.setAgentId(detectedAgentId);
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
  getActiveSessionsStreamUrl(): string {
    return getRuntimeAPI().getActiveSessionsStreamUrl();
  },

  getSessionEventsStreamUrl(sessionId: string, agentId?: string | null): string {
    return getRuntimeAPI().getSessionEventsStreamUrl(sessionId, agentId);
  },

  getProviderStreamUrl(agentId?: string | null): string {
    return getRuntimeAPI().getProviderStreamUrl(agentId);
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

  hasWorkspaceContext(): boolean {
    return getRuntimeAPI().hasWorkspaceContext();
  },

  getContext(): ChatContext {
    return getRuntimeAPI().getContext();
  },

  getRequestHeaders(
    method: string,
    body?: any,
    options?: { agentId?: string; contentType?: string; sessionId?: string; path?: string }
  ): Promise<Record<string, string>> {
    return getRuntimeAPI().getRequestHeaders(method, body, options);
  },

  // Session asset methods
  getLiveStreamState(sessionId: string, agentId?: string): Promise<Record<string, any> | null> {
    return getRuntimeAPI().getLiveStreamState(sessionId, agentId);
  },

  getLiveStreamSnapshots(
    sessionId: string,
    agentId?: string,
    options?: LiveStreamSnapshotQueryOptions
  ): Promise<{ events?: any[]; snapshots?: Record<string, any> } | null> {
    return getRuntimeAPI().getLiveStreamSnapshots(sessionId, agentId, options);
  },

  // Generic fetch method
  fetchJson<T = any>(method: string, path: string, body?: any): Promise<T> {
    return getRuntimeAPI().fetchJson<T>(method, path, body);
  },

  // Session management methods
  initSession(params: InitSessionParams): Promise<InitSessionResponse> {
    return getRuntimeAPI().initSession(params);
  },

  checkAuth(requestedSessionId?: string): Promise<AuthCheckResponse> {
    return getRuntimeAPI().checkAuth(requestedSessionId);
  },

  sendMessage(
    message: string,
    agentId?: string,
    sessionId?: string,
    options?: { attachments?: SendMessageAttachmentInput[] | null }
  ): Promise<{ success: boolean; sessionId?: string; error?: string }> {
    return getRuntimeAPI().sendMessage(message, agentId, sessionId, options);
  },

  stopChat(sessionId?: string): Promise<StopChatResponse> {
    return getRuntimeAPI().stopChat(sessionId);
  },

  getProactiveExamplePhrases(
    sessionId?: string | null,
    options?: { agentId?: string; limit?: number }
  ): Promise<ProactiveExamplePhrasesResponse> {
    return getRuntimeAPI().getProactiveExamplePhrases(sessionId, options);
  },

  getHomePersonalization(
    workspaceId?: string | null,
    options?: { scopeId?: string | null }
  ): Promise<HomePersonalizationResponse> {
    return getRuntimeAPI().getHomePersonalization(workspaceId, options);
  },

  getAgent(agentId: string): Promise<ApiAgent | null> {
    return getRuntimeAPI().getAgent(agentId);
  },

  getAgentChatConfig(agentId: string): Promise<GetAgentChatConfigResponse | null> {
    return getRuntimeAPI().getAgentChatConfig(agentId);
  },

  // Tool execution
  executeTool<T = any>(request: any, agentId?: string): Promise<T> {
    return getRuntimeAPI().executeTool<T>(request, agentId);
  },

  approvePendingTool(
    toolExecutionId: string,
    options?: { sessionId?: string; reason?: string; manualActionId?: string }
  ): Promise<{ success: boolean }> {
    return getRuntimeAPI().approvePendingTool(toolExecutionId, options);
  },

  rejectPendingTool(
    toolExecutionId: string,
    options: { sessionId?: string; reason: string }
  ): Promise<{ success: boolean }> {
    return getRuntimeAPI().rejectPendingTool(toolExecutionId, options);
  },

  approveAllPendingTools(
    sessionId: string,
    options?: { reason?: string; skipTouchId?: boolean }
  ): Promise<{ success: boolean }> {
    return getRuntimeAPI().approveAllPendingTools(sessionId, options);
  },
};

// ============================================================================
// Re-exports for Convenience
// ============================================================================

// Re-export auth helpers so consumers don't need to import from config/api
export { getRemoteUserAuthHeaders, getPublicRuntimeApiKey } from '../config/api';

// Re-export context detection utilities
export { detectContext, getAgentIdFromWindow };
const getScopedRemoteApiPrefix = (): string =>
  getRemoteRuntime().apiBasePath ?? REMOTE_WORKSPACE_RUNTIME_API_PREFIX;
