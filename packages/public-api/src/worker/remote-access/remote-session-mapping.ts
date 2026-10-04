import type { KVNamespace } from '@cloudflare/workers-types';

const REFRESH_MS = 24 * 60 * 60_000;

/** Routing hints only: authentication and device authorization must still run on every request. */
export async function persistRemoteSessionMapping(
  kv: KVNamespace,
  key: string,
  mapping: { deviceId: string } | { sessionToken: string },
  expirationTtl: number
): Promise<void> {
  const now = Date.now();
  // Read shared state instead of retaining a stale token/device mapping in an isolate cache.
  // Login/status responses often return the same token; renew its seven-day TTL daily.
  let existing: Record<string, unknown> | null = null;
  try {
    existing = await kv.get<Record<string, unknown>>(key, 'json');
  } catch {
    // A malformed legacy value or failed optimization read must not prevent renewal.
  }
  const storedAt = typeof existing?.storedAt === 'string' ? Date.parse(existing.storedAt) : NaN;
  const age = now - storedAt;
  if (
    existing &&
    Object.entries(mapping).every(([field, value]) => existing[field] === value) &&
    age >= 0 &&
    age < Math.min(REFRESH_MS, expirationTtl * 500)
  ) {
    return;
  }
  await kv.put(key, JSON.stringify({ ...mapping, storedAt: new Date(now).toISOString() }), {
    expirationTtl,
  });
}
