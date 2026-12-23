// Private Dev has one active API process. A restart drops outstanding attempts.
// No await between checking and deleting a grant, so only one caller can win.
// Never keep a cookie, signature or session bearer in this table.
type Grant = {
  binding: string;
  userId: string;
  sessionId: string;
  parent?: string;
  expires: number;
  challenge: string;
};
const grants = new Map<string, Grant>();
const attempts = new Map<string, { until: number; count: number }>();

export function allowAttempt(key: string) {
  const now = Date.now();
  const bucket = attempts.get(key);
  if (bucket && bucket.until > now) return ++bucket.count <= 120;
  if (attempts.size >= 4096) {
    for (const [id, b] of attempts) if (b.until <= now) attempts.delete(id);
    if (attempts.size >= 4096) return false;
  }
  attempts.set(key, { until: now + 60000, count: 1 });
  return true;
}

export function issueGrant(hash: string, grant: Grant) {
  const now = Date.now();
  for (const [id, g] of grants) if (g.expires <= now) grants.delete(id);
  if (grants.size >= 128 || grants.has(hash) || !(grant.expires > now)) return false;
  grants.set(hash, grant);
  setTimeout(() => {
    if (grants.get(hash) === grant) grants.delete(hash);
  }, Math.min(60000, grant.expires - now));
  return true;
}

export function consumeGrant(hash: string, binding: string, challenge: string) {
  const grant = grants.get(hash);
  if (!grant) return { reason: 'unknown_or_replayed' } as const;
  if (grant.expires <= Date.now()) {
    grants.delete(hash);
    return { reason: 'expired' } as const;
  }
  if (grant.binding !== binding) return { reason: 'binding' } as const;
  if (grant.challenge !== challenge) return { reason: 'verifier' } as const;
  grants.delete(hash);
  return { grant } as const;
}
