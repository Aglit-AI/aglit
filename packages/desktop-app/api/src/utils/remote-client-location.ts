import type { Request } from 'express';
import type { RemoteSessionLocation } from '@aglit-ai/types';
import { verifyWorkerIdentitySignature } from './remote-worker-identity';

// Set and signed by the Public API Worker from Cloudflare's edge geolocation
// (packages/public-api/src/worker/remote-access/client-edge-location.ts).
const LOCATION_HEADER = 'x-aglit-worker-client-location';
const LOCATION_SIGNATURE_HEADER = 'x-aglit-worker-client-location-signature';
const TIMESTAMP_HEADER = 'x-aglit-worker-identity-timestamp';
const NONCE_HEADER = 'x-aglit-worker-identity-nonce';
const VERSION = 'v1';
const MAX_AGE_MS = 5 * 60 * 1000;
const MAX_FUTURE_SKEW_MS = 2 * 60 * 1000;

const header = (req: Request, name: string): string | null => {
  const value = req.headers?.[name];
  const first = Array.isArray(value) ? value[0] : value;
  return typeof first === 'string' && first.trim() ? first.trim() : null;
};
const text = (value: unknown, max: number): string | null => {
  if (typeof value !== 'string') return null;
  const trimmed = value.replace(/[\u0000-\u001f\u007f]/g, '').trim();
  return trimmed ? Array.from(trimmed).slice(0, max).join('') : null;
};
const tailnetAddress = (value: unknown): string | null => {
  const candidate = text(value, 39)?.toLowerCase() ?? null;
  if (!candidate) return null;
  const v4 = /^100\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(candidate);
  if (v4) return Number(v4[1]) >= 64 && Number(v4[1]) <= 127 && Number(v4[2]) <= 255 && Number(v4[3]) <= 255 ? candidate : null;
  return /^fd7a:115c:a1e0:[0-9a-f:]+$/.test(candidate) ? candidate : null;
};
const coordinate = (value: unknown, limit: number): number | null =>
  typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= limit ? value : null;

/**
 * The approximate location the Worker saw this request come from, or null. Only a copy signed
 * by the Worker's relay identity key is accepted, so a client reaching the device's tunnel
 * directly cannot make a sign-in prompt claim a location.
 */
export function readSignedClientLocation(req: Request): RemoteSessionLocation | null {
  const location = header(req, LOCATION_HEADER);
  const signature = header(req, LOCATION_SIGNATURE_HEADER);
  const timestamp = header(req, TIMESTAMP_HEADER);
  const nonce = header(req, NONCE_HEADER);
  if (!location || !signature || !timestamp || !nonce || location.length > 1024) return null;
  const issuedAt = Number.parseInt(timestamp, 10);
  const now = Date.now();
  if (!Number.isFinite(issuedAt) || issuedAt < now - MAX_AGE_MS || issuedAt > now + MAX_FUTURE_SKEW_MS)
    return null;
  const payload = [
    `version=${VERSION}`, 'purpose=client-location', `location=${location}`,
    `timestamp=${timestamp}`, `nonce=${nonce}`,
  ].join('\n');
  if (!verifyWorkerIdentitySignature(payload, signature).ok) return null;
  let parsed: Record<string, unknown>;
  try {
    const value: unknown = JSON.parse(Buffer.from(location, 'base64url').toString('utf8'));
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    parsed = value as Record<string, unknown>;
  } catch {
    return null;
  }
  const country = text(parsed.country, 2);
  const result: RemoteSessionLocation = {
    city: text(parsed.city, 80),
    region: text(parsed.region, 80),
    regionCode: text(parsed.regionCode, 8),
    country: country && /^[A-Z]{2}$/.test(country) ? country : null,
    latitude: coordinate(parsed.latitude, 90),
    longitude: coordinate(parsed.longitude, 180),
    timezone: text(parsed.timezone, 64),
    network: text(parsed.network, 80),
    tailnetAddress: tailnetAddress(parsed.tailnetAddress),
    lookupSource: 'cloudflare-edge',
    resolvedAt: new Date(now).toISOString(),
  };
  return result.city || result.region || result.country || result.tailnetAddress ? result : null;
}
