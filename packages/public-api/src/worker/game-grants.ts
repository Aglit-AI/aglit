import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

// Private Dev has one active API process. A restart drops outstanding attempts.
// No await between checking and deleting a grant, so only one caller can win.
// Never keep a cookie, signature or session bearer in this table.
// Outside Dev, codes are sealed (see sealGrant) so any Worker instance can
// redeem them without shared storage.
type Grant = {
  binding: string;
  userId: string;
  sessionId: string;
  parent?: string;
  expires: number;
  challenge: string;
  sessionExpires: number;
};
const grants = new Map<string, Grant>();
const attempts = new Map<string, { until: number; count: number }>();
const used = new Map<string, number>();

// A full table drops the oldest visitor instead of refusing everyone.
function bucket(key: string, now: number) {
  const current = attempts.get(key);
  if (current && current.until > now) return current;
  attempts.delete(key);
  if (attempts.size >= 4096) {
    for (const [id, b] of attempts) if (b.until <= now) attempts.delete(id);
    while (attempts.size >= 4096) attempts.delete(attempts.keys().next().value as string);
  }
  const fresh = { until: now + 60000, count: 0 };
  attempts.set(key, fresh);
  return fresh;
}

export function allowAttempt(key: string, limit = 120) {
  return ++bucket(key, Date.now()).count <= limit;
}

// Exchange and check spend this only when they fail, so one shared proxy
// address does not throttle every player who signs in successfully.
export function failuresAllowed(key: string, limit = 30) {
  return bucket(key, Date.now()).count < limit;
}

// Remember a redeemed sealed code until it expires. The check and the mark
// happen with no await between them, so one isolate accepts a code once.
export function markUsed(hash: string, expires: number) {
  const now = Date.now();
  if (used.has(hash)) return false;
  if (used.size >= 16384) {
    for (const [id, until] of used) if (until <= now) used.delete(id);
    while (used.size >= 16384) used.delete(used.keys().next().value as string);
  }
  used.set(hash, expires);
  return true;
}

// AES-256-GCM: base64url(iv || ciphertext || tag). The purpose is bound as
// associated data, so a check token can never be redeemed as a code.
export function sealGrant(key: Buffer, purpose: string, value: object) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(purpose));
  const body = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
  return Buffer.concat([iv, body, cipher.getAuthTag()]).toString('base64url');
}

export function openGrant<T>(key: Buffer, purpose: string, sealed: string): T | null {
  try {
    const raw = Buffer.from(sealed, 'base64url');
    if (raw.length < 29) return null;
    const decipher = createDecipheriv('aes-256-gcm', key, raw.subarray(0, 12));
    decipher.setAAD(Buffer.from(purpose));
    decipher.setAuthTag(raw.subarray(raw.length - 16));
    const text = Buffer.concat([decipher.update(raw.subarray(12, raw.length - 16)), decipher.final()]);
    return JSON.parse(text.toString('utf8')) as T;
  } catch {
    return null;
  }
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
