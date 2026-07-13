const CLAIM_TTL_MS = 2 * 60_000;

type Claim = { token: symbol; claimedAt: number };
const claims = new Map<string, Claim>();

export const claimProviderSessionLaunch = (
  sessionId: string,
  now = Date.now()
): symbol | null => {
  const existing = claims.get(sessionId);
  if (existing && now - existing.claimedAt < CLAIM_TTL_MS) return null;
  const token = Symbol(sessionId);
  claims.set(sessionId, { token, claimedAt: now });
  return token;
};

export const releaseProviderSessionLaunch = (sessionId: string, token: symbol): boolean => {
  const existing = claims.get(sessionId);
  if (!existing || existing.token !== token) return false;
  claims.delete(sessionId);
  return true;
};

export const resetProviderSessionLaunchClaimsForTest = (): void => claims.clear();
