export interface APIRequest<TBody = unknown> {
  method: string;
  path: string;
  body?: TBody;
  params?: Record<string, string>;
  headers?: Record<string, string>;
  rawResponse?: boolean;
  isFormData?: boolean;
  skipCache?: boolean;
  skipRemoteContext?: boolean;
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
