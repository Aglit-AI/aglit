/** APNs rejects providers that replace their authentication token too frequently. */
const TOKEN_REUSE_MS = 45 * 60 * 1000;

interface APNsCredentials {
  APNS_KEY_ID: string;
  APNS_TEAM_ID: string;
}

interface CachedToken {
  value: string;
  createdAt: number;
}

export function createAPNsProviderTokenCache(now: () => number = Date.now) {
  const tokens = new Map<string, CachedToken>();
  const pending = new Map<string, Promise<string>>();

  return async (credentials: APNsCredentials, generate: () => Promise<string>): Promise<string> => {
    const key = `${credentials.APNS_TEAM_ID}:${credentials.APNS_KEY_ID}`;
    const cached = tokens.get(key);
    if (cached && now() - cached.createdAt < TOKEN_REUSE_MS && now() >= cached.createdAt) {
      return cached.value;
    }

    const inFlight = pending.get(key);
    if (inFlight) return inFlight;

    const generation = generate().then(value => {
      tokens.set(key, { value, createdAt: now() });
      return value;
    });
    pending.set(key, generation);
    try {
      return await generation;
    } finally {
      pending.delete(key);
    }
  };
}

export const getCachedAPNsProviderToken = createAPNsProviderTokenCache();
