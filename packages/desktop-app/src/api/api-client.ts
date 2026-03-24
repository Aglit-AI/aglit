import {
  getApiUrl,
  getPublicChatApiKey,
  getPublicChatAuthSessionId,
  getPublicChatSessionOwnerToken,
  setPublicChatAuthSessionId,
  setPublicChatSessionOwnerToken,
  getRemoteSessionClientId,
  getRemoteSessionToken,
  getRemoteUserAuthHeaders,
  isRemoteUserChat,
} from '../config/api';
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
  storeApiKey,
} from '../utils/symmetricCrypto';

// API request interface for the generic call method
export interface APIRequest<TBody = unknown> {
  method: string;
  path: string;
  body?: TBody;
  params?: Record<string, string>;
  headers?: Record<string, string>;
  rawResponse?: boolean;
  isFormData?: boolean; // Flag to indicate FormData body
  skipCache?: boolean; // Skip cache for this request
  sessionOwnerRetryAttempted?: boolean; // Internal: prevent infinite retry loops
  publicAuthRecoveryAttempted?: boolean; // Internal: prevent infinite retry loops
}

// Simple in-memory cache for IPC responses (replaces HTTP caching)
interface CacheEntry {
  data: unknown;
  expiresAt: number;
}

class IpcCache {
  private cache = new Map<string, CacheEntry>();
  private readonly defaultTtlMs = 5000; // 5 second default TTL

  // Cacheable GET endpoints with their TTLs (in ms)
  private readonly cacheablePaths: Record<string, number> = {
    '/agents': 10000, // Agent list - 10s
    '/tools': 30000, // Tool definitions - 30s
    '/providers': 10000, // Provider list - 10s
    '/providers/settings': 5000, // Provider settings - 5s
  };

  private getCacheKey(method: string, path: string): string | null {
    if (method !== 'GET') return null;
    // Only cache specific paths
    for (const cachePath of Object.keys(this.cacheablePaths)) {
      if (path === cachePath || path.startsWith(cachePath + '/')) {
        return `${method}:${path}`;
      }
    }
    return null;
  }

  private getTtl(path: string): number {
    for (const [cachePath, ttl] of Object.entries(this.cacheablePaths)) {
      if (path === cachePath || path.startsWith(cachePath + '/')) {
        return ttl;
      }
    }
    return this.defaultTtlMs;
  }

  get(method: string, path: string): unknown | null {
    const key = this.getCacheKey(method, path);
    if (!key) return null;

    const entry = this.cache.get(key);
    if (!entry) return null;

    if (Date.now() > entry.expiresAt) {
      this.cache.delete(key);
      return null;
    }

    return entry.data;
  }

  set(method: string, path: string, data: unknown): void {
    const key = this.getCacheKey(method, path);
    if (!key) return;

    const ttl = this.getTtl(path);
    this.cache.set(key, {
      data,
      expiresAt: Date.now() + ttl,
    });
  }

  // Invalidate cache for a path (call after mutations)
  invalidate(path: string): void {
    const prefix = path.split('/').slice(0, 2).join('/'); // e.g., '/agents/123' -> '/agents'
    for (const key of this.cache.keys()) {
      if (key.includes(prefix)) {
        this.cache.delete(key);
      }
    }
  }

  // Invalidate all cache entries
  invalidateAll(): void {
    this.cache.clear();
  }
}

/**
 * API client that automatically chooses between IPC (Electron) and REST (web)
 * based on the environment, without the calling code needing to know.
 */
class ApiClient {
  private ipcCache: IpcCache = new IpcCache();
  private readonly publicRemoteAuthRecoveryReasons = new Set([
    'signing_key_missing',
    'signature_required',
    'invalid_signature',
  ]);

  private isExpectedSubscriptionAuthIpcEnvelope(
    path: string,
    value: unknown
  ): value is {
    __aglitExpectedIpcError: true;
    status: number;
    message: string;
    code?: string;
  } {
    if (
      !(path.startsWith('/subscriptions/status') || path.startsWith('/subscriptions/receipts')) ||
      !this.isRecord(value)
    ) {
      return false;
    }

    return value.__aglitExpectedIpcError === true && typeof value.message === 'string';
  }

  private isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null;
  }

  private hasHeader(headers: Record<string, string>, name: string): boolean {
    const target = name.toLowerCase();
    return Object.keys(headers).some(headerName => headerName.toLowerCase() === target);
  }

  private isSessionOwnerTokenError(value: unknown): boolean {
    if (!this.isRecord(value)) {
      return false;
    }

    const topLevelError = typeof value.error === 'string' ? value.error.toLowerCase() : '';
    const topLevelMessage = typeof value.message === 'string' ? value.message.toLowerCase() : '';
    const nestedError = this.isRecord(value.error) ? value.error : null;
    const nestedCode = typeof nestedError?.code === 'string' ? nestedError.code.toLowerCase() : '';
    const nestedMessage =
      typeof nestedError?.message === 'string' ? nestedError.message.toLowerCase() : '';

    return (
      topLevelError === 'session_owner_invalid' ||
      topLevelError === 'session_owner_required' ||
      nestedCode === 'session_owner_invalid' ||
      nestedCode === 'session_owner_required' ||
      topLevelMessage.includes('session owner token') ||
      nestedMessage.includes('session owner token')
    );
  }

  private isPublicAuthRecoveryError(value: unknown): boolean {
    if (!this.isRecord(value)) {
      return false;
    }

    const topLevelReason = typeof value.reason === 'string' ? value.reason.toLowerCase() : '';
    const topLevelCode = typeof value.code === 'string' ? value.code.toLowerCase() : '';
    const topLevelError = typeof value.error === 'string' ? value.error.toLowerCase() : '';
    const topLevelMessage = typeof value.message === 'string' ? value.message.toLowerCase() : '';
    const nestedError = this.isRecord(value.error) ? value.error : null;
    const nestedCode = typeof nestedError?.code === 'string' ? nestedError.code.toLowerCase() : '';
    const nestedMessage =
      typeof nestedError?.message === 'string' ? nestedError.message.toLowerCase() : '';

    return (
      this.publicRemoteAuthRecoveryReasons.has(topLevelReason) ||
      this.publicRemoteAuthRecoveryReasons.has(topLevelCode) ||
      this.publicRemoteAuthRecoveryReasons.has(topLevelError) ||
      this.publicRemoteAuthRecoveryReasons.has(nestedCode) ||
      topLevelMessage.includes('invalid signature') ||
      nestedMessage.includes('invalid signature') ||
      topLevelMessage.includes('encryption key missing') ||
      nestedMessage.includes('encryption key missing')
    );
  }

  private async refreshPublicAuthSession(requestPath?: string): Promise<boolean> {
    if (typeof window === 'undefined') {
      return false;
    }

    const apiKey = getPublicChatApiKey();
    if (!apiKey) {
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
      (typeof (window as any).__AGENT_ID__ === 'string' &&
      (window as any).__AGENT_ID__.trim().length > 0
        ? (window as any).__AGENT_ID__.trim()
        : null);

    const authPath = `/chats/auth${scopedAgentId ? `?agentId=${encodeURIComponent(scopedAgentId)}` : ''}`;
    try {
      const response = await fetch(this.getApiUrl(authPath), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': apiKey,
          ...getRemoteUserAuthHeaders(),
        },
        body: JSON.stringify({ apiKey, cryptoEnabled: true }),
        credentials: 'include',
      });
      if (!response.ok) {
        return false;
      }

      const payload = (await response.json().catch(() => null)) as Record<string, unknown> | null;
      const sessionId =
        payload && typeof payload.sessionId === 'string' && payload.sessionId.trim().length > 0
          ? payload.sessionId.trim()
          : null;
      if (!sessionId) {
        return false;
      }

      setPublicChatAuthSessionId(sessionId);
      await storeApiKey(sessionId, apiKey).catch(error => {
        console.warn('[API] Failed to store refreshed public chat API key:', error);
      });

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

      return true;
    } catch (error) {
      console.warn('[API] Failed to refresh public chat auth session:', error);
      return false;
    }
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
      (typeof (window as any).__AGENT_ID__ === 'string' &&
      (window as any).__AGENT_ID__.trim().length > 0
        ? (window as any).__AGENT_ID__.trim()
        : null);
    const authPath = `/chats/auth?sessionId=${encodeURIComponent(trimmedSessionId)}${
      scopedAgentId ? `&agentId=${encodeURIComponent(scopedAgentId)}` : ''
    }`;
    const apiKey = getPublicChatApiKey();
    const headers: Record<string, string> = {
      Accept: 'application/json',
      ...getRemoteUserAuthHeaders(),
    };

    if (apiKey && !this.hasHeader(headers, 'x-api-key')) {
      headers['x-api-key'] = apiKey;
    }

    if (requestHeaders) {
      for (const [key, value] of Object.entries(requestHeaders)) {
        const lower = key.toLowerCase();
        if (lower === 'x-aglit-session-owner') {
          continue;
        }
        if (!this.hasHeader(headers, key)) {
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

      setPublicChatSessionOwnerToken(ownerSessionId, ownerToken);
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

  private shouldAttachPublicChatKey(resolvedPath: string): boolean {
    const normalized = resolvedPath.startsWith('/') ? resolvedPath : `/${resolvedPath}`;
    const isPublicChatMode =
      typeof window !== 'undefined' && (window as any).__CHAT_MODE__ === 'public';
    if (isPublicChatMode && !normalized.startsWith('/remote-access/user')) {
      return true;
    }
    return (
      normalized.startsWith('/remote-access/public') ||
      normalized.startsWith('/remote-access/workspace')
    );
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

  private getApiUrl(path: string): string {
    // Use the centralized getApiUrl which handles context detection via window globals
    // This properly handles: desktop (Electron), local dev (Vite), and remote contexts
    return getApiUrl(path);
  }

  /**
   * Generic method to call IPC endpoint (Electron) or REST endpoint (web)
   * Respects environment mode - no fallback behavior for security
   */
  async call<T = unknown, TBody = unknown>(request: APIRequest<TBody>): Promise<T> {
    // In remote/public chat, suppress agent list fetch spam (simple flag)
    if (
      typeof window !== 'undefined' &&
      (window as any).__CHAT_MODE__ === 'public' &&
      request.method?.toUpperCase() === 'GET' &&
      request.path?.startsWith('/agents')
    ) {
      const payload = { agents: [] as never[] };
      return payload as T;
    }

    // Use IPC in Electron environment (handle FormData conversion)
    if (this.isElectron() && !request.rawResponse) {
      const electronAPI = window.electronAPI as
        | { invoke?: (channel: string, payload: APIRequest<unknown>) => Promise<unknown> }
        | undefined;
      if (!electronAPI?.invoke) {
        throw new Error('Electron IPC not available');
      }

      // Check cache for GET requests (replaces HTTP caching)
      if (!request.skipCache && request.method === 'GET') {
        const cached = this.ipcCache.get(request.method, request.path);
        if (cached !== null) {
          return cached as T;
        }
      }

      // Invalidate cache for mutations
      if (request.method !== 'GET' && request.method !== 'HEAD' && request.method !== 'OPTIONS') {
        this.ipcCache.invalidate(request.path);
      }

      try {
        let ipcRequest: APIRequest<unknown> = request as APIRequest<unknown>;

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
        if (this.isExpectedSubscriptionAuthIpcEnvelope(request.path, result)) {
          const expectedError = new Error(result.message);
          (expectedError as Error & { status?: number; code?: string }).status = result.status;
          (expectedError as Error & { status?: number; code?: string }).code = result.code;
          throw expectedError;
        }
        // Cache successful GET responses
        if (request.method === 'GET' && !request.skipCache) {
          this.ipcCache.set(request.method, request.path, result);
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
        if (remoteSessionToken && !this.hasHeader(headers, 'x-aglit-remote-session')) {
          headers['X-Aglit-Remote-Session'] = remoteSessionToken;
        }
      }

      const isPublicRemotePath =
        typeof window !== 'undefined' &&
        (window.location.pathname === '/remote-access/public' ||
          window.location.pathname.startsWith('/remote-access/public/') ||
          window.location.pathname === '/remote-access/workspace' ||
          window.location.pathname.startsWith('/remote-access/workspace/'));
      const isUserRemoteChat = !isPublicRemotePath && isRemoteUserChat();
      if (isUserRemoteChat) {
        const clientInstanceId = getRemoteSessionClientId();
        if (clientInstanceId && !this.hasHeader(headers, 'x-aglit-client-instance')) {
          headers['X-Aglit-Client-Instance'] = clientInstanceId;
        }
      }

      const isPublicChatMode =
        typeof window !== 'undefined' &&
        ((window as any).__CHAT_MODE__ === 'public' || isPublicRemotePath);
      const publicChatApiKey = getPublicChatApiKey();
      const publicChatSessionId = getPublicChatAuthSessionId();
      const hasPublicSymmetricKey =
        isPublicChatMode && publicChatSessionId ? await hasCryptoKey(publicChatSessionId) : false;
      const normalizedResolvedPath = resolvedPath.startsWith('/')
        ? resolvedPath
        : `/${resolvedPath}`;
      const isPublicAuthPath =
        normalizedResolvedPath === '/chats/auth' ||
        normalizedResolvedPath === '/remote-access/public/api/chats/auth' ||
        normalizedResolvedPath === '/remote-access/workspace/api/chats/auth';
      const chatSessionId = this.extractChatSessionIdFromPath(normalizedResolvedPath);
      const ownerTokenForSession = chatSessionId
        ? getPublicChatSessionOwnerToken(chatSessionId)
        : null;
      const shouldAttachKeyHeader =
        !hasPublicSymmetricKey || isPublicAuthPath || !ownerTokenForSession;
      if (
        isPublicChatMode &&
        publicChatApiKey &&
        shouldAttachKeyHeader &&
        this.shouldAttachPublicChatKey(resolvedPath) &&
        !this.hasHeader(headers, 'x-api-key')
      ) {
        headers['x-api-key'] = publicChatApiKey;
      }
      if (isPublicChatMode) {
        if (chatSessionId && !this.hasHeader(headers, 'x-aglit-session-owner')) {
          if (ownerTokenForSession) {
            headers['x-aglit-session-owner'] = ownerTokenForSession;
          }
        }
      }
      let body: BodyInit | undefined;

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
        (isUserRemoteChat ||
          (isPublicChatMode &&
            Boolean(publicChatSessionId) &&
            hasPublicSymmetricKey &&
            isMutatingRequest));
      const shouldEncryptRemoteRequests =
        !request.isFormData &&
        (isUserRemoteChat ||
          (isPublicChatMode && Boolean(publicChatSessionId) && hasPublicSymmetricKey));
      const shouldDefaultEmptyBody =
        isMutatingRequest &&
        shouldSignRemoteRequests &&
        (request.body === undefined || request.body === null);
      const canonicalBody: unknown = shouldDefaultEmptyBody ? {} : request.body;
      let payloadToSend: unknown = canonicalBody;

      if (shouldEncryptRemoteRequests && payloadToSend !== undefined) {
        try {
          if (isPublicChatMode && publicChatSessionId && hasPublicSymmetricKey) {
            payloadToSend = await encryptSymmetricBody(publicChatSessionId, payloadToSend);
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
            isPublicChatMode && publicChatSessionId && hasPublicSymmetricKey
              ? await getSymmetricSigningHeaders(publicChatSessionId, signingTarget ?? {})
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
        if (!this.hasHeader(headers, 'cache-control')) {
          headers['Cache-Control'] = 'no-cache';
        }
        if (!this.hasHeader(headers, 'pragma')) {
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

      if (isJsonResponse) {
        if (responseText.trim().length > 0) {
          let jsonPayload: unknown;
          try {
            jsonPayload = JSON.parse(responseText);
          } catch (parseError) {
            console.error('[API] Failed to parse JSON response:', parseError, responseText);
            throw new Error('Invalid JSON response received from server');
          }

          if (isEncryptedResponse) {
            if (isPublicChatMode) {
              const publicSessionId = getPublicChatAuthSessionId();
              if (!publicSessionId) {
                throw new Error('Public chat session is missing for encrypted response');
              }
              if (!isSymmetricEncryptedPayload(jsonPayload)) {
                throw new Error('Encrypted public response payload was malformed');
              }
              parsedBody = await decryptSymmetricBody(publicSessionId, jsonPayload);
            } else {
              if (!isEncryptedEnvelope(jsonPayload)) {
                throw new Error('Encrypted response payload was malformed');
              }
              // Device-based encryption (2FA user remote sessions)
              parsedBody = await decryptPayload(jsonPayload as EncryptedPayloadEnvelope);
            }
          } else {
            parsedBody = jsonPayload;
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

        if (this.isRecord(errorBody)) {
          const errorSection = this.isRecord(errorBody.error) ? errorBody.error : undefined;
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

        const shouldRetryWithPublicAuth =
          isPublicChatMode &&
          request.publicAuthRecoveryAttempted !== true &&
          response.status === 401 &&
          this.isPublicAuthRecoveryError(errorBody);
        if (shouldRetryWithPublicAuth) {
          const refreshed = await this.refreshPublicAuthSession(normalizedResolvedPath);
          if (refreshed) {
            return this.call({
              ...request,
              publicAuthRecoveryAttempted: true,
            });
          }
        }

        const shouldRetryWithFreshOwnerToken =
          isPublicChatMode &&
          Boolean(chatSessionId) &&
          request.sessionOwnerRetryAttempted !== true &&
          !normalizedResolvedPath.includes('/chats/auth') &&
          response.status === 403 &&
          this.isSessionOwnerTokenError(errorBody);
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

        const error = new Error(errorMessage);
        const hint =
          this.isRecord(errorBody) &&
          this.isRecord(errorBody.error) &&
          this.isRecord(errorBody.error.data) &&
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
    const isScopedRemoteMode =
      typeof window !== 'undefined' &&
      Boolean(
        (window as any).__CHAT_MODE__ === 'public' ||
        (window as any).__CHAT_MODE__ === 'user' ||
        window.location?.pathname?.includes('/remote-access/')
      );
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
