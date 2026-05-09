import { createPublicApiClient } from '@aglit-ai/public-api-client';

import {
  getApiUrl,
  getRemoteAuthSessionId,
  getRemoteOwnerSessionContext,
  getRemoteDeviceId,
  getRemoteWorkspaceIdFromLocation,
  REMOTE_API_PREFIX,
  getRemoteSessionClientId,
  getRemoteSessionToken,
  getRemoteUserAuthHeaders,
  getDesktopLocalApiBaseUrl,
} from '../config/api';
import { setRemoteSessionOwnerToken } from '../config/api-auth-storage';
import {
  getRemoteRuntime,
  hasRemoteWorkspaceContext,
  isUserRemoteRuntime,
} from '../config/remote-runtime';
import { getSigningHeaders } from '../utils/requestSigning';
import {
  decryptPayload,
  encryptPayload,
  isEncryptedEnvelope,
  type EncryptedPayloadEnvelope,
} from '../utils/requestEncryption';
import {
  decryptBody as decryptSymmetricBody,
  encryptBody as encryptSymmetricBody,
  getSigningHeaders as getSymmetricSigningHeaders,
  hasCryptoKey,
  isEncryptedPayload as isSymmetricEncryptedPayload,
} from '../utils/symmetricCrypto';

import {
  hasHeader,
  IpcCache,
  isExpectedSubscriptionAuthIpcEnvelope,
  isRecord,
  isSessionOwnerTokenError,
  type APIRequest,
} from './api-client-helpers';

const HOST_SESSION_COOKIE_NAME = 'aglit_session_id';
const HOST_CSRF_COOKIE_NAME = 'aglit_csrf_token';
const LEGACY_CSRF_COOKIE_NAME = '_csrf';

const isLocalAppHostname = (hostname: string): boolean => hostname === 'app.localhost';

const readBrowserCookie = (name: string): string | null => {
  if (typeof document === 'undefined') {
    return null;
  }

  try {
    const cookies = document.cookie.split(';');
    for (const cookie of cookies) {
      const [cookieName, ...valueParts] = cookie.trim().split('=');
      if (cookieName !== name) {
        continue;
      }
      const value = decodeURIComponent(valueParts.join('=')).trim();
      return value.length > 0 ? value : null;
    }
  } catch {
    // Ignore cookie parsing failures.
  }

  return null;
};

const writeHostCookie = (name: string, value: string): void => {
  if (typeof document === 'undefined' || typeof window === 'undefined') {
    return;
  }

  const attributes = ['path=/', 'SameSite=Lax'];
  if (window.location.protocol === 'https:') {
    attributes.push('Secure');
  }
  document.cookie = `${name}=${encodeURIComponent(value)}; ${attributes.join('; ')}`;
};

const resolvePublicApiBaseUrl = (): string => {
  if (typeof window !== 'undefined' && typeof window.location?.origin === 'string') {
    return window.location.origin;
  }
  return '';
};

/**
 * API client that automatically chooses between IPC (Electron) and REST (web)
 * based on the environment, without the calling code needing to know.
 */
class ApiClient {
  private ipcCache: IpcCache = new IpcCache();
  private static readonly REMOTE_SESSION_HEADER = 'x-aglit-public-chat-session';
  private static readonly TUNNEL_RETRY_MAX_ATTEMPTS = 4;
  private static readonly TUNNEL_RETRY_DELAY_MS = 1200;
  private publicApiClient = createPublicApiClient({
    baseUrl: resolvePublicApiBaseUrl(),
    credentials: 'include',
  });
  private hostSessionHydrationPromise: Promise<void> | null = null;
  private shouldUseLocalDesktopApiForRemoteRuntime(): boolean {
    if (typeof window === 'undefined') {
      return false;
    }
    return (
      (window as Window & { __AGLIT_LOCAL_DESKTOP_DIRECT__?: boolean })
        .__AGLIT_LOCAL_DESKTOP_DIRECT__ === true
    );
  }

  private async refreshPublicSessionOwnerToken(
    sessionId: string,
    requestHeaders?: Record<string, string>,
    requestPath?: string
  ): Promise<boolean> {
    const trimmedSessionId = sessionId.trim();
    if (!trimmedSessionId || typeof window === 'undefined') {
      return false;
    }

    const extractAgentIdFromPath = (candidatePath?: string): string | null => {
      if (!candidatePath || typeof candidatePath !== 'string') {
        return null;
      }
      try {
        const parsed = new URL(candidatePath, 'http://localhost');
        const value = parsed.searchParams.get('agentId');
        if (!value) {
          return null;
        }
        const trimmed = value.trim();
        return trimmed.length > 0 ? trimmed : null;
      } catch {
        return null;
      }
    };
    const scopedAgentId =
      extractAgentIdFromPath(requestPath) ||
      (() => {
        const value = new URLSearchParams(window.location.search).get('agentId');
        if (typeof value !== 'string') {
          return null;
        }
        const trimmed = value.trim();
        return trimmed.length > 0 ? trimmed : null;
      })() ||
      'root-agent';
    const extractWorkspaceContextFromPath = (
      candidatePath?: string
    ): { workspaceId: string | null; deviceId: string | null; isScopedRemote: boolean } => {
      const fallbackWorkspaceId = getRemoteWorkspaceIdFromLocation();
      const fallbackDeviceId = getRemoteDeviceId();
      if (!candidatePath || typeof candidatePath !== 'string') {
        return {
          workspaceId: fallbackWorkspaceId,
          deviceId: fallbackDeviceId,
          isScopedRemote: Boolean(fallbackWorkspaceId),
        };
      }
      try {
        const parsed = new URL(candidatePath, 'http://localhost');
        const workspaceId = parsed.searchParams.get('workspaceId')?.trim() || fallbackWorkspaceId;
        const deviceId = parsed.searchParams.get('deviceId')?.trim() || fallbackDeviceId;
        const isCanonicalDeviceRoute = parsed.pathname.startsWith('/devices/');
        const isScopedRemote = Boolean(workspaceId) && !isCanonicalDeviceRoute;
        return {
          workspaceId: workspaceId || null,
          deviceId: deviceId || null,
          isScopedRemote,
        };
      } catch {
        return {
          workspaceId: fallbackWorkspaceId,
          deviceId: fallbackDeviceId,
          isScopedRemote: Boolean(fallbackWorkspaceId),
        };
      }
    };
    const workspaceContext = extractWorkspaceContextFromPath(requestPath);
    if (workspaceContext.isScopedRemote) {
      return false;
    }
    const authPath = (() => {
      const searchParams = new URLSearchParams();
      if (workspaceContext.workspaceId) {
        searchParams.set('workspaceId', workspaceContext.workspaceId);
      }
      if (workspaceContext.deviceId) {
        searchParams.set('deviceId', workspaceContext.deviceId);
      }
      if (scopedAgentId && !workspaceContext.isScopedRemote) {
        searchParams.set('agentId', scopedAgentId);
      }
      const search = searchParams.toString();
      return `/auth?${search}`;
    })();
    const headers: Record<string, string> = {
      Accept: 'application/json',
      ...getRemoteUserAuthHeaders(),
    };

    if (requestHeaders) {
      for (const [key, value] of Object.entries(requestHeaders)) {
        const lower = key.toLowerCase();
        if (lower === 'x-aglit-session-owner') {
          continue;
        }
        if (!hasHeader(headers, key)) {
          headers[key] = value;
        }
      }
    }

    try {
      const response = await fetch(this.getApiUrl(authPath), {
        method: 'GET',
        headers,
        credentials: 'include',
      });
      if (!response.ok) {
        return false;
      }

      const payload = (await response.json().catch(() => null)) as Record<string, unknown> | null;
      if (!payload || typeof payload !== 'object') {
        return false;
      }

      const ownerToken =
        typeof payload.sessionOwnerToken === 'string' && payload.sessionOwnerToken.trim().length > 0
          ? payload.sessionOwnerToken.trim()
          : null;
      const ownerSessionId =
        typeof payload.sessionOwnerSessionId === 'string' &&
        payload.sessionOwnerSessionId.trim().length > 0
          ? payload.sessionOwnerSessionId.trim()
          : trimmedSessionId;

      if (!ownerToken) {
        return false;
      }

      setRemoteSessionOwnerToken(ownerSessionId, ownerToken);
      return true;
    } catch {
      return false;
    }
  }

  private isWebRtcViewerEventsPath(path: string): boolean {
    return (
      path.includes('/remote-desktop/webrtc/sessions/') &&
      path.includes('/events') &&
      path.includes('role=viewer')
    );
  }

  private shouldSuppressWebRtcViewerPollError(path: string, error: unknown): boolean {
    if (!this.isWebRtcViewerEventsPath(path)) {
      return false;
    }
    const message =
      error instanceof Error
        ? error.message
        : typeof error === 'string'
          ? error
          : typeof error === 'object' && error && 'message' in error
            ? String((error as { message?: unknown }).message ?? '')
            : String(error ?? '');
    const normalized = message.toLowerCase();
    return (
      normalized.includes('agent_error') ||
      normalized.includes('tunnel_unreachable') ||
      normalized.includes('bad gateway') ||
      normalized.includes('gateway timeout') ||
      normalized.includes('http 502') ||
      normalized.includes('http 504')
    );
  }

  private shouldAttemptJsonParse(responseText: string, isJsonResponse: boolean): boolean {
    if (isJsonResponse) {
      return true;
    }
    const trimmed = responseText.trim();
    return trimmed.startsWith('{') || trimmed.startsWith('[');
  }

  private async parseEncryptedResponseBody(
    payload: unknown,
    isSymmetricRemoteMode: boolean
  ): Promise<unknown> {
    if (isSymmetricRemoteMode) {
      const remoteAuthSessionId = getRemoteAuthSessionId();
      if (!remoteAuthSessionId) {
        throw new Error('Remote session is missing for encrypted response');
      }
      if (!isSymmetricEncryptedPayload(payload)) {
        throw new Error('Encrypted remote response payload was malformed');
      }
      return decryptSymmetricBody(remoteAuthSessionId, payload);
    }

    if (!isEncryptedEnvelope(payload)) {
      throw new Error('Encrypted response payload was malformed');
    }
    return decryptPayload(payload as EncryptedPayloadEnvelope);
  }

  private shouldRetryTunnelBootstrap(
    request: APIRequest,
    path: string,
    errorBody: unknown
  ): boolean {
    if (request.method !== 'GET') {
      return false;
    }
    const runtime = getRemoteRuntime();
    if (!runtime.enabled || !runtime.workspaceId) {
      return false;
    }
    const normalizedPath = path.startsWith('/') ? path : `/${path}`;
    const isWorkspaceBootstrapPath =
      normalizedPath.startsWith('/system/package-resources/references') ||
      normalizedPath.startsWith(`${REMOTE_API_PREFIX}/system/package-resources/references`);
    if (!isWorkspaceBootstrapPath) {
      return false;
    }
    const reason =
      isRecord(errorBody) && typeof errorBody.error === 'string'
        ? errorBody.error.toLowerCase()
        : '';
    const message =
      isRecord(errorBody) && typeof errorBody.message === 'string'
        ? errorBody.message.toLowerCase()
        : typeof errorBody === 'string'
          ? errorBody.toLowerCase()
          : '';
    return reason === 'tunnel_unreachable' || message.includes('tunnel not ready');
  }

  private async waitForTunnelRetry(attempt: number): Promise<void> {
    const multiplier = Math.max(1, attempt);
    const delayMs = ApiClient.TUNNEL_RETRY_DELAY_MS * multiplier;
    await new Promise(resolve => {
      window.setTimeout(resolve, delayMs);
    });
  }

  private shouldAttachRemoteApiKey(resolvedPath: string): boolean {
    if (this.shouldUseLocalDesktopApiForRemoteRuntime()) {
      return false;
    }
    const normalized = resolvedPath.startsWith('/') ? resolvedPath : `/${resolvedPath}`;
    const runtime = typeof window !== 'undefined' ? getRemoteRuntime() : null;
    const isWorkspaceApiKeyMode = Boolean(runtime?.workspaceId);
    const isRemoteChatMode = Boolean(runtime?.enabled && !runtime.workspaceId);
    if (isRemoteChatMode && !normalized.startsWith(REMOTE_API_PREFIX)) {
      return true;
    }
    if (isWorkspaceApiKeyMode && !normalized.startsWith(REMOTE_API_PREFIX)) {
      return true;
    }
    return normalized.startsWith(REMOTE_API_PREFIX);
  }

  private extractChatSessionIdFromPath(path: string): string | null {
    const match = path.match(/\/chats\/([^/?#]+)/i);
    if (!match || typeof match[1] !== 'string') {
      return null;
    }
    try {
      return decodeURIComponent(match[1]).trim() || null;
    } catch {
      return match[1].trim() || null;
    }
  }

  private isElectron(): boolean {
    return !!(window.electronAPI && typeof window.electronAPI === 'object');
  }

  private shouldHydrateHostSessionCookies(): boolean {
    if (typeof window === 'undefined') {
      return false;
    }

    const { hostname } = window.location;
    return hostname === 'app.aglit.ai' || hostname.endsWith('.aglit.ai') || isLocalAppHostname(hostname);
  }

  private hasUsableHostSessionCookies(): boolean {
    return Boolean(readBrowserCookie(HOST_SESSION_COOKIE_NAME) && readBrowserCookie(HOST_CSRF_COOKIE_NAME));
  }

  private async hydrateHostSessionCookies(): Promise<void> {
    if (!this.shouldHydrateHostSessionCookies() || this.hasUsableHostSessionCookies()) {
      return;
    }

    if (!this.hostSessionHydrationPromise) {
      this.hostSessionHydrationPromise = (async () => {
        try {
          const payload = await this.publicApiClient.invoke('/me/session-transfer', {}, {
            headers: {
              ...getRemoteUserAuthHeaders(),
            },
          });
          const sessionId =
            typeof payload?.sessionId === 'string' && payload.sessionId.trim().length > 0
              ? payload.sessionId.trim()
              : null;
          const csrfToken =
            typeof payload?.csrfToken === 'string' && payload.csrfToken.trim().length > 0
              ? payload.csrfToken.trim()
              : null;

          if (sessionId) {
            writeHostCookie(HOST_SESSION_COOKIE_NAME, sessionId);
          }
          if (csrfToken) {
            writeHostCookie(HOST_CSRF_COOKIE_NAME, csrfToken);
          }
        } catch {
          // Ignore hydration failures; the request itself will surface the error.
        } finally {
          this.hostSessionHydrationPromise = null;
        }
      })();
    }

    await this.hostSessionHydrationPromise;
  }

  private getApiUrl(path: string): string {
    if (this.shouldUseLocalDesktopApiForRemoteRuntime()) {
      const baseUrl = getDesktopLocalApiBaseUrl().replace(/\/+$/, '');
      const normalizedPath = this.normalizePathForElectronIpc(path);
      const finalPath = normalizedPath.startsWith('/') ? normalizedPath : `/${normalizedPath}`;
      return `${baseUrl}${finalPath}`;
    }
    // Use the centralized getApiUrl which handles context detection via window globals
    // This properly handles: desktop (Electron), local dev (Vite), and remote contexts
    return getApiUrl(path);
  }

  private normalizePathForElectronIpc(path: string): string {
    if (!this.shouldUseLocalDesktopApiForRemoteRuntime()) {
      return path;
    }
    const normalized = path.startsWith('/') ? path : `/${path}`;
    if (normalized.startsWith(REMOTE_API_PREFIX)) {
      return normalized.slice(REMOTE_API_PREFIX.length) || '/';
    }
    return normalized;
  }

  /**
   * Generic method to call IPC endpoint (Electron) or REST endpoint (web)
   * Respects environment mode - no fallback behavior for security
   */
  async call<T = unknown, TBody = unknown>(request: APIRequest<TBody>): Promise<T> {
    // Use IPC in Electron environment (handle FormData conversion)
    if (this.isElectron() && !request.rawResponse) {
      const electronAPI = window.electronAPI as
        | { invoke?: (channel: string, payload: APIRequest<unknown>) => Promise<unknown> }
        | undefined;
      if (!electronAPI?.invoke) {
        throw new Error('Electron IPC not available');
      }

      // Check cache for GET requests (replaces HTTP caching)
      const ipcPath = this.normalizePathForElectronIpc(request.path);
      if (!request.skipCache && request.method === 'GET') {
        const cached = this.ipcCache.get(request.method, ipcPath);
        if (cached !== null) {
          return cached as T;
        }
      }

      // Invalidate cache for mutations
      if (request.method !== 'GET' && request.method !== 'HEAD' && request.method !== 'OPTIONS') {
        this.ipcCache.invalidate(ipcPath);
      }

      try {
        let ipcRequest: APIRequest<unknown> = {
          ...(request as APIRequest<unknown>),
          path: ipcPath,
        };

        // Convert FormData to base64 for IPC transmission
        if (request.isFormData && request.body instanceof FormData) {
          const formData = request.body;
          const entries: Record<
            string,
            | { type: 'file'; data: string; filename: string; mimetype: string }
            | { type: 'string'; data: string }
          > = {};

          // Extract files and convert to base64 using efficient chunked approach
          for (const [key, value] of formData.entries()) {
            if (value instanceof Blob) {
              const arrayBuffer = await value.arrayBuffer();
              const bytes = new Uint8Array(arrayBuffer);
              // Process in 32KB chunks to avoid stack overflow and O(n²) string concat
              const chunkSize = 32768;
              const chunks: string[] = [];
              for (let i = 0; i < bytes.length; i += chunkSize) {
                const chunk = bytes.subarray(i, i + chunkSize);
                chunks.push(String.fromCharCode.apply(null, chunk as unknown as number[]));
              }
              const base64 = btoa(chunks.join(''));
              entries[key] = {
                type: 'file',
                data: base64,
                filename: (value as File).name || 'recording.webm',
                mimetype: value.type || 'audio/webm',
              };
            } else {
              entries[key] = { type: 'string', data: String(value) };
            }
          }

          ipcRequest = {
            ...request,
            body: { _formData: entries } as unknown as TBody,
          };
        }

        const result = await electronAPI.invoke('api', ipcRequest);
        if (isExpectedSubscriptionAuthIpcEnvelope(request.path, result)) {
          const expectedError = new Error(result.message);
          (expectedError as Error & { status?: number; code?: string }).status = result.status;
          (expectedError as Error & { status?: number; code?: string }).code = result.code;
          throw expectedError;
        }
        // Cache successful GET responses
        if (request.method === 'GET' && !request.skipCache) {
          this.ipcCache.set(request.method, ipcPath, result);
        }
        return result as T;
      } catch (ipcError) {
        const isOptionalFeature = this.isOptionalFeature(request.path);
        const is404Error = this.is404Error(ipcError);
        const isExpectedSubscriptionAuthError =
          (request.path.startsWith('/subscriptions/status') ||
            request.path.startsWith('/subscriptions/receipts')) &&
          ipcError instanceof Error &&
          (ipcError.message.includes('ACCESS_TOKEN_EXPIRED') ||
            ipcError.message.includes('Authentication required') ||
            ipcError.message.includes('Unauthorized') ||
            ipcError.message.includes('HTTP 401'));

        if (isExpectedSubscriptionAuthError) {
          throw ipcError;
        }

        if (isOptionalFeature && is404Error) {
          console.warn(
            `⚠️ [API] Optional feature not available (IPC): ${request.method} ${request.path}`
          );
        } else {
          console.error(`❌ [API] ${request.method} ${request.path} IPC failed:`, ipcError);
        }
        throw ipcError;
      }
    }

    // Use REST in web environment or for FormData uploads
    try {
      // Substitute parameters in path for REST
      let resolvedPath = request.path;
      if (request.params) {
        for (const [key, value] of Object.entries(request.params)) {
          resolvedPath = resolvedPath.replace(`:${key}`, value);
        }
      }

      // Handle headers based on body type
      const headers: Record<string, string> = {
        ...(request.headers || {}),
      };

      const remoteAuthHeaders = getRemoteUserAuthHeaders();
      for (const [key, value] of Object.entries(remoteAuthHeaders)) {
        if (!(key in headers) && !(key.toLowerCase() in headers)) {
          headers[key] = value;
        }
      }

      if (typeof window !== 'undefined') {
        const remoteSessionToken = getRemoteSessionToken();
        if (remoteSessionToken && !hasHeader(headers, 'x-aglit-remote-session')) {
          headers['X-Aglit-Remote-Session'] = remoteSessionToken;
        }
      }

      const isWorkspaceRemotePath =
        typeof window !== 'undefined' && window.location.pathname.startsWith('/devices/');
      const remoteRuntime = typeof window !== 'undefined' ? getRemoteRuntime() : null;
      const useLocalDesktopRemote = this.shouldUseLocalDesktopApiForRemoteRuntime();
      const normalizedResolvedPath = resolvedPath.startsWith('/')
        ? resolvedPath
        : `/${resolvedPath}`;
      const isWorkspaceRemoteMode =
        !useLocalDesktopRemote &&
        typeof window !== 'undefined' &&
        Boolean(remoteRuntime?.enabled && hasRemoteWorkspaceContext(remoteRuntime));
      const isRemoteSessionMode =
        useLocalDesktopRemote ||
        Boolean(remoteRuntime?.enabled && isUserRemoteRuntime(remoteRuntime)) ||
        isWorkspaceRemoteMode;
      const isDeviceRemoteMode =
        !useLocalDesktopRemote &&
        !isWorkspaceRemoteMode &&
        typeof window !== 'undefined' &&
        ((remoteRuntime?.enabled && Boolean(remoteRuntime.workspaceId) && isWorkspaceRemotePath) ||
          isWorkspaceRemotePath);
      const isRemoteChatMode =
        !useLocalDesktopRemote &&
        !isWorkspaceRemoteMode &&
        typeof window !== 'undefined' &&
        ((!remoteRuntime?.workspaceId && !isWorkspaceRemotePath) ||
          Boolean(remoteRuntime?.enabled && !remoteRuntime.workspaceId));
      if (isRemoteSessionMode) {
        const clientInstanceId = getRemoteSessionClientId();
        if (clientInstanceId && !hasHeader(headers, 'x-aglit-client-instance')) {
          headers['X-Aglit-Client-Instance'] = clientInstanceId;
        }
      }
      const chatSessionId = this.extractChatSessionIdFromPath(normalizedResolvedPath);
      const ownerContext = getRemoteOwnerSessionContext(chatSessionId);
      const ownerAuthSessionId = ownerContext.authSessionId;
      const ownerTokenForSession = ownerContext.sessionOwnerToken;
      const hasAuthenticatedOwner = ownerContext.hasAuthenticatedOwner;
      const ownerAuthenticatedDeviceMode = isDeviceRemoteMode && hasAuthenticatedOwner;
      const usesOwnerScopedRemoteAuth = isRemoteChatMode || ownerAuthenticatedDeviceMode;
      const isSymmetricRemoteMode = usesOwnerScopedRemoteAuth;
      const hasPublicSymmetricKey =
        isSymmetricRemoteMode && ownerAuthSessionId
          ? await hasCryptoKey(ownerAuthSessionId)
          : false;
      const useSymmetricRemoteCrypto =
        isSymmetricRemoteMode &&
        !isRemoteSessionMode &&
        Boolean(ownerAuthSessionId) &&
        hasPublicSymmetricKey;
      const isPublicAuthPath =
        normalizedResolvedPath === '/auth' ||
        normalizedResolvedPath === `${REMOTE_API_PREFIX}/auth`;
      void isPublicAuthPath;
      if (useSymmetricRemoteCrypto) {
        if (
          ownerAuthSessionId &&
          !hasHeader(headers, ApiClient.REMOTE_SESSION_HEADER) &&
          this.shouldAttachRemoteApiKey(resolvedPath)
        ) {
          headers[ApiClient.REMOTE_SESSION_HEADER] = ownerAuthSessionId;
        }
        if (
          chatSessionId &&
          !hasHeader(headers, 'x-aglit-session-owner') &&
          usesOwnerScopedRemoteAuth
        ) {
          if (ownerTokenForSession) {
            headers['x-aglit-session-owner'] = ownerTokenForSession;
          }
        }
      }

      if (
        typeof window !== 'undefined' &&
        normalizedResolvedPath.includes('/live-streams/desktop/start')
      ) {
        console.log('[apiClient] desktop-start request headers', {
          path: normalizedResolvedPath,
          pathname: window.location.pathname,
          search: window.location.search,
          hasAuthorization: hasHeader(headers, 'authorization'),
          hasRemoteUserEmail: hasHeader(headers, 'x-aglit-user-email'),
          hasRemoteSession: hasHeader(headers, 'x-aglit-remote-session'),
          hasClientInstance: hasHeader(headers, 'x-aglit-client-instance'),
          headerKeys: Object.keys(headers),
        });
      }
      let body: BodyInit | undefined;

      if (!this.isElectron() && request.method !== 'GET' && request.method !== 'HEAD' && request.method !== 'OPTIONS') {
        await this.hydrateHostSessionCookies();
        const csrfToken = readBrowserCookie(HOST_CSRF_COOKIE_NAME) ?? readBrowserCookie(LEGACY_CSRF_COOKIE_NAME);
        if (csrfToken && !hasHeader(headers, 'x-aglit-csrf')) {
          headers['X-AGLIT-CSRF'] = csrfToken;
        }
      }

      // Add request signing headers for ALL requests in remote session mode (2FA)
      // This protects both read (GET) and write (POST/PUT/DELETE) operations
      // For requests in remote session mode, we need to ensure body consistency:
      // - Sign {} for empty bodies on mutating requests
      // - Send {} as actual body so server receives what was signed
      // This is critical because Express json() middleware parses {} from the wire,
      // and the server must verify JSON.stringify(req.body) + nonce matches the signature
      const isMutatingRequest =
        request.method !== 'GET' && request.method !== 'HEAD' && request.method !== 'OPTIONS';
      const shouldSignRemoteRequests =
        !request.isFormData &&
        (isRemoteSessionMode || (useSymmetricRemoteCrypto && isMutatingRequest));
      const shouldEncryptRemoteRequests =
        !request.isFormData && (isRemoteSessionMode || useSymmetricRemoteCrypto);
      const shouldDefaultEmptyBody =
        isMutatingRequest &&
        shouldSignRemoteRequests &&
        (request.body === undefined || request.body === null);
      const canonicalBody: unknown = shouldDefaultEmptyBody ? {} : request.body;
      let payloadToSend: unknown = canonicalBody;

      if (shouldEncryptRemoteRequests && payloadToSend !== undefined) {
        try {
          if (useSymmetricRemoteCrypto && ownerAuthSessionId) {
            payloadToSend = await encryptSymmetricBody(ownerAuthSessionId, payloadToSend);
          } else {
            payloadToSend = await encryptPayload(payloadToSend);
          }
        } catch (encryptionError) {
          console.warn('[API] Failed to encrypt request payload:', encryptionError);
          throw encryptionError;
        }
      }

      if (
        payloadToSend &&
        typeof payloadToSend === 'object' &&
        (payloadToSend as Partial<EncryptedPayloadEnvelope>)._aglitEncrypted === true
      ) {
        headers['X-Aglit-Encrypted'] = '1';
      }

      if (request.isFormData) {
        // For FormData, don't set Content-Type (browser will set it with boundary)
        body = request.body as BodyInit;
      } else if (payloadToSend !== undefined) {
        // For JSON, set Content-Type and stringify
        if (!('Content-Type' in headers) && !('content-type' in headers)) {
          headers['Content-Type'] = 'application/json';
        }
        body = JSON.stringify(payloadToSend);
      } else {
        // No body (non-mutating or non-remote session)
        body = undefined;
      }

      if (shouldSignRemoteRequests) {
        try {
          // Sign the body object (not stringified) - server does the same
          // For GET requests, sign {} to match Express json() behavior
          const signingTarget =
            payloadToSend !== undefined
              ? payloadToSend
              : canonicalBody !== undefined
                ? canonicalBody
                : {};
          const signingHeaders =
            useSymmetricRemoteCrypto && ownerAuthSessionId
              ? await getSymmetricSigningHeaders(ownerAuthSessionId, signingTarget ?? {})
              : await getSigningHeaders(signingTarget ?? {});
          if (signingHeaders) {
            headers['x-aglit-request-nonce'] = signingHeaders['x-aglit-request-nonce'];
            headers['x-aglit-request-signature'] = signingHeaders['x-aglit-request-signature'];
          } else {
            console.warn(
              `[API] No signing key found for request (${request.method} ${resolvedPath})`
            );
          }
        } catch (signingError) {
          // Non-fatal: request proceeds without signing (server may reject if it requires signing)
          console.warn('[API] Failed to sign request:', signingError);
        }
      }

      const fetchOptions: RequestInit = {
        method: request.method,
        headers,
        body,
      };

      if (request.skipCache) {
        fetchOptions.cache = 'no-store';
        if (!hasHeader(headers, 'cache-control')) {
          headers['Cache-Control'] = 'no-cache';
        }
        if (!hasHeader(headers, 'pragma')) {
          headers.Pragma = 'no-cache';
        }
      }

      if (typeof window !== 'undefined') {
        fetchOptions.credentials = 'include';
      }

      const response = await fetch(this.getApiUrl(resolvedPath), fetchOptions);

      // NOTE: We intentionally do NOT update the server encryption public key from API responses.
      // The key is only set during 2FA completion to avoid race conditions where old in-flight
      // responses could overwrite the new key with a stale value.

      if (request.rawResponse) {
        return response as unknown as T;
      }

      const contentType = response.headers.get('content-type') || '';
      const isJsonResponse = contentType.includes('application/json');
      const encryptedHeader = response.headers.get('x-aglit-encrypted');
      const isEncryptedResponse =
        encryptedHeader === '1' ||
        (typeof encryptedHeader === 'string' && encryptedHeader.toLowerCase() === 'true');
      const responseText = await response.text();
      let parsedBody: unknown = null;

      if (this.shouldAttemptJsonParse(responseText, isJsonResponse)) {
        if (responseText.trim().length > 0) {
          let jsonPayload: unknown;
          try {
            jsonPayload = JSON.parse(responseText);
          } catch (parseError) {
            if (isJsonResponse) {
              console.error('[API] Failed to parse JSON response:', parseError, responseText);
              throw new Error('Invalid JSON response received from server');
            }
            parsedBody = responseText;
            jsonPayload = undefined;
          }

          if (jsonPayload !== undefined) {
            const isEncryptedPayload =
              isEncryptedResponse ||
              isEncryptedEnvelope(jsonPayload) ||
              isSymmetricEncryptedPayload(jsonPayload);
            parsedBody = isEncryptedPayload
              ? await this.parseEncryptedResponseBody(jsonPayload, useSymmetricRemoteCrypto)
              : jsonPayload;
          }
        } else {
          parsedBody = null;
        }
      } else {
        parsedBody = responseText;
      }

      if (!response.ok) {
        const errorBody = parsedBody;
        let errorMessage: string;

        if (isRecord(errorBody)) {
          const errorSection = isRecord(errorBody.error) ? errorBody.error : undefined;
          errorMessage =
            (errorSection?.message as string | undefined) ||
            (errorBody.error as string | undefined) ||
            (errorBody.message as string | undefined) ||
            `REST API error: ${response.status} ${response.statusText}`;
        } else if (typeof errorBody === 'string' && errorBody.trim().length > 0) {
          const trimmed = errorBody.trim();
          const normalized = trimmed.toLowerCase();
          const isHtmlError =
            normalized.startsWith('<!doctype') ||
            normalized.startsWith('<html') ||
            trimmed.includes('502 Bad Gateway') ||
            trimmed.includes('504 Gateway Timeout') ||
            trimmed.includes('Connecting to desktop agent');
          errorMessage = isHtmlError ? `Tunnel Error (HTTP ${response.status})` : trimmed;
        } else {
          errorMessage = `REST API error: ${response.status} ${response.statusText}`;
        }

        const shouldRetryWithFreshOwnerToken =
          usesOwnerScopedRemoteAuth &&
          Boolean(chatSessionId) &&
          request.sessionOwnerRetryAttempted !== true &&
          !normalizedResolvedPath.includes('/auth') &&
          response.status === 403 &&
          isSessionOwnerTokenError(errorBody);
        if (shouldRetryWithFreshOwnerToken && chatSessionId) {
          const refreshed = await this.refreshPublicSessionOwnerToken(
            chatSessionId,
            headers,
            normalizedResolvedPath
          );
          if (refreshed) {
            return this.call({
              ...request,
              sessionOwnerRetryAttempted: true,
            });
          }
        }

        const currentTunnelRetryCount = request.tunnelRetryCount ?? 0;
        const shouldRetryTunnelBootstrap =
          currentTunnelRetryCount < ApiClient.TUNNEL_RETRY_MAX_ATTEMPTS &&
          this.shouldRetryTunnelBootstrap(request, normalizedResolvedPath, errorBody);
        if (shouldRetryTunnelBootstrap) {
          await this.waitForTunnelRetry(currentTunnelRetryCount + 1);
          return this.call({
            ...request,
            tunnelRetryCount: currentTunnelRetryCount + 1,
          });
        }

        const error = new Error(errorMessage);
        const hint =
          isRecord(errorBody) &&
          isRecord(errorBody.error) &&
          isRecord(errorBody.error.data) &&
          typeof errorBody.error.data.hint === 'string'
            ? errorBody.error.data.hint
            : undefined;
        if (typeof hint === 'string' && hint.trim().length > 0) {
          (error as any).hint = hint.trim();
        }
        throw error;
      }

      return parsedBody as T;
    } catch (restError) {
      // Suppress console errors for known optional features with 404 errors
      const isOptionalFeature = this.isOptionalFeature(request.path);
      const is404Error = this.is404Error(restError);
      const suppressWebRtcViewerPollError = this.shouldSuppressWebRtcViewerPollError(
        request.path,
        restError
      );

      if ((!isOptionalFeature || !is404Error) && !suppressWebRtcViewerPollError) {
        console.error(`❌ [API] ${request.method} ${request.path} REST failed:`, restError);
      }

      throw restError;
    }
  }

  private isOptionalFeature(path: string): boolean {
    const optionalFeaturePaths = [
      '/terminals/profiles',
      '/terminals',
      '/mcp/experimental',
      '/system/read-tool-file',
    ];
    const isScopedRemoteMode = getRemoteRuntime().enabled;
    const remoteScopedOnlyPaths = [
      '/system/settings',
      '/system/user-settings',
      '/system/cli-auth-status',
      '/system/setup/dependencies',
    ];
    return (
      optionalFeaturePaths.some(optionalPath => path.includes(optionalPath)) ||
      (isScopedRemoteMode &&
        remoteScopedOnlyPaths.some(optionalPath => path.includes(optionalPath)))
    );
  }

  private is404Error(error: unknown): boolean {
    if (!error) return false;
    const message = error instanceof Error ? error.message : String(error);
    return message.includes('404') || message.toLowerCase().includes('not found');
  }

  resolveUrl(path: string): string {
    if (/^https?:\/\//i.test(path)) {
      return path;
    }
    return this.getApiUrl(path);
  }

  /**
   * Invalidate cached responses for a specific path prefix.
   * Call this when you know external changes occurred (e.g., agent updated via another window).
   */
  invalidateCache(path?: string): void {
    if (path) {
      this.ipcCache.invalidate(path);
    } else {
      this.ipcCache.invalidateAll();
    }
  }
}

// Export singleton instance
export const apiClient = new ApiClient();
export default apiClient;
