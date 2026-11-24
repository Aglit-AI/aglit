import { createHash, createPublicKey, randomBytes, verify } from 'node:crypto';
import type { R2Bucket } from '@cloudflare/workers-types';

export type WebHandoffEnvelope = { deviceId: string; ciphertext: string; iv: string; expiresAt: number };
export type WebHandoffScope = { origin: string; ownerId: string; sourceSessionId: string;
  sourceExpiresAt: number; email: string; passkeyVersion?: string; sessionGeneration?: string; identityFingerprint: string };
type Stored = WebHandoffEnvelope & WebHandoffScope;
export const webHandoffData = (origin: string, value: WebHandoffEnvelope) =>
  JSON.stringify(['aglit-web-handoff-v1', origin, value.deviceId, value.ciphertext, value.iv, value.expiresAt]);
const validToken = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value);
const storageKey = (token: string) => 'desktop-web-handoff/' + createHash('sha256').update(token).digest('hex');
const denied = () => new Error('Browser handoff unavailable or expired');

export function validateWebHandoff(value: unknown, origin: string, publicKey: string, now = Date.now()): WebHandoffEnvelope {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw denied();
  const v = value as WebHandoffEnvelope & { signature: string };
  if (Object.keys(v).sort().join(',') !== 'ciphertext,deviceId,expiresAt,iv,signature' ||
      typeof v.deviceId !== 'string' || !/^[A-Za-z0-9._:-]{1,128}$/.test(v.deviceId) ||
      typeof v.ciphertext !== 'string' || !/^[A-Za-z0-9_-]{32,32768}$/.test(v.ciphertext) ||
      typeof v.iv !== 'string' || !/^[A-Za-z0-9_-]{16}$/.test(v.iv) ||
      !Number.isSafeInteger(v.expiresAt) || v.expiresAt <= now || v.expiresAt > now + 120000 ||
      typeof v.signature !== 'string' || !/^[A-Za-z0-9+/]{128,1024}={0,2}$/.test(v.signature)) throw denied();
  const key = createPublicKey(publicKey);
  if (key.asymmetricKeyType !== 'rsa' || (key.asymmetricKeyDetails?.modulusLength ?? 0) < 2048 ||
      !verify('RSA-SHA256', Buffer.from(webHandoffData(origin, v)), key, Buffer.from(v.signature, 'base64'))) throw denied();
  return { deviceId: v.deviceId, ciphertext: v.ciphertext, iv: v.iv, expiresAt: v.expiresAt };
}

/** Existing R2 binding only; one short-lived encrypted record, no new cloud resource.
 * A conditional replacement consumes the exact read version before deleting it.
 * R2's strong consistency makes simultaneous redemption/replay fail closed. */
export async function issueWebHandoff(store: R2Bucket, value: WebHandoffEnvelope,
  scope: WebHandoffScope) {
  const ticket = randomBytes(32).toString('base64url');
  await store.put(storageKey(ticket), JSON.stringify({ ...value, ...scope } satisfies Stored), {
    httpMetadata: { contentType: 'application/json', cacheControl: 'no-store' },
  });
  return ticket;
}
export async function redeemWebHandoff(store: R2Bucket, ticket: unknown, origin: string,
  authorize: (record: WebHandoffScope & { deviceId: string }) => Promise<boolean>,
  now = Date.now()): Promise<WebHandoffEnvelope> {
  if (!validToken(ticket)) throw denied();
  const key = storageKey(ticket), object = await store.get(key);
  if (!object || object.size > 40000) throw denied();
  const record = await object.json<Stored>();
  if (record.origin !== origin || !Number.isSafeInteger(record.expiresAt) || record.expiresAt <= now ||
      !Number.isFinite(record.sourceExpiresAt) || record.sourceExpiresAt <= now || !await authorize(record)) throw denied();
  const claim = await store.put(key, '{}', { onlyIf: { etagMatches: object.etag } });
  if (!claim) throw denied();
  // Never restore a consumed record, including on a failed response.
  await store.delete(key);
  return { deviceId: record.deviceId, ciphertext: record.ciphertext, iv: record.iv, expiresAt: record.expiresAt };
}
export async function cancelWebHandoff(store: R2Bucket, ticket: string, ownerId: string) {
  if (!validToken(ticket)) throw denied();
  const key = storageKey(ticket), object = await store.get(key);
  if (!object) return;
  const record = await object.json<Stored>();
  if (record.ownerId !== ownerId) throw denied();
  // Serialize cancellation against redemption without granting another read.
  if (await store.put(key, '{}', { onlyIf: { etagMatches: object.etag } })) await store.delete(key);
}
