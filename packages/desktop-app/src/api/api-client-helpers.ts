import {
  getApiUrl,
  getRemoteDeviceId,
  getPublicChatAuthSessionId,
  getPublicChatSessionOwnerToken,
  getPublicRuntimeApiKey,
  getRemoteWorkspaceIdFromLocation,
  getRemoteUserAuthHeaders,
  setPublicChatAuthSessionId,
  setPublicChatSessionOwnerToken,
  shouldIgnoreLocationPublicChatSessionId,
} from '../config/api';
import { storeApiKey } from '../utils/symmetricCrypto';

const getPublicAuthQueryParamsFromWindow = (): {
  publicChatSessionId: string | null;
  sessionOwnerToken: string | null;
  auditToken: string | null;
} => {
  if (typeof window === 'undefined') {
    return {
      publicChatSessionId: null,
      sessionOwnerToken: null,
      auditToken: null,
    };
  }
  try {
    const params = new URLSearchParams(window.location.search);
    const ignoreLocationPublicChatSessionId = shouldIgnoreLocationPublicChatSessionId();
    const workspaceId = getRemoteWorkspaceIdFromLocation();
    const workspaceSessionId = workspaceId ? `workspace:${workspaceId}` : null;
    return {
      publicChatSessionId: workspaceSessionId
        ? workspaceSessionId
        : ignoreLocationPublicChatSessionId
          ? getPublicChatAuthSessionId()
          : params.get('publicChatSessionId')?.trim() ||
            params.get('public_chat_session_id')?.trim() ||
            getPublicChatAuthSessionId(),
      sessionOwnerToken:
        params.get('sessionOwnerToken')?.trim() ||
        (params.get('sessionId')?.trim()
          ? getPublicChatSessionOwnerToken(params.get('sessionId')!.trim())
          : null),
      auditToken: params.get('auditToken')?.trim() || null,
    };
  } catch {
    return {
      publicChatSessionId: getPublicChatAuthSessionId(),
      sessionOwnerToken: null,
      auditToken: null,
    };
  }
};

export interface APIRequest<TBody = unknown> {
  method: string;
  path: string;
  body?: TBody;
  params?: Record<string, string>;
  headers?: Record<string, string>;
  rawResponse?: boolean;
  isFormData?: boolean;
  skipCache?: boolean;
  sessionOwnerRetryAttempted?: boolean;
  publicAuthRecoveryAttempted?: boolean;
  tunnelRetryCount?: number;
}

interface CacheEntry {
  data: unknown;
  expiresAt: number;
}

export class IpcCache {
  private cache = new Map<string, CacheEntry>();
  private readonly defaultTtlMs = 5000;
  private readonly cacheablePaths: Record<string, number> = {
    '/agents': 10000,
    '/tools': 30000,
    '/providers': 10000,
    '/providers/settings': 5000,
  };

  private getCacheKey(method: string, path: string): string | null {
    if (method !== 'GET') return null;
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
    this.cache.set(key, { data, expiresAt: Date.now() + this.getTtl(path) });
  }

  invalidate(path: string): void {
    const prefix = path.split('/').slice(0, 2).join('/');
    for (const key of this.cache.keys()) {
      if (key.includes(prefix)) {
        this.cache.delete(key);
      }
    }
  }

  invalidateAll(): void {
    this.cache.clear();
  }
}

export const PUBLIC_REMOTE_AUTH_RECOVERY_REASONS = new Set([
  'signing_key_missing',
  'signature_required',
  'invalid_signature',
]);

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

export const hasHeader = (headers: Record<string, string>, name: string): boolean => {
  const target = name.toLowerCase();
  return Object.keys(headers).some(headerName => headerName.toLowerCase() === target);
};

export const isExpectedSubscriptionAuthIpcEnvelope = (
  path: string,
  value: unknown
): value is {
  __aglitExpectedIpcError: true;
  status: number;
  message: string;
  code?: string;
} => {
  if (
    !(path.startsWith('/subscriptions/status') || path.startsWith('/subscriptions/receipts')) ||
    !isRecord(value)
  ) {
    return false;
  }
  return value.__aglitExpectedIpcError === true && typeof value.message === 'string';
};

export const isSessionOwnerTokenError = (value: unknown): boolean => {
  if (!isRecord(value)) {
    return false;
  }
  const topLevelError = typeof value.error === 'string' ? value.error.toLowerCase() : '';
  const topLevelMessage = typeof value.message === 'string' ? value.message.toLowerCase() : '';
  const nestedError = isRecord(value.error) ? value.error : null;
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
};

export const isPublicAuthRecoveryError = (value: unknown): boolean => {
  if (!isRecord(value)) {
    return false;
  }
  const topLevelReason = typeof value.reason === 'string' ? value.reason.toLowerCase() : '';
  const topLevelCode = typeof value.code === 'string' ? value.code.toLowerCase() : '';
  const topLevelError = typeof value.error === 'string' ? value.error.toLowerCase() : '';
  const topLevelMessage = typeof value.message === 'string' ? value.message.toLowerCase() : '';
  const nestedError = isRecord(value.error) ? value.error : null;
  const nestedCode = typeof nestedError?.code === 'string' ? nestedError.code.toLowerCase() : '';
  const nestedMessage =
    typeof nestedError?.message === 'string' ? nestedError.message.toLowerCase() : '';

  return (
    PUBLIC_REMOTE_AUTH_RECOVERY_REASONS.has(topLevelReason) ||
    PUBLIC_REMOTE_AUTH_RECOVERY_REASONS.has(topLevelCode) ||
    PUBLIC_REMOTE_AUTH_RECOVERY_REASONS.has(topLevelError) ||
    PUBLIC_REMOTE_AUTH_RECOVERY_REASONS.has(nestedCode) ||
    topLevelMessage.includes('invalid signature') ||
    nestedMessage.includes('invalid signature') ||
    topLevelMessage.includes('encryption key missing') ||
    nestedMessage.includes('encryption key missing')
  );
};

export const refreshPublicAuthSession = async (requestPath?: string): Promise<boolean> => {
  if (typeof window === 'undefined') {
    return false;
  }
  const apiKey = getPublicRuntimeApiKey();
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

  const extractWorkspaceContextFromPath = (
    candidatePath?: string
  ): { workspaceId: string | null; deviceId: string | null; isWorkspaceScoped: boolean } => {
    const fallbackWorkspaceId = getRemoteWorkspaceIdFromLocation();
    const fallbackDeviceId = getRemoteDeviceId();
    if (!candidatePath || typeof candidatePath !== 'string') {
      return {
        workspaceId: fallbackWorkspaceId,
        deviceId: fallbackDeviceId,
        isWorkspaceScoped: Boolean(fallbackWorkspaceId),
      };
    }
    try {
      const parsed = new URL(candidatePath, 'http://localhost');
      const workspaceId = parsed.searchParams.get('workspaceId')?.trim() || fallbackWorkspaceId;
      const deviceId = parsed.searchParams.get('deviceId')?.trim() || fallbackDeviceId;
      const isWorkspaceScoped =
        parsed.pathname.startsWith('/remote-access/workspaces') || Boolean(workspaceId);
      return {
        workspaceId: workspaceId || null,
        deviceId: deviceId || null,
        isWorkspaceScoped,
      };
    } catch {
      return {
        workspaceId: fallbackWorkspaceId,
        deviceId: fallbackDeviceId,
        isWorkspaceScoped: Boolean(fallbackWorkspaceId),
      };
    }
  };

  const scopedAgentId =
    extractAgentIdFromPath(requestPath) ||
    (typeof (window as any).__AGENT_ID__ === 'string' &&
    (window as any).__AGENT_ID__.trim().length > 0
      ? (window as any).__AGENT_ID__.trim()
      : null);

  const workspaceContext = extractWorkspaceContextFromPath(requestPath);
  const authPath = (() => {
    const searchParams = new URLSearchParams();
    const { publicChatSessionId, sessionOwnerToken, auditToken } =
      getPublicAuthQueryParamsFromWindow();
    if (workspaceContext.workspaceId) {
      searchParams.set('workspaceId', workspaceContext.workspaceId);
    }
    if (workspaceContext.deviceId) {
      searchParams.set('deviceId', workspaceContext.deviceId);
    }
    if (publicChatSessionId) {
      searchParams.set('publicChatSessionId', publicChatSessionId);
    }
    if (sessionOwnerToken) {
      searchParams.set('sessionOwnerToken', sessionOwnerToken);
    }
    if (auditToken) {
      searchParams.set('auditToken', auditToken);
    }
    if (scopedAgentId && !workspaceContext.isWorkspaceScoped) {
      searchParams.set('agentId', scopedAgentId);
    }
    const search = searchParams.toString();
    if (workspaceContext.isWorkspaceScoped) {
      return `/remote-access/workspaces/api/chats/auth${search ? `?${search}` : ''}`;
    }
    return `/chats/auth${search ? `?${search}` : ''}`;
  })();
  try {
    const response = await fetch(getApiUrl(authPath), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': apiKey,
        ...getRemoteUserAuthHeaders(),
      },
      body: JSON.stringify({ apiKey, cryptoEnabled: false }),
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
};
