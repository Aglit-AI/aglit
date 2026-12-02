import type { User } from '@aglit-ai/types';
import type { UserInformationService } from '../core/services/user-information-service';

/** Routes that render the signed-in name/photo and therefore need USER_REGISTRY. */
const AUTH_PROFILE_PATHS = new Set([
  '/me',
  '/api/users/me',
  '/me/session-transfer',
  '/api/users/me/session-transfer',
  '/auth/session/sync',
]);

export const isAccountIdentityView = (pathname: string, view: string | undefined): boolean => {
  const path = pathname.endsWith('/') ? pathname.slice(0, -1) : pathname;
  return view === 'identity' && (path === '/me' || path === '/api/users/me');
};

export const shouldLoadOptionalAuthUserProfile = (pathname: string, view?: string): boolean => {
  if (isAccountIdentityView(pathname, view)) return false;
  if (AUTH_PROFILE_PATHS.has(pathname)) return true;
  if (pathname.length > 1 && pathname.endsWith('/')) {
    return AUTH_PROFILE_PATHS.has(pathname.slice(0, -1));
  }
  return false;
};

// This cache enriches names/photos only; it never caches authentication or permissions.
const AUTH_PROFILE_ENRICHMENT_TIMEOUT_MS = 250;
const AUTH_PROFILE_CACHE_TTL_MS = 30_000;
const AUTH_PROFILE_CACHE_MAX_ENTRIES = 256;

type AuthProfileCacheEntry = { user: User | null; cachedAt: number };

const authProfileCaches = new WeakMap<object, Map<string, AuthProfileCacheEntry>>();

const getAuthProfileCache = (cacheScope: object): Map<string, AuthProfileCacheEntry> => {
  let cache = authProfileCaches.get(cacheScope);
  if (!cache) {
    cache = new Map();
    authProfileCaches.set(cacheScope, cache);
  }
  return cache;
};

const fetchOptionalAuthUserProfile = async (
  userService: UserInformationService,
  userId: string,
  cacheScope: object = userService
): Promise<User | null> => {
  const now = Date.now();
  const cache = getAuthProfileCache(cacheScope);
  const cached = cache.get(userId);
  if (cached && now - cached.cachedAt <= AUTH_PROFILE_CACHE_TTL_MS) {
    cache.delete(userId);
    cache.set(userId, cached);
    return cached.user;
  }

  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  let timedOut = false;
  try {
    const user = await Promise.race([
      userService
        .getUser(userId)
        .then(({ user }) => user)
        .catch(error => {
          console.warn('[UserManagement] Failed to load optional auth user profile:', error);
          return null;
        }),
      new Promise<null>(resolve => {
        timeoutId = setTimeout(() => {
          timedOut = true;
          resolve(null);
        }, AUTH_PROFILE_ENRICHMENT_TIMEOUT_MS);
      }),
    ]);
    if (!timedOut) {
      cache.delete(userId);
      cache.set(userId, { user, cachedAt: now });
      while (cache.size > AUTH_PROFILE_CACHE_MAX_ENTRIES) {
        const oldestKey = cache.keys().next().value as string | undefined;
        if (!oldestKey) break;
        cache.delete(oldestKey);
      }
    }
    return user;
  } finally {
    if (timeoutId !== undefined) {
      clearTimeout(timeoutId);
    }
  }
};

const authProfileLoads = new WeakMap<object, Map<string, Promise<User | null>>>();

export const loadOptionalAuthUserProfile = async (
  userService: UserInformationService,
  userId: string,
  cacheScope: object = userService
): Promise<User | null> => {
  let pending = authProfileLoads.get(cacheScope);
  if (!pending) {
    pending = new Map();
    authProfileLoads.set(cacheScope, pending);
  }
  const existing = pending.get(userId);
  if (existing) return existing;
  // Optional presentation must not create unbounded work under request floods.
  if (pending.size >= AUTH_PROFILE_CACHE_MAX_ENTRIES) return null;
  const request = fetchOptionalAuthUserProfile(userService, userId, cacheScope);
  pending.set(userId, request);
  try {
    return await request;
  } finally {
    if (pending.get(userId) === request) pending.delete(userId);
  }
};
